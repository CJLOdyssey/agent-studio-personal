import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import http from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createLogger, type EmbeddingTransport } from '@agentstudio/platform'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'
import { ObjectStorage } from '../infra/object-storage.js'
import { OpenAICompatibleAdapter } from '../models/provider_adapter.js'
import {
  OutboundRequestError,
  type OutboundStreamResponse,
  type OutboundStreamTransport,
} from '../models/outbound_url.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'
const UPSTREAM_KEY = 'sk-kb-ref-upstream-abcdef1234567890'

interface InjectResult {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
  json: () => unknown
}

interface TestInstance {
  ready: () => Promise<void>
  inject: (options: {
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT'
    url: string
    payload?: unknown
    headers?: Record<string, string>
    remoteAddress?: string
  }) => Promise<InjectResult>
}

interface AgentView {
  id: string
  name: string
  kb_ids: string[]
  version: number
}

interface ProjectView {
  id: string
  status: string
  kb_ids: string[]
  counts: { conversations: number; memories: number }
  version: number
}

interface CitationSnapshot {
  index: number
  kb_id: string | null
  kb_name: string
  doc_id: string | null
  doc_name: string
  chunk_id: string | null
  seq: number
  score: number
  excerpt: string
  content?: string | null
  content_source?: string
}

interface MessageView {
  id: string
  role: string
  status: string
  content: string
  agent_name_snapshot: string | null
  citations: CitationSnapshot[]
}

interface IngestRunner {
  close: () => Promise<void>
  processJob: (jobId: string, userId: string) => Promise<{ processed: boolean; status?: string }>
}

interface WorkerDist {
  createKbIngestRunner: (input: {
    pool: pg.Pool
    sweepPool: pg.Pool
    storage: ObjectStorage
    redisUrl: string
    timeoutMs: number
    memoryMb: number
    concurrency: number
    retryBackoffSeconds: number[]
    embeddingTransport: EmbeddingTransport
    embedTimeoutMs: number
  }) => IngestRunner
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 1000)}`)
  }
}

function cookieToken(res: InjectResult): string {
  const raw = res.headers['set-cookie']
  const entries = Array.isArray(raw) ? raw : raw ? [raw] : []
  for (const entry of entries) {
    const match = /refresh_token=([^;]+)/.exec(entry)
    if (match?.[1]) return decodeURIComponent(match[1])
  }
  throw new Error('refresh token cookie missing')
}

function multipartBody(input: {
  name: string
  mime: string
  content: Buffer | string
  purpose: string
}): { payload: Buffer; contentType: string } {
  const boundary = `----kbref${randomUUID().replaceAll('-', '')}`
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\n${input.purpose}\r\n`,
    ),
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${input.name}"\r\nContent-Type: ${input.mime}\r\n\r\n`,
    ),
    Buffer.isBuffer(input.content) ? input.content : Buffer.from(input.content, 'utf8'),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  return { payload, contentType: `multipart/form-data; boundary=${boundary}` }
}

function deterministicVector(text: string, dim: number): number[] {
  const vector = Array.from({ length: dim }, () => 0)
  let index = 0
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0
    const bucket = Math.abs(Math.imul(codePoint + 7 * 97, 31) + index * 13) % dim
    vector[bucket] = (vector[bucket] ?? 0) + 1
    index += 1
  }
  return vector
}

function sseData(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`
}

function parseEvents(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  const events: Array<{ event: string; data: Record<string, unknown> }> = []
  for (const block of raw.split('\n\n')) {
    let event = 'message'
    const data: string[] = []
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    }
    if (data.length > 0) {
      const joined = data.join('\n')
      if (joined === '[DONE]') continue
      events.push({ event, data: JSON.parse(joined) as Record<string, unknown> })
    }
  }
  return events
}

describe.skipIf(!enabled)(
  'knowledge base deletion removes agent and project references while preserving citation snapshots',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = Date.now().toString(36)
    const ipBase = Math.floor(Math.random() * 50) + 150
    const emails: string[] = []
    const ips: string[] = []
    const refreshTokens: string[] = []
    const userIds: string[] = []
    const chatPrompts: string[] = []
    let seq = 0
    let runtime: ApiRuntime
    let instance: TestInstance
    let adminPool: pg.Pool
    let workerPool: pg.Pool
    let sweepPool: pg.Pool
    let redis: Redis
    let storage: ObjectStorage
    let ingestRunner: IngestRunner | undefined
    let embeddingServer: http.Server
    let upstreamServer: http.Server
    let upstreamPort = 0
    let tokenA = ''
    let tokenB = ''
    let userAId = ''
    let chatModelId = ''
    let chatModelIdB = ''
    let kbId = ''
    let docId = ''
    let agentId = ''
    let projectId = ''
    let agentName = ''
    const kbName = `引用快照知识库-${stamp}`
    const docName = `会员规则-${stamp}.md`

    const nextEmail = (tag: string): string => {
      seq += 1
      const email = `kbref_${tag}_${stamp}_${seq}@example.test`
      emails.push(email)
      return email
    }

    const nextIp = (): string => {
      const ip = `198.51.100.${ipBase + ips.length}`
      ips.push(ip)
      return ip
    }

    const inject = async (
      method: 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT',
      url: string,
      opts: { payload?: unknown; headers?: Record<string, string>; ip?: string } = {},
    ): Promise<InjectResult> =>
      instance.inject({
        method,
        url,
        payload: opts.payload,
        headers: opts.headers as Record<string, string> | undefined,
        remoteAddress: opts.ip,
      })

    const login = async (
      email: string,
      ip: string,
    ): Promise<{ accessToken: string; userId: string }> => {
      const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
      await redis.del(`auth:rl:cooldown:${hash}`)
      const sent = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip })
      expect(sent.statusCode).toBe(200)
      const code = capture.lastCodeFor(email)
      if (!code) throw new Error('captured verification code missing')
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
      expect(verify.statusCode).toBe(200)
      const body = verify.json() as { access_token: string; user: { id: string } }
      refreshTokens.push(cookieToken(verify))
      userIds.push(body.user.id)
      return { accessToken: body.access_token, userId: body.user.id }
    }

    const authHeaders = (token: string, extra: Record<string, string> = {}) => ({
      authorization: `Bearer ${token}`,
      ...extra,
    })

    const api = (
      method: 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT',
      url: string,
      token: string,
      payload?: unknown,
      headers: Record<string, string> = {},
    ): Promise<InjectResult> =>
      inject(method, url, { payload, headers: authHeaders(token, headers) })

    const sendChat = (
      token: string,
      payload: Record<string, unknown>,
      idem: string,
    ): Promise<InjectResult> =>
      api('POST', '/v1/chat/stream', token, payload, { 'idempotency-key': idem })

    const localStreamTransport = (): OutboundStreamTransport => {
      return (url, options) =>
        new Promise<OutboundStreamResponse>((resolve, reject) => {
          if (options.signal?.aborted) {
            reject(new OutboundRequestError('ABORTED', 'aborted before connect'))
            return
          }
          const target = new URL(url)
          let settled = false
          const req = http.request(
            {
              host: '127.0.0.1',
              port: upstreamPort,
              method: options.method,
              path: `${target.pathname}${target.search}`,
              headers: options.headers,
            },
            (res) => {
              settled = true
              const body = (async function* iterate(): AsyncGenerator<Buffer> {
                for await (const chunk of res) {
                  yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
                }
              })()
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                body,
                abort: () => {
                  res.destroy()
                  req.destroy()
                },
              })
            },
          )
          req.on('error', (err) => {
            if (settled) return
            settled = true
            reject(new OutboundRequestError('NETWORK', err.message))
          })
          if (options.signal) {
            const onAbort = () => {
              req.destroy()
              if (!settled) {
                settled = true
                reject(new OutboundRequestError('ABORTED', 'aborted'))
              }
            }
            if (options.signal.aborted) onAbort()
            else options.signal.addEventListener('abort', onAbort, { once: true })
          }
          if (options.body) req.write(options.body)
          req.end()
        })
    }

    const embeddingTransport: EmbeddingTransport = async (url, options) => {
      const target = new URL(url)
      const base = `http://127.0.0.1:${(embeddingServer.address() as AddressInfo).port}`
      const response = await fetch(`${base}${target.pathname}`, {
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

    const handleUpstream = (req: http.IncomingMessage, res: http.ServerResponse, raw: string) => {
      if (!(req.url ?? '').endsWith('/chat/completions')) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      if (req.headers.authorization !== `Bearer ${UPSTREAM_KEY}`) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'bad upstream key' } }))
        return
      }
      const body = JSON.parse(raw) as {
        model?: string
        messages?: Array<{ role: string; content: string }>
      }
      const prompt = (body.messages ?? [])
        .map((message) => `${message.role}:\n${message.content}`)
        .join('\n\n')
      chatPrompts.push(prompt)
      const answer = prompt.includes('<references>')
        ? '根据《会员规则》，会员日双倍积分，积分可兑换门店券[1]。'
        : '已结合项目上下文回答。'
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write(sseData({ choices: [{ delta: { content: answer } }] }))
      res.write(sseData({ choices: [{ delta: {}, finish_reason: 'stop' }] }))
      res.write(sseData({ choices: [], usage: { prompt_tokens: 24, completion_tokens: 8 } }))
      res.end('data: [DONE]\n\n')
    }

    beforeAll(async () => {
      embeddingServer = http.createServer((req, res) => {
        void (async () => {
          let raw = ''
          for await (const chunk of req) raw += String(chunk)
          if (req.method !== 'POST' || req.url !== '/embeddings') {
            res.writeHead(404, { 'content-type': 'application/json' })
            res.end('{}')
            return
          }
          const parsed = JSON.parse(raw) as { model?: string; input?: unknown }
          const inputs = Array.isArray(parsed.input)
            ? parsed.input.map((item) => String(item))
            : [String(parsed.input ?? '')]
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              object: 'list',
              data: inputs.map((text, index) => ({
                object: 'embedding',
                index,
                embedding: deterministicVector(text, 4),
              })),
              model: String(parsed.model ?? ''),
              usage: { prompt_tokens: 8, total_tokens: 8 },
            }),
          )
        })().catch(() => {
          if (!res.headersSent) res.writeHead(500)
          res.end()
        })
      })
      await new Promise<void>((resolve) => embeddingServer.listen(0, '127.0.0.1', resolve))

      upstreamServer = http.createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer | string) => {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
        })
        req.on('end', () => handleUpstream(req, res, Buffer.concat(chunks).toString('utf8')))
      })
      await new Promise<void>((resolve, reject) => {
        upstreamServer.once('error', reject)
        upstreamServer.listen(0, '127.0.0.1', () => resolve())
      })
      upstreamPort = (upstreamServer.address() as AddressInfo).port

      const adapter = new OpenAICompatibleAdapter(undefined, localStreamTransport())
      runtime = await createApp({
        mailProvider: capture,
        logger: createLogger({
          service: 'agentstudio-api',
          env: 'test',
          level: 'info',
          destination: { write() {} },
        }),
        chat: {
          adapter,
          streamTimeouts: { connectMs: 1000, firstTokenMs: 2000, idleMs: 2000, totalMs: 8000 },
          retryDelayMs: 5,
          heartbeatMs: 40,
        },
        kb: { embeddingTransport, embeddingRetryDelaysMs: [5, 10] },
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
      const workerDist = (await import(
        pathToFileURL(path.join(process.cwd(), 'apps/worker/dist/kb_ingest.js')).href
      )) as WorkerDist
      ingestRunner = workerDist.createKbIngestRunner({
        pool: workerPool,
        sweepPool,
        storage,
        redisUrl: runtime.config.REDIS_URL,
        timeoutMs: 15_000,
        memoryMb: 512,
        concurrency: 2,
        retryBackoffSeconds: [1, 1, 1],
        embeddingTransport,
        embedTimeoutMs: 10_000,
      })

      const a = await login(nextEmail('a'), nextIp())
      const b = await login(nextEmail('b'), nextIp())
      tokenA = a.accessToken
      userAId = a.userId
      tokenB = b.accessToken

      const providerRes = await api('POST', '/v1/providers', tokenA, {
        vendor_option: 'deepseek',
        api_key: UPSTREAM_KEY,
        verify: false,
      })
      expectStatus(providerRes, 201)
      const providerId = (providerRes.json() as { id: string }).id
      await adminPool.query(
        `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
        [providerId],
      )
      const embeddingRes = await api('POST', '/v1/models', tokenA, {
        name: `引用嵌入模型-${stamp}`,
        provider_id: providerId,
        model_key: 'embedding-test',
        type: 'embedding',
        embedding_dim: 4,
      })
      expectStatus(embeddingRes, 201)
      const chatModelRes = await api('POST', '/v1/models', tokenA, {
        name: `引用对话模型-${stamp}`,
        provider_id: providerId,
        model_key: 'reference-chat',
        type: 'chat',
        capabilities: { supports_streaming: true, context_window: 64000 },
      })
      expectStatus(chatModelRes, 201)
      chatModelId = (chatModelRes.json() as { id: string }).id

      const providerBRes = await api('POST', '/v1/providers', tokenB, {
        vendor_option: 'qwen',
        api_key: UPSTREAM_KEY,
        verify: false,
      })
      expectStatus(providerBRes, 201)
      const providerBId = (providerBRes.json() as { id: string }).id
      await adminPool.query(
        `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
        [providerBId],
      )
      const chatModelBRes = await api('POST', '/v1/models', tokenB, {
        name: `引用对话模型B-${stamp}`,
        provider_id: providerBId,
        model_key: 'reference-chat-b',
        type: 'chat',
        capabilities: { supports_streaming: true, context_window: 64000 },
      })
      expectStatus(chatModelBRes, 201)
      chatModelIdB = (chatModelBRes.json() as { id: string }).id

      const kbRes = await api('POST', '/v1/knowledge-bases', tokenA, {
        name: kbName,
        embedding_model_id: (embeddingRes.json() as { id: string }).id,
      })
      expectStatus(kbRes, 201)
      kbId = (kbRes.json() as { id: string }).id
      const configRes = await api('PATCH', `/v1/knowledge-bases/${kbId}/search-config`, tokenA, {
        search_mode: 'mixed',
        using_rerank: false,
        similarity: 0,
        limit: 5000,
      })
      expectStatus(configRes, 200)

      const multipart = multipartBody({
        purpose: 'kb_document',
        name: docName,
        mime: 'text/markdown',
        content: '知识库事实：会员日双倍积分，积分可兑换门店券。',
      })
      const uploadRes = await inject('POST', '/v1/files', {
        payload: multipart.payload,
        headers: authHeaders(tokenA, { 'content-type': multipart.contentType }),
      })
      expectStatus(uploadRes, 201)
      const fileId = (uploadRes.json() as { id: string }).id
      const createdDoc = await api(
        'POST',
        `/v1/knowledge-bases/${kbId}/documents`,
        tokenA,
        { file_id: fileId, chunk_mode: 'custom', chunk_size: 1000, chunk_overlap: 0 },
        { 'idempotency-key': `kbref-doc-${stamp}` },
      )
      expectStatus(createdDoc, 202)
      docId = (createdDoc.json() as { id: string }).id
      const job = await adminPool.query<{ id: string }>(
        `SELECT id FROM async_jobs
         WHERE type = 'kb_ingest' AND payload->>'document_id' = $1
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [docId],
      )
      const jobId = job.rows[0]?.id
      if (!jobId) throw new Error(`ingest job missing for ${docId}`)
      const result = await ingestRunner.processJob(jobId, userAId)
      expect(result).toMatchObject({ processed: true, status: 'indexed' })
    }, 90_000)

    afterAll(async () => {
      await ingestRunner?.close().catch(() => undefined)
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
            )
            .catch(() => undefined)
        }
        for (const ip of ips) {
          const hash = hashValueHex(ip, runtime.config.EMAIL_HMAC_KEY, 'ip')
          await redis
            .del(`auth:rl:ip:hour:${hash}`, `auth:rl:ip:day:${hash}`)
            .catch(() => undefined)
        }
        for (const userId of userIds) {
          const keys = await redis.keys(`chat:idem:${userId}:*`).catch(() => [] as string[])
          if (keys.length > 0) await redis.del(...keys).catch(() => undefined)
          await redis.del(`chat:rl:${userId}`).catch(() => undefined)
        }
      }
      for (const token of refreshTokens) {
        await redis
          ?.del(`auth:refresh:used:${createHash('sha256').update(token).digest('hex')}`)
          .catch(() => undefined)
      }
      await redis?.quit().catch(() => undefined)
      await sweepPool?.end().catch(() => undefined)
      await workerPool?.end().catch(() => undefined)
      await adminPool?.end().catch(() => undefined)
      upstreamServer?.closeAllConnections?.()
      if (upstreamServer) {
        await new Promise<void>((resolve) => upstreamServer.close(() => resolve()))
      }
      embeddingServer?.closeAllConnections?.()
      if (embeddingServer) {
        await new Promise<void>((resolve) => embeddingServer.close(() => resolve()))
      }
      await runtime?.close().catch(() => undefined)
    })

    it('unbinds agents and projects, keeps citation snapshots and allows the project conversation to continue', async () => {
      const projectRes = await api('POST', '/v1/projects', tokenA, {
        name: `引用快照项目-${stamp}`,
        instructions: '回答时先说明会员积分规则。',
      })
      expectStatus(projectRes, 201)
      projectId = (projectRes.json() as ProjectView).id
      const memoryRes = await api('POST', `/v1/projects/${projectId}/memories`, tokenA, {
        content: '项目记忆：会员日双倍积分。',
      })
      expectStatus(memoryRes, 201)
      const linkRes = await api('PUT', `/v1/projects/${projectId}/knowledge-bases`, tokenA, {
        kb_ids: [kbId],
      })
      expectStatus(linkRes, 200)
      expect((linkRes.json() as ProjectView).kb_ids).toEqual([kbId])

      agentName = `引用快照助手-${stamp}`
      const agentRes = await api('POST', '/v1/agents', tokenA, { name: agentName })
      expectStatus(agentRes, 201)
      const agent = agentRes.json() as AgentView
      agentId = agent.id
      expect(agent).toMatchObject({ kb_ids: [], version: 1 })
      const agentBound = await api('PATCH', `/v1/agents/${agentId}`, tokenA, {
        model_id: chatModelId,
        kb_ids: [kbId],
        history_turns: 2,
      })
      expectStatus(agentBound, 200)
      expect(agentBound.json() as AgentView).toMatchObject({ kb_ids: [kbId], version: 2 })

      expectStatus(await api('GET', `/v1/agents/${agentId}`, tokenB), 404)
      expectStatus(await api('GET', `/v1/projects/${projectId}`, tokenB), 404)
      expectStatus(await api('DELETE', `/v1/knowledge-bases/${kbId}`, tokenB), 404)
      expectStatus(await api('GET', `/v1/knowledge-bases/${kbId}`, tokenA), 200)
      const foreignProjectChat = await sendChat(
        tokenB,
        { project_id: projectId, model_id: chatModelIdB, content: '越权访问项目对话' },
        `kbref-foreign-project-${stamp}`,
      )
      expectStatus(foreignProjectChat, 404)
      const foreignAgentChat = await sendChat(
        tokenB,
        { agent_id: agentId, model_id: chatModelIdB, content: '越权访问智能体对话' },
        `kbref-foreign-agent-${stamp}`,
      )
      expectStatus(foreignAgentChat, 404)

      const searchTest = await api('POST', `/v1/knowledge-bases/${kbId}/search-test`, tokenA, {
        query: '会员日积分',
      })
      expectStatus(searchTest, 200)
      expect((searchTest.json() as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(1)
      const historyBefore = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM kb_test_history WHERE kb_id = $1 AND user_id = $2',
        [kbId, userAId],
      )
      expect(historyBefore.rows[0]?.total).toBeGreaterThanOrEqual(1)

      const firstChat = await sendChat(
        tokenA,
        {
          project_id: projectId,
          agent_id: agentId,
          model_id: chatModelId,
          content: '请结合项目资料说明会员日积分规则',
        },
        `kbref-first-${stamp}`,
      )
      expectStatus(firstChat, 200)
      const firstEvents = parseEvents(firstChat.body)
      expect(firstEvents.at(-1)?.event).toBe('done')
      const meta = firstEvents.find((item) => item.event === 'meta')?.data
      const conversationId = String(meta?.conversation_id ?? '')
      const assistantMessageId = String(meta?.message_id ?? '')
      expect(conversationId).not.toBe('')
      expect(assistantMessageId).not.toBe('')
      const citationEvent = firstEvents.find((item) => item.event === 'citations')?.data
      const streamed = (citationEvent?.items ?? []) as CitationSnapshot[]
      expect(streamed.length).toBeGreaterThanOrEqual(1)
      const cited = streamed[0]!
      expect(cited).toMatchObject({
        index: 1,
        kb_id: kbId,
        kb_name: kbName,
        doc_id: docId,
        doc_name: docName,
      })

      const beforeCitation = await adminPool.query<{
        kb_id: string | null
        doc_id: string | null
        chunk_id: string | null
        kb_name: string
        doc_name: string
        chunk_seq: number
        excerpt: string
      }>(
        `SELECT kb_id, doc_id, chunk_id, kb_name, doc_name, chunk_seq, excerpt
         FROM message_citations WHERE message_id = $1 AND user_id = $2 ORDER BY ref_index ASC`,
        [assistantMessageId, userAId],
      )
      expect(beforeCitation.rows).toEqual([
        {
          kb_id: kbId,
          doc_id: docId,
          chunk_id: cited.chunk_id,
          kb_name: kbName,
          doc_name: docName,
          chunk_seq: cited.seq,
          excerpt: cited.excerpt,
        },
      ])
      const beforeConversation = await adminPool.query<{
        agent_id: string | null
        agent_name_snapshot: string | null
      }>('SELECT agent_id, agent_name_snapshot FROM conversations WHERE id = $1 AND user_id = $2', [
        conversationId,
        userAId,
      ])
      expect(beforeConversation.rows[0]).toEqual({
        agent_id: agentId,
        agent_name_snapshot: agentName,
      })

      const deleted = await api('DELETE', `/v1/knowledge-bases/${kbId}`, tokenA)
      expectStatus(deleted, 204)
      expectStatus(await api('GET', `/v1/knowledge-bases/${kbId}`, tokenA), 404)
      expectStatus(await api('GET', `/v1/knowledge-bases/${kbId}/agents`, tokenA), 404)
      expectStatus(await api('GET', `/v1/documents/${docId}`, tokenA), 404)
      expectStatus(
        await api('POST', `/v1/knowledge-bases/${kbId}/search-test`, tokenA, { query: '会员日' }),
        404,
      )
      const cascade = await adminPool.query<{
        kb_rows: number
        docs: number
        chunks: number
        history: number
        project_links: number
      }>(
        `SELECT
           (SELECT count(*)::int FROM knowledge_bases WHERE id = $1 AND user_id = $2) AS kb_rows,
           (SELECT count(*)::int FROM kb_documents WHERE kb_id = $1 AND user_id = $2) AS docs,
           (SELECT count(*)::int FROM kb_chunks WHERE kb_id = $1 AND user_id = $2) AS chunks,
           (SELECT count(*)::int FROM kb_test_history WHERE kb_id = $1 AND user_id = $2) AS history,
           (SELECT count(*)::int FROM project_kbs WHERE kb_id = $1 AND user_id = $2) AS project_links`,
        [kbId, userAId],
      )
      expect(cascade.rows[0]).toEqual({
        kb_rows: 0,
        docs: 0,
        chunks: 0,
        history: 0,
        project_links: 0,
      })

      const agentAfter = (await api('GET', `/v1/agents/${agentId}`, tokenA)).json() as AgentView
      expect(agentAfter).toMatchObject({ id: agentId, name: agentName, kb_ids: [], version: 3 })
      const projectAfter = (
        await api('GET', `/v1/projects/${projectId}`, tokenA)
      ).json() as ProjectView
      expect(projectAfter).toMatchObject({ id: projectId, status: 'active', kb_ids: [] })
      const memoriesAfter = await api('GET', `/v1/projects/${projectId}/memories`, tokenA)
      expectStatus(memoriesAfter, 200)
      expect(
        (memoriesAfter.json() as { items: Array<{ content: string }> }).items.map(
          (item) => item.content,
        ),
      ).toContain('项目记忆：会员日双倍积分。')

      const deleteAudit = await adminPool.query<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_logs
         WHERE user_id = $1 AND action = 'kb.delete' AND metadata->>'kb_id' = $2
         ORDER BY ts DESC LIMIT 1`,
        [userAId, kbId],
      )
      expect(deleteAudit.rows[0]?.metadata).toMatchObject({
        kb_id: kbId,
        document_count: 1,
        unbound_agent_count: 1,
        unbound_project_count: 1,
      })

      const afterCitation = await adminPool.query<{
        kb_id: string | null
        doc_id: string | null
        chunk_id: string | null
        kb_name: string
        doc_name: string
        chunk_seq: number
        score: string
        excerpt: string
      }>(
        `SELECT kb_id, doc_id, chunk_id, kb_name, doc_name, chunk_seq, score, excerpt
         FROM message_citations WHERE message_id = $1 AND user_id = $2 ORDER BY ref_index ASC`,
        [assistantMessageId, userAId],
      )
      expect(afterCitation.rows).toHaveLength(1)
      expect(afterCitation.rows[0]).toMatchObject({
        kb_id: null,
        doc_id: null,
        chunk_id: null,
        kb_name: kbName,
        doc_name: docName,
        chunk_seq: cited.seq,
        excerpt: cited.excerpt,
      })

      const messagesRes = await api(
        'GET',
        `/v1/conversations/${conversationId}/messages?limit=10`,
        tokenA,
      )
      expectStatus(messagesRes, 200)
      const list = (messagesRes.json() as { items: MessageView[] }).items
      const assistant = list.find((message) => message.id === assistantMessageId)
      expect(assistant).toMatchObject({
        role: 'assistant',
        status: 'complete',
        agent_name_snapshot: agentName,
      })
      expect(assistant?.content).toContain('[1]')
      expect(assistant?.citations[0]).toMatchObject({
        index: 1,
        kb_id: kbId,
        kb_name: kbName,
        doc_id: docId,
        doc_name: docName,
        chunk_id: cited.chunk_id,
        seq: cited.seq,
        excerpt: cited.excerpt,
      })

      const detail = await api(
        'GET',
        `/v1/conversations/${conversationId}/messages/${assistantMessageId}/citations/1`,
        tokenA,
      )
      expectStatus(detail, 200)
      expect(detail.json()).toMatchObject({
        index: 1,
        kb_id: null,
        kb_name: kbName,
        doc_id: null,
        doc_name: docName,
        chunk_id: null,
        seq: cited.seq,
        excerpt: cited.excerpt,
        content: null,
        content_source: 'deleted',
      })
      expectStatus(
        await api(
          'GET',
          `/v1/conversations/${conversationId}/messages/${assistantMessageId}/citations/1`,
          tokenB,
        ),
        404,
      )
      expectStatus(
        await api('GET', `/v1/conversations/${conversationId}/messages?limit=10`, tokenB),
        404,
      )

      const renamed = await api(
        'PATCH',
        `/v1/agents/${agentId}`,
        tokenA,
        { name: `${agentName}-改名` },
        { 'if-match': '3' },
      )
      expectStatus(renamed, 200)
      expect((renamed.json() as AgentView).version).toBe(4)
      const snapshotsAfterRename = await adminPool.query<{
        conversation_snapshot: string | null
        message_snapshot: string | null
      }>(
        `SELECT c.agent_name_snapshot AS conversation_snapshot,
                (SELECT m.agent_name_snapshot FROM messages m
                  WHERE m.id = $3 AND m.user_id = c.user_id) AS message_snapshot
         FROM conversations c WHERE c.id = $1 AND c.user_id = $2`,
        [conversationId, userAId, assistantMessageId],
      )
      expect(snapshotsAfterRename.rows[0]).toEqual({
        conversation_snapshot: agentName,
        message_snapshot: agentName,
      })

      const promptsBefore = chatPrompts.length
      const continued = await sendChat(
        tokenA,
        {
          conversation_id: conversationId,
          project_id: projectId,
          model_id: chatModelId,
          content: '知识库删除后继续处理项目事项',
        },
        `kbref-continued-${stamp}`,
      )
      expectStatus(continued, 200)
      const continuedEvents = parseEvents(continued.body)
      expect(continuedEvents.at(-1)?.event).toBe('done')
      expect(chatPrompts.length).toBe(promptsBefore + 1)
      const continuedPrompt = chatPrompts.at(-1) ?? ''
      expect(continuedPrompt).toContain('回答时先说明会员积分规则。')
      expect(continuedPrompt).toContain('项目记忆：会员日双倍积分。')
      expect(continuedPrompt).not.toContain('<references>')
      expect(continuedPrompt).not.toContain(kbName)
      const continuedAssistantId = String(
        continuedEvents.find((item) => item.event === 'meta')?.data.message_id ?? '',
      )
      const continuedMessage = await adminPool.query<{ content: string; citations: unknown[] }>(
        'SELECT content, citations FROM messages WHERE id = $1 AND user_id = $2',
        [continuedAssistantId, userAId],
      )
      expect(continuedMessage.rows[0]?.content).toBe('已结合项目上下文回答。')
      expect(continuedMessage.rows[0]?.citations).toEqual([])

      const memoryAfter = await api('POST', `/v1/projects/${projectId}/memories`, tokenA, {
        content: '知识库删除后新增记忆。',
      })
      expectStatus(memoryAfter, 201)
      const detailAfterContinue = await api(
        'GET',
        `/v1/conversations/${conversationId}/messages/${assistantMessageId}/citations/1`,
        tokenA,
      )
      expectStatus(detailAfterContinue, 200)
      expect(detailAfterContinue.json()).toMatchObject({
        kb_id: null,
        kb_name: kbName,
        doc_name: docName,
        content_source: 'deleted',
      })
    })
  },
)
