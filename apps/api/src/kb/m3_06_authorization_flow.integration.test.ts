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

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE'

interface InjectResult {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
  json: () => unknown
}

interface TestInstance {
  ready: () => Promise<void>
  inject: (options: {
    method: Method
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
  description: string | null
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
  finished_at: Date | null
}

interface EmbedCall {
  model: string
  input: string[]
}

interface EmbedControl {
  failStatus: number
  failRemaining: number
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

interface CrossProbe {
  name: string
  method: Method
  foreignUrl: string
  missingUrl: string
  expectedMessage: string
  payload?: unknown
  extraHeaders?: () => Record<string, string>
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 600)}`)
  }
}

function errorBody(res: InjectResult): ErrorBody['error'] {
  return (res.json() as ErrorBody).error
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
  const boundary = `----lifecycle${randomUUID().replaceAll('-', '')}`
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

function hashBytes(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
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
  'knowledge base authorization boundaries and end-to-end lifecycle',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = Date.now().toString(36)
    const ipBase = Math.floor(Math.random() * 40) + 110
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
    let userBId = ''
    let providerAId = ''
    let providerBId = ''
    let modelAId = ''
    let modelBId = ''
    let bModelId = ''
    let ownerKbId = ''
    let otherKbId = ''
    let ownerDocId = ''
    let ownerFailedDocId = ''
    let ownerValidFileId = ''
    let ownerFailedFileId = ''
    let ownerChunkId = ''
    let ownerChunkContent = ''

    const control: EmbedControl = {
      failStatus: 503,
      failRemaining: 0,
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
      const email = `boundary_${tag}_${stamp}_${seq}@example.test`
      emails.push(email)
      return email
    }

    const nextIp = (): string => {
      const ip = `198.51.100.${ipBase + ips.length}`
      ips.push(ip)
      return ip
    }

    const inject = async (
      method: Method,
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

    const createProvider = async (token: string): Promise<string> => {
      const res = await inject('POST', '/v1/providers', {
        payload: {
          vendor_option: 'deepseek',
          api_key: 'boundary-placeholder-provider-key-0123456789',
          verify: false,
        },
        headers: authHeaders(token, authJson),
      })
      expectStatus(res, 201)
      const providerId = (res.json() as { id: string }).id
      await adminPool.query(
        `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
        [providerId],
      )
      return providerId
    }

    const createModel = async (
      token: string,
      providerId: string,
      name: string,
      modelKey: string,
      dim: number,
    ): Promise<string> => {
      const res = await inject('POST', '/v1/models', {
        payload: {
          name,
          provider_id: providerId,
          model_key: modelKey,
          type: 'embedding',
          embedding_dim: dim,
        },
        headers: authHeaders(token, authJson),
      })
      expectStatus(res, 201)
      return (res.json() as { id: string }).id
    }

    const createKbAs = async (
      token: string,
      name: string,
      embeddingModelId: string,
    ): Promise<KnowledgeBaseBody> => {
      const res = await inject('POST', '/v1/knowledge-bases', {
        payload: { name, embedding_model_id: embeddingModelId },
        headers: authHeaders(token),
      })
      expectStatus(res, 201)
      return res.json() as KnowledgeBaseBody
    }

    const uploadBytesAs = async (
      token: string,
      name: string,
      mime: string,
      content: Buffer | string,
    ): Promise<InjectResult> => {
      const body = multipartBody({ name, mime, content })
      return inject('POST', '/v1/files', {
        payload: body.payload,
        headers: authHeaders(token, { 'content-type': body.contentType }),
      })
    }

    const createDocumentAs = async (
      token: string,
      kbId: string,
      fileId: string,
      key: string,
    ): Promise<DocumentBody> => {
      const res = await inject('POST', `/v1/knowledge-bases/${kbId}/documents`, {
        payload: { file_id: fileId },
        headers: authHeaders(token, { ...authJson, 'idempotency-key': key }),
      })
      expectStatus(res, 202)
      const doc = res.json() as DocumentBody
      docIds.push(doc.id)
      return doc
    }

    const uploadInlineDocAs = async (
      token: string,
      kbId: string,
      name: string,
      content: string,
      key: string,
    ): Promise<{ doc: DocumentBody; fileId: string }> => {
      const up = await uploadBytesAs(token, name, 'text/markdown', content)
      expectStatus(up, 201)
      const fileId = (up.json() as { id: string }).id
      return { doc: await createDocumentAs(token, kbId, fileId, key), fileId }
    }

    const latestIngestJob = async (docId: string): Promise<IngestJobRow> =>
      (
        await adminPool.query<IngestJobRow>(
          `SELECT id, status::text AS status, attempt, max_attempts, progress, error_code,
                  run_after, finished_at
           FROM async_jobs
           WHERE type = 'kb_ingest' AND payload->>'document_id' = $1
           ORDER BY created_at DESC, id DESC
           LIMIT 1`,
          [docId],
        )
      ).rows[0]!

    const waitDoc = async (
      token: string,
      docId: string,
      predicate: (doc: DocumentBody) => boolean,
      timeoutMs = 30_000,
    ): Promise<DocumentBody> => {
      const deadline = Date.now() + timeoutMs
      let last: DocumentBody | undefined
      while (Date.now() < deadline) {
        const res = await inject('GET', `/v1/documents/${docId}`, {
          headers: authHeaders(token),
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
      timeoutMs = 30_000,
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

    const listChunksAs = async (token: string, docId: string): Promise<ChunkBody[]> => {
      const res = await inject('GET', `/v1/documents/${docId}/chunks`, {
        headers: authHeaders(token),
      })
      expectStatus(res, 200)
      return (res.json() as { items: ChunkBody[] }).items
    }

    const resourceSnapshot = async () => {
      const kb = await adminPool.query(
        `SELECT kb.id, kb.user_id, kb.name, kb.description, kb.folder_id, kb.embedding_model_id,
                kb.agent_model_id, kb.vlm_model_id, kb.status::text AS status,
                kb.reindex_job_id, kb.reindex_from_model_id, kb.search_config,
                (SELECT count(*)::int FROM kb_documents d
                   WHERE d.kb_id = kb.id AND d.user_id = kb.user_id) AS document_count,
                (SELECT COALESCE(sum(d.chunk_count), 0)::int FROM kb_documents d
                   WHERE d.kb_id = kb.id AND d.user_id = kb.user_id) AS chunk_count,
                kb.created_at, kb.updated_at
         FROM knowledge_bases kb
         WHERE kb.id = ANY($1::uuid[])
         ORDER BY kb.id`,
        [[ownerKbId, otherKbId]],
      )
      const docs = await adminPool.query(
        `SELECT id, name, status::text AS status, enabled, chunk_count, char_count, error_code,
                error_message, generation, updated_at
         FROM kb_documents
         WHERE kb_id = $1
         ORDER BY id`,
        [ownerKbId],
      )
      const chunks = await adminPool.query(
        `SELECT c.id, c.document_id AS doc_id, c.seq, c.content, c.token_count, c.enabled,
                c.embedding_model_id, c.embedding_dim, c.metadata, c.updated_at
         FROM kb_chunks c
         WHERE c.kb_id = $1
         ORDER BY c.document_id, c.seq, c.id`,
        [ownerKbId],
      )
      const files = await adminPool.query(
        `SELECT id, status::text AS status, size_bytes, sha256, created_at
         FROM files
         WHERE id = ANY($1::uuid[])
         ORDER BY id`,
        [[ownerValidFileId, ownerFailedFileId]],
      )
      const history = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM kb_test_history WHERE kb_id = $1`,
        [ownerKbId],
      )
      const jobs = await adminPool.query(
        `SELECT id, status::text AS status, attempt, max_attempts, error_code, updated_at
         FROM async_jobs
         WHERE payload->>'kb_id' = $1
         ORDER BY id`,
        [ownerKbId],
      )
      const outbox = await adminPool.query(
        `SELECT id, status, attempt, published_at, available_at, created_at
         FROM outbox
         WHERE aggregate_id = ANY($1::uuid[])
         ORDER BY id`,
        [[ownerDocId, ownerFailedDocId]],
      )
      const audits = await adminPool.query<{ user_id: string; total: number }>(
        `SELECT user_id, count(*)::int AS total
         FROM audit_logs
         WHERE user_id = ANY($1::uuid[])
         GROUP BY user_id
         ORDER BY user_id`,
        [[userAId, userBId]],
      )
      const fileKeys = await adminPool.query<{ id: string; object_key: string }>(
        `SELECT id, object_key FROM files WHERE id = ANY($1::uuid[]) ORDER BY id`,
        [[ownerValidFileId, ownerFailedFileId]],
      )
      const objectHashes: Record<string, string> = {}
      for (const row of fileKeys.rows) {
        const bytes = await storage.getBytes(row.object_key)
        objectHashes[row.id] = hashBytes(bytes)
      }
      return {
        kb: kb.rows,
        docs: docs.rows,
        chunks: chunks.rows,
        files: files.rows,
        history: history.rows[0]?.total ?? 0,
        jobs: jobs.rows,
        outbox: outbox.rows,
        audits: audits.rows,
        objectHashes,
        embeddingCalls: control.calls.length,
        successfulEmbeddingCalls: control.successfulCalls,
      }
    }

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

      const loggedInA = await login(nextEmail('owner'), nextIp())
      const loggedInB = await login(nextEmail('other'), nextIp())
      tokenA = loggedInA.accessToken
      userAId = loggedInA.userId
      tokenB = loggedInB.accessToken
      userBId = loggedInB.userId

      providerAId = await createProvider(tokenA)
      providerBId = await createProvider(tokenB)
      modelAId = await createModel(tokenA, providerAId, '流程验证嵌入模型 A', 'authflow-embed-a', 4)
      modelBId = await createModel(tokenA, providerAId, '流程验证嵌入模型 B', 'authflow-embed-b', 8)
      bModelId = await createModel(tokenB, providerBId, '隔离用户嵌入模型', 'isolation-embed-a', 4)

      const ownerKb = await createKbAs(tokenA, '权限隔离主知识库', modelAId)
      ownerKbId = ownerKb.id
      const otherKb = await createKbAs(tokenB, '另一用户知识库', bModelId)
      otherKbId = otherKb.id

      const validBytes = readFileSync(path.join(FIXTURE_DIR, 'return_policy.md'))
      const validUpload = await uploadBytesAs(
        tokenA,
        'return_policy.md',
        'text/markdown',
        validBytes,
      )
      expectStatus(validUpload, 201)
      ownerValidFileId = (validUpload.json() as { id: string }).id
      const ownerDoc = await createDocumentAs(
        tokenA,
        ownerKbId,
        ownerValidFileId,
        `boundary-owner-${stamp}`,
      )
      ownerDocId = ownerDoc.id

      const failedBytes = readFileSync(path.join(FIXTURE_DIR, 'corrupt.pdf'))
      const failedUpload = await uploadBytesAs(
        tokenA,
        'corrupt.pdf',
        'application/pdf',
        failedBytes,
      )
      expectStatus(failedUpload, 201)
      ownerFailedFileId = (failedUpload.json() as { id: string }).id
      const ownerFailedDoc = await createDocumentAs(
        tokenA,
        ownerKbId,
        ownerFailedFileId,
        `boundary-failed-${stamp}`,
      )
      ownerFailedDocId = ownerFailedDoc.id

      ingestRunner = workerDist.createKbIngestRunner({
        pool: workerPool,
        sweepPool,
        storage,
        redisUrl: runtime.config.REDIS_URL,
        timeoutMs: 60_000,
        memoryMb: 512,
        concurrency: 2,
        retryBackoffSeconds: [3600, 3600, 3600],
        embeddingTransport: transport,
        embedTimeoutMs: 10_000,
      })
      reindexRunner = workerDist.createKbReindexRunner({
        pool: workerPool,
        sweepPool,
        redisUrl: runtime.config.REDIS_URL,
        concurrency: 1,
        retryBackoffSeconds: [3600, 3600, 3600],
        embeddingTransport: transport,
        embedTimeoutMs: 10_000,
      })

      const sweep = await ingestRunner.sweep()
      expect(sweep.published).toBeGreaterThanOrEqual(2)
      const indexed = await waitDoc(tokenA, ownerDocId, (doc) => doc.status === 'indexed', 60_000)
      expect(indexed.chunk_count).toBeGreaterThan(0)
      const failed = await waitDoc(
        tokenA,
        ownerFailedDocId,
        (doc) => doc.status === 'failed',
        60_000,
      )
      expect(failed.error_code).toBe('PARSE_CORRUPTED')
      const chunks = await listChunksAs(tokenA, ownerDocId)
      expect(chunks).toHaveLength(indexed.chunk_count)
      ownerChunkId = chunks[0]!.id
      ownerChunkContent = chunks[0]!.content
    }, 90_000)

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

    it('requires authentication for every knowledge base, document, chunk and file route', async () => {
      control.failRemaining = 0
      const before = await resourceSnapshot()
      const probes: Array<{ name: string; method: Method; url: string; payload?: unknown }> = [
        { name: 'list folders', method: 'GET', url: '/v1/kb-folders' },
        {
          name: 'create folder',
          method: 'POST',
          url: '/v1/kb-folders',
          payload: { name: '匿名文件夹' },
        },
        {
          name: 'patch folder',
          method: 'PATCH',
          url: `/v1/kb-folders/${randomUUID()}`,
          payload: { name: '匿名修改' },
        },
        { name: 'delete folder', method: 'DELETE', url: `/v1/kb-folders/${randomUUID()}` },
        {
          name: 'create kb',
          method: 'POST',
          url: '/v1/knowledge-bases',
          payload: { name: '匿名库', embedding_model_id: modelAId },
        },
        { name: 'list kbs', method: 'GET', url: '/v1/knowledge-bases' },
        { name: 'get kb', method: 'GET', url: `/v1/knowledge-bases/${ownerKbId}` },
        { name: 'delete kb', method: 'DELETE', url: `/v1/knowledge-bases/${ownerKbId}` },
        {
          name: 'reindex kb',
          method: 'POST',
          url: `/v1/knowledge-bases/${ownerKbId}/reindex`,
          payload: { embedding_model_id: modelBId, confirm: true },
        },
        {
          name: 'get search config',
          method: 'GET',
          url: `/v1/knowledge-bases/${ownerKbId}/search-config`,
        },
        {
          name: 'patch search config',
          method: 'PATCH',
          url: `/v1/knowledge-bases/${ownerKbId}/search-config`,
          payload: { search_mode: 'full_text' },
        },
        {
          name: 'search test',
          method: 'POST',
          url: `/v1/knowledge-bases/${ownerKbId}/search-test`,
          payload: { query: '退款' },
        },
        {
          name: 'list documents',
          method: 'GET',
          url: `/v1/knowledge-bases/${ownerKbId}/documents`,
        },
        {
          name: 'create document',
          method: 'POST',
          url: `/v1/knowledge-bases/${ownerKbId}/documents`,
          payload: { file_id: ownerValidFileId },
        },
        { name: 'get document', method: 'GET', url: `/v1/documents/${ownerDocId}` },
        {
          name: 'patch document',
          method: 'PATCH',
          url: `/v1/documents/${ownerDocId}`,
          payload: { name: '匿名修改' },
        },
        { name: 'delete document', method: 'DELETE', url: `/v1/documents/${ownerDocId}` },
        { name: 'retry document', method: 'POST', url: `/v1/documents/${ownerFailedDocId}/retry` },
        {
          name: 'error report',
          method: 'GET',
          url: `/v1/documents/${ownerFailedDocId}/error-report`,
        },
        { name: 'list chunks', method: 'GET', url: `/v1/documents/${ownerDocId}/chunks` },
        {
          name: 'insert chunk',
          method: 'POST',
          url: `/v1/documents/${ownerDocId}/chunks`,
          payload: { content: '匿名插入的分段' },
        },
        {
          name: 'patch chunk',
          method: 'PATCH',
          url: `/v1/chunks/${ownerChunkId}`,
          payload: { content: '匿名修改的分段' },
        },
        { name: 'delete chunk', method: 'DELETE', url: `/v1/chunks/${ownerChunkId}` },
        { name: 'upload file', method: 'POST', url: '/v1/files' },
        { name: 'download file', method: 'GET', url: `/v1/files/${ownerValidFileId}/download` },
      ]
      for (const probe of probes) {
        const res = await inject(probe.method, probe.url, {
          ...(probe.payload !== undefined ? { payload: probe.payload } : {}),
          headers: probe.payload !== undefined ? authJson : {},
        })
        expectStatus(res, 401)
        expect(errorBody(res).code, probe.name).toBe('UNAUTHENTICATED')
      }
      expect(await resourceSnapshot()).toEqual(before)
    })

    it('returns non-disclosing 404 responses and leaves resources unchanged for cross-user access', async () => {
      control.failRemaining = 0
      const before = await resourceSnapshot()

      const listB = await inject('GET', '/v1/knowledge-bases?limit=100', {
        headers: authHeaders(tokenB),
      })
      expectStatus(listB, 200)
      expect((listB.json() as { items: KnowledgeBaseBody[] }).items.map((item) => item.id)).toEqual(
        [otherKbId],
      )
      const searchB = await inject('GET', '/v1/knowledge-bases?q=权限隔离主知识库', {
        headers: authHeaders(tokenB),
      })
      expectStatus(searchB, 200)
      expect((searchB.json() as { items: KnowledgeBaseBody[] }).items).toEqual([])

      const ownKbB = await inject('GET', `/v1/knowledge-bases/${otherKbId}`, {
        headers: authHeaders(tokenB),
      })
      expectStatus(ownKbB, 200)
      const ownConfigB = await inject('GET', `/v1/knowledge-bases/${otherKbId}/search-config`, {
        headers: authHeaders(tokenB),
      })
      expectStatus(ownConfigB, 200)

      const rlsClient = await workerPool.connect()
      try {
        await rlsClient.query('BEGIN')
        await rlsClient.query("SELECT set_config('app.user_id', $1, true)", [userBId])
        const rls = await rlsClient.query<{ kb: number; docs: number; chunks: number }>(
          `SELECT
             (SELECT count(*)::int FROM knowledge_bases WHERE id = $1) AS kb,
             (SELECT count(*)::int FROM kb_documents WHERE id = $2) AS docs,
             (SELECT count(*)::int FROM kb_chunks WHERE id = $3) AS chunks`,
          [ownerKbId, ownerDocId, ownerChunkId],
        )
        expect(rls.rows[0]).toEqual({ kb: 0, docs: 0, chunks: 0 })
        await rlsClient.query('ROLLBACK')
      } finally {
        rlsClient.release()
      }

      const missingKbId = randomUUID()
      const missingDocId = randomUUID()
      const missingChunkId = randomUUID()
      const missingFileId = randomUUID()
      const kbProbe = (
        name: string,
        method: Method,
        suffix: string,
        payload?: unknown,
        extraHeaders?: () => Record<string, string>,
      ): CrossProbe => ({
        name,
        method,
        foreignUrl: `/v1/knowledge-bases/${ownerKbId}${suffix}`,
        missingUrl: `/v1/knowledge-bases/${missingKbId}${suffix}`,
        expectedMessage: '知识库不存在或无权访问',
        ...(payload !== undefined ? { payload } : {}),
        ...(extraHeaders ? { extraHeaders } : {}),
      })
      const docProbe = (
        name: string,
        method: Method,
        suffix: string,
        payload?: unknown,
      ): CrossProbe => ({
        name,
        method,
        foreignUrl: `/v1/documents/${ownerDocId}${suffix}`,
        missingUrl: `/v1/documents/${missingDocId}${suffix}`,
        expectedMessage: '文档不存在或无权访问',
        ...(payload !== undefined ? { payload } : {}),
      })
      const failedDocProbe = (
        name: string,
        method: Method,
        suffix: string,
        payload?: unknown,
      ): CrossProbe => ({
        name,
        method,
        foreignUrl: `/v1/documents/${ownerFailedDocId}${suffix}`,
        missingUrl: `/v1/documents/${missingDocId}${suffix}`,
        expectedMessage: '文档不存在或无权访问',
        ...(payload !== undefined ? { payload } : {}),
      })
      const chunkProbe = (name: string, method: Method, payload?: unknown): CrossProbe => ({
        name,
        method,
        foreignUrl: `/v1/chunks/${ownerChunkId}`,
        missingUrl: `/v1/chunks/${missingChunkId}`,
        expectedMessage: '分块不存在或无权访问',
        ...(payload !== undefined ? { payload } : {}),
      })

      const probes: CrossProbe[] = [
        kbProbe('get kb', 'GET', ''),
        kbProbe('delete kb', 'DELETE', ''),
        kbProbe('reindex kb', 'POST', '/reindex', {
          embedding_model_id: bModelId,
          confirm: true,
        }),
        kbProbe('get search config', 'GET', '/search-config'),
        kbProbe('patch search config', 'PATCH', '/search-config', { search_mode: 'full_text' }),
        kbProbe('search test', 'POST', '/search-test', { query: '退款' }),
        kbProbe('list documents', 'GET', '/documents'),
        kbProbe('create document', 'POST', '/documents', { file_id: ownerValidFileId }, () => ({
          'idempotency-key': randomUUID(),
        })),
        docProbe('get document', 'GET', ''),
        docProbe('patch document', 'PATCH', '', { name: '越权修改' }),
        docProbe('delete document', 'DELETE', ''),
        docProbe('list chunks', 'GET', '/chunks'),
        docProbe('insert chunk', 'POST', '/chunks', { content: '越权插入的分段内容' }),
        failedDocProbe('retry document', 'POST', '/retry'),
        failedDocProbe('error report', 'GET', '/error-report'),
        chunkProbe('patch chunk', 'PATCH', { content: '越权修改的分段内容' }),
        chunkProbe('delete chunk', 'DELETE'),
        {
          name: 'download file',
          method: 'GET',
          foreignUrl: `/v1/files/${ownerValidFileId}/download`,
          missingUrl: `/v1/files/${missingFileId}/download`,
          expectedMessage: '文件不存在或无权访问',
        },
      ]

      const checked: string[] = []
      for (const probe of probes) {
        const makeHeaders = () => {
          const extra: Record<string, string> = {}
          if (probe.payload !== undefined) Object.assign(extra, authJson)
          if (probe.extraHeaders) Object.assign(extra, probe.extraHeaders())
          return authHeaders(tokenB, extra)
        }
        const foreign = await inject(probe.method, probe.foreignUrl, {
          ...(probe.payload !== undefined ? { payload: probe.payload } : {}),
          headers: makeHeaders(),
        })
        const missing = await inject(probe.method, probe.missingUrl, {
          ...(probe.payload !== undefined ? { payload: probe.payload } : {}),
          headers: makeHeaders(),
        })
        expectStatus(foreign, 404)
        expectStatus(missing, 404)
        const foreignError = errorBody(foreign)
        const missingError = errorBody(missing)
        expect(foreignError.code, probe.name).toBe('NOT_FOUND')
        expect(foreignError.message, probe.name).toBe(probe.expectedMessage)
        expect(
          {
            status: foreign.statusCode,
            code: foreignError.code,
            message: foreignError.message,
          },
          probe.name,
        ).toEqual({
          status: missing.statusCode,
          code: missingError.code,
          message: missingError.message,
        })
        checked.push(probe.name)
      }
      expect(checked).toHaveLength(18)

      const ownerDownload = await inject('GET', `/v1/files/${ownerValidFileId}/download`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(ownerDownload, 302)
      expect(ownerDownload.headers.location).toBeTruthy()
      const ownerChunksAfter = await listChunksAs(tokenA, ownerDocId)
      expect(ownerChunksAfter[0]?.content).toBe(ownerChunkContent)

      expect(await resourceSnapshot()).toEqual(before)
    })

    it('manages folders, filters knowledge bases by folder, and moves items to root on folder deletion', async () => {
      control.failRemaining = 0
      type FolderBody = {
        id: string
        name: string
        description: string | null
        kb_count: number
        created_at: string
      }
      type KbFolderBody = KnowledgeBaseBody & { folder_id: string | null }

      const blank = await inject('POST', '/v1/kb-folders', {
        payload: { name: '   ' },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(blank, 400)
      expect(errorBody(blank).code).toBe('VALIDATION_ERROR')

      const createA = await inject('POST', '/v1/kb-folders', {
        payload: { name: '  客户资料  ', description: '  客户交付资料  ' },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(createA, 201)
      const folderA = createA.json() as FolderBody
      expect(folderA).toMatchObject({
        name: '客户资料',
        description: '客户交付资料',
        kb_count: 0,
      })

      const duplicate = await inject('POST', '/v1/kb-folders', {
        payload: { name: ' 客户资料 ' },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(duplicate, 409)
      expect(errorBody(duplicate).code).toBe('CONFLICT')
      expect(errorBody(duplicate).details).toEqual([{ field: 'name', reason: 'duplicate' }])

      const createB = await inject('POST', '/v1/kb-folders', {
        payload: { name: '客户资料' },
        headers: authHeaders(tokenB, authJson),
      })
      expectStatus(createB, 201)
      const folderB = createB.json() as FolderBody

      const crossPatch = await inject('PATCH', `/v1/kb-folders/${folderA.id}`, {
        payload: { name: '越权修改' },
        headers: authHeaders(tokenB, authJson),
      })
      expectStatus(crossPatch, 404)
      expect(errorBody(crossPatch).code).toBe('NOT_FOUND')
      const crossDelete = await inject('DELETE', `/v1/kb-folders/${folderA.id}`, {
        headers: authHeaders(tokenB),
      })
      expectStatus(crossDelete, 404)
      expect(errorBody(crossDelete).code).toBe('NOT_FOUND')

      const listB = await inject('GET', '/v1/kb-folders', { headers: authHeaders(tokenB) })
      expectStatus(listB, 200)
      expect((listB.json() as { items: FolderBody[] }).items.map((item) => item.id)).toEqual([
        folderB.id,
      ])

      const folderKbRes = await inject('POST', '/v1/knowledge-bases', {
        payload: {
          name: '文件夹内知识库',
          embedding_model_id: modelAId,
          folder_id: folderA.id,
        },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(folderKbRes, 201)
      const folderKb = folderKbRes.json() as KbFolderBody
      expect(folderKb.folder_id).toBe(folderA.id)

      const rootKbRes = await inject('POST', '/v1/knowledge-bases', {
        payload: { name: '根目录筛选知识库', embedding_model_id: modelAId },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(rootKbRes, 201)
      const rootKb = rootKbRes.json() as KbFolderBody
      expect(rootKb.folder_id).toBeNull()

      const inFolder = await inject(
        'GET',
        `/v1/knowledge-bases?limit=100&folder_id=${folderA.id}`,
        {
          headers: authHeaders(tokenA),
        },
      )
      expectStatus(inFolder, 200)
      expect((inFolder.json() as { items: KbFolderBody[] }).items.map((item) => item.id)).toEqual([
        folderKb.id,
      ])

      const inRoot = await inject('GET', '/v1/knowledge-bases?limit=100&folder_id=root', {
        headers: authHeaders(tokenA),
      })
      expectStatus(inRoot, 200)
      const rootIds = (inRoot.json() as { items: KbFolderBody[] }).items.map((item) => item.id)
      expect(rootIds).toContain(rootKb.id)
      expect(rootIds).not.toContain(folderKb.id)

      const invalidFilter = await inject('GET', '/v1/knowledge-bases?folder_id=not-a-uuid', {
        headers: authHeaders(tokenA),
      })
      expectStatus(invalidFilter, 400)
      expect(errorBody(invalidFilter).code).toBe('VALIDATION_ERROR')

      const foldersAfterKb = await inject('GET', '/v1/kb-folders', {
        headers: authHeaders(tokenA),
      })
      expectStatus(foldersAfterKb, 200)
      expect(
        (foldersAfterKb.json() as { items: FolderBody[] }).items.find(
          (item) => item.id === folderA.id,
        )?.kb_count,
      ).toBe(1)

      const emptyPatch = await inject('PATCH', `/v1/kb-folders/${folderA.id}`, {
        payload: {},
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(emptyPatch, 400)
      expect(errorBody(emptyPatch).code).toBe('VALIDATION_ERROR')

      const rename = await inject('PATCH', `/v1/kb-folders/${folderA.id}`, {
        payload: { name: '客户成功资料' },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(rename, 200)
      expect(rename.json()).toMatchObject({
        id: folderA.id,
        name: '客户成功资料',
        description: '客户交付资料',
        kb_count: 1,
      })

      const secondFolderRes = await inject('POST', '/v1/kb-folders', {
        payload: { name: '第二个资料' },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(secondFolderRes, 201)
      const secondFolder = secondFolderRes.json() as FolderBody
      const duplicateRename = await inject('PATCH', `/v1/kb-folders/${secondFolder.id}`, {
        payload: { name: '客户成功资料' },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(duplicateRename, 409)
      expect(errorBody(duplicateRename).code).toBe('CONFLICT')

      const clearDescription = await inject('PATCH', `/v1/kb-folders/${folderA.id}`, {
        payload: { description: null },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(clearDescription, 200)
      expect(clearDescription.json()).toMatchObject({ name: '客户成功资料', description: null })

      const deleted = await inject('DELETE', `/v1/kb-folders/${folderA.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(deleted, 204)
      const movedKb = await inject('GET', `/v1/knowledge-bases/${folderKb.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(movedKb, 200)
      expect((movedKb.json() as KbFolderBody).folder_id).toBeNull()
      const rootAfterDelete = await inject('GET', '/v1/knowledge-bases?limit=100&folder_id=root', {
        headers: authHeaders(tokenA),
      })
      expectStatus(rootAfterDelete, 200)
      expect(
        (rootAfterDelete.json() as { items: KbFolderBody[] }).items.map((item) => item.id),
      ).toContain(folderKb.id)
      const deleteAgain = await inject('DELETE', `/v1/kb-folders/${folderA.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(deleteAgain, 404)

      for (const [token, kbId] of [
        [tokenA, folderKb.id],
        [tokenA, rootKb.id],
      ] as const) {
        const res = await inject('DELETE', `/v1/knowledge-bases/${kbId}`, {
          headers: authHeaders(token),
        })
        expectStatus(res, 204)
      }
      for (const [token, folderId] of [
        [tokenA, secondFolder.id],
        [tokenB, folderB.id],
      ] as const) {
        const res = await inject('DELETE', `/v1/kb-folders/${folderId}`, {
          headers: authHeaders(token),
        })
        expectStatus(res, 204)
      }
    })

    it('runs create, upload, failure retry, reindex and cascading delete end to end', async () => {
      control.failRemaining = 0
      const blankName = await inject('POST', '/v1/knowledge-bases', {
        payload: { name: '   ', embedding_model_id: modelAId },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(blankName, 400)
      expect(errorBody(blankName).code).toBe('VALIDATION_ERROR')

      const kb = await createKbAs(tokenA, '生命周期验证知识库', modelAId)
      expect(kb).toMatchObject({
        status: 'ready',
        embedding_model_id: modelAId,
        document_count: 0,
        chunk_count: 0,
      })
      const duplicate = await inject('POST', '/v1/knowledge-bases', {
        payload: { name: '生命周期验证知识库', embedding_model_id: modelAId },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(duplicate, 409)
      expect(errorBody(duplicate).code).toBe('CONFLICT')

      control.failRemaining = 100
      const lifecycleContent = [
        '# 退款与售后政策',
        '退款申请需在签收后七日内提交，经审核后原路退回支付账户。',
        '售后电话在工作日九点至十八点提供服务。',
      ].join('\n')
      const { doc, fileId } = await uploadInlineDocAs(
        tokenA,
        kb.id,
        'refund_policy.md',
        lifecycleContent,
        `lifecycle-main-${stamp}`,
      )
      expect(doc).toMatchObject({
        status: 'pending',
        progress: 0,
        generation: 1,
        chunk_count: 0,
        char_count: 0,
        error_code: null,
        error_message: null,
      })
      const pendingOutbox = await adminPool.query<{ status: string }>(
        `SELECT status FROM outbox
         WHERE aggregate_type = 'kb_document' AND aggregate_id = $1
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [doc.id],
      )
      expect(pendingOutbox.rows[0]?.status).toBe('pending')

      const callsBeforeIngest = control.calls.length
      const firstSweep = await ingestRunner!.sweep()
      expect(firstSweep.published).toBeGreaterThanOrEqual(1)
      const firstJob = await waitIngestJob(
        doc.id,
        (job) =>
          job.status === 'queued' && job.attempt === 1 && job.error_code === 'EMBEDDING_FAILED',
        30_000,
      )
      expect(firstJob.max_attempts).toBe(3)
      expect(control.calls.length).toBeGreaterThan(callsBeforeIngest)
      const afterFirstFailure = (
        await inject('GET', `/v1/documents/${doc.id}`, {
          headers: authHeaders(tokenA),
        })
      ).json() as DocumentBody
      expect(afterFirstFailure).toMatchObject({
        status: 'processing',
        generation: 1,
        chunk_count: 0,
        char_count: 0,
      })
      expect(afterFirstFailure.progress).toBeGreaterThan(0)
      expect(afterFirstFailure.progress).toBeLessThan(100)

      await adminPool.query(
        `UPDATE async_jobs SET run_after = now() - interval '1 second' WHERE id = $1`,
        [firstJob.id],
      )
      const secondAttempt = await ingestRunner!.processJob(firstJob.id, userAId)
      expect(secondAttempt).toMatchObject({
        processed: false,
        jobId: firstJob.id,
        documentId: doc.id,
        reason: 'retry_scheduled',
        errorCode: 'EMBEDDING_FAILED',
      })
      const jobAfterSecond = await latestIngestJob(doc.id)
      expect(jobAfterSecond).toMatchObject({
        id: firstJob.id,
        status: 'queued',
        attempt: 2,
        max_attempts: 3,
        error_code: 'EMBEDDING_FAILED',
      })

      await adminPool.query(
        `UPDATE async_jobs SET run_after = now() - interval '1 second' WHERE id = $1`,
        [firstJob.id],
      )
      const finalFailure = await ingestRunner!.processJob(firstJob.id, userAId)
      expect(finalFailure).toMatchObject({
        processed: false,
        jobId: firstJob.id,
        documentId: doc.id,
        reason: 'failed',
        errorCode: 'EMBEDDING_FAILED',
      })
      const failedJob = await latestIngestJob(doc.id)
      expect(failedJob).toMatchObject({
        id: firstJob.id,
        status: 'failed',
        attempt: 3,
        max_attempts: 3,
        error_code: 'EMBEDDING_FAILED',
      })
      expect(failedJob.finished_at).not.toBeNull()

      const failedDocRes = await inject('GET', `/v1/documents/${doc.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(failedDocRes, 200)
      const failedDoc = failedDocRes.json() as DocumentBody
      expect(failedDoc).toMatchObject({
        status: 'failed',
        error_code: 'EMBEDDING_FAILED',
        generation: 1,
        chunk_count: 0,
        char_count: 0,
      })
      expect(failedDoc.error_message).toBeTruthy()
      expect(failedDoc.progress).toBeGreaterThan(0)
      expect(failedDoc.progress).toBeLessThan(100)
      const failedArtifacts = await adminPool.query<{ chunks: number; staging: number }>(
        `SELECT
           (SELECT count(*)::int FROM kb_chunks WHERE document_id = $1) AS chunks,
           (SELECT count(*)::int FROM kb_document_staging WHERE document_id = $1) AS staging`,
        [doc.id],
      )
      expect(failedArtifacts.rows[0]).toEqual({ chunks: 0, staging: 0 })

      const failedReport = await inject('GET', `/v1/documents/${doc.id}/error-report`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(failedReport, 200)
      expect(String(failedReport.headers['content-type'])).toContain('text/markdown')
      expect(String(failedReport.headers['content-disposition'])).toContain('attachment')
      for (const expectedText of [
        '# 文档解析失败说明',
        'refund_policy.md',
        'EMBEDDING_FAILED',
        '文档代次：1',
        '处理尝试次数：3',
        '原始文件未被修改',
        '嵌入服务暂时不可用',
      ]) {
        expect(failedReport.body).toContain(expectedText)
      }
      const failedAudit = await adminPool.query<{ result: string; attempt: number }>(
        `SELECT result, (metadata->>'attempt')::int AS attempt
         FROM audit_logs
         WHERE user_id = $1 AND action = 'kb.document.ingest_failed'
           AND metadata->>'document_id' = $2`,
        [userAId, doc.id],
      )
      expect(failedAudit.rows.some((row) => row.result === 'failed' && row.attempt === 3)).toBe(
        true,
      )
      const originalFile = await adminPool.query<{ object_key: string; status: string }>(
        `SELECT object_key, status::text AS status FROM files WHERE id = $1`,
        [fileId],
      )
      expect(originalFile.rows[0]?.status).toBe('ready')
      expect(hashBytes(await storage.getBytes(originalFile.rows[0]!.object_key))).toBe(
        hashBytes(Buffer.from(lifecycleContent, 'utf8')),
      )

      control.failRemaining = 0
      const retryRes = await inject('POST', `/v1/documents/${doc.id}/retry`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(retryRes, 202)
      const retriedDoc = retryRes.json() as DocumentBody
      expect(retriedDoc).toMatchObject({
        id: doc.id,
        status: 'processing',
        generation: 2,
        progress: 0,
        chunk_count: 0,
        char_count: 0,
        error_code: null,
        error_message: null,
      })
      const concurrentRetry = await inject('POST', `/v1/documents/${doc.id}/retry`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(concurrentRetry, 409)
      expect(errorBody(concurrentRetry).code).toBe('CONFLICT')
      const retryJob = await latestIngestJob(doc.id)
      expect(retryJob.id).not.toBe(firstJob.id)
      expect(retryJob).toMatchObject({ status: 'queued', attempt: 0, max_attempts: 3 })
      const retryOutbox = await adminPool.query<{ status: string }>(
        `SELECT status FROM outbox
         WHERE aggregate_type = 'kb_document' AND aggregate_id = $1
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [doc.id],
      )
      expect(retryOutbox.rows[0]?.status).toBe('pending')
      const retrySweep = await ingestRunner!.sweep()
      expect(retrySweep.published).toBeGreaterThanOrEqual(1)
      expect(retrySweep.enqueued).toBeGreaterThanOrEqual(1)

      const indexedDoc = await waitDoc(
        tokenA,
        doc.id,
        (item) => item.status === 'indexed' && item.generation === 2,
        40_000,
      )
      expect(indexedDoc).toMatchObject({
        status: 'indexed',
        progress: 100,
        generation: 2,
        error_code: null,
        error_message: null,
      })
      expect(indexedDoc.chunk_count).toBeGreaterThan(0)
      expect(indexedDoc.char_count).toBeGreaterThan(0)
      const indexedJob = await latestIngestJob(doc.id)
      expect(indexedJob).toMatchObject({
        id: retryJob.id,
        status: 'succeeded',
        attempt: 1,
        progress: 100,
        error_code: null,
      })
      const modelAChunks = await listChunksAs(tokenA, doc.id)
      expect(modelAChunks).toHaveLength(indexedDoc.chunk_count)
      expect(
        modelAChunks.every(
          (chunk) =>
            chunk.embedding_model_id === modelAId &&
            chunk.embedding_dim === 4 &&
            chunk.content.trim().length > 0 &&
            chunk.token_count >= 1,
        ),
      ).toBe(true)
      expect(modelAChunks.map((chunk) => chunk.seq)).toEqual(
        Array.from({ length: indexedDoc.chunk_count }, (_value, index) => index + 1),
      )
      const indexedStats = await adminPool.query<{
        total: number
        valid: number
        fulltext: number
      }>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (
                  WHERE embedding_model_id = $2 AND embedding_dim = 4 AND vector_dims(embedding) = 4
                )::int AS valid,
                count(*) FILTER (WHERE search_tsv IS NOT NULL)::int AS fulltext
         FROM kb_chunks WHERE document_id = $1 AND user_id = $3`,
        [doc.id, modelAId, userAId],
      )
      expect(indexedStats.rows[0]).toEqual({
        total: indexedDoc.chunk_count,
        valid: indexedDoc.chunk_count,
        fulltext: indexedDoc.chunk_count,
      })
      const retryAudit = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM audit_logs
         WHERE user_id = $1 AND action = 'kb.document.retry'
           AND metadata->>'document_id' = $2`,
        [userAId, doc.id],
      )
      expect(retryAudit.rows[0]?.total).toBe(1)
      const indexedAudit = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM audit_logs
         WHERE user_id = $1 AND action = 'kb.document.indexed' AND result = 'success'
           AND metadata->>'document_id' = $2`,
        [userAId, doc.id],
      )
      expect(indexedAudit.rows[0]?.total).toBeGreaterThanOrEqual(1)
      const retryUsage = await adminPool.query<{ total: number; status: string; tokens: string }>(
        `SELECT count(*)::int AS total, min(status::text) AS status,
                COALESCE(sum(input_tokens), 0)::text AS tokens
         FROM usage_events
         WHERE user_id = $1 AND request_id = $2 AND source = 'kb_ingest_embedding'`,
        [userAId, retryJob.id],
      )
      expect(retryUsage.rows[0]?.total).toBe(1)
      expect(retryUsage.rows[0]?.status).toBe('succeeded')
      expect(Number(retryUsage.rows[0]?.tokens ?? 0)).toBeGreaterThan(0)

      const fullTextConfig = await inject('PATCH', `/v1/knowledge-bases/${kb.id}/search-config`, {
        payload: { search_mode: 'full_text', limit: 100 },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(fullTextConfig, 200)
      const fullTextSearch = await inject('POST', `/v1/knowledge-bases/${kb.id}/search-test`, {
        payload: { query: '退款申请' },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(fullTextSearch, 200)
      const fullTextResults = fullTextSearch.json() as SearchTestBody
      expect(
        fullTextResults.items.some(
          (item) => item.doc_id === doc.id && item.content.includes('退款申请'),
        ),
      ).toBe(true)

      const reindexRes = await inject('POST', `/v1/knowledge-bases/${kb.id}/reindex`, {
        payload: { embedding_model_id: modelBId, confirm: true },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(reindexRes, 202)
      const reindexJob = reindexRes.json() as JobBody
      expect(reindexJob).toMatchObject({
        type: 'kb_reindex',
        status: 'queued',
        attempt: 0,
        max_attempts: 3,
      })
      const kbDuringRes = await inject('GET', `/v1/knowledge-bases/${kb.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(kbDuringRes, 200)
      expect(kbDuringRes.json() as KnowledgeBaseBody).toMatchObject({
        status: 'reindexing',
        embedding_model_id: modelBId,
        reindex_from_model_id: modelAId,
        reindex_job_id: reindexJob.id,
      })
      const callsBeforeBlockedSearch = control.calls.length
      const blockedSearch = await inject('POST', `/v1/knowledge-bases/${kb.id}/search-test`, {
        payload: { query: '退款申请' },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(blockedSearch, 409)
      expect(errorBody(blockedSearch).code).toBe('KB_REINDEXING')
      expect(control.calls.length).toBe(callsBeforeBlockedSearch)

      const reindexResult = await reindexRunner!.processJob(reindexJob.id, userAId)
      expect(reindexResult).toMatchObject({
        processed: true,
        kbId: kb.id,
        documents: 1,
      })
      const kbReadyRes = await inject('GET', `/v1/knowledge-bases/${kb.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(kbReadyRes, 200)
      expect(kbReadyRes.json() as KnowledgeBaseBody).toMatchObject({
        status: 'ready',
        embedding_model_id: modelBId,
        reindex_from_model_id: null,
        reindex_job_id: null,
        document_count: 1,
      })
      const reindexJobRow = await adminPool.query<{
        status: string
        progress: number
        result: Record<string, unknown>
      }>(`SELECT status::text AS status, progress, result FROM async_jobs WHERE id = $1`, [
        reindexJob.id,
      ])
      expect(reindexJobRow.rows[0]).toMatchObject({ status: 'succeeded', progress: 100 })
      expect(reindexJobRow.rows[0]?.result.embedding_dim).toBe(8)
      expect(reindexJobRow.rows[0]?.result.documents_reindexed).toBe(1)

      const reindexedDocRes = await inject('GET', `/v1/documents/${doc.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(reindexedDocRes, 200)
      const reindexedDoc = reindexedDocRes.json() as DocumentBody
      expect(reindexedDoc.generation).toBe(3)
      const modelBChunks = await listChunksAs(tokenA, doc.id)
      expect(modelBChunks).toHaveLength(reindexedDoc.chunk_count)
      expect(
        modelBChunks.every(
          (chunk) => chunk.embedding_model_id === modelBId && chunk.embedding_dim === 8,
        ),
      ).toBe(true)
      const reindexStats = await adminPool.query<{
        total: number
        model_b: number
        model_a: number
      }>(
        `SELECT count(*)::int AS total,
                count(*) FILTER (
                  WHERE embedding_model_id = $2 AND embedding_dim = 8 AND vector_dims(embedding) = 8
                )::int AS model_b,
                count(*) FILTER (WHERE embedding_model_id = $3)::int AS model_a
         FROM kb_chunks WHERE document_id = $1 AND user_id = $4`,
        [doc.id, modelBId, modelAId, userAId],
      )
      expect(reindexStats.rows[0]?.total).toBeGreaterThan(0)
      expect(reindexStats.rows[0]?.model_b).toBe(reindexStats.rows[0]?.total)
      expect(reindexStats.rows[0]?.model_a).toBe(0)
      const reindexAudits = await adminPool.query<{ action: string; result: string }>(
        `SELECT action, result FROM audit_logs
         WHERE user_id = $1 AND action IN ('kb.reindex', 'kb.document.reindexed')
           AND metadata->>'kb_id' = $2`,
        [userAId, kb.id],
      )
      expect(
        reindexAudits.rows.some((row) => row.action === 'kb.reindex' && row.result === 'success'),
      ).toBe(true)
      expect(
        reindexAudits.rows.filter(
          (row) => row.action === 'kb.document.reindexed' && row.result === 'success',
        ).length,
      ).toBeGreaterThanOrEqual(1)

      const embeddingConfig = await inject('PATCH', `/v1/knowledge-bases/${kb.id}/search-config`, {
        payload: { search_mode: 'embedding', similarity: 0, limit: 100 },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(embeddingConfig, 200)
      const queryUsageBefore = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM usage_events
         WHERE user_id = $1 AND source = 'kb_query_embedding' AND model_id = $2`,
        [userAId, modelBId],
      )
      const vectorSearch = await inject('POST', `/v1/knowledge-bases/${kb.id}/search-test`, {
        payload: { query: '退款申请' },
        headers: authHeaders(tokenA, authJson),
      })
      expectStatus(vectorSearch, 200)
      const vectorResults = vectorSearch.json() as SearchTestBody
      expect(
        vectorResults.items.some(
          (item) => item.doc_id === doc.id && item.content.includes('退款申请'),
        ),
      ).toBe(true)
      const queryUsageAfter = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM usage_events
         WHERE user_id = $1 AND source = 'kb_query_embedding' AND model_id = $2`,
        [userAId, modelBId],
      )
      expect(queryUsageAfter.rows[0]?.total).toBe((queryUsageBefore.rows[0]?.total ?? 0) + 1)
      const historyBeforeDelete = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM kb_test_history WHERE kb_id = $1`,
        [kb.id],
      )
      expect(historyBeforeDelete.rows[0]?.total).toBeGreaterThanOrEqual(2)

      const pending = await uploadInlineDocAs(
        tokenA,
        kb.id,
        'pending_delete.md',
        '# 待删除文档\n用于验证删除知识库时会取消进行中的任务。',
        `lifecycle-pending-${stamp}`,
      )
      expect(pending.doc.status).toBe('pending')
      const pendingJob = await latestIngestJob(pending.doc.id)
      expect(pendingJob).toMatchObject({ status: 'queued', attempt: 0 })
      const objectKeys = await adminPool.query<{ id: string; object_key: string }>(
        `SELECT id, object_key FROM files WHERE id = ANY($1::uuid[]) ORDER BY id`,
        [[fileId, pending.fileId]],
      )
      expect(objectKeys.rows).toHaveLength(2)

      const deleted = await inject('DELETE', `/v1/knowledge-bases/${kb.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(deleted, 204)
      for (const pathAfterDelete of [
        `/v1/knowledge-bases/${kb.id}`,
        `/v1/knowledge-bases/${kb.id}/search-config`,
        `/v1/documents/${doc.id}`,
        `/v1/documents/${doc.id}/chunks`,
        `/v1/files/${fileId}/download`,
      ]) {
        const response = await inject('GET', pathAfterDelete, {
          headers: authHeaders(tokenA),
        })
        expectStatus(response, 404)
        expect(errorBody(response).code).toBe('NOT_FOUND')
      }
      const deletedAgain = await inject('DELETE', `/v1/knowledge-bases/${kb.id}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(deletedAgain, 404)

      const cascade = await adminPool.query<{
        kb_rows: number
        docs: number
        staging: number
        chunks: number
        history: number
        pending_outbox: number
        active_jobs: number
        file_rows: number
        deleted_files: number
        succeeded_cleanup: number
      }>(
        `SELECT
           (SELECT count(*)::int FROM knowledge_bases WHERE id = $1) AS kb_rows,
           (SELECT count(*)::int FROM kb_documents WHERE kb_id = $1) AS docs,
           (SELECT count(*)::int FROM kb_document_staging WHERE kb_id = $1) AS staging,
           (SELECT count(*)::int FROM kb_chunks WHERE kb_id = $1) AS chunks,
           (SELECT count(*)::int FROM kb_test_history WHERE kb_id = $1) AS history,
           (SELECT count(*)::int FROM outbox
              WHERE aggregate_id = ANY($2::uuid[]) AND status = 'pending') AS pending_outbox,
           (SELECT count(*)::int FROM async_jobs
              WHERE user_id = $3 AND payload->>'kb_id' = $1::text
                AND status IN ('queued', 'running')) AS active_jobs,
           (SELECT count(*)::int FROM files WHERE id = ANY($4::uuid[])) AS file_rows,
           (SELECT count(*)::int FROM files
              WHERE id = ANY($4::uuid[]) AND status = 'deleted') AS deleted_files,
           (SELECT count(*)::int FROM cleanup_jobs
              WHERE user_id = $3 AND resource_id = ANY($5::text[])
                AND status = 'succeeded') AS succeeded_cleanup`,
        [
          kb.id,
          [doc.id, pending.doc.id],
          userAId,
          [fileId, pending.fileId],
          [fileId, pending.fileId],
        ],
      )
      expect(cascade.rows[0]).toEqual({
        kb_rows: 0,
        docs: 0,
        staging: 0,
        chunks: 0,
        history: 0,
        pending_outbox: 0,
        active_jobs: 0,
        file_rows: 2,
        deleted_files: 2,
        succeeded_cleanup: 2,
      })
      const canceledJob = await adminPool.query<{
        status: string
        error_code: string | null
        finished_at: Date | null
      }>(
        `SELECT status::text AS status, error_code, finished_at
         FROM async_jobs WHERE id = $1`,
        [pendingJob.id],
      )
      expect(canceledJob.rows[0]?.status).toBe('canceled')
      expect(canceledJob.rows[0]?.error_code).toBe('CANCELED')
      expect(canceledJob.rows[0]?.finished_at).not.toBeNull()
      for (const row of objectKeys.rows) {
        const stillExists = await storage.getBytes(row.object_key).then(
          () => true,
          () => false,
        )
        expect(stillExists).toBe(false)
      }
      const deleteAudits = await adminPool.query<{
        action: string
        result: string
        metadata: Record<string, unknown>
      }>(
        `SELECT action, result, metadata FROM audit_logs
         WHERE user_id = $1 AND action IN ('kb.delete', 'kb.jobs.canceled')
           AND metadata->>'kb_id' = $2
         ORDER BY action`,
        [userAId, kb.id],
      )
      const deleteAudit = deleteAudits.rows.find((row) => row.action === 'kb.delete')
      expect(deleteAudit?.result).toBe('success')
      expect(deleteAudit?.metadata.document_count).toBe(2)
      expect(deleteAudit?.metadata.canceled_job_count).toBe(1)
      const canceledAudit = deleteAudits.rows.find((row) => row.action === 'kb.jobs.canceled')
      expect(canceledAudit?.result).toBe('success')
      expect(canceledAudit?.metadata.count).toBe(1)
      expect(canceledAudit?.metadata.job_types).toEqual(['kb_ingest'])
      expect(canceledAudit?.metadata.job_ids).toContain(pendingJob.id)
    }, 120_000)
  },
)
