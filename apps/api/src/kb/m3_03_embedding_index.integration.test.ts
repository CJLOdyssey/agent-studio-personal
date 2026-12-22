import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import { Redis } from 'ioredis'
import {
  OutboundRequestError,
  type EmbeddingTransport,
  type RerankTransport,
} from '@agentstudio/platform'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'
import { ObjectStorage } from '../infra/object-storage.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'

interface InjectResult {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
  json: () => unknown
}

interface TestInstance {
  ready: () => Promise<void>
  inject: (options: {
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH'
    url: string
    payload?: unknown
    headers?: Record<string, string>
    remoteAddress?: string
  }) => Promise<InjectResult>
}

interface ErrorBody {
  error: { code: string; message: string; request_id: string; details?: unknown }
}

interface DocumentBody {
  id: string
  kb_id: string
  name: string
  file_id: string | null
  status: string
  enabled: boolean
  chunk_count: number
  char_count: number
  error_code: string | null
  error_message: string | null
  progress: number
  generation: number
}

interface ChunkBody {
  id: string
  document_id: string
  seq: number
  content: string
  token_count: number
  enabled: boolean
  embedding_model_id: string
  embedding_dim: number
  metadata: Record<string, unknown> | null
  created_at: string
  updated_at: string
}

interface KnowledgeBaseBody {
  id: string
  name: string
  status: string
  embedding_model_id: string
  reindex_from_model_id: string | null
  reindex_job_id: string | null
  document_count: number
  chunk_count: number
}

interface JobBody {
  id: string
  type: string
  status: string
  progress: number
  attempt: number
  max_attempts: number
  result: Record<string, unknown> | null
  error_code: string | null
}

interface SearchTestBody {
  duration_ms: number
  items: Array<{
    chunk_id: string
    doc_id: string
    doc_name: string
    seq: number
    score: number
    score_detail: Record<string, unknown>
    content: string
  }>
  rerank?: {
    status: 'done' | 'failed' | 'skipped'
    degraded: boolean
    model_id: string | null
    model_name: string | null
    duration_ms: number
    candidate_count: number
    applied_count: number
    error_code?: string
  }
}

interface SearchConfigBody {
  search_mode: 'embedding' | 'full_text' | 'mixed'
  embedding_weight: number
  using_rerank: boolean
  rerank_model_id: string | null
  rerank_candidate_num: number
  rerank_weight: number
  limit: number
  similarity: number
  query_extension: boolean
  query_extension_model_id: string | null
  query_extension_prompt: string | null
  updated_at: string
}

interface IngestJobRow {
  id: string
  status: string
  attempt: number
  max_attempts: number
  progress: number
  error_code: string | null
}

interface EmbedCall {
  url: string
  model: string
  input: string[]
  authorization: string | undefined
}

interface EmbedControl {
  failStatus: number
  failRemaining: number
  calls: EmbedCall[]
  successfulCalls: number
}

interface RerankCall {
  model: string
  query: string
  documents: string[]
  top_n: number
  authorization?: string
}

interface RerankControl {
  failStatus: number
  failRemaining: number
  delayRemaining: number
  delayMs: number
  calls: RerankCall[]
  successfulCalls: number
}

interface IngestRunner {
  processJob: (
    jobId: string,
    userId: string,
  ) => Promise<{
    processed: boolean
    jobId: string
    documentId?: string
    status?: string
    reason?: string
    errorCode?: string
  }>
  close: () => Promise<void>
}

interface ReindexRunner {
  processJob: (
    jobId: string,
    userId: string,
  ) => Promise<{
    processed: boolean
    jobId: string
    kbId?: string
    documents?: number
    reason?: string
    errorCode?: string
  }>
  close: () => Promise<void>
}

interface WorkerDist {
  createKbIngestRunner: (input: {
    pool: pg.Pool
    sweepPool: pg.Pool
    storage: ObjectStorage
    redisUrl: string
    timeoutMs?: number
    memoryMb?: number
    concurrency?: number
    retryBackoffSeconds?: readonly number[]
    embeddingTransport?: EmbeddingTransport
    embedTimeoutMs?: number
  }) => IngestRunner
  createKbReindexRunner: (input: {
    pool: pg.Pool
    sweepPool: pg.Pool
    redisUrl: string
    concurrency?: number
    retryBackoffSeconds?: readonly number[]
    embeddingTransport?: EmbeddingTransport
    embedTimeoutMs?: number
  }) => ReindexRunner
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 600)}`)
  }
}

function errorCode(res: InjectResult): string {
  return (res.json() as ErrorBody).error.code
}

function cookieToken(res: InjectResult): string {
  const raw = res.headers['set-cookie']
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  for (const entry of list) {
    const match = /refresh_token=([^;]+)/.exec(entry)
    if (match?.[1]) return decodeURIComponent(match[1])
  }
  throw new Error('refresh token cookie missing')
}

function multipartBody(input: { name: string; mime: string; content: Buffer | string }): {
  payload: Buffer
  contentType: string
} {
  const boundary = `----m303${randomUUID().replaceAll('-', '')}`
  const content =
    typeof input.content === 'string' ? Buffer.from(input.content, 'utf8') : input.content
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nkb_document\r\n`,
    ),
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${input.name}"\r\nContent-Type: ${input.mime}\r\n\r\n`,
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  return { payload, contentType: `multipart/form-data; boundary=${boundary}` }
}

function deterministicVector(text: string, dim: number, model: string): number[] {
  const vector = Array.from({ length: dim }, (): number => 0)
  const salt = model.includes('-b') ? 7 : 3
  let index = 0
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0
    const bucket = Math.abs(Math.imul(codePoint + salt * 97, 31) + index * 13) % dim
    vector[bucket] = (vector[bucket] ?? 0) + 1
    index += 1
  }
  return vector
}

async function loadWorkerDist(): Promise<WorkerDist> {
  const distDir = path.resolve(process.cwd(), 'apps/worker/dist')
  const ingest = (await import(pathToFileURL(path.join(distDir, 'kb_ingest.js')).href)) as {
    createKbIngestRunner: WorkerDist['createKbIngestRunner']
  }
  const reindex = (await import(pathToFileURL(path.join(distDir, 'kb_reindex.js')).href)) as {
    createKbReindexRunner: WorkerDist['createKbReindexRunner']
  }
  return {
    createKbIngestRunner: ingest.createKbIngestRunner,
    createKbReindexRunner: reindex.createKbReindexRunner,
  }
}

describe.skipIf(!enabled)(
  'M3-03 chunking, embeddings, fulltext/vector index, reindex and KB deletion',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = Date.now().toString(36)
    const ipBase = Math.floor(Math.random() * 50) + 150
    const emails: string[] = []
    const ips: string[] = []
    const refreshTokens: string[] = []
    const userIds: string[] = []
    const docIds: string[] = []
    let seq = 0
    let runtime: ApiRuntime
    let instance: TestInstance
    let adminPool: pg.Pool
    let workerPool: pg.Pool
    let sweepPool: pg.Pool
    let redis: Redis
    let storage: ObjectStorage
    let workerDist: WorkerDist
    let ingestRunner: IngestRunner | undefined
    let reindexRunner: ReindexRunner | undefined
    let embeddingServer: http.Server
    let embeddingServerBaseUrl = ''
    let tokenA = ''
    let tokenB = ''
    let userAId = ''
    let providerId = ''
    let modelAId = ''
    let modelBId = ''
    let kbId = ''
    const control: EmbedControl = {
      failStatus: 503,
      failRemaining: 0,
      calls: [],
      successfulCalls: 0,
    }
    const rerankControl: RerankControl = {
      failStatus: 503,
      failRemaining: 0,
      delayRemaining: 0,
      delayMs: 1600,
      calls: [],
      successfulCalls: 0,
    }
    const originalRerankTimeout = process.env.KB_RERANK_TIMEOUT_MS
    process.env.KB_RERANK_TIMEOUT_MS = '1000'

    const transport: EmbeddingTransport = async (url, options) => {
      const targetUrl = new URL(url)
      const response = await fetch(`${embeddingServerBaseUrl}${targetUrl.pathname}`, {
        method: options.method,
        ...(options.headers ? { headers: options.headers } : {}),
        ...(options.body !== undefined ? { body: options.body } : {}),
      })
      const headers: Record<string, string> = {}
      response.headers.forEach((value, key) => {
        headers[key] = value
      })
      return {
        status: response.status,
        headers,
        body: Buffer.from(await response.arrayBuffer()),
      }
    }

    const rerankTransport: RerankTransport = async (url, options) => {
      const targetUrl = new URL(url)
      try {
        const response = await fetch(`${embeddingServerBaseUrl}${targetUrl.pathname}`, {
          method: options.method,
          ...(options.headers ? { headers: options.headers } : {}),
          ...(options.body !== undefined ? { body: options.body } : {}),
          signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
        })
        const headers: Record<string, string> = {}
        response.headers.forEach((value, key) => {
          headers[key] = value
        })
        return {
          status: response.status,
          headers,
          body: Buffer.from(await response.arrayBuffer()),
        }
      } catch (err) {
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
          throw new OutboundRequestError('TIMEOUT', 'rerank request timed out')
        }
        throw err
      }
    }

    const nextEmail = (tag: string): string => {
      seq += 1
      const email = `m303_${tag}_${stamp}_${seq}@example.test`
      emails.push(email)
      return email
    }

    const nextIp = (): string => {
      const ip = `203.0.113.${ipBase + ips.length}`
      ips.push(ip)
      return ip
    }

    const inject = async (
      method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
      url: string,
      opts: { payload?: unknown; headers?: Record<string, string>; ip?: string } = {},
    ): Promise<InjectResult> =>
      instance.inject({
        method,
        url,
        payload: opts.payload,
        headers: opts.headers,
        remoteAddress: opts.ip,
      })

    const authHeaders = (token: string, extra: Record<string, string> = {}) => ({
      authorization: `Bearer ${token}`,
      ...extra,
    })

    const login = async (
      email: string,
      ip: string,
    ): Promise<{ accessToken: string; userId: string }> => {
      const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
      await redis.del(`auth:rl:cooldown:${hash}`)
      const sent = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip })
      expectStatus(sent, 200)
      const code = capture.lastCodeFor(email)
      if (!code) throw new Error('captured code missing')
      const verify = await inject('POST', '/v1/auth/email/verify', {
        payload: {
          email,
          code,
          agree_terms: true,
          terms_version: '2026-12-01',
          privacy_version: '2026-12-01',
          ai_notice_version: '2026-12-01',
        },
        ip,
      })
      expectStatus(verify, 200)
      const body = verify.json() as { access_token: string; user: { id: string } }
      refreshTokens.push(cookieToken(verify))
      userIds.push(body.user.id)
      return { accessToken: body.access_token, userId: body.user.id }
    }

    const createKb = async (name: string, embeddingModelId: string): Promise<KnowledgeBaseBody> => {
      const res = await inject('POST', '/v1/knowledge-bases', {
        payload: { name, embedding_model_id: embeddingModelId },
        headers: authHeaders(tokenA),
      })
      expectStatus(res, 201)
      const kb = res.json() as KnowledgeBaseBody
      return kb
    }

    const uploadDoc = async (
      kb: string,
      token: string,
      name: string,
      content: string,
      key: string,
      extra: Record<string, unknown> = {},
    ): Promise<{ doc: DocumentBody; fileId: string }> => {
      const body = multipartBody({ name, mime: 'text/markdown', content })
      const up = await inject('POST', '/v1/files', {
        payload: body.payload,
        headers: authHeaders(token, { 'content-type': body.contentType }),
      })
      expectStatus(up, 201)
      const file = up.json() as { id: string }
      const res = await inject('POST', `/v1/knowledge-bases/${kb}/documents`, {
        payload: { file_id: file.id, ...extra },
        headers: authHeaders(token, {
          'content-type': 'application/json',
          'idempotency-key': key,
        }),
      })
      expectStatus(res, 202)
      const doc = res.json() as DocumentBody
      docIds.push(doc.id)
      return { doc, fileId: file.id }
    }

    const latestIngestJob = async (docId: string): Promise<IngestJobRow> =>
      (
        await adminPool.query<IngestJobRow>(
          `SELECT id, status::text AS status, attempt, max_attempts, progress, error_code
         FROM async_jobs
         WHERE type = 'kb_ingest' AND payload->>'document_id' = $1
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
          [docId],
        )
      ).rows[0]!

    const processDoc = async (docId: string) => {
      const job = await latestIngestJob(docId)
      const result = await ingestRunner!.processJob(job.id, userAId)
      return { job, result }
    }

    const waitDoc = async (
      docId: string,
      predicate: (doc: DocumentBody) => boolean,
      timeoutMs = 20_000,
    ): Promise<DocumentBody> => {
      const deadline = Date.now() + timeoutMs
      let last: DocumentBody | undefined
      while (Date.now() < deadline) {
        const res = await inject('GET', `/v1/documents/${docId}`, {
          headers: authHeaders(tokenA),
        })
        expectStatus(res, 200)
        last = res.json() as DocumentBody
        if (predicate(last)) return last
        await delay(100)
      }
      throw new Error(`document ${docId} did not reach expected state: ${JSON.stringify(last)}`)
    }

    const listChunks = async (
      docId: string,
      query = '',
    ): Promise<{
      items: ChunkBody[]
      next_cursor: string | null
    }> => {
      const res = await inject('GET', `/v1/documents/${docId}/chunks${query}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(res, 200)
      return res.json() as { items: ChunkBody[]; next_cursor: string | null }
    }

    const usageForModel = async (
      source: 'kb_ingest_embedding' | 'kb_query_embedding' | 'kb_rerank',
      modelId: string,
    ) =>
      (
        await adminPool.query<{
          id: string
          input_tokens: string
          usage_estimated: boolean
          calls: number
          status: string
          request_id: string | null
        }>(
          `SELECT id, input_tokens, usage_estimated, calls, status::text AS status, request_id
         FROM usage_events
         WHERE user_id = $1 AND source = $2::usage_source AND model_id = $3
         ORDER BY created_at ASC, id ASC`,
          [userAId, source, modelId],
        )
      ).rows

    beforeAll(async () => {
      embeddingServer = http.createServer((req, res) => {
        void (async () => {
          let raw = ''
          for await (const chunk of req) raw += String(chunk)
          if (req.method === 'POST' && req.url?.endsWith('/rerank')) {
            let rerankParsed: {
              model?: unknown
              query?: unknown
              documents?: unknown
              top_n?: unknown
            } = {}
            try {
              rerankParsed = JSON.parse(raw) as typeof rerankParsed
            } catch {
              res.writeHead(400, { 'content-type': 'application/json' })
              res.end(JSON.stringify({ error: { message: 'invalid json' } }))
              return
            }
            const model = typeof rerankParsed.model === 'string' ? rerankParsed.model : ''
            const query = typeof rerankParsed.query === 'string' ? rerankParsed.query : ''
            const documents = Array.isArray(rerankParsed.documents)
              ? rerankParsed.documents.map((item) => String(item))
              : []
            const topN =
              typeof rerankParsed.top_n === 'number' ? rerankParsed.top_n : documents.length
            const auth = req.headers.authorization
            rerankControl.calls.push({
              model,
              query,
              documents,
              top_n: topN,
              authorization: typeof auth === 'string' ? auth : undefined,
            })
            if (rerankControl.failRemaining > 0) {
              rerankControl.failRemaining -= 1
              res.writeHead(rerankControl.failStatus, { 'content-type': 'application/json' })
              res.end(JSON.stringify({ error: { message: 'injected rerank failure' } }))
              return
            }
            if (rerankControl.delayRemaining > 0) {
              rerankControl.delayRemaining -= 1
              await delay(rerankControl.delayMs)
            }
            if (res.destroyed || res.writableEnded) return
            const results = documents.map((document, index) => ({
              index,
              score: document.includes('重排置顶')
                ? 0.95
                : document.includes('重排末尾')
                  ? 0.05
                  : 0.5,
            }))
            const promptTokens =
              Array.from(query).length +
              documents.reduce((sum, document) => sum + Array.from(document).length, 0)
            rerankControl.successfulCalls += 1
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(
              JSON.stringify({
                id: 'rerank-local',
                model,
                results,
                usage: { prompt_tokens: promptTokens, total_tokens: promptTokens },
              }),
            )
            return
          }
          if (req.method !== 'POST' || req.url !== '/embeddings') {
            res.writeHead(404, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { message: 'not found' } }))
            return
          }
          let parsed: { model?: unknown; input?: unknown } = {}
          try {
            parsed = JSON.parse(raw) as { model?: unknown; input?: unknown }
          } catch {
            res.writeHead(400, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { message: 'invalid json' } }))
            return
          }
          const model = typeof parsed.model === 'string' ? parsed.model : ''
          const input = Array.isArray(parsed.input)
            ? parsed.input.map((item) => String(item))
            : [String(parsed.input ?? '')]
          const auth = req.headers.authorization
          control.calls.push({
            url: req.url ?? '',
            model,
            input,
            authorization: typeof auth === 'string' ? auth : undefined,
          })
          if (control.failRemaining > 0) {
            control.failRemaining -= 1
            res.writeHead(control.failStatus, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { message: 'injected embedding failure' } }))
            return
          }
          const dim = model.endsWith('-b') ? 6 : 4
          const vectors = input.map((text) => deterministicVector(text, dim, model))
          const promptTokens = input.reduce((sum, text) => sum + Array.from(text).length, 0)
          control.successfulCalls += 1
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              object: 'list',
              data: vectors.map((embedding, index) => ({
                object: 'embedding',
                index,
                embedding,
              })),
              model,
              usage: { prompt_tokens: promptTokens, total_tokens: promptTokens },
            }),
          )
        })().catch(() => {
          if (!res.headersSent) res.writeHead(500)
          res.end()
        })
      })
      await new Promise<void>((resolve) => embeddingServer.listen(0, '127.0.0.1', resolve))
      const address = embeddingServer.address()
      if (!address || typeof address === 'string')
        throw new Error('embedding server address missing')
      embeddingServerBaseUrl = `http://127.0.0.1:${address.port}`

      runtime = await createApp({
        mailProvider: capture,
        kb: {
          embeddingTransport: transport,
          embeddingRetryDelaysMs: [5, 10],
          rerankTransport,
        },
      })
      instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
      await instance.ready()
      const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
      adminPool = new Pool({ connectionString: adminUrl, max: 6 })
      workerPool = new Pool({ connectionString: runtime.config.DATABASE_URL, max: 6 })
      sweepPool = new Pool({
        connectionString:
          process.env.MAINTENANCE_DATABASE_URL ??
          runtime.config.MAINTENANCE_DATABASE_URL ??
          runtime.config.DATABASE_URL,
        max: 2,
      })
      redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })
      storage = new ObjectStorage({
        endpoint: runtime.config.S3_ENDPOINT,
        bucket: runtime.config.S3_BUCKET,
        region: runtime.config.S3_REGION,
        forcePathStyle: runtime.config.S3_FORCE_PATH_STYLE,
        accessKeyId: runtime.config.S3_ACCESS_KEY_ID,
        secretAccessKey: runtime.config.S3_SECRET_ACCESS_KEY,
      })
      await storage.ensureBucket()
      workerDist = await loadWorkerDist()

      const a = await login(nextEmail('a'), nextIp())
      const b = await login(nextEmail('b'), nextIp())
      tokenA = a.accessToken
      tokenB = b.accessToken
      userAId = a.userId

      const providerRes = await inject('POST', '/v1/providers', {
        payload: {
          vendor_option: 'deepseek',
          api_key: 'm303-placeholder-provider-key-0123456789',
          verify: false,
        },
        headers: authHeaders(tokenA),
      })
      expectStatus(providerRes, 201)
      providerId = (providerRes.json() as { id: string }).id
      await adminPool.query(
        `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
        [providerId],
      )
      const createModel = async (name: string, modelKey: string, dim: number): Promise<string> => {
        const res = await inject('POST', '/v1/models', {
          payload: {
            name,
            provider_id: providerId,
            model_key: modelKey,
            type: 'embedding',
            embedding_dim: dim,
          },
          headers: authHeaders(tokenA),
        })
        expectStatus(res, 201)
        return (res.json() as { id: string }).id
      }
      modelAId = await createModel('M3-03 嵌入模型 A', 'm303-embed-a', 4)
      modelBId = await createModel('M3-03 嵌入模型 B', 'm303-embed-b', 6)
      const kb = await createKb('M3-03 索引测试知识库', modelAId)
      kbId = kb.id

      ingestRunner = workerDist.createKbIngestRunner({
        pool: workerPool,
        sweepPool,
        storage,
        redisUrl: runtime.config.REDIS_URL,
        timeoutMs: 15_000,
        memoryMb: 512,
        concurrency: 2,
        retryBackoffSeconds: [1, 1, 1],
        embeddingTransport: transport,
        embedTimeoutMs: 10_000,
      })
      reindexRunner = workerDist.createKbReindexRunner({
        pool: workerPool,
        sweepPool,
        redisUrl: runtime.config.REDIS_URL,
        concurrency: 1,
        retryBackoffSeconds: [1, 1, 1],
        embeddingTransport: transport,
        embedTimeoutMs: 10_000,
      })
    }, 60_000)

    afterAll(async () => {
      if (originalRerankTimeout === undefined) delete process.env.KB_RERANK_TIMEOUT_MS
      else process.env.KB_RERANK_TIMEOUT_MS = originalRerankTimeout
      await ingestRunner?.close().catch(() => undefined)
      await reindexRunner?.close().catch(() => undefined)
      embeddingServer?.closeAllConnections?.()
      if (embeddingServer)
        await new Promise<void>((resolve) => embeddingServer.close(() => resolve()))
      if (adminPool && userIds.length > 0) {
        const files = await adminPool
          .query<{ object_key: string }>(
            'SELECT object_key FROM files WHERE user_id = ANY($1::uuid[])',
            [userIds],
          )
          .catch(() => ({ rows: [] as Array<{ object_key: string }> }))
        for (const row of files.rows) {
          await storage?.deleteObject(row.object_key).catch(() => undefined)
        }
        if (docIds.length > 0) {
          await adminPool
            .query('DELETE FROM outbox WHERE aggregate_id = ANY($1::uuid[])', [docIds])
            .catch(() => undefined)
        }
        await adminPool
          .query('DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])', [userIds])
          .catch(() => undefined)
        await adminPool
          .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
          .catch(() => undefined)
      }
      if (redis && runtime) {
        for (const email of emails) {
          const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
          await redis
            .del(
              `auth:code:${hash}`,
              `auth:lock:${hash}`,
              `auth:rl:cooldown:${hash}`,
              `auth:rl:email:hour:${hash}`,
              `auth:rl:email:day:${hash}`,
              `auth:rl:ip:hour:${hash}`,
            )
            .catch(() => undefined)
        }
        for (const ip of ips) {
          const hash = hashValueHex(ip, runtime.config.EMAIL_HMAC_KEY, 'ip')
          await redis
            .del(`auth:rl:ip:hour:${hash}`, `auth:rl:ip:day:${hash}`)
            .catch(() => undefined)
        }
      }
      for (const token of refreshTokens) {
        const hash = createHash('sha256').update(token).digest('hex')
        await redis?.del(`auth:refresh:used:${hash}`).catch(() => undefined)
      }
      await redis?.quit().catch(() => undefined)
      await Promise.all([
        workerPool?.end().catch(() => undefined),
        sweepPool?.end().catch(() => undefined),
      ])
      await adminPool?.end().catch(() => undefined)
      await runtime?.close().catch(() => undefined)
    })

    it('indexes chunks with embeddings/fulltext/usage and supports search-test with history', async () => {
      control.failRemaining = 0
      const content = [
        '# 退款政策',
        '退款政策规定订单签收后七日内可以申请无理由退款。退款金额原路退回支付账户。',
        '',
        '## 物流说明',
        '快递通常在三到五个工作日送达。偏远地区可能需要额外一到两天。',
        '',
        '## 发票与售后',
        '电子发票在订单完成后自动开具。Refund policy allows returns within 7 days.',
      ].join('\n')
      const { doc } = await uploadDoc(kbId, tokenA, 'm303-main.md', content, `m303-main-${stamp}`)
      expect(doc.status).toBe('pending')
      const { job, result } = await processDoc(doc.id)
      expect(result).toMatchObject({
        processed: true,
        jobId: job.id,
        documentId: doc.id,
        status: 'indexed',
      })
      const indexed = await waitDoc(doc.id, (d) => d.status === 'indexed')
      expect(indexed.chunk_count).toBeGreaterThan(0)
      expect(indexed.char_count).toBeGreaterThan(0)
      expect(indexed.progress).toBe(100)

      const chunkList = await listChunks(doc.id)
      expect(chunkList.items).toHaveLength(indexed.chunk_count)
      expect(chunkList.items.map((chunk) => chunk.seq)).toEqual(
        Array.from({ length: indexed.chunk_count }, (_value, index) => index + 1),
      )
      expect(chunkList.items.every((chunk) => chunk.content.trim().length > 0)).toBe(true)
      expect(chunkList.items.every((chunk) => chunk.embedding_model_id === modelAId)).toBe(true)
      expect(chunkList.items.every((chunk) => chunk.embedding_dim === 4)).toBe(true)
      expect(chunkList.items.every((chunk) => chunk.token_count >= 1)).toBe(true)

      const dbChunk = await adminPool.query<{
        total: number
        dims: number
        fulltext: number
      }>(
        `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE vector_dims(embedding) = 4)::int AS dims,
              count(*) FILTER (WHERE search_tsv @@ to_tsquery('simple', '退款'))::int AS fulltext
       FROM kb_chunks
       WHERE document_id = $1 AND user_id = $2 AND embedding_model_id = $3`,
        [doc.id, userAId, modelAId],
      )
      expect(dbChunk.rows[0]?.total).toBe(indexed.chunk_count)
      expect(dbChunk.rows[0]?.dims).toBe(indexed.chunk_count)
      expect(dbChunk.rows[0]?.fulltext).toBeGreaterThan(0)
      const vectorIndex = await adminPool.query<{ indexname: string; indexdef: string }>(
        `SELECT indexname, indexdef FROM pg_indexes
       WHERE tablename = 'kb_chunks' AND indexname = 'kb_chunks_embedding_hnsw_4_idx'`,
      )
      expect(vectorIndex.rows).toHaveLength(1)
      expect(vectorIndex.rows[0]?.indexdef).toContain('embedding_dim = 4')

      const ingestUsage = await usageForModel('kb_ingest_embedding', modelAId)
      expect(ingestUsage.length).toBeGreaterThanOrEqual(1)
      expect(ingestUsage.every((row) => row.status === 'succeeded')).toBe(true)
      expect(ingestUsage.every((row) => row.usage_estimated === false)).toBe(true)
      expect(ingestUsage.reduce((sum, row) => sum + Number(row.input_tokens), 0)).toBeGreaterThan(0)
      const counter = await adminPool.query<{ tokens_used: string }>(
        `SELECT tokens_used FROM usage_monthly_budget_counters WHERE user_id = $1`,
        [userAId],
      )
      expect(Number(counter.rows[0]?.tokens_used ?? 0)).toBeGreaterThan(0)

      const beforeQueryUsage = (await usageForModel('kb_query_embedding', modelAId)).length
      const searchRes = await inject('POST', `/v1/knowledge-bases/${kbId}/search-test`, {
        payload: { query: '退款' },
        headers: authHeaders(tokenA, { 'content-type': 'application/json' }),
      })
      expectStatus(searchRes, 200)
      const search = searchRes.json() as SearchTestBody
      expect(search.duration_ms).toBeGreaterThanOrEqual(0)
      expect(search.items.length).toBeGreaterThan(0)
      const refundItem = search.items.find((item) => item.content.includes('退款'))
      expect(refundItem).toBeDefined()
      expect(refundItem?.doc_id).toBe(doc.id)
      expect(refundItem?.doc_name).toBe(indexed.name)
      expect(refundItem?.seq).toBeGreaterThanOrEqual(1)
      expect(typeof refundItem?.score).toBe('number')
      expect(refundItem?.score_detail).toBeTypeOf('object')
      const queryUsage = await usageForModel('kb_query_embedding', modelAId)
      expect(queryUsage.length).toBe(beforeQueryUsage + 1)
      expect(queryUsage.at(-1)?.usage_estimated).toBe(false)
      expect(Number(queryUsage.at(-1)?.input_tokens ?? 0)).toBeGreaterThan(0)
      const history = await adminPool.query<{
        query: string
        config_snapshot: Record<string, unknown>
        results: unknown[]
        duration_ms: number
      }>(
        `SELECT query, config_snapshot, results, duration_ms
       FROM kb_test_history
       WHERE kb_id = $1 AND user_id = $2
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
        [kbId, userAId],
      )
      expect(history.rows[0]?.query).toBe('退款')
      expect(history.rows[0]?.config_snapshot.search_mode).toBe('mixed')
      expect(Array.isArray(history.rows[0]?.results)).toBe(true)
      expect(history.rows[0]?.duration_ms).toBeGreaterThanOrEqual(0)

      const crossSearch = await inject('POST', `/v1/knowledge-bases/${kbId}/search-test`, {
        payload: { query: '退款' },
        headers: authHeaders(tokenB, { 'content-type': 'application/json' }),
      })
      expectStatus(crossSearch, 404)
    }, 40_000)

    it('supports manual chunk insert/edit/delete with re-embedding, failure safety and pagination', async () => {
      control.failRemaining = 0
      const docList = await inject('GET', `/v1/knowledge-bases/${kbId}/documents`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(docList, 200)
      const docs = (docList.json() as { items: DocumentBody[] }).items
      const doc = docs.find((item) => item.name === 'm303-main.md')
      if (!doc) throw new Error('main document missing')
      const original = await listChunks(doc.id)
      expect(original.items.length).toBeGreaterThan(0)

      const insertContent = '手工插入：退款政策支持特殊审批流程。'
      const insertRes = await inject('POST', `/v1/documents/${doc.id}/chunks`, {
        payload: { after_seq: 1, content: insertContent },
        headers: authHeaders(tokenA, { 'content-type': 'application/json' }),
      })
      expectStatus(insertRes, 200)
      const inserted = insertRes.json() as ChunkBody
      expect(inserted.seq).toBe(1)
      expect(inserted.content).toBe(insertContent)
      expect(inserted.metadata?.manual).toBe(true)
      expect(inserted.embedding_model_id).toBe(modelAId)
      expect(inserted.embedding_dim).toBe(4)
      expect(inserted.token_count).toBeGreaterThan(0)

      const afterInsert = await listChunks(doc.id)
      expect(afterInsert.items).toHaveLength(original.items.length + 1)
      expect(afterInsert.items[0]?.id).toBe(inserted.id)
      expect(afterInsert.items.map((chunk) => chunk.seq)).toEqual(
        Array.from({ length: original.items.length + 1 }, (_value, index) => index + 1),
      )
      expect(afterInsert.items[1]?.id).toBe(original.items[0]?.id)
      const docAfterInsert = await inject('GET', `/v1/documents/${doc.id}`, {
        headers: authHeaders(tokenA),
      })
      expect((docAfterInsert.json() as DocumentBody).chunk_count).toBe(original.items.length + 1)

      const page1 = await listChunks(doc.id, '?limit=1')
      expect(page1.items).toHaveLength(1)
      expect(page1.next_cursor).toBeTruthy()
      const page2 = await listChunks(
        doc.id,
        `?limit=1&cursor=${encodeURIComponent(String(page1.next_cursor))}`,
      )
      expect(page2.items).toHaveLength(1)
      expect(page2.items[0]?.seq).toBe(2)

      const beforeEditUsage = (await usageForModel('kb_ingest_embedding', modelAId)).length
      const editedContent = '手工修改：物流说明与退款政策更新。'
      const patchRes = await inject('PATCH', `/v1/chunks/${inserted.id}`, {
        payload: { content: editedContent },
        headers: authHeaders(tokenA, { 'content-type': 'application/json' }),
      })
      expectStatus(patchRes, 200)
      const edited = patchRes.json() as ChunkBody
      expect(edited.content).toBe(editedContent)
      expect(edited.metadata?.manual).toBe(true)
      expect(edited.embedding_model_id).toBe(modelAId)
      const editUsage = await usageForModel('kb_ingest_embedding', modelAId)
      expect(editUsage.length).toBe(beforeEditUsage + 1)

      const updatedRow = await adminPool.query<{ content: string; fulltext: boolean }>(
        `SELECT content, search_tsv @@ to_tsquery('simple', '手工') AS fulltext
       FROM kb_chunks WHERE id = $1`,
        [inserted.id],
      )
      expect(updatedRow.rows[0]?.content).toBe(editedContent)
      expect(updatedRow.rows[0]?.fulltext).toBe(true)

      // Embedding failure must not overwrite the old content or record a usage event.
      const usageBeforeFailure = (await usageForModel('kb_ingest_embedding', modelAId)).length
      control.failStatus = 503
      control.failRemaining = 3
      const failedPatch = await inject('PATCH', `/v1/chunks/${inserted.id}`, {
        payload: { content: '不应保存的失败修改' },
        headers: authHeaders(tokenA, { 'content-type': 'application/json' }),
      })
      expectStatus(failedPatch, 502)
      expect(errorCode(failedPatch)).toBe('EMBEDDING_FAILED')
      const unchanged = await listChunks(doc.id)
      expect(unchanged.items.find((chunk) => chunk.id === inserted.id)?.content).toBe(editedContent)
      expect((await usageForModel('kb_ingest_embedding', modelAId)).length).toBe(usageBeforeFailure)
      control.failRemaining = 0

      const deleteRes = await inject('DELETE', `/v1/chunks/${inserted.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(deleteRes, 204)
      const afterDelete = await listChunks(doc.id)
      expect(afterDelete.items).toHaveLength(original.items.length)
      expect(afterDelete.items.map((chunk) => chunk.seq)).toEqual(
        Array.from({ length: original.items.length }, (_value, index) => index + 1),
      )
      expect(afterDelete.items.some((chunk) => chunk.id === inserted.id)).toBe(false)
      const docAfterDelete = await inject('GET', `/v1/documents/${doc.id}`, {
        headers: authHeaders(tokenA),
      })
      expect((docAfterDelete.json() as DocumentBody).chunk_count).toBe(original.items.length)

      const crossChunks = await inject('GET', `/v1/documents/${doc.id}/chunks`, {
        headers: authHeaders(tokenB),
      })
      expectStatus(crossChunks, 404)
      const crossPatch = await inject('PATCH', `/v1/chunks/${original.items[0]!.id}`, {
        payload: { content: '越权修改' },
        headers: authHeaders(tokenB, { 'content-type': 'application/json' }),
      })
      expectStatus(crossPatch, 404)
    }, 40_000)

    it('retries transient embedding batches and records usage only after success', async () => {
      control.failStatus = 503
      control.failRemaining = 2
      const beforeCalls = control.calls.length
      const { doc } = await uploadDoc(
        kbId,
        tokenA,
        'm303-batch-retry.md',
        '# 批次重试\n嵌入批次在两次临时失败后应当自动重试成功。',
        `m303-batch-retry-${stamp}`,
      )
      const { job, result } = await processDoc(doc.id)
      expect(result).toMatchObject({ processed: true, status: 'indexed' })
      expect(control.calls.length - beforeCalls).toBe(3)
      const indexed = await waitDoc(doc.id, (d) => d.status === 'indexed')
      expect(indexed.chunk_count).toBeGreaterThan(0)
      const jobRow = await latestIngestJob(doc.id)
      expect(jobRow.status).toBe('succeeded')
      expect(jobRow.attempt).toBe(1)
      const usage = await adminPool.query<{ total: number; tokens: string }>(
        `SELECT count(*)::int AS total, COALESCE(sum(input_tokens), 0)::text AS tokens
       FROM usage_events
       WHERE user_id = $1 AND request_id = $2 AND source = 'kb_ingest_embedding'`,
        [userAId, job.id],
      )
      expect(usage.rows[0]?.total).toBe(1)
      expect(Number(usage.rows[0]?.tokens ?? 0)).toBeGreaterThan(0)
      expect(control.failRemaining).toBe(0)
    }, 40_000)

    it('schedules a retryable job when embedding keeps failing and recovers on the next attempt', async () => {
      control.failStatus = 503
      control.failRemaining = 100
      const { doc } = await uploadDoc(
        kbId,
        tokenA,
        'm303-job-retry.md',
        '# 任务重试\n嵌入持续失败时任务应可重试恢复。',
        `m303-job-retry-${stamp}`,
      )
      const first = await processDoc(doc.id)
      expect(first.result).toMatchObject({
        processed: false,
        reason: 'retry_scheduled',
        errorCode: 'EMBEDDING_FAILED',
      })
      const failedAttempt = await latestIngestJob(doc.id)
      expect(failedAttempt.status).toBe('queued')
      expect(failedAttempt.attempt).toBe(1)
      expect(failedAttempt.error_code).toBe('EMBEDDING_FAILED')
      const docWhileRetry = await waitDoc(doc.id, (d) => d.status === 'processing')
      expect(docWhileRetry.chunk_count).toBe(0)
      const chunksBefore = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM kb_chunks WHERE document_id = $1',
        [doc.id],
      )
      expect(chunksBefore.rows[0]?.total).toBe(0)
      const usageBefore = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM usage_events
       WHERE user_id = $1 AND request_id = $2 AND source = 'kb_ingest_embedding'`,
        [userAId, failedAttempt.id],
      )
      expect(usageBefore.rows[0]?.total).toBe(0)

      control.failRemaining = 0
      await adminPool.query(
        `UPDATE async_jobs SET run_after = now() - interval '1 second' WHERE id = $1`,
        [failedAttempt.id],
      )
      const second = await processDoc(doc.id)
      expect(second.result).toMatchObject({ processed: true, status: 'indexed' })
      const recoveredJob = await latestIngestJob(doc.id)
      expect(recoveredJob.id).toBe(failedAttempt.id)
      expect(recoveredJob.status).toBe('succeeded')
      expect(recoveredJob.attempt).toBe(2)
      expect(recoveredJob.progress).toBe(100)
      const indexed = await waitDoc(doc.id, (d) => d.status === 'indexed')
      expect(indexed.chunk_count).toBeGreaterThan(0)
      const usageAfter = await adminPool.query<{ total: number; tokens: string }>(
        `SELECT count(*)::int AS total, COALESCE(sum(input_tokens), 0)::text AS tokens
       FROM usage_events
       WHERE user_id = $1 AND request_id = $2 AND source = 'kb_ingest_embedding'`,
        [userAId, failedAttempt.id],
      )
      expect(usageAfter.rows[0]?.total).toBe(1)
      expect(Number(usageAfter.rows[0]?.tokens ?? 0)).toBeGreaterThan(0)
    }, 40_000)

    it('reindexes all documents to a new embedding model and blocks search with KB_REINDEXING', async () => {
      control.failRemaining = 0
      const docsRes = await inject('GET', `/v1/knowledge-bases/${kbId}/documents?limit=100`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(docsRes, 200)
      const docs = (docsRes.json() as { items: DocumentBody[] }).items
      const indexedDocs = docs.filter((doc) => doc.status === 'indexed')
      expect(indexedDocs.length).toBeGreaterThanOrEqual(3)
      const beforeChunks = await adminPool.query<{
        total: number
        models: number
      }>(
        `SELECT count(*)::int AS total, count(DISTINCT embedding_model_id)::int AS models
       FROM kb_chunks WHERE kb_id = $1 AND user_id = $2`,
        [kbId, userAId],
      )
      expect(beforeChunks.rows[0]?.models).toBe(1)

      const missingConfirm = await inject('POST', `/v1/knowledge-bases/${kbId}/reindex`, {
        payload: { embedding_model_id: modelBId },
        headers: authHeaders(tokenA, { 'content-type': 'application/json' }),
      })
      expectStatus(missingConfirm, 400)
      expect(errorCode(missingConfirm)).toBe('VALIDATION_ERROR')
      const sameModel = await inject('POST', `/v1/knowledge-bases/${kbId}/reindex`, {
        payload: { embedding_model_id: modelAId, confirm: true },
        headers: authHeaders(tokenA, { 'content-type': 'application/json' }),
      })
      expectStatus(sameModel, 400)
      expect(errorCode(sameModel)).toBe('VALIDATION_ERROR')

      const reindexRes = await inject('POST', `/v1/knowledge-bases/${kbId}/reindex`, {
        payload: { embedding_model_id: modelBId, confirm: true },
        headers: authHeaders(tokenA, { 'content-type': 'application/json' }),
      })
      expectStatus(reindexRes, 202)
      const job = reindexRes.json() as JobBody
      expect(job.type).toBe('kb_reindex')
      expect(job.status).toBe('queued')
      expect(job.max_attempts).toBe(3)
      const kbDuring = await inject('GET', `/v1/knowledge-bases/${kbId}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(kbDuring, 200)
      const kbBody = kbDuring.json() as KnowledgeBaseBody
      expect(kbBody.status).toBe('reindexing')
      expect(kbBody.embedding_model_id).toBe(modelBId)
      expect(kbBody.reindex_from_model_id).toBe(modelAId)
      expect(kbBody.reindex_job_id).toBe(job.id)

      const callsBeforeBlockedSearch = control.calls.length
      const blockedSearch = await inject('POST', `/v1/knowledge-bases/${kbId}/search-test`, {
        payload: { query: '退款' },
        headers: authHeaders(tokenA, { 'content-type': 'application/json' }),
      })
      expectStatus(blockedSearch, 409)
      expect(errorCode(blockedSearch)).toBe('KB_REINDEXING')
      expect(control.calls.length).toBe(callsBeforeBlockedSearch)

      const reindexResult = await reindexRunner!.processJob(job.id, userAId)
      expect(reindexResult.processed).toBe(true)
      expect(reindexResult.kbId).toBe(kbId)
      expect(reindexResult.documents).toBe(indexedDocs.length)

      const kbAfterRes = await inject('GET', `/v1/knowledge-bases/${kbId}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(kbAfterRes, 200)
      const kbAfter = kbAfterRes.json() as KnowledgeBaseBody
      expect(kbAfter.status).toBe('ready')
      expect(kbAfter.embedding_model_id).toBe(modelBId)
      expect(kbAfter.reindex_from_model_id).toBeNull()
      expect(kbAfter.reindex_job_id).toBeNull()
      const jobRow = await adminPool.query<{
        status: string
        progress: number
        result: Record<string, unknown>
      }>(`SELECT status::text AS status, progress, result FROM async_jobs WHERE id = $1`, [job.id])
      expect(jobRow.rows[0]).toMatchObject({ status: 'succeeded', progress: 100 })
      expect(jobRow.rows[0]?.result.embedding_dim).toBe(6)

      const afterChunks = await adminPool.query<{
        total: number
        model_b: number
        dim_b: number
        model_a: number
      }>(
        `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE embedding_model_id = $3 AND embedding_dim = 6)::int AS model_b,
              count(*) FILTER (WHERE vector_dims(embedding) = 6)::int AS dim_b,
              count(*) FILTER (WHERE embedding_model_id = $4)::int AS model_a
       FROM kb_chunks WHERE kb_id = $1 AND user_id = $2`,
        [kbId, userAId, modelBId, modelAId],
      )
      expect(afterChunks.rows[0]?.total).toBeGreaterThan(0)
      expect(afterChunks.rows[0]?.model_b).toBe(afterChunks.rows[0]?.total)
      expect(afterChunks.rows[0]?.dim_b).toBe(afterChunks.rows[0]?.total)
      expect(afterChunks.rows[0]?.model_a).toBe(0)
      for (const doc of indexedDocs) {
        const docChunks = await listChunks(doc.id)
        expect(docChunks.items.every((chunk) => chunk.embedding_model_id === modelBId)).toBe(true)
        expect(docChunks.items.every((chunk) => chunk.embedding_dim === 6)).toBe(true)
        expect(docChunks.items.some((chunk) => chunk.metadata?.manual === true)).toBe(false)
        const docAfter = await inject('GET', `/v1/documents/${doc.id}`, {
          headers: authHeaders(tokenA),
        })
        const docBody = docAfter.json() as DocumentBody
        expect(docBody.generation).toBe(doc.generation + 1)
        expect(docBody.chunk_count).toBe(docChunks.items.length)
      }
      const index6 = await adminPool.query<{ indexname: string; indexdef: string }>(
        `SELECT indexname, indexdef FROM pg_indexes
       WHERE tablename = 'kb_chunks' AND indexname = 'kb_chunks_embedding_hnsw_6_idx'`,
      )
      expect(index6.rows).toHaveLength(1)
      expect(index6.rows[0]?.indexdef).toContain('embedding_dim = 6')
      const audit = await adminPool.query<{ action: string; result: string }>(
        `SELECT action, result FROM audit_logs
       WHERE user_id = $1 AND action IN ('kb.reindex', 'kb.document.reindexed')
         AND metadata->>'kb_id' = $2`,
        [userAId, kbId],
      )
      expect(
        audit.rows.some((row) => row.action === 'kb.reindex' && row.result === 'success'),
      ).toBe(true)
      expect(
        audit.rows.filter((row) => row.action === 'kb.document.reindexed').length,
      ).toBeGreaterThanOrEqual(indexedDocs.length)

      const ingestUsageB = await usageForModel('kb_ingest_embedding', modelBId)
      expect(ingestUsageB.length).toBeGreaterThan(0)
      const queryUsageBefore = (await usageForModel('kb_query_embedding', modelBId)).length
      const searchAfter = await inject('POST', `/v1/knowledge-bases/${kbId}/search-test`, {
        payload: { query: '退款' },
        headers: authHeaders(tokenA, { 'content-type': 'application/json' }),
      })
      expectStatus(searchAfter, 200)
      const searchBody = searchAfter.json() as SearchTestBody
      expect(searchBody.items.some((item) => item.content.includes('退款'))).toBe(true)
      const queryUsageAfter = await usageForModel('kb_query_embedding', modelBId)
      expect(queryUsageAfter.length).toBe(queryUsageBefore + 1)
      const latestHistory = await adminPool.query<{ config_snapshot: Record<string, unknown> }>(
        `SELECT config_snapshot FROM kb_test_history
       WHERE kb_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [kbId],
      )
      expect(latestHistory.rows[0]?.config_snapshot.embedding_model_id).toBe(modelBId)
    }, 60_000)

    it('deletes a knowledge base with cascade cleanup and cancels active ingest/reindex jobs', async () => {
      control.failRemaining = 0
      const kb2 = await createKb('M3-03 删除测试知识库', modelAId)
      const { doc, fileId } = await uploadDoc(
        kb2.id,
        tokenA,
        'm303-delete.md',
        '# 删除测试\n此文档用于验证知识库级联删除。',
        `m303-delete-${stamp}`,
      )
      const reindexRes = await inject('POST', `/v1/knowledge-bases/${kb2.id}/reindex`, {
        payload: { embedding_model_id: modelBId, confirm: true },
        headers: authHeaders(tokenA, { 'content-type': 'application/json' }),
      })
      expectStatus(reindexRes, 202)
      const reindexJob = reindexRes.json() as JobBody
      const ingestJob = await latestIngestJob(doc.id)
      const outboxBefore = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM outbox
       WHERE aggregate_type = 'kb_document' AND aggregate_id = $1 AND status = 'pending'`,
        [doc.id],
      )
      expect(outboxBefore.rows[0]?.total).toBe(1)

      const crossDelete = await inject('DELETE', `/v1/knowledge-bases/${kb2.id}`, {
        headers: authHeaders(tokenB),
      })
      expectStatus(crossDelete, 404)
      const deleted = await inject('DELETE', `/v1/knowledge-bases/${kb2.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(deleted, 204)
      const kbGone = await inject('GET', `/v1/knowledge-bases/${kb2.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(kbGone, 404)

      const db = await adminPool.query<{
        kb_rows: number
        docs: number
        staging: number
        chunks: number
        history: number
        outbox: number
        file_status: string
        cleanup_jobs: number
      }>(
        `SELECT
         (SELECT count(*)::int FROM knowledge_bases WHERE id = $1) AS kb_rows,
         (SELECT count(*)::int FROM kb_documents WHERE kb_id = $1) AS docs,
         (SELECT count(*)::int FROM kb_document_staging WHERE kb_id = $1) AS staging,
         (SELECT count(*)::int FROM kb_chunks WHERE kb_id = $1) AS chunks,
         (SELECT count(*)::int FROM kb_test_history WHERE kb_id = $1) AS history,
         (SELECT count(*)::int FROM outbox WHERE aggregate_id = $2) AS outbox,
         (SELECT status::text FROM files WHERE id = $3) AS file_status,
         (SELECT count(*)::int FROM cleanup_jobs WHERE resource_id = $3::text) AS cleanup_jobs`,
        [kb2.id, doc.id, fileId],
      )
      expect(db.rows[0]).toEqual({
        kb_rows: 0,
        docs: 0,
        staging: 0,
        chunks: 0,
        history: 0,
        outbox: 0,
        file_status: 'deleted',
        cleanup_jobs: 1,
      })
      const jobs = await adminPool.query<{
        id: string
        type: string
        status: string
        error_code: string | null
        finished_at: Date | null
      }>(
        `SELECT id, type::text AS type, status::text AS status, error_code, finished_at
       FROM async_jobs WHERE user_id = $1 AND id = ANY($2::uuid[])
       ORDER BY type`,
        [userAId, [ingestJob.id, reindexJob.id]],
      )
      expect(jobs.rows).toHaveLength(2)
      expect(jobs.rows.every((row) => row.status === 'canceled')).toBe(true)
      expect(jobs.rows.every((row) => row.error_code === 'CANCELED')).toBe(true)
      expect(jobs.rows.every((row) => row.finished_at !== null)).toBe(true)
      const audits = await adminPool.query<{ action: string }>(
        `SELECT action FROM audit_logs
       WHERE user_id = $1 AND action IN ('kb.delete', 'kb.jobs.canceled')
         AND metadata->>'kb_id' = $2`,
        [userAId, kb2.id],
      )
      expect(audits.rows.some((row) => row.action === 'kb.delete')).toBe(true)
      expect(audits.rows.some((row) => row.action === 'kb.jobs.canceled')).toBe(true)

      const crossReindex = await inject('POST', `/v1/knowledge-bases/${kbId}/reindex`, {
        payload: { embedding_model_id: modelAId, confirm: true },
        headers: authHeaders(tokenB, { 'content-type': 'application/json' }),
      })
      expectStatus(crossReindex, 404)
      const crossDeleteMain = await inject('DELETE', `/v1/knowledge-bases/${kbId}`, {
        headers: authHeaders(tokenB),
      })
      expectStatus(crossDeleteMain, 404)
    }, 40_000)

    it('persists search config, fuses weighted RRF, respects document enablement and budgets', async () => {
      control.failRemaining = 0
      const kb7 = await createKb('M3-07 搜索配置知识库', modelAId)
      const authJson = authHeaders(tokenA, { 'content-type': 'application/json' })
      const defaultsRes = await inject('GET', `/v1/knowledge-bases/${kb7.id}/search-config`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(defaultsRes, 200)
      const defaults = defaultsRes.json() as SearchConfigBody
      expect(defaults).toMatchObject({
        search_mode: 'mixed',
        embedding_weight: 0.5,
        using_rerank: false,
        rerank_model_id: null,
        rerank_candidate_num: 30,
        rerank_weight: 0.5,
        limit: 5000,
        similarity: 0,
        query_extension: false,
        query_extension_model_id: null,
        query_extension_prompt: null,
      })
      expect(typeof defaults.updated_at).toBe('string')

      const crossGet = await inject('GET', `/v1/knowledge-bases/${kb7.id}/search-config`, {
        headers: authHeaders(tokenB),
      })
      expectStatus(crossGet, 404)
      const crossPatch = await inject('PATCH', `/v1/knowledge-bases/${kb7.id}/search-config`, {
        payload: { search_mode: 'full_text' },
        headers: authHeaders(tokenB, { 'content-type': 'application/json' }),
      })
      expectStatus(crossPatch, 404)

      const invalidRange = await inject('PATCH', `/v1/knowledge-bases/${kb7.id}/search-config`, {
        payload: { rerank_candidate_num: 35 },
        headers: authJson,
      })
      expectStatus(invalidRange, 400)
      expect(errorCode(invalidRange)).toBe('VALIDATION_ERROR')
      const missingRerank = await inject('PATCH', `/v1/knowledge-bases/${kb7.id}/search-config`, {
        payload: { using_rerank: true },
        headers: authJson,
      })
      expectStatus(missingRerank, 400)
      expect(errorCode(missingRerank)).toBe('VALIDATION_ERROR')
      expect(JSON.stringify((missingRerank.json() as ErrorBody).error.details)).toContain(
        'rerank_model_id',
      )
      const missingExtension = await inject(
        'PATCH',
        `/v1/knowledge-bases/${kb7.id}/search-config`,
        { payload: { query_extension: true }, headers: authJson },
      )
      expectStatus(missingExtension, 400)
      expect(JSON.stringify((missingExtension.json() as ErrorBody).error.details)).toContain(
        'query_extension_model_id',
      )

      const createTypedModel = async (
        name: string,
        modelKey: string,
        type: 'rerank' | 'chat',
      ): Promise<string> => {
        const res = await inject('POST', '/v1/models', {
          payload: { name, provider_id: providerId, model_key: modelKey, type },
          headers: authHeaders(tokenA),
        })
        expectStatus(res, 201)
        return (res.json() as { id: string }).id
      }
      const rerankModelId = await createTypedModel('M3-07 重排模型', 'm307-rerank', 'rerank')
      const chatModelId = await createTypedModel('M3-07 对话模型', 'm307-chat', 'chat')

      const wrongType = await inject('PATCH', `/v1/knowledge-bases/${kb7.id}/search-config`, {
        payload: { using_rerank: true, rerank_model_id: modelAId },
        headers: authJson,
      })
      expectStatus(wrongType, 400)
      expect(JSON.stringify((wrongType.json() as ErrorBody).error.details)).toContain(
        'rerank_model_id',
      )
      const wrongChatType = await inject('PATCH', `/v1/knowledge-bases/${kb7.id}/search-config`, {
        payload: { query_extension: true, query_extension_model_id: rerankModelId },
        headers: authJson,
      })
      expectStatus(wrongChatType, 400)
      expect(JSON.stringify((wrongChatType.json() as ErrorBody).error.details)).toContain(
        'query_extension_model_id',
      )

      const configuredRes = await inject('PATCH', `/v1/knowledge-bases/${kb7.id}/search-config`, {
        payload: {
          search_mode: 'mixed',
          embedding_weight: 0.7,
          using_rerank: true,
          rerank_model_id: rerankModelId,
          rerank_candidate_num: 40,
          rerank_weight: 0.6,
          limit: 5000,
          similarity: 1,
          query_extension: true,
          query_extension_model_id: chatModelId,
          query_extension_prompt: '  扩展查询  ',
        },
        headers: authJson,
      })
      expectStatus(configuredRes, 200)
      const configured = configuredRes.json() as SearchConfigBody
      expect(configured).toMatchObject({
        search_mode: 'mixed',
        embedding_weight: 0.7,
        using_rerank: true,
        rerank_model_id: rerankModelId,
        rerank_candidate_num: 40,
        rerank_weight: 0.6,
        limit: 5000,
        similarity: 1,
        query_extension: true,
        query_extension_model_id: chatModelId,
        query_extension_prompt: '扩展查询',
      })
      const reloadedRes = await inject('GET', `/v1/knowledge-bases/${kb7.id}/search-config`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(reloadedRes, 200)
      expect(reloadedRes.json()).toMatchObject(configured)
      const storedConfig = await adminPool.query<{
        search_mode: string
        rerank_model_id: string
        using_rerank: boolean
      }>(
        `SELECT search_config->>'search_mode' AS search_mode,
                search_config->>'rerank_model_id' AS rerank_model_id,
                (search_config->>'using_rerank')::boolean AS using_rerank
         FROM knowledge_bases WHERE id = $1`,
        [kb7.id],
      )
      expect(storedConfig.rows[0]).toEqual({
        search_mode: 'mixed',
        rerank_model_id: rerankModelId,
        using_rerank: true,
      })
      const configAudit = await adminPool.query<{ action: string }>(
        `SELECT action FROM audit_logs
         WHERE user_id = $1 AND action = 'kb.search_config.update'
           AND metadata->>'kb_id' = $2`,
        [userAId, kb7.id],
      )
      expect(configAudit.rows).toHaveLength(1)

      const disableRerankForRecall = await inject(
        'PATCH',
        `/v1/knowledge-bases/${kb7.id}/search-config`,
        { payload: { using_rerank: false }, headers: authJson },
      )
      expectStatus(disableRerankForRecall, 200)

      const doc1Content = [
        '# 退款政策',
        '退款申请需要在签收后七日内提交，退款将原路退回。'.repeat(8),
        '这是一段用于验证引用上限与预算裁剪行为的补充说明文字。'.repeat(12),
        '退款到账后请以支付渠道通知为准。',
      ].join('\n')
      const doc2Content = '# 物流说明\n快递通常在三到五个工作日送达，物流单号可在订单页查看。'
      const { doc: doc1 } = await uploadDoc(
        kb7.id,
        tokenA,
        'm307-refund.md',
        doc1Content,
        `m307-refund-${stamp}`,
        { chunk_mode: 'custom', chunk_size: 200, chunk_overlap: 0 },
      )
      const { doc: doc2 } = await uploadDoc(
        kb7.id,
        tokenA,
        'm307-logistics.md',
        doc2Content,
        `m307-logistics-${stamp}`,
      )
      await processDoc(doc1.id)
      await waitDoc(doc1.id, (d) => d.status === 'indexed')
      await processDoc(doc2.id)
      const indexed2 = await waitDoc(doc2.id, (d) => d.status === 'indexed')

      const chunkList1 = await listChunks(doc1.id)
      expect(chunkList1.items.length).toBeGreaterThanOrEqual(1)
      const chunkTokens = chunkList1.items[0]!.token_count

      // Mixed mode ignores similarity (even similarity=1), fuses both signals with weighted RRF.
      const mixedRes = await inject('POST', `/v1/knowledge-bases/${kb7.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(mixedRes, 200)
      const mixed = mixedRes.json() as SearchTestBody
      expect(mixed.rerank).toBeUndefined()
      expect(mixed.items.length).toBeGreaterThan(0)
      const mixedRefund = mixed.items.find((item) => item.doc_id === doc1.id)
      expect(mixedRefund).toBeDefined()
      expect(typeof mixedRefund?.score_detail.rrf).toBe('number')
      expect(typeof mixedRefund?.score_detail.vector_rank).toBe('number')
      expect(mixedRefund?.content).toContain('退款')
      const historyAfterMixed = await adminPool.query<{ config_snapshot: Record<string, unknown> }>(
        `SELECT config_snapshot FROM kb_test_history
         WHERE kb_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [kb7.id],
      )
      expect(historyAfterMixed.rows[0]?.config_snapshot).toMatchObject({
        search_mode: 'mixed',
        using_rerank: false,
        rerank_model_id: rerankModelId,
        rerank_candidate_num: 40,
        embedding_weight: 0.7,
      })

      // Full-text mode works without query embedding and only returns keyword matches.
      const beforeFtUsage = (await usageForModel('kb_query_embedding', modelAId)).length
      const setFullText = await inject('PATCH', `/v1/knowledge-bases/${kb7.id}/search-config`, {
        payload: { search_mode: 'full_text' },
        headers: authJson,
      })
      expectStatus(setFullText, 200)
      const ftRes = await inject('POST', `/v1/knowledge-bases/${kb7.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(ftRes, 200)
      const ft = ftRes.json() as SearchTestBody
      expect(ft.items.length).toBeGreaterThan(0)
      expect(ft.items.every((item) => item.doc_id === doc1.id)).toBe(true)
      expect(typeof ft.items[0]?.score_detail.full_text).toBe('number')
      expect((await usageForModel('kb_query_embedding', modelAId)).length).toBe(beforeFtUsage)

      // Embedding mode honours similarity threshold; similarity=1 yields no approximate hits.
      const setEmbeddingStrict = await inject(
        'PATCH',
        `/v1/knowledge-bases/${kb7.id}/search-config`,
        { payload: { search_mode: 'embedding', similarity: 1 }, headers: authJson },
      )
      expectStatus(setEmbeddingStrict, 200)
      const strictRes = await inject('POST', `/v1/knowledge-bases/${kb7.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(strictRes, 200)
      expect((strictRes.json() as SearchTestBody).items).toHaveLength(0)

      const setEmbeddingLoose = await inject(
        'PATCH',
        `/v1/knowledge-bases/${kb7.id}/search-config`,
        { payload: { similarity: 0 }, headers: authJson },
      )
      expectStatus(setEmbeddingLoose, 200)
      const vectorRes = await inject('POST', `/v1/knowledge-bases/${kb7.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(vectorRes, 200)
      const vector = vectorRes.json() as SearchTestBody
      expect(vector.items.length).toBeGreaterThan(0)
      expect(typeof vector.items[0]?.score_detail.vector).toBe('number')

      // Document disable/enable takes effect in retrieval and returns the original content on re-enable.
      const disableRes = await inject('PATCH', `/v1/documents/${doc1.id}`, {
        payload: { enabled: false },
        headers: authJson,
      })
      expectStatus(disableRes, 200)
      expect((disableRes.json() as DocumentBody).enabled).toBe(false)
      const disabledSearch = await inject('POST', `/v1/knowledge-bases/${kb7.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(disabledSearch, 200)
      expect(
        (disabledSearch.json() as SearchTestBody).items.some((item) => item.doc_id === doc1.id),
      ).toBe(false)
      const enableRes = await inject('PATCH', `/v1/documents/${doc1.id}`, {
        payload: { enabled: true },
        headers: authJson,
      })
      expectStatus(enableRes, 200)
      expect((enableRes.json() as DocumentBody).enabled).toBe(true)
      const enabledSearch = await inject('POST', `/v1/knowledge-bases/${kb7.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(enabledSearch, 200)
      const enabledItem = (enabledSearch.json() as SearchTestBody).items.find(
        (item) => item.doc_id === doc1.id,
      )
      expect(enabledItem).toBeDefined()
      expect(enabledItem?.content).toContain('退款')

      // Non-indexed documents cannot be toggled; cross-user and unknown documents return 404.
      const { doc: pendingDoc } = await uploadDoc(
        kb7.id,
        tokenA,
        'm307-pending.md',
        '# 待处理文档\n尚未索引。',
        `m307-pending-${stamp}`,
      )
      const pendingPatch = await inject('PATCH', `/v1/documents/${pendingDoc.id}`, {
        payload: { enabled: false },
        headers: authJson,
      })
      expectStatus(pendingPatch, 409)
      expect(errorCode(pendingPatch)).toBe('CONFLICT')
      const crossDocPatch = await inject('PATCH', `/v1/documents/${doc1.id}`, {
        payload: { enabled: false },
        headers: authHeaders(tokenB, { 'content-type': 'application/json' }),
      })
      expectStatus(crossDocPatch, 404)
      const missingDocPatch = await inject('PATCH', `/v1/documents/${randomUUID()}`, {
        payload: { enabled: false },
        headers: authJson,
      })
      expectStatus(missingDocPatch, 404)
      const docAudit = await adminPool.query<{ action: string }>(
        `SELECT action FROM audit_logs
         WHERE user_id = $1 AND action = 'kb.document.update'
           AND metadata->>'document_id' = $2`,
        [userAId, doc1.id],
      )
      expect(docAudit.rows.length).toBeGreaterThanOrEqual(2)

      // Token budget trims final results; the first item is retained even when it alone exceeds limit.
      expect(chunkTokens).toBeGreaterThan(100)
      const setLimit = await inject('PATCH', `/v1/knowledge-bases/${kb7.id}/search-config`, {
        payload: { search_mode: 'full_text', limit: 100 },
        headers: authJson,
      })
      expectStatus(setLimit, 200)
      const limitedRes = await inject('POST', `/v1/knowledge-bases/${kb7.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(limitedRes, 200)
      const limited = limitedRes.json() as SearchTestBody
      expect(limited.items.length).toBeGreaterThanOrEqual(1)
      expect(limited.items.length).toBeLessThanOrEqual(1)
      expect(limited.items[0]?.doc_id).toBe(doc1.id)
      const latestLimitHistory = await adminPool.query<{
        config_snapshot: Record<string, unknown>
      }>(
        `SELECT config_snapshot FROM kb_test_history
         WHERE kb_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [kb7.id],
      )
      expect(latestLimitHistory.rows[0]?.config_snapshot.limit).toBe(100)

      // Renaming via the same document PATCH is visible in search results.
      const renameRes = await inject('PATCH', `/v1/documents/${doc1.id}`, {
        payload: { name: '退款政策（新版）' },
        headers: authJson,
      })
      expectStatus(renameRes, 200)
      expect((renameRes.json() as DocumentBody).name).toBe('退款政策（新版）.md')
      const renamedSearch = await inject('POST', `/v1/knowledge-bases/${kb7.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(renamedSearch, 200)
      expect(
        (renamedSearch.json() as SearchTestBody).items.some(
          (item) => item.doc_name === '退款政策（新版）.md',
        ),
      ).toBe(true)
      expect(indexed2.name).toBe('m307-logistics.md')
    }, 90_000)

    it('reranks with weighted blend, threshold, fallback audit and rerank usage', async () => {
      rerankControl.failRemaining = 0
      rerankControl.delayRemaining = 0
      rerankControl.calls.length = 0
      rerankControl.successfulCalls = 0
      const authJson = authHeaders(tokenA, { 'content-type': 'application/json' })
      const kb = await createKb('M3-08 重排测试知识库', modelAId)
      const modelRes = await inject('POST', '/v1/models', {
        payload: {
          name: 'M3-08 本地重排模型',
          provider_id: providerId,
          model_key: 'm308-rerank-local',
          type: 'rerank',
        },
        headers: authHeaders(tokenA),
      })
      expectStatus(modelRes, 201)
      const rerankModelId = (modelRes.json() as { id: string }).id

      const docTop = await uploadDoc(
        kb.id,
        tokenA,
        'm308-top.md',
        '退款优先处理，退款次日原路退回。 重排置顶',
        `m308-top-${stamp}`,
        { chunk_mode: 'custom', chunk_size: 200, chunk_overlap: 0 },
      )
      const docGeneral = await uploadDoc(
        kb.id,
        tokenA,
        'm308-general.md',
        '退款常规处理，退款会在七个工作日内到账。',
        `m308-general-${stamp}`,
        { chunk_mode: 'custom', chunk_size: 200, chunk_overlap: 0 },
      )
      const docBottom = await uploadDoc(
        kb.id,
        tokenA,
        'm308-bottom.md',
        '退款延迟处理，需人工审核。 重排末尾',
        `m308-bottom-${stamp}`,
        { chunk_mode: 'custom', chunk_size: 200, chunk_overlap: 0 },
      )
      for (const doc of [docTop.doc, docGeneral.doc, docBottom.doc]) {
        await processDoc(doc.id)
        await waitDoc(doc.id, (d) => d.status === 'indexed')
      }

      const configRes = await inject('PATCH', `/v1/knowledge-bases/${kb.id}/search-config`, {
        payload: {
          search_mode: 'mixed',
          embedding_weight: 0.5,
          using_rerank: true,
          rerank_model_id: rerankModelId,
          rerank_candidate_num: 10,
          rerank_weight: 0.8,
          similarity: 0,
          limit: 5000,
        },
        headers: authJson,
      })
      expectStatus(configRes, 200)

      const emptyKb = await createKb('M3-08 空知识库搜索测试', modelAId)
      const emptyConfig = await inject('PATCH', `/v1/knowledge-bases/${emptyKb.id}/search-config`, {
        payload: { using_rerank: true, rerank_model_id: rerankModelId },
        headers: authJson,
      })
      expectStatus(emptyConfig, 200)
      const emptySearch = await inject('POST', `/v1/knowledge-bases/${emptyKb.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(emptySearch, 200)
      const emptyBody = emptySearch.json() as SearchTestBody
      expect(emptyBody.items).toEqual([])
      expect(emptyBody.rerank).toMatchObject({
        status: 'skipped',
        degraded: false,
        model_id: rerankModelId,
        model_name: 'M3-08 本地重排模型',
        candidate_count: 0,
        applied_count: 0,
      })
      const emptyHistory = await adminPool.query<{ config_snapshot: Record<string, unknown> }>(
        `SELECT config_snapshot FROM kb_test_history
         WHERE kb_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [emptyKb.id],
      )
      expect(emptyHistory.rows[0]?.config_snapshot.rerank).toMatchObject({
        status: 'skipped',
        degraded: false,
      })
      expect(rerankControl.calls).toHaveLength(0)

      const usageBefore = (await usageForModel('kb_rerank', rerankModelId)).length
      const successRes = await inject('POST', `/v1/knowledge-bases/${kb.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(successRes, 200)
      const success = successRes.json() as SearchTestBody
      expect(success.rerank).toMatchObject({
        status: 'done',
        degraded: false,
        model_id: rerankModelId,
        model_name: 'M3-08 本地重排模型',
        candidate_count: 3,
        applied_count: 3,
      })
      expect(success.items).toHaveLength(3)
      expect(success.items[0]?.doc_id).toBe(docTop.doc.id)
      expect(success.items[0]?.content).toContain('重排置顶')
      expect(success.items[2]?.doc_id).toBe(docBottom.doc.id)
      for (const item of success.items) {
        expect(typeof item.chunk_id).toBe('string')
        expect(typeof item.doc_name).toBe('string')
        expect(typeof item.seq).toBe('number')
        expect(item.score_detail.rerank_weight).toBe(0.8)
        expect(typeof item.score_detail.rerank_score).toBe('number')
        expect(typeof item.score_detail.recall_norm).toBe('number')
        expect(item.score_detail.final_score).toBeCloseTo(item.score, 8)
        const expected =
          0.8 * Number(item.score_detail.rerank_score) + 0.2 * Number(item.score_detail.recall_norm)
        expect(item.score).toBeCloseTo(expected, 8)
        expect(typeof item.score_detail.rrf).toBe('number')
        expect(typeof item.score_detail.vector_rank).toBe('number')
        expect(typeof item.score_detail.full_text_rank).toBe('number')
      }
      expect(rerankControl.calls).toHaveLength(1)
      expect(rerankControl.calls[0]?.model).toBe('m308-rerank-local')
      expect(rerankControl.calls[0]?.query).toBe('退款')
      expect(rerankControl.calls[0]?.documents).toHaveLength(3)
      expect(rerankControl.calls[0]?.top_n).toBe(3)
      expect(rerankControl.calls[0]?.authorization).toMatch(/^Bearer .+/)
      expect(typeof success.rerank?.duration_ms).toBe('number')

      const rerankUsage = await usageForModel('kb_rerank', rerankModelId)
      expect(rerankUsage).toHaveLength(usageBefore + 1)
      expect(rerankUsage.at(-1)?.status).toBe('succeeded')
      expect(Number(rerankUsage.at(-1)?.input_tokens)).toBeGreaterThan(0)
      expect(rerankUsage.at(-1)?.usage_estimated).toBe(false)
      const successHistory = await adminPool.query<{
        config_snapshot: Record<string, unknown>
        results: Array<Record<string, unknown>>
      }>(
        `SELECT config_snapshot, results FROM kb_test_history
         WHERE kb_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [kb.id],
      )
      expect(successHistory.rows[0]?.config_snapshot).toMatchObject({
        using_rerank: true,
        rerank_weight: 0.8,
        rerank: { status: 'done', degraded: false, model_id: rerankModelId },
      })
      expect(successHistory.rows[0]?.results).toHaveLength(3)
      expect(successHistory.rows[0]?.results[0]).toMatchObject({
        chunk_id: success.items[0]?.chunk_id,
        doc_id: docTop.doc.id,
        doc_name: 'm308-top.md',
        score: success.items[0]?.score,
      })
      expect(successHistory.rows[0]?.results[0]?.score_detail).toMatchObject({
        rerank_score: 0.95,
      })

      const thresholdConfig = await inject('PATCH', `/v1/knowledge-bases/${kb.id}/search-config`, {
        payload: { search_mode: 'embedding', similarity: 0.8, using_rerank: true },
        headers: authJson,
      })
      expectStatus(thresholdConfig, 200)
      const thresholdRes = await inject('POST', `/v1/knowledge-bases/${kb.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(thresholdRes, 200)
      const threshold = thresholdRes.json() as SearchTestBody
      expect(threshold.rerank).toMatchObject({
        status: 'done',
        degraded: false,
        candidate_count: 3,
        applied_count: 1,
      })
      expect(threshold.items).toHaveLength(1)
      expect(threshold.items[0]?.doc_id).toBe(docTop.doc.id)
      expect(threshold.items[0]?.score_detail.rerank_score).toBe(0.95)

      const mixedConfig = await inject('PATCH', `/v1/knowledge-bases/${kb.id}/search-config`, {
        payload: { search_mode: 'mixed', similarity: 0, using_rerank: true },
        headers: authJson,
      })
      expectStatus(mixedConfig, 200)
      const usageBeforeFailure = (await usageForModel('kb_rerank', rerankModelId)).length
      rerankControl.failRemaining = 1
      rerankControl.failStatus = 503
      const degradedRes = await inject('POST', `/v1/knowledge-bases/${kb.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(degradedRes, 200)
      const degraded = degradedRes.json() as SearchTestBody
      expect(degraded.items).toHaveLength(3)
      expect(degraded.items.every((item) => !('rerank_score' in item.score_detail))).toBe(true)
      expect(degraded.items.every((item) => typeof item.score_detail.rrf === 'number')).toBe(true)
      expect(degraded.rerank).toMatchObject({
        status: 'failed',
        degraded: true,
        model_id: rerankModelId,
        model_name: 'M3-08 本地重排模型',
        candidate_count: 3,
        applied_count: 0,
        error_code: 'PROVIDER_UNAVAILABLE',
      })
      expect((await usageForModel('kb_rerank', rerankModelId)).length).toBe(usageBeforeFailure)
      const degradedAudit = await adminPool.query<{
        result: string
        metadata: Record<string, unknown>
      }>(
        `SELECT result::text AS result, metadata FROM audit_logs
         WHERE user_id = $1 AND action = 'kb.rerank.degraded'
           AND metadata->>'kb_id' = $2
         ORDER BY ts DESC, id DESC LIMIT 1`,
        [userAId, kb.id],
      )
      expect(degradedAudit.rows[0]?.result).toBe('failed')
      expect(degradedAudit.rows[0]?.metadata).toMatchObject({
        kb_id: kb.id,
        model_id: rerankModelId,
        error_code: 'PROVIDER_UNAVAILABLE',
        candidate_count: 3,
      })

      const strictEmbedding = await inject('PATCH', `/v1/knowledge-bases/${kb.id}/search-config`, {
        payload: { search_mode: 'embedding', similarity: 1 },
        headers: authJson,
      })
      expectStatus(strictEmbedding, 200)
      rerankControl.delayRemaining = 1
      const timeoutRes = await inject('POST', `/v1/knowledge-bases/${kb.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(timeoutRes, 200)
      const timedOut = timeoutRes.json() as SearchTestBody
      expect(timedOut.items).toHaveLength(0)
      expect(timedOut.rerank).toMatchObject({
        status: 'failed',
        degraded: true,
        error_code: 'PROVIDER_TIMEOUT',
        candidate_count: 3,
        applied_count: 0,
      })
      expect(timedOut.rerank?.duration_ms).toBeGreaterThanOrEqual(900)
      const timeoutAudit = await adminPool.query<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_logs
         WHERE user_id = $1 AND action = 'kb.rerank.degraded'
           AND metadata->>'kb_id' = $2
         ORDER BY ts DESC, id DESC LIMIT 1`,
        [userAId, kb.id],
      )
      expect(timeoutAudit.rows[0]?.metadata.error_code).toBe('PROVIDER_TIMEOUT')

      const backToMixed = await inject('PATCH', `/v1/knowledge-bases/${kb.id}/search-config`, {
        payload: { search_mode: 'mixed', similarity: 0 },
        headers: authJson,
      })
      expectStatus(backToMixed, 200)
      const disableModel = await inject('PATCH', `/v1/models/${rerankModelId}`, {
        payload: { status: 'disabled' },
        headers: authJson,
      })
      expectStatus(disableModel, 200)
      const callsBeforeDisabled = rerankControl.calls.length
      const modelUnavailableRes = await inject('POST', `/v1/knowledge-bases/${kb.id}/search-test`, {
        payload: { query: '退款' },
        headers: authJson,
      })
      expectStatus(modelUnavailableRes, 200)
      const modelUnavailable = modelUnavailableRes.json() as SearchTestBody
      expect(modelUnavailable.items).toHaveLength(3)
      expect(modelUnavailable.items.every((item) => !('rerank_score' in item.score_detail))).toBe(
        true,
      )
      expect(modelUnavailable.rerank).toMatchObject({
        status: 'failed',
        degraded: true,
        model_id: rerankModelId,
        model_name: 'M3-08 本地重排模型',
        error_code: 'MODEL_UNAVAILABLE',
      })
      expect(rerankControl.calls).toHaveLength(callsBeforeDisabled)
    }, 90_000)

    it('switches embedding model immediately when a knowledge base has no documents', async () => {
      const kb3 = await createKb('M3-03 空知识库重建', modelAId)
      const res = await inject('POST', `/v1/knowledge-bases/${kb3.id}/reindex`, {
        payload: { embedding_model_id: modelBId },
        headers: authHeaders(tokenA, { 'content-type': 'application/json' }),
      })
      expectStatus(res, 200)
      const kb = res.json() as KnowledgeBaseBody
      expect(kb.status).toBe('ready')
      expect(kb.embedding_model_id).toBe(modelBId)
      expect(kb.document_count).toBe(0)
      const jobs = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM async_jobs
       WHERE user_id = $1 AND type = 'kb_reindex' AND payload->>'kb_id' = $2`,
        [userAId, kb3.id],
      )
      expect(jobs.rows[0]?.total).toBe(0)
      const del = await inject('DELETE', `/v1/knowledge-bases/${kb3.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(del, 204)
    }, 30_000)
  },
)
