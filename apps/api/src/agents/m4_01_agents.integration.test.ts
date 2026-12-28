import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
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
const UPSTREAM_KEY = 'sk-agent-m401-upstream-abcdef1234567890'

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

interface AgentView {
  id: string
  name: string
  description: string | null
  icon: string | null
  system_prompt: string
  model_id: string | null
  model_params: Record<string, unknown>
  history_turns: number
  kb_ids: string[]
  skill_ids: string[]
  tool_ids: string[]
  mcp_ids: string[]
  prompt_id: string | null
  prompt_version: number | null
  prompt_latest_version: number | null
  version: number
  warnings?: Array<{ field: string; code: string; message: string }>
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 800)}`)
  }
}

function errorBody(res: InjectResult): ErrorBody['error'] {
  return (res.json() as ErrorBody).error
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
  'agent CRUD, parameter bounds, optimistic lock and history snapshots',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = Date.now().toString(36)
    const ipBase = Math.floor(Math.random() * 80) + 120
    const emails: string[] = []
    const ips: string[] = []
    const refreshTokens: string[] = []
    const userIds: string[] = []
    const logLines: string[] = []
    let seq = 0
    let runtime: ApiRuntime
    let instance: TestInstance
    let adminPool: pg.Pool
    let redis: Redis
    let upstreamServer: http.Server
    let upstreamPort = 0
    let tokenA = ''
    let tokenB = ''
    let userAId = ''
    let userBId = ''
    let modelA = { id: '', name: '' }
    let modelBNoTemp = { id: '', name: '' }
    let embeddingA = { id: '', name: '' }
    let embeddingB = { id: '', name: '' }
    let userBModelId = ''
    let kb1 = { id: '', name: '' }
    let kbB = { id: '', name: '' }
    let promptA = ''
    let promptB = ''
    let skillA = ''

    const nextEmail = (tag: string): string => {
      seq += 1
      const email = `m401_${tag}_${stamp}_${seq}@example.test`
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

    const authHeaders = (token: string, extra: Record<string, string> = {}) => ({
      authorization: `Bearer ${token}`,
      ...extra,
    })

    const api = (
      method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
      url: string,
      token: string,
      payload?: unknown,
      headers: Record<string, string> = {},
    ): Promise<InjectResult> =>
      inject(method, url, { payload, headers: authHeaders(token, headers) })

    const createProvider = async (token: string, vendor: 'deepseek' | 'qwen') => {
      const res = await api('POST', '/v1/providers', token, {
        vendor_option: vendor,
        api_key: UPSTREAM_KEY,
        verify: false,
      })
      expectStatus(res, 201)
      const provider = res.json() as { id: string }
      await adminPool.query(
        `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
        [provider.id],
      )
      return provider
    }

    const createChatModel = async (
      token: string,
      providerId: string,
      name: string,
      modelKey: string,
      capabilities: Record<string, unknown>,
    ) => {
      const res = await api('POST', '/v1/models', token, {
        name,
        provider_id: providerId,
        model_key: modelKey,
        type: 'chat',
        capabilities,
      })
      expectStatus(res, 201)
      return res.json() as { id: string; name: string }
    }

    const createEmbeddingModel = async (token: string, providerId: string, name: string) => {
      const res = await api('POST', '/v1/models', token, {
        name,
        provider_id: providerId,
        model_key: 'text-embedding-3-small',
        type: 'embedding',
        embedding_dim: 1536,
      })
      expectStatus(res, 201)
      return res.json() as { id: string; name: string }
    }

    const createKb = async (token: string, name: string, embeddingModelId: string) => {
      const res = await api('POST', '/v1/knowledge-bases', token, {
        name,
        embedding_model_id: embeddingModelId,
      })
      expectStatus(res, 201)
      return res.json() as { id: string; name: string }
    }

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

    const handleUpstream = (req: http.IncomingMessage, res: http.ServerResponse, body: string) => {
      if (!(req.url ?? '').endsWith('/chat/completions')) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      let model = ''
      try {
        model = String((JSON.parse(body) as { model?: unknown }).model ?? '')
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      if (req.headers.authorization !== `Bearer ${UPSTREAM_KEY}`) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'bad upstream key' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.write(sseData({ choices: [{ delta: { content: `回复:${model}` } }] }))
      res.write(sseData({ choices: [{ delta: {}, finish_reason: 'stop' }] }))
      res.write(sseData({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3 } }))
      res.end('data: [DONE]\n\n')
    }

    const createAgent = async (token: string, payload: Record<string, unknown>) => {
      const res = await api('POST', '/v1/agents', token, payload)
      expectStatus(res, 201)
      return res.json() as AgentView
    }

    beforeAll(async () => {
      upstreamServer = http.createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer | string) => {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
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
      const adapter = new OpenAICompatibleAdapter(undefined, localStreamTransport())
      const logger = createLogger({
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
        logger,
        chat: {
          adapter,
          streamTimeouts: { connectMs: 1000, firstTokenMs: 1000, idleMs: 2000, totalMs: 5000 },
          retryDelayMs: 5,
          heartbeatMs: 50,
        },
      })
      instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
      await instance.ready()
      await runtime.app.listen(0, '127.0.0.1')
      const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
      adminPool = new Pool({ connectionString: adminUrl, max: 6 })
      redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })

      const a = await login(nextEmail('a'), nextIp())
      const b = await login(nextEmail('b'), nextIp())
      tokenA = a.accessToken
      userAId = a.userId
      tokenB = b.accessToken
      userBId = b.userId

      const providerA = await createProvider(tokenA, 'deepseek')
      modelA = await createChatModel(tokenA, providerA.id, '智能体模型A', 'agent-model-a', {
        supports_streaming: true,
        context_window: 64000,
        max_output_tokens: 4096,
        supports_temperature: true,
        temperature_min: 0.2,
        temperature_max: 1.2,
        temperature_step: 0.1,
        supports_reasoning: true,
        reasoning_levels: [
          { value: 'low', label: '低' },
          { value: 'high', label: '高' },
        ],
        context_tiers: [
          { value: '8k', label: '8K', tokens: 8192 },
          { value: '32k', label: '32K', tokens: 32768 },
        ],
      })
      await createChatModel(tokenA, providerA.id, '智能体模型B', 'agent-model-b', {
        supports_streaming: true,
        context_window: 32000,
        max_output_tokens: 2048,
        supports_temperature: true,
        temperature_min: 0,
        temperature_max: 2,
        temperature_step: 0.1,
      })
      modelBNoTemp = await createChatModel(
        tokenA,
        providerA.id,
        '智能体无温度模型',
        'agent-model-no-temp',
        {
          supports_streaming: true,
          context_window: 32000,
          max_output_tokens: 2048,
          supports_temperature: false,
        },
      )
      embeddingA = await createEmbeddingModel(tokenA, providerA.id, '智能体嵌入模型A')
      kb1 = await createKb(tokenA, `参数知识库-${stamp}`, embeddingA.id)

      const providerB = await createProvider(tokenB, 'qwen')
      embeddingB = await createEmbeddingModel(tokenB, providerB.id, '智能体嵌入模型B')
      const modelBUser = await createChatModel(
        tokenB,
        providerB.id,
        '乙用户模型',
        'agent-model-b',
        {
          supports_streaming: true,
          context_window: 32000,
          max_output_tokens: 2048,
        },
      )
      userBModelId = modelBUser.id
      kbB = await createKb(tokenB, `乙知识库-${stamp}`, embeddingB.id)

      const promptAInsert = await adminPool.query<{ id: string }>(
        `INSERT INTO resources (user_id, type, name, content)
       VALUES ($1, 'prompt', $2, '你是一名严谨的助手。') RETURNING id`,
        [userAId, `提示词A-${stamp}`],
      )
      promptA = promptAInsert.rows[0]!.id
      const promptBInsert = await adminPool.query<{ id: string }>(
        `INSERT INTO resources (user_id, type, name, content)
       VALUES ($1, 'prompt', $2, '另一个提示词。') RETURNING id`,
        [userBId, `提示词B-${stamp}`],
      )
      promptB = promptBInsert.rows[0]!.id
      const skillInsert = await adminPool.query<{ id: string }>(
        `INSERT INTO resources (user_id, type, name, content)
       VALUES ($1, 'skill', $2, '按步骤整理输入。') RETURNING id`,
        [userAId, `技能A-${stamp}`],
      )
      skillA = skillInsert.rows[0]!.id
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
      }
      for (const token of refreshTokens) {
        await redis
          ?.del(`auth:refresh:used:${createHash('sha256').update(token).digest('hex')}`)
          .catch(() => undefined)
      }
      await redis?.quit().catch(() => undefined)
      await adminPool?.end().catch(() => undefined)
      upstreamServer?.closeAllConnections?.()
      if (upstreamServer) {
        await new Promise<void>((resolve) => upstreamServer.close(() => resolve()))
      }
      await runtime?.close().catch(() => undefined)
    })

    it('validates names, prevents duplicates, enforces ownership and records audits', async () => {
      for (const [payload, reason] of [
        [{ name: '   ' }, 'required'],
        [{ name: '名'.repeat(31) }, 'too_long'],
        [{ name: '助手"名' }, 'invalid_chars'],
        [{ name: '助手<名' }, 'invalid_chars'],
        [{ name: '助手`名' }, 'invalid_chars'],
      ] as const) {
        const res = await api('POST', '/v1/agents', tokenA, payload)
        expectStatus(res, 400)
        const error = errorBody(res)
        expect(error.code).toBe('VALIDATION_ERROR')
        expect(error.details).toEqual([expect.objectContaining({ field: 'name', reason })])
      }
      const extraField = await api('POST', '/v1/agents', tokenA, {
        name: '合法名',
        model_id: modelA.id,
      })
      expectStatus(extraField, 400)
      expect(errorBody(extraField).details).toEqual([
        expect.objectContaining({ field: 'body', reason: 'unrecognized_keys' }),
      ])
      expect(
        ((await api('GET', '/v1/agents', tokenA)).json() as { items: AgentView[] }).items,
      ).toEqual([])

      const createdRes = await api('POST', '/v1/agents', tokenA, {
        name: '  客服助手  ',
        description: '  负责售前答疑  ',
        prompt_id: promptA,
      })
      expectStatus(createdRes, 201)
      const created = createdRes.json() as AgentView
      expect(created).toMatchObject({
        name: '客服助手',
        description: '负责售前答疑',
        icon: '客',
        system_prompt: '',
        model_id: null,
        model_params: {},
        history_turns: 6,
        kb_ids: [],
        skill_ids: [],
        tool_ids: [],
        mcp_ids: [],
        prompt_id: promptA,
        version: 1,
      })
      expect(created).not.toHaveProperty('warnings')

      const fetched = await api('GET', `/v1/agents/${created.id}`, tokenA)
      expectStatus(fetched, 200)
      expect((fetched.json() as AgentView).id).toBe(created.id)

      const duplicateRes = await api('POST', '/v1/agents', tokenA, { name: '  客服助手  ' })
      expectStatus(duplicateRes, 409)
      expect(errorBody(duplicateRes)).toMatchObject({
        code: 'CONFLICT',
        details: [expect.objectContaining({ field: 'name', reason: 'duplicate' })],
      })

      const second = await createAgent(tokenA, { name: 'Support' })
      const duplicateCase = await api('POST', '/v1/agents', tokenA, { name: 'support' })
      expectStatus(duplicateCase, 409)
      const duplicatePatch = await api('PATCH', `/v1/agents/${second.id}`, tokenA, {
        name: '客服助手',
      })
      expectStatus(duplicatePatch, 409)
      expect((await api('GET', `/v1/agents/${second.id}`, tokenA)).json()).toMatchObject({
        name: 'Support',
        version: 1,
      })

      const foreignPrompt = await api('POST', '/v1/agents', tokenA, {
        name: '外地提示词',
        prompt_id: promptB,
      })
      expectStatus(foreignPrompt, 400)
      expect(errorBody(foreignPrompt).details).toEqual([
        expect.objectContaining({ field: 'prompt_id', reason: 'invalid_prompt' }),
      ])

      const listA = (await api('GET', '/v1/agents', tokenA)).json() as { items: AgentView[] }
      expect(listA.items.map((item) => item.id).sort()).toEqual([created.id, second.id].sort())
      const listB = await api('GET', '/v1/agents', tokenB)
      expectStatus(listB, 200)
      expect((listB.json() as { items: AgentView[] }).items).toEqual([])

      for (const req of [
        api('GET', `/v1/agents/${created.id}`, tokenB),
        api('PATCH', `/v1/agents/${created.id}`, tokenB, { name: '越权改名' }),
        api('DELETE', `/v1/agents/${created.id}`, tokenB),
      ]) {
        const res = await req
        expectStatus(res, 404)
        expect(errorBody(res).code).toBe('NOT_FOUND')
      }
      for (const req of [
        api('GET', '/v1/agents/not-a-uuid', tokenA),
        api('GET', `/v1/agents/${randomUUID()}`, tokenA),
        api('DELETE', `/v1/agents/${randomUUID()}`, tokenA),
      ]) {
        expectStatus(await req, 404)
      }

      const audit = await adminPool.query<{ action: string; target: string }>(
        `SELECT action, target FROM audit_logs
       WHERE user_id = $1 AND category = '智能体' ORDER BY ts ASC`,
        [userAId],
      )
      expect(audit.rows).toEqual(
        expect.arrayContaining([
          { action: 'agent.create', target: '客服助手' },
          { action: 'agent.create', target: 'Support' },
        ]),
      )
      const failedAudit = await adminPool.query<{ count: string }>(
        `SELECT count(*) FROM audit_logs
       WHERE user_id = $1 AND category = '智能体' AND result <> 'success'`,
        [userAId],
      )
      expect(Number(failedAudit.rows[0]!.count)).toBe(0)
    })

    it('enforces parameter capability bounds, references, history range and optimistic locking', async () => {
      const agent = await createAgent(tokenA, { name: `参数助手-${stamp}` })

      const invalidRanges = [-1, 1.5, 51]
      for (const historyTurns of invalidRanges) {
        const res = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
          history_turns: historyTurns,
        })
        expectStatus(res, 400)
        expect(errorBody(res).code).toBe('VALIDATION_ERROR')
        expect(errorBody(res).details).toEqual([
          expect.objectContaining({ field: 'history_turns' }),
        ])
      }
      const invalidParamType = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        model_id: modelA.id,
        model_params: { temperature: 'hot' },
      })
      expectStatus(invalidParamType, 400)
      expect(errorBody(invalidParamType).details).toEqual([
        expect.objectContaining({ field: 'model_params.temperature', reason: 'invalid_type' }),
      ])
      const unchanged = (await api('GET', `/v1/agents/${agent.id}`, tokenA)).json() as AgentView
      expect(unchanged).toMatchObject({
        history_turns: 6,
        model_id: null,
        model_params: {},
        version: 1,
      })

      const tooLongPrompt = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        system_prompt: '长'.repeat(8001),
      })
      expectStatus(tooLongPrompt, 400)
      expect(errorBody(tooLongPrompt).details).toEqual([
        expect.objectContaining({ field: 'system_prompt', reason: 'too_long' }),
      ])
      const tooLongDescription = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        description: '说'.repeat(201),
      })
      expectStatus(tooLongDescription, 400)
      expect(errorBody(tooLongDescription).details).toEqual([
        expect.objectContaining({ field: 'description', reason: 'too_long' }),
      ])
      const invalidRename = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        name: '不合规"名字',
      })
      expectStatus(invalidRename, 400)
      expect(errorBody(invalidRename).details).toEqual([
        expect.objectContaining({ field: 'name', reason: 'invalid_chars' }),
      ])

      const boundRes = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        system_prompt: '你是严谨的参数测试助手。',
        model_id: modelA.id,
        kb_ids: [kb1.id, kb1.id],
        skill_ids: [skillA],
        prompt_id: promptA,
        history_turns: 0,
        model_params: {
          thinking_level: 'high',
          temperature: 0.55,
          max_tokens: 5000,
          context_tier: '128k',
          top_p: 0.9,
        },
      })
      expectStatus(boundRes, 200)
      const bound = boundRes.json() as AgentView
      expect(bound).toMatchObject({
        model_id: modelA.id,
        kb_ids: [kb1.id],
        skill_ids: [skillA],
        prompt_id: promptA,
        history_turns: 0,
        model_params: { thinking_level: 'high', temperature: 0.6, max_tokens: 4096 },
        version: 2,
      })
      expect(bound.warnings?.map((item) => item.code)).toEqual([
        'unknown_parameter',
        'temperature_rounded',
        'max_tokens_clamped',
        'context_tier_unsupported',
      ])
      const stored = (await api('GET', `/v1/agents/${agent.id}`, tokenA)).json() as AgentView
      expect(stored.model_params).toEqual({
        thinking_level: 'high',
        temperature: 0.6,
        max_tokens: 4096,
      })

      const switchedRes = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        model_id: modelBNoTemp.id,
      })
      expectStatus(switchedRes, 200)
      const switched = switchedRes.json() as AgentView
      expect(switched).toMatchObject({
        model_id: modelBNoTemp.id,
        model_params: { max_tokens: 2048 },
        version: 3,
      })
      expect(switched.warnings?.map((item) => item.code)).toEqual([
        'thinking_level_unsupported',
        'temperature_unsupported',
        'max_tokens_clamped',
      ])
      const stillNoTemp = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        model_params: { temperature: 0.9, max_tokens: 1024 },
      })
      expectStatus(stillNoTemp, 200)
      const noTemp = stillNoTemp.json() as AgentView
      expect(noTemp.model_params).toEqual({ max_tokens: 1024 })
      expect(noTemp.model_params).not.toHaveProperty('temperature')
      expect(noTemp.warnings?.map((item) => item.code)).toEqual(['temperature_unsupported'])
      expect(noTemp.version).toBe(4)

      for (const invalidModel of [embeddingA.id, randomUUID(), userBModelId]) {
        const res = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, { model_id: invalidModel })
        expectStatus(res, 400)
        expect(errorBody(res).details).toEqual([
          expect.objectContaining({ field: 'model_id', reason: 'invalid_chat_model' }),
        ])
      }
      const tooManyKbs = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        kb_ids: Array.from({ length: 11 }, () => randomUUID()),
      })
      expectStatus(tooManyKbs, 400)
      expect(errorBody(tooManyKbs).details).toEqual([
        expect.objectContaining({ field: 'kb_ids', reason: 'too_many' }),
      ])
      for (const [field, payload, reason] of [
        ['kb_ids', { kb_ids: [randomUUID()] }, 'invalid_kb_id'],
        ['kb_ids', { kb_ids: [kbB.id] }, 'invalid_kb_id'],
        ['skill_ids', { skill_ids: [randomUUID()] }, 'invalid_skill_id'],
        ['prompt_id', { prompt_id: promptB }, 'invalid_prompt'],
        ['tool_ids', { tool_ids: [randomUUID()] }, 'invalid_tool_id'],
        ['mcp_ids', { mcp_ids: [randomUUID()] }, 'invalid_mcp_id'],
      ] as const) {
        const res = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, payload)
        expectStatus(res, 400)
        expect(errorBody(res).details).toEqual([expect.objectContaining({ field, reason })])
      }
      const beforeLock = (await api('GET', `/v1/agents/${agent.id}`, tokenA)).json() as AgentView
      expect(beforeLock.version).toBe(4)

      const staleBody = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        description: '过期版本',
        version: 1,
      })
      expectStatus(staleBody, 409)
      expect(errorBody(staleBody)).toMatchObject({
        code: 'CONFLICT',
        details: { field: 'version', current: 4 },
      })
      const staleHeader = await api(
        'PATCH',
        `/v1/agents/${agent.id}`,
        tokenA,
        { description: '过期头' },
        { 'if-match': '"1"' },
      )
      expectStatus(staleHeader, 409)
      const malformedHeader = await api(
        'PATCH',
        `/v1/agents/${agent.id}`,
        tokenA,
        { description: '非法头' },
        { 'if-match': 'abc' },
      )
      expectStatus(malformedHeader, 400)
      expect(errorBody(malformedHeader).details).toEqual([
        expect.objectContaining({ field: 'If-Match', reason: 'invalid' }),
      ])
      const mixedVersion = await api(
        'PATCH',
        `/v1/agents/${agent.id}`,
        tokenA,
        { description: '版本不一致', version: 4 },
        { 'if-match': '5' },
      )
      expectStatus(mixedVersion, 400)
      expect(errorBody(mixedVersion).details).toEqual([
        expect.objectContaining({ field: 'version', reason: 'mismatch' }),
      ])
      const afterFailures = (await api('GET', `/v1/agents/${agent.id}`, tokenA)).json() as AgentView
      expect(afterFailures.version).toBe(4)
      expect(afterFailures.description).toBeNull()

      const headerUpdate = await api(
        'PATCH',
        `/v1/agents/${agent.id}`,
        tokenA,
        { description: '通过头部版本更新' },
        { 'if-match': 'W/"4"' },
      )
      expectStatus(headerUpdate, 200)
      const updatedHeader = headerUpdate.json() as AgentView
      expect(updatedHeader).toMatchObject({ description: '通过头部版本更新', version: 5 })
      expect(updatedHeader.warnings).toEqual([])

      const bodyUpdate = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        name: `  参数助手改名-${stamp}  `,
        description: '   ',
        history_turns: 50,
        version: 5,
      })
      expectStatus(bodyUpdate, 200)
      expect(bodyUpdate.json()).toMatchObject({
        name: `参数助手改名-${stamp}`,
        description: null,
        history_turns: 50,
        version: 6,
      })
      const emptyPatch = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, { version: 6 })
      expectStatus(emptyPatch, 400)
      expect(errorBody(emptyPatch).code).toBe('VALIDATION_ERROR')

      const audits = await adminPool.query<{ action: string; metadata: Record<string, unknown> }>(
        `SELECT action, metadata FROM audit_logs
       WHERE user_id = $1 AND category = '智能体' AND metadata->>'agent_id' = $2
       ORDER BY ts ASC`,
        [userAId, agent.id],
      )
      expect(audits.rows.map((row) => row.action)).toEqual([
        'agent.create',
        'agent.update',
        'agent.update',
        'agent.update',
        'agent.update',
        'agent.update',
      ])
      const updateMeta = audits.rows[1]!.metadata
      expect(updateMeta.changed_fields).toContain('model_params')
      expect(JSON.stringify(updateMeta)).not.toContain('严谨的参数测试助手')
    })

    it('keeps historical name snapshots across rename/delete and unbinds knowledge bases', async () => {
      const kb3 = await createKb(tokenA, `快照知识库-${stamp}`, embeddingA.id)
      const kb4 = await createKb(tokenA, `保留知识库-${stamp}`, embeddingA.id)
      const agent = await createAgent(tokenA, { name: `快照助手-${stamp}` })
      const bindRes = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        model_id: modelA.id,
        kb_ids: [kb3.id, kb4.id],
      })
      expectStatus(bindRes, 200)
      const bindVersion = (bindRes.json() as AgentView).version

      const beforeRefs = await api('GET', `/v1/knowledge-bases/${kb3.id}/agents`, tokenA)
      expectStatus(beforeRefs, 200)
      expect(beforeRefs.json()).toEqual({ items: [{ id: agent.id, name: `快照助手-${stamp}` }] })
      expectStatus(await api('GET', `/v1/knowledge-bases/${kb3.id}/agents`, tokenB), 404)

      const firstChat = await api(
        'POST',
        '/v1/chat/stream',
        tokenA,
        { agent_id: agent.id, model_id: modelA.id, content: '第一段对话' },
        { 'idempotency-key': `agent-chat-1-${stamp}` },
      )
      expectStatus(firstChat, 200)
      const firstEvents = parseEvents(firstChat.body)
      expect(firstEvents.map((event) => event.event)[0]).toBe('meta')
      const firstMeta = firstEvents[0]!.data
      expect(firstMeta.agent_id).toBe(agent.id)
      const firstConversationId = String(firstMeta.conversation_id)
      const firstConvDb = await adminPool.query<{
        agent_id: string | null
        agent_name_snapshot: string | null
      }>(`SELECT agent_id, agent_name_snapshot FROM conversations WHERE id = $1`, [
        firstConversationId,
      ])
      expect(firstConvDb.rows[0]).toEqual({
        agent_id: agent.id,
        agent_name_snapshot: `快照助手-${stamp}`,
      })
      const firstMsgDb = await adminPool.query<{
        role: string
        agent_name_snapshot: string | null
      }>(
        `SELECT role, agent_name_snapshot FROM messages WHERE conversation_id = $1 ORDER BY created_at`,
        [firstConversationId],
      )
      expect(firstMsgDb.rows).toEqual([
        { role: 'user', agent_name_snapshot: `快照助手-${stamp}` },
        { role: 'assistant', agent_name_snapshot: `快照助手-${stamp}` },
      ])

      const renameRes = await api(
        'PATCH',
        `/v1/agents/${agent.id}`,
        tokenA,
        { name: `快照助手改名-${stamp}` },
        { 'if-match': String(bindVersion) },
      )
      expectStatus(renameRes, 200)
      const afterRenameConv = await adminPool.query<{
        agent_id: string | null
        agent_name_snapshot: string | null
      }>(`SELECT agent_id, agent_name_snapshot FROM conversations WHERE id = $1`, [
        firstConversationId,
      ])
      expect(afterRenameConv.rows[0]).toEqual({
        agent_id: agent.id,
        agent_name_snapshot: `快照助手-${stamp}`,
      })

      const secondChat = await api(
        'POST',
        '/v1/chat/stream',
        tokenA,
        { agent_id: agent.id, model_id: modelA.id, content: '第二段对话' },
        { 'idempotency-key': `agent-chat-2-${stamp}` },
      )
      expectStatus(secondChat, 200)
      const secondConversationId = String(parseEvents(secondChat.body)[0]!.data.conversation_id)
      const secondConvDb = await adminPool.query<{
        agent_id: string | null
        agent_name_snapshot: string | null
      }>(`SELECT agent_id, agent_name_snapshot FROM conversations WHERE id = $1`, [
        secondConversationId,
      ])
      expect(secondConvDb.rows[0]).toEqual({
        agent_id: agent.id,
        agent_name_snapshot: `快照助手改名-${stamp}`,
      })

      const foreignChat = await api(
        'POST',
        '/v1/chat/stream',
        tokenB,
        { agent_id: agent.id, content: '越权智能体' },
        { 'idempotency-key': `agent-chat-foreign-${stamp}` },
      )
      expectStatus(foreignChat, 404)
      expect(errorBody(foreignChat).code).toBe('NOT_FOUND')

      const deleteRes = await api('DELETE', `/v1/agents/${agent.id}`, tokenA)
      expectStatus(deleteRes, 204)
      expectStatus(await api('GET', `/v1/agents/${agent.id}`, tokenA), 404)
      expectStatus(await api('DELETE', `/v1/agents/${agent.id}`, tokenA), 404)
      const afterDelete = await adminPool.query<{
        id: string
        agent_id: string | null
        agent_name_snapshot: string | null
      }>(
        `SELECT id, agent_id, agent_name_snapshot FROM conversations
       WHERE id = ANY($1::uuid[]) ORDER BY id`,
        [[firstConversationId, secondConversationId]],
      )
      expect(afterDelete.rows).toEqual(
        expect.arrayContaining([
          { id: firstConversationId, agent_id: null, agent_name_snapshot: `快照助手-${stamp}` },
          {
            id: secondConversationId,
            agent_id: null,
            agent_name_snapshot: `快照助手改名-${stamp}`,
          },
        ]),
      )
      const afterDeleteMsgs = await adminPool.query<{ agent_name_snapshot: string | null }>(
        `SELECT DISTINCT agent_name_snapshot FROM messages WHERE conversation_id = ANY($1::uuid[])`,
        [[firstConversationId, secondConversationId]],
      )
      expect(afterDeleteMsgs.rows.map((row) => row.agent_name_snapshot).sort()).toEqual(
        [`快照助手改名-${stamp}`, `快照助手-${stamp}`].sort(),
      )
      const deleteAudit = await adminPool.query<{ count: string }>(
        `SELECT count(*) FROM audit_logs
       WHERE user_id = $1 AND category = '智能体' AND action = 'agent.delete'
         AND metadata->>'agent_id' = $2`,
        [userAId, agent.id],
      )
      expect(Number(deleteAudit.rows[0]!.count)).toBe(1)

      const unbindAgent1 = await createAgent(tokenA, { name: `解绑助手一-${stamp}` })
      const unbindAgent2 = await createAgent(tokenA, { name: `解绑助手二-${stamp}` })
      await api('PATCH', `/v1/agents/${unbindAgent1.id}`, tokenA, { kb_ids: [kb3.id, kb4.id] })
      await api('PATCH', `/v1/agents/${unbindAgent2.id}`, tokenA, { kb_ids: [kb3.id] })
      const deleteKb = await api('DELETE', `/v1/knowledge-bases/${kb3.id}`, tokenA)
      expectStatus(deleteKb, 204)
      expectStatus(await api('GET', `/v1/knowledge-bases/${kb3.id}/agents`, tokenA), 404)
      const agent1After = (
        await api('GET', `/v1/agents/${unbindAgent1.id}`, tokenA)
      ).json() as AgentView
      const agent2After = (
        await api('GET', `/v1/agents/${unbindAgent2.id}`, tokenA)
      ).json() as AgentView
      expect(agent1After).toMatchObject({ kb_ids: [kb4.id], version: 3 })
      expect(agent2After).toMatchObject({ kb_ids: [], version: 3 })
      const kb4Refs = await api('GET', `/v1/knowledge-bases/${kb4.id}/agents`, tokenA)
      expectStatus(kb4Refs, 200)
      expect(kb4Refs.json()).toEqual({
        items: [{ id: unbindAgent1.id, name: `解绑助手一-${stamp}` }],
      })
      expect(logLines.some((line) => line.includes('unhandled request error'))).toBe(false)
    })

    it('binds prompt versions, rejects invalid or foreign versions and upgrades explicitly', async () => {
      const suffix = randomUUID().slice(0, 8)
      const createPrompt = async (name: string, content: string) => {
        const res = await api('POST', '/v1/resources', tokenA, {
          type: 'prompt',
          name,
          content,
        })
        expectStatus(res, 201)
        return res.json() as { id: string; version: number }
      }
      const updatePrompt = async (id: string, content: string, expectedVersion: number) => {
        const res = await api('PATCH', `/v1/resources/${id}`, tokenA, {
          content,
          expected_version: expectedVersion,
        })
        expectStatus(res, 200)
        return res.json() as { id: string; version: number }
      }

      const prompt = await createPrompt(`绑定模板-${suffix}`, '版本一 {{description}}')
      expectStatus(
        await api('PATCH', `/v1/resources/${prompt.id}`, tokenA, {
          content: '版本二 {{description}}',
          expected_version: 1,
        }),
        200,
      )
      const otherPrompt = await createPrompt(`切换模板-${suffix}`, '切换一 {{description}}')
      await updatePrompt(otherPrompt.id, '切换二 {{description}}', 1)
      await updatePrompt(otherPrompt.id, '切换三 {{description}}', 2)

      const agent = await createAgent(tokenA, { name: `版本助手-${suffix}` })
      expect(agent).toMatchObject({
        prompt_id: null,
        prompt_version: null,
        prompt_latest_version: null,
      })

      const bound = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        prompt_id: prompt.id,
      })
      expectStatus(bound, 200)
      expect(bound.json()).toMatchObject({
        prompt_id: prompt.id,
        prompt_version: 2,
        prompt_latest_version: 2,
        version: 2,
      })

      await updatePrompt(prompt.id, '版本三 {{description}}', 2)
      const staleView = (await api('GET', `/v1/agents/${agent.id}`, tokenA)).json() as AgentView
      expect(staleView).toMatchObject({
        prompt_id: prompt.id,
        prompt_version: 2,
        prompt_latest_version: 3,
      })
      const listed = (await api('GET', '/v1/agents', tokenA)).json() as { items: AgentView[] }
      expect(listed.items.find((item) => item.id === agent.id)).toMatchObject({
        prompt_version: 2,
        prompt_latest_version: 3,
      })

      const sameTemplate = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        prompt_id: prompt.id,
      })
      expectStatus(sameTemplate, 200)
      expect(sameTemplate.json()).toMatchObject({ prompt_version: 2, prompt_latest_version: 3 })

      const pinnedOld = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        prompt_id: prompt.id,
        prompt_version: 1,
      })
      expectStatus(pinnedOld, 200)
      expect(pinnedOld.json()).toMatchObject({ prompt_version: 1, prompt_latest_version: 3 })

      const versionOnly = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        prompt_version: 3,
      })
      expectStatus(versionOnly, 200)
      expect(versionOnly.json()).toMatchObject({ prompt_version: 3, prompt_latest_version: 3 })

      const invalidVersion = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        prompt_id: prompt.id,
        prompt_version: 99,
      })
      expectStatus(invalidVersion, 422)
      expect(errorBody(invalidVersion)).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [
          expect.objectContaining({ field: 'prompt_version', reason: 'invalid_prompt_version' }),
        ],
      })
      const zeroVersion = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        prompt_id: prompt.id,
        prompt_version: 0,
      })
      expectStatus(zeroVersion, 400)

      const agentB = await createAgent(tokenB, { name: `越权版本助手-${suffix}` })
      const foreignVersion = await api('PATCH', `/v1/agents/${agentB.id}`, tokenB, {
        prompt_id: prompt.id,
        prompt_version: 1,
      })
      expectStatus(foreignVersion, 422)
      const foreignPromptOnly = await api('PATCH', `/v1/agents/${agentB.id}`, tokenB, {
        prompt_id: prompt.id,
      })
      expectStatus(foreignPromptOnly, 400)

      const switched = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        prompt_id: otherPrompt.id,
      })
      expectStatus(switched, 200)
      expect(switched.json()).toMatchObject({
        prompt_id: otherPrompt.id,
        prompt_version: 3,
        prompt_latest_version: 3,
      })

      const cleared = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        prompt_id: null,
        prompt_version: 1,
      })
      expectStatus(cleared, 200)
      expect(cleared.json()).toMatchObject({
        prompt_id: null,
        prompt_version: null,
        prompt_latest_version: null,
      })

      const rebind = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        prompt_id: prompt.id,
        prompt_version: 1,
      })
      expectStatus(rebind, 200)
      const beforeUpgrade = rebind.json() as AgentView
      const upgrade = await api('POST', `/v1/agents/${agent.id}/prompt-upgrade`, tokenA)
      expectStatus(upgrade, 200)
      expect(upgrade.json()).toEqual({ from: 1, to: 3 })
      const afterUpgrade = (await api('GET', `/v1/agents/${agent.id}`, tokenA)).json() as AgentView
      expect(afterUpgrade).toMatchObject({
        prompt_id: prompt.id,
        prompt_version: 3,
        prompt_latest_version: 3,
        version: beforeUpgrade.version + 1,
      })
      const upgradeAudits = await adminPool.query<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_logs
         WHERE user_id = $1 AND category = '智能体' AND action = 'agent.prompt_upgrade'
           AND metadata->>'agent_id' = $2
         ORDER BY ts DESC, id DESC`,
        [userAId, agent.id],
      )
      expect(upgradeAudits.rows[0]?.metadata).toMatchObject({
        agent_id: agent.id,
        prompt_id: prompt.id,
        from: 1,
        to: 3,
      })

      const noopUpgrade = await api('POST', `/v1/agents/${agent.id}/prompt-upgrade`, tokenA)
      expectStatus(noopUpgrade, 200)
      expect(noopUpgrade.json()).toEqual({ from: 3, to: 3 })
      const afterNoop = (await api('GET', `/v1/agents/${agent.id}`, tokenA)).json() as AgentView
      expect(afterNoop.version).toBe(afterUpgrade.version)

      const unboundAgent = await createAgent(tokenA, { name: `未绑定助手-${suffix}` })
      const unboundUpgrade = await api(
        'POST',
        `/v1/agents/${unboundAgent.id}/prompt-upgrade`,
        tokenA,
      )
      expectStatus(unboundUpgrade, 409)
      expect(errorBody(unboundUpgrade)).toMatchObject({
        code: 'CONFLICT',
        details: [expect.objectContaining({ field: 'prompt_id', reason: 'not_bound' })],
      })

      const tempPrompt = await createPrompt(`删除模板-${suffix}`, '删除测试')
      expectStatus(
        await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
          prompt_id: tempPrompt.id,
          prompt_version: 1,
        }),
        200,
      )
      expectStatus(await api('DELETE', `/v1/resources/${tempPrompt.id}`, tokenA), 204)
      const afterDelete = (await api('GET', `/v1/agents/${agent.id}`, tokenA)).json() as AgentView
      expect(afterDelete).toMatchObject({
        prompt_id: null,
        prompt_version: null,
        prompt_latest_version: null,
      })
    })
  },
)
