import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createLogger } from '@agentstudio/platform'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'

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
  error: {
    code: string
    message: string
    request_id: string
    details?: Array<Record<string, unknown>> | Record<string, unknown>
  }
}

interface ResourceView {
  id: string
  type: string
  name: string
  status: 'enabled' | 'disabled'
  content: string | null
  reference_count: number
  version: number
  tool: null | {
    tool_kind: string
    source_type: string
    source_url?: string | null
    base_url?: string | null
    openapi_schema?: Record<string, unknown> | null
    builtin_adapter?: string | null
    auth_type: string
    credential_configured: boolean
    credential_hint?: string | null
    tool_definitions: Array<{
      name: string
      method: string | null
      path: string | null
      risk_level: string
      parameters_schema: Record<string, unknown>
    }>
    last_test_status: string
  }
  mcp: null | {
    transport: string
    url: string
    auth_type: string
    credential_configured: boolean
    oauth_authorized: boolean
    connection_status: string
    oauth_status: string
    tools: Array<Record<string, unknown>>
  }
}

const OPENAPI_TEXT = `openapi: 3.0.3
info:
  title: Demo API
  version: "1.0.0"
servers:
  - url: https://api.example.com/v1
paths:
  /search:
    get:
      operationId: searchItems
      summary: 搜索项目
      parameters:
        - name: q
          in: query
          schema:
            type: string
      responses:
        "200":
          description: ok
    post:
      operationId: createSearch
      summary: 创建搜索
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                q:
                  type: string
      responses:
        "200":
          description: ok
`

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 1200)}`)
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

describe.skipIf(!enabled)('tool and MCP resource models, OpenAPI import and batch rules', () => {
  const capture = new CaptureMailProvider()
  const stamp = Date.now().toString(36)
  const ipBase = Math.floor(Math.random() * 80) + 140
  const emails: string[] = []
  const ips: string[] = []
  const refreshTokens: string[] = []
  const userIds: string[] = []
  let seq = 0
  let runtime: ApiRuntime
  let instance: TestInstance
  let adminPool: pg.Pool
  let redis: Redis
  let tokenA = ''
  let tokenB = ''
  let modelId = ''

  const nextEmail = (tag: string): string => {
    seq += 1
    const email = `tool_${tag}_${stamp}_${seq}@example.test`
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
  const api = (
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
    url: string,
    token: string,
    payload?: unknown,
    headers: Record<string, string> = {},
  ): Promise<InjectResult> =>
    inject(method, url, {
      payload,
      headers: { authorization: `Bearer ${token}`, ...headers },
    })
  const createResource = async (
    token: string,
    payload: Record<string, unknown>,
  ): Promise<ResourceView> => {
    const res = await api('POST', '/v1/resources', token, payload)
    expectStatus(res, 201)
    return res.json() as ResourceView
  }
  const listResources = async (token: string, query = ''): Promise<{ items: ResourceView[] }> => {
    const res = await api('GET', `/v1/resources${query}`, token)
    expectStatus(res, 200)
    return res.json() as { items: ResourceView[] }
  }

  beforeAll(async () => {
    const logger = createLogger({
      service: 'agentstudio-api',
      env: 'test',
      level: 'info',
      destination: { write() {} },
    })
    runtime = await createApp({ mailProvider: capture, logger })
    instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
    await instance.ready()
    await runtime.app.listen(0, '127.0.0.1')
    const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
    adminPool = new Pool({ connectionString: adminUrl, max: 6 })
    redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })
    const a = await login(nextEmail('a'), nextIp())
    const b = await login(nextEmail('b'), nextIp())
    tokenA = a.accessToken
    tokenB = b.accessToken

    const providerRes = await api('POST', '/v1/providers', tokenA, {
      vendor_option: 'deepseek',
      api_key: `sk-tool-test-${stamp}-abcdef`,
      verify: false,
    })
    expectStatus(providerRes, 201)
    const provider = providerRes.json() as { id: string }
    await adminPool.query(
      `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
      [provider.id],
    )
    const modelRes = await api('POST', '/v1/models', tokenA, {
      name: '工具测试模型',
      provider_id: provider.id,
      model_key: 'tool-test-model',
      type: 'chat',
      capabilities: {
        supports_streaming: true,
        supports_tools: true,
        context_window: 32000,
        max_output_tokens: 2048,
      },
    })
    expectStatus(modelRes, 201)
    modelId = (modelRes.json() as { id: string }).id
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
            `auth:rl:cooldown:${hash}`,
            `auth:email:code:${hash}`,
            `auth:rl:send:${hash}`,
            `auth:rl:verify:${hash}`,
          )
          .catch(() => undefined)
      }
      refreshTokens.forEach(
        (token) => void redis.del(`auth:refresh:${token}`).catch(() => undefined),
      )
      await redis.quit().catch(() => undefined)
    }
    await runtime?.close().catch(() => undefined)
    await adminPool?.end().catch(() => undefined)
  })

  it('creates all four tool kinds, imports OpenAPI and encrypts credentials at rest', async () => {
    const builtinSecret = `tvly-secret-${stamp}-1234`
    const builtin = await createResource(tokenA, {
      type: 'tool',
      name: `网页搜索-${stamp}`,
      description: '内置网页搜索',
      tool_kind: 'builtin',
      auth: { type: 'api_key', location: 'header', key_name: 'X-API-Key', value: builtinSecret },
    })
    expect(builtin).toMatchObject({
      type: 'tool',
      status: 'enabled',
      content: null,
      tool: {
        tool_kind: 'builtin',
        source_type: 'template',
        builtin_adapter: 'web_search',
        auth_type: 'api_key',
        credential_configured: true,
        credential_hint: '••••1234',
        last_test_status: 'untested',
      },
    })
    expect(builtin.tool?.tool_definitions).toEqual([
      expect.objectContaining({ name: 'web_search', risk_level: 'read_only' }),
    ])
    expect(builtin.tool?.openapi_schema).toBeNull()
    expect(JSON.stringify(builtin)).not.toContain(builtinSecret)

    const builtinUnconfigured = await createResource(tokenA, {
      type: 'tool',
      name: `搜索待配置-${stamp}`,
      tool_kind: 'builtin',
    })
    expect(builtinUnconfigured.status).toBe('disabled')
    expect(builtinUnconfigured.tool?.credential_configured).toBe(false)
    const enableUnconfigured = await api(
      'PATCH',
      `/v1/resources/${builtinUnconfigured.id}`,
      tokenA,
      { status: 'enabled' },
    )
    expectStatus(enableUnconfigured, 400)
    expect(errorBody(enableUnconfigured)).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [expect.objectContaining({ field: 'auth.value', reason: 'credential_required' })],
    })
    const configureLater = await api('PATCH', `/v1/resources/${builtinUnconfigured.id}`, tokenA, {
      tool: {
        auth: { type: 'api_key', location: 'header', key_name: 'X-API-Key', value: 'late-key' },
      },
    })
    expectStatus(configureLater, 200)
    expect((configureLater.json() as ResourceView).tool?.credential_configured).toBe(true)
    const enableLater = await api('PATCH', `/v1/resources/${builtinUnconfigured.id}`, tokenA, {
      status: 'enabled',
    })
    expectStatus(enableLater, 200)
    expect((enableLater.json() as ResourceView).status).toBe('enabled')

    const sandbox = await createResource(tokenA, {
      type: 'tool',
      name: `代码执行-${stamp}`,
      tool_kind: 'sandbox',
    })
    expect(sandbox).toMatchObject({
      status: 'enabled',
      tool: {
        tool_kind: 'sandbox',
        source_type: 'template',
        builtin_adapter: 'code_runner',
        auth_type: 'none',
        tool_definitions: [
          expect.objectContaining({ name: 'run_code', risk_level: 'side_effect' }),
        ],
      },
    })

    const httpApi = await createResource(tokenA, {
      type: 'tool',
      name: `搜索 API-${stamp}`,
      tool_kind: 'http_api',
      schema_text: OPENAPI_TEXT,
    })
    expect(httpApi.tool).toMatchObject({
      tool_kind: 'http_api',
      source_type: 'openapi_paste',
      base_url: 'https://api.example.com/v1',
      auth_type: 'none',
    })
    expect(httpApi.tool?.openapi_schema).toMatchObject({ openapi: '3.0.3' })
    expect(httpApi.tool?.tool_definitions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'searchItems',
          method: 'GET',
          path: '/search',
          risk_level: 'read_only',
        }),
        expect.objectContaining({
          name: 'createSearch',
          method: 'POST',
          risk_level: 'side_effect',
        }),
      ]),
    )
    const list = await listResources(tokenA, `?type=tool&q=${encodeURIComponent(stamp)}`)
    const listedHttp = list.items.find((item) => item.id === httpApi.id)
    expect(listedHttp?.tool?.openapi_schema).toBeUndefined()
    const detail = await api('GET', `/v1/resources/${httpApi.id}`, tokenA)
    expectStatus(detail, 200)
    expect((detail.json() as ResourceView).tool?.openapi_schema).toMatchObject({ openapi: '3.0.3' })

    const custom = await createResource(tokenA, {
      type: 'tool',
      name: `自定义工具-${stamp}`,
      tool_kind: 'custom',
      base_url: 'https://api.example.com/',
      tools: [
        {
          name: 'readThing',
          description: '读取对象',
          method: 'GET',
          path: '/things/{id}',
          parameters_schema: { type: 'object', properties: { id: { type: 'string' } } },
        },
        {
          name: 'writeThing',
          description: '写入对象',
          method: 'POST',
          path: '/things',
          parameters_schema: { type: 'object', properties: {} },
        },
      ],
    })
    expect(custom.tool).toMatchObject({
      tool_kind: 'custom',
      source_type: 'manual',
      base_url: 'https://api.example.com',
    })
    expect(custom.tool?.tool_definitions.map((item) => [item.name, item.risk_level])).toEqual([
      ['readThing', 'read_only'],
      ['writeThing', 'side_effect'],
    ])

    const badOpenApi = await api('POST', '/v1/resources', tokenA, {
      type: 'tool',
      name: `坏文档-${stamp}`,
      tool_kind: 'http_api',
      schema_text: 'openapi: [',
    })
    expectStatus(badOpenApi, 400)
    expect(errorBody(badOpenApi).code).toBe('VALIDATION_ERROR')
    expect(errorBody(badOpenApi).code).not.toBe('FEATURE_DISABLED')

    const invalidBase = await api('POST', '/v1/resources', tokenA, {
      type: 'tool',
      name: `不安全地址-${stamp}`,
      tool_kind: 'custom',
      base_url: 'http://127.0.0.1:8080',
      tools: [
        {
          name: 'ping',
          description: 'Ping',
          method: 'GET',
          path: '/ping',
          parameters_schema: { type: 'object', properties: {} },
        },
      ],
    })
    expectStatus(invalidBase, 400)
    expect(errorBody(invalidBase).code).toBe('VALIDATION_ERROR')

    const stored = await adminPool.query<{ ciphertext: string; key_hint: string }>(
      `SELECT encode(ciphertext, 'escape') AS ciphertext, key_hint
       FROM integration_credentials
       WHERE resource_id = $1 AND kind = 'tool_api_key'`,
      [builtin.id],
    )
    expect(stored.rows).toHaveLength(1)
    expect(stored.rows[0]?.ciphertext).not.toContain(builtinSecret)
    expect(stored.rows[0]?.key_hint).toBe('••••1234')

    const foreign = await api('GET', `/v1/resources/${httpApi.id}`, tokenB)
    expectStatus(foreign, 404)
  })

  it('keeps MCP pending, rejects status toggles and enforces connected binding', async () => {
    const secret = `mcp-secret-${stamp}-9876`
    const mcp = await createResource(tokenA, {
      type: 'mcp',
      name: `外部服务-${stamp}`,
      transport: 'streamable_http',
      url: 'https://mcp.example.com/mcp',
      auth: { type: 'api_key', location: 'header', key_name: 'Authorization', value: secret },
    })
    expect(mcp).toMatchObject({
      type: 'mcp',
      status: 'enabled',
      content: null,
      mcp: {
        transport: 'streamable_http',
        url: 'https://mcp.example.com/mcp',
        auth_type: 'api_key',
        credential_configured: true,
        oauth_authorized: false,
        connection_status: 'pending',
        oauth_status: 'not_required',
        tools: [],
      },
    })
    expect(mcp.mcp?.credential_configured).toBe(true)
    expect(JSON.stringify(mcp)).not.toContain(secret)
    const credRow = await adminPool.query<{ kind: string; hint: string }>(
      `SELECT kind::text AS kind, key_hint AS hint FROM integration_credentials
       WHERE resource_id = $1`,
      [mcp.id],
    )
    expect(credRow.rows).toEqual([{ kind: 'mcp_api_key', hint: '••••9876' }])

    const oauth = await createResource(tokenA, {
      type: 'mcp',
      name: `OAuth服务-${stamp}`,
      url: 'https://mcp.example.com/oauth',
      auth: { type: 'oauth2', client_id: 'client-123', scopes: 'tools:read' },
    })
    expect(oauth.mcp).toMatchObject({
      auth_type: 'oauth2',
      connection_status: 'pending',
      oauth_status: 'pending',
      oauth_authorized: false,
    })

    const noAuth = await createResource(tokenA, {
      type: 'mcp',
      name: `免授权服务-${stamp}`,
      url: 'https://mcp.example.com/open',
      auth: { type: 'none' },
    })
    expect(noAuth.mcp?.connection_status).toBe('pending')

    const patchStatus = await api('PATCH', `/v1/resources/${mcp.id}`, tokenA, {
      status: 'disabled',
    })
    expectStatus(patchStatus, 400)
    expect(errorBody(patchStatus)).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [expect.objectContaining({ field: 'status', reason: 'mcp_status_immutable' })],
    })
    for (const action of ['enable', 'disable'] as const) {
      const bulk = await api('POST', '/v1/resources/bulk', tokenA, { action, ids: [mcp.id] })
      expectStatus(bulk, 400)
      expect(errorBody(bulk)).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [expect.objectContaining({ field: 'ids', reason: 'mcp_status_not_allowed' })],
      })
    }
    const still = await api('GET', `/v1/resources/${mcp.id}`, tokenA)
    expectStatus(still, 200)
    expect((still.json() as ResourceView).status).toBe('enabled')

    const agentRes = await api('POST', '/v1/agents', tokenA, {
      name: `MCP绑定测试-${stamp}`,
    })
    expectStatus(agentRes, 201)
    const agentId = (agentRes.json() as { id: string }).id
    expectStatus(await api('PATCH', `/v1/agents/${agentId}`, tokenA, { model_id: modelId }), 200)

    const pendingBind = await api('PATCH', `/v1/agents/${agentId}`, tokenA, {
      mcp_ids: [mcp.id],
    })
    expectStatus(pendingBind, 400)
    expect(errorBody(pendingBind)).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [expect.objectContaining({ field: 'mcp_ids', reason: 'invalid_mcp_id' })],
    })

    const unconfiguredBuiltin = await createResource(tokenA, {
      type: 'tool',
      name: `未配置搜索-${stamp}`,
      tool_kind: 'builtin',
    })
    const toolBind = await api('PATCH', `/v1/agents/${agentId}`, tokenA, {
      tool_ids: [unconfiguredBuiltin.id],
    })
    expectStatus(toolBind, 400)
    expect(errorBody(toolBind)).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [expect.objectContaining({ field: 'tool_ids', reason: 'invalid_tool_id' })],
    })

    await adminPool.query(
      `UPDATE mcp_servers
       SET connection_status = 'connected', last_connected_at = now(), tools_cached_at = now(),
           tools_cache = $2::jsonb
       WHERE resource_id = $1`,
      [
        mcp.id,
        JSON.stringify([
          {
            name: 'search_docs',
            description: '搜索文档',
            input_schema: { type: 'object', properties: {} },
            enabled: true,
          },
        ]),
      ],
    )
    const connectedBind = await api('PATCH', `/v1/agents/${agentId}`, tokenA, {
      mcp_ids: [mcp.id],
    })
    expectStatus(connectedBind, 200)
    const refs = await api('GET', `/v1/resources/${mcp.id}/references`, tokenA)
    expectStatus(refs, 200)
    expect((refs.json() as { items: Array<{ id: string }> }).items.map((item) => item.id)).toEqual([
      agentId,
    ])
    const list = await listResources(tokenA, `?type=mcp&q=${encodeURIComponent(stamp)}`)
    const listedMcp = list.items.find((item) => item.id === mcp.id)
    expect(listedMcp?.reference_count).toBe(1)

    const updateTools = await api('PATCH', `/v1/resources/${mcp.id}`, tokenA, {
      mcp: { tools: [{ name: 'unknown_tool', enabled: true }] },
    })
    expectStatus(updateTools, 400)
    expect(errorBody(updateTools)).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [expect.objectContaining({ field: 'mcp.tools', reason: 'unknown_tool' })],
    })
    const updateUrl = await api('PATCH', `/v1/resources/${mcp.id}`, tokenA, {
      mcp: { url: 'https://mcp2.example.com/mcp' },
    })
    expectStatus(updateUrl, 200)
    expect((updateUrl.json() as ResourceView).mcp).toMatchObject({
      url: 'https://mcp2.example.com/mcp',
      connection_status: 'pending',
      tools: [],
    })

    const deleteOne = await api('DELETE', `/v1/resources/${mcp.id}`, tokenA)
    expectStatus(deleteOne, 204)
    const remainingCreds = await adminPool.query(
      `SELECT 1 FROM integration_credentials WHERE resource_id = $1`,
      [mcp.id],
    )
    expect(remainingCreds.rows).toHaveLength(0)
    const agentAfter = await api('GET', `/v1/agents/${agentId}`, tokenA)
    expectStatus(agentAfter, 200)
    expect((agentAfter.json() as { mcp_ids: string[] }).mcp_ids).toEqual([])
  })

  it('bulk deletes tool and MCP resources after showing references and clears credentials', async () => {
    const tool = await createResource(tokenA, {
      type: 'tool',
      name: `批量工具-${stamp}`,
      tool_kind: 'custom',
      base_url: 'https://api.example.com',
      auth: { type: 'bearer', value: `bearer-secret-${stamp}` },
      tools: [
        {
          name: 'ping',
          description: 'Ping',
          method: 'GET',
          path: '/ping',
          parameters_schema: { type: 'object', properties: {} },
        },
      ],
    })
    const mcp = await createResource(tokenA, {
      type: 'mcp',
      name: `批量服务-${stamp}`,
      url: 'https://mcp.example.com/bulk',
      auth: {
        type: 'api_key',
        location: 'header',
        key_name: 'X-Key',
        value: `bulk-secret-${stamp}`,
      },
    })
    const agentRes = await api('POST', '/v1/agents', tokenA, {
      name: `批量绑定-${stamp}`,
    })
    expectStatus(agentRes, 201)
    const agentId = (agentRes.json() as { id: string }).id
    expectStatus(
      await api('PATCH', `/v1/agents/${agentId}`, tokenA, {
        model_id: modelId,
        tool_ids: [tool.id],
      }),
      200,
    )
    await adminPool.query(
      `UPDATE mcp_servers SET connection_status = 'connected' WHERE resource_id = $1`,
      [mcp.id],
    )
    expectStatus(await api('PATCH', `/v1/agents/${agentId}`, tokenA, { mcp_ids: [mcp.id] }), 200)
    const refsTool = await api('GET', `/v1/resources/${tool.id}/references`, tokenA)
    expectStatus(refsTool, 200)
    expect(
      (refsTool.json() as { items: Array<{ id: string }> }).items.map((item) => item.id),
    ).toEqual([agentId])
    const refsMcp = await api('GET', `/v1/resources/${mcp.id}/references`, tokenA)
    expectStatus(refsMcp, 200)
    expect(
      (refsMcp.json() as { items: Array<{ id: string }> }).items.map((item) => item.id),
    ).toEqual([agentId])
    const listed = await listResources(tokenA, `?q=${encodeURIComponent(stamp)}`)
    expect(listed.items.find((item) => item.id === tool.id)?.reference_count).toBe(1)
    expect(listed.items.find((item) => item.id === mcp.id)?.reference_count).toBe(1)

    const deleteRes = await api('POST', '/v1/resources/bulk', tokenA, {
      action: 'delete',
      ids: [tool.id, mcp.id],
    })
    expectStatus(deleteRes, 200)
    expect(deleteRes.json()).toEqual({ affected: 2 })
    const agentAfter = await api('GET', `/v1/agents/${agentId}`, tokenA)
    expectStatus(agentAfter, 200)
    expect(agentAfter.json()).toMatchObject({ tool_ids: [], mcp_ids: [] })
    const creds = await adminPool.query(
      `SELECT 1 FROM integration_credentials WHERE resource_id = ANY($1::uuid[])`,
      [[tool.id, mcp.id]],
    )
    expect(creds.rows).toHaveLength(0)
    const extensions = await adminPool.query(
      `SELECT
         (SELECT count(*)::int FROM tools WHERE resource_id = ANY($1::uuid[])) AS tools,
         (SELECT count(*)::int FROM mcp_servers WHERE resource_id = ANY($1::uuid[])) AS mcps`,
      [[tool.id, mcp.id]],
    )
    expect(extensions.rows[0]).toEqual({ tools: 0, mcps: 0 })
    expectStatus(await api('GET', `/v1/resources/${tool.id}`, tokenA), 404)
    expectStatus(await api('GET', `/v1/resources/${mcp.id}`, tokenA), 404)
  })
})
