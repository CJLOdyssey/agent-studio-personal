import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { randomUUID, randomBytes, createHash, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer, request as httpRequest } from 'node:http'
import { pathToFileURL } from 'node:url'

// Real-browser E2E for resource management, OpenAPI import, MCP API-key/OAuth
// connection tests, chat tool confirmation, definition limits, operator breaker
// and cross-user authorization. All network effects go through the real API/DB/
// Redis/Vault and real local HTTP/MCP/OAuth stub servers via injected transports.
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.TOOLS_MCP_E2E_OUT ?? `${ROOT}/docs/visual_baselines/tools_mcp_e2e`
const WEB = process.env.TOOLS_MCP_E2E_WEB_URL ?? 'http://127.0.0.1:14173'
const API_PORT = Number(process.env.TOOLS_MCP_E2E_API_PORT ?? 18082)
const API = `http://127.0.0.1:${API_PORT}`
const requireWeb = createRequire(`${ROOT}/apps/web/package.json`)
const { chromium } = requireWeb('@playwright/test')
const apiRequire = createRequire(`${ROOT}/apps/api/package.json`)
const { Pool } = apiRequire('pg')
const { Redis } = apiRequire('ioredis')

const env = {}
for (const line of readFileSync(`${ROOT}/.env.test`, 'utf8').split('\n')) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
  if (match) {
    const value = match[2].trim().replace(/^['"]|['"]$/g, '')
    env[match[1]] = value
    if (process.env[match[1]] === undefined) process.env[match[1]] = value
  }
}
const toolCertsDir =
  process.env.AGENTSTUDIO_TOOL_RUNNER_CERTS ??
  '/home/user/.local/share/agentstudio/tool-runner-certs'
if (
  !process.env.TOOL_RUNNER_URL &&
  existsSync(`${toolCertsDir}/client.pem`) &&
  existsSync(`${toolCertsDir}/client.key`) &&
  existsSync(`${toolCertsDir}/ca.pem`)
) {
  process.env.TOOL_RUNNER_URL = process.env.TOOL_RUNNER_URL ?? 'https://127.0.0.1:19443'
  process.env.TOOL_RUNNER_MTLS_CA_PATH = `${toolCertsDir}/ca.pem`
  process.env.TOOL_RUNNER_MTLS_CERT_PATH = `${toolCertsDir}/client.pem`
  process.env.TOOL_RUNNER_MTLS_KEY_PATH = `${toolCertsDir}/client.key`
  process.env.TOOL_RUNNER_TIMEOUT_MS = process.env.TOOL_RUNNER_TIMEOUT_MS ?? '65000'
}
mkdirSync(OUT, { recursive: true })

const { createApp } = await import(pathToFileURL(`${ROOT}/apps/api/dist/main.js`).href)
const { CaptureMailProvider } = await import(
  pathToFileURL(`${ROOT}/apps/api/dist/auth/mail-provider.js`).href
)
const { OpenAICompatibleAdapter } = await import(
  pathToFileURL(`${ROOT}/apps/api/dist/models/provider_adapter.js`).href
)
const { OutboundRequestError } = await import(
  pathToFileURL(`${ROOT}/apps/api/dist/models/outbound_url.js`).href
)
const platform = await import(pathToFileURL(`${ROOT}/packages/platform/dist/index.js`).href)
const worker = await import(
  pathToFileURL(`${ROOT}/apps/worker/dist/scheduled_tasks_executor.js`).href
)
const kmsConfig = {
  VAULT_ADDR: env.VAULT_ADDR,
  VAULT_TOKEN: env.VAULT_TOKEN,
  KMS_KEY_ID: env.KMS_KEY_ID,
}
const cipher = new platform.ProviderCredentialCipher(new platform.VaultTransitKms(kmsConfig))
const runtimePool = new Pool({ connectionString: env.DATABASE_URL, max: 6 })

const stamp = Date.now().toString(36)
const capture = new CaptureMailProvider()
const results = {
  started_at: new Date().toISOString(),
  stamp,
  checks: {},
  screenshots: [],
  api_state: {},
  console_errors: [],
  page_errors: [],
  dialogs: [],
}
const check = (name, ok, evidence) => {
  results.checks[name] = { ok: Boolean(ok), evidence }
  console.log('CHECK', name, Boolean(ok), String(evidence).slice(0, 360))
  if (!ok) throw new Error(`CHECK FAILED: ${name}: ${String(evidence).slice(0, 700)}`)
}

const adminPool = new Pool({ connectionString: env.MIGRATION_DATABASE_URL, max: 4 })
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
let runtime
let browser
let upstreamServer
let upstreamPort = 0
let toolServer
let toolPort = 0
let mcpServer
let mcpPort = 0
let auth
let authB
let page
const created = {
  userIds: [],
  emails: [],
  writeRequests: [],
  toolReadRequests: [],
  upstreamRequests: [],
  mcpCallRequests: [],
}
const mcpRuntime = {
  mcpRequests: [],
  authorizeRequests: [],
  tokenRequests: [],
  authCodes: new Map(),
  accessTokens: new Map(),
  tokenCounter: 0,
  callRequests: [],
}
const accessToken = () => auth.accessToken
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function apiCall(path, options = {}, token = accessToken()) {
  const method = options.method ?? (options.body ? 'POST' : 'GET')
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    'X-Request-Id': randomUUID(),
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(method !== 'GET' && method !== 'HEAD' ? { 'Idempotency-Key': randomUUID() } : {}),
    ...(options.headers || {}),
  }
  const res = await fetch(API + path, {
    ...options,
    method,
    headers,
    signal: AbortSignal.timeout(60000),
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }
  return { status: res.status, json, text, headers: res.headers }
}

async function loginFresh(email) {
  const ip = `198.51.100.${Math.floor(Math.random() * 220) + 20}`
  const sent = await fetch(`${API}/v1/auth/email/send`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': randomUUID(),
      'X-Forwarded-For': ip,
    },
    body: JSON.stringify({ email }),
  })
  if (sent.status !== 200) throw new Error(`send failed ${sent.status} ${await sent.text()}`)
  const code = capture.lastCodeFor(email)
  if (!code) throw new Error('captured verification code missing')
  const verify = await fetch(`${API}/v1/auth/email/verify`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': randomUUID(),
      'X-Forwarded-For': ip,
    },
    body: JSON.stringify({
      email,
      code,
      agree_terms: true,
      terms_version: '2026-12-01',
      privacy_version: '2026-12-01',
      ai_notice_version: '2026-12-01',
    }),
  })
  if (verify.status !== 200)
    throw new Error(`verify failed ${verify.status} ${await verify.text()}`)
  const json = await verify.json()
  const getSetCookie = verify.headers.getSetCookie?.bind(verify.headers)
  const rawCookies = getSetCookie
    ? getSetCookie()
    : [verify.headers.get('set-cookie')].filter(Boolean)
  const cookies = []
  for (const entry of rawCookies) {
    const [nameValue] = String(entry).split(';')
    const eq = nameValue.indexOf('=')
    if (eq <= 0) continue
    const attrs = String(entry)
      .split(';')
      .slice(1)
      .map((part) => part.trim())
    const pathAttr = attrs.find((part) => /^path=/i.test(part))?.slice(5) || '/'
    const cookie = {
      name: nameValue.slice(0, eq),
      value: decodeURIComponent(nameValue.slice(eq + 1)),
      path: pathAttr,
      domain: '127.0.0.1',
    }
    if (attrs.some((part) => /^httponly$/i.test(part))) cookie.httpOnly = true
    cookies.push(cookie)
  }
  created.emails.push(email)
  created.userIds.push(json.user.id)
  return { email, accessToken: json.access_token, user: json.user, cookies }
}

function sseChunk(delta, finishReason = null) {
  return JSON.stringify({
    id: 'chatcmpl-tools-mcp-e2e',
    object: 'chat.completion.chunk',
    created: 1_700_000_000,
    model: 'tools-mcp-e2e-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })
}

function lastUserContent(messages) {
  const user = [...(messages ?? [])].reverse().find((item) => item.role === 'user')
  return String(user?.content ?? '')
}

function localStreamTransport() {
  return (url, options) =>
    new Promise((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new OutboundRequestError('ABORTED', 'aborted before connect'))
        return
      }
      const target = new URL(url)
      let settled = false
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: upstreamPort,
          method: options.method,
          path: `${target.pathname}${target.search}`,
          headers: options.headers,
        },
        (res) => {
          settled = true
          const body = (async function* iterate() {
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
      const onAbort = () => {
        req.destroy()
        if (!settled) {
          settled = true
          reject(new OutboundRequestError('ABORTED', 'aborted'))
        }
      }
      if (options.signal.aborted) onAbort()
      else options.signal.addEventListener('abort', onAbort, { once: true })
      req.on('error', (error) => {
        if (!settled) {
          settled = true
          reject(new OutboundRequestError('NETWORK', error.message))
        }
      })
      if (options.body) req.write(options.body)
      req.end()
    })
}

function startUpstream() {
  let counter = 0
  let trialFailCount = 0
  upstreamServer = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      if (!req.url?.endsWith('/chat/completions')) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      let body = {}
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      } catch {
        body = {}
      }
      const messages = Array.isArray(body.messages) ? body.messages : []
      const tools = Array.isArray(body.tools) ? body.tools : []
      const toolNames = tools.map((item) => item?.function?.name ?? '')
      const last = messages[messages.length - 1]
      const userText = lastUserContent(messages)
      const nonStream = body.stream === false
      created.upstreamRequests.push({
        model: body.model ?? null,
        lastRole: last?.role ?? null,
        toolNames,
        userText: userText.slice(0, 140),
        stream: body.stream !== false,
      })
      if (!nonStream && userText.includes('TRIAL_FAIL_ONCE') && trialFailCount === 0) {
        trialFailCount += 1
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            error: { message: '模拟上游故障（仅首次）', type: 'invalid_request_error' },
          }),
        )
        return
      }
      let decision = { kind: 'content', content: '普通回复：已收到。' }
      if (last?.role === 'tool') {
        const toolContent = String(last.content ?? '')
        const answer = toolContent.includes('TOOL_CONFIRM_REQUIRED')
          ? '定时任务未执行需要确认的副作用工具，未修改外部数据。'
          : /创建|created/.test(toolContent)
            ? '写入已完成。'
            : /拒绝|denied|拒绝执行|未执行/.test(toolContent)
              ? '已按你的选择拒绝写入，未修改外部数据。'
              : /MCP_ECHO_RESULT:/.test(toolContent)
                ? 'MCP 调用完成，已返回回显结果。'
                : /healthy/.test(toolContent)
                  ? '查询完成，状态健康。'
                  : '工具已执行完成。'
        decision = { kind: 'content', content: answer }
      } else if (userText.includes('TRIAL_FAIL_ONCE')) {
        decision = { kind: 'content', content: '重试恢复成功，回复已生成。' }
      } else if (userText.includes('TRIAL_MCP_ECHO')) {
        const echoName = toolNames.find((name) => name.includes('echo')) ?? 'echo'
        counter += 1
        decision = {
          kind: 'tool',
          id: `call_e2e_mcp_${counter}_${Date.now()}`,
          name: echoName,
          arguments: '{"text":"trial-mcp-echo"}',
        }
      } else if (
        userText.includes('TOOL_CONFIRM_REQUIRED') ||
        userText.includes('TRIAL_WRITE') ||
        userText.includes('SCHED_WRITE')
      ) {
        const writeName = toolNames.find((name) => name.includes('write_item')) ?? 'write_item'
        counter += 1
        decision = {
          kind: 'tool',
          id: `call_e2e_write_${counter}_${Date.now()}`,
          name: writeName,
          arguments: '{"name":"浏览器验收写入"}',
        }
      } else if (
        userText.includes('READ_STATUS') ||
        userText.includes('TRIAL_READ') ||
        userText.includes('SCHED_READ')
      ) {
        const readName = toolNames.find((name) => name.includes('read_status')) ?? 'read_status'
        counter += 1
        decision = {
          kind: 'tool',
          id: `call_e2e_read_${counter}_${Date.now()}`,
          name: readName,
          arguments: '{}',
        }
      }
      if (nonStream) {
        res.writeHead(200, { 'content-type': 'application/json' })
        if (decision.kind === 'tool') {
          res.end(
            JSON.stringify({
              id: `chatcmpl_e2e_${Date.now()}`,
              object: 'chat.completion',
              model: body.model ?? 'e2e',
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: decision.id,
                        type: 'function',
                        function: { name: decision.name, arguments: decision.arguments },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
              usage: { prompt_tokens: 42, completion_tokens: 12 },
            }),
          )
        } else {
          res.end(
            JSON.stringify({
              id: `chatcmpl_e2e_${Date.now()}`,
              object: 'chat.completion',
              model: body.model ?? 'e2e',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: decision.content },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 42, completion_tokens: 18 },
            }),
          )
        }
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const send = (events) => {
        for (const event of events) res.write(`data: ${event}\n\n`)
        res.end('data: [DONE]\n\n')
      }
      if (decision.kind === 'tool') {
        send([
          sseChunk({
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: decision.id,
                type: 'function',
                function: { name: decision.name, arguments: decision.arguments },
              },
            ],
          }),
          sseChunk({}, 'tool_calls'),
        ])
        return
      }
      send([sseChunk({ role: 'assistant', content: decision.content }), sseChunk({}, 'stop')])
    })
  })
  return new Promise((resolve) => {
    upstreamServer.listen(0, '127.0.0.1', () => {
      upstreamPort = upstreamServer.address().port
      resolve()
    })
  })
}

function startToolServer() {
  toolServer = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      if (req.url?.startsWith('/status')) {
        created.toolReadRequests.push({ method: req.method, url: req.url })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, status: 'healthy' }))
        return
      }
      if (req.url?.startsWith('/write')) {
        created.writeRequests.push({ method: req.method, url: req.url, body })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, created: true, note: 'browser-e2e' }))
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end('{}')
    })
  })
  return new Promise((resolve) => {
    toolServer.listen(0, '127.0.0.1', () => {
      toolPort = toolServer.address().port
      resolve()
    })
  })
}

function s256(verifier) {
  return createHash('sha256').update(verifier).digest('base64url')
}

function jsonResponse(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

const DEFAULT_MCP_TOOLS = [
  {
    name: 'echo',
    description: 'Echo text',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  },
  {
    name: 'sum',
    description: 'Sum numbers',
    inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } } },
  },
]

function rpcResultFor(message, path) {
  if (message.id === undefined || message.id === null) return null
  if (message.method === 'initialize') {
    const requested =
      typeof message.params?.protocolVersion === 'string'
        ? message.params.protocolVersion
        : '2025-06-18'
    return {
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: path === '/mcp-oauth' ? 'OAuth 测试 MCP' : '本地测试 MCP',
          version: '1.0.0',
        },
      },
    }
  }
  if (message.method === 'tools/list') {
    return { jsonrpc: '2.0', id: message.id, result: { tools: DEFAULT_MCP_TOOLS } }
  }
  if (message.method === 'tools/call') {
    const args = message.params?.arguments ?? {}
    const toolName = message.params?.name ?? 'unknown'
    mcpRuntime.callRequests.push({ path, name: toolName, arguments: args })
    const text =
      toolName === 'echo'
        ? `MCP_ECHO_RESULT:${String(args.text ?? '')}`
        : toolName === 'sum'
          ? `SUM_RESULT:${Number(args.a ?? 0) + Number(args.b ?? 0)}`
          : `MCP_RESULT:${toolName}`
    return {
      jsonrpc: '2.0',
      id: message.id,
      result: { content: [{ type: 'text', text }], isError: false },
    }
  }
  return {
    jsonrpc: '2.0',
    id: message.id,
    error: { code: -32601, message: 'Method not found' },
  }
}

function startMcpServers() {
  const handle = (req, res, body) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const host = String(req.headers['x-e2e-host'] ?? req.headers.host ?? '').split(':')[0] ?? ''
    const path = url.pathname
    const method = req.method ?? 'GET'
    if (host === 'auth.example.test' && path === '/.well-known/oauth-authorization-server') {
      jsonResponse(res, 200, {
        issuer: 'https://auth.example.test',
        authorization_endpoint: 'https://auth.example.test/authorize',
        token_endpoint: 'https://auth.example.test/token',
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
        scopes_supported: ['mcp:read'],
      })
      return
    }
    if (
      host === 'oauthmcp.example.test' &&
      path === '/.well-known/oauth-protected-resource/mcp-oauth'
    ) {
      jsonResponse(res, 200, {
        resource: 'https://oauthmcp.example.test/mcp-oauth',
        authorization_servers: ['https://auth.example.test'],
        scopes_supported: ['mcp:read'],
        bearer_methods_supported: ['header'],
      })
      return
    }
    if (path.startsWith('/.well-known/')) {
      jsonResponse(res, 404, { error: 'not_found' })
      return
    }
    if (host === 'auth.example.test' && path === '/authorize' && method === 'GET') {
      mcpRuntime.authorizeRequests.push(url.searchParams)
      const redirectUri = url.searchParams.get('redirect_uri')
      const state = url.searchParams.get('state')
      const challenge = url.searchParams.get('code_challenge')
      const clientId = url.searchParams.get('client_id')
      if (
        !redirectUri ||
        !state ||
        !challenge ||
        !clientId ||
        url.searchParams.get('response_type') !== 'code' ||
        url.searchParams.get('code_challenge_method') !== 'S256'
      ) {
        jsonResponse(res, 400, { error: 'invalid_request' })
        return
      }
      const code = `auth-code-${randomBytes(8).toString('hex')}`
      mcpRuntime.authCodes.set(code, {
        challenge,
        redirectUri,
        clientId,
        resource: url.searchParams.get('resource'),
      })
      const target = new URL(redirectUri)
      target.searchParams.set('code', code)
      target.searchParams.set('state', state)
      res.writeHead(302, { location: target.toString() })
      res.end()
      return
    }
    if (host === 'auth.example.test' && path === '/token' && method === 'POST') {
      const params = new URLSearchParams(body)
      mcpRuntime.tokenRequests.push({ params, headers: req.headers })
      const clientId = params.get('client_id')
      const clientSecret = params.get('client_secret')
      if (clientId !== 'client-123' || clientSecret !== 'oauth-client-secret-xyz') {
        jsonResponse(res, 401, { error: 'invalid_client' })
        return
      }
      if (params.get('grant_type') !== 'authorization_code') {
        jsonResponse(res, 400, { error: 'unsupported_grant_type' })
        return
      }
      const code = params.get('code') ?? ''
      const pending = mcpRuntime.authCodes.get(code)
      const verifier = params.get('code_verifier') ?? ''
      if (
        !pending ||
        pending.clientId !== clientId ||
        pending.redirectUri !== (params.get('redirect_uri') ?? '') ||
        s256(verifier) !== pending.challenge
      ) {
        jsonResponse(res, 400, { error: 'invalid_grant' })
        return
      }
      mcpRuntime.authCodes.delete(code)
      mcpRuntime.tokenCounter += 1
      const access = `oauth-access-${mcpRuntime.tokenCounter}-${randomBytes(4).toString('hex')}`
      const refresh = `oauth-refresh-${mcpRuntime.tokenCounter}-${randomBytes(4).toString('hex')}`
      mcpRuntime.accessTokens.set(access, { clientId, revoked: false })
      jsonResponse(res, 200, {
        access_token: access,
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: refresh,
      })
      return
    }
    if (path.startsWith('/mcp')) {
      if (method === 'GET') {
        res.writeHead(405, { allow: 'POST' })
        res.end()
        return
      }
      if (method !== 'POST') {
        jsonResponse(res, 405, { error: 'method_not_allowed' })
        return
      }
      mcpRuntime.mcpRequests.push({
        host,
        method,
        path,
        search: url.search,
        headers: req.headers,
        body,
      })
      let message
      try {
        message = JSON.parse(body)
      } catch {
        jsonResponse(res, 400, { error: 'invalid_json' })
        return
      }
      const authorized = (() => {
        if (host === 'mcp.example.test' && path === '/mcp') {
          return req.headers['x-api-key'] === 'mcp-secret-key'
        }
        if (host === 'oauthmcp.example.test' && path === '/mcp-oauth') {
          const header =
            typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
          if (!header.startsWith('Bearer ')) return false
          const token = mcpRuntime.accessTokens.get(header.slice(7))
          return Boolean(token && !token.revoked)
        }
        return false
      })()
      if (!authorized) {
        jsonResponse(
          res,
          401,
          { error: 'unauthorized' },
          { 'www-authenticate': 'Bearer error="invalid_token"' },
        )
        return
      }
      if (message.method === 'notifications/initialized' || message.id === undefined) {
        res.writeHead(202)
        res.end()
        return
      }
      const response = rpcResultFor(message, path)
      jsonResponse(
        res,
        200,
        response ?? { jsonrpc: '2.0', id: message.id ?? 0, result: {} },
        message.method === 'initialize'
          ? { 'mcp-session-id': `session-${host}-${path.slice(1)}` }
          : {},
      )
      return
    }
    jsonResponse(res, 404, { error: 'not_found' })
  }
  mcpServer = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => handle(req, res, Buffer.concat(chunks).toString('utf8')))
  })
  return new Promise((resolve) => {
    mcpServer.listen(0, '127.0.0.1', () => {
      mcpPort = mcpServer.address().port
      resolve()
    })
  })
}

function toolTransport(url, options) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: toolPort,
        method: options.method,
        path: `${target.pathname}${target.search}`,
        headers: options.headers,
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        )
      },
    )
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

function mcpTransport(rawUrl, options) {
  return new Promise((resolve, reject) => {
    const target = new URL(rawUrl)
    const headers = {
      ...options.headers,
      host: target.host,
    }
    const bodyBuffer = options.body === undefined ? undefined : Buffer.from(options.body, 'utf8')
    if (bodyBuffer) headers['content-length'] = String(bodyBuffer.byteLength)
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: mcpPort,
        method: options.method ?? 'GET',
        path: `${target.pathname}${target.search}`,
        headers,
      },
      (res) => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: res,
          abort: () => req.destroy(),
        })
      },
    )
    const timer = setTimeout(() => req.destroy(new Error('outbound e2e timeout')), 8000)
    options.signal?.addEventListener('abort', () => req.destroy(new Error('aborted')))
    req.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    req.on('response', () => clearTimeout(timer))
    if (bodyBuffer) req.write(bodyBuffer)
    req.end()
  })
}

const dnsLookup = async () => [{ address: '93.184.216.34', family: 4 }]

async function shot(page, name) {
  const file = `${OUT}/${name}.png`
  await page.screenshot({ path: file, fullPage: false })
  results.screenshots.push(name)
}

async function loginPage(context, authState) {
  await context.addCookies(authState.cookies)
  const p = await context.newPage()
  p.setDefaultTimeout(30000)
  p.on('console', (msg) => {
    if (msg.type() !== 'error') return
    results.console_errors.push(msg.text().slice(0, 240))
  })
  p.on('pageerror', (err) => results.page_errors.push(err.message.slice(0, 240)))
  p.on('dialog', async (dialog) => {
    results.dialogs.push({ type: dialog.type(), message: dialog.message() })
    await dialog.dismiss().catch(() => undefined)
  })
  return p
}

async function waitResources(page, tab) {
  await page.goto(`${WEB}/resources?tab=${tab}`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: '资源库' }).waitFor()
  await page.waitForFunction(() => !document.body.innerText.includes('正在加载资源'), null, {
    timeout: 20000,
  })
}

function resourceCard(page, name) {
  return page.locator('article').filter({ hasText: name }).first()
}

async function main() {
  await startUpstream()
  await startToolServer()
  await startMcpServers()
  const createRuntimeApp = () =>
    createApp({
      mailProvider: capture,
      chat: {
        adapter: new OpenAICompatibleAdapter(undefined, localStreamTransport()),
        streamTimeouts: { connectMs: 1000, firstTokenMs: 3000, idleMs: 1500, totalMs: 20000 },
        retryDelayMs: 5,
        heartbeatMs: 60,
      },
      tools: {
        transport: toolTransport,
        dnsLookup,
        timeoutMs: 5000,
      },
      mcp: {
        transport: mcpTransport,
        dnsLookup,
        timeoutMs: 5000,
        publicOrigin: 'https://app.example.test',
        oauthFallbackEndpoints: {
          authorizeUrl: 'https://auth.example.test/authorize',
          tokenUrl: 'https://auth.example.test/token',
        },
      },
    })
  runtime = await createRuntimeApp()
  await runtime.app.listen(API_PORT, '127.0.0.1')
  for (const pattern of ['auth:rl:*', 'mcp:oauth:state:*']) {
    const stale = await redis.keys(pattern)
    if (stale.length > 0) await redis.del(...stale)
  }

  auth = await loginFresh(`tools.mcp.e2e.${stamp}@example.test`)
  authB = await loginFresh(`tools.mcp.other.${stamp}@example.test`)
  const providerRes = await apiCall('/v1/providers', {
    method: 'POST',
    body: JSON.stringify({
      vendor_option: 'deepseek',
      api_key: 'sk-tools-mcp-e2e-provider-key-abcdef1234567890',
      verify: false,
    }),
  })
  check('provider_created', providerRes.status === 201, providerRes.status)
  const providerId = providerRes.json.id
  await adminPool.query(
    `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
    [providerId],
  )
  const modelRes = await apiCall('/v1/models', {
    method: 'POST',
    body: JSON.stringify({
      name: '工具验收模型',
      provider_id: providerId,
      model_key: 'tools-mcp-e2e-model',
      type: 'chat',
      capabilities: {
        supports_streaming: true,
        supports_tools: true,
        context_window: 32000,
        max_output_tokens: 2048,
      },
    }),
  })
  check('model_created', modelRes.status === 201, modelRes.text.slice(0, 200))
  const model = modelRes.json

  browser = await chromium.launch({
    executablePath: '/usr/local/bin/chromium',
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  await context.route('https://auth.example.test/**', async (route) => {
    const requestUrl = new URL(route.request().url())
    const local = await fetch(
      `http://127.0.0.1:${mcpPort}${requestUrl.pathname}${requestUrl.search}`,
      {
        redirect: 'manual',
        headers: { 'x-e2e-host': requestUrl.host },
      },
    )
    const location = local.headers.get('location')
    if (local.status === 302 && location) {
      const next = new URL(location)
      if (
        next.origin === 'https://app.example.test' &&
        next.pathname === '/v1/oauth/mcp/callback'
      ) {
        const callback = await fetch(`http://127.0.0.1:${API_PORT}${next.pathname}${next.search}`, {
          redirect: 'manual',
        })
        const callbackLocation = callback.headers.get('location')
        results.api_state.oauthCallbackRedirect = callbackLocation
        if (callback.status === 302 && callbackLocation) {
          const rewritten = new URL(callbackLocation)
          await route.fulfill({
            status: 302,
            headers: { location: `${WEB}${rewritten.pathname}${rewritten.search}` },
          })
          return
        }
        await route.fulfill({ status: callback.status, body: await callback.text() })
        return
      }
      await route.fulfill({ status: 302, headers: { location } })
      return
    }
    await route.fulfill({
      status: local.status,
      headers: { 'content-type': 'application/json' },
      body: await local.text(),
    })
  })
  page = await loginPage(context, auth)
  page.setDefaultTimeout(30000)

  // 1) Custom tool creation + real connection/call through injected transport.
  await waitResources(page, 'tools')
  await page.getByRole('button', { name: '新建工具' }).first().click()
  let dialog = page.getByRole('dialog')
  await dialog.getByLabel('工具名称').fill('服务状态工具')
  await dialog.getByRole('radio', { name: /自定义工具/ }).check()
  await dialog.getByLabel('工具 Base URL').fill('https://api.example.com')
  await dialog.getByLabel('工具 1 名称').fill('read_status')
  await dialog.getByLabel('工具 1 路径').fill('/status')
  await dialog.getByLabel('工具 1 说明').fill('读取服务健康状态')
  await dialog.getByRole('button', { name: '添加工具' }).click()
  await dialog.getByLabel('工具 2 名称').fill('write_item')
  await dialog.getByLabel('工具 2 方法').selectOption('POST')
  await dialog.getByLabel('工具 2 路径').fill('/write')
  await dialog.getByLabel('工具 2 说明').fill('写入一条项目记录，需要确认')
  await dialog
    .getByLabel('工具 2 参数 Schema')
    .fill('{"type":"object","properties":{"name":{"type":"string"}},"required":["name"]}')
  const createToolWait = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/v1/resources' && r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '创建工具' }).click()
  const createToolRes = await createToolWait
  check(
    'custom_tool_created_via_ui',
    createToolRes.status() === 201,
    `${createToolRes.status()} ${(await createToolRes.text()).slice(0, 180)}`,
  )
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)
  await resourceCard(page, '服务状态工具').waitFor()
  const resourcesAfterCustom = await apiCall('/v1/resources')
  const customTool = (resourcesAfterCustom.json?.items ?? []).find((r) => r.name === '服务状态工具')
  check(
    'custom_tool_persisted_with_two_definitions',
    Boolean(customTool) &&
      customTool.tool?.tool_kind === 'custom' &&
      customTool.tool?.tool_definitions?.length === 2 &&
      customTool.status === 'enabled',
    JSON.stringify({
      id: customTool?.id,
      status: customTool?.status,
      defs: customTool?.tool?.tool_definitions?.map((d) => d.name),
    }),
  )
  await resourceCard(page, '服务状态工具')
    .getByRole('button', { name: '编辑', exact: true })
    .click()
  dialog = page.getByRole('dialog')
  const connTestWait = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === `/v1/resources/${customTool.id}/tools/test` &&
      r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '测试连接' }).click()
  const connTestRes = await connTestWait
  await dialog.getByTestId('tool-test-result').waitFor()
  const connTestText = await dialog.getByTestId('tool-test-result').innerText()
  check(
    'custom_tool_connection_test_ui',
    connTestRes.status() === 200 && connTestText.includes('测试结果：通过'),
    `${connTestRes.status()} ${connTestText.slice(0, 160)}`,
  )
  const callTestWait = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === `/v1/resources/${customTool.id}/tools/test` &&
      r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '测试调用' }).click()
  const callTestRes = await callTestWait
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="tool-test-result"]')
        ?.textContent?.includes('测试结果：通过'),
    null,
    { timeout: 15000 },
  )
  const callTestText = await dialog.getByTestId('tool-test-result').innerText()
  check(
    'custom_tool_real_call_ui',
    callTestRes.status() === 200 &&
      created.toolReadRequests.some((item) => item.url.startsWith('/status')) &&
      callTestText.includes('healthy'),
    `${callTestRes.status()} ${callTestText.slice(0, 160)} hits=${created.toolReadRequests.length}`,
  )
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)
  await shot(page, 'resources_tools_created_1440_light')

  // 2) OpenAPI paste import via UI.
  await page.getByRole('button', { name: '新建工具' }).first().click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('工具名称').fill('库存 OpenAPI 工具')
  await dialog.getByRole('radio', { name: /OpenAPI 工具/ }).check()
  await dialog.getByLabel('OpenAPI 文档内容').fill(`openapi: 3.0.3
info:
  title: Inventory API
  version: 1.0.0
servers:
  - url: https://api.example.com
paths:
  /inventory:
    get:
      operationId: get_inventory
      summary: 查询库存
      responses:
        '200':
          description: ok
  /reserve:
    post:
      operationId: reserve_stock
      summary: 预留库存
      responses:
        '200':
          description: ok
`)
  const createOpenApiWait = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/v1/resources' && r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '创建工具' }).click()
  const createOpenApiRes = await createOpenApiWait
  check(
    'openapi_tool_created_via_ui',
    createOpenApiRes.status() === 201,
    `${createOpenApiRes.status()} ${(await createOpenApiRes.text()).slice(0, 180)}`,
  )
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)
  await resourceCard(page, '库存 OpenAPI 工具').waitFor()
  const resourcesAfterOpenApi = await apiCall('/v1/resources')
  const openApiTool = (resourcesAfterOpenApi.json?.items ?? []).find(
    (r) => r.name === '库存 OpenAPI 工具',
  )
  check(
    'openapi_tool_has_two_operations',
    Boolean(openApiTool) &&
      openApiTool.tool?.tool_kind === 'http_api' &&
      openApiTool.tool?.tool_definitions?.length === 2,
    JSON.stringify(openApiTool?.tool?.tool_definitions?.map((d) => d.name)),
  )
  await resourceCard(page, '库存 OpenAPI 工具')
    .getByRole('button', { name: '编辑', exact: true })
    .click()
  dialog = page.getByRole('dialog')
  const openApiEditText = await dialog.innerText()
  check(
    'openapi_edit_shows_import_summary',
    openApiEditText.includes('已识别 2 个操作'),
    openApiEditText.slice(0, 180),
  )
  await shot(page, 'resources_openapi_edit_1440_light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)

  // 3) MCP API key connection test + refresh tools via UI.
  await page.goto(`${WEB}/resources?tab=mcp`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: '资源库' }).waitFor()
  await page
    .getByRole('button', { name: /新建\s*MCP 服务/ })
    .first()
    .click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('MCP 服务名称').fill('本地 API Key MCP')
  await dialog.getByLabel('MCP 鉴权方式').selectOption('api_key')
  await dialog.getByLabel('MCP 服务地址').fill('https://mcp.example.test/mcp')
  await dialog.getByLabel('MCP API Key 参数名').fill('X-API-Key')
  await dialog.getByLabel('MCP API Key', { exact: true }).fill('mcp-secret-key')
  const createMcpWait = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/v1/resources' && r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '创建 MCP 服务' }).click()
  const createMcpRes = await createMcpWait
  check(
    'mcp_api_key_created_via_ui',
    createMcpRes.status() === 201,
    `${createMcpRes.status()} ${(await createMcpRes.text()).slice(0, 180)}`,
  )
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)
  await resourceCard(page, '本地 API Key MCP').waitFor()
  const resourcesAfterMcp = await apiCall('/v1/resources')
  const mcpApiKey = (resourcesAfterMcp.json?.items ?? []).find((r) => r.name === '本地 API Key MCP')
  check(
    'mcp_api_key_persisted_pending',
    Boolean(mcpApiKey) && mcpApiKey.mcp?.connection_status === 'pending',
    mcpApiKey?.mcp?.connection_status,
  )
  await resourceCard(page, '本地 API Key MCP')
    .getByRole('button', { name: '编辑', exact: true })
    .click()
  dialog = page.getByRole('dialog')
  const mcpTestWait = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === `/v1/resources/${mcpApiKey.id}/test` &&
      r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '测试连接' }).click()
  const mcpTestRes = await mcpTestWait
  await dialog.getByTestId('mcp-action-result').waitFor()
  const mcpTestText = await dialog.getByTestId('mcp-action-result').innerText()
  check(
    'mcp_api_key_connect_test_ui',
    mcpTestRes.status() === 200 &&
      mcpTestText.includes('工具 2 个') &&
      mcpTestText.includes('本地测试 MCP'),
    `${mcpTestRes.status()} ${mcpTestText.slice(0, 180)}`,
  )
  const mcpRefreshWait = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === `/v1/resources/${mcpApiKey.id}/mcp/refresh-tools` &&
      r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '刷新工具' }).click()
  const mcpRefreshRes = await mcpRefreshWait
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="mcp-action-result"]')
        ?.textContent?.includes('共发现 2 个工具'),
    null,
    { timeout: 15000 },
  )
  check('mcp_refresh_tools_ui', mcpRefreshRes.status() === 200, mcpRefreshRes.status())
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)
  await resourceCard(page, '本地 API Key MCP').waitFor()
  await resourceCard(page, '本地 API Key MCP')
    .getByRole('button', { name: '编辑', exact: true })
    .click()
  dialog = page.getByRole('dialog')
  await dialog.locator('label').filter({ hasText: 'echo' }).waitFor()
  await dialog
    .locator('label')
    .filter({ hasText: 'echo' })
    .locator('input[type="checkbox"]')
    .check()
  const mcpToolsSaveWait = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === `/v1/resources/${mcpApiKey.id}` &&
      r.request().method() === 'PATCH',
  )
  await dialog.getByRole('button', { name: '保存修改' }).click()
  const mcpToolsSaveRes = await mcpToolsSaveWait
  const mcpToolsSaveBody = await mcpToolsSaveRes.json().catch(() => ({}))
  check(
    'mcp_tool_enabled_and_saved',
    mcpToolsSaveRes.status() === 200 &&
      (mcpToolsSaveBody.mcp?.tools ?? []).some((tool) => tool.name === 'echo' && tool.enabled),
    `${mcpToolsSaveRes.status()} ${JSON.stringify(mcpToolsSaveBody.mcp?.tools ?? [])}`,
  )
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)
  await resourceCard(page, '本地 API Key MCP').waitFor()
  const mcpConnectedText = await resourceCard(page, '本地 API Key MCP').innerText()
  check(
    'mcp_connected_card_visible',
    mcpConnectedText.includes('已连接') && mcpConnectedText.includes('2 个工具'),
    mcpConnectedText.replace(/\s+/g, ' ').slice(0, 200),
  )
  check(
    'mcp_api_key_never_rendered',
    !(await page.locator('body').innerText()).includes('mcp-secret-key') &&
      !(await page.locator('body').innerHTML()).includes('mcp-secret-key'),
    'secret absent from DOM',
  )
  results.api_state.mcpApiKeyId = mcpApiKey.id

  // 4) MCP OAuth 2.0 real discovery + PKCE + browser redirect callback via UI.
  await page
    .getByRole('button', { name: /新建\s*MCP 服务/ })
    .first()
    .click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('MCP 服务名称').fill('本地 OAuth MCP')
  await dialog.getByLabel('MCP 鉴权方式').selectOption('oauth2')
  await dialog.getByLabel('MCP 服务地址').fill('https://oauthmcp.example.test/mcp-oauth')
  await dialog.getByLabel('OAuth Client ID').fill('client-123')
  await dialog.getByLabel('OAuth Client Secret').fill('oauth-client-secret-xyz')
  await dialog.getByLabel('OAuth Scopes').fill('mcp:read')
  const createOauthMcpWait = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/v1/resources' && r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '创建 MCP 服务' }).click()
  const createOauthMcpRes = await createOauthMcpWait
  check('mcp_oauth_created_via_ui', createOauthMcpRes.status() === 201, createOauthMcpRes.status())
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)
  await resourceCard(page, '本地 OAuth MCP').waitFor()
  const resourcesAfterOAuthCreate = await apiCall('/v1/resources')
  const mcpOAuth = (resourcesAfterOAuthCreate.json?.items ?? []).find(
    (r) => r.name === '本地 OAuth MCP',
  )
  check(
    'mcp_oauth_persisted_pending',
    Boolean(mcpOAuth) &&
      mcpOAuth.mcp?.auth_type === 'oauth2' &&
      mcpOAuth.mcp?.oauth_status === 'pending' &&
      !JSON.stringify(mcpOAuth).includes('oauth-client-secret-xyz'),
    `${mcpOAuth?.mcp?.oauth_status}`,
  )
  results.api_state.mcpOAuthId = mcpOAuth.id
  await resourceCard(page, '本地 OAuth MCP')
    .getByRole('button', { name: '编辑', exact: true })
    .click()
  dialog = page.getByRole('dialog')
  await Promise.all([
    page.waitForURL(
      (url) =>
        url.origin === WEB &&
        url.pathname === '/resources' &&
        url.searchParams.get('oauth') === 'success',
      {
        timeout: 30000,
      },
    ),
    dialog.getByRole('button', { name: 'OAuth 授权' }).click(),
  ])
  await page.getByRole('heading', { name: '资源库' }).waitFor()
  await page.waitForFunction(() => !document.body.innerText.includes('正在加载资源'), null, {
    timeout: 20000,
  })
  await resourceCard(page, '本地 OAuth MCP').waitFor()
  const oauthCardText = await resourceCard(page, '本地 OAuth MCP').innerText()
  const oauthViewAfter = await apiCall(`/v1/resources/${mcpOAuth.id}`)
  const oauthAuthorize = mcpRuntime.authorizeRequests[0]
  const oauthTokenReq = mcpRuntime.tokenRequests.find(
    (item) => item.params.get('grant_type') === 'authorization_code',
  )
  check(
    'mcp_oauth_authorize_redirect_has_pkce_and_state',
    Boolean(oauthAuthorize) &&
      oauthAuthorize.get('code_challenge_method') === 'S256' &&
      oauthAuthorize.get('code_challenge')?.length === 43 &&
      oauthAuthorize.get('state')?.length === 43 &&
      oauthAuthorize.get('redirect_uri') === 'https://app.example.test/v1/oauth/mcp/callback' &&
      oauthAuthorize.get('scope') === 'mcp:read',
    JSON.stringify({
      challenge: oauthAuthorize?.get('code_challenge'),
      redirect: oauthAuthorize?.get('redirect_uri'),
    }),
  )
  check(
    'mcp_oauth_token_exchange_pkce_real',
    Boolean(oauthTokenReq) &&
      oauthTokenReq.params.get('client_id') === 'client-123' &&
      oauthTokenReq.params.get('client_secret') === 'oauth-client-secret-xyz' &&
      s256(oauthTokenReq.params.get('code_verifier') ?? '') ===
        oauthAuthorize?.get('code_challenge'),
    `tokenReq=${Boolean(oauthTokenReq)}`,
  )
  check(
    'mcp_oauth_browser_callback_connected',
    results.api_state.oauthCallbackRedirect ===
      'https://app.example.test/resources?tab=mcp&oauth=success' &&
      oauthCardText.includes('已连接') &&
      oauthCardText.includes('2 个工具') &&
      oauthViewAfter.status === 200 &&
      oauthViewAfter.json?.mcp?.oauth_status === 'authorized' &&
      oauthViewAfter.json?.mcp?.connection_status === 'connected' &&
      !JSON.stringify(oauthViewAfter.json).includes('oauth-access-') &&
      !JSON.stringify(oauthViewAfter.json).includes('oauth-client-secret-xyz'),
    JSON.stringify({
      redirect: results.api_state.oauthCallbackRedirect,
      card: oauthCardText.replace(/\s+/g, ' ').slice(0, 160),
      status: oauthViewAfter.json?.mcp?.oauth_status,
    }),
  )
  check(
    'mcp_oauth_bearer_used_against_mcp_server',
    mcpRuntime.mcpRequests.some(
      (entry) =>
        entry.path === '/mcp-oauth' &&
        String(entry.headers.authorization ?? '').startsWith('Bearer oauth-access-'),
    ),
    `requests=${mcpRuntime.mcpRequests.filter((r) => r.path === '/mcp-oauth').length}`,
  )
  check(
    'mcp_oauth_state_consumed',
    (await redis.keys('mcp:oauth:state:*')).length === 0,
    'no remaining oauth state keys',
  )
  await resourceCard(page, '本地 OAuth MCP')
    .getByRole('button', { name: '编辑', exact: true })
    .click()
  dialog = page.getByRole('dialog')
  const oauthEditText = await dialog.innerText()
  check(
    'mcp_oauth_authorized_visible_in_ui',
    oauthEditText.includes('OAuth 授权状态：authorized') &&
      oauthEditText.includes('连接状态：已连接'),
    oauthEditText.replace(/\s+/g, ' ').slice(0, 220),
  )
  await shot(page, 'resources_mcp_oauth_authorized_1440_light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)
  await shot(page, 'resources_mcp_connected_1440_light')

  // 5) Tool definition limit rejection surfaced in the UI.
  await waitResources(page, 'tools')
  await page.getByRole('button', { name: '新建工具' }).first().click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('工具名称').fill('超限自定义工具')
  await dialog.getByRole('radio', { name: /自定义工具/ }).check()
  await dialog.getByLabel('工具 Base URL').fill('https://api.example.com')
  for (let index = 0; index < 20; index += 1) {
    if (index > 0) await dialog.getByRole('button', { name: '添加工具' }).click()
    await dialog.getByLabel(`工具 ${index + 1} 名称`).fill(`limit_tool_${index}`)
    await dialog.getByLabel(`工具 ${index + 1} 路径`).fill(`/limit/${index}`)
    await dialog.getByLabel(`工具 ${index + 1} 说明`).fill('汉'.repeat(450))
  }
  const overLimitWait = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/v1/resources' && r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '创建工具' }).click()
  const overLimitRes = await overLimitWait
  const overLimitBody = await overLimitRes.json().catch(() => ({}))
  await dialog.getByRole('alert').first().waitFor()
  const overLimitUiText = await dialog.innerText()
  check(
    'tool_definition_limit_rejected_and_shown_in_ui',
    overLimitRes.status() === 400 &&
      overLimitBody?.error?.code === 'TOOL_DEFINITION_LIMIT_EXCEEDED' &&
      overLimitUiText.includes('绑定的工具过多或定义过长'),
    `${overLimitRes.status()} ${overLimitBody?.error?.code} uiHasLimit=${overLimitUiText.includes('绑定的工具过多')}`,
  )
  await shot(page, 'resources_tool_limit_error_1440_light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)
  const afterLimitList = await apiCall('/v1/resources')
  check(
    'over_limit_resource_not_created',
    !(afterLimitList.json?.items ?? []).some((r) => r.name === '超限自定义工具'),
    'not persisted',
  )

  // 6) Operator breaker: real 503 on test call, resource management remains available.
  await resourceCard(page, '服务状态工具')
    .getByRole('button', { name: '编辑', exact: true })
    .click()
  dialog = page.getByRole('dialog')
  runtime.config.TOOL_EXECUTION_ENABLED = false
  const breakerWait = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === `/v1/resources/${customTool.id}/tools/test` &&
      r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '测试调用' }).click()
  const breakerRes = await breakerWait
  const breakerBody = await breakerRes.json().catch(() => ({}))
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="tool-test-result"]')?.textContent?.includes('测试失败'),
    null,
    { timeout: 15000 },
  )
  const breakerUiText = await dialog.getByTestId('tool-test-result').innerText()
  check(
    'tool_breaker_blocks_debug_call_ui',
    breakerRes.status() === 503 &&
      breakerBody?.error?.code === 'TOOL_EXECUTION_DISABLED' &&
      breakerUiText.includes('运维断路器'),
    `${breakerRes.status()} ${breakerUiText.slice(0, 160)}`,
  )
  const breakerAudit = await adminPool.query(
    `SELECT result::text AS result, metadata FROM audit_logs
     WHERE user_id = $1 AND action = 'tool.debug' AND metadata->>'error_code' = 'TOOL_EXECUTION_DISABLED'
     ORDER BY ts DESC LIMIT 1`,
    [auth.user.id],
  )
  check(
    'tool_breaker_audited_blocked_without_secret',
    breakerAudit.rows[0]?.result === 'blocked' &&
      JSON.stringify(breakerAudit.rows[0]?.metadata).includes('TOOL_EXECUTION_DISABLED') &&
      !JSON.stringify(breakerAudit.rows[0]?.metadata).includes('sk-tools-mcp'),
    JSON.stringify(breakerAudit.rows[0] ?? null),
  )
  await shot(page, 'resources_tool_breaker_1440_light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)
  runtime.config.TOOL_EXECUTION_ENABLED = true
  await resourceCard(page, '服务状态工具')
    .getByRole('button', { name: '编辑', exact: true })
    .click()
  dialog = page.getByRole('dialog')
  const recoverWait = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === `/v1/resources/${customTool.id}/tools/test` &&
      r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '测试调用' }).click()
  const recoverRes = await recoverWait
  check('tool_breaker_recovery_test_ok', recoverRes.status() === 200, recoverRes.status())
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)

  // 7) Agent binding + browser chat: read-only auto-execute, deny, approve.
  const agentCreate = await apiCall('/v1/agents', {
    method: 'POST',
    body: JSON.stringify({ name: '工具验收助手', description: '浏览器端到端验收助手' }),
  })
  check('agent_created', agentCreate.status === 201, agentCreate.status)
  const agentId = agentCreate.json.id
  const agentPatch = await apiCall(`/v1/agents/${agentId}`, {
    method: 'PATCH',
    body: JSON.stringify({
      system_prompt: '你是严谨的工具验收助手。',
      model_id: model.id,
      tool_ids: [customTool.id],
    }),
  })
  check(
    'agent_bound_model_and_tool',
    agentPatch.status === 200 &&
      agentPatch.json?.model_id === model.id &&
      (agentPatch.json?.tool_ids ?? []).includes(customTool.id),
    `${agentPatch.status} ${agentPatch.text.slice(0, 160)}`,
  )
  results.api_state.agentId = agentId

  // 7a) Read-only auto execution.
  await page.goto(`${WEB}/chat`, { waitUntil: 'domcontentloaded' })
  await page.locator('#chat-agent-select').waitFor()
  await page.waitForFunction(
    () => (document.querySelector('#chat-agent-select')?.options?.length ?? 0) > 1,
    null,
    { timeout: 15000 },
  )
  await page.locator('#chat-agent-select').selectOption(agentId)
  check(
    'chat_agent_selector_visible_and_selected',
    (await page.locator('#chat-agent-select').inputValue()) === agentId &&
      (await page.locator('#chat-model-select').inputValue()) === model.id,
    'selector selected and model auto-filled',
  )
  await page.locator('#chat-input-home').fill('READ_STATUS 请检查服务状态')
  await page.getByRole('button', { name: '发送' }).click()
  await page.waitForURL(/\/chat\/[0-9a-f-]{36}/, { timeout: 20000 })
  const readonlyConversationId = page.url().split('/chat/')[1]
  await page.waitForFunction(
    () => {
      const nodes = document.querySelectorAll('article[data-role="assistant"]')
      const last = nodes[nodes.length - 1]
      return Boolean(last?.textContent?.includes('查询完成，状态健康'))
    },
    null,
    { timeout: 30000 },
  )
  await page.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === '停止',
      ),
    null,
    { timeout: 30000 },
  )
  const readonlyText = await page.locator('article[data-role="assistant"]').last().innerText()
  const readonlyCalls = await adminPool.query(
    `SELECT status::text AS status, confirmation_status::text AS confirmation_status
     FROM tool_calls WHERE user_id = $1 AND conversation_id = $2 AND tool_name = 'read_status'`,
    [auth.user.id, readonlyConversationId],
  )
  check(
    'chat_readonly_tool_auto_executed_in_browser',
    readonlyText.includes('执行成功') &&
      readonlyText.includes('查询完成，状态健康') &&
      created.toolReadRequests.length >= 2 &&
      readonlyCalls.rows[0]?.status === 'succeeded' &&
      readonlyCalls.rows[0]?.confirmation_status === 'not_required',
    `${readonlyText.replace(/\s+/g, ' ').slice(0, 180)} db=${JSON.stringify(readonlyCalls.rows)}`,
  )
  const convView = await apiCall(`/v1/conversations/${readonlyConversationId}`)
  check(
    'conversation_records_agent_snapshot',
    convView.status === 200 &&
      convView.json?.agent_id === agentId &&
      convView.json?.agent_name_snapshot === '工具验收助手',
    `${convView.json?.agent_id} ${convView.json?.agent_name_snapshot}`,
  )
  const threadHasAgentChip = (await page.locator('body').innerText()).includes(
    '智能体：工具验收助手',
  )
  check('thread_agent_chip_visible', threadHasAgentChip, 'thread shows bound agent')

  // 7b) Deny path: confirmation card visible, deny executes nothing.
  await page.goto(`${WEB}/chat`, { waitUntil: 'domcontentloaded' })
  await page.locator('#chat-agent-select').waitFor()
  await page.waitForFunction(
    () => (document.querySelector('#chat-agent-select')?.options?.length ?? 0) > 1,
    null,
    { timeout: 15000 },
  )
  await page.locator('#chat-agent-select').selectOption(agentId)
  await page.locator('#chat-input-home').fill('TOOL_CONFIRM_REQUIRED 请写入项目记录（拒绝用例）')
  const writesBeforeDeny = created.writeRequests.length
  await page.getByRole('button', { name: '发送' }).click()
  await page.waitForURL(/\/chat\/[0-9a-f-]{36}/, { timeout: 20000 })
  const denyConversationId = page.url().split('/chat/')[1]
  await page.getByRole('button', { name: '拒绝' }).waitFor({ timeout: 20000 })
  const pendingCardText = await page.locator('article[data-role="assistant"]').last().innerText()
  check(
    'confirm_card_pending_in_browser_with_ttl',
    pendingCardText.includes('write_item') &&
      pendingCardText.includes('需确认') &&
      /确认剩余 [0-2]:\d{2}/.test(pendingCardText) &&
      created.writeRequests.length === writesBeforeDeny,
    pendingCardText.replace(/\s+/g, ' ').slice(0, 220),
  )
  const pendingExchange = {
    users: await page.locator('article[data-role="user"]').count(),
    assistants: await page.locator('article[data-role="assistant"]').count(),
    hasRecoveryPlaceholder: (await page.locator('body').innerText()).includes('正在恢复生成'),
  }
  check(
    'chat_pending_renders_single_exchange',
    pendingExchange.users === 1 &&
      pendingExchange.assistants === 1 &&
      !pendingExchange.hasRecoveryPlaceholder,
    JSON.stringify(pendingExchange),
  )
  await shot(page, 'chat_tool_confirm_pending_1440_light')
  const denyConfirmWait = page.waitForResponse(
    (r) => /\/v1\/tool-calls\/[^/]+\/confirm$/.test(r.url()) && r.request().method() === 'POST',
  )
  await page.getByRole('button', { name: '拒绝' }).click()
  const denyConfirmRes = await denyConfirmWait
  await page.waitForFunction(
    () => {
      const nodes = document.querySelectorAll('article[data-role="assistant"]')
      const last = nodes[nodes.length - 1]
      return (
        Boolean(last?.textContent?.includes('已拒绝')) && !last?.textContent?.includes('确认剩余')
      )
    },
    null,
    { timeout: 20000 },
  )
  await page.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === '停止',
      ),
    null,
    { timeout: 20000 },
  )
  const denyRow = await adminPool.query(
    `SELECT id, status::text AS status, confirmation_status::text AS confirmation_status, error_code
     FROM tool_calls WHERE user_id = $1 AND conversation_id = $2 AND tool_name = 'write_item'
     ORDER BY created_at DESC LIMIT 1`,
    [auth.user.id, denyConversationId],
  )
  const denyAudit = await adminPool.query(
    `SELECT result::text AS result FROM audit_logs
     WHERE user_id = $1 AND action = 'tool.call' AND metadata->>'call_id' = $2`,
    [auth.user.id, denyRow.rows[0]?.id],
  )
  check(
    'confirm_deny_blocks_write_and_persists_audit',
    denyConfirmRes.status() === 200 &&
      created.writeRequests.length === writesBeforeDeny &&
      denyRow.rows[0]?.status === 'denied' &&
      denyRow.rows[0]?.confirmation_status === 'denied' &&
      denyAudit.rows.some((row) => row.result === 'blocked'),
    `${denyConfirmRes.status()} writes=${created.writeRequests.length} db=${JSON.stringify(denyRow.rows[0])} audits=${JSON.stringify(denyAudit.rows)}`,
  )
  await shot(page, 'chat_tool_denied_1440_light')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(
    () => {
      const nodes = document.querySelectorAll('article[data-role="assistant"]')
      const last = nodes[nodes.length - 1]
      return Boolean(last?.textContent?.includes('已拒绝'))
    },
    null,
    { timeout: 20000 },
  )
  check('confirm_deny_restored_after_reload', true, 'denied card persists after reload')

  // 7c) Approve path: exactly one write, persisted and audited.
  await page.goto(`${WEB}/chat`, { waitUntil: 'domcontentloaded' })
  await page.locator('#chat-agent-select').waitFor()
  await page.waitForFunction(
    () => (document.querySelector('#chat-agent-select')?.options?.length ?? 0) > 1,
    null,
    { timeout: 15000 },
  )
  await page.locator('#chat-agent-select').selectOption(agentId)
  await page.locator('#chat-input-home').fill('TOOL_CONFIRM_REQUIRED 请写入项目记录（批准用例）')
  const writesBeforeApprove = created.writeRequests.length
  await page.getByRole('button', { name: '发送' }).click()
  await page.waitForURL(/\/chat\/[0-9a-f-]{36}/, { timeout: 20000 })
  const approveConversationId = page.url().split('/chat/')[1]
  await page.getByRole('button', { name: '允许一次' }).waitFor({ timeout: 20000 })
  const approveConfirmWait = page.waitForResponse(
    (r) => /\/v1\/tool-calls\/[^/]+\/confirm$/.test(r.url()) && r.request().method() === 'POST',
  )
  await page.getByRole('button', { name: '允许一次' }).click()
  const approveConfirmRes = await approveConfirmWait
  await page.waitForFunction(
    () => {
      const nodes = document.querySelectorAll('article[data-role="assistant"]')
      const last = nodes[nodes.length - 1]
      return (
        Boolean(last?.textContent?.includes('执行成功')) && !last?.textContent?.includes('确认剩余')
      )
    },
    null,
    { timeout: 20000 },
  )
  await page.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === '停止',
      ),
    null,
    { timeout: 20000 },
  )
  await page.waitForFunction(() => document.body.innerText.includes('写入已完成'), null, {
    timeout: 20000,
  })
  const approveRow = await adminPool.query(
    `SELECT id, status::text AS status, confirmation_status::text AS confirmation_status,
            confirmed_at, finished_at, result_summary, error_code
     FROM tool_calls WHERE user_id = $1 AND conversation_id = $2 AND tool_name = 'write_item'
     ORDER BY created_at DESC LIMIT 1`,
    [auth.user.id, approveConversationId],
  )
  const approveAudit = await adminPool.query(
    `SELECT result::text AS result FROM audit_logs
     WHERE user_id = $1 AND action = 'tool.call' AND metadata->>'call_id' = $2`,
    [auth.user.id, approveRow.rows[0]?.id],
  )
  const approveCardText = await page.locator('article[data-role="assistant"]').last().innerText()
  check(
    'confirm_approve_executes_once_and_persists',
    approveConfirmRes.status() === 200 &&
      created.writeRequests.length === writesBeforeApprove + 1 &&
      approveRow.rows[0]?.status === 'succeeded' &&
      approveRow.rows[0]?.confirmation_status === 'approved' &&
      Boolean(approveRow.rows[0]?.confirmed_at) &&
      Boolean(approveRow.rows[0]?.finished_at) &&
      approveRow.rows[0]?.error_code === null &&
      approveAudit.rows.some((row) => row.result === 'success') &&
      approveCardText.includes('执行成功') &&
      approveCardText.includes('写入已完成'),
    `${approveConfirmRes.status()} writes=${created.writeRequests.length} db=${JSON.stringify(approveRow.rows[0])} audit=${JSON.stringify(approveAudit.rows)}`,
  )
  check(
    'approved_write_request_body_real',
    String(created.writeRequests[writesBeforeApprove]?.body ?? '').includes('浏览器验收写入'),
    created.writeRequests[writesBeforeApprove]?.body ?? '',
  )
  await shot(page, 'chat_tool_approved_1440_light')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForFunction(
    () => {
      const nodes = document.querySelectorAll('article[data-role="assistant"]')
      const last = nodes[nodes.length - 1]
      return Boolean(last?.textContent?.includes('执行成功'))
    },
    null,
    { timeout: 20000 },
  )
  check('confirm_approve_restored_after_reload', true, 'approved card persists after reload')

  // 8) Cross-user authorization with browser context of user B.
  const contextB = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    colorScheme: 'light',
  })
  const pageB = await loginPage(contextB, authB)
  await pageB.goto(`${WEB}/resources?tab=tools`, { waitUntil: 'domcontentloaded' })
  await pageB.getByRole('heading', { name: '资源库' }).waitFor()
  await pageB.waitForFunction(() => !document.body.innerText.includes('正在加载资源'), null, {
    timeout: 20000,
  })
  const bToolsText = await pageB.locator('body').innerText()
  check(
    'user_b_browser_resources_list_isolated',
    bToolsText.includes('还没有工具') && !bToolsText.includes('服务状态工具'),
    bToolsText.replace(/\s+/g, ' ').slice(0, 180),
  )
  const bCsrf = authB.cookies.find((c) => /csrf/i.test(c.name))?.value ?? ''
  const errorsBeforeCross = results.console_errors.length
  const crossResults = await pageB.evaluate(
    async ({ token, csrf, toolId, mcpId, agentId }) => {
      const baseHeaders = {
        Authorization: `Bearer ${token}`,
        'X-CSRF-Token': csrf,
        'Idempotency-Key': crypto.randomUUID(),
      }
      const requests = [
        ['GET', `/v1/resources/${toolId}`, undefined],
        ['PATCH', `/v1/resources/${toolId}`, JSON.stringify({ name: '越权改名' })],
        ['POST', `/v1/resources/${toolId}/test`, undefined],
        [
          'POST',
          `/v1/resources/${toolId}/tools/test`,
          JSON.stringify({ tool_name: 'read_status' }),
        ],
        ['POST', `/v1/resources/${mcpId}/test`, undefined],
        ['POST', `/v1/resources/${mcpId}/mcp/refresh-tools`, undefined],
        ['POST', `/v1/resources/${mcpId}/mcp/oauth/start`, undefined],
        ['GET', `/v1/agents/${agentId}`, undefined],
      ]
      const results = []
      for (const [method, path, body] of requests) {
        const res = await fetch(path, {
          method,
          headers: body ? { ...baseHeaders, 'Content-Type': 'application/json' } : baseHeaders,
          ...(body ? { body } : {}),
        })
        const json = await res.json().catch(() => null)
        results.push({
          method,
          path: path.split('/').slice(-2).join('/'),
          status: res.status,
          code: json?.error?.code,
        })
      }
      return results
    },
    { token: authB.accessToken, csrf: bCsrf, toolId: customTool.id, mcpId: mcpApiKey.id, agentId },
  )
  const crossConsoleErrors = results.console_errors.slice(errorsBeforeCross)
  results.console_errors = results.console_errors.slice(0, errorsBeforeCross)
  check(
    'cross_user_attempts_logged_expected_404_only',
    crossConsoleErrors.length === crossResults.filter((item) => item.status === 404).length &&
      crossConsoleErrors.every((text) => /status of 404/.test(text)),
    JSON.stringify(crossConsoleErrors),
  )
  check(
    'cross_user_resource_and_agent_ids_all_404',
    crossResults.length === 8 && crossResults.every((item) => item.status === 404),
    JSON.stringify(crossResults),
  )
  const aStill = await apiCall(`/v1/resources/${customTool.id}`)
  const aMcpStill = await apiCall(`/v1/resources/${mcpApiKey.id}`)
  const aAgentStill = await apiCall(`/v1/agents/${agentId}`)
  check(
    'cross_user_attempts_did_not_change_owner_data',
    aStill.status === 200 &&
      aStill.json?.name === '服务状态工具' &&
      aMcpStill.status === 200 &&
      aMcpStill.json?.mcp?.connection_status === 'connected' &&
      aAgentStill.status === 200 &&
      aAgentStill.json?.tool_ids?.includes(customTool.id),
    'owner data unchanged',
  )
  await contextB.close()

  // 9) Sandbox tool creation, real test call, UI bindings, trial confirmations,
  //    timeout/stop/disconnect recovery, failure retry and scheduled tool runs.
  await waitResources(page, 'tools')
  await page.getByRole('button', { name: '新建工具' }).first().click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('工具名称').fill('代码沙箱工具')
  await dialog.getByRole('radio', { name: /沙箱工具/ }).check()
  const createSandboxWait = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/v1/resources' && r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '创建工具' }).click()
  const createSandboxRes = await createSandboxWait
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)
  const resourcesAfterSandbox = await apiCall('/v1/resources')
  const sandboxTool = (resourcesAfterSandbox.json?.items ?? []).find(
    (r) => r.name === '代码沙箱工具',
  )
  check(
    'sandbox_tool_created_via_ui',
    createSandboxRes.status() === 201 && sandboxTool?.tool?.tool_kind === 'sandbox',
    `${createSandboxRes.status()} ${JSON.stringify(sandboxTool?.tool?.tool_kind)}`,
  )
  await resourceCard(page, '代码沙箱工具')
    .getByRole('button', { name: '编辑', exact: true })
    .click()
  dialog = page.getByRole('dialog')
  await dialog.getByTestId('sandbox-test-args').waitFor()
  await dialog.getByLabel('沙箱测试代码').fill('print("M421_SANDBOX_OK")')
  const sandboxCallWait = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === `/v1/resources/${sandboxTool.id}/tools/test` &&
      r.request().method() === 'POST',
    { timeout: 90000 },
  )
  await dialog.getByRole('button', { name: '测试调用' }).click()
  const sandboxCallRes = await sandboxCallWait
  const sandboxCallBody = await sandboxCallRes.json().catch(() => ({}))
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="tool-test-result"]')
        ?.textContent?.includes('代码执行完成'),
    null,
    { timeout: 90000 },
  )
  const sandboxCallText = await dialog.getByTestId('tool-test-result').innerText()
  check(
    'sandbox_tool_real_test_call_from_editor',
    sandboxCallRes.status() === 200 &&
      sandboxCallBody.ok === true &&
      sandboxCallBody.exit_code === 0 &&
      typeof sandboxCallBody.duration_ms === 'number' &&
      sandboxCallText.includes('测试结果：通过') &&
      sandboxCallText.includes('代码执行完成') &&
      sandboxCallText.includes('退出码 0') &&
      !sandboxCallText.includes('SANDBOX_FAILED'),
    `${sandboxCallRes.status()} ${JSON.stringify(sandboxCallBody).slice(0, 220)} ${sandboxCallText.replace(/\s+/g, ' ').slice(0, 180)}`,
  )
  await shot(page, 'resources_sandbox_test_call_1440_light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' }).catch(() => undefined)

  // 9a) Agent detail UI binds tool + MCP and persists via autosave.
  await page.goto(`${WEB}/agents/${agentId}`, { waitUntil: 'domcontentloaded' })
  await page.getByTestId('tool-binding-section').waitFor({ timeout: 20000 })
  const bindingPatchWait = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === `/v1/agents/${agentId}` && r.request().method() === 'PATCH',
    { timeout: 15000 },
  )
  await page.getByRole('checkbox', { name: '绑定工具 代码沙箱工具' }).check()
  await page.getByRole('checkbox', { name: '绑定 MCP 本地 API Key MCP' }).check()
  const bindingPatchRes = await bindingPatchWait
  const agentAfterBind = await apiCall(`/v1/agents/${agentId}`)
  check(
    'agent_bindings_ui_persist_tool_and_mcp',
    bindingPatchRes.status() === 200 &&
      agentAfterBind.json?.tool_ids?.includes(customTool.id) &&
      agentAfterBind.json?.tool_ids?.includes(sandboxTool.id) &&
      agentAfterBind.json?.mcp_ids?.includes(mcpApiKey.id),
    JSON.stringify({
      tools: agentAfterBind.json?.tool_ids?.length,
      mcp: agentAfterBind.json?.mcp_ids?.length,
    }),
  )
  await shot(page, 'agent_bindings_1440_light')
  await page.waitForSelector('[data-testid="agent-trial-panel"]')
  const panel = page.locator('[data-testid="agent-trial-panel"]')
  const trialExchange = (index) => panel.locator('[data-trial-exchange]').nth(index)
  const waitTrialExchange = async (index, status, timeout = 30000) => {
    await trialExchange(index).locator(`[data-status="${status}"]`).waitFor({ timeout })
  }
  const startTrial = async (text) => {
    const before = await panel.locator('[data-trial-exchange]').count()
    await panel.locator('#agent-trial-input').fill(text)
    await panel.locator('#agent-trial-input').press('Enter')
    await panel.locator('[data-trial-live="true"]').waitFor({ timeout: 10000 })
    return before
  }
  let writesBeforeTrial = created.writeRequests.length

  // 9b) Trial read-only tool auto-executes and SSE renders tool summary.
  let idx = await startTrial('TRIAL_READ 查询服务状态')
  await waitTrialExchange(idx, 'done')
  const readExchangeText = await trialExchange(idx).innerText()
  check(
    'trial_readonly_tool_sse_summary',
    readExchangeText.includes('read_status') &&
      readExchangeText.includes('只读') &&
      readExchangeText.includes('执行成功') &&
      readExchangeText.includes('healthy') &&
      readExchangeText.includes('查询完成，状态健康。'),
    readExchangeText.replace(/\s+/g, ' ').slice(0, 260),
  )
  const trialReadRow = await adminPool.query(
    `SELECT id, conversation_id, message_id, agent_id, status::text AS status
     FROM tool_calls WHERE user_id = $1 AND agent_id = $2 AND tool_name = 'read_status'
     ORDER BY created_at DESC LIMIT 1`,
    [auth.user.id, agentId],
  )
  check(
    'trial_readonly_row_isolated_from_conversation',
    trialReadRow.rows[0]?.status === 'succeeded' &&
      trialReadRow.rows[0]?.conversation_id === null &&
      trialReadRow.rows[0]?.message_id === null &&
      trialReadRow.rows[0]?.agent_id === agentId,
    JSON.stringify(trialReadRow.rows[0] ?? null),
  )
  await shot(page, 'trial_readonly_done_1440_light')

  // 9c) Trial side-effect deny via confirmation card.
  idx = await startTrial('TRIAL_WRITE 请写入记录（拒绝用例）')
  await panel.getByRole('button', { name: '拒绝' }).waitFor({ timeout: 20000 })
  check(
    'trial_confirmation_card_pending',
    (await panel.innerText()).includes('需确认') &&
      (await panel.innerText()).includes('确认剩余') &&
      created.writeRequests.length === writesBeforeTrial,
    (await panel.locator('[data-trial-live="true"]').innerText())
      .replace(/\s+/g, ' ')
      .slice(0, 240),
  )
  await shot(page, 'trial_confirm_pending_1440_light')
  await panel.getByRole('button', { name: '拒绝' }).click()
  await waitTrialExchange(idx, 'done')
  const denyExchangeText = await trialExchange(idx).innerText()
  const trialDenyRow = await adminPool.query(
    `SELECT id, conversation_id, message_id, status::text AS status,
            confirmation_status::text AS confirmation_status, error_code
     FROM tool_calls WHERE user_id = $1 AND agent_id = $2 AND tool_name = 'write_item'
     ORDER BY created_at DESC LIMIT 1`,
    [auth.user.id, agentId],
  )
  check(
    'trial_deny_executes_nothing_and_is_persisted',
    denyExchangeText.includes('已拒绝') &&
      denyExchangeText.includes('未修改外部数据') &&
      created.writeRequests.length === writesBeforeTrial &&
      trialDenyRow.rows[0]?.status === 'denied' &&
      trialDenyRow.rows[0]?.confirmation_status === 'denied' &&
      trialDenyRow.rows[0]?.conversation_id === null &&
      trialDenyRow.rows[0]?.message_id === null,
    `${denyExchangeText.replace(/\s+/g, ' ').slice(0, 160)} ${JSON.stringify(trialDenyRow.rows[0] ?? null)}`,
  )
  await shot(page, 'trial_denied_1440_light')

  // 9d) Trial side-effect approve executes exactly once; duplicate confirm is idempotent.
  idx = await startTrial('TRIAL_WRITE 请写入记录（批准用例）')
  await panel.getByRole('button', { name: '允许一次' }).waitFor({ timeout: 20000 })
  const trialConfirmWait = page.waitForResponse(
    (r) => /\/v1\/tool-calls\/[^/]+\/confirm$/.test(r.url()) && r.request().method() === 'POST',
  )
  await panel.getByRole('button', { name: '允许一次' }).click()
  const trialConfirmRes = await trialConfirmWait
  await waitTrialExchange(idx, 'done')
  const approveExchangeText = await trialExchange(idx).innerText()
  const trialApproveRow = await adminPool.query(
    `SELECT id, status::text AS status, confirmation_status::text AS confirmation_status,
            conversation_id, message_id, error_code
     FROM tool_calls WHERE user_id = $1 AND agent_id = $2 AND tool_name = 'write_item'
     ORDER BY created_at DESC LIMIT 1`,
    [auth.user.id, agentId],
  )
  const trialApproveId = trialApproveRow.rows[0]?.id
  const duplicateTrialApprove = await apiCall(`/v1/tool-calls/${trialApproveId}/confirm`, {
    method: 'POST',
    body: JSON.stringify({ decision: 'approve' }),
  })
  const conflictTrialApprove = await apiCall(`/v1/tool-calls/${trialApproveId}/confirm`, {
    method: 'POST',
    body: JSON.stringify({ decision: 'deny' }),
  })
  check(
    'trial_approve_executes_once_and_confirm_is_idempotent',
    trialConfirmRes.status() === 200 &&
      created.writeRequests.length === writesBeforeTrial + 1 &&
      approveExchangeText.includes('执行成功') &&
      approveExchangeText.includes('写入已完成') &&
      trialApproveRow.rows[0]?.status === 'succeeded' &&
      trialApproveRow.rows[0]?.confirmation_status === 'approved' &&
      trialApproveRow.rows[0]?.conversation_id === null &&
      trialApproveRow.rows[0]?.message_id === null &&
      duplicateTrialApprove.status === 200 &&
      conflictTrialApprove.status === 409 &&
      created.writeRequests.length === writesBeforeTrial + 1,
    `${trialConfirmRes.status()} writes=${created.writeRequests.length} dup=${duplicateTrialApprove.status} conflict=${conflictTrialApprove.status} db=${JSON.stringify(trialApproveRow.rows[0] ?? null)}`,
  )
  await shot(page, 'trial_approved_1440_light')

  // 9e) Trial stop while waiting for confirmation cancels without execution.
  writesBeforeTrial = created.writeRequests.length
  idx = await startTrial('TRIAL_WRITE 停止用例')
  await panel.getByRole('button', { name: '允许一次' }).waitFor({ timeout: 20000 })
  const stopWait = page
    .waitForResponse((r) => new URL(r.url()).pathname === `/v1/agents/${agentId}/trial`, {
      timeout: 10000,
    })
    .catch(() => null)
  await panel.getByRole('button', { name: '停止', exact: true }).click()
  await stopWait
  await panel.locator('[data-trial-exchange]').nth(idx).waitFor({ timeout: 15000 })
  await trialExchange(idx).locator('[data-status="stopped"]').waitFor({ timeout: 15000 })
  await sleep(600)
  const stoppedRow = await adminPool.query(
    `SELECT id, status::text AS status, error_code, conversation_id, message_id
     FROM tool_calls WHERE user_id = $1 AND agent_id = $2 AND tool_name = 'write_item'
     ORDER BY created_at DESC LIMIT 1`,
    [auth.user.id, agentId],
  )
  check(
    'trial_stop_cancels_pending_tool_without_execution',
    created.writeRequests.length === writesBeforeTrial &&
      stoppedRow.rows[0]?.status === 'canceled' &&
      stoppedRow.rows[0]?.error_code === 'TOOL_CANCELED' &&
      stoppedRow.rows[0]?.conversation_id === null &&
      stoppedRow.rows[0]?.message_id === null,
    JSON.stringify(stoppedRow.rows[0] ?? null),
  )
  await shot(page, 'trial_stopped_1440_light')

  // 9f) Trial disconnect (reload) cancels pending call and leaves no half-rendered state.
  writesBeforeTrial = created.writeRequests.length
  idx = await startTrial('TRIAL_WRITE 断开用例')
  await panel.getByRole('button', { name: '允许一次' }).waitFor({ timeout: 20000 })
  const disconnectRowBefore = await adminPool.query(
    `SELECT id FROM tool_calls WHERE user_id = $1 AND agent_id = $2 AND tool_name = 'write_item'
     ORDER BY created_at DESC LIMIT 1`,
    [auth.user.id, agentId],
  )
  const disconnectCallId = disconnectRowBefore.rows[0]?.id
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="agent-trial-panel"]')
  let disconnectCanceled = null
  for (let i = 0; i < 40; i += 1) {
    const res = await adminPool.query(
      `SELECT status::text AS status, error_code FROM tool_calls WHERE id = $1`,
      [disconnectCallId],
    )
    if (res.rows[0]?.status === 'canceled') {
      disconnectCanceled = res.rows[0]
      break
    }
    await sleep(150)
  }
  const afterReloadPanel = page.locator('[data-testid="agent-trial-panel"]')
  check(
    'trial_disconnect_cancels_and_reload_has_no_half_render',
    disconnectCanceled?.error_code === 'TOOL_CANCELED' &&
      created.writeRequests.length === writesBeforeTrial &&
      (await afterReloadPanel.locator('[data-trial-live="true"]').count()) === 0 &&
      (await afterReloadPanel.getByRole('button', { name: '允许一次' }).count()) === 0,
    `${JSON.stringify(disconnectCanceled)} writes=${created.writeRequests.length}`,
  )

  // 9g) Trial confirmation timeout: expired confirm returns 409 and UI shows readable error.
  idx = await startTrial('TRIAL_WRITE 超时用例')
  await panel.getByRole('button', { name: '允许一次' }).waitFor({ timeout: 20000 })
  const timeoutRowRes = await adminPool.query(
    `SELECT id FROM tool_calls WHERE user_id = $1 AND agent_id = $2 AND tool_name = 'write_item'
     ORDER BY created_at DESC LIMIT 1`,
    [auth.user.id, agentId],
  )
  const timeoutCallId = timeoutRowRes.rows[0]?.id
  await adminPool.query(
    `UPDATE tool_calls SET created_at = now() - interval '121 seconds' WHERE id = $1`,
    [timeoutCallId],
  )
  const timeoutConfirmWait = page.waitForResponse((r) =>
    r.url().includes(`/v1/tool-calls/${timeoutCallId}/confirm`),
  )
  await panel.getByRole('button', { name: '允许一次' }).click()
  const timeoutConfirmRes = await timeoutConfirmWait
  await waitTrialExchange(idx, 'done', 30000)
  const timeoutExchangeText = await trialExchange(idx).innerText()
  const timeoutRow = await adminPool.query(
    `SELECT status::text AS status, confirmation_status::text AS confirmation_status, error_code
     FROM tool_calls WHERE id = $1`,
    [timeoutCallId],
  )
  check(
    'trial_confirmation_timeout_recovery_ui',
    timeoutConfirmRes.status() === 409 &&
      timeoutExchangeText.includes('已超时') &&
      timeoutExchangeText.includes('TOOL_CONFIRM_TIMEOUT') &&
      created.writeRequests.length === writesBeforeTrial &&
      timeoutRow.rows[0]?.status === 'expired' &&
      timeoutRow.rows[0]?.error_code === 'TOOL_CONFIRM_TIMEOUT',
    `${timeoutConfirmRes.status()} ${timeoutExchangeText.replace(/\s+/g, ' ').slice(0, 220)} ${JSON.stringify(timeoutRow.rows[0] ?? null)}`,
  )
  await shot(page, 'trial_timeout_1440_light')

  // 9h) Trial MCP tool through confirmation card and real MCP tools/call.
  const mcpCallsBefore = mcpRuntime.callRequests.length
  idx = await startTrial('TRIAL_MCP_ECHO 请调用外部服务')
  await panel.getByRole('button', { name: '允许一次' }).waitFor({ timeout: 20000 })
  const mcpCardText = await panel.locator('[data-trial-live="true"]').innerText()
  check(
    'trial_mcp_confirmation_card_visible',
    /echo/.test(mcpCardText) && mcpCardText.includes('MCP'),
    mcpCardText.replace(/\s+/g, ' ').slice(0, 220),
  )
  await panel.getByRole('button', { name: '允许一次' }).click()
  await waitTrialExchange(idx, 'done', 30000)
  const mcpExchangeText = await trialExchange(idx).innerText()
  const mcpCallRows = mcpRuntime.callRequests.slice(mcpCallsBefore)
  const trialMcpRow = await adminPool.query(
    `SELECT status::text AS status, confirmation_status::text AS confirmation_status,
            conversation_id, message_id, result_summary
     FROM tool_calls WHERE user_id = $1 AND agent_id = $2 AND source = 'mcp'
     ORDER BY created_at DESC LIMIT 1`,
    [auth.user.id, agentId],
  )
  check(
    'trial_mcp_call_executes_once_and_returns_result',
    mcpCallRows.length === 1 &&
      mcpCallRows[0]?.name === 'echo' &&
      mcpCallRows[0]?.arguments?.text === 'trial-mcp-echo' &&
      mcpExchangeText.includes('执行成功') &&
      mcpExchangeText.includes('MCP 调用完成') &&
      trialMcpRow.rows[0]?.status === 'succeeded' &&
      trialMcpRow.rows[0]?.confirmation_status === 'approved' &&
      trialMcpRow.rows[0]?.conversation_id === null &&
      trialMcpRow.rows[0]?.message_id === null &&
      String(trialMcpRow.rows[0]?.result_summary ?? '').includes('MCP_ECHO_RESULT'),
    `calls=${JSON.stringify(mcpCallRows)} db=${JSON.stringify(trialMcpRow.rows[0] ?? null)}`,
  )
  await shot(page, 'trial_mcp_done_1440_light')

  // 9i) Trial upstream failure shows readable error and retry recovers.
  idx = await startTrial('TRIAL_FAIL_ONCE 失败重试用例')
  await waitTrialExchange(idx, 'failed', 30000)
  const failedText = await trialExchange(idx).innerText()
  check(
    'trial_failure_readable_with_retry_action',
    failedText.includes('重试') && /失败|错误|异常|不可用/.test(failedText),
    failedText.replace(/\s+/g, ' ').slice(0, 240),
  )
  await trialExchange(idx).getByRole('button', { name: '重试' }).click()
  await panel
    .locator('[data-trial-exchange]')
    .nth(idx + 1)
    .waitFor({ timeout: 25000 })
  await waitTrialExchange(idx + 1, 'done', 30000)
  const retriedText = await trialExchange(idx + 1).innerText()
  check(
    'trial_retry_recovers_and_adds_exchange',
    retriedText.includes('重试恢复成功') &&
      (await panel.locator('[data-trial-exchange]').count()) === idx + 2,
    retriedText.replace(/\s+/g, ' ').slice(0, 220),
  )
  await shot(page, 'trial_failure_retry_1440_light')
  const trialPendingLeft = await adminPool.query(
    `SELECT id, tool_name, source::text AS source, risk_level::text AS risk_level,
            status::text AS status, confirmation_status::text AS confirmation_status,
            error_code, created_at, finished_at
       FROM tool_calls
      WHERE user_id = $1 AND status IN ('pending', 'approved', 'running')
      ORDER BY created_at`,
    [auth.user.id],
  )
  check(
    'no_pending_or_orphan_running_tool_calls_after_trial',
    trialPendingLeft.rows.length === 0,
    JSON.stringify(trialPendingLeft.rows),
  )

  // 9j) Scheduled task worker: read-only tool auto-executes; side-effect blocked with readable state.
  const origFetch = globalThis.fetch.bind(globalThis)
  globalThis.fetch = async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (
      url.endsWith('/chat/completions') &&
      /^https:\/\/(api\.deepseek\.com|provider\.example)\//.test(url)
    ) {
      return origFetch(`http://127.0.0.1:${upstreamPort}/chat/completions`, init)
    }
    if (url.startsWith('https://api.example.com')) {
      return origFetch(url.replace('https://api.example.com', `http://127.0.0.1:${toolPort}`), init)
    }
    return origFetch(input, init)
  }
  const workerLogger = { info: () => undefined, warn: () => undefined, error: () => undefined }
  const waitQueuedRun = async (taskId) => {
    for (let i = 0; i < 50; i += 1) {
      const res = await adminPool.query(
        `SELECT id, status::text AS status FROM task_runs
         WHERE task_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [taskId],
      )
      if (res.rows[0]?.status === 'queued') return res.rows[0]
      await sleep(120)
    }
    throw new Error(`no queued run for ${taskId}`)
  }
  const scheduledReadCreate = await apiCall('/v1/scheduled-tasks', {
    method: 'POST',
    body: JSON.stringify({
      name: `只读巡检 ${stamp}`,
      agent_id: agentId,
      schedule_preset: 'daily_0830',
      prompt: 'SCHED_READ 定时读取服务状态',
    }),
  })
  check(
    'scheduled_read_task_created',
    scheduledReadCreate.status === 201,
    scheduledReadCreate.status,
  )
  const scheduledReadTaskId = scheduledReadCreate.json.id
  const scheduledWriteCreate = await apiCall('/v1/scheduled-tasks', {
    method: 'POST',
    body: JSON.stringify({
      name: `副作用阻断 ${stamp}`,
      agent_id: agentId,
      schedule_preset: 'daily_0830',
      prompt: 'SCHED_WRITE 定时写入项目记录',
    }),
  })
  check(
    'scheduled_write_task_created',
    scheduledWriteCreate.status === 201,
    scheduledWriteCreate.status,
  )
  const scheduledWriteTaskId = scheduledWriteCreate.json.id
  await page.goto(`${WEB}/workspace?tab=scheduled`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: '我的工作', level: 1 }).waitFor({ timeout: 20000 })
  const readCard = page
    .locator('article')
    .filter({ hasText: `只读巡检 ${stamp}` })
    .first()
  await readCard.waitFor({ timeout: 20000 })
  const readsBeforeScheduled = created.toolReadRequests.length
  await readCard.getByRole('button', { name: '立即运行' }).click()
  let scheduledDialog = page.getByRole('dialog', {
    name: new RegExp(`运行历史 · 只读巡检 ${stamp}`),
  })
  await scheduledDialog.waitFor({ timeout: 15000 })
  const queuedRead = await waitQueuedRun(scheduledReadTaskId)
  const workerReadResult = await worker.processScheduledTaskRun({
    pool: runtimePool,
    userId: auth.user.id,
    taskRunId: queuedRead.id,
    attempt: 1,
    kmsConfig,
    cipher,
    logger: workerLogger,
  })
  await scheduledDialog.getByText('已完成', { exact: true }).waitFor({ timeout: 15000 })
  const scheduledReadRun = await adminPool.query(
    `SELECT status::text AS status, summary, conversation_id, error_code FROM task_runs WHERE id = $1`,
    [queuedRead.id],
  )
  const scheduledReadTool = await adminPool.query(
    `SELECT status::text AS status, result_summary, error_code, conversation_id, message_id
     FROM tool_calls WHERE user_id = $1 AND tool_name = 'read_status' ORDER BY created_at DESC LIMIT 1`,
    [auth.user.id],
  )
  check(
    'scheduled_readonly_tool_executes_without_confirmation',
    workerReadResult.processed === true &&
      workerReadResult.status === 'succeeded' &&
      scheduledReadRun.rows[0]?.status === 'succeeded' &&
      scheduledReadRun.rows[0]?.conversation_id &&
      created.toolReadRequests.length === readsBeforeScheduled + 1 &&
      scheduledReadTool.rows[0]?.status === 'succeeded' &&
      String(scheduledReadTool.rows[0]?.result_summary ?? '').includes('healthy') &&
      scheduledReadTool.rows[0]?.error_code === null,
    JSON.stringify({
      result: workerReadResult,
      run: scheduledReadRun.rows[0],
      tool: scheduledReadTool.rows[0],
    }),
  )
  await shot(page, 'scheduled_read_history_1440_light')
  await scheduledDialog.getByRole('button', { name: /查看对话/ }).click()
  await page.waitForURL(/\/chat\/[0-9a-f-]{36}/, { timeout: 15000 })
  await page.waitForFunction(
    () =>
      document.body.innerText.includes('read_status') &&
      document.body.innerText.includes('执行成功'),
    null,
    { timeout: 20000 },
  )
  const scheduledReadChatText = await page.locator('body').innerText()
  check(
    'scheduled_read_conversation_shows_tool_result',
    scheduledReadChatText.includes('查询完成，状态健康。') &&
      scheduledReadChatText.includes('执行成功'),
    scheduledReadChatText.replace(/\s+/g, ' ').slice(0, 240),
  )
  await shot(page, 'scheduled_read_conversation_1440_light')

  writesBeforeTrial = created.writeRequests.length
  await page.goto(`${WEB}/workspace?tab=scheduled`, { waitUntil: 'domcontentloaded' })
  const writeCard = page
    .locator('article')
    .filter({ hasText: `副作用阻断 ${stamp}` })
    .first()
  await writeCard.waitFor({ timeout: 20000 })
  await writeCard.getByRole('button', { name: '立即运行' }).click()
  scheduledDialog = page.getByRole('dialog', { name: new RegExp(`运行历史 · 副作用阻断 ${stamp}`) })
  await scheduledDialog.waitFor({ timeout: 15000 })
  const queuedWrite = await waitQueuedRun(scheduledWriteTaskId)
  const workerWriteResult = await worker.processScheduledTaskRun({
    pool: runtimePool,
    userId: auth.user.id,
    taskRunId: queuedWrite.id,
    attempt: 1,
    kmsConfig,
    cipher,
    logger: workerLogger,
  })
  await scheduledDialog.getByText('已完成', { exact: true }).waitFor({ timeout: 15000 })
  const scheduledWriteTool = await adminPool.query(
    `SELECT id, status::text AS status, confirmation_status::text AS confirmation_status,
            result_summary, error_code, conversation_id, message_id
     FROM tool_calls WHERE user_id = $1 AND tool_name = 'write_item'
     ORDER BY created_at DESC LIMIT 1`,
    [auth.user.id],
  )
  check(
    'scheduled_side_effect_blocked_without_execution',
    workerWriteResult.processed === true &&
      workerWriteResult.status === 'succeeded' &&
      created.writeRequests.length === writesBeforeTrial &&
      scheduledWriteTool.rows[0]?.status === 'blocked' &&
      scheduledWriteTool.rows[0]?.error_code === 'TOOL_CONFIRM_REQUIRED' &&
      String(scheduledWriteTool.rows[0]?.result_summary ?? '').includes(
        '后台任务不执行需要人工确认',
      ),
    `writes=${created.writeRequests.length} result=${JSON.stringify(workerWriteResult)} db=${JSON.stringify(scheduledWriteTool.rows[0] ?? null)}`,
  )
  await scheduledDialog.getByRole('button', { name: /查看对话/ }).click()
  await page.waitForURL(/\/chat\/[0-9a-f-]{36}/, { timeout: 15000 })
  await page.waitForFunction(
    () => {
      const text = document.body.innerText
      return (
        text.includes('write_item') &&
        text.includes('已阻断') &&
        text.includes('TOOL_CONFIRM_REQUIRED')
      )
    },
    null,
    { timeout: 20000 },
  )
  const scheduledWriteChatText = await page.locator('body').innerText()
  check(
    'scheduled_blocked_conversation_shows_readable_error',
    scheduledWriteChatText.includes('后台任务不执行需要人工确认的副作用工具，未执行') &&
      !scheduledWriteChatText.includes('写入已完成'),
    scheduledWriteChatText.replace(/\s+/g, ' ').slice(0, 260),
  )
  await shot(page, 'scheduled_blocked_conversation_1440_light')
  const scheduledWriteConversationUrl = page.url()

  // 9k) API service restart: persisted conversation and blocked tool state recover after reload.
  await runtime.close()
  runtime = await createRuntimeApp()
  await runtime.app.listen(API_PORT, '127.0.0.1')
  await page.goto(scheduledWriteConversationUrl, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(
    () => {
      const text = document.body.innerText
      return (
        text.includes('write_item') &&
        text.includes('已阻断') &&
        text.includes('TOOL_CONFIRM_REQUIRED') &&
        text.includes('SCHED_WRITE')
      )
    },
    null,
    { timeout: 25000 },
  )
  const afterRestartText = await page.locator('body').innerText()
  check(
    'api_restart_recovers_persisted_conversation_and_blocked_tool',
    afterRestartText.includes('后台任务不执行需要人工确认的副作用工具，未执行') &&
      !afterRestartText.includes('写入已完成') &&
      (await page.getByRole('button', { name: '允许一次' }).count()) === 0,
    afterRestartText.replace(/\s+/g, ' ').slice(0, 260),
  )
  await shot(page, 'api_restart_recovered_conversation_1440_light')

  results.api_state.trial = {
    agentId,
    sandboxToolId: sandboxTool.id,
    scheduledReadTaskId,
    scheduledWriteTaskId,
    trialReadCallId: trialReadRow.rows[0]?.id,
    trialApproveCallId: trialApproveId,
    trialStopCallId: stoppedRow.rows[0]?.id,
    trialTimeoutCallId: timeoutCallId,
    scheduledReadRunId: queuedRead.id,
    scheduledWriteRunId: queuedWrite.id,
  }

  results.api_state.conversationIds = {
    readonly: readonlyConversationId,
    deny: denyConversationId,
    approve: approveConversationId,
  }
  results.api_state.counts = {
    toolReads: created.toolReadRequests.length,
    writes: created.writeRequests.length,
    upstream: created.upstreamRequests.length,
    mcpRequests: mcpRuntime.mcpRequests.length,
    mcpTokenRequests: mcpRuntime.tokenRequests.length,
  }
  results.console_errors = results.console_errors.filter(
    (text) => !/Failed to load resource.*status of (400|409|503)/.test(text),
  )
  check('no_page_errors', results.page_errors.length === 0, results.page_errors.join(' | '))
  check('no_dialogs', results.dialogs.length === 0, JSON.stringify(results.dialogs))
  check(
    'no_unexpected_console_errors',
    results.console_errors.length === 0,
    results.console_errors.join(' | '),
  )
  results.completed_at = new Date().toISOString()
  results.ok = true
  writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 2))
  console.log(
    JSON.stringify({
      ok: true,
      checks: Object.keys(results.checks).length,
      screenshots: results.screenshots.length,
    }),
  )
}

try {
  await main()
} catch (error) {
  results.ok = false
  results.error = error instanceof Error ? (error.stack ?? error.message) : String(error)
  writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 2))
  console.error('E2E_FAILED', results.error)
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => undefined)
  await runtime?.close().catch(() => undefined)
  await new Promise((resolve) =>
    upstreamServer ? upstreamServer.close(() => resolve()) : resolve(),
  )
  await new Promise((resolve) => (toolServer ? toolServer.close(() => resolve()) : resolve()))
  await new Promise((resolve) => (mcpServer ? mcpServer.close(() => resolve()) : resolve()))
  if (created.userIds.length > 0) {
    await adminPool
      .query('DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])', [created.userIds])
      .catch(() => undefined)
    await adminPool
      .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.userIds])
      .catch(() => undefined)
  }
  for (const email of created.emails) {
    const hash = createHmac('sha256', env.EMAIL_HMAC_KEY).update(email).digest('hex')
    await redis
      .del(
        `auth:rl:cooldown:${hash}`,
        `auth:email:code:${hash}`,
        `auth:rl:send:${hash}`,
        `auth:rl:verify:${hash}`,
      )
      .catch(() => undefined)
  }
  await redis.quit().catch(() => undefined)
  await runtimePool.end().catch(() => undefined)
  await adminPool.end().catch(() => undefined)
}
