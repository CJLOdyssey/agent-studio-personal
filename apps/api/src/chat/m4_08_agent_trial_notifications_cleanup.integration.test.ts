import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createApp, type ApiRuntime } from '../main.js'
import { getPromptMetric } from '../infra/prompt_metrics.js'
import { hashEmail } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'
import { OpenAICompatibleAdapter } from '../models/provider_adapter.js'
import {
  OutboundRequestError,
  type OutboundStreamResponse,
  type OutboundStreamTransport,
} from '../models/outbound_url.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'
const UPSTREAM_KEY = 'sk-m408-upstream-secret-key-abcdef1234567890'

interface InjectResult {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
  json: () => unknown
}

interface TestInstance {
  ready: () => Promise<void>
  inject: (options: {
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
    url: string
    payload?: unknown
    headers?: Record<string, string>
    remoteAddress?: string
  }) => Promise<InjectResult>
}

interface SseEvent {
  event: string
  data: Record<string, unknown>
}

interface UpstreamRequestRecord {
  modelKey: string
  messages: Array<{ role: string; content: string }>
  body: Record<string, unknown>
}

function header(res: InjectResult, name: string): string {
  const value = res.headers[name]
  return Array.isArray(value) ? value.join('; ') : (value ?? '')
}

function cookieToken(res: InjectResult): string {
  const match = /refresh_token=([^;]+)/.exec(header(res, 'set-cookie'))
  if (!match?.[1]) throw new Error('refresh token cookie missing')
  return decodeURIComponent(match[1])
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body}`)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function writeSseData(res: http.ServerResponse, payload: unknown): void {
  if (!res.destroyed) res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function startSse(res: http.ServerResponse): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  res.flushHeaders()
}

function streamChunks(
  res: http.ServerResponse,
  chunks: Array<{ delayMs: number; json: unknown }>,
  tail: string,
  onEnd?: () => void,
): void {
  let index = 0
  let timer: NodeJS.Timeout | undefined
  const next = (): void => {
    if (res.destroyed) return
    const item = chunks[index]
    index += 1
    if (!item) {
      res.end(tail)
      onEnd?.()
      return
    }
    timer = setTimeout(() => {
      if (res.destroyed) return
      writeSseData(res, item.json)
      next()
    }, item.delayMs)
  }
  res.on('close', () => {
    if (timer) clearTimeout(timer)
  })
  next()
}

function chunk(content: string, finish: string | null = null): Record<string, unknown> {
  return {
    id: 'chatcmpl-trial',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model: 'trial-ok',
    choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: finish }],
  }
}

function finalChunk(): Record<string, unknown> {
  return {
    id: 'chatcmpl-trial',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model: 'trial-ok',
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 },
  }
}

async function readSse(response: Response): Promise<SseEvent[]> {
  const raw = await response.text()
  const events: SseEvent[] = []
  for (const block of raw.split('\n\n')) {
    let name = 'message'
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) name = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
    }
    if (data.length > 0) {
      events.push({ event: name, data: JSON.parse(data.join('\n')) as Record<string, unknown> })
    }
  }
  return events
}

async function readUntilEventThenAbort(
  response: Response,
  eventName: string,
  controller: AbortController,
): Promise<void> {
  const body = response.body
  if (!body) throw new Error('SSE response has no body')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const match = new RegExp(`event: ${eventName}\\n`).exec(buffer)
    if (match) {
      controller.abort()
      await reader.cancel().catch(() => undefined)
      return
    }
  }
  throw new Error(`SSE event ${eventName} not observed before stream end`)
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return true
    await sleep(30)
  }
  return false
}

describe.skipIf(!enabled)(
  'M4-08 agent trial, notification targets and conversation cleanup with real dependencies',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = Date.now().toString(36)
    const ipBase = Math.floor(Math.random() * 70) + 20
    const refreshTokens: string[] = []
    const userIds: string[] = []
    const upstreamRequests: UpstreamRequestRecord[] = []
    const upstreamAborted = new Set<string>()
    let seq = 0
    let runtime: ApiRuntime
    let instance: TestInstance
    let adminPool: pg.Pool
    let redis: Redis
    let baseUrl = ''
    let upstreamServer: http.Server
    let upstreamPort = 0
    let tokenA = ''
    let tokenB = ''
    let userAId = ''
    let okModelId = ''
    let toolModelId = ''
    let providerId = ''
    let okModelName = ''
    let failModelId = ''
    let stopModelId = ''
    let embeddingModelId = ''
    let agentId = ''
    let agentToolId = ''
    let agentFailId = ''
    let agentStopId = ''
    let kbId = ''
    let skillId = ''
    let oldConvId = ''
    let oldMessageId = ''
    let recentConvId = ''
    let scheduledTaskId = ''
    let artifactId = ''
    let oldArtifactId = ''
    let oldNotificationId = ''

    const nextIp = (): string => {
      const ip = `198.51.100.${ipBase + seq}`
      seq += 1
      return ip
    }

    const inject = async (
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
      url: string,
      opts: { payload?: unknown; headers?: Record<string, string>; ip?: string } = {},
    ): Promise<InjectResult> =>
      instance.inject({
        method,
        url,
        payload: opts.payload,
        headers: opts.headers as Record<string, string> | undefined,
        remoteAddress: opts.ip ?? nextIp(),
      })

    const login = async (email: string): Promise<{ accessToken: string; userId: string }> => {
      const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
      await redis.del(`auth:rl:cooldown:${hash}`)
      const sent = await inject('POST', '/v1/auth/email/send', { payload: { email } })
      expectStatus(sent, 200)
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
      })
      expectStatus(verify, 200)
      const body = verify.json() as { access_token: string; user: { id: string } }
      refreshTokens.push(cookieToken(verify))
      userIds.push(body.user.id)
      return { accessToken: body.access_token, userId: body.user.id }
    }

    const localStreamTransport = (): OutboundStreamTransport => {
      return (url, options) =>
        new Promise<OutboundStreamResponse>((resolve, reject) => {
          if (options.signal?.aborted) {
            reject(new OutboundRequestError('ABORTED', 'aborted before connect'))
            return
          }
          const target = new URL(url)
          let responseRef: http.IncomingMessage | null = null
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
              responseRef = res
              settled = true
              const body = (async function* iterate(): AsyncGenerator<Buffer> {
                try {
                  for await (const chunkValue of res) {
                    yield Buffer.isBuffer(chunkValue) ? chunkValue : Buffer.from(chunkValue)
                  }
                } catch {
                  throw new OutboundRequestError('ABORTED', 'aborted during stream')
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
              responseRef?.destroy()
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

    const handleUpstream = (
      req: http.IncomingMessage,
      res: http.ServerResponse,
      bodyText: string,
    ): void => {
      if (!(req.url ?? '').endsWith('/chat/completions')) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      let body: Record<string, unknown>
      try {
        body = JSON.parse(bodyText) as Record<string, unknown>
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      const modelKey = String(body.model ?? '')
      upstreamRequests.push({
        modelKey,
        messages: (body.messages as Array<{ role: string; content: string }>) ?? [],
        body,
      })
      if (req.headers.authorization !== `Bearer ${UPSTREAM_KEY}`) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'invalid upstream key' } }))
        return
      }
      if (modelKey === 'trial-auth-fail') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'upstream unauthorized' } }))
        return
      }
      res.on('close', () => {
        if (!res.writableEnded) upstreamAborted.add(modelKey)
      })
      if (modelKey === 'trial-stop') {
        startSse(res)
        const many = Array.from({ length: 40 }, (_, i) => ({
          delayMs: 35,
          json: chunk(`流片段${i} `),
        }))
        streamChunks(res, many, 'data: [DONE]\n\n')
        return
      }
      startSse(res)
      streamChunks(
        res,
        [
          { delayMs: 5, json: chunk('alpha milestone ') },
          { delayMs: 5, json: chunk('是 beta 验收 [1]') },
          { delayMs: 5, json: finalChunk() },
        ],
        'data: [DONE]\n\n',
      )
    }

    const sseFetch = (
      path: string,
      token: string | null,
      options: {
        payload?: unknown
        idempotencyKey?: string
        signal?: AbortSignal
        method?: 'POST'
      } = {},
    ): Promise<Response> => {
      const headers: Record<string, string> = {}
      if (token) headers.authorization = `Bearer ${token}`
      if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey
      if (options.payload !== undefined) headers['content-type'] = 'application/json'
      return fetch(`${baseUrl}${path}`, {
        method: options.method ?? 'POST',
        headers,
        body: options.payload === undefined ? undefined : JSON.stringify(options.payload),
        signal: options.signal,
      })
    }

    const createProviderAndModel = async (
      name: string,
      modelKey: string,
      capabilities: Record<string, unknown>,
      type: 'chat' | 'embedding' = 'chat',
      embeddingDim?: number,
    ): Promise<{ id: string; name: string }> => {
      if (!providerId) {
        const provider = await inject('POST', '/v1/providers', {
          payload: { vendor_option: 'deepseek', api_key: UPSTREAM_KEY, verify: false },
          headers: { authorization: `Bearer ${tokenA}` },
        })
        expectStatus(provider, 201)
        providerId = (provider.json() as { id: string }).id
        await adminPool.query(
          `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
          [providerId],
        )
      }
      const model = await inject('POST', '/v1/models', {
        payload: {
          name,
          provider_id: providerId,
          model_key: modelKey,
          type,
          capabilities,
          ...(embeddingDim === undefined ? {} : { embedding_dim: embeddingDim }),
        },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(model, 201)
      const modelBody = model.json() as { id: string; name: string }
      return { id: modelBody.id, name: modelBody.name }
    }

    const createAgent = async (name: string, config: Record<string, unknown>): Promise<string> => {
      const created = await inject('POST', '/v1/agents', {
        payload: { name },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(created, 201)
      const id = (created.json() as { id: string }).id
      const patched = await inject('PATCH', `/v1/agents/${id}`, {
        payload: config,
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(patched, 200)
      return id
    }

    const seedConversation = async (
      userId: string,
      title: string,
      status: 'idle' | 'replying',
      daysAgo: number,
    ): Promise<string> => {
      const result = await adminPool.query<{ id: string }>(
        `INSERT INTO conversations (user_id, title, status, created_at, updated_at)
         VALUES ($1, $2, $3, now() - make_interval(days => $4), now() - make_interval(days => $4))
         RETURNING id`,
        [userId, title, status, daysAgo],
      )
      return result.rows[0]!.id
    }

    const seedMessage = async (
      userId: string,
      conversationId: string,
      role: 'user' | 'assistant',
      content: string,
    ): Promise<string> => {
      const result = await adminPool.query<{ id: string }>(
        `INSERT INTO messages (user_id, conversation_id, role, content, status)
         VALUES ($1, $2, $3, $4, 'complete') RETURNING id`,
        [userId, conversationId, role, content],
      )
      return result.rows[0]!.id
    }

    const auditEvents = async (userId: string, action: string) => {
      const res = await adminPool.query<{ action: string; category: string; metadata: unknown }>(
        `SELECT action, category, metadata FROM audit_logs WHERE user_id = $1 AND action = $2
         ORDER BY ts DESC`,
        [userId, action],
      )
      return res.rows
    }

    beforeAll(async () => {
      upstreamServer = http.createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (value: Buffer | string) => {
          chunks.push(typeof value === 'string' ? Buffer.from(value) : value)
        })
        req.on('end', () => {
          handleUpstream(req, res, Buffer.concat(chunks).toString('utf8'))
        })
      })
      await new Promise<void>((resolve, reject) => {
        upstreamServer.once('error', reject)
        upstreamServer.listen(0, '127.0.0.1', () => resolve())
      })
      upstreamPort = (upstreamServer.address() as AddressInfo).port

      runtime = await createApp({
        mailProvider: capture,
        chat: {
          adapter: new OpenAICompatibleAdapter(undefined, localStreamTransport()),
          streamTimeouts: { connectMs: 800, firstTokenMs: 2000, idleMs: 900, totalMs: 15000 },
          retryDelayMs: 5,
          heartbeatMs: 60,
        },
      })
      instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
      await instance.ready()
      await runtime.app.listen(0, '127.0.0.1')
      const address = (
        runtime.app.getHttpAdapter().getInstance() as unknown as {
          server: { address: () => AddressInfo }
        }
      ).server.address()
      baseUrl = `http://127.0.0.1:${address.port}`

      const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
      adminPool = new Pool({ connectionString: adminUrl, max: 6 })
      redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })

      const a = await login(`m408_a_${stamp}@example.test`)
      const b = await login(`m408_b_${stamp}@example.test`)
      tokenA = a.accessToken
      tokenB = b.accessToken
      userAId = a.userId

      const okModel = await createProviderAndModel('M4-08 试运行模型', 'trial-ok', {
        supports_streaming: true,
        context_window: 8192,
        max_output_tokens: 256,
        supports_temperature: true,
        temperature_min: 0,
        temperature_max: 2,
        temperature_step: 0.1,
      })
      okModelId = okModel.id
      okModelName = okModel.name
      toolModelId = (
        await createProviderAndModel('M4-08 工具模型', 'trial-tool-model', {
          supports_streaming: true,
          context_window: 8192,
          max_output_tokens: 256,
          supports_tools: true,
        })
      ).id
      failModelId = (
        await createProviderAndModel('M4-08 失败模型', 'trial-auth-fail', {
          supports_streaming: true,
          context_window: 8192,
          max_output_tokens: 256,
        })
      ).id
      stopModelId = (
        await createProviderAndModel('M4-08 停止模型', 'trial-stop', {
          supports_streaming: true,
          context_window: 8192,
          max_output_tokens: 256,
        })
      ).id
      const embedding = await createProviderAndModel(
        'M4-08 嵌入模型',
        'trial-embed',
        {},
        'embedding',
        4,
      )
      embeddingModelId = embedding.id

      const kb = await inject('POST', '/v1/knowledge-bases', {
        payload: { name: `试运行知识库 ${stamp}`, embedding_model_id: embeddingModelId },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(kb, 201)
      kbId = (kb.json() as { id: string }).id
      const searchConfig = await inject('PATCH', `/v1/knowledge-bases/${kbId}/search-config`, {
        payload: { search_mode: 'full_text' },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(searchConfig, 200)

      const document = await adminPool.query<{ id: string }>(
        `INSERT INTO kb_documents
           (user_id, kb_id, name, source_type, size_bytes, status, chunk_count, char_count)
         VALUES ($1, $2, '验收手册.txt', 'blank', 42, 'indexed', 1, 42)
         RETURNING id`,
        [userAId, kbId],
      )
      await adminPool.query(
        `INSERT INTO kb_chunks
           (user_id, kb_id, document_id, generation, seq, content, token_count, embedding_model_id,
            embedding_dim, embedding, search_tsv)
         VALUES ($1, $2, $3, 1, 1, 'alpha milestone 是 beta 验收的唯一依据。', 10, $4, 4,
                 '[0,0,0,0]'::vector, to_tsvector('simple', 'alpha milestone 是 beta 验收的唯一依据。'))`,
        [userAId, kbId, document.rows[0]!.id, embeddingModelId],
      )

      const skill = await inject('POST', '/v1/resources', {
        payload: {
          type: 'skill',
          name: `试运行技能 ${stamp}`,
          description: '验收技能',
          content: '技能要求：回答时给出清晰结论。',
        },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(skill, 201)
      skillId = (skill.json() as { id: string }).id

      agentId = await createAgent(`试运行助手 ${stamp}`, {
        system_prompt: '你是严谨的验收助手。',
        model_id: okModelId,
        kb_ids: [kbId],
        skill_ids: [skillId],
        model_params: { temperature: 0.3, max_tokens: 128 },
      })

      const tool = await inject('POST', '/v1/resources', {
        payload: {
          type: 'tool',
          name: `验收工具 ${stamp}`,
          tool_kind: 'custom',
          source_type: 'manual',
          base_url: 'https://api.example.com',
          auth: { type: 'none' },
          tools: [
            {
              name: 'lookup_trial',
              description: '验收工具',
              method: 'GET',
              path: '/lookup',
              parameters_schema: { type: 'object', properties: {} },
            },
          ],
        },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(tool, 201)
      agentToolId = await createAgent(`工具助手 ${stamp}`, {
        system_prompt: '工具绑定助手',
        model_id: toolModelId,
        tool_ids: [(tool.json() as { id: string }).id],
      })

      agentFailId = await createAgent(`失败助手 ${stamp}`, {
        system_prompt: '失败模型助手',
        model_id: failModelId,
      })

      agentStopId = await createAgent(`停止助手 ${stamp}`, {
        system_prompt: '停止模型助手',
        model_id: stopModelId,
      })

      oldConvId = await seedConversation(userAId, '90 天前旧对话', 'idle', 120)
      oldMessageId = await seedMessage(userAId, oldConvId, 'assistant', '旧回复')
      await seedMessage(userAId, oldConvId, 'user', '旧问题')
      await adminPool.query(
        `INSERT INTO tool_calls
           (user_id, conversation_id, message_id, source, tool_name, risk_level, status,
            arguments_hash, created_at)
         VALUES ($1, $2, $3, 'builtin', 'kb.search', 'read_only', 'succeeded',
                 repeat('a', 64), now() - make_interval(days => 120))`,
        [userAId, oldConvId, oldMessageId],
      )
      recentConvId = await seedConversation(userAId, '近期对话', 'idle', 2)
      await seedMessage(userAId, recentConvId, 'user', '近期问题')
      oldArtifactId = (
        await adminPool.query<{ id: string }>(
          `INSERT INTO artifacts (user_id, source_conversation_id, name, content)
           VALUES ($1, $2, '旧对话成果', '成果内容') RETURNING id`,
          [userAId, oldConvId],
        )
      ).rows[0]!.id
      await adminPool.query(
        `INSERT INTO usage_events
           (user_id, model_name, provider_name, source, conversation_id, input_tokens, output_tokens)
         VALUES ($1, $2, 'DeepSeek', 'chat', $3, 10, 5)`,
        [userAId, okModelName, oldConvId],
      )
      artifactId = (
        await adminPool.query<{ id: string }>(
          `INSERT INTO artifacts (user_id, name, content)
           VALUES ($1, '可用成果', '成果内容') RETURNING id`,
          [userAId],
        )
      ).rows[0]!.id

      const scheduled = await adminPool.query<{ id: string }>(
        `INSERT INTO scheduled_tasks
           (user_id, name, schedule_kind, schedule_time, schedule_preset, prompt, next_run_at)
         VALUES ($1, $2, 'daily', '09:00', 'daily_0830', '每日摘要', now() + interval '1 day')
         RETURNING id`,
        [userAId, `消息中心任务 ${stamp}`],
      )
      scheduledTaskId = scheduled.rows[0]!.id

      const seedNotification = async (
        title: string,
        type: 'success' | 'info' | 'warning' | 'danger',
        link: Record<string, unknown>,
      ): Promise<string> => {
        const result = await adminPool.query<{ id: string }>(
          `INSERT INTO notifications (user_id, type, title, link, created_at)
           VALUES ($1, $2, $3, $4::jsonb, now()) RETURNING id`,
          [userAId, type, title, JSON.stringify(link)],
        )
        return result.rows[0]!.id
      }
      await seedNotification('聊天可用', 'success', {
        view: 'chat',
        conversation_id: recentConvId,
      })
      await seedNotification('聊天缺失', 'warning', {
        view: 'chat',
        conversation_id: crypto.randomUUID(),
      })
      await seedNotification('任务可用', 'info', {
        view: 'workspace',
        tab: 'scheduled',
        task_id: scheduledTaskId,
      })
      await seedNotification('任务缺失', 'danger', {
        view: 'workspace',
        tab: 'scheduled',
        task_id: crypto.randomUUID(),
      })
      await seedNotification('成果可用', 'info', {
        view: 'workspace',
        tab: 'artifacts',
        artifact_id: artifactId,
      })
      await seedNotification('用量入口', 'info', { view: 'usage' })
      await seedNotification('设置入口', 'info', { view: 'settings' })
      oldNotificationId = await seedNotification('旧对话通知', 'info', {
        view: 'chat',
        conversation_id: oldConvId,
      })
    }, 60_000)

    afterAll(async () => {
      if (runtime) await runtime.app.close().catch(() => undefined)
      if (upstreamServer)
        await new Promise<void>((resolve) => upstreamServer.close(() => resolve()))
      if (adminPool) {
        for (const userId of userIds) {
          await adminPool
            .query('DELETE FROM audit_logs WHERE user_id = $1', [userId])
            .catch(() => undefined)
        }
        await adminPool.end().catch(() => undefined)
      }
      if (redis) await redis.quit().catch(() => undefined)
      if (capture) void refreshTokens
    })

    it('validates trial access, boundaries, sensitive input and bound-tool runtime availability', async () => {
      const unauth = await sseFetch(`/v1/agents/${agentId}/trial`, null, {
        payload: { message: 'hello' },
        idempotencyKey: `m408-unauth-${stamp}`,
      })
      expect(unauth.status).toBe(401)

      const blank = await sseFetch(`/v1/agents/${agentId}/trial`, tokenA, {
        payload: { message: '   ' },
        idempotencyKey: `m408-blank-${stamp}`,
      })
      expect(blank.status).toBe(400)
      const blankBody = (await blank.json()) as { error: { code: string } }
      expect(blankBody.error.code).toBe('VALIDATION_ERROR')

      const tooLong = await sseFetch(`/v1/agents/${agentId}/trial`, tokenA, {
        payload: { message: 'x'.repeat(20_001) },
        idempotencyKey: `m408-long-${stamp}`,
      })
      expect(tooLong.status).toBe(400)

      const foreign = await sseFetch(`/v1/agents/${agentId}/trial`, tokenB, {
        payload: { message: 'hello' },
      })
      expect(foreign.status).toBe(404)

      const toolBound = await sseFetch(`/v1/agents/${agentToolId}/trial`, tokenA, {
        payload: { message: '工具试运行' },
        idempotencyKey: `m408-tool-${stamp}`,
      })
      expect(toolBound.status).toBe(200)
      const toolEvents = await toolBound.text()
      expect(toolEvents).toContain('event: done')

      const sensitive = await sseFetch(`/v1/agents/${agentId}/trial`, tokenA, {
        payload: { message: '请联系 13800138000 或 test@example.com' },
        idempotencyKey: `m408-sensitive-${stamp}`,
      })
      expect(sensitive.status).toBe(400)
      const sensitiveBody = (await sensitive.json()) as { error: { code: string } }
      expect(sensitiveBody.error.code).toBe('SENSITIVE_CONTENT_BLOCKED')
      expect((await auditEvents(userAId, 'sensitive_input_blocked')).length).toBeGreaterThanOrEqual(
        1,
      )
    })

    it('streams real trial with KB citations, skill/system composition and usage without conversations', async () => {
      const beforeConversations = (
        await adminPool.query<{ count: string }>(
          'SELECT count(*) FROM conversations WHERE user_id = $1',
          [userAId],
        )
      ).rows[0]!.count
      const beforeMessages = (
        await adminPool.query<{ count: string }>(
          'SELECT count(*) FROM messages WHERE user_id = $1',
          [userAId],
        )
      ).rows[0]!.count
      const requestCountBefore = upstreamRequests.length

      const response = await sseFetch(`/v1/agents/${agentId}/trial`, tokenA, {
        payload: { message: 'alpha milestone' },
        idempotencyKey: `m408-ok-${stamp}`,
      })
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toContain('text/event-stream')
      const events = await readSse(response)
      const names = events.map((event) => event.event)
      expect(names[0]).toBe('meta')
      expect(names).toContain('run_step')
      expect(names).toContain('delta')
      expect(names).toContain('citations')
      expect(names).toContain('usage')
      expect(names.at(-1)).toBe('done')

      const meta = events.find((event) => event.event === 'meta')!.data
      expect(typeof meta.trial_id).toBe('string')
      expect(meta.model).toBe(okModelName)
      expect(meta.agent_id).toBe(agentId)
      const delta = events
        .filter((event) => event.event === 'delta')
        .map((event) => String(event.data.content ?? event.data.text ?? ''))
        .join('')
      expect(delta).toContain('alpha milestone')
      const citations = events.find((event) => event.event === 'citations')!.data as {
        items: Array<{ index: number; doc_name: string; excerpt: string }>
      }
      expect(citations.items.length).toBeGreaterThanOrEqual(1)
      expect(citations.items[0]!.doc_name).toBe('验收手册.txt')
      expect(citations.items[0]!.excerpt).toContain('alpha milestone')
      const usage = events.find((event) => event.event === 'usage')!.data as {
        input_tokens: number
        output_tokens: number
        usage_estimated: boolean
      }
      expect(usage).toMatchObject({ input_tokens: 21, output_tokens: 9, usage_estimated: false })
      const done = events.at(-1)!.data
      expect(done.trial_id).toBe(meta.trial_id)
      expect(done.finish_reason).toBe('stop')
      expect(typeof done.duration_ms).toBe('number')

      expect(upstreamRequests.length).toBe(requestCountBefore + 1)
      const upstream = upstreamRequests.at(-1)!
      expect(upstream.modelKey).toBe('trial-ok')
      expect(upstream.body.temperature).toBe(0.3)
      expect(upstream.body.max_tokens).toBe(128)
      const system = upstream.messages
        .filter((message) => message.role === 'system')
        .map((message) => message.content)
        .join('\n\n')
      expect(system).toContain('你是严谨的验收助手。')
      expect(system).toContain('技能要求：回答时给出清晰结论。')
      expect(system).toContain('alpha milestone')
      expect(upstream.messages.at(-1)).toMatchObject({
        role: 'user',
        content: 'alpha milestone',
      })

      const usageRows = await adminPool.query<{
        source: string
        conversation_id: string | null
        agent_id: string | null
        input_tokens: string
        output_tokens: string
        status: string
      }>(
        `SELECT source, conversation_id, agent_id, input_tokens, output_tokens, status
         FROM usage_events WHERE user_id = $1 AND model_name = $2 ORDER BY created_at DESC LIMIT 1`,
        [userAId, okModelName],
      )
      expect(usageRows.rows[0]).toMatchObject({
        source: 'agent_trial',
        conversation_id: null,
        agent_id: agentId,
        input_tokens: '21',
        output_tokens: '9',
        status: 'succeeded',
      })
      const afterConversations = (
        await adminPool.query<{ count: string }>(
          'SELECT count(*) FROM conversations WHERE user_id = $1',
          [userAId],
        )
      ).rows[0]!.count
      const afterMessages = (
        await adminPool.query<{ count: string }>(
          'SELECT count(*) FROM messages WHERE user_id = $1',
          [userAId],
        )
      ).rows[0]!.count
      expect(afterConversations).toBe(beforeConversations)
      expect(afterMessages).toBe(beforeMessages)

      const completedAudit = await auditEvents(userAId, 'agent_trial_completed')
      expect(completedAudit.length).toBeGreaterThanOrEqual(1)
      expect(JSON.stringify(completedAudit[0]!.metadata)).toContain(meta.trial_id as string)

      const replay = await sseFetch(`/v1/agents/${agentId}/trial`, tokenA, {
        payload: { message: 'alpha milestone' },
        idempotencyKey: `m408-ok-${stamp}`,
      })
      expect(replay.status).toBe(200)
      const replayEvents = await readSse(replay)
      expect(replayEvents[0]!.event).toBe('meta')
      expect(replayEvents[0]!.data.trial_id).toBe(meta.trial_id)
      expect(upstreamRequests.length).toBe(requestCountBefore + 1)

      const conflict = await sseFetch(`/v1/agents/${agentId}/trial`, tokenA, {
        payload: { message: '不同的请求内容' },
        idempotencyKey: `m408-ok-${stamp}`,
      })
      expect(conflict.status).toBe(409)
      const conflictBody = (await conflict.json()) as { error: { code: string } }
      expect(conflictBody.error.code).toBe('CONFLICT')

      const cleared = await sseFetch(`/v1/agents/${agentId}/trial/clear`, tokenA, {
        idempotencyKey: `m408-clear-${stamp}`,
      })
      expect(cleared.status).toBe(204)
      const clearAudit = await auditEvents(userAId, 'agent_trial_cleared')
      expect(clearAudit.length).toBeGreaterThanOrEqual(1)
      expect(JSON.stringify(clearAudit[0]!.metadata)).toContain('browser_session_storage_only')
      const usageAfterClear = await adminPool.query<{ count: string }>(
        `SELECT count(*) FROM usage_events WHERE user_id = $1 AND source = 'agent_trial'`,
        [userAId],
      )
      expect(Number(usageAfterClear.rows[0]!.count)).toBeGreaterThanOrEqual(1)

      const foreignClear = await sseFetch(`/v1/agents/${agentId}/trial/clear`, tokenB, {
        method: 'POST',
      })
      expect(foreignClear.status).toBe(404)
    })

    it('surfaces model failures and releases budget when stopped mid-stream', async () => {
      const failure = await sseFetch(`/v1/agents/${agentFailId}/trial`, tokenA, {
        payload: { message: '触发失败' },
        idempotencyKey: `m408-fail-${stamp}`,
      })
      expect(failure.status).toBe(200)
      const failureEvents = await readSse(failure)
      expect(failureEvents.at(-1)!.event).toBe('error')
      expect(String(failureEvents.at(-1)!.data.message ?? '')).not.toBe('')
      expect((await auditEvents(userAId, 'agent_trial_failed')).length).toBeGreaterThanOrEqual(1)
      const failUsage = await adminPool.query<{ count: string }>(
        `SELECT count(*) FROM usage_events WHERE user_id = $1 AND agent_id = $2`,
        [userAId, agentFailId],
      )
      expect(Number(failUsage.rows[0]!.count)).toBe(0)

      // Upstream 401 marks the shared provider credential invalid; restore it for the stop case.
      await adminPool.query(
        `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
        [providerId],
      )
      const controller = new AbortController()
      const stopping = await sseFetch(`/v1/agents/${agentStopId}/trial`, tokenA, {
        payload: { message: '慢速流停止测试' },
        idempotencyKey: `m408-stop-${stamp}`,
        signal: controller.signal,
      })
      expect(stopping.status).toBe(200)
      await readUntilEventThenAbort(stopping, 'delta', controller)
      expect(await waitFor(async () => upstreamAborted.has('trial-stop'))).toBe(true)
      const stopUsage = await adminPool.query<{ count: string }>(
        `SELECT count(*) FROM usage_events WHERE user_id = $1 AND agent_id = $2`,
        [userAId, agentStopId],
      )
      expect(Number(stopUsage.rows[0]!.count)).toBe(0)
      const budget = await adminPool.query<{ count: string }>(
        `SELECT count(*) FROM tool_calls WHERE user_id = $1 AND conversation_id IS NULL`,
        [userAId],
      )
      expect(Number(budget.rows[0]!.count)).toBe(0)
    })

    it('returns target_status for every notification target and 401 when unauthenticated', async () => {
      const unauth = await inject('GET', '/v1/notifications?filter=all&limit=50')
      expectStatus(unauth, 401)

      const listed = await inject('GET', '/v1/notifications?filter=all&limit=50', {
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(listed, 200)
      const body = listed.json() as {
        items: Array<{ title: string; target_status: string; link: Record<string, unknown> | null }>
      }
      const byTitle = new Map(body.items.map((item) => [item.title, item]))
      expect(byTitle.get('聊天可用')?.target_status).toBe('available')
      expect(byTitle.get('聊天缺失')?.target_status).toBe('deleted')
      expect(byTitle.get('任务可用')?.target_status).toBe('available')
      expect(byTitle.get('任务缺失')?.target_status).toBe('deleted')
      expect(byTitle.get('成果可用')?.target_status).toBe('available')
      expect(byTitle.get('用量入口')?.target_status).toBe('available')
      expect(byTitle.get('设置入口')?.target_status).toBe('available')
      expect(byTitle.get('旧对话通知')?.target_status).toBe('available')
      for (const item of body.items) expect(['available', 'deleted']).toContain(item.target_status)
    })

    it('previews and runs manual cleanup with cascades, preserved artifacts/usage and audit', async () => {
      const settings = await inject('GET', '/v1/settings', {
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(settings, 200)
      const settingsBody = settings.json() as { version: number; auto_cleanup_days: number }
      const patched = await inject('PATCH', '/v1/settings', {
        payload: { auto_cleanup_enabled: true, auto_cleanup_days: 90 },
        headers: {
          authorization: `Bearer ${tokenA}`,
          'if-match': `"${settingsBody.version}"`,
        },
      })
      expectStatus(patched, 200)

      const preview = await inject('GET', '/v1/settings/cleanup-preview', {
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(preview, 200)
      expect(preview.json()).toMatchObject({
        eligible_count: 1,
        auto_cleanup_days: 90,
        auto_cleanup_enabled: true,
      })

      const unauth = await inject('POST', '/v1/settings/cleanup')
      expectStatus(unauth, 401)

      const cleaned = await inject('POST', '/v1/settings/cleanup', {
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(cleaned, 200)
      expect(cleaned.json()).toMatchObject({ deleted_count: 1, auto_cleanup_days: 90 })

      const conversation = await adminPool.query<{ count: string }>(
        'SELECT count(*) FROM conversations WHERE id = $1',
        [oldConvId],
      )
      expect(conversation.rows[0]!.count).toBe('0')
      const messages = await adminPool.query<{ count: string }>(
        'SELECT count(*) FROM messages WHERE conversation_id = $1',
        [oldConvId],
      )
      expect(messages.rows[0]!.count).toBe('0')
      const toolCalls = await adminPool.query<{ count: string }>(
        'SELECT count(*) FROM tool_calls WHERE conversation_id = $1',
        [oldConvId],
      )
      expect(toolCalls.rows[0]!.count).toBe('0')
      const keep = await adminPool.query<{ id: string }>(
        'SELECT id FROM conversations WHERE id = $1',
        [recentConvId],
      )
      expect(keep.rowCount).toBe(1)

      const artifact = await adminPool.query<{ source_conversation_id: string | null }>(
        'SELECT source_conversation_id FROM artifacts WHERE id = $1',
        [oldArtifactId],
      )
      expect(artifact.rows[0]!.source_conversation_id).toBeNull()
      const usage = await adminPool.query<{
        conversation_id: string | null
        input_tokens: string
      }>(
        `SELECT conversation_id, input_tokens FROM usage_events
         WHERE user_id = $1 AND model_name = $2 AND source = 'chat' ORDER BY created_at ASC LIMIT 1`,
        [userAId, okModelName],
      )
      expect(usage.rows[0]!.conversation_id).toBeNull()
      expect(usage.rows[0]!.input_tokens).toBe('10')

      const notification = await adminPool.query<{ link: Record<string, unknown> }>(
        'SELECT link FROM notifications WHERE id = $1',
        [oldNotificationId],
      )
      expect(notification.rows[0]!.link.conversation_id).toBeNull()

      const audits = await auditEvents(userAId, 'conversations_cleaned')
      expect(audits.length).toBe(1)
      expect(audits[0]!.category).toBe('助手')
      expect(JSON.stringify(audits[0]!.metadata)).toContain('"deleted_count":1')
      expect(JSON.stringify(audits[0]!.metadata)).toContain('"retention_days":90')

      const after = await inject('GET', '/v1/notifications?filter=all&limit=50', {
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(after, 200)
      const afterBody = after.json() as {
        items: Array<{ title: string; target_status: string }>
      }
      expect(afterBody.items.find((item) => item.title === '旧对话通知')?.target_status).toBe(
        'deleted',
      )

      const again = await inject('POST', '/v1/settings/cleanup', {
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(again, 200)
      expect(again.json()).toMatchObject({ deleted_count: 0 })
    })

    it('applies agent thinking level, context tier, history turns and bound prompt template', async () => {
      const reasoningModel = await createProviderAndModel('M4-08 推理模型', 'trial-reasoning', {
        supports_streaming: true,
        context_window: 8192,
        max_output_tokens: 256,
        supports_temperature: false,
        supports_reasoning: true,
        reasoning_levels: [
          { value: 'high', label: '高' },
          { value: 'low', label: '低' },
        ],
        context_tiers: [
          { value: '8k', label: '8K', tokens: 8192 },
          { value: 'tiny', label: '极小', tokens: 1 },
        ],
      })

      const prompt = await inject('POST', '/v1/resources', {
        payload: {
          type: 'prompt',
          name: `向导模板 ${stamp}`,
          content: '你是{{description}}专属向导，先给结论。',
        },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(prompt, 201)
      const promptId = (prompt.json() as { id: string }).id

      const trialAgentId = await createAgent(`模板试运行 ${stamp}`, {
        model_id: reasoningModel.id,
        description: '验收',
        system_prompt: '旧系统提示词不应出现',
        prompt_id: promptId,
        model_params: { thinking_level: 'high', context_tier: '8k' },
      })

      const trialResponse = await sseFetch(`/v1/agents/${trialAgentId}/trial`, tokenA, {
        payload: { message: '模板试运行' },
        idempotencyKey: `agent-wiring-trial-${stamp}`,
      })
      expect(trialResponse.status).toBe(200)
      await readSse(trialResponse)
      const trialUpstream = upstreamRequests.at(-1)!
      expect(trialUpstream.modelKey).toBe('trial-reasoning')
      expect(trialUpstream.body.reasoning_effort).toBe('high')
      const trialSystem = trialUpstream.messages
        .filter((message) => message.role === 'system')
        .map((message) => message.content)
        .join('\n\n')
      expect(trialSystem).toContain('你是验收专属向导，先给结论。')
      expect(trialSystem).not.toContain('旧系统提示词不应出现')

      const chatAgentId = await createAgent(`记忆智能体 ${stamp}`, {
        model_id: reasoningModel.id,
        history_turns: 2,
        model_params: { thinking_level: 'low', context_tier: '8k' },
      })
      let conversationId = ''
      for (let turn = 1; turn <= 4; turn += 1) {
        const response = await sseFetch('/v1/chat/stream', tokenA, {
          payload: {
            agent_id: chatAgentId,
            ...(conversationId ? { conversation_id: conversationId } : {}),
            content: `第${turn}轮问题`,
          },
          idempotencyKey: `agent-wiring-chat-${turn}-${stamp}`,
        })
        expect(response.status).toBe(200)
        const events = await readSse(response)
        conversationId = String(events[0]!.data.conversation_id)
        const upstream = upstreamRequests.at(-1)!
        expect(upstream.body.reasoning_effort).toBe('low')
        if (turn === 4) {
          const userContents = upstream.messages
            .filter((message) => message.role === 'user')
            .map((message) => message.content)
          expect(userContents).toEqual(['第2轮问题', '第3轮问题', '第4轮问题'])
          expect(userContents.join('\n')).not.toContain('第1轮问题')
        }
      }
      expect(conversationId).toBeTruthy()

      const tinyAgentId = await createAgent(`窄窗智能体 ${stamp}`, {
        model_id: reasoningModel.id,
        history_turns: 5,
        model_params: { context_tier: 'tiny' },
      })
      const firstTurn = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { agent_id: tinyAgentId, content: '窄窗前一句' },
        idempotencyKey: `agent-wiring-tiny-1-${stamp}`,
      })
      expect(firstTurn.status).toBe(200)
      const firstEvents = await readSse(firstTurn)
      const tinyConversationId = String(firstEvents[0]!.data.conversation_id)
      const secondTurn = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { conversation_id: tinyConversationId, content: '窄窗后一句' },
        idempotencyKey: `agent-wiring-tiny-2-${stamp}`,
      })
      expect(secondTurn.status).toBe(200)
      const secondEvents = await readSse(secondTurn)
      const secondUpstream = upstreamRequests.at(-1)!
      const secondUserContents = secondUpstream.messages
        .filter((message) => message.role === 'user')
        .map((message) => message.content)
      expect(secondUserContents).toEqual(['窄窗后一句'])
      expect(
        secondEvents.some(
          (event) =>
            event.event === 'run_step' && JSON.stringify(event.data).includes('context_trim'),
        ),
      ).toBe(true)
    })

    it('resolves bound prompt versions across trial, chat and retry, then falls back on disable or delete', async () => {
      const systemText = (messages: Array<{ role: string; content: string }>): string =>
        messages
          .filter((message) => message.role === 'system')
          .map((message) => message.content)
          .join('\n\n')
      const authHeaders = { authorization: `Bearer ${tokenA}` }
      const prompt = await inject('POST', '/v1/resources', {
        payload: {
          type: 'prompt',
          name: `版本解析模板 ${stamp}`,
          content: '版本一 {{description}}',
        },
        headers: authHeaders,
      })
      expectStatus(prompt, 201)
      const promptId = (prompt.json() as { id: string }).id
      expectStatus(
        await inject('PATCH', `/v1/resources/${promptId}`, {
          payload: { content: '版本二 {{description}}', expected_version: 1 },
          headers: authHeaders,
        }),
        200,
      )
      const agentId = await createAgent(`版本解析助手 ${stamp}`, {
        model_id: okModelId,
        description: '验收版本',
        system_prompt: '回退系统提示词',
        prompt_id: promptId,
      })

      const trialOne = await sseFetch(`/v1/agents/${agentId}/trial`, tokenA, {
        payload: { message: '试运行版本检查' },
        idempotencyKey: `prompt-version-trial-1-${stamp}`,
      })
      expect(trialOne.status).toBe(200)
      await readSse(trialOne)
      const trialOneSystem = systemText(upstreamRequests.at(-1)!.messages)
      expect(trialOneSystem).toContain('版本二 验收版本')
      expect(trialOneSystem).not.toContain('版本一')
      expect(trialOneSystem).not.toContain('回退系统提示词')

      expectStatus(
        await inject('PATCH', `/v1/resources/${promptId}`, {
          payload: { content: '版本三 {{description}}', expected_version: 2 },
          headers: authHeaders,
        }),
        200,
      )

      const chat = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { agent_id: agentId, content: '对话版本检查' },
        idempotencyKey: `prompt-version-chat-${stamp}`,
      })
      expect(chat.status).toBe(200)
      const chatEvents = await readSse(chat)
      const conversationId = String(chatEvents[0]!.data.conversation_id)
      const chatSystem = systemText(upstreamRequests.at(-1)!.messages)
      expect(chatSystem).toContain('版本二 验收版本')
      expect(chatSystem).not.toContain('版本三')

      const msgRes = await adminPool.query<{ id: string }>(
        `SELECT id FROM messages
         WHERE conversation_id = $1 AND user_id = $2 AND role = 'assistant'
         ORDER BY created_at DESC LIMIT 1`,
        [conversationId, userAId],
      )
      const assistantMessageId = msgRes.rows[0]!.id
      await adminPool.query(
        `UPDATE messages SET status = 'failed', content = '', finish_reason = NULL WHERE id = $1`,
        [assistantMessageId],
      )
      const retry = await sseFetch(
        `/v1/conversations/${conversationId}/messages/${assistantMessageId}/retry`,
        tokenA,
        { idempotencyKey: `prompt-version-retry-${stamp}` },
      )
      expect(retry.status).toBe(200)
      await readSse(retry)
      const retrySystem = systemText(upstreamRequests.at(-1)!.messages)
      expect(retrySystem).toContain('版本二 验收版本')
      expect(retrySystem).not.toContain('版本三')

      const upgrade = await inject('POST', `/v1/agents/${agentId}/prompt-upgrade`, {
        headers: authHeaders,
      })
      expectStatus(upgrade, 200)
      expect(upgrade.json()).toEqual({ from: 2, to: 3 })
      const trialTwo = await sseFetch(`/v1/agents/${agentId}/trial`, tokenA, {
        payload: { message: '升级后版本检查' },
        idempotencyKey: `prompt-version-trial-2-${stamp}`,
      })
      expect(trialTwo.status).toBe(200)
      await readSse(trialTwo)
      const trialTwoSystem = systemText(upstreamRequests.at(-1)!.messages)
      expect(trialTwoSystem).toContain('版本三 验收版本')
      expect(trialTwoSystem).not.toContain('版本二')

      expectStatus(
        await inject('PATCH', `/v1/resources/${promptId}`, {
          payload: { status: 'disabled', expected_version: 3 },
          headers: authHeaders,
        }),
        200,
      )
      const trialDisabled = await sseFetch(`/v1/agents/${agentId}/trial`, tokenA, {
        payload: { message: '停用回退检查' },
        idempotencyKey: `prompt-version-trial-disabled-${stamp}`,
      })
      expect(trialDisabled.status).toBe(200)
      await readSse(trialDisabled)
      const disabledSystem = systemText(upstreamRequests.at(-1)!.messages)
      expect(disabledSystem).toContain('回退系统提示词')
      expect(disabledSystem).not.toContain('版本三')

      expectStatus(
        await inject('PATCH', `/v1/resources/${promptId}`, {
          payload: { status: 'enabled', expected_version: 3 },
          headers: authHeaders,
        }),
        200,
      )
      expectStatus(
        await inject('DELETE', `/v1/resources/${promptId}`, { headers: authHeaders }),
        204,
      )
      const trialDeleted = await sseFetch(`/v1/agents/${agentId}/trial`, tokenA, {
        payload: { message: '删除回退检查' },
        idempotencyKey: `prompt-version-trial-deleted-${stamp}`,
      })
      expect(trialDeleted.status).toBe(200)
      await readSse(trialDeleted)
      const deletedSystem = systemText(upstreamRequests.at(-1)!.messages)
      expect(deletedSystem).toContain('回退系统提示词')
      const agentAfterDelete = (
        await inject('GET', `/v1/agents/${agentId}`, { headers: authHeaders })
      ).json() as { prompt_id: string | null; prompt_version: number | null }
      expect(agentAfterDelete).toMatchObject({ prompt_id: null, prompt_version: null })

      const legacyPrompt = await adminPool.query<{ id: string }>(
        `INSERT INTO resources (user_id, type, name, content)
         VALUES ($1, 'prompt', $2, '缺失历史版本 {{description}}') RETURNING id`,
        [userAId, `缺失历史版本 ${stamp}`],
      )
      const legacyAgentId = await createAgent(`缺失版本助手 ${stamp}`, {
        model_id: okModelId,
        description: '验收',
        system_prompt: '回退系统提示词',
        prompt_id: legacyPrompt.rows[0]!.id,
      })
      const beforeMissing = getPromptMetric('prompt_version_missing_total')
      const trialMissing = await sseFetch(`/v1/agents/${legacyAgentId}/trial`, tokenA, {
        payload: { message: '缺失历史检查' },
        idempotencyKey: `prompt-version-trial-missing-${stamp}`,
      })
      expect(trialMissing.status).toBe(200)
      await readSse(trialMissing)
      const missingSystem = systemText(upstreamRequests.at(-1)!.messages)
      expect(missingSystem).toContain('缺失历史版本 验收')
      expect(missingSystem).not.toContain('回退系统提示词')
      expect(getPromptMetric('prompt_version_missing_total')).toBe(beforeMissing + 1)
    })
  },
)
