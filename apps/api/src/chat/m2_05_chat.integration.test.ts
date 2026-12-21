import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import http from 'node:http'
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
const UPSTREAM_KEY = 'sk-m205-upstream-secret-key-abcdef1234567890'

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

interface UpstreamRequestRecord {
  url: string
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

function openSse(response: Response): {
  next: () => Promise<SseEvent | null>
  rest: () => Promise<{ events: SseEvent[]; comments: string[]; raw: string }>
  events: SseEvent[]
  comments: string[]
  raw: () => string
} {
  const body = response.body
  if (!body) throw new Error('SSE response has no body')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const queue: SseEvent[] = []
  const events: SseEvent[] = []
  const comments: string[] = []
  let raw = ''
  let buffer = ''
  let eof = false

  const parseBlock = (block: string): void => {
    let eventName = 'message'
    const dataLines: string[] = []
    for (const rawLine of block.split('\n')) {
      const line = rawLine.replace(/\r$/, '')
      if (line.startsWith(':')) {
        comments.push(line.slice(1).trim())
        continue
      }
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim()
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).replace(/^ /, ''))
      }
    }
    if (lineIsComment(block)) return
    if (dataLines.length > 0) {
      const event: SseEvent = {
        event: eventName,
        data: JSON.parse(dataLines.join('\n')) as Record<string, unknown>,
      }
      queue.push(event)
      events.push(event)
    }
  }

  const drainBuffer = (): void => {
    let index = buffer.indexOf('\n\n')
    while (index !== -1) {
      const block = buffer.slice(0, index)
      buffer = buffer.slice(index + 2)
      if (block.trim().length > 0) parseBlock(block)
      index = buffer.indexOf('\n\n')
    }
  }

  const fill = async (): Promise<void> => {
    while (queue.length === 0 && !eof) {
      drainBuffer()
      if (queue.length > 0) return
      if (eof) break
      const { done, value } = await reader.read()
      if (done) {
        eof = true
        if (buffer.trim().length > 0) {
          parseBlock(buffer)
          buffer = ''
        }
        continue
      }
      const text = decoder.decode(value, { stream: true })
      raw += text
      buffer += text
    }
  }

  const next = async (): Promise<SseEvent | null> => {
    await fill()
    return queue.shift() ?? null
  }

  const rest = async (): Promise<{ events: SseEvent[]; comments: string[]; raw: string }> => {
    while ((await next()) !== null) {
      // Drain remaining events into the shared list.
    }
    return { events, comments, raw }
  }

  return { next, rest, events, comments, raw: () => raw }
}

function lineIsComment(block: string): boolean {
  return block
    .split('\n')
    .every((line) => line.trim().length === 0 || line.trimStart().startsWith(':'))
}

async function readSse(response: Response): Promise<{
  events: SseEvent[]
  comments: string[]
  raw: string
}> {
  return openSse(response).rest()
}

function expectSseHeaders(response: Response): void {
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('text/event-stream')
  expect(response.headers.get('cache-control')).toContain('no-cache')
  expect(response.headers.get('cache-control')).toContain('no-transform')
  expect(response.headers.get('x-accel-buffering')).toBe('no')
}

describe.skipIf(!enabled)(
  'M2-05 SSE chat backend, stop/retry, error mapping and usage ledger',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = Date.now().toString(36)
    const ipBase = Math.floor(Math.random() * 70) + 20
    const emails: string[] = []
    const ips: string[] = []
    const refreshTokens: string[] = []
    const userIds: string[] = []
    const logLines: string[] = []
    const upstreamRequests: UpstreamRequestRecord[] = []
    const upstreamAttempts = new Map<string, number>()
    const upstreamAborted = new Set<string>()
    const metricsSamples: Array<{ metaMs: number; ttftMs: number | null; messageId: string }> = []
    let seq = 0
    let runtime: ApiRuntime
    let instance: TestInstance
    let adminPool: pg.Pool
    let appPool: pg.Pool
    let redis: Redis
    let baseUrl = ''
    let upstreamServer: http.Server
    let upstreamPort = 0
    let upstreamAdapter: OpenAICompatibleAdapter
    let tokenA = ''
    let tokenB = ''
    let userAId = ''
    let providerAId = ''
    let providerBId = ''
    let providerAName = ''
    let providerBName = ''
    let okModel: { id: string; name: string }
    let noUsageModel: { id: string; name: string }
    let retryOnceModel: { id: string; name: string }
    let authFailModel: { id: string; name: string }
    let rateLimitModel: { id: string; name: string }
    let timeoutModel: { id: string; name: string }
    let partialFailModel: { id: string; name: string }
    let retryFlowModel: { id: string; name: string }
    let stopModel: { id: string; name: string }
    let disconnectModel: { id: string; name: string }
    let okConversationId = ''
    let okAssistantMessageId = ''
    let okUsageEventId = ''
    let defaultModelApplied = false

    const nextEmail = (tag: string): string => {
      seq += 1
      const email = `m205_${tag}_${stamp}_${seq}@example.test`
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
        ip,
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
      const url = req.url ?? ''
      if (!url.endsWith('/chat/completions')) {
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
      const count = (upstreamAttempts.get(modelKey) ?? 0) + 1
      upstreamAttempts.set(modelKey, count)
      upstreamRequests.push({
        url,
        modelKey,
        messages: (body.messages as Array<{ role: string; content: string }>) ?? [],
        body,
      })
      if (req.headers.authorization !== `Bearer ${UPSTREAM_KEY}`) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'invalid upstream key' } }))
        return
      }

      if (modelKey === 'chat-stream-ok') {
        sseStart(res)
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { reasoning_content: '内部推理不展示' } }],
          }).slice(0, 18)}`,
        )
        setTimeout(() => {
          if (res.destroyed) return
          res.write(
            `${`data: ${JSON.stringify({
              choices: [{ delta: { reasoning_content: '内部推理不展示' } }],
            }).slice(18)}`}\n\n`,
          )
          streamSseChunks(res, [
            { delayMs: 15, payload: { choices: [{ delta: { content: '你好' } }] } },
            { delayMs: 15, payload: { choices: [{ delta: { content: '，世界' } }] } },
            { delayMs: 15, payload: { choices: [{ delta: { content: '！' } }] } },
            { delayMs: 10, payload: { choices: [{ delta: {}, finish_reason: 'stop' }] } },
            {
              delayMs: 5,
              payload: { choices: [], usage: { prompt_tokens: 17, completion_tokens: 5 } },
            },
          ])
        }, 10)
        return
      }

      if (modelKey === 'chat-stream-no-usage') {
        sseStart(res)
        streamSseChunks(res, [
          { delayMs: 5, payload: { choices: [{ delta: { content: '缺少用量' } }] } },
          { delayMs: 5, payload: { choices: [{ delta: {}, finish_reason: 'stop' }] } },
        ])
        return
      }

      if (modelKey === 'chat-stream-401') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'invalid api key' } }))
        return
      }

      if (modelKey === 'chat-stream-429') {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '7' })
        res.end(JSON.stringify({ error: { message: 'rate limited' } }))
        return
      }

      if (modelKey === 'chat-stream-500-once') {
        if (count === 1) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'temporary upstream error' } }))
          return
        }
        sseStart(res)
        streamSseChunks(res, [
          { delayMs: 5, payload: { choices: [{ delta: { content: '重试一次成功' } }] } },
          { delayMs: 5, payload: { choices: [{ delta: {}, finish_reason: 'stop' }] } },
          {
            delayMs: 5,
            payload: { choices: [], usage: { prompt_tokens: 11, completion_tokens: 4 } },
          },
        ])
        return
      }

      if (modelKey === 'chat-stream-timeout') {
        sseStart(res)
        const guard = setTimeout(() => {
          if (!res.writableEnded) res.end()
        }, 5000)
        res.on('close', () => clearTimeout(guard))
        return
      }

      if (modelKey === 'chat-stream-partial-fail') {
        sseStart(res)
        writeSse(res, { choices: [{ delta: { content: '已输出一半' } }] })
        setTimeout(() => {
          if (!res.destroyed) {
            writeSse(res, {
              error: { code: 'rate_limit_exceeded', message: 'Rate limit exceeded' },
            })
            res.end()
          }
        }, 20)
        return
      }

      if (modelKey === 'chat-stream-retry-flow') {
        if (count <= 2) {
          res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '3' })
          res.end(JSON.stringify({ error: { message: 'rate limited' } }))
          return
        }
        sseStart(res)
        streamSseChunks(res, [
          { delayMs: 5, payload: { choices: [{ delta: { content: '重试成功' } }] } },
          { delayMs: 5, payload: { choices: [{ delta: {}, finish_reason: 'stop' }] } },
          {
            delayMs: 5,
            payload: { choices: [], usage: { prompt_tokens: 9, completion_tokens: 3 } },
          },
        ])
        return
      }

      if (modelKey === 'chat-stream-stop' || modelKey === 'chat-stream-disconnect') {
        sseStart(res)
        const prefix = modelKey === 'chat-stream-stop' ? '第' : '断开前'
        const suffix = modelKey === 'chat-stream-stop' ? '段' : ''
        let index = 1
        let timer: NodeJS.Timeout | undefined
        const send = () => {
          if (res.destroyed) return
          writeSse(res, {
            choices: [{ delta: { content: `${prefix}${index}${suffix}` } }],
          })
          index += 1
          if (index > 40) {
            writeSse(res, { choices: [{ delta: {}, finish_reason: 'stop' }] })
            writeSse(res, { choices: [], usage: { prompt_tokens: 3, completion_tokens: 40 } })
            res.end('data: [DONE]\n\n')
            return
          }
          timer = setTimeout(send, 55)
        }
        send()
        res.on('close', () => {
          if (timer) clearTimeout(timer)
          if (!res.writableEnded) upstreamAborted.add(modelKey)
        })
        return
      }

      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{}')
    }

    const createProvider = async (
      token: string,
      vendor: 'deepseek' | 'qwen',
    ): Promise<{ id: string; name: string }> => {
      const res = await inject('POST', '/v1/providers', {
        payload: { vendor_option: vendor, api_key: UPSTREAM_KEY, verify: false },
        headers: { authorization: `Bearer ${token}` },
      })
      expectStatus(res, 201)
      const body = res.json() as { id: string; name: string }
      await adminPool.query(
        `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
        [body.id],
      )
      return body
    }

    const createModel = async (
      providerId: string,
      name: string,
      modelKey: string,
    ): Promise<{ id: string; name: string }> => {
      const res = await inject('POST', '/v1/models', {
        payload: {
          name,
          provider_id: providerId,
          model_key: modelKey,
          type: 'chat',
          capabilities: { supports_streaming: true, context_window: 64000 },
        },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(res, 201)
      const body = res.json() as { id: string; name: string }
      return { id: body.id, name: body.name }
    }

    const metricFor = (messageId: string): Record<string, unknown> | undefined => {
      for (let index = logLines.length - 1; index >= 0; index -= 1) {
        try {
          const parsed = JSON.parse(logLines[index]!) as Record<string, unknown>
          if (parsed.msg === 'chat stream finished' && parsed.message_id === messageId)
            return parsed
        } catch {
          continue
        }
      }
      return undefined
    }

    const sseFetch = (
      path: string,
      token: string,
      options: {
        payload?: unknown
        idempotencyKey?: string
        method?: 'POST'
        signal?: AbortSignal
      } = {},
    ): Promise<Response> => {
      const headers: Record<string, string> = { authorization: `Bearer ${token}` }
      if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey
      if (options.payload !== undefined) headers['content-type'] = 'application/json'
      return fetch(`${baseUrl}${path}`, {
        method: options.method ?? 'POST',
        headers,
        body: options.payload === undefined ? undefined : JSON.stringify(options.payload),
        signal: options.signal,
      })
    }

    const dbMessage = async (messageId: string) => {
      const res = await adminPool.query<{
        id: string
        conversation_id: string
        role: string
        content: string
        status: string
        finish_reason: string | null
        model_name_snapshot: string | null
        input_tokens: number | null
        output_tokens: number | null
        usage_estimated: boolean
        attempt: number
      }>(
        `SELECT id, conversation_id, role, content, status, finish_reason, model_name_snapshot,
              input_tokens, output_tokens, usage_estimated, attempt
       FROM messages WHERE id = $1`,
        [messageId],
      )
      return res.rows[0]
    }

    const dbUsageEvents = async (conversationId: string) => {
      const res = await adminPool.query<{
        id: string
        source: string
        model_name: string
        provider_name: string
        input_tokens: string
        output_tokens: string
        calls: number
        usage_estimated: boolean
        cost_estimate: string
        status: string
        conversation_id: string | null
      }>(
        `SELECT id, source, model_name, provider_name, input_tokens, output_tokens, calls,
              usage_estimated, cost_estimate, status, conversation_id
       FROM usage_events WHERE conversation_id = $1 ORDER BY created_at ASC`,
        [conversationId],
      )
      return res.rows
    }

    const waitFor = async (check: () => Promise<boolean>, timeoutMs = 2500): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (await check()) return true
        await sleep(25)
      }
      return false
    }

    beforeAll(async () => {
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
      upstreamAdapter = new OpenAICompatibleAdapter(undefined, localStreamTransport())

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
          adapter: upstreamAdapter,
          streamTimeouts: { connectMs: 500, firstTokenMs: 200, idleMs: 400, totalMs: 5000 },
          retryDelayMs: 5,
          heartbeatMs: 40,
        },
      })
      instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
      await instance.ready()
      await runtime.app.listen(0, '127.0.0.1')
      const serverAddress = (
        runtime.app.getHttpAdapter().getInstance() as unknown as {
          server: { address: () => AddressInfo }
        }
      ).server.address()
      baseUrl = `http://127.0.0.1:${serverAddress.port}`

      const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
      adminPool = new Pool({ connectionString: adminUrl, max: 6 })
      appPool = new Pool({ connectionString: runtime.config.DATABASE_URL, max: 4 })
      redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })
      const a = await login(nextEmail('a'), nextIp())
      const b = await login(nextEmail('b'), nextIp())
      tokenA = a.accessToken
      tokenB = b.accessToken
      userAId = a.userId

      const providerA = await createProvider(tokenA, 'deepseek')
      const providerB = await createProvider(tokenA, 'qwen')
      providerAId = providerA.id
      providerBId = providerB.id
      providerAName = providerA.name
      providerBName = providerB.name

      okModel = await createModel(providerAId, 'M2-05 流式成功模型', 'chat-stream-ok')
      noUsageModel = await createModel(providerAId, 'M2-05 缺用量模型', 'chat-stream-no-usage')
      retryOnceModel = await createModel(providerAId, 'M2-05 重试恢复模型', 'chat-stream-500-once')
      stopModel = await createModel(providerAId, 'M2-05 停止模型', 'chat-stream-stop')
      disconnectModel = await createModel(providerAId, 'M2-05 断开模型', 'chat-stream-disconnect')
      authFailModel = await createModel(providerBId, 'M2-05 鉴权失败模型', 'chat-stream-401')
      rateLimitModel = await createModel(providerBId, 'M2-05 限流模型', 'chat-stream-429')
      timeoutModel = await createModel(providerBId, 'M2-05 超时模型', 'chat-stream-timeout')
      partialFailModel = await createModel(
        providerBId,
        'M2-05 部分失败模型',
        'chat-stream-partial-fail',
      )
      retryFlowModel = await createModel(
        providerBId,
        'M2-05 手动重试模型',
        'chat-stream-retry-flow',
      )
    }, 45_000)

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
          const keys = await redis.keys(`chat:idem:${userId}:*`).catch(() => [] as string[])
          if (keys.length > 0) await redis.del(...keys).catch(() => undefined)
        }
      }
      for (const token of refreshTokens) {
        await redis?.del(`auth:refresh:used:${sha256Hex(token)}`).catch(() => undefined)
      }
      await redis?.quit().catch(() => undefined)
      await appPool?.end().catch(() => undefined)
      await adminPool?.end().catch(() => undefined)
      upstreamServer?.closeAllConnections?.()
      if (upstreamServer) {
        await new Promise<void>((resolve) => upstreamServer.close(() => resolve()))
      }
      await runtime?.close().catch(() => undefined)
    })

    const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex')

    it('validates authentication, required Idempotency-Key, strict payload and model availability', async () => {
      const noAuth = await fetch(`${baseUrl}/v1/chat/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'hi' }),
      })
      expect(noAuth.status).toBe(401)

      const missingKey = await inject('POST', '/v1/chat/stream', {
        payload: { content: 'hi' },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(missingKey, 400)
      expect((missingKey.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR')

      const extraField = await inject('POST', '/v1/chat/stream', {
        payload: { content: 'hi', unexpected: true },
        headers: { authorization: `Bearer ${tokenA}`, 'idempotency-key': `extra-${stamp}` },
      })
      expectStatus(extraField, 400)

      const blank = await inject('POST', '/v1/chat/stream', {
        payload: { content: '   ' },
        headers: { authorization: `Bearer ${tokenA}`, 'idempotency-key': `blank-${stamp}` },
      })
      expectStatus(blank, 400)

      const missingModel = await inject('POST', '/v1/chat/stream', {
        payload: { model_id: '00000000-0000-7000-8000-000000000000', content: '没有模型' },
        headers: { authorization: `Bearer ${tokenA}`, 'idempotency-key': `nomodel-${stamp}` },
      })
      expectStatus(missingModel, 503)
      expect((missingModel.json() as ErrorBody).error.code).toBe('MODEL_UNAVAILABLE')
      const conversationsAfter = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM conversations WHERE user_id = $1',
        [userAId],
      )
      expect(conversationsAfter.rows[0]?.total).toBe(0)

      const listNoAuth = await inject('GET', '/v1/conversations')
      expectStatus(listNoAuth, 401)
      const badUuid = await inject('GET', '/v1/conversations/not-a-uuid', {
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(badUuid, 400)
    })

    it('streams meta→delta→usage→done in order, persists messages and writes a chat usage ledger row', async () => {
      const started = Date.now()
      const res = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: okModel.id, content: '你好' },
        idempotencyKey: `ok-${stamp}`,
      })
      expectSseHeaders(res)
      const parsed = await readSse(res)
      const names = parsed.events.map((item) => item.event)
      expect(names).toEqual(['meta', 'delta', 'delta', 'delta', 'usage', 'done'])
      expect(parsed.events.map((item) => item.data.seq)).toEqual([1, 2, 3, 4, 5, 6])

      const meta = parsed.events[0]!.data
      const conversationId = String(meta.conversation_id)
      const messageId = String(meta.message_id)
      okConversationId = conversationId
      okAssistantMessageId = messageId
      expect(meta.seq).toBe(1)
      expect(meta).toMatchObject({ model: okModel.name, agent_id: null })
      expect(conversationId).toMatch(/^[0-9a-f-]{36}$/i)
      expect(messageId).toMatch(/^[0-9a-f-]{36}$/i)

      const deltas = parsed.events
        .filter((item) => item.event === 'delta')
        .map((item) => String(item.data.text))
      expect(deltas.join('')).toBe('你好，世界！')
      expect(JSON.stringify(parsed.raw)).not.toContain('内部推理不展示')

      const usageEvent = parsed.events[4]!.data
      expect(usageEvent).toMatchObject({
        input_tokens: 17,
        output_tokens: 5,
        usage_estimated: false,
        cost_estimate: 0,
      })
      const doneEvent = parsed.events[5]!.data
      expect(doneEvent).toMatchObject({ message_id: messageId, finish_reason: 'stop' })
      expect(Number(doneEvent.duration_ms)).toBeGreaterThanOrEqual(0)

      await sleep(20)
      const metric = metricFor(messageId)
      expect(metric).toBeDefined()
      expect(metric).toMatchObject({
        outcome: 'completed',
        model_name: okModel.name,
        sse_aborted: false,
      })
      const metaLatency = Number(metric!.sse_meta_latency_ms)
      const ttft = metric!.sse_ttft_ms === null ? null : Number(metric!.sse_ttft_ms)
      metricsSamples.push({ metaMs: metaLatency, ttftMs: ttft, messageId })
      expect(metaLatency).toBeGreaterThanOrEqual(0)
      expect(metaLatency).toBeLessThan(100)
      expect(ttft).not.toBeNull()
      expect(ttft!).toBeLessThanOrEqual(3000)
      expect(Date.now() - started).toBeGreaterThanOrEqual(0)

      const convRow = await adminPool.query<{
        title: string
        status: string
        model_id: string
        model_name_snapshot: string
      }>('SELECT title, status, model_id, model_name_snapshot FROM conversations WHERE id = $1', [
        conversationId,
      ])
      expect(convRow.rows[0]).toEqual({
        title: '你好',
        status: 'replied',
        model_id: okModel.id,
        model_name_snapshot: okModel.name,
      })

      const messagesRes = await adminPool.query<{
        id: string
        role: string
        status: string
        content: string
        finish_reason: string | null
        input_tokens: number | null
        output_tokens: number | null
        usage_estimated: boolean
        model_name_snapshot: string | null
      }>(
        `SELECT id, role, status, content, finish_reason, input_tokens, output_tokens,
              usage_estimated, model_name_snapshot
       FROM messages WHERE conversation_id = $1 ORDER BY created_at ASC, id ASC`,
        [conversationId],
      )
      expect(messagesRes.rows).toHaveLength(2)
      const orderCheck = await adminPool.query<{ ordered: boolean }>(
        `SELECT (
         (SELECT created_at FROM messages WHERE id = $1)
         < (SELECT created_at FROM messages WHERE id = $2)
       ) AS ordered`,
        [messagesRes.rows[0]!.id, messagesRes.rows[1]!.id],
      )
      expect(orderCheck.rows[0]?.ordered).toBe(true)
      expect(messagesRes.rows[0]).toMatchObject({
        role: 'user',
        status: 'complete',
        content: '你好',
        finish_reason: null,
        input_tokens: null,
        output_tokens: null,
      })
      expect(messagesRes.rows[1]).toMatchObject({
        role: 'assistant',
        status: 'complete',
        content: '你好，世界！',
        finish_reason: 'stop',
        input_tokens: 17,
        output_tokens: 5,
        usage_estimated: false,
        model_name_snapshot: okModel.name,
      })

      const usageRows = await dbUsageEvents(conversationId)
      expect(usageRows).toHaveLength(1)
      okUsageEventId = usageRows[0]!.id
      expect(usageRows[0]).toMatchObject({
        source: 'chat',
        model_name: okModel.name,
        provider_name: providerAName,
        calls: 1,
        usage_estimated: false,
        status: 'succeeded',
      })
      expect(Number(usageRows[0]!.input_tokens)).toBe(17)
      expect(Number(usageRows[0]!.output_tokens)).toBe(5)
      expect(Number(usageRows[0]!.cost_estimate)).toBe(0)

      const upstreamRecord = upstreamRequests.find((item) => item.modelKey === 'chat-stream-ok')
      expect(upstreamRecord?.body.stream).toBe(true)
      expect(upstreamRecord?.body.stream_options).toEqual({ include_usage: true })
      expect(upstreamRecord?.messages).toEqual([{ role: 'user', content: '你好' }])

      const detail = await inject('GET', `/v1/conversations/${conversationId}`, {
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(detail, 200)
      expect(detail.json()).toMatchObject({
        id: conversationId,
        title: '你好',
        status: 'replied',
        model_id: okModel.id,
        model_name_snapshot: okModel.name,
        project_id: null,
        agent_id: null,
        message_count: 2,
      })

      const list = await inject('GET', '/v1/conversations', {
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(list, 200)
      const listBody = list.json() as { items: Array<{ id: string }> }
      expect(listBody.items.some((item) => item.id === conversationId)).toBe(true)

      const page1 = await inject('GET', `/v1/conversations/${conversationId}/messages?limit=1`, {
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(page1, 200)
      const page1Body = page1.json() as {
        items: Array<{
          id: string
          role: string
          content: string
          status: string
          finish_reason: string | null
          attachments: unknown[]
          citations: unknown[]
          run_steps: unknown[]
          usage_estimated: boolean
          attempt: number
        }>
        next_cursor: string | null
      }
      expect(page1Body.items).toHaveLength(1)
      expect(page1Body.items[0]).toMatchObject({
        id: messageId,
        role: 'assistant',
        content: '你好，世界！',
        status: 'complete',
        finish_reason: 'stop',
        attachments: [],
        citations: [],
        run_steps: [],
        usage_estimated: false,
        attempt: 1,
      })
      expect(page1Body.next_cursor).toBeTruthy()
      const page2 = await inject(
        'GET',
        `/v1/conversations/${conversationId}/messages?limit=1&cursor=${encodeURIComponent(page1Body.next_cursor!)}`,
        { headers: { authorization: `Bearer ${tokenA}` } },
      )
      expectStatus(page2, 200)
      const page2Body = page2.json() as {
        items: Array<{ role: string; content: string; status: string }>
        next_cursor: string | null
      }
      expect(page2Body.items).toHaveLength(1)
      expect(page2Body.items[0]).toMatchObject({
        role: 'user',
        content: '你好',
        status: 'complete',
      })
      expect(page2Body.next_cursor).toBeNull()

      expect(parsed.raw).not.toContain(UPSTREAM_KEY)
      expect(detail.body).not.toContain(UPSTREAM_KEY)
      expect(logLines.join('\n')).not.toContain(UPSTREAM_KEY)
    })

    it('continues an existing conversation with history, uses the default model, and records TTFT P95', async () => {
      const continuation = await sseFetch('/v1/chat/stream', tokenA, {
        payload: {
          conversation_id: okConversationId,
          model_id: okModel.id,
          content: '继续',
        },
        idempotencyKey: `continue-${stamp}`,
      })
      expectSseHeaders(continuation)
      const parsedContinuation = await readSse(continuation)
      expect(parsedContinuation.events.map((item) => item.event)).toEqual([
        'meta',
        'delta',
        'delta',
        'delta',
        'usage',
        'done',
      ])
      const continuationMeta = parsedContinuation.events[0]!.data
      expect(continuationMeta.conversation_id).toBe(okConversationId)
      const continuationMessageId = String(continuationMeta.message_id)
      expect(continuationMessageId).not.toBe(okAssistantMessageId)
      await sleep(15)
      const continuationMetric = metricFor(continuationMessageId)
      metricsSamples.push({
        metaMs: Number(continuationMetric?.sse_meta_latency_ms),
        ttftMs:
          continuationMetric?.sse_ttft_ms === null ? null : Number(continuationMetric?.sse_ttft_ms),
        messageId: continuationMessageId,
      })
      expect(Number(continuationMetric?.sse_meta_latency_ms)).toBeLessThan(100)

      const continuationRecords = upstreamRequests.filter(
        (item) => item.modelKey === 'chat-stream-ok',
      )
      const latestRecord = continuationRecords[continuationRecords.length - 1]!
      expect(latestRecord.messages).toEqual([
        { role: 'user', content: '你好' },
        { role: 'assistant', content: '你好，世界！' },
        { role: 'user', content: '继续' },
      ])

      await adminPool.query(
        `INSERT INTO user_settings (user_id, default_model_id) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET default_model_id = EXCLUDED.default_model_id`,
        [userAId, okModel.id],
      )
      defaultModelApplied = true
      const useDefault = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { content: '默认模型对话' },
        idempotencyKey: `default-${stamp}`,
      })
      expectSseHeaders(useDefault)
      const parsedDefault = await readSse(useDefault)
      expect(parsedDefault.events.map((item) => item.event)).toEqual([
        'meta',
        'delta',
        'delta',
        'delta',
        'usage',
        'done',
      ])
      const defaultMeta = parsedDefault.events[0]!.data
      const defaultConversationId = String(defaultMeta.conversation_id)
      await sleep(15)
      const defaultMetric = metricFor(String(defaultMeta.message_id))
      metricsSamples.push({
        metaMs: Number(defaultMetric?.sse_meta_latency_ms),
        ttftMs: defaultMetric?.sse_ttft_ms === null ? null : Number(defaultMetric?.sse_ttft_ms),
        messageId: String(defaultMeta.message_id),
      })
      expect(Number(defaultMetric?.sse_meta_latency_ms)).toBeLessThan(100)
      const defaultConv = await adminPool.query<{ model_id: string; title: string }>(
        'SELECT model_id, title FROM conversations WHERE id = $1',
        [defaultConversationId],
      )
      expect(defaultConv.rows[0]).toEqual({
        model_id: okModel.id,
        title: '默认模型对话',
      })

      const sortedMeta = metricsSamples.map((item) => item.metaMs).sort((a, b) => a - b)
      const sortedTtft = metricsSamples.map((item) => item.ttftMs ?? 0).sort((a, b) => a - b)
      const p95 = (values: number[]): number =>
        values[Math.min(values.length - 1, Math.max(0, Math.ceil(values.length * 0.95) - 1))]!
      expect(p95(sortedMeta)).toBeLessThan(100)
      expect(p95(sortedTtft)).toBeLessThanOrEqual(3000)
      // Recorded evidence for D22 TTFT/meta targets in the test output and execution ledger.
      console.info(
        `[M2-05 TTFT] samples=${JSON.stringify(metricsSamples)} p95_meta_ms=${p95(sortedMeta)} p95_ttft_ms=${p95(sortedTtft)}`,
      )
    })

    it('marks usage as estimated when provider usage is missing', async () => {
      const res = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: noUsageModel.id, content: '估算用量测试' },
        idempotencyKey: `no-usage-${stamp}`,
      })
      expectSseHeaders(res)
      const parsed = await readSse(res)
      const names = parsed.events.map((item) => item.event)
      expect(names).toEqual(['meta', 'delta', 'usage', 'done'])
      const meta = parsed.events[0]!.data
      const conversationId = String(meta.conversation_id)
      const messageId = String(meta.message_id)
      const deltaText = String(parsed.events[1]!.data.text)
      expect(deltaText).toBe('缺少用量')
      expect(parsed.events[2]!.data).toMatchObject({
        input_tokens: 6,
        output_tokens: 4,
        usage_estimated: true,
        cost_estimate: 0,
      })
      const message = await dbMessage(messageId)
      expect(message).toMatchObject({
        status: 'complete',
        content: '缺少用量',
        input_tokens: 6,
        output_tokens: 4,
        usage_estimated: true,
      })
      const usage = await dbUsageEvents(conversationId)
      expect(usage).toHaveLength(1)
      expect(usage[0]).toMatchObject({
        source: 'chat',
        usage_estimated: true,
        status: 'succeeded',
      })
      expect(Number(usage[0]!.input_tokens)).toBe(6)
      expect(Number(usage[0]!.output_tokens)).toBe(4)
    })

    it('auto-retries once before any output for 5xx and succeeds without duplicating messages or usage', async () => {
      const before = upstreamAttempts.get('chat-stream-500-once') ?? 0
      const res = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: retryOnceModel.id, content: '自动重试' },
        idempotencyKey: `retry-once-${stamp}`,
      })
      expectSseHeaders(res)
      const parsed = await readSse(res)
      expect(parsed.events.map((item) => item.event)).toEqual(['meta', 'delta', 'usage', 'done'])
      const meta = parsed.events[0]!.data
      expect(parsed.events[1]!.data.text).toBe('重试一次成功')
      expect(parsed.events[2]!.data).toMatchObject({
        input_tokens: 11,
        output_tokens: 4,
        usage_estimated: false,
      })
      const conversationId = String(meta.conversation_id)
      const messageId = String(meta.message_id)
      expect((upstreamAttempts.get('chat-stream-500-once') ?? 0) - before).toBe(2)
      const count = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM messages WHERE conversation_id = $1',
        [conversationId],
      )
      expect(count.rows[0]?.total).toBe(2)
      const message = await dbMessage(messageId)
      expect(message).toMatchObject({ status: 'complete', content: '重试一次成功' })
      expect(await dbUsageEvents(conversationId)).toHaveLength(1)
    })

    it('maps upstream auth failure to PROVIDER_AUTH_FAILED, marks key invalid and writes no success usage', async () => {
      const res = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: authFailModel.id, content: '鉴权失败' },
        idempotencyKey: `auth-${stamp}`,
      })
      expectSseHeaders(res)
      const parsed = await readSse(res)
      expect(parsed.events.map((item) => item.event)).toEqual(['meta', 'error'])
      const meta = parsed.events[0]!.data
      const error = parsed.events[1]!.data
      expect(error).toMatchObject({
        code: 'PROVIDER_AUTH_FAILED',
        retryable: false,
      })
      expect(typeof error.message).toBe('string')
      expect(typeof error.request_id).toBe('string')
      const conversationId = String(meta.conversation_id)
      const messageId = String(meta.message_id)
      expect(upstreamAttempts.get('chat-stream-401')).toBe(1)
      expect(await dbUsageEvents(conversationId)).toHaveLength(0)
      const message = await dbMessage(messageId)
      expect(message).toMatchObject({
        status: 'failed',
        finish_reason: 'error',
        content: '',
        input_tokens: null,
        output_tokens: null,
        usage_estimated: false,
      })
      const conv = await adminPool.query<{ status: string }>(
        'SELECT status FROM conversations WHERE id = $1',
        [conversationId],
      )
      expect(conv.rows[0]?.status).toBe('failed')
      const provider = await adminPool.query<{
        key_status: string
        last_error_code: string | null
      }>('SELECT key_status, last_error_code FROM providers WHERE id = $1', [providerBId])
      expect(provider.rows[0]).toEqual({
        key_status: 'invalid',
        last_error_code: 'PROVIDER_AUTH_FAILED',
      })
      const audit = await adminPool.query<{ metadata: Record<string, unknown> | null }>(
        `SELECT metadata FROM audit_logs
       WHERE user_id = $1 AND action = 'chat_stream_failed' AND target = $2`,
        [userAId, conversationId],
      )
      expect(audit.rows[0]?.metadata).toMatchObject({ error_code: 'PROVIDER_AUTH_FAILED' })

      // Preflight rejects an already-invalid provider key before opening SSE or creating an empty conversation.
      const beforeConv = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM conversations WHERE user_id = $1',
        [userAId],
      )
      const preflight = await inject('POST', '/v1/chat/stream', {
        payload: { model_id: authFailModel.id, content: '再次鉴权失败' },
        headers: { authorization: `Bearer ${tokenA}`, 'idempotency-key': `auth2-${stamp}` },
      })
      expectStatus(preflight, 502)
      expect((preflight.json() as ErrorBody).error.code).toBe('PROVIDER_AUTH_FAILED')
      const afterConv = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM conversations WHERE user_id = $1',
        [userAId],
      )
      expect(afterConv.rows[0]?.total).toBe(beforeConv.rows[0]?.total)

      // Restore the provider key so later error-mapping cases can reach the upstream.
      await adminPool.query(
        `UPDATE providers SET key_status = 'active', last_error_code = NULL WHERE id = $1`,
        [providerBId],
      )
    })

    it('maps rate limits to PROVIDER_RATE_LIMITED with one safe retry and no success usage', async () => {
      const before = upstreamAttempts.get('chat-stream-429') ?? 0
      const res = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: rateLimitModel.id, content: '限流测试' },
        idempotencyKey: `rate-${stamp}`,
      })
      expectSseHeaders(res)
      const parsed = await readSse(res)
      expect(parsed.events.map((item) => item.event)).toEqual(['meta', 'error'])
      const meta = parsed.events[0]!.data
      const error = parsed.events[1]!.data
      expect(error).toMatchObject({ code: 'PROVIDER_RATE_LIMITED', retryable: true })
      expect((upstreamAttempts.get('chat-stream-429') ?? 0) - before).toBe(2)
      const conversationId = String(meta.conversation_id)
      expect(await dbUsageEvents(conversationId)).toHaveLength(0)
      expect(await dbMessage(String(meta.message_id))).toMatchObject({
        status: 'failed',
        finish_reason: 'error',
      })
    })

    it('maps provider timeouts to PROVIDER_TIMEOUT and releases upstream requests', async () => {
      const before = upstreamAttempts.get('chat-stream-timeout') ?? 0
      const started = Date.now()
      const res = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: timeoutModel.id, content: '超时测试' },
        idempotencyKey: `timeout-${stamp}`,
      })
      expectSseHeaders(res)
      const parsed = await readSse(res)
      expect(parsed.events.map((item) => item.event)).toEqual(['meta', 'error'])
      const meta = parsed.events[0]!.data
      const error = parsed.events[1]!.data
      expect(error).toMatchObject({ code: 'PROVIDER_TIMEOUT', retryable: true })
      expect((upstreamAttempts.get('chat-stream-timeout') ?? 0) - before).toBe(2)
      expect(Date.now() - started).toBeGreaterThanOrEqual(250)
      expect(await dbUsageEvents(String(meta.conversation_id))).toHaveLength(0)
      expect(await dbMessage(String(meta.message_id))).toMatchObject({
        status: 'failed',
        finish_reason: 'error',
        content: '',
      })
    })

    it('preserves partial output when an upstream error happens after deltas', async () => {
      const res = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: partialFailModel.id, content: '部分失败' },
        idempotencyKey: `partial-${stamp}`,
      })
      expectSseHeaders(res)
      const parsed = await readSse(res)
      expect(parsed.events.map((item) => item.event)).toEqual(['meta', 'delta', 'error'])
      const meta = parsed.events[0]!.data
      expect(parsed.events[1]!.data.text).toBe('已输出一半')
      expect(parsed.events[2]!.data).toMatchObject({
        code: 'PROVIDER_RATE_LIMITED',
        retryable: true,
      })
      const conversationId = String(meta.conversation_id)
      expect(await dbUsageEvents(conversationId)).toHaveLength(0)
      expect(await dbMessage(String(meta.message_id))).toMatchObject({
        status: 'failed',
        finish_reason: 'error',
        content: '已输出一半',
      })
      const conv = await adminPool.query<{ status: string }>(
        'SELECT status FROM conversations WHERE id = $1',
        [conversationId],
      )
      expect(conv.rows[0]?.status).toBe('failed')
    })

    it('retries a failed assistant message as a new attempt with its own usage row and idempotent replay', async () => {
      const first = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: retryFlowModel.id, content: '原始问题' },
        idempotencyKey: `retry-orig-${stamp}`,
      })
      expectSseHeaders(first)
      const firstParsed = await readSse(first)
      expect(firstParsed.events.map((item) => item.event)).toEqual(['meta', 'error'])
      const meta = firstParsed.events[0]!.data
      const conversationId = String(meta.conversation_id)
      const messageId = String(meta.message_id)
      expect(firstParsed.events[1]!.data.code).toBe('PROVIDER_RATE_LIMITED')
      expect(upstreamAttempts.get('chat-stream-retry-flow')).toBe(2)
      expect(await dbUsageEvents(conversationId)).toHaveLength(0)
      const failedMessage = await dbMessage(messageId)
      expect(failedMessage).toMatchObject({ status: 'failed', attempt: 1 })

      const retryKey = `retry-again-${stamp}`
      const retried = await sseFetch(
        `/v1/conversations/${conversationId}/messages/${messageId}/retry`,
        tokenA,
        { idempotencyKey: retryKey },
      )
      if (retried.status !== 200) {
        throw new Error(`retry failed with ${retried.status}: ${await retried.text()}`)
      }
      expectSseHeaders(retried)
      const retriedParsed = await readSse(retried)
      expect(retriedParsed.events.map((item) => item.event)).toEqual([
        'meta',
        'delta',
        'usage',
        'done',
      ])
      expect(retriedParsed.events[0]!.data).toMatchObject({
        conversation_id: conversationId,
        message_id: messageId,
        model: retryFlowModel.name,
      })
      expect(retriedParsed.events[1]!.data.text).toBe('重试成功')
      expect(retriedParsed.events[2]!.data).toMatchObject({
        input_tokens: 9,
        output_tokens: 3,
        usage_estimated: false,
      })
      expect(retriedParsed.events[3]!.data).toMatchObject({
        message_id: messageId,
        finish_reason: 'stop',
      })
      expect(upstreamAttempts.get('chat-stream-retry-flow')).toBe(3)
      const retryRequest = upstreamRequests
        .filter((item) => item.modelKey === 'chat-stream-retry-flow')
        .at(-1)!
      expect(retryRequest.messages).toEqual([{ role: 'user', content: '原始问题' }])
      const retriedMessage = await dbMessage(messageId)
      expect(retriedMessage).toMatchObject({
        id: messageId,
        status: 'complete',
        finish_reason: 'stop',
        content: '重试成功',
        input_tokens: 9,
        output_tokens: 3,
        usage_estimated: false,
        attempt: 2,
      })
      const usage = await dbUsageEvents(conversationId)
      expect(usage).toHaveLength(1)
      expect(usage[0]).toMatchObject({
        source: 'chat',
        model_name: retryFlowModel.name,
        provider_name: providerBName,
        status: 'succeeded',
      })
      expect(Number(usage[0]!.input_tokens)).toBe(9)
      expect(Number(usage[0]!.output_tokens)).toBe(3)
      const conv = await adminPool.query<{ status: string }>(
        'SELECT status FROM conversations WHERE id = $1',
        [conversationId],
      )
      expect(conv.rows[0]?.status).toBe('replied')

      // Replaying the completed retry with the same Idempotency-Key returns the first SSE result.
      const replay = await sseFetch(
        `/v1/conversations/${conversationId}/messages/${messageId}/retry`,
        tokenA,
        { idempotencyKey: retryKey },
      )
      expectSseHeaders(replay)
      const replayParsed = await readSse(replay)
      expect(replayParsed.events.map((item) => item.event)).toEqual([
        'meta',
        'delta',
        'usage',
        'done',
      ])
      expect(replayParsed.events[0]!.data.message_id).toBe(messageId)
      expect(replayParsed.events[1]!.data.text).toBe('重试成功')
      expect(upstreamAttempts.get('chat-stream-retry-flow')).toBe(3)
      expect(await dbMessage(messageId)).toMatchObject({ attempt: 2, content: '重试成功' })
      expect(await dbUsageEvents(conversationId)).toHaveLength(1)

      const notRetryable = await inject(
        'POST',
        `/v1/conversations/${conversationId}/messages/${messageId}/retry`,
        {
          headers: {
            authorization: `Bearer ${tokenA}`,
            'idempotency-key': `retry-conflict-${stamp}`,
          },
        },
      )
      expectStatus(notRetryable, 409)
      expect((notRetryable.json() as ErrorBody).error.code).toBe('CONFLICT')

      const missingKey = await inject(
        'POST',
        `/v1/conversations/${conversationId}/messages/${messageId}/retry`,
        { headers: { authorization: `Bearer ${tokenA}` } },
      )
      expectStatus(missingKey, 400)
    })

    it('stops an active generation, aborts upstream, persists stopped partial content and dedupes in-progress retries', async () => {
      const stopKey = `stop-${stamp}`
      const res = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: stopModel.id, content: '停止测试' },
        idempotencyKey: stopKey,
      })
      expectSseHeaders(res)
      const reader = openSse(res)
      const meta = await reader.next()
      expect(meta?.event).toBe('meta')
      const conversationId = String(meta!.data.conversation_id)
      const messageId = String(meta!.data.message_id)
      const firstDelta = await reader.next()
      expect(firstDelta?.event).toBe('delta')
      expect(firstDelta?.data).toMatchObject({ seq: 2, text: '第1段' })

      await sleep(90)
      const duplicate = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: stopModel.id, content: '停止测试' },
        idempotencyKey: stopKey,
      })
      expect(duplicate.status).toBe(409)
      const duplicateBody = (await duplicate.json()) as ErrorBody
      expect(duplicateBody.error.code).toBe('REQUEST_IN_PROGRESS')

      const stopRes = await inject('POST', `/v1/conversations/${conversationId}/stop`, {
        payload: { message_id: messageId },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(stopRes, 204)

      const drained = await reader.rest()
      const names = drained.events.map((item) => item.event)
      expect(names[0]).toBe('meta')
      expect(names).toContain('delta')
      expect(names).not.toContain('error')
      expect(names.slice(-2)).toEqual(['usage', 'done'])
      const seqs = drained.events.map((item) => item.data.seq as number)
      expect(seqs).toEqual(seqs.map((_value, index) => index + 1))
      const done = drained.events[drained.events.length - 1]!.data
      expect(done).toMatchObject({ message_id: messageId, finish_reason: 'stopped' })
      const usage = drained.events[drained.events.length - 2]!.data
      expect(usage).toMatchObject({ usage_estimated: true, cost_estimate: 0 })
      expect(drained.comments).toContain('ping')

      const persisted = await dbMessage(messageId)
      const delivered = drained.events
        .filter((item) => item.event === 'delta')
        .map((item) => String(item.data.text))
        .join('')
      expect(delivered.startsWith('第1段')).toBe(true)
      expect(persisted).toMatchObject({
        status: 'stopped',
        finish_reason: 'stopped',
        content: delivered,
        usage_estimated: true,
      })
      expect(persisted?.input_tokens).toBeGreaterThan(0)
      expect(persisted?.output_tokens).toBeGreaterThan(0)
      expect(await dbUsageEvents(conversationId)).toHaveLength(0)
      const conv = await adminPool.query<{ status: string }>(
        'SELECT status FROM conversations WHERE id = $1',
        [conversationId],
      )
      expect(conv.rows[0]?.status).toBe('replied')
      expect(await waitFor(async () => upstreamAborted.has('chat-stream-stop'))).toBe(true)

      // Stop is idempotent for non-streaming messages.
      const stopAgain = await inject('POST', `/v1/conversations/${conversationId}/stop`, {
        payload: { message_id: messageId },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(stopAgain, 204)
      const stopMissing = await inject('POST', `/v1/conversations/${conversationId}/stop`, {
        payload: { message_id: '00000000-0000-7000-8000-000000000000' },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(stopMissing, 404)
      const userMessage = await adminPool.query<{ id: string }>(
        `SELECT id FROM messages WHERE conversation_id = $1 AND role = 'user' LIMIT 1`,
        [conversationId],
      )
      const stopUser = await inject('POST', `/v1/conversations/${conversationId}/stop`, {
        payload: { message_id: userMessage.rows[0]!.id },
        headers: { authorization: `Bearer ${tokenA}` },
      })
      expectStatus(stopUser, 400)
    })

    it('releases the upstream request and persists stopped content when the client disconnects', async () => {
      const controller = new AbortController()
      const res = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: disconnectModel.id, content: '断开测试' },
        idempotencyKey: `disconnect-${stamp}`,
        signal: controller.signal,
      })
      expectSseHeaders(res)
      const reader = openSse(res)
      const meta = await reader.next()
      const conversationId = String(meta!.data.conversation_id)
      const messageId = String(meta!.data.message_id)
      const firstDelta = await reader.next()
      expect(firstDelta?.event).toBe('delta')
      controller.abort()
      await reader.rest().catch(() => undefined)

      const finalized = await waitFor(async () => {
        const row = await dbMessage(messageId)
        return row?.status === 'stopped'
      })
      expect(finalized).toBe(true)
      await sleep(30)
      const persisted = await dbMessage(messageId)
      expect(persisted).toMatchObject({
        status: 'stopped',
        finish_reason: 'stopped',
        usage_estimated: true,
      })
      expect(persisted?.content).toContain('断开前1')
      expect(await dbUsageEvents(conversationId)).toHaveLength(0)
      expect(await waitFor(async () => upstreamAborted.has('chat-stream-disconnect'))).toBe(true)
    })

    it('enforces conversation ownership, rename/delete behavior, strict validation and idempotent replay', async () => {
      const authA = { authorization: `Bearer ${tokenA}` }
      const authB = { authorization: `Bearer ${tokenB}` }

      const rename = await inject('PATCH', `/v1/conversations/${okConversationId}`, {
        payload: { title: '  改名后的对话  ' },
        headers: authA,
      })
      expectStatus(rename, 200)
      const renamed = rename.json() as { title: string; version: number }
      expect(renamed.title).toBe('改名后的对话')
      expect(renamed.version).toBeGreaterThan(1)

      const renameBad = await inject('PATCH', `/v1/conversations/${okConversationId}`, {
        payload: { title: '   ' },
        headers: authA,
      })
      expectStatus(renameBad, 400)
      const renameExtra = await inject('PATCH', `/v1/conversations/${okConversationId}`, {
        payload: { title: 'ok', extra: 1 },
        headers: authA,
      })
      expectStatus(renameExtra, 400)

      const crossUserCalls: Array<Promise<InjectResult>> = [
        inject('GET', `/v1/conversations/${okConversationId}`, { headers: authB }),
        inject('GET', `/v1/conversations/${okConversationId}/messages`, { headers: authB }),
        inject('PATCH', `/v1/conversations/${okConversationId}`, {
          payload: { title: '越权' },
          headers: authB,
        }),
        inject('DELETE', `/v1/conversations/${okConversationId}`, { headers: authB }),
        inject('POST', `/v1/conversations/${okConversationId}/stop`, {
          payload: { message_id: okAssistantMessageId },
          headers: authB,
        }),
        inject(
          'POST',
          `/v1/conversations/${okConversationId}/messages/${okAssistantMessageId}/retry`,
          { headers: { ...authB, 'idempotency-key': `cross-retry-${stamp}` } },
        ),
      ]
      for (const result of await Promise.all(crossUserCalls)) {
        expectStatus(result, 404)
        expect((result.json() as ErrorBody).error.code).toBe('NOT_FOUND')
      }

      const beforeMessages = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM messages WHERE conversation_id = $1',
        [okConversationId],
      )
      const crossChat = await inject('POST', '/v1/chat/stream', {
        payload: { conversation_id: okConversationId, content: '越权消息' },
        headers: { ...authB, 'idempotency-key': `cross-chat-${stamp}` },
      })
      expectStatus(crossChat, 404)
      const afterMessages = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM messages WHERE conversation_id = $1',
        [okConversationId],
      )
      expect(afterMessages.rows[0]?.total).toBe(beforeMessages.rows[0]?.total)

      const listB = await inject('GET', '/v1/conversations', { headers: authB })
      expectStatus(listB, 200)
      expect((listB.json() as { items: unknown[] }).items).toHaveLength(0)

      const idemKey = `idem-${stamp}`
      const okAttemptsBefore = upstreamAttempts.get('chat-stream-ok') ?? 0
      const first = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: okModel.id, content: '幂等测试' },
        idempotencyKey: idemKey,
      })
      expectSseHeaders(first)
      const firstParsed = await readSse(first)
      const firstMeta = firstParsed.events[0]!.data
      const idemConversationId = String(firstMeta.conversation_id)
      const idemMessageId = String(firstMeta.message_id)
      const okAttemptsAfterFirst = upstreamAttempts.get('chat-stream-ok') ?? 0
      expect(okAttemptsAfterFirst - okAttemptsBefore).toBe(1)

      const replay = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: okModel.id, content: '幂等测试' },
        idempotencyKey: idemKey,
      })
      expectSseHeaders(replay)
      const replayParsed = await readSse(replay)
      expect(replayParsed.events.map((item) => item.event)).toEqual([
        'meta',
        'delta',
        'usage',
        'done',
      ])
      expect(replayParsed.events[0]!.data).toMatchObject({
        conversation_id: idemConversationId,
        message_id: idemMessageId,
      })
      expect(
        replayParsed.events
          .filter((item) => item.event === 'delta')
          .map((item) => item.data.text)
          .join(''),
      ).toBe('你好，世界！')
      expect(upstreamAttempts.get('chat-stream-ok') ?? 0).toBe(okAttemptsAfterFirst)
      const idemMessages = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM messages WHERE conversation_id = $1',
        [idemConversationId],
      )
      expect(idemMessages.rows[0]?.total).toBe(2)

      const conflict = await sseFetch('/v1/chat/stream', tokenA, {
        payload: { model_id: okModel.id, content: '不同内容' },
        idempotencyKey: idemKey,
      })
      expect(conflict.status).toBe(409)
      expect(((await conflict.json()) as ErrorBody).error.code).toBe('CONFLICT')

      const usageBeforeDelete = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM usage_events WHERE user_id = $1',
        [userAId],
      )
      const del = await inject('DELETE', `/v1/conversations/${okConversationId}`, {
        headers: authA,
      })
      expectStatus(del, 204)
      const missing = await inject('GET', `/v1/conversations/${okConversationId}`, {
        headers: authA,
      })
      expectStatus(missing, 404)
      const missingMessages = await inject(
        'GET',
        `/v1/conversations/${okConversationId}/messages`,
        {
          headers: authA,
        },
      )
      expectStatus(missingMessages, 404)
      const remainingMessages = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM messages WHERE conversation_id = $1',
        [okConversationId],
      )
      expect(remainingMessages.rows[0]?.total).toBe(0)
      const usageAfterDelete = await adminPool.query<{ total: number }>(
        'SELECT count(*)::int AS total FROM usage_events WHERE user_id = $1',
        [userAId],
      )
      expect(usageAfterDelete.rows[0]?.total).toBe(usageBeforeDelete.rows[0]?.total)
      const retainedEvent = await adminPool.query<{ conversation_id: string | null }>(
        'SELECT conversation_id FROM usage_events WHERE id = $1',
        [okUsageEventId],
      )
      expect(retainedEvent.rows[0]).toEqual({ conversation_id: null })

      expect(logLines.join('\n')).not.toContain(UPSTREAM_KEY)
      expect(defaultModelApplied).toBe(true)
    })
  },
)
