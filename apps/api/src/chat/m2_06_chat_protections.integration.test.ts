import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import http from 'node:http'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createLogger } from '@agentstudio/platform'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'
import { OpenAICompatibleAdapter } from '../models/provider_adapter.js'
import {
  OutboundRequestError,
  type OutboundStreamResponse,
  type OutboundStreamTransport,
} from '../models/outbound_url.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'
const UPSTREAM_KEY = 'sk-m206-upstream-secret-key-abcdef1234567890'
const RAW_OUTPUT_KEY = 'sk-m206leakedkey1234567890abcdef'
const SENSITIVE_INPUT_PHONE = '13800138000'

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

interface SseEvent {
  event: string
  data: Record<string, unknown>
}

interface JsonResponse<T = Record<string, unknown>> {
  status: number
  headers: Headers
  text: string
  json: T
  events: SseEvent[]
}

interface BudgetView {
  monthly_token_budget: number
  used_tokens: number
  hard_limit: boolean
  ratio: number
  status: string
  remaining_tokens: number | null
}

interface UsageSummaryView {
  totals: {
    calls: number
    input_tokens: number
    output_tokens: number
    cost_estimate: number
    estimated_calls: number
  }
  by_model: Array<Record<string, unknown>>
  by_day: Array<Record<string, unknown>>
  budget: BudgetView
}

interface SettingsView {
  theme: string
  default_model_id: string | null
  global_instructions: string
  memory_enabled: boolean
  sensitive_filter_enabled: boolean
  auto_cleanup_enabled: boolean
  auto_cleanup_days: number
  monthly_token_budget: number
  budget_hard_limit: boolean
  audit_retention_days: number
  version: number
  updated_at: string
}

interface NotificationView {
  id: string
  type: string
  title: string
  body: string | null
  read_at: string | null
  link: Record<string, unknown> | null
  created_at: string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function writeSse(res: http.ServerResponse, payload: unknown): void {
  if (!res.destroyed) res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function streamSseChunks(
  res: http.ServerResponse,
  chunks: Array<{ delayMs: number; payload: unknown }>,
): void {
  let index = 0
  let timer: NodeJS.Timeout | undefined
  const next = () => {
    if (res.destroyed) return
    const item = chunks[index]
    index += 1
    if (!item) {
      res.end('data: [DONE]\n\n')
      return
    }
    timer = setTimeout(() => {
      if (res.destroyed) return
      writeSse(res, item.payload)
      next()
    }, item.delayMs)
  }
  res.on('close', () => {
    if (timer) clearTimeout(timer)
  })
  next()
}

function sseStart(res: http.ServerResponse): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
  })
  res.flushHeaders()
}

function parseSse(raw: string): SseEvent[] {
  const events: SseEvent[] = []
  for (const block of raw.split('\n\n')) {
    let eventName = 'message'
    const dataLines: string[] = []
    for (const rawLine of block.split('\n')) {
      const line = rawLine.replace(/\r$/, '')
      if (line.startsWith('event:')) eventName = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''))
    }
    if (dataLines.length > 0) {
      events.push({
        event: eventName,
        data: JSON.parse(dataLines.join('\n')) as Record<string, unknown>,
      })
    }
  }
  return events
}

function headerFrom(headers: Headers, name: string): string {
  return headers.get(name) ?? ''
}

function todayInShanghai(): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const map = new Map(parts.map((part) => [part.type, part.value]))
  return `${map.get('year')}-${map.get('month')}-${map.get('day')}`
}

function expectStatus(res: { status: number; text?: string }, status: number): void {
  if (res.status !== status) {
    throw new Error(`expected ${status}, got ${res.status}: ${res.text ?? ''}`)
  }
}

function cookieToken(res: InjectResult): string {
  const value = res.headers['set-cookie']
  const header = Array.isArray(value) ? value.join('; ') : (value ?? '')
  const match = /refresh_token=([^;]+)/.exec(header)
  if (!match?.[1]) throw new Error('refresh token cookie missing')
  return decodeURIComponent(match[1])
}

describe.skipIf(!enabled)(
  'M2-06 budget, privacy filter, no-model blocking, rate limiting, settings and notifications',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = Date.now().toString(36)
    const ipBase = Math.floor(Math.random() * 80) + 100
    const emails: string[] = []
    const ips: string[] = []
    const refreshTokens: string[] = []
    const userIds: string[] = []
    const logLines: string[] = []
    const upstreamRequests: Array<{
      modelKey: string
      messages: Array<{ role: string; content: string }>
    }> = []
    let seq = 0
    let runtime: ApiRuntime
    let instance: TestInstance
    let adminPool: pg.Pool
    let redis: Redis
    let baseUrl = ''
    let upstreamServer: http.Server
    let upstreamPort = 0
    let rulesDir = ''
    let rulesPath = ''
    let tokenA = ''
    let tokenB = ''
    let tokenNoModel = ''
    let tokenRate = ''
    let userAId = ''
    let userBId = ''
    let userNoModelId = ''
    let userRateId = ''
    let okModelA = { id: '', name: '' }
    let outputModelA = { id: '', name: '' }
    let nonChatModelB = ''
    let okModelB = { id: '', name: '' }
    let okModelRate = { id: '', name: '' }
    let dangerNotificationId = ''

    const nextEmail = (tag: string): string => {
      seq += 1
      const email = `m206_${tag}_${stamp}_${seq}@example.test`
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

    const request = async <T = Record<string, unknown>>(
      method: 'GET' | 'POST' | 'PATCH',
      requestPath: string,
      token: string | null,
      payload?: unknown,
      headers: Record<string, string> = {},
    ): Promise<JsonResponse<T>> => {
      const requestHeaders: Record<string, string> = { ...headers }
      if (token) requestHeaders.authorization = `Bearer ${token}`
      if (payload !== undefined) requestHeaders['content-type'] = 'application/json'
      const init: RequestInit = { method, headers: requestHeaders }
      if (payload !== undefined) {
        if (method === 'GET') throw new Error('GET request cannot have a body')
        init.body = JSON.stringify(payload)
      }
      const res = await fetch(`${baseUrl}${requestPath}`, init)
      const text = await res.text()
      let json: unknown = null
      try {
        json = text.length > 0 ? JSON.parse(text) : null
      } catch {
        json = null
      }
      const isSse = (res.headers.get('content-type') ?? '').includes('text/event-stream')
      return {
        status: res.status,
        headers: res.headers,
        text,
        json: json as T,
        events: isSse ? parseSse(text) : [],
      }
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
                  for await (const chunk of res) {
                    yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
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

    const handleUpstream = async (
      req: http.IncomingMessage,
      res: http.ServerResponse,
      bodyText: string,
    ): Promise<void> => {
      if (!(req.url ?? '').endsWith('/chat/completions')) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      let body: { model?: string; messages?: Array<{ role: string; content: string }> }
      try {
        body = JSON.parse(bodyText) as typeof body
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      const modelKey = String(body.model ?? '')
      upstreamRequests.push({ modelKey, messages: body.messages ?? [] })
      if (req.headers.authorization !== `Bearer ${UPSTREAM_KEY}`) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'invalid upstream key' } }))
        return
      }
      if (modelKey === 'm206-ok') {
        sseStart(res)
        streamSseChunks(res, [
          { delayMs: 2, payload: { choices: [{ delta: { content: '正常' } }] } },
          { delayMs: 2, payload: { choices: [{ delta: { content: '回复' } }] } },
          { delayMs: 1, payload: { choices: [{ delta: {}, finish_reason: 'stop' }] } },
          {
            delayMs: 1,
            payload: { choices: [], usage: { prompt_tokens: 12, completion_tokens: 4 } },
          },
        ])
        return
      }
      if (modelKey === 'm206-output-sensitive') {
        sseStart(res)
        streamSseChunks(res, [
          { delayMs: 2, payload: { choices: [{ delta: { content: '开场白 ' } }] } },
          { delayMs: 2, payload: { choices: [{ delta: { content: RAW_OUTPUT_KEY } }] } },
          { delayMs: 2, payload: { choices: [{ delta: { content: ' 后续不应展示' } }] } },
          { delayMs: 1, payload: { choices: [{ delta: {}, finish_reason: 'stop' }] } },
          {
            delayMs: 1,
            payload: { choices: [], usage: { prompt_tokens: 15, completion_tokens: 9 } },
          },
        ])
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{}')
    }

    const createProvider = async (
      token: string,
      vendor: 'deepseek' | 'qwen',
    ): Promise<{ id: string; name: string }> => {
      const res = await request<{ id: string; name: string }>('POST', '/v1/providers', token, {
        vendor_option: vendor,
        api_key: UPSTREAM_KEY,
        verify: false,
      })
      expectStatus(res, 201)
      await adminPool.query(
        `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
        [res.json.id],
      )
      return res.json
    }

    const createChatModel = async (
      token: string,
      providerId: string,
      name: string,
      modelKey: string,
    ): Promise<{ id: string; name: string }> => {
      const res = await request<{ id: string; name: string }>('POST', '/v1/models', token, {
        name,
        provider_id: providerId,
        model_key: modelKey,
        type: 'chat',
        capabilities: { supports_streaming: true, context_window: 64000 },
      })
      expectStatus(res, 201)
      return res.json
    }

    const createEmbeddingModel = async (
      token: string,
      providerId: string,
      name: string,
    ): Promise<{ id: string; name: string }> => {
      const res = await request<{ id: string; name: string }>('POST', '/v1/models', token, {
        name,
        provider_id: providerId,
        model_key: 'text-embedding-3-small',
        type: 'embedding',
        embedding_dim: 1536,
      })
      expectStatus(res, 201)
      return res.json
    }

    const chat = (
      token: string,
      modelId: string | null,
      content: string,
      idempotencyKey: string,
    ): Promise<JsonResponse<ErrorBody | Record<string, unknown>>> =>
      request(
        'POST',
        '/v1/chat/stream',
        token,
        modelId === null ? { content } : { model_id: modelId, content },
        { 'idempotency-key': idempotencyKey },
      )

    const expectStreamCompleted = (res: JsonResponse<unknown>): void => {
      expectStatus(res, 200)
      expect(headerFrom(res.headers, 'content-type')).toContain('text/event-stream')
      const names = res.events.map((event) => event.event)
      expect(names[0]).toBe('meta')
      expect(names).toContain('usage')
      expect(names[names.length - 1]).toBe('done')
      expect(names).not.toContain('error')
    }

    const dbCount = async (
      table: 'conversations' | 'messages' | 'usage_events' | 'notifications',
      userId: string,
    ): Promise<number> => {
      const res = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM ${table} WHERE user_id = $1`,
        [userId],
      )
      return res.rows[0]?.total ?? 0
    }

    const auditRows = async (
      userId: string,
      action: string,
    ): Promise<
      Array<{ action: string; result: string; metadata: Record<string, unknown> | null }>
    > => {
      const res = await adminPool.query<{
        action: string
        result: string
        metadata: Record<string, unknown> | null
      }>(
        `SELECT action, result, metadata FROM audit_logs
          WHERE user_id = $1 AND action = $2 ORDER BY ts ASC, id ASC`,
        [userId, action],
      )
      return res.rows
    }

    beforeAll(async () => {
      rulesDir = await mkdtemp(path.join(tmpdir(), 'm206-app-rules-'))
      rulesPath = path.join(rulesDir, 'rules.json')
      await writeFile(rulesPath, JSON.stringify({ version: 'it-v1', custom_terms: ['绝密项目'] }))
      const initialTime = new Date('2026-12-22T00:00:00.000Z')
      await utimes(rulesPath, initialTime, initialTime)

      upstreamServer = http.createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer | string) => {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
        })
        req.on('end', () => {
          void handleUpstream(req, res, Buffer.concat(chunks).toString('utf8'))
        })
      })
      await new Promise<void>((resolve, reject) => {
        upstreamServer.once('error', reject)
        upstreamServer.listen(0, '127.0.0.1', () => resolve())
      })
      upstreamPort = (upstreamServer.address() as AddressInfo).port
      const adapter = new OpenAICompatibleAdapter(undefined, localStreamTransport())
      const captureLogger = createLogger({
        service: 'agentstudio-api',
        env: 'test',
        level: 'info',
        destination: {
          write(message: string) {
            logLines.push(message)
          },
        },
      })
      runtime = await createApp({
        mailProvider: capture,
        logger: captureLogger,
        chat: {
          adapter,
          streamTimeouts: { connectMs: 800, firstTokenMs: 800, idleMs: 1500, totalMs: 5000 },
          retryDelayMs: 5,
          heartbeatMs: 50,
          sensitiveRulesPath: rulesPath,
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
      adminPool = new Pool({ connectionString: adminUrl, max: 8 })
      redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })

      const a = await login(nextEmail('a'), nextIp())
      const b = await login(nextEmail('b'), nextIp())
      const noModel = await login(nextEmail('nomodel'), nextIp())
      const rate = await login(nextEmail('rate'), nextIp())
      tokenA = a.accessToken
      userAId = a.userId
      tokenB = b.accessToken
      userBId = b.userId
      tokenNoModel = noModel.accessToken
      userNoModelId = noModel.userId
      tokenRate = rate.accessToken
      userRateId = rate.userId

      const providerA = await createProvider(tokenA, 'deepseek')
      okModelA = await createChatModel(tokenA, providerA.id, 'M2-06 正常对话模型', 'm206-ok')
      outputModelA = await createChatModel(
        tokenA,
        providerA.id,
        'M2-06 敏感输出模型',
        'm206-output-sensitive',
      )

      const providerB = await createProvider(tokenB, 'qwen')
      okModelB = await createChatModel(tokenB, providerB.id, 'M2-06 预算模型', 'm206-ok')
      const embeddingB = await createEmbeddingModel(tokenB, providerB.id, 'M2-06 嵌入模型')
      nonChatModelB = embeddingB.id

      const providerRate = await createProvider(tokenRate, 'deepseek')
      okModelRate = await createChatModel(tokenRate, providerRate.id, 'M2-06 限流模型', 'm206-ok')
    }, 60_000)

    afterAll(async () => {
      if (adminPool && userIds.length > 0) {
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
          const idemKeys = await redis.keys(`chat:idem:${userId}:*`).catch(() => [] as string[])
          if (idemKeys.length > 0) await redis.del(...idemKeys).catch(() => undefined)
          await redis.del(`chat:rl:${userId}`).catch(() => undefined)
        }
        for (const token of refreshTokens) {
          await redis.del(`auth:refresh:used:${sha256Hex(token)}`).catch(() => undefined)
        }
      }
      await redis?.quit().catch(() => undefined)
      await adminPool?.end().catch(() => undefined)
      upstreamServer?.closeAllConnections?.()
      if (upstreamServer) {
        await new Promise<void>((resolve) => upstreamServer.close(() => resolve()))
      }
      await runtime?.close().catch(() => undefined)
      if (rulesDir) await rm(rulesDir, { recursive: true, force: true }).catch(() => undefined)
    })

    const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex')

    it('blocks sends before creating a conversation when no model is available', async () => {
      const res = await chat(tokenNoModel, null, '你好', `nomodel-${stamp}`)
      expectStatus(res, 503)
      const error = res.json as ErrorBody
      expect(error.error.code).toBe('MODEL_UNAVAILABLE')
      expect(error.error.message).toBe('当前模型不可用，请启用模型或更换其他模型。')
      expect(error.error.details).toMatchObject({
        reason: 'no_available_chat_model',
        action: { label: '去配置模型服务', route: '/models' },
      })
      expect(await dbCount('conversations', userNoModelId)).toBe(0)
      expect(await dbCount('messages', userNoModelId)).toBe(0)
      expect(await dbCount('usage_events', userNoModelId)).toBe(0)
    })

    it('blocks sensitive input without model calls, audits only categories, and supports toggling + hot reload rules', async () => {
      const conversationsBefore = await dbCount('conversations', userAId)
      const upstreamBefore = upstreamRequests.length
      const blocked = await chat(
        tokenA,
        okModelA.id,
        `请联系 ${SENSITIVE_INPUT_PHONE}`,
        `sensitive-input-${stamp}`,
      )
      expectStatus(blocked, 400)
      const error = blocked.json as ErrorBody
      expect(error.error.code).toBe('SENSITIVE_CONTENT_BLOCKED')
      expect(error.error.message).toBe(
        '发送前隐私保护已拦截：输入或附件中可能包含敏感信息，请修改后再发送，或到「系统设置」关闭该保护。',
      )
      expect(error.error.details).toMatchObject({
        hit_categories: ['phone'],
        rule_version: 'it-v1',
      })
      expect(await dbCount('conversations', userAId)).toBe(conversationsBefore)
      expect(upstreamRequests.length).toBe(upstreamBefore)
      const inputAudits = await auditRows(userAId, 'sensitive_input_blocked')
      expect(inputAudits.length).toBe(1)
      expect(inputAudits[0]).toMatchObject({
        result: 'blocked',
        metadata: {
          hit_categories: ['phone'],
          hit_category: 'phone',
          rule_version: 'it-v1',
          surface: 'input',
        },
      })
      expect(JSON.stringify(inputAudits[0]?.metadata)).not.toContain(SENSITIVE_INPUT_PHONE)

      const disable = await request<SettingsView>('PATCH', '/v1/settings', tokenA, {
        sensitive_filter_enabled: false,
      })
      expectStatus(disable, 200)
      expect(disable.json.sensitive_filter_enabled).toBe(false)
      const disabledAudits = await auditRows(userAId, 'sensitive_filter_disabled')
      expect(disabledAudits.length).toBe(1)
      expect(disabledAudits[0]?.metadata).toMatchObject({
        sensitive_filter_enabled: false,
        surface: 'input_attachment_output',
      })
      const passed = await chat(
        tokenA,
        okModelA.id,
        `请联系 ${SENSITIVE_INPUT_PHONE}`,
        `sensitive-input-off-${stamp}`,
      )
      expectStreamCompleted(passed)
      expect(upstreamRequests.length).toBe(upstreamBefore + 1)

      const enable = await request<SettingsView>('PATCH', '/v1/settings', tokenA, {
        sensitive_filter_enabled: true,
      })
      expectStatus(enable, 200)
      expect(enable.json.sensitive_filter_enabled).toBe(true)
      expect((await auditRows(userAId, 'sensitive_filter_enabled')).length).toBe(1)

      const customBlocked = await chat(
        tokenA,
        okModelA.id,
        '这是绝密项目资料，不能发送',
        `sensitive-custom-v1-${stamp}`,
      )
      expectStatus(customBlocked, 400)
      const customError = customBlocked.json as ErrorBody
      expect(customError.error.code).toBe('SENSITIVE_CONTENT_BLOCKED')
      expect(customError.error.details).toMatchObject({
        hit_categories: ['custom'],
        rule_version: 'it-v1',
      })

      await writeFile(rulesPath, JSON.stringify({ version: 'it-v2', custom_terms: ['新敏感词'] }))
      const updatedTime = new Date('2026-12-22T00:00:20.000Z')
      await utimes(rulesPath, updatedTime, updatedTime)

      const v2Blocked = await chat(
        tokenA,
        okModelA.id,
        '这里包含新敏感词',
        `sensitive-custom-v2-${stamp}`,
      )
      expectStatus(v2Blocked, 400)
      expect((v2Blocked.json as ErrorBody).error.details).toMatchObject({
        hit_categories: ['custom'],
        rule_version: 'it-v2',
      })
      const oldTermNowPasses = await chat(
        tokenA,
        okModelA.id,
        '这是绝密项目资料，现在可以发送',
        `sensitive-custom-old-${stamp}`,
      )
      expectStreamCompleted(oldTermNowPasses)
    })

    it('truncates and replaces sensitive model output, persists only safe text and audits only categories', async () => {
      const res = await chat(tokenA, outputModelA.id, '请输出测试内容', `output-sensitive-${stamp}`)
      expectStreamCompleted(res)
      const deltaText = res.events
        .filter((event) => event.event === 'delta')
        .map((event) => String(event.data.text))
        .join('')
      expect(deltaText).toBe('开场白 〔内容因包含敏感信息已被隐藏〕')
      expect(deltaText).not.toContain('sk-')
      expect(deltaText).not.toContain('m206leakedkey')
      expect(deltaText).not.toContain('后续不应展示')
      const done = res.events[res.events.length - 1]!
      expect(done.data.finish_reason).toBe('stop')
      const meta = res.events[0]!.data
      const conversationId = String(meta.conversation_id)
      const messageId = String(meta.message_id)
      const dbMessage = await adminPool.query<{ content: string; status: string }>(
        'SELECT content, status FROM messages WHERE id = $1',
        [messageId],
      )
      expect(dbMessage.rows[0]).toEqual({ content: deltaText, status: 'complete' })
      const usageEvents = await adminPool.query<{
        input_tokens: string
        output_tokens: string
        usage_estimated: boolean
      }>(
        `SELECT input_tokens, output_tokens, usage_estimated FROM usage_events
          WHERE user_id = $1 AND conversation_id = $2`,
        [userAId, conversationId],
      )
      expect(usageEvents.rows).toHaveLength(1)
      expect(Number(usageEvents.rows[0]!.input_tokens)).toBeGreaterThan(0)
      expect(Number(usageEvents.rows[0]!.output_tokens)).toBeGreaterThan(0)
      expect(usageEvents.rows[0]!.usage_estimated).toBe(true)
      const audits = await auditRows(userAId, 'sensitive_output_redacted')
      expect(audits.length).toBe(1)
      expect(audits[0]).toMatchObject({
        result: 'blocked',
        metadata: {
          hit_categories: ['api_key'],
          hit_category: 'api_key',
          rule_version: 'it-v2',
          surface: 'output',
        },
      })
      expect(JSON.stringify(audits[0]?.metadata)).not.toContain('sk-m206')
      expect(logLines.join('\n')).not.toContain('m206leakedkey')
      const savedAuditText = await adminPool.query<{ text: string }>(
        `SELECT COALESCE(string_agg(COALESCE(metadata::text, ''), ' '), '') AS text
           FROM audit_logs WHERE user_id = $1`,
        [userAId],
      )
      expect(savedAuditText.rows[0]?.text).not.toContain('m206leakedkey')
    })

    it('validates settings, enforces budget warning and hard limit, then allows soft limit and raised budget', async () => {
      const initial = await request<SettingsView>('GET', '/v1/settings', tokenB)
      expectStatus(initial, 200)
      expect(initial.json).toMatchObject({
        theme: 'light',
        monthly_token_budget: 0,
        budget_hard_limit: false,
        sensitive_filter_enabled: true,
        version: 1,
      })
      expect(Number.isFinite(new Date(initial.json.updated_at).getTime())).toBe(true)

      const noConfirm = await request<ErrorBody>('PATCH', '/v1/settings', tokenB, {
        monthly_token_budget: 100,
      })
      expectStatus(noConfirm, 400)
      expect(noConfirm.json.error.code).toBe('CONFIRMATION_REQUIRED')
      expect(JSON.stringify(noConfirm.json.error.details)).toContain('"field":"confirm"')

      const budgetSet = await request<SettingsView>(
        'PATCH',
        '/v1/settings',
        tokenB,
        {
          monthly_token_budget: 100,
          confirm: true,
        },
        { 'if-match': 'W/"1"' },
      )
      expectStatus(budgetSet, 200)
      expect(budgetSet.json).toMatchObject({
        monthly_token_budget: 100,
        budget_hard_limit: true,
        version: 2,
      })
      const budgetAudits = await auditRows(userBId, 'budget_updated')
      expect(budgetAudits.length).toBe(1)
      expect(budgetAudits[0]?.metadata).toMatchObject({
        monthly_token_budget: 100,
        budget_hard_limit: true,
        hard_limit_disabled: false,
        previous_monthly_token_budget: 0,
        previous_budget_hard_limit: false,
      })

      const stale = await request<ErrorBody>(
        'PATCH',
        '/v1/settings',
        tokenB,
        {
          theme: 'dark',
        },
        { 'if-match': '"1"' },
      )
      expectStatus(stale, 409)
      expect(stale.json.error.code).toBe('CONFLICT')
      expect(stale.json.error.details).toMatchObject({ field: 'version', current_version: 2 })

      const theme = await request<SettingsView>('PATCH', '/v1/settings', tokenB, {
        theme: 'dark',
      })
      expectStatus(theme, 200)
      expect(theme.json.theme).toBe('dark')
      expect(theme.json.version).toBe(3)
      expect((await auditRows(userBId, 'settings_updated'))[0]?.metadata).toEqual({
        changed_fields: ['theme'],
      })

      const crossUserModel = await request<ErrorBody>('PATCH', '/v1/settings', tokenB, {
        default_model_id: okModelA.id,
      })
      expectStatus(crossUserModel, 404)
      expect(crossUserModel.json.error.code).toBe('NOT_FOUND')
      const nonChat = await request<ErrorBody>('PATCH', '/v1/settings', tokenB, {
        default_model_id: nonChatModelB,
      })
      expectStatus(nonChat, 400)
      expect(nonChat.json.error.code).toBe('VALIDATION_ERROR')
      expect(JSON.stringify(nonChat.json.error.details)).toContain('"reason":"not_chat"')
      const defaultModel = await request<SettingsView>('PATCH', '/v1/settings', tokenB, {
        default_model_id: okModelB.id,
      })
      expectStatus(defaultModel, 200)
      expect(defaultModel.json.default_model_id).toBe(okModelB.id)
      expect(defaultModel.json.version).toBe(4)
      const zeroHard = await request<ErrorBody>('PATCH', '/v1/settings', tokenB, {
        monthly_token_budget: 0,
        budget_hard_limit: true,
        confirm: true,
      })
      expectStatus(zeroHard, 400)
      expect(JSON.stringify(zeroHard.json.error.details)).toContain('"reason":"budget_required"')

      for (let index = 1; index <= 5; index += 1) {
        const res = await chat(
          tokenB,
          okModelB.id,
          `预算测试 ${index}`,
          `budget-warning-${index}-${stamp}`,
        )
        expectStreamCompleted(res)
      }
      const summary = await request<UsageSummaryView>(
        'GET',
        '/v1/usage/summary?range=month',
        tokenB,
      )
      expectStatus(summary, 200)
      expect(summary.json.totals).toEqual({
        calls: 5,
        input_tokens: 60,
        output_tokens: 20,
        cost_estimate: 0,
        estimated_calls: 0,
      })
      expect(summary.json.budget).toEqual({
        monthly_token_budget: 100,
        used_tokens: 80,
        hard_limit: true,
        ratio: 0.8,
        status: 'warning',
        remaining_tokens: 20,
      })
      expect(summary.json.by_model[0]).toMatchObject({
        model_name: okModelB.name,
        calls: 5,
        input_tokens: 60,
        output_tokens: 20,
      })
      expect(summary.json.by_day[0]).toMatchObject({
        date: todayInShanghai(),
        calls: 5,
        input_tokens: 60,
        output_tokens: 20,
      })
      const filtered = await request<UsageSummaryView>(
        'GET',
        `/v1/usage/summary?range=30d&source=chat&model=${encodeURIComponent(okModelB.name)}`,
        tokenB,
      )
      expectStatus(filtered, 200)
      expect(filtered.json.totals.calls).toBe(5)
      expect(filtered.json.budget.status).toBe('warning')
      const badRange = await request<ErrorBody>('GET', '/v1/usage/summary?range=year', tokenB)
      expectStatus(badRange, 400)
      expect(badRange.json.error.code).toBe('VALIDATION_ERROR')

      expect(
        (await request<{ count: number }>('GET', '/v1/notifications/unread-count', tokenB)).json,
      ).toEqual({
        count: 1,
      })
      const warnings = await request<{ items: NotificationView[] }>(
        'GET',
        '/v1/notifications?filter=warning',
        tokenB,
      )
      expect(warnings.json.items).toHaveLength(1)
      expect(warnings.json.items[0]).toMatchObject({
        type: 'warning',
        title: '已接近本月预算（达到 80%）',
        link: { view: 'usage' },
        read_at: null,
      })

      const sixth = await chat(tokenB, okModelB.id, '预算测试 6', `budget-warning-6-${stamp}`)
      expectStreamCompleted(sixth)
      const summary96 = await request<UsageSummaryView>(
        'GET',
        '/v1/usage/summary?range=month',
        tokenB,
      )
      expect(summary96.json.budget.used_tokens).toBe(96)
      expect(
        (
          await request<{ items: NotificationView[] }>(
            'GET',
            '/v1/notifications?filter=warning',
            tokenB,
          )
        ).json.items,
      ).toHaveLength(1)

      const seventh = await chat(tokenB, okModelB.id, '预算测试 7', `budget-danger-7-${stamp}`)
      expectStreamCompleted(seventh)
      const summary112 = await request<UsageSummaryView>(
        'GET',
        '/v1/usage/summary?range=month',
        tokenB,
      )
      expect(summary112.json.budget).toEqual({
        monthly_token_budget: 100,
        used_tokens: 112,
        hard_limit: true,
        ratio: 1.12,
        status: 'exceeded_hard',
        remaining_tokens: 0,
      })
      expect(
        (await request<{ count: number }>('GET', '/v1/notifications/unread-count', tokenB)).json,
      ).toEqual({
        count: 2,
      })
      const dangers = await request<{ items: NotificationView[] }>(
        'GET',
        '/v1/notifications?filter=danger',
        tokenB,
      )
      expect(dangers.json.items).toHaveLength(1)
      dangerNotificationId = dangers.json.items[0]!.id
      expect(dangers.json.items[0]).toMatchObject({
        type: 'danger',
        title: '已达到本月预算上限',
        body: '新的模型调用已暂停。可提高预算、关闭预算硬限制或更换模型。',
        link: { view: 'usage' },
      })

      const convBefore = await dbCount('conversations', userBId)
      const msgBefore = await dbCount('messages', userBId)
      const usageBefore = await dbCount('usage_events', userBId)
      const blocked = await chat(tokenB, okModelB.id, '预算已满', `budget-blocked-${stamp}`)
      expectStatus(blocked, 429)
      const quotaError = blocked.json as ErrorBody
      expect(quotaError.error.code).toBe('QUOTA_EXCEEDED')
      expect(quotaError.error.message).toBe(
        '本月 Token 预算已用完，新的模型调用已暂停。可提高预算、关闭预算硬限制或更换模型。',
      )
      expect(quotaError.error.details).toMatchObject({
        reason: 'budget_exhausted',
        budget: {
          monthly_token_budget: 100,
          used_tokens: 112,
          hard_limit: true,
          status: 'exceeded_hard',
        },
      })
      expect(await dbCount('conversations', userBId)).toBe(convBefore)
      expect(await dbCount('messages', userBId)).toBe(msgBefore)
      expect(await dbCount('usage_events', userBId)).toBe(usageBefore)
      const quotaAudits = await auditRows(userBId, 'chat_blocked_quota')
      expect(quotaAudits.at(-1)?.metadata).toMatchObject({
        monthly_token_budget: 100,
        used_tokens: 112,
        hard_limit: true,
      })

      const softNoConfirm = await request<ErrorBody>('PATCH', '/v1/settings', tokenB, {
        budget_hard_limit: false,
      })
      expectStatus(softNoConfirm, 400)
      expect(softNoConfirm.json.error.code).toBe('CONFIRMATION_REQUIRED')
      const softDisable = await request<SettingsView>('PATCH', '/v1/settings', tokenB, {
        budget_hard_limit: false,
        confirm: true,
      })
      expectStatus(softDisable, 200)
      expect(softDisable.json).toMatchObject({
        monthly_token_budget: 100,
        budget_hard_limit: false,
      })
      const latestBudgetAudit = (await auditRows(userBId, 'budget_updated')).at(-1)
      expect(latestBudgetAudit?.metadata).toMatchObject({
        budget_hard_limit: false,
        hard_limit_disabled: true,
      })
      const softCall = await chat(tokenB, okModelB.id, '软限制允许', `budget-soft-${stamp}`)
      expectStreamCompleted(softCall)
      const softSummary = await request<UsageSummaryView>(
        'GET',
        '/v1/usage/summary?range=month',
        tokenB,
      )
      expect(softSummary.json.budget).toMatchObject({
        used_tokens: 128,
        hard_limit: false,
        status: 'exceeded_soft',
        remaining_tokens: 0,
      })
      expect(await dbCount('notifications', userBId)).toBe(2)

      const raise = await request<SettingsView>('PATCH', '/v1/settings', tokenB, {
        monthly_token_budget: 1000,
        budget_hard_limit: true,
        confirm: true,
      })
      expectStatus(raise, 200)
      expect(raise.json).toMatchObject({ monthly_token_budget: 1000, budget_hard_limit: true })
      const latestRaiseAudit = (await auditRows(userBId, 'budget_updated')).at(-1)
      expect(latestRaiseAudit?.metadata).toMatchObject({
        monthly_token_budget: 1000,
        budget_hard_limit: true,
        hard_limit_disabled: false,
      })
      const raisedCall = await chat(tokenB, okModelB.id, '提额后立即调用', `budget-raised-${stamp}`)
      expectStreamCompleted(raisedCall)
      const raisedSummary = await request<UsageSummaryView>(
        'GET',
        '/v1/usage/summary?range=month',
        tokenB,
      )
      expect(raisedSummary.json.totals.calls).toBe(9)
      expect(raisedSummary.json.budget).toEqual({
        monthly_token_budget: 1000,
        used_tokens: 144,
        hard_limit: true,
        ratio: 0.144,
        status: 'normal',
        remaining_tokens: 856,
      })

      const page1 = await request<{ items: NotificationView[]; next_cursor: string | null }>(
        'GET',
        '/v1/notifications?limit=1',
        tokenB,
      )
      expect(page1.json.items).toHaveLength(1)
      expect(page1.json.next_cursor).toBeTruthy()
      const page2 = await request<{ items: NotificationView[]; next_cursor: string | null }>(
        'GET',
        `/v1/notifications?limit=1&cursor=${encodeURIComponent(page1.json.next_cursor!)}`,
        tokenB,
      )
      expect(page2.json.items).toHaveLength(1)
      expect(page2.json.next_cursor).toBeNull()
      expect(page2.json.items[0]!.id).not.toBe(page1.json.items[0]!.id)

      const crossRead = await request<ErrorBody>(
        'POST',
        `/v1/notifications/${dangerNotificationId}/read`,
        tokenA,
      )
      expectStatus(crossRead, 404)
      expect(crossRead.json.error.code).toBe('NOT_FOUND')
      const read = await request('POST', `/v1/notifications/${dangerNotificationId}/read`, tokenB)
      expectStatus(read, 204)
      const readAgain = await request(
        'POST',
        `/v1/notifications/${dangerNotificationId}/read`,
        tokenB,
      )
      expectStatus(readAgain, 204)
      expect(
        (await request<{ count: number }>('GET', '/v1/notifications/unread-count', tokenB)).json,
      ).toEqual({
        count: 1,
      })
      const unread = await request<{ items: NotificationView[] }>(
        'GET',
        '/v1/notifications?filter=unread',
        tokenB,
      )
      expect(unread.json.items).toHaveLength(1)
      expect(unread.json.items[0]!.type).toBe('warning')
      expectStatus(await request('POST', '/v1/notifications/read-all', tokenB), 204)
      expect(
        (await request<{ count: number }>('GET', '/v1/notifications/unread-count', tokenB)).json,
      ).toEqual({
        count: 0,
      })
      expect(
        (
          await request<{ items: NotificationView[] }>(
            'GET',
            '/v1/notifications?filter=unread',
            tokenB,
          )
        ).json.items,
      ).toHaveLength(0)

      const beforeReset = await request<SettingsView>('GET', '/v1/settings', tokenB)
      const reset = await request<SettingsView>('POST', '/v1/settings/reset', tokenB)
      expectStatus(reset, 200)
      expect(reset.json).toMatchObject({
        theme: 'light',
        default_model_id: okModelB.id,
        global_instructions: '默认使用中文，先给结论再给依据；输出计划时列出负责人和截止时间。',
        memory_enabled: true,
        sensitive_filter_enabled: true,
        auto_cleanup_enabled: false,
        auto_cleanup_days: 180,
        monthly_token_budget: 1000,
        budget_hard_limit: true,
        version: beforeReset.json.version + 1,
      })
      const resetAudit = (await auditRows(userBId, 'settings_reset')).at(-1)
      expect(resetAudit?.metadata).toMatchObject({
        changed_fields: ['theme'],
        memories_deleted: 0,
      })
    })

    it('rate limits a user after 30 chat requests per minute with Retry-After without affecting others', async () => {
      for (let index = 1; index <= 30; index += 1) {
        const res = await chat(
          tokenRate,
          okModelRate.id,
          `限流测试 ${index}`,
          `rate-${index}-${stamp}`,
        )
        expectStreamCompleted(res)
      }
      const limited = await chat(tokenRate, okModelRate.id, '第 31 次', `rate-31-${stamp}`)
      expectStatus(limited, 429)
      const error = limited.json as ErrorBody
      expect(error.error.code).toBe('RATE_LIMITED')
      expect(error.error.message).toBe('操作太频繁，请稍后再试。')
      expect(error.error.details).toMatchObject({ scope: 'chat_rate_limit' })
      expect(Number((error.error.details as { retry_after: number }).retry_after)).toBeGreaterThan(
        0,
      )
      expect(Number(headerFrom(limited.headers, 'retry-after'))).toBeGreaterThan(0)
      expect(await dbCount('conversations', userRateId)).toBe(30)

      const otherUser = await chat(tokenA, okModelA.id, '其他用户不受影响', `rate-other-${stamp}`)
      expectStreamCompleted(otherUser)
      await sleep(5)
    })
  },
)
