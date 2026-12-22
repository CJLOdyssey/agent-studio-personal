import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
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
  error_message?: string | null
}

interface JobRow {
  id: string
  status: string
  attempt: number
  max_attempts: number
  progress: number
  error_code: string | null
  error_message: string | null
  result: Record<string, unknown> | null
  finished_at: Date | null
}

interface SearchTestBody {
  items: Array<{
    chunk_id: string
    doc_id: string
    content: string
  }>
}

interface EmbedCall {
  model: string
  input: string[]
}

interface EmbedControl {
  failStatus: number
  failOnSubstring: string | null
  gate: Promise<void> | null
  calls: EmbedCall[]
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

interface IngestRunner {
  sweep: () => Promise<{ recovered: number; published: number; enqueued: number }>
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

function multipartBody(input: { name: string; mime: string; content: string }): {
  payload: Buffer
  contentType: string
} {
  const boundary = `----lifecycle${randomUUID().replaceAll('-', '')}`
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nkb_document\r\n`,
    ),
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${input.name}"\r\nContent-Type: ${input.mime}\r\n\r\n`,
    ),
    Buffer.from(input.content, 'utf8'),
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

describe.skipIf(!enabled)(
  'knowledge-base lifecycle across partial reindex failure, stale timeout and active cancellation',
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
    let token = ''
    let userId = ''
    let providerId = ''
    let modelAId = ''
    let modelBId = ''
    const control: EmbedControl = {
      failStatus: 503,
      failOnSubstring: null,
      gate: null,
      calls: [],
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
      const email = `lifecycle_${tag}_${stamp}_${seq}@example.test`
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

    const uploadBytes = async (name: string, content: string): Promise<InjectResult> => {
      const body = multipartBody({ name, mime: 'text/markdown', content })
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

    const uploadInlineDoc = async (
      kbId: string,
      name: string,
      content: string,
      key: string,
    ): Promise<{ doc: DocumentBody; fileId: string }> => {
      const up = await uploadBytes(name, content)
      expectStatus(up, 201)
      const file = up.json() as { id: string }
      return { doc: await createDocument(kbId, file.id, key), fileId: file.id }
    }

    const getKb = async (kbId: string): Promise<KnowledgeBaseBody> => {
      const res = await inject('GET', `/v1/knowledge-bases/${kbId}`, {
        headers: authHeaders(),
      })
      expectStatus(res, 200)
      return res.json() as KnowledgeBaseBody
    }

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

    const listChunks = async (docId: string): Promise<ChunkBody[]> => {
      const res = await inject('GET', `/v1/documents/${docId}/chunks`, {
        headers: authHeaders(),
      })
      expectStatus(res, 200)
      return (res.json() as { items: ChunkBody[] }).items
    }

    const jobRow = async (jobId: string): Promise<JobRow> =>
      (
        await adminPool.query<JobRow>(
          `SELECT id, status::text AS status, attempt, max_attempts, progress,
                  error_code, error_message, result, finished_at
           FROM async_jobs WHERE id = $1 AND user_id = $2`,
          [jobId, userId],
        )
      ).rows[0]!

    const getJob = async (jobId: string): Promise<JobBody> => {
      const res = await inject('GET', `/v1/jobs/${jobId}`, {
        headers: authHeaders(),
      })
      expectStatus(res, 200)
      return res.json() as JobBody
    }

    const startReindex = async (kbId: string): Promise<JobBody> => {
      const res = await inject('POST', `/v1/knowledge-bases/${kbId}/reindex`, {
        payload: { embedding_model_id: modelBId, confirm: true },
        headers: authHeaders(authJson),
      })
      expectStatus(res, 202)
      const job = res.json() as JobBody
      expect(job).toMatchObject({
        type: 'kb_reindex',
        status: 'queued',
        attempt: 0,
        max_attempts: 3,
      })
      return job
    }

    const search = async (kbId: string, query: string): Promise<InjectResult> =>
      inject('POST', `/v1/knowledge-bases/${kbId}/search-test`, {
        payload: { query },
        headers: authHeaders(authJson),
      })

    const createIndexedKb = async (
      name: string,
      docs: Array<{ name: string; content: string }>,
    ): Promise<{ kb: KnowledgeBaseBody; docs: Array<{ doc: DocumentBody; fileId: string }> }> => {
      const kb = await createKb(name, modelAId)
      const uploaded: Array<{ doc: DocumentBody; fileId: string }> = []
      for (const item of docs) {
        uploaded.push(
          await uploadInlineDoc(
            kb.id,
            item.name,
            item.content,
            `lifecycle-${stamp}-${randomUUID().slice(0, 8)}`,
          ),
        )
      }
      for (const [index, item] of uploaded.entries()) {
        await adminPool.query(
          `UPDATE kb_documents SET created_at = now() - make_interval(secs => $3) WHERE id = $1 AND user_id = $2`,
          [item.doc.id, userId, (uploaded.length - index) * 60],
        )
      }
      await ingestRunner!.sweep()
      for (const item of uploaded) {
        item.doc = await waitDoc(item.doc.id, (doc) => doc.status === 'indexed')
      }
      return { kb, docs: uploaded }
    }

    const chunkModelCounts = async (kbId: string) =>
      (
        await adminPool.query<{
          total: number
          model_a: number
          model_b: number
          dim_a: number
          dim_b: number
        }>(
          `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE embedding_model_id = $2)::int AS model_a,
                  count(*) FILTER (WHERE embedding_model_id = $3)::int AS model_b,
                  count(*) FILTER (WHERE vector_dims(embedding) = 4)::int AS dim_a,
                  count(*) FILTER (WHERE vector_dims(embedding) = 8)::int AS dim_b
           FROM kb_chunks WHERE kb_id = $1 AND user_id = $4`,
          [kbId, modelAId, modelBId, userId],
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
          const failOn = control.failOnSubstring
          if (failOn !== null && input.some((text) => text.includes(failOn))) {
            res.writeHead(control.failStatus, { 'content-type': 'application/json' })
            res.end(JSON.stringify({ error: { message: 'injected embedding failure' } }))
            return
          }
          const dim = model.endsWith('-b') ? 8 : 4
          const vectors = input.map((text) => deterministicVector(text, dim, model))
          const promptTokens = input.reduce((sum, text) => sum + Array.from(text).length, 0)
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
          api_key: 'lifecycle-placeholder-provider-key-0123456789',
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
      modelAId = await createModel('生命周期嵌入模型 A', 'lifecycle-embed-a', 4)
      modelBId = await createModel('生命周期嵌入模型 B', 'lifecycle-embed-b', 8)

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

    it('keeps search blocked after a partial reindex failure and resumes without re-embedding completed documents', async () => {
      control.calls.length = 0
      control.failOnSubstring = null
      control.gate = null
      const firstContent = '# 退款政策\nFIRST-DOC-MARKER 退款申请需在签收后七日内提交。'
      const secondContent = '# 配送说明\nSECOND-DOC-MARKER 配送预计三至五个工作日完成。'
      const { kb, docs } = await createIndexedKb('生命周期部分重建恢复知识库', [
        { name: 'first-policy.md', content: firstContent },
        { name: 'second-shipping.md', content: secondContent },
      ])
      const [firstDoc, secondDoc] = docs
      expect(firstDoc!.doc.generation).toBe(1)
      expect(secondDoc!.doc.generation).toBe(1)
      const initialChunks = await chunkModelCounts(kb.id)
      expect(initialChunks.total).toBeGreaterThanOrEqual(2)
      expect(initialChunks.model_a).toBe(initialChunks.total)
      expect(initialChunks.model_b).toBe(0)

      const initialSearch = await search(kb.id, '退款')
      expectStatus(initialSearch, 200)
      expect((initialSearch.json() as SearchTestBody).items.length).toBeGreaterThan(0)

      const job = await startReindex(kb.id)
      const reindexing = await waitKb(kb.id, (item) => item.reindex_job_id === job.id)
      expect(reindexing).toMatchObject({
        status: 'reindexing',
        embedding_model_id: modelBId,
        reindex_from_model_id: modelAId,
      })
      const blocked = await search(kb.id, '退款')
      expectStatus(blocked, 409)
      expect(errorCode(blocked)).toBe('KB_REINDEXING')

      const callsFor = (marker: string): number =>
        control.calls.filter((call) => call.input.some((text) => text.includes(marker))).length

      control.failOnSubstring = 'SECOND-DOC-MARKER'
      await adminPool.query(
        `UPDATE async_jobs SET run_after = now() - interval '1 second' WHERE id = $1`,
        [job.id],
      )
      const firstAttempt = await reindexRunner!.processJob(job.id, userId)
      expect(firstAttempt).toMatchObject({
        processed: false,
        jobId: job.id,
        kbId: kb.id,
        reason: 'retry_scheduled',
        errorCode: 'EMBEDDING_FAILED',
      })
      const jobAfterFailure = await jobRow(job.id)
      expect(jobAfterFailure).toMatchObject({
        status: 'queued',
        attempt: 1,
        max_attempts: 3,
        error_code: 'EMBEDDING_FAILED',
      })
      expect((await getJob(job.id)).error_code).toBe('EMBEDDING_FAILED')
      const kbAfterFailure = await getKb(kb.id)
      expect(kbAfterFailure).toMatchObject({
        status: 'reindexing',
        embedding_model_id: modelBId,
        reindex_from_model_id: modelAId,
        reindex_job_id: job.id,
      })
      expectStatus(await search(kb.id, '退款'), 409)

      const firstAfterFailure = await waitDoc(firstDoc!.doc.id, (doc) => doc.status === 'indexed')
      const secondAfterFailure = await waitDoc(secondDoc!.doc.id, (doc) => doc.status === 'indexed')
      expect(firstAfterFailure.generation).toBe(2)
      expect(secondAfterFailure.generation).toBe(1)
      const chunksAfterFailure = await chunkModelCounts(kb.id)
      expect(chunksAfterFailure).toEqual({
        total: initialChunks.total,
        model_a: initialChunks.total - (await listChunks(firstDoc!.doc.id)).length,
        model_b: (await listChunks(firstDoc!.doc.id)).length,
        dim_a: initialChunks.total - (await listChunks(firstDoc!.doc.id)).length,
        dim_b: (await listChunks(firstDoc!.doc.id)).length,
      })
      const firstCallsAfterFailure = callsFor('FIRST-DOC-MARKER')
      expect(firstCallsAfterFailure).toBeGreaterThan(0)
      expect(callsFor('SECOND-DOC-MARKER')).toBeGreaterThan(0)
      const partialAudit = await adminPool.query<{
        action: string
        metadata: Record<string, unknown>
      }>(
        `SELECT action, metadata FROM audit_logs
         WHERE user_id = $1 AND action IN ('kb.document.reindexed', 'kb.reindex.failed')
           AND metadata->>'kb_id' = $2`,
        [userId, kb.id],
      )
      expect(
        partialAudit.rows.filter((row) => row.action === 'kb.document.reindexed'),
      ).toHaveLength(1)
      expect(partialAudit.rows.filter((row) => row.action === 'kb.reindex.failed')).toHaveLength(0)
      const historyBlocked = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM kb_test_history WHERE kb_id = $1 AND user_id = $2`,
        [kb.id, userId],
      )
      expect(historyBlocked.rows[0]?.total).toBe(1)

      control.failOnSubstring = null
      await adminPool.query(
        `UPDATE async_jobs SET run_after = now() - interval '1 second' WHERE id = $1`,
        [job.id],
      )
      const secondAttempt = await reindexRunner!.processJob(job.id, userId)
      expect(secondAttempt).toEqual({
        processed: true,
        jobId: job.id,
        kbId: kb.id,
        documents: 1,
      })
      const succeeded = await jobRow(job.id)
      expect(succeeded).toMatchObject({
        status: 'succeeded',
        attempt: 2,
        max_attempts: 3,
        progress: 100,
        error_code: null,
      })
      expect(succeeded.finished_at).not.toBeNull()
      expect(succeeded.result).toMatchObject({
        kb_id: kb.id,
        embedding_model_id: modelBId,
        embedding_dim: 8,
        documents_reindexed: 1,
      })
      expect(callsFor('FIRST-DOC-MARKER')).toBe(firstCallsAfterFailure)

      const ready = await getKb(kb.id)
      expect(ready).toMatchObject({
        status: 'ready',
        embedding_model_id: modelBId,
        reindex_from_model_id: null,
        reindex_job_id: null,
      })
      expect((await waitDoc(firstDoc!.doc.id, (doc) => doc.status === 'indexed')).generation).toBe(
        2,
      )
      expect((await waitDoc(secondDoc!.doc.id, (doc) => doc.status === 'indexed')).generation).toBe(
        2,
      )
      const finalChunks = await chunkModelCounts(kb.id)
      expect(finalChunks).toEqual({
        total: initialChunks.total,
        model_a: 0,
        model_b: initialChunks.total,
        dim_a: 0,
        dim_b: initialChunks.total,
      })
      const auditRows = await adminPool.query<{
        action: string
        result: string
        metadata: Record<string, unknown>
      }>(
        `SELECT action, result, metadata FROM audit_logs
         WHERE user_id = $1 AND action IN ('kb.reindex', 'kb.document.reindexed', 'kb.reindex.failed')
           AND metadata->>'kb_id' = $2`,
        [userId, kb.id],
      )
      expect(
        auditRows.rows.filter((row) => row.action === 'kb.reindex' && row.result === 'success'),
      ).toHaveLength(1)
      expect(auditRows.rows.filter((row) => row.action === 'kb.document.reindexed')).toHaveLength(2)
      expect(auditRows.rows.filter((row) => row.action === 'kb.reindex.failed')).toHaveLength(0)

      const searchAfter = await search(kb.id, '退款')
      expectStatus(searchAfter, 200)
      const searchItems = (searchAfter.json() as SearchTestBody).items
      expect(searchItems.some((item) => item.doc_id === firstDoc!.doc.id)).toBe(true)
      const historyAfter = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM kb_test_history WHERE kb_id = $1 AND user_id = $2`,
        [kb.id, userId],
      )
      expect(historyAfter.rows[0]?.total).toBe(2)
      const queryUsage = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM usage_events
         WHERE user_id = $1 AND source = 'kb_query_embedding' AND model_id = $2`,
        [userId, modelBId],
      )
      expect(queryUsage.rows[0]?.total).toBeGreaterThanOrEqual(1)
    }, 60_000)

    it('records a failure audit when a stale reindex exhausts attempts and allows a new reindex retry', async () => {
      control.calls.length = 0
      control.failOnSubstring = null
      control.gate = null
      const { kb, docs } = await createIndexedKb('生命周期超时重试知识库', [
        {
          name: 'timeout-policy.md',
          content: '# 退款说明\nTIMEOUT-DOC-MARKER 退款申请七日内有效。',
        },
      ])
      const [doc] = docs
      const initialChunks = await chunkModelCounts(kb.id)
      const job1 = await startReindex(kb.id)
      await waitKb(kb.id, (item) => item.reindex_job_id === job1.id)

      await adminPool.query(
        `UPDATE async_jobs
         SET status = 'running', attempt = 3, max_attempts = 3, progress = 5,
             started_at = now() - interval '1 hour', updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [job1.id, userId],
      )
      const swept = await reindexRunner!.sweep()
      expect(swept.recovered).toBeGreaterThanOrEqual(1)
      expect(swept.enqueued).toBe(0)

      const failed = await jobRow(job1.id)
      expect(failed).toMatchObject({
        status: 'failed',
        attempt: 3,
        max_attempts: 3,
        error_code: 'INGEST_TIMEOUT',
        error_message: '知识库重建超时，请重试',
      })
      expect(failed.finished_at).not.toBeNull()
      const failedApi = await getJob(job1.id)
      expect(failedApi).toMatchObject({
        status: 'failed',
        attempt: 3,
        error_code: 'INGEST_TIMEOUT',
        error_message: '知识库重建超时，请重试',
      })
      const kbAfterTimeout = await getKb(kb.id)
      expect(kbAfterTimeout).toMatchObject({
        status: 'reindexing',
        embedding_model_id: modelBId,
        reindex_from_model_id: modelAId,
        reindex_job_id: job1.id,
      })
      const blocked = await search(kb.id, '退款')
      expectStatus(blocked, 409)
      expect(errorCode(blocked)).toBe('KB_REINDEXING')
      expect(await chunkModelCounts(kb.id)).toEqual(initialChunks)

      const failedAudit = await adminPool.query<{
        action: string
        result: string
        target: string
        request_id: string
        metadata: Record<string, unknown>
      }>(
        `SELECT action, result, target, request_id, metadata FROM audit_logs
         WHERE user_id = $1 AND action = 'kb.reindex.failed' AND metadata->>'kb_id' = $2`,
        [userId, kb.id],
      )
      expect(failedAudit.rows).toHaveLength(1)
      expect(failedAudit.rows[0]).toMatchObject({
        action: 'kb.reindex.failed',
        result: 'failed',
        target: kb.name,
        request_id: `job:${job1.id}`,
      })
      expect(failedAudit.rows[0]?.metadata).toMatchObject({
        kb_id: kb.id,
        error_code: 'INGEST_TIMEOUT',
        attempt: 3,
      })

      const job2 = await startReindex(kb.id)
      expect(job2.id).not.toBe(job1.id)
      const kbRetry = await getKb(kb.id)
      expect(kbRetry).toMatchObject({
        status: 'reindexing',
        embedding_model_id: modelBId,
        reindex_from_model_id: modelAId,
        reindex_job_id: job2.id,
      })
      const startAudits = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM audit_logs
         WHERE user_id = $1 AND action = 'kb.reindex.start' AND metadata->>'kb_id' = $2`,
        [userId, kb.id],
      )
      expect(startAudits.rows[0]?.total).toBe(2)

      const retried = await reindexRunner!.processJob(job2.id, userId)
      expect(retried).toEqual({
        processed: true,
        jobId: job2.id,
        kbId: kb.id,
        documents: 1,
      })
      const succeeded = await jobRow(job2.id)
      expect(succeeded).toMatchObject({
        status: 'succeeded',
        attempt: 1,
        progress: 100,
        error_code: null,
      })
      expect(succeeded.finished_at).not.toBeNull()
      expect(succeeded.result).toMatchObject({
        embedding_model_id: modelBId,
        embedding_dim: 8,
        documents_reindexed: 1,
      })
      const ready = await getKb(kb.id)
      expect(ready).toMatchObject({
        status: 'ready',
        embedding_model_id: modelBId,
        reindex_from_model_id: null,
        reindex_job_id: null,
      })
      expect((await waitDoc(doc!.doc.id, (item) => item.status === 'indexed')).generation).toBe(2)
      expect(await chunkModelCounts(kb.id)).toEqual({
        total: initialChunks.total,
        model_a: 0,
        model_b: initialChunks.total,
        dim_a: 0,
        dim_b: initialChunks.total,
      })
      const searchAfter = await search(kb.id, '退款')
      expectStatus(searchAfter, 200)
      expect(
        (searchAfter.json() as SearchTestBody).items.some((item) => item.doc_id === doc!.doc.id),
      ).toBe(true)
      const auditAfter = await adminPool.query<{
        action: string
        result: string
        metadata: Record<string, unknown>
      }>(
        `SELECT action, result, metadata FROM audit_logs
         WHERE user_id = $1 AND action IN ('kb.reindex', 'kb.reindex.failed')
           AND metadata->>'kb_id' = $2`,
        [userId, kb.id],
      )
      const successRows = auditAfter.rows.filter(
        (row) => row.action === 'kb.reindex' && row.result === 'success',
      )
      expect(successRows).toHaveLength(1)
      expect(successRows[0]?.metadata).toMatchObject({
        kb_id: kb.id,
        old_model_id: modelAId,
        new_model_id: modelBId,
        documents_reindexed: 1,
      })
      expect(auditAfter.rows.filter((row) => row.action === 'kb.reindex.failed')).toHaveLength(1)
    }, 60_000)

    it('cancels a running reindex, cascades data removal and records audits when deleting the knowledge base', async () => {
      control.calls.length = 0
      control.failOnSubstring = null
      control.gate = null
      const { kb, docs } = await createIndexedKb('生命周期运行中取消知识库', [
        {
          name: 'active-refund.md',
          content: '# 退款条款\nACTIVE-FIRST-MARKER 退款申请需提交凭证。',
        },
        {
          name: 'active-delivery.md',
          content: '# 配送条款\nACTIVE-SECOND-MARKER 配送三至五日达。',
        },
      ])
      const [first, second] = docs
      const initialChunks = await chunkModelCounts(kb.id)
      expect(initialChunks.total).toBeGreaterThanOrEqual(2)
      expectStatus(await search(kb.id, '退款'), 200)
      const historyBefore = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM kb_test_history WHERE kb_id = $1 AND user_id = $2`,
        [kb.id, userId],
      )
      expect(historyBefore.rows[0]?.total).toBe(1)

      const job = await startReindex(kb.id)
      let releaseGate: (() => void) | undefined
      control.gate = new Promise<void>((resolve) => {
        releaseGate = resolve
      })
      const callsBefore = control.calls.length
      const running = reindexRunner!.processJob(job.id, userId)
      try {
        await waitFor(async () => {
          const row = await jobRow(job.id)
          return (
            row.status === 'running' &&
            row.attempt === 1 &&
            control.calls.length > callsBefore &&
            control.calls.at(-1)?.model === 'lifecycle-embed-b'
          )
        }, 'reindex job did not enter the blocked embedding call')
        const kbWhileRunning = await getKb(kb.id)
        expect(kbWhileRunning).toMatchObject({
          status: 'reindexing',
          embedding_model_id: modelBId,
          reindex_from_model_id: modelAId,
          reindex_job_id: job.id,
        })
        const blocked = await search(kb.id, '退款')
        expectStatus(blocked, 409)
        expect(errorCode(blocked)).toBe('KB_REINDEXING')

        const fileRows = await adminPool.query<{ id: string; object_key: string }>(
          `SELECT id, object_key FROM files WHERE id = ANY($1::uuid[]) ORDER BY id`,
          [[first!.fileId, second!.fileId]],
        )
        expect(fileRows.rows).toHaveLength(2)
        for (const file of fileRows.rows) {
          expect((await storage.getBytes(file.object_key)).byteLength).toBeGreaterThan(0)
        }

        const deleted = await inject('DELETE', `/v1/knowledge-bases/${kb.id}`, {
          headers: authHeaders(),
        })
        expectStatus(deleted, 204)

        const cascade = await adminPool.query<{
          kb_rows: number
          docs: number
          staging: number
          chunks: number
          history: number
          pending_outbox: number
          active_jobs: number
          deleted_files: number
          succeeded_cleanup: number
        }>(
          `SELECT
             (SELECT count(*)::int FROM knowledge_bases WHERE id = $1 AND user_id = $2) AS kb_rows,
             (SELECT count(*)::int FROM kb_documents WHERE kb_id = $1 AND user_id = $2) AS docs,
             (SELECT count(*)::int FROM kb_document_staging WHERE kb_id = $1 AND user_id = $2) AS staging,
             (SELECT count(*)::int FROM kb_chunks WHERE kb_id = $1 AND user_id = $2) AS chunks,
             (SELECT count(*)::int FROM kb_test_history WHERE kb_id = $1 AND user_id = $2) AS history,
             (SELECT count(*)::int FROM outbox
               WHERE aggregate_type = 'kb_document' AND aggregate_id = ANY($3::uuid[]) AND status = 'pending') AS pending_outbox,
             (SELECT count(*)::int FROM async_jobs
               WHERE user_id = $2 AND payload->>'kb_id' = $1::text AND status IN ('queued', 'running')) AS active_jobs,
             (SELECT count(*)::int FROM files
               WHERE id = ANY($5::uuid[]) AND status = 'deleted') AS deleted_files,
             (SELECT count(*)::int FROM cleanup_jobs
               WHERE user_id = $2 AND resource_id = ANY($4::text[]) AND status = 'succeeded') AS succeeded_cleanup`,
          [
            kb.id,
            userId,
            [first!.doc.id, second!.doc.id],
            [first!.fileId, second!.fileId],
            [first!.fileId, second!.fileId],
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
          deleted_files: 2,
          succeeded_cleanup: 2,
        })
        for (const file of fileRows.rows) {
          await expect(storage.getBytes(file.object_key)).rejects.toThrow()
        }

        const canceled = await jobRow(job.id)
        expect(canceled).toMatchObject({
          status: 'canceled',
          attempt: 1,
          error_code: 'CANCELED',
          error_message: '已取消',
        })
        expect(canceled.finished_at).not.toBeNull()
        const canceledAt = canceled.finished_at?.getTime()

        const auditRows = await adminPool.query<{
          action: string
          result: string
          metadata: Record<string, unknown>
        }>(
          `SELECT action, result, metadata FROM audit_logs
           WHERE user_id = $1 AND metadata->>'kb_id' = $2
             AND action IN ('kb.delete', 'kb.jobs.canceled', 'kb.reindex.start')`,
          [userId, kb.id],
        )
        const deleteAudits = auditRows.rows.filter((row) => row.action === 'kb.delete')
        expect(deleteAudits).toHaveLength(1)
        expect(deleteAudits[0]).toMatchObject({ result: 'success' })
        expect(deleteAudits[0]?.metadata).toMatchObject({
          kb_id: kb.id,
          document_count: 2,
          canceled_job_count: 1,
        })
        const cancelAudits = auditRows.rows.filter((row) => row.action === 'kb.jobs.canceled')
        expect(cancelAudits).toHaveLength(1)
        expect(cancelAudits[0]).toMatchObject({ result: 'success' })
        expect(cancelAudits[0]?.metadata).toMatchObject({
          kb_id: kb.id,
          count: 1,
          job_ids: [job.id],
          job_types: ['kb_reindex'],
        })
        expect(auditRows.rows.filter((row) => row.action === 'kb.reindex.start')).toHaveLength(1)

        expectStatus(
          await inject('GET', `/v1/knowledge-bases/${kb.id}`, { headers: authHeaders() }),
          404,
        )
        expectStatus(await search(kb.id, '退款'), 404)
        expectStatus(
          await inject('GET', `/v1/documents/${first!.doc.id}`, { headers: authHeaders() }),
          404,
        )
        expectStatus(
          await inject('GET', `/v1/documents/${first!.doc.id}/chunks`, {
            headers: authHeaders(),
          }),
          404,
        )
        expectStatus(
          await inject('GET', `/v1/files/${first!.fileId}/download`, {
            headers: authHeaders(),
          }),
          404,
        )
        expectStatus(
          await inject('DELETE', `/v1/knowledge-bases/${kb.id}`, { headers: authHeaders() }),
          404,
        )

        control.gate = null
        releaseGate?.()
        releaseGate = undefined
        const completed = await running
        expect(completed).toEqual({
          processed: false,
          jobId: job.id,
          kbId: kb.id,
          reason: 'canceled',
          errorCode: 'CANCELED',
        })

        const afterWorker = await adminPool.query<{
          kb_rows: number
          docs: number
          staging: number
          chunks: number
          history: number
          active_jobs: number
        }>(
          `SELECT
             (SELECT count(*)::int FROM knowledge_bases WHERE id = $1 AND user_id = $2) AS kb_rows,
             (SELECT count(*)::int FROM kb_documents WHERE kb_id = $1 AND user_id = $2) AS docs,
             (SELECT count(*)::int FROM kb_document_staging WHERE kb_id = $1 AND user_id = $2) AS staging,
             (SELECT count(*)::int FROM kb_chunks WHERE kb_id = $1 AND user_id = $2) AS chunks,
             (SELECT count(*)::int FROM kb_test_history WHERE kb_id = $1 AND user_id = $2) AS history,
             (SELECT count(*)::int FROM async_jobs
               WHERE user_id = $2 AND payload->>'kb_id' = $1::text AND status IN ('queued', 'running')) AS active_jobs`,
          [kb.id, userId],
        )
        expect(afterWorker.rows[0]).toEqual({
          kb_rows: 0,
          docs: 0,
          staging: 0,
          chunks: 0,
          history: 0,
          active_jobs: 0,
        })
        const stillCanceled = await jobRow(job.id)
        expect(stillCanceled.status).toBe('canceled')
        expect(stillCanceled.finished_at?.getTime()).toBe(canceledAt)
        const successAuditsAfterWorker = await adminPool.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM audit_logs
           WHERE user_id = $1 AND action IN ('kb.reindex', 'kb.document.reindexed')
             AND metadata->>'kb_id' = $2`,
          [userId, kb.id],
        )
        expect(successAuditsAfterWorker.rows[0]?.total).toBe(0)
        for (const file of fileRows.rows) {
          await expect(storage.getBytes(file.object_key)).rejects.toThrow()
        }
      } finally {
        control.gate = null
        releaseGate?.()
        await running.catch(() => undefined)
      }
    }, 60_000)
  },
)
