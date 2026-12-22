import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import { Redis } from 'ioredis'
import type { EmbeddingTransport } from '@agentstudio/platform'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'
import { ObjectStorage } from '../infra/object-storage.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'
const KB_MAX_BYTES = 1024 * 1024
const UPLOAD_QUOTA_BYTES = 8_000_000
const FIXTURE_DIR = path.resolve(process.cwd(), 'apps/api/src/kb/fixtures/pipeline')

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
  items: Array<{
    chunk_id: string
    doc_id: string
    doc_name: string
    seq: number
    score: number
    score_detail: Record<string, unknown>
    content: string
  }>
}

interface IngestJobRow {
  id: string
  status: string
  attempt: number
  max_attempts: number
  progress: number
  error_code: string | null
  run_after: Date
}

interface ReindexJobRow {
  id: string
  status: string
  attempt: number
  max_attempts: number
  progress: number
  error_code: string | null
  result: Record<string, unknown> | null
  finished_at: Date | null
}

interface EmbedCall {
  model: string
  input: string[]
}

interface EmbedControl {
  failStatus: number
  failRemaining: number
  gate: Promise<void> | null
  calls: EmbedCall[]
  successfulCalls: number
}

interface IngestRunner {
  sweep: () => Promise<{ recovered: number; published: number; enqueued: number }>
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
  sweep: () => Promise<{ recovered: number; enqueued: number }>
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
  const boundary = `----pipeline${randomUUID().replaceAll('-', '')}`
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
  const salt = model.endsWith('-b') ? 7 : 3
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

interface FixtureSpec {
  file: string
  mime: string
  contains: string[]
  excludes?: string[]
  metadata?: Record<string, unknown>
}

const MAIN_FIXTURES: FixtureSpec[] = [
  {
    file: 'warranty.pdf',
    mime: 'application/pdf',
    // The repeated page header is stripped by the parser's boilerplate cleaning.
    contains: ['24 months', 'proof of purchase'],
    excludes: ['ACME WARRANTY TERMS'],
    metadata: { page_count: 2 },
  },
  {
    file: 'shipping_guide.docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    contains: ['配送说明', '三至五个工作日', 'SHIPPING-GUIDE-2026'],
  },
  {
    file: 'pricing_sheet.xlsx',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    contains: ['SKU-ALPHA', '标准版', '199', 'SKU-BETA', '399', '合计', '598'],
    metadata: { sheet_count: 1 },
  },
  {
    file: 'onboarding_deck.pptx',
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    contains: ['新员工入职培训', 'ONBOARD-DECK-01', '第一周安排', '完成账号与权限配置'],
  },
  {
    file: 'faq.html',
    mime: 'text/html',
    contains: ['常见问题', 'SHIPPING FAQ', '七天无理由换货'],
    excludes: ['SCRIPT-NOISE', 'IFRAME-NOISE', 'color: red'],
  },
  {
    file: 'orders.csv',
    mime: 'text/csv',
    contains: ['order_id', 'ORDER-7788', 'ORDER-9900', '李四'],
  },
  {
    file: 'return_policy.md',
    mime: 'text/markdown',
    contains: ['退款与退货政策', '退款申请需在签收后七日内提交'],
  },
  {
    file: 'notes.txt',
    mime: 'text/plain',
    contains: ['STORAGE-NOTE', '库存盘点说明', '仓库主管复核'],
  },
]

describe.skipIf(!enabled)(
  'knowledge-base ingest pipeline with real fixtures, queue retries and reindex recovery',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = Date.now().toString(36)
    const ipBase = Math.floor(Math.random() * 40) + 210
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
    let token = ''
    let userId = ''
    let providerId = ''
    let modelAId = ''
    let modelBId = ''
    let mainKbId = ''
    const control: EmbedControl = {
      failStatus: 503,
      failRemaining: 0,
      gate: null,
      calls: [],
      successfulCalls: 0,
    }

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

    const nextEmail = (tag: string): string => {
      seq += 1
      const email = `pipeline_${tag}_${stamp}_${seq}@example.test`
      emails.push(email)
      return email
    }

    const nextIp = (): string => {
      const ip = `198.51.100.${ipBase + ips.length}`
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

    const authHeaders = (extra: Record<string, string> = {}) => ({
      authorization: `Bearer ${token}`,
      ...extra,
    })

    const authJson = { 'content-type': 'application/json' }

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
        headers: authHeaders(),
      })
      expectStatus(res, 201)
      return res.json() as KnowledgeBaseBody
    }

    const uploadBytes = async (
      name: string,
      mime: string,
      content: Buffer | string,
    ): Promise<InjectResult> => {
      const body = multipartBody({ name, mime, content })
      return inject('POST', '/v1/files', {
        payload: body.payload,
        headers: authHeaders({ 'content-type': body.contentType }),
      })
    }

    const createDocument = async (
      kbId: string,
      fileId: string,
      key: string,
    ): Promise<DocumentBody> => {
      const res = await inject('POST', `/v1/knowledge-bases/${kbId}/documents`, {
        payload: { file_id: fileId },
        headers: authHeaders({ ...authJson, 'idempotency-key': key }),
      })
      expectStatus(res, 202)
      const doc = res.json() as DocumentBody
      docIds.push(doc.id)
      return doc
    }

    const uploadFixtureDoc = async (
      kbId: string,
      spec: FixtureSpec,
      key: string,
    ): Promise<{ doc: DocumentBody; fileId: string; bytes: Buffer }> => {
      const bytes = readFileSync(path.join(FIXTURE_DIR, spec.file))
      const up = await uploadBytes(spec.file, spec.mime, bytes)
      expectStatus(up, 201)
      const file = up.json() as { id: string }
      return { doc: await createDocument(kbId, file.id, key), fileId: file.id, bytes }
    }

    const uploadInlineDoc = async (
      kbId: string,
      name: string,
      content: string,
      key: string,
    ): Promise<{ doc: DocumentBody; fileId: string }> => {
      const up = await uploadBytes(name, 'text/markdown', content)
      expectStatus(up, 201)
      const file = up.json() as { id: string }
      return { doc: await createDocument(kbId, file.id, key), fileId: file.id }
    }

    const latestIngestJob = async (docId: string): Promise<IngestJobRow> =>
      (
        await adminPool.query<IngestJobRow>(
          `SELECT id, status::text AS status, attempt, max_attempts, progress, error_code, run_after
         FROM async_jobs
         WHERE type = 'kb_ingest' AND payload->>'document_id' = $1
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
          [docId],
        )
      ).rows[0]!

    const waitDoc = async (
      docId: string,
      predicate: (doc: DocumentBody) => boolean,
      timeoutMs = 25_000,
    ): Promise<DocumentBody> => {
      const deadline = Date.now() + timeoutMs
      let last: DocumentBody | undefined
      while (Date.now() < deadline) {
        const res = await inject('GET', `/v1/documents/${docId}`, {
          headers: authHeaders(),
        })
        expectStatus(res, 200)
        last = res.json() as DocumentBody
        if (predicate(last)) return last
        await delay(100)
      }
      throw new Error(`document ${docId} did not reach expected state: ${JSON.stringify(last)}`)
    }

    const waitIngestJob = async (
      docId: string,
      predicate: (job: IngestJobRow) => boolean,
      timeoutMs = 25_000,
    ): Promise<IngestJobRow> => {
      const deadline = Date.now() + timeoutMs
      let last: IngestJobRow | undefined
      while (Date.now() < deadline) {
        last = await latestIngestJob(docId)
        if (predicate(last)) return last
        await delay(100)
      }
      throw new Error(
        `ingest job for ${docId} did not reach expected state: ${JSON.stringify(last)}`,
      )
    }

    const waitKb = async (
      kbId: string,
      predicate: (kb: KnowledgeBaseBody) => boolean,
      timeoutMs = 25_000,
    ): Promise<KnowledgeBaseBody> => {
      const deadline = Date.now() + timeoutMs
      let last: KnowledgeBaseBody | undefined
      while (Date.now() < deadline) {
        const res = await inject('GET', `/v1/knowledge-bases/${kbId}`, {
          headers: authHeaders(),
        })
        expectStatus(res, 200)
        last = res.json() as KnowledgeBaseBody
        if (predicate(last)) return last
        await delay(100)
      }
      throw new Error(
        `knowledge base ${kbId} did not reach expected state: ${JSON.stringify(last)}`,
      )
    }

    const listChunks = async (docId: string): Promise<ChunkBody[]> => {
      const res = await inject('GET', `/v1/documents/${docId}/chunks`, {
        headers: authHeaders(),
      })
      expectStatus(res, 200)
      return (res.json() as { items: ChunkBody[] }).items
    }

    const waitFor = async (
      predicate: () => boolean | Promise<boolean>,
      message: string,
      timeoutMs = 15_000,
    ): Promise<void> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (await predicate()) return
        await delay(100)
      }
      throw new Error(message)
    }

    const stagingFor = async (docId: string) => {
      const res = await adminPool.query<{
        extracted_text: string
        char_count: number
        metadata: Record<string, unknown>
        generation: number
      }>(
        `SELECT extracted_text, char_count, metadata, generation
       FROM kb_document_staging WHERE document_id = $1`,
        [docId],
      )
      return res.rows[0]
    }

    const chunkStats = async (docId: string, modelId: string, dim: number) =>
      (
        await adminPool.query<{
          total: number
          valid_vectors: number
          valid_fulltext: number
          embedding_rows: number
        }>(
          `SELECT count(*)::int AS total,
                count(*) FILTER (
                  WHERE embedding_model_id = $2 AND embedding_dim = $3 AND vector_dims(embedding) = $3
                )::int AS valid_vectors,
                count(*) FILTER (WHERE search_tsv IS NOT NULL)::int AS valid_fulltext,
                count(*) FILTER (WHERE embedding IS NOT NULL)::int AS embedding_rows
         FROM kb_chunks
         WHERE document_id = $1 AND user_id = $4`,
          [docId, modelId, dim, userId],
        )
      ).rows[0]!

    beforeAll(async () => {
      embeddingServer = http.createServer((req, res) => {
        void (async () => {
          let raw = ''
          for await (const chunk of req) raw += String(chunk)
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
          control.calls.push({ model, input })
          const gate = control.gate
          if (gate) await gate
          if (res.destroyed || res.writableEnded) return
          if (control.failRemaining > 0) {
            control.failRemaining -= 1
            res.writeHead(control.failStatus, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { message: 'injected embedding failure' } }))
            return
          }
          const dim = model.endsWith('-b') ? 8 : 4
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
      if (!address || typeof address === 'string') {
        throw new Error('embedding server address missing')
      }
      embeddingServerBaseUrl = `http://127.0.0.1:${address.port}`

      const prevKbMax = process.env.KB_DOCUMENT_MAX_BYTES
      const prevQuota = process.env.UPLOAD_QUOTA_BYTES
      process.env.KB_DOCUMENT_MAX_BYTES = String(KB_MAX_BYTES)
      process.env.UPLOAD_QUOTA_BYTES = String(UPLOAD_QUOTA_BYTES)
      try {
        runtime = await createApp({
          mailProvider: capture,
          kb: {
            embeddingTransport: transport,
            embeddingRetryDelaysMs: [5, 10],
          },
        })
      } finally {
        if (prevKbMax === undefined) delete process.env.KB_DOCUMENT_MAX_BYTES
        else process.env.KB_DOCUMENT_MAX_BYTES = prevKbMax
        if (prevQuota === undefined) delete process.env.UPLOAD_QUOTA_BYTES
        else process.env.UPLOAD_QUOTA_BYTES = prevQuota
      }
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

      const loggedIn = await login(nextEmail('owner'), nextIp())
      token = loggedIn.accessToken
      userId = loggedIn.userId

      const providerRes = await inject('POST', '/v1/providers', {
        payload: {
          vendor_option: 'deepseek',
          api_key: 'pipeline-placeholder-provider-key-0123456789',
          verify: false,
        },
        headers: authHeaders(authJson),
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
          headers: authHeaders(authJson),
        })
        expectStatus(res, 201)
        return (res.json() as { id: string }).id
      }
      modelAId = await createModel('流水线嵌入模型 A', 'pipeline-embed-a', 4)
      modelBId = await createModel('流水线嵌入模型 B', 'pipeline-embed-b', 8)
      mainKbId = (await createKb('流水线夹具知识库', modelAId)).id

      ingestRunner = workerDist.createKbIngestRunner({
        pool: workerPool,
        sweepPool,
        storage,
        redisUrl: runtime.config.REDIS_URL,
        timeoutMs: 60_000,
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
      await ingestRunner?.close().catch(() => undefined)
      await reindexRunner?.close().catch(() => undefined)
      embeddingServer?.closeAllConnections?.()
      if (embeddingServer) {
        await new Promise<void>((resolve) => embeddingServer.close(() => resolve()))
      }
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
      for (const refresh of refreshTokens) {
        const hash = createHash('sha256').update(refresh).digest('hex')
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

    it('ingests real multi-format fixtures through pending, processing and indexed states with vectors and fulltext', async () => {
      control.failRemaining = 0
      let releaseGate: (() => void) | undefined
      let pdfDoc: DocumentBody
      control.gate = new Promise<void>((resolve) => {
        releaseGate = resolve
      })
      try {
        const uploadedPdf = await uploadFixtureDoc(
          mainKbId,
          MAIN_FIXTURES[0]!,
          `pipeline-pdf-${stamp}`,
        )
        pdfDoc = uploadedPdf.doc
        expect(pdfDoc).toMatchObject({
          status: 'pending',
          progress: 0,
          chunk_count: 0,
          char_count: 0,
          generation: 1,
        })
        const outboxBefore = await adminPool.query<{ status: string }>(
          `SELECT status FROM outbox
         WHERE aggregate_type = 'kb_document' AND aggregate_id = $1
         ORDER BY created_at DESC, id DESC LIMIT 1`,
          [pdfDoc.id],
        )
        expect(outboxBefore.rows[0]?.status).toBe('pending')
        const sweepFirst = await ingestRunner!.sweep()
        expect(sweepFirst.published).toBeGreaterThanOrEqual(1)

        const processing = await waitDoc(
          pdfDoc.id,
          (doc) => doc.status === 'processing' && doc.progress >= 20,
        )
        expect(processing.chunk_count).toBe(0)
        expect(processing.char_count).toBe(0)
        const runningJob = await latestIngestJob(pdfDoc.id)
        expect(runningJob).toMatchObject({
          status: 'running',
          attempt: 1,
          max_attempts: 3,
        })
        expect(runningJob.progress).toBeGreaterThanOrEqual(20)
        expect(runningJob.progress).toBeLessThanOrEqual(90)
        const chunksWhileRunning = await adminPool.query<{ total: number }>(
          'SELECT count(*)::int AS total FROM kb_chunks WHERE document_id = $1',
          [pdfDoc.id],
        )
        expect(chunksWhileRunning.rows[0]?.total).toBe(0)
        await waitFor(
          () => control.calls.some((call) => call.model === 'pipeline-embed-a'),
          'embedding request for the gated document was not observed',
        )
      } finally {
        control.gate = null
        releaseGate?.()
      }

      const indexedPdf = await waitDoc(pdfDoc.id, (doc) => doc.status === 'indexed')
      expect(indexedPdf).toMatchObject({
        status: 'indexed',
        progress: 100,
        generation: 1,
        error_code: null,
        error_message: null,
      })
      expect(indexedPdf.chunk_count).toBeGreaterThan(0)
      expect(indexedPdf.char_count).toBeGreaterThan(0)

      const remaining = MAIN_FIXTURES.slice(1)
      const uploaded = new Map<string, DocumentBody>()
      for (const spec of remaining) {
        const { doc } = await uploadFixtureDoc(mainKbId, spec, `pipeline-${spec.file}-${stamp}`)
        uploaded.set(spec.file, doc)
      }
      const sweepRest = await ingestRunner!.sweep()
      expect(sweepRest.published).toBe(remaining.length)

      const indexedDocs = new Map<string, DocumentBody>([['warranty.pdf', indexedPdf]])
      for (const spec of remaining) {
        const doc = uploaded.get(spec.file)!
        const indexed = await waitDoc(doc.id, (item) => item.status === 'indexed')
        expect(indexed, spec.file).toMatchObject({
          progress: 100,
          generation: 1,
          error_code: null,
          error_message: null,
        })
        expect(indexed.chunk_count, spec.file).toBeGreaterThan(0)
        expect(indexed.char_count, spec.file).toBeGreaterThan(0)
        indexedDocs.set(spec.file, indexed)
      }

      for (const spec of MAIN_FIXTURES) {
        const doc = indexedDocs.get(spec.file)!
        const staging = await stagingFor(doc.id)
        expect(staging, spec.file).toBeDefined()
        expect(staging?.generation, spec.file).toBe(1)
        expect(staging?.char_count, spec.file).toBe(doc.char_count)
        expect(staging?.extracted_text, spec.file).toContain(spec.contains[0]!)
        for (const text of spec.contains) {
          expect(staging?.extracted_text, `${spec.file} should contain ${text}`).toContain(text)
        }
        for (const text of spec.excludes ?? []) {
          expect(staging?.extracted_text, `${spec.file} should exclude ${text}`).not.toContain(text)
        }
        if (spec.metadata) {
          expect(staging?.metadata, spec.file).toMatchObject(spec.metadata)
        }

        const chunks = await listChunks(doc.id)
        expect(chunks, spec.file).toHaveLength(doc.chunk_count)
        expect(
          chunks.map((chunk) => chunk.seq),
          spec.file,
        ).toEqual(Array.from({ length: doc.chunk_count }, (_value, index) => index + 1))
        expect(
          chunks.every(
            (chunk) =>
              chunk.content.trim().length > 0 &&
              chunk.token_count >= 1 &&
              chunk.embedding_model_id === modelAId &&
              chunk.embedding_dim === 4,
          ),
          spec.file,
        ).toBe(true)

        const stats = await chunkStats(doc.id, modelAId, 4)
        expect(stats.total, spec.file).toBe(doc.chunk_count)
        expect(stats.valid_vectors, spec.file).toBe(doc.chunk_count)
        expect(stats.embedding_rows, spec.file).toBe(doc.chunk_count)
        expect(stats.valid_fulltext, spec.file).toBe(doc.chunk_count)

        const job = await latestIngestJob(doc.id)
        expect(job, spec.file).toMatchObject({
          status: 'succeeded',
          attempt: 1,
          progress: 100,
          error_code: null,
        })
        const outbox = await adminPool.query<{ status: string; published_at: Date | null }>(
          `SELECT status, published_at FROM outbox
         WHERE aggregate_type = 'kb_document' AND aggregate_id = $1
         ORDER BY created_at DESC, id DESC LIMIT 1`,
          [doc.id],
        )
        expect(outbox.rows[0]?.status, spec.file).toBe('published')
        expect(outbox.rows[0]?.published_at, spec.file).not.toBeNull()

        const usage = await adminPool.query<{ total: number; tokens: string; status: string }>(
          `SELECT count(*)::int AS total, COALESCE(sum(input_tokens), 0)::text AS tokens,
                min(status::text) AS status
         FROM usage_events
         WHERE user_id = $1 AND request_id = $2 AND source = 'kb_ingest_embedding'`,
          [userId, job.id],
        )
        expect(usage.rows[0]?.total, spec.file).toBe(1)
        expect(usage.rows[0]?.status, spec.file).toBe('succeeded')
        expect(Number(usage.rows[0]?.tokens ?? 0), spec.file).toBeGreaterThan(0)

        const audit = await adminPool.query<{ action: string; result: string }>(
          `SELECT action, result FROM audit_logs
         WHERE user_id = $1 AND action = 'kb.document.indexed' AND metadata->>'document_id' = $2`,
          [userId, doc.id],
        )
        expect(audit.rows.length, spec.file).toBeGreaterThanOrEqual(1)
        expect(audit.rows[0]?.result, spec.file).toBe('success')
      }

      const kb = await waitKb(mainKbId, (item) => item.document_count === MAIN_FIXTURES.length)
      const expectedChunks = Array.from(indexedDocs.values()).reduce(
        (sum, doc) => sum + doc.chunk_count,
        0,
      )
      expect(kb.chunk_count).toBe(expectedChunks)

      const configRes = await inject('PATCH', `/v1/knowledge-bases/${mainKbId}/search-config`, {
        payload: { search_mode: 'full_text', limit: 100 },
        headers: authHeaders(authJson),
      })
      expectStatus(configRes, 200)
      const searchRes = await inject('POST', `/v1/knowledge-bases/${mainKbId}/search-test`, {
        payload: { query: '退款申请' },
        headers: authHeaders(authJson),
      })
      expectStatus(searchRes, 200)
      const search = searchRes.json() as SearchTestBody
      expect(search.items.length).toBeGreaterThan(0)
      expect(search.items[0]?.doc_id).toBe(indexedDocs.get('return_policy.md')?.id)
      expect(search.items[0]?.content).toContain('退款申请')
    }, 90_000)

    it('rejects invalid inputs and surfaces corrupted and scanned fixtures without partial index writes', async () => {
      control.failRemaining = 0
      const filesBefore = await adminPool.query<{ total: string }>(
        'SELECT count(*)::text AS total FROM files WHERE user_id = $1',
        [userId],
      )
      const oversized = await uploadBytes(
        'oversize.md',
        'text/markdown',
        Buffer.alloc(KB_MAX_BYTES + 1, 0x61),
      )
      expectStatus(oversized, 413)
      expect(errorCode(oversized)).toBe('FILE_TOO_LARGE')
      const unsupported = await uploadBytes('installer.exe', 'application/octet-stream', 'MZbinary')
      expectStatus(unsupported, 400)
      expect(errorCode(unsupported)).toBe('UNSUPPORTED_FILE_TYPE')
      const mimeMismatch = await uploadBytes('notes.txt', 'application/pdf', 'plain text body')
      expectStatus(mimeMismatch, 400)
      expect(errorCode(mimeMismatch)).toBe('UNSUPPORTED_FILE_TYPE')
      const filesAfter = await adminPool.query<{ total: string }>(
        'SELECT count(*)::text AS total FROM files WHERE user_id = $1',
        [userId],
      )
      expect(filesAfter.rows[0]?.total).toBe(filesBefore.rows[0]?.total)

      const corruptBytes = readFileSync(path.join(FIXTURE_DIR, 'corrupt.pdf'))
      const corruptUp = await uploadBytes('corrupt.pdf', 'application/pdf', corruptBytes)
      expectStatus(corruptUp, 201)
      const corrupt = await createDocument(
        mainKbId,
        (corruptUp.json() as { id: string }).id,
        `pipeline-corrupt-${stamp}`,
      )
      expect(corrupt.status).toBe('pending')

      const scanUp = await uploadBytes(
        'scanned_blank.pdf',
        'application/pdf',
        readFileSync(path.join(FIXTURE_DIR, 'scanned_blank.pdf')),
      )
      expectStatus(scanUp, 201)
      const scanned = await createDocument(
        mainKbId,
        (scanUp.json() as { id: string }).id,
        `pipeline-scan-${stamp}`,
      )
      expect(scanned.status).toBe('pending')

      await ingestRunner!.sweep()
      const failedCorrupt = await waitDoc(corrupt.id, (doc) => doc.status === 'failed')
      expect(failedCorrupt).toMatchObject({
        status: 'failed',
        error_code: 'PARSE_CORRUPTED',
        progress: 20,
        generation: 1,
        chunk_count: 0,
        char_count: 0,
      })
      expect(failedCorrupt.error_message).toContain('损坏')
      const failedScan = await waitDoc(scanned.id, (doc) => doc.status === 'failed')
      expect(failedScan).toMatchObject({
        status: 'failed',
        error_code: 'PARSE_EMPTY_TEXT',
        progress: 20,
        generation: 1,
        chunk_count: 0,
        char_count: 0,
      })
      expect(failedScan.error_message).toContain('扫描件')

      for (const failed of [failedCorrupt, failedScan]) {
        const job = await latestIngestJob(failed.id)
        expect(job).toMatchObject({ status: 'failed', attempt: 1, max_attempts: 3 })
        const staging = await adminPool.query<{ total: number }>(
          'SELECT count(*)::int AS total FROM kb_document_staging WHERE document_id = $1',
          [failed.id],
        )
        expect(staging.rows[0]?.total).toBe(0)
        const chunks = await adminPool.query<{ total: number }>(
          'SELECT count(*)::int AS total FROM kb_chunks WHERE document_id = $1',
          [failed.id],
        )
        expect(chunks.rows[0]?.total).toBe(0)
        const usage = await adminPool.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM usage_events
         WHERE user_id = $1 AND request_id = $2`,
          [userId, job.id],
        )
        expect(usage.rows[0]?.total).toBe(0)
        const audit = await adminPool.query<{ action: string; result: string }>(
          `SELECT action, result FROM audit_logs
         WHERE user_id = $1 AND action = 'kb.document.ingest_failed' AND metadata->>'document_id' = $2`,
          [userId, failed.id],
        )
        expect(audit.rows.some((row) => row.result === 'failed')).toBe(true)
      }

      const corruptReport = await inject('GET', `/v1/documents/${corrupt.id}/error-report`, {
        headers: authHeaders(),
      })
      expectStatus(corruptReport, 200)
      expect(String(corruptReport.headers['content-type'])).toContain('text/markdown')
      expect(String(corruptReport.headers['content-disposition'])).toContain('attachment')
      expect(corruptReport.body).toContain('文档解析失败说明')
      expect(corruptReport.body).toContain('corrupt.pdf')
      expect(corruptReport.body).toContain('PARSE_CORRUPTED')
      expect(corruptReport.body).toContain('文档代次：1')
      const scanReport = await inject('GET', `/v1/documents/${scanned.id}/error-report`, {
        headers: authHeaders(),
      })
      expectStatus(scanReport, 200)
      expect(scanReport.body).toContain('PARSE_EMPTY_TEXT')
      expect(scanReport.body).toContain('扫描件')

      const download = await inject('GET', `/v1/files/${corrupt.file_id}/download`, {
        headers: authHeaders(),
      })
      expectStatus(download, 302)
      const fetched = await fetch(String(download.headers.location ?? ''))
      expect(Buffer.compare(Buffer.from(await fetched.arrayBuffer()), corruptBytes)).toBe(0)

      const beforeRetryCount = await adminPool.query<{ total: string }>(
        'SELECT count(*)::text AS total FROM kb_documents WHERE user_id = $1',
        [userId],
      )
      const retryRes = await inject('POST', `/v1/documents/${corrupt.id}/retry`, {
        headers: authHeaders(),
      })
      expectStatus(retryRes, 202)
      const retrying = retryRes.json() as DocumentBody
      expect(retrying).toMatchObject({
        id: corrupt.id,
        status: 'processing',
        generation: 2,
        error_code: null,
        error_message: null,
        chunk_count: 0,
        char_count: 0,
        progress: 0,
      })
      const retryJob = await latestIngestJob(corrupt.id)
      expect(retryJob).toMatchObject({ status: 'queued', attempt: 0, max_attempts: 3 })
      const retryOutbox = await adminPool.query<{ status: string; payload: { job_id: string } }>(
        `SELECT status, payload FROM outbox
       WHERE aggregate_type = 'kb_document' AND aggregate_id = $1
       ORDER BY created_at DESC, id DESC LIMIT 1`,
        [corrupt.id],
      )
      expect(retryOutbox.rows[0]?.status).toBe('pending')
      expect(retryOutbox.rows[0]?.payload.job_id).toBe(retryJob.id)
      const concurrentRetry = await inject('POST', `/v1/documents/${corrupt.id}/retry`, {
        headers: authHeaders(),
      })
      expectStatus(concurrentRetry, 409)

      await ingestRunner!.sweep()
      const failedAgain = await waitDoc(
        corrupt.id,
        (doc) => doc.status === 'failed' && doc.generation === 2,
      )
      expect(failedAgain.error_code).toBe('PARSE_CORRUPTED')
      expect(failedAgain.progress).toBe(20)
      const retriedJob = await latestIngestJob(corrupt.id)
      expect(retriedJob).toMatchObject({ status: 'failed', attempt: 1, max_attempts: 3 })
      const reportGen2 = await inject('GET', `/v1/documents/${corrupt.id}/error-report`, {
        headers: authHeaders(),
      })
      expectStatus(reportGen2, 200)
      expect(reportGen2.body).toContain('文档代次：2')
      const afterRetryCount = await adminPool.query<{ total: string }>(
        'SELECT count(*)::text AS total FROM kb_documents WHERE user_id = $1',
        [userId],
      )
      expect(afterRetryCount.rows[0]?.total).toBe(beforeRetryCount.rows[0]?.total)
      const failedChunks = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM kb_chunks WHERE document_id = $1',
        [corrupt.id],
      )
      expect(failedChunks.rows[0]?.total).toBe(0)
    }, 60_000)

    it('schedules queue retries when embedding is unavailable and recovers on the next attempt', async () => {
      control.failStatus = 503
      control.failRemaining = 100
      const callsBefore = control.calls.length
      const { doc } = await uploadInlineDoc(
        mainKbId,
        `queue_retry_${stamp}.md`,
        '# 队列重试\n嵌入服务临时不可用时任务应回到队列并按退避策略重试，恢复后成功写入索引。',
        `pipeline-retry-${stamp}`,
      )
      const sweep = await ingestRunner!.sweep()
      expect(sweep.published).toBeGreaterThanOrEqual(1)
      const retryScheduled = await waitIngestJob(
        doc.id,
        (job) => job.status === 'queued' && job.attempt === 1 && job.error_code !== null,
      )
      expect(retryScheduled).toMatchObject({
        attempt: 1,
        max_attempts: 3,
        error_code: 'EMBEDDING_FAILED',
      })
      const docWhileRetry = await waitDoc(doc.id, (item) => item.status === 'processing')
      expect(docWhileRetry.chunk_count).toBe(0)
      const chunksBefore = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM kb_chunks WHERE document_id = $1',
        [doc.id],
      )
      expect(chunksBefore.rows[0]?.total).toBe(0)
      const usageBefore = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM usage_events
       WHERE user_id = $1 AND request_id = $2 AND source = 'kb_ingest_embedding'`,
        [userId, retryScheduled.id],
      )
      expect(usageBefore.rows[0]?.total).toBe(0)
      expect(control.calls.length).toBeGreaterThanOrEqual(callsBefore + 3)

      control.failRemaining = 0
      control.failStatus = 503
      const callsBeforeRecovery = control.calls.length
      await adminPool.query(
        `UPDATE async_jobs SET run_after = now() - interval '1 second' WHERE id = $1`,
        [retryScheduled.id],
      )
      const recoverySweep = await ingestRunner!.sweep()
      expect(recoverySweep.enqueued).toBeGreaterThanOrEqual(1)
      const indexed = await waitDoc(doc.id, (item) => item.status === 'indexed')
      expect(indexed).toMatchObject({
        status: 'indexed',
        progress: 100,
        error_code: null,
        generation: 1,
      })
      expect(indexed.chunk_count).toBeGreaterThan(0)
      expect(indexed.char_count).toBeGreaterThan(0)
      const recoveredJob = await latestIngestJob(doc.id)
      expect(recoveredJob).toMatchObject({
        id: retryScheduled.id,
        status: 'succeeded',
        attempt: 2,
        max_attempts: 3,
        progress: 100,
        error_code: null,
      })
      expect(control.calls.length).toBeGreaterThan(callsBeforeRecovery)
      const stats = await chunkStats(doc.id, modelAId, 4)
      expect(stats.total).toBe(indexed.chunk_count)
      expect(stats.valid_vectors).toBe(indexed.chunk_count)
      expect(stats.valid_fulltext).toBe(indexed.chunk_count)
      const chunks = await listChunks(doc.id)
      expect(chunks).toHaveLength(indexed.chunk_count)
      expect(chunks.every((chunk) => chunk.embedding_model_id === modelAId)).toBe(true)
      const usageAfter = await adminPool.query<{ total: number; tokens: string; status: string }>(
        `SELECT count(*)::int AS total, COALESCE(sum(input_tokens), 0)::text AS tokens,
              min(status::text) AS status
       FROM usage_events
       WHERE user_id = $1 AND request_id = $2 AND source = 'kb_ingest_embedding'`,
        [userId, recoveredJob.id],
      )
      expect(usageAfter.rows[0]?.total).toBe(1)
      expect(usageAfter.rows[0]?.status).toBe('succeeded')
      expect(Number(usageAfter.rows[0]?.tokens ?? 0)).toBeGreaterThan(0)
    }, 60_000)

    it('retries failed reindex jobs, records failure audit, and recovers stale running jobs via sweep', async () => {
      control.failRemaining = 0
      const kb = await createKb('流水线重建测试知识库', modelAId)
      const firstDoc = await uploadFixtureDoc(
        kb.id,
        MAIN_FIXTURES.find((item) => item.file === 'return_policy.md')!,
        `pipeline-reindex-md-${stamp}`,
      )
      const secondDoc = await uploadFixtureDoc(
        kb.id,
        MAIN_FIXTURES.find((item) => item.file === 'warranty.pdf')!,
        `pipeline-reindex-pdf-${stamp}`,
      )
      await ingestRunner!.sweep()
      const indexedFirst = await waitDoc(firstDoc.doc.id, (doc) => doc.status === 'indexed')
      const indexedSecond = await waitDoc(secondDoc.doc.id, (doc) => doc.status === 'indexed')
      const initialChunks = await adminPool.query<{ total: number; model_a: number }>(
        `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE embedding_model_id = $2 AND embedding_dim = 4)::int AS model_a
       FROM kb_chunks WHERE kb_id = $1 AND user_id = $3`,
        [kb.id, modelAId, userId],
      )
      const beforeReindexTotal = initialChunks.rows[0]?.total ?? 0
      expect(beforeReindexTotal).toBeGreaterThanOrEqual(2)
      expect(initialChunks.rows[0]?.model_a).toBe(beforeReindexTotal)

      const startReindex = async (): Promise<JobBody> => {
        const res = await inject('POST', `/v1/knowledge-bases/${kb.id}/reindex`, {
          payload: { embedding_model_id: modelBId, confirm: true },
          headers: authHeaders(authJson),
        })
        expectStatus(res, 202)
        const job = res.json() as JobBody
        expect(job.type).toBe('kb_reindex')
        expect(job.status).toBe('queued')
        expect(job.max_attempts).toBe(3)
        return job
      }

      const job1 = await startReindex()
      const kbDuring = await waitKb(kb.id, (item) => item.status === 'reindexing')
      expect(kbDuring).toMatchObject({
        status: 'reindexing',
        embedding_model_id: modelBId,
        reindex_from_model_id: modelAId,
        reindex_job_id: job1.id,
      })
      const blockedSearch = await inject('POST', `/v1/knowledge-bases/${kb.id}/search-test`, {
        payload: { query: '退款' },
        headers: authHeaders(authJson),
      })
      expectStatus(blockedSearch, 409)
      expect(errorCode(blockedSearch)).toBe('KB_REINDEXING')

      const reindexJobRow = async (jobId: string): Promise<ReindexJobRow> =>
        (
          await adminPool.query<ReindexJobRow>(
            `SELECT id, status::text AS status, attempt, max_attempts, progress,
                  error_code, result, finished_at
           FROM async_jobs WHERE id = $1`,
            [jobId],
          )
        ).rows[0]!

      control.failStatus = 503
      control.failRemaining = 100

      await adminPool.query(
        `UPDATE async_jobs SET run_after = now() - interval '1 second' WHERE id = $1`,
        [job1.id],
      )
      const first = await reindexRunner!.processJob(job1.id, userId)
      expect(first).toMatchObject({
        processed: false,
        jobId: job1.id,
        reason: 'retry_scheduled',
        errorCode: 'EMBEDDING_FAILED',
      })
      const afterFirst = await reindexJobRow(job1.id)
      expect(afterFirst).toMatchObject({
        status: 'queued',
        attempt: 1,
        max_attempts: 3,
        error_code: 'EMBEDDING_FAILED',
      })
      const kbAfterFirst = await waitKb(kb.id, (item) => item.reindex_job_id === job1.id)
      expect(kbAfterFirst.status).toBe('reindexing')
      const chunksAfterFirst = await adminPool.query<{
        total: number
        model_a: number
        model_b: number
      }>(
        `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE embedding_model_id = $2)::int AS model_a,
              count(*) FILTER (WHERE embedding_model_id = $3)::int AS model_b
       FROM kb_chunks WHERE kb_id = $1 AND user_id = $4`,
        [kb.id, modelAId, modelBId, userId],
      )
      expect(chunksAfterFirst.rows[0]).toEqual({
        total: beforeReindexTotal,
        model_a: beforeReindexTotal,
        model_b: 0,
      })
      const searchWhileRetrying = await inject('POST', `/v1/knowledge-bases/${kb.id}/search-test`, {
        payload: { query: '退款' },
        headers: authHeaders(authJson),
      })
      expectStatus(searchWhileRetrying, 409)

      await adminPool.query(
        `UPDATE async_jobs SET run_after = now() - interval '1 second' WHERE id = $1`,
        [job1.id],
      )
      const second = await reindexRunner!.processJob(job1.id, userId)
      expect(second).toMatchObject({
        processed: false,
        jobId: job1.id,
        reason: 'retry_scheduled',
        errorCode: 'EMBEDDING_FAILED',
      })
      expect(await reindexJobRow(job1.id)).toMatchObject({
        status: 'queued',
        attempt: 2,
        error_code: 'EMBEDDING_FAILED',
      })

      await adminPool.query(
        `UPDATE async_jobs SET run_after = now() - interval '1 second' WHERE id = $1`,
        [job1.id],
      )
      const third = await reindexRunner!.processJob(job1.id, userId)
      expect(third).toMatchObject({
        processed: false,
        jobId: job1.id,
        reason: 'failed',
        errorCode: 'EMBEDDING_FAILED',
      })
      const failedJob = await reindexJobRow(job1.id)
      expect(failedJob).toMatchObject({
        status: 'failed',
        attempt: 3,
        max_attempts: 3,
        error_code: 'EMBEDDING_FAILED',
      })
      expect(failedJob.finished_at).not.toBeNull()
      const failureAudit = await adminPool.query<{
        action: string
        result: string
        metadata: Record<string, unknown>
      }>(
        `SELECT action, result, metadata FROM audit_logs
       WHERE user_id = $1 AND action = 'kb.reindex.failed' AND metadata->>'kb_id' = $2`,
        [userId, kb.id],
      )
      expect(failureAudit.rows).toHaveLength(1)
      expect(failureAudit.rows[0]).toMatchObject({
        action: 'kb.reindex.failed',
        result: 'failed',
      })
      expect(failureAudit.rows[0]?.metadata).toMatchObject({
        kb_id: kb.id,
        error_code: 'EMBEDDING_FAILED',
        attempt: 3,
      })
      const kbAfterFailure = await waitKb(kb.id, (item) => item.status === 'reindexing')
      expect(kbAfterFailure).toMatchObject({
        status: 'reindexing',
        embedding_model_id: modelBId,
        reindex_from_model_id: modelAId,
        reindex_job_id: job1.id,
      })
      const chunksAfterFailure = await adminPool.query<{ total: number; model_a: number }>(
        `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE embedding_model_id = $2)::int AS model_a
       FROM kb_chunks WHERE kb_id = $1 AND user_id = $3`,
        [kb.id, modelAId, userId],
      )
      expect(chunksAfterFailure.rows[0]).toEqual({
        total: beforeReindexTotal,
        model_a: beforeReindexTotal,
      })
      const searchAfterFailure = await inject('POST', `/v1/knowledge-bases/${kb.id}/search-test`, {
        payload: { query: '退款' },
        headers: authHeaders(authJson),
      })
      expectStatus(searchAfterFailure, 409)

      control.failRemaining = 0
      control.failStatus = 503
      const job2 = await startReindex()
      expect(job2.id).not.toBe(job1.id)
      const kbRetrying = await waitKb(kb.id, (item) => item.reindex_job_id === job2.id)
      expect(kbRetrying).toMatchObject({
        status: 'reindexing',
        embedding_model_id: modelBId,
        reindex_from_model_id: modelAId,
      })

      await adminPool.query(
        `UPDATE async_jobs
       SET status = 'running', attempt = 1, progress = 5,
           started_at = now() - interval '1 hour', updated_at = now()
       WHERE id = $1`,
        [job2.id],
      )
      const sweep = await reindexRunner!.sweep()
      expect(sweep.recovered).toBeGreaterThanOrEqual(1)
      expect(sweep.enqueued).toBeGreaterThanOrEqual(1)
      const kbReady = await waitKb(kb.id, (item) => item.status === 'ready', 30_000)
      expect(kbReady).toMatchObject({
        status: 'ready',
        embedding_model_id: modelBId,
        reindex_from_model_id: null,
        reindex_job_id: null,
      })
      const succeededJob = await reindexJobRow(job2.id)
      expect(succeededJob).toMatchObject({
        status: 'succeeded',
        attempt: 2,
        progress: 100,
        error_code: null,
      })
      expect(succeededJob.result?.embedding_dim).toBe(8)
      expect(succeededJob.result?.documents_reindexed).toBe(2)
      expect(succeededJob.finished_at).not.toBeNull()

      const finalChunks = await adminPool.query<{
        total: number
        model_b: number
        model_a: number
        dim_b: number
      }>(
        `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE embedding_model_id = $2 AND embedding_dim = 8)::int AS model_b,
              count(*) FILTER (WHERE embedding_model_id = $3)::int AS model_a,
              count(*) FILTER (WHERE vector_dims(embedding) = 8)::int AS dim_b
       FROM kb_chunks WHERE kb_id = $1 AND user_id = $4`,
        [kb.id, modelBId, modelAId, userId],
      )
      expect(finalChunks.rows[0]?.total).toBe(beforeReindexTotal)
      expect(finalChunks.rows[0]?.model_a).toBe(0)
      expect(finalChunks.rows[0]?.model_b).toBe(beforeReindexTotal)
      expect(finalChunks.rows[0]?.dim_b).toBe(beforeReindexTotal)
      const docsAfter = await Promise.all([
        inject('GET', `/v1/documents/${indexedFirst.id}`, { headers: authHeaders() }),
        inject('GET', `/v1/documents/${indexedSecond.id}`, { headers: authHeaders() }),
      ])
      expect((docsAfter[0]!.json() as DocumentBody).generation).toBe(indexedFirst.generation + 1)
      expect((docsAfter[1]!.json() as DocumentBody).generation).toBe(indexedSecond.generation + 1)
      const chunksFirst = await listChunks(indexedFirst.id)
      const chunksSecond = await listChunks(indexedSecond.id)
      expect(chunksFirst.every((chunk) => chunk.embedding_model_id === modelBId)).toBe(true)
      expect(chunksSecond.every((chunk) => chunk.embedding_model_id === modelBId)).toBe(true)

      const successAudit = await adminPool.query<{ action: string; result: string }>(
        `SELECT action, result FROM audit_logs
       WHERE user_id = $1 AND action IN ('kb.reindex', 'kb.document.reindexed')
         AND metadata->>'kb_id' = $2`,
        [userId, kb.id],
      )
      expect(
        successAudit.rows.filter((row) => row.action === 'kb.reindex' && row.result === 'success'),
      ).toHaveLength(1)
      expect(successAudit.rows.filter((row) => row.action === 'kb.document.reindexed').length).toBe(
        2,
      )
      const failedAuditAfterSuccess = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM audit_logs
       WHERE user_id = $1 AND action = 'kb.reindex.failed' AND metadata->>'kb_id' = $2`,
        [userId, kb.id],
      )
      expect(failedAuditAfterSuccess.rows[0]?.total).toBe(1)

      const searchAfter = await inject('POST', `/v1/knowledge-bases/${kb.id}/search-test`, {
        payload: { query: '退款' },
        headers: authHeaders(authJson),
      })
      expectStatus(searchAfter, 200)
      const searchBody = searchAfter.json() as SearchTestBody
      expect(searchBody.items.some((item) => item.doc_id === indexedFirst.id)).toBe(true)
      expect(searchBody.items.some((item) => item.content.includes('退款'))).toBe(true)
      const queryUsage = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM usage_events
       WHERE user_id = $1 AND source = 'kb_query_embedding' AND model_id = $2`,
        [userId, modelBId],
      )
      expect(queryUsage.rows[0]?.total).toBeGreaterThanOrEqual(1)
      expect(control.calls.some((call) => call.model === 'pipeline-embed-b')).toBe(true)
    }, 90_000)
  },
)
