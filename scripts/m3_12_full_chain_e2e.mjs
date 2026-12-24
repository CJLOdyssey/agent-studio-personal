import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Knowledge-base full-chain browser test against real PostgreSQL, Redis, MinIO, Vault and worker,
// with a wrapper API on an ephemeral port. External embedding calls remain real; chat completion
// and rerank calls are routed to a local OpenAI-compatible contract server through the app's
// injected HTTP transports, so no product code is mocked.
// Run from repo root after building apps/api and apps/web:
//   node scripts/m3_full_chain_browser.mjs

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.KB_E2E_OUT ?? '/tmp/agentstudio_visual/m3_12'
mkdirSync(OUT, { recursive: true })

const env = {}
for (const line of readFileSync(ROOT + '/.env.test', 'utf8').split('\n')) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
  if (match) env[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, '')
}
for (const [key, value] of Object.entries(env)) process.env[key] = value

const requireWeb = createRequire(ROOT + '/apps/web/package.json')
const { chromium } = requireWeb('@playwright/test')
const apiRequire = createRequire(ROOT + '/apps/api/package.json')
const { Pool } = apiRequire('pg')
const { Redis } = apiRequire('ioredis')

const stamp = Date.now().toString(36)
const results = {
  started_at: new Date().toISOString(),
  stamp,
  contract: { chat_calls: 0, rerank_calls: 0 },
  checks: {},
  screenshots: [],
  failures: [],
  console_errors: [],
  page_errors: [],
  steps: [],
  cleanup: {},
}
const log = (name, data = {}) => {
  const entry = { name, ts: Date.now(), ...data }
  results.steps.push(entry)
  console.log('STEP', name, JSON.stringify(data).slice(0, 600))
}
const check = (name, ok, evidence) => {
  results.checks[name] = { ok: Boolean(ok), evidence }
  console.log('CHECK', name, Boolean(ok), String(evidence).slice(0, 300))
  if (!ok) throw new Error(`CHECK FAILED: ${name}: ${String(evidence).slice(0, 400)}`)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function poll(fn, timeoutMs, intervalMs = 500, label = 'condition') {
  const started = Date.now()
  let last
  while (Date.now() - started < timeoutMs) {
    try {
      last = await fn()
      if (last) return last
    } catch (error) {
      last = error
    }
    await sleep(intervalMs)
  }
  throw new Error(`poll timeout: ${label}; last=${String(last).slice(0, 240)}`)
}

function listenServer(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
}
function closeServer(server) {
  return new Promise((resolve) => {
    if (!server) return resolve()
    server.close(() => resolve())
    server.closeAllConnections?.()
  })
}
async function getFreePort() {
  const server = net.createServer()
  await listenServer(server)
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  await closeServer(server)
  return port
}
async function readJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    return {}
  }
}

const contractCalls = { chat: [], rerank: [] }
const contractServer = http.createServer((req, res) => {
  void (async () => {
    const url = req.url ?? ''
    if (req.method === 'POST' && url.endsWith('/chat/completions')) {
      const body = await readJson(req)
      const messages = Array.isArray(body.messages) ? body.messages : []
      const prompt = messages.map((item) => String(item?.content ?? '')).join('\n')
      contractCalls.chat.push({ at: Date.now() })
      results.contract.chat_calls = contractCalls.chat.length
      const hasReferences = prompt.includes('\n<references>\n') && prompt.includes('[1] 来源：')
      const answer = hasReferences
        ? '根据知识库资料，退款申请需在签收后七日内提交，审核通过后原路退回 [1]。'
        : '未在知识库中找到依据。'
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)
      res.write(
        `data: ${JSON.stringify({
          choices: [],
          usage: { prompt_tokens: 64, completion_tokens: 24 },
        })}\n\n`,
      )
      res.end('data: [DONE]\n\n')
      return
    }
    if (req.method === 'POST' && url.endsWith('/rerank')) {
      const body = await readJson(req)
      const documents = Array.isArray(body.documents) ? body.documents.map(String) : []
      const topN = Number.isFinite(Number(body.top_n))
        ? Math.max(1, Number(body.top_n))
        : documents.length
      const selected = documents.slice(0, topN)
      contractCalls.rerank.push({ at: Date.now(), documents: documents.length })
      results.contract.rerank_calls = contractCalls.rerank.length
      const resultsItems = selected.map((_doc, index) => ({
        index,
        score: Math.max(0.05, Number((0.95 - index * 0.05).toFixed(2))),
      }))
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'rerank-local-contract',
          model: body.model ?? 'rerank-contract',
          results: resultsItems,
          usage: { prompt_tokens: 32, total_tokens: 32 },
        }),
      )
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'not found' } }))
  })().catch((error) => {
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: String(error) } }))
  })
})
await listenServer(contractServer)
const contractPort = contractServer.address().port
const contractBase = `http://127.0.0.1:${contractPort}`
log('contract_server', { port: contractPort })

const { createApp } = await import(pathToFileURL(ROOT + '/apps/api/dist/main.js').href)
const { OpenAICompatibleAdapter } = await import(
  pathToFileURL(ROOT + '/apps/api/dist/models/provider_adapter.js').href
)
const { OutboundRequestError } = await import(
  pathToFileURL(ROOT + '/apps/api/dist/models/outbound_url.js').href
)

const localStreamTransport = (url, options) =>
  new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new OutboundRequestError('ABORTED', 'aborted before connect'))
      return
    }
    const target = new URL(url)
    let responseRef = null
    let settled = false
    const req = http.request(
      {
        host: '127.0.0.1',
        port: contractPort,
        method: options.method,
        path: `${target.pathname}${target.search}`,
        headers: options.headers,
      },
      (res) => {
        responseRef = res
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
    req.on('error', (error) => {
      if (settled) return
      settled = true
      reject(new OutboundRequestError('NETWORK', error.message))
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

const rerankTransport = async (url, options) => {
  const target = new URL(url)
  try {
    const response = await fetch(`${contractBase}${target.pathname}`, {
      method: options.method,
      ...(options.headers ? { headers: options.headers } : {}),
      ...(options.body !== undefined ? { body: options.body } : {}),
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    })
    const headers = {}
    response.headers.forEach((value, key) => {
      headers[key] = value
    })
    return {
      status: response.status,
      headers,
      body: Buffer.from(await response.arrayBuffer()),
    }
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new OutboundRequestError('TIMEOUT', 'rerank request timed out')
    }
    throw error
  }
}

const apiPort = await getFreePort()
const webPort = await getFreePort()
const API = `http://127.0.0.1:${apiPort}`
const WEB = `http://127.0.0.1:${webPort}`

let runtime = null
let preview = null
let previewLog = ''
let browser = null
let context = null
let page = null
let redis = null
let adminPool = null
let user = null
let cleanupUserId = null
let cleanupEmailHash = null
let deletedUser = false

const loadRuntime = async () => {
  const adapter = new OpenAICompatibleAdapter(undefined, localStreamTransport)
  runtime = await createApp({
    chat: {
      adapter,
      streamTimeouts: { connectMs: 1500, firstTokenMs: 3000, idleMs: 3000, totalMs: 15_000 },
      retryDelayMs: 5,
      heartbeatMs: 50,
    },
    kb: { rerankTransport, embeddingRetryDelaysMs: [20, 60, 120] },
  })
  await runtime.app.listen(apiPort, '127.0.0.1')
  await poll(
    async () => {
      const res = await fetch(`${API}/health/live`)
      return res.status === 200
    },
    15_000,
    200,
    'wrapper api health',
  )
  log('wrapper_api_ready', { port: apiPort })
}
const loadPreview = async () => {
  const viteBin = path.join(ROOT, 'apps/web/node_modules/.bin/vite')
  preview = spawn(
    viteBin,
    ['preview', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'],
    {
      cwd: path.join(ROOT, 'apps/web'),
      env: { ...process.env, VITE_API_PROXY_TARGET: API },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  preview.stdout.on('data', (chunk) => {
    previewLog += chunk.toString()
  })
  preview.stderr.on('data', (chunk) => {
    previewLog += chunk.toString()
  })
  await poll(
    async () => {
      if (preview.exitCode !== null) throw new Error(`preview exited ${preview.exitCode}`)
      const res = await fetch(WEB + '/')
      return res.status === 200
    },
    20_000,
    250,
    'vite preview ready',
  )
  log('preview_ready', { port: webPort })
}

async function apiCall(pathname, options = {}, token = user?.accessToken) {
  const method = options.method ?? (options.body ? 'POST' : 'GET')
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    'X-Request-Id': randomUUID(),
    ...(options.body && !(options.body instanceof FormData)
      ? { 'Content-Type': 'application/json' }
      : {}),
    ...(method !== 'GET' && method !== 'HEAD' ? { 'Idempotency-Key': randomUUID() } : {}),
    ...(options.headers || {}),
  }
  const res = await fetch(API + pathname, {
    ...options,
    method,
    headers,
    signal: options.signal ?? AbortSignal.timeout(45000),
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
  const ip = `198.51.100.${Math.floor(Math.random() * 50) + 80}`
  const sent = await fetch(API + '/v1/auth/email/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': randomUUID(),
      'X-Forwarded-For': ip,
    },
    body: JSON.stringify({ email }),
  })
  if (sent.status !== 200) {
    throw new Error('login send failed ' + sent.status + ' ' + (await sent.text()).slice(0, 160))
  }
  const emailHashHex = createHmac('sha256', env.EMAIL_HMAC_KEY).update(email).digest('hex')
  cleanupEmailHash = emailHashHex
  const raw = await redis.get(`auth:code:${emailHashHex}`)
  if (!raw) throw new Error('login code missing in redis')
  const record = JSON.parse(raw)
  let code = null
  for (let i = 0; i < 1_000_000; i++) {
    const candidate = String(i).padStart(6, '0')
    const digest = createHmac('sha256', env.EMAIL_HMAC_KEY)
      .update(`email_code:login:${emailHashHex}:${candidate}`)
      .digest('hex')
    if (digest === record.hash) {
      code = candidate
      break
    }
  }
  if (!code) throw new Error('login code not found')
  const verify = await fetch(API + '/v1/auth/email/verify', {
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
  const text = await verify.text()
  if (verify.status !== 200) {
    throw new Error('login verify failed ' + verify.status + ' ' + text.slice(0, 160))
  }
  const body = JSON.parse(text)
  const cookies = []
  for (const line of verify.headers.getSetCookie?.() ?? []) {
    const parts = line.split(';').map((s) => s.trim())
    const first = parts.shift()
    const idx = first.indexOf('=')
    const name = first.slice(0, idx)
    const value = first.slice(idx + 1)
    let cookiePath = '/'
    for (const part of parts) {
      if (part.toLowerCase().startsWith('path=')) cookiePath = part.slice(5)
    }
    cookies.push({ name, value, path: cookiePath, domain: '127.0.0.1' })
  }
  return { email, accessToken: body.access_token, user: body.user, cookies }
}

async function createProvider(alias) {
  const res = await apiCall('/v1/providers', {
    method: 'POST',
    body: JSON.stringify({
      vendor_option: 'custom_openai_compatible',
      alias,
      base_url: env.PROVIDER_1_BASE_URL,
      api_key: env.PROVIDER_1_API_KEY,
      verify: false,
    }),
  })
  if (![200, 201].includes(res.status)) {
    throw new Error(`create provider failed ${res.status} ${res.text.slice(0, 200)}`)
  }
  const provider = res.json?.provider ?? res.json
  await adminPool.query(
    `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
    [provider.id],
  )
  return provider
}
async function createModel(input) {
  const res = await apiCall('/v1/models', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  if (![200, 201].includes(res.status)) {
    throw new Error(`create model failed ${res.status} ${res.text.slice(0, 200)}`)
  }
  return res.json?.model ?? res.json
}

function parseSse(text) {
  const events = []
  let currentEvent = ''
  let dataLines = []
  const flush = () => {
    if (dataLines.length === 0) return
    const raw = dataLines.join('\n')
    dataLines = []
    if (raw === '[DONE]') return
    let data = raw
    try {
      data = JSON.parse(raw)
    } catch {}
    events.push({ event: currentEvent || 'message', data })
    currentEvent = ''
  }
  for (const line of String(text).split(/\r?\n/)) {
    if (line === '') flush()
    else if (line.startsWith('event:')) currentEvent = line.slice(6).trim()
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
  }
  flush()
  return events
}
async function streamChat(payload) {
  const res = await apiCall('/v1/chat/stream', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  if (res.status !== 200) {
    throw new Error(`chat stream ${res.status} ${res.text.slice(0, 240)}`)
  }
  const events = parseSse(res.text)
  const meta = events.find((item) => item.event === 'meta')?.data
  const citationsEvent = events.find((item) => item.event === 'citations')?.data
  const deltaText = events
    .filter((item) => item.event === 'delta')
    .map((item) => item.data?.delta ?? item.data?.text ?? '')
    .join('')
  return { events, meta, citationsEvent, deltaText, raw: res.text }
}

let docStatuses = []
let uploadRequests = []
function wirePage() {
  page.setDefaultTimeout(25000)
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      results.console_errors.push({ text: msg.text().slice(0, 300) })
    }
  })
  page.on('pageerror', (error) => {
    results.page_errors.push({ text: error.message.slice(0, 300) })
  })
  page.on('response', async (res) => {
    let url
    try {
      url = new URL(res.url())
    } catch {
      return
    }
    if (url.pathname === '/v1/files' && res.request().method() === 'POST') {
      uploadRequests.push({ status: res.status(), at: Date.now() })
    }
    if (
      url.pathname.startsWith('/v1/documents/') &&
      res.request().method() === 'GET' &&
      res.status() === 200
    ) {
      try {
        const body = await res.json()
        docStatuses.push({
          id: url.pathname.split('/').pop(),
          status: body.status,
          progress: body.progress,
          chunk_count: body.chunk_count,
          at: Date.now(),
        })
      } catch {}
    }
    if (url.pathname.startsWith('/v1/') && res.status() >= 400) {
      let body = ''
      try {
        body = (await res.text()).slice(0, 260)
      } catch {}
      results.failures.push({
        status: res.status(),
        method: res.request().method(),
        path: url.pathname + url.search,
        body,
      })
    }
    const text = await res.text().catch(() => '')
    for (const secret of [env.PROVIDER_1_API_KEY, env.PROVIDER_2_API_KEY].filter(Boolean)) {
      if (secret.length > 12 && text.includes(secret)) results.secret_leak = true
    }
  })
}

async function setViewport(width, height, theme = 'light') {
  await page.setViewportSize({ width, height })
  await page.evaluate((value) => {
    try {
      window.localStorage.setItem('agentstudio.theme', value)
    } catch {}
    document.documentElement.dataset.theme = value
    document.documentElement.dataset.themePreference = value
  }, theme)
  await page.waitForTimeout(160)
}
async function checkNoHorizontalOverflow(label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  results.visual_checks = results.visual_checks ?? []
  results.visual_checks.push({ label, ...metrics })
  if (metrics.scrollWidth > metrics.clientWidth + 1) {
    throw new Error(`horizontal overflow on ${label}: ${JSON.stringify(metrics)}`)
  }
}
async function shot(name, { overflow = true } = {}) {
  await page.waitForTimeout(220)
  if (overflow) await checkNoHorizontalOverflow(name)
  await page.screenshot({ path: path.join(OUT, `${name}.png`) })
  results.screenshots.push(name)
}

async function openSearchConfig() {
  await page.getByRole('button', { name: '打开搜索配置' }).click()
  const dialog = page.getByRole('dialog', { name: '搜索配置' })
  await dialog.waitFor()
  return dialog
}
async function chooseSearchMode(dialog, title) {
  const radio = dialog.getByRole('radio', { name: title, exact: true })
  if (await radio.isChecked()) return
  await dialog.getByText(title, { exact: true }).click()
  await poll(async () => radio.isChecked(), 4000, 100, `search mode ${title}`)
}
async function toggleRerankSwitch(dialog, checked) {
  const input = dialog.getByLabel('结果重排')
  if ((await input.isChecked()) === checked) return
  await dialog.locator('label:has(input[aria-label="结果重排"])').click()
  await poll(
    async () => (await input.isChecked()) === checked,
    4000,
    100,
    `rerank switch ${checked}`,
  )
}
async function saveSearchConfig(dialog) {
  const saved = page.waitForResponse(
    (res) =>
      res.url().includes('/search-config') &&
      ['PATCH', 'PUT'].includes(res.request().method()) &&
      res.status() >= 200 &&
      res.status() < 300,
  )
  await dialog.getByRole('button', { name: '保存配置' }).click()
  const response = await saved
  await dialog.waitFor({ state: 'hidden' })
  await page
    .getByText('搜索配置已保存')
    .waitFor({ timeout: 8000 })
    .catch(() => {})
  return response
}
async function gotoDetail(kbId) {
  await page.goto(`${WEB}/knowledge/${kbId}`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { level: 1 }).waitFor()
}
async function openSettingsTab() {
  await page.getByRole('tab', { name: '设置' }).click()
  await page.getByTestId('kb-search-config-summary').waitFor()
}
async function openSearchTestTab() {
  await page.getByRole('tab', { name: '搜索测试' }).click()
  await page.locator('#kb-search-test-query').waitFor()
}
async function runSearchTest(querytext, expectedStatus = 200) {
  await page.locator('#kb-search-test-query').fill(querytext)
  const searchResPromise = page.waitForResponse(
    (res) => res.url().includes('/search-test') && res.request().method() === 'POST',
    { timeout: 90000 },
  )
  await page.getByRole('button', { name: '测试搜索' }).click()
  const response = await searchResPromise
  let body = null
  try {
    body = await response.json()
  } catch {}
  if (response.status() !== expectedStatus) {
    throw new Error(`search test status ${response.status()} expected ${expectedStatus}`)
  }
  return { response, body }
}

try {
  redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
  adminPool = new Pool({ connectionString: env.MIGRATION_DATABASE_URL, max: 4 })
  await loadRuntime()
  await loadPreview()

  const email = `kb.chain.${stamp}@example.test`
  user = await loginFresh(email)
  cleanupUserId = user.user.id
  log('fresh_user_ready')

  const providerA = await createProvider(`契约供应商A-${stamp}`)
  const modelA = await createModel({
    name: `嵌入模型A-${stamp}`,
    provider_id: providerA.id,
    model_key: env.PROVIDER_1_EMBEDDING_MODEL,
    type: 'embedding',
    embedding_dim: 4096,
    status: 'enabled',
  })
  const providerB = await createProvider(`契约供应商B-${stamp}`)
  const modelB = await createModel({
    name: `嵌入模型B-${stamp}`,
    provider_id: providerB.id,
    model_key: env.PROVIDER_1_EMBEDDING_MODEL,
    type: 'embedding',
    embedding_dim: 4096,
    status: 'enabled',
  })
  results.seed = {
    model_a: { id: modelA.id, name: modelA.name },
    model_b: { id: modelB.id, name: modelB.name },
  }
  log('embedding_models_seeded', results.seed)

  browser = await chromium.launch({
    executablePath: '/usr/local/bin/chromium',
    args: ['--no-sandbox'],
  })
  context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    acceptDownloads: true,
  })
  await context.addInitScript(() => {
    try {
      window.localStorage.setItem('agentstudio.theme', 'light')
    } catch {}
  })
  await context.addCookies(user.cookies)
  page = await context.newPage()
  wirePage()

  const kbName = `全链路知识库-${stamp}`
  const kbDesc = '真实依赖全链路验收：文件夹、上传解析、检索配置、引用、重建与删除。'
  const folderName = `客户资料-${stamp}`
  const uniqueCode = `CHAIN-REFUND-${stamp.toUpperCase()}`
  const fileName = `refund-chain-${stamp}.md`
  const fileContent = [
    `# 退款说明 ${uniqueCode}`,
    '',
    '退款申请需要在签收后七日内提交，审核通过后金额原路退回支付账户。',
    '如订单包含赠品，退款时需一并退回赠品；部分退款以实际支付金额为准。',
    '',
  ].join('\n')
  const uploadFile = path.join(OUT, fileName)
  writeFileSync(uploadFile, fileContent, 'utf8')

  // ---------- Knowledge-base folder creation, selection, and filtered listing ----------
  await page.goto(WEB + '/knowledge', { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: '知识库', level: 1 }).waitFor()
  await page.getByText('还没有知识库').waitFor({ timeout: 15000 })
  await page.getByRole('button', { name: '新建文件夹' }).click()
  let folderDialog = page.getByRole('dialog', { name: '新建文件夹' })
  await folderDialog.waitFor()
  await folderDialog.getByLabel('文件夹名称').fill(folderName)
  await folderDialog.getByLabel('描述（选填）').fill('全链路验收专属文件夹')
  await shot('production_create_folder_modal_1440_light')
  const createFolderPromise = page.waitForResponse(
    (res) => res.url().endsWith('/v1/kb-folders') && res.request().method() === 'POST',
  )
  await folderDialog.getByRole('button', { name: '创建文件夹' }).click()
  const createFolderRes = await createFolderPromise
  const folderBody = await createFolderRes.json()
  const folder = folderBody.folder ?? folderBody
  check('folder_created_ui', [200, 201].includes(createFolderRes.status()) && Boolean(folder.id), {
    status: createFolderRes.status(),
    folder_id: folder.id,
  })
  await folderDialog.waitFor({ state: 'hidden' })
  const folderNav = page.getByRole('navigation', { name: '知识库文件夹' })
  await folderNav.getByRole('button', { name: new RegExp(folderName) }).waitFor()
  await folderNav.getByRole('button', { name: new RegExp(folderName) }).click()
  await page.getByText(`文件夹「${folderName}」还没有知识库`).waitFor()

  await page.getByRole('button', { name: '新建知识库' }).first().click()
  let kbDialog = page.getByRole('dialog', { name: '新建知识库' })
  await kbDialog.waitFor()
  await poll(
    async () => (await kbDialog.locator('select[id$="-embedding"] option').count()) >= 2,
    15000,
    200,
    'embedding models loaded',
  )
  const folderSelect = kbDialog.locator('select[id$="-folder"]')
  const selectedFolder = await folderSelect.inputValue()
  check('create_modal_uses_active_folder', selectedFolder === folder.id, {
    active_folder_id: folder.id,
    selected_folder: selectedFolder,
  })
  await kbDialog.locator('input[id$="-name"]').fill(kbName)
  await kbDialog.locator('textarea[id$="-description"]').fill(kbDesc)
  await kbDialog.locator('select[id$="-embedding"]').selectOption(modelA.id)
  await shot('production_create_kb_folder_selected_1440_light')
  const createKbPromise = page.waitForResponse(
    (res) => res.url().endsWith('/v1/knowledge-bases') && res.request().method() === 'POST',
  )
  await kbDialog.getByRole('button', { name: '创建知识库' }).click()
  const createKbRes = await createKbPromise
  const kbBody = await createKbRes.json()
  const kbId = kbBody.id
  check(
    'kb_created_in_folder_ui',
    [200, 201].includes(createKbRes.status()) && kbId && kbBody.folder_id === folder.id,
    { status: createKbRes.status(), kb_id: kbId, folder_id: kbBody.folder_id },
  )
  await page.waitForURL(/\/knowledge\/[0-9a-f-]+$/)
  await page.getByRole('heading', { name: kbName, level: 1 }).waitFor()
  await page.getByText('还没有文件').waitFor()

  await page.goto(WEB + '/knowledge', { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: '知识库', level: 1 }).waitFor()
  const folderNavAgain = page.getByRole('navigation', { name: '知识库文件夹' })
  await poll(
    async () => {
      const text = await folderNavAgain.innerText()
      return text.includes(folderName) && /\b1\b/.test(text)
    },
    10000,
    200,
    'folder count updated to 1',
  )
  await folderNavAgain.getByRole('button', { name: new RegExp(folderName) }).click()
  const kbLink = page.getByRole('link', { name: new RegExp(`打开知识库.*${kbName}`) })
  await kbLink.waitFor()
  await shot('production_list_folder_filtered_1440_light')
  await setViewport(390, 844, 'light')
  await shot('production_list_folder_filtered_390_light')
  await setViewport(1440, 900, 'light')
  const folderListText = await page.locator('body').innerText()
  check(
    'folder_filter_shows_kb_and_hides_empty_state',
    folderListText.includes(kbName) &&
      !folderListText.includes(`文件夹「${folderName}」还没有知识库`),
    { folder: folderName },
  )
  await kbLink.click()
  await page.waitForURL(new RegExp(`/knowledge/${kbId}$`))
  await page.getByRole('heading', { name: kbName, level: 1 }).waitFor()
  log('kb_created', { kb_id: kbId, folder_id: folder.id })

  // ---------- Upload validation, document creation, and real parse/index lifecycle ----------
  await page.getByRole('button', { name: '上传文档' }).first().click()
  let uploadDialog = page.getByRole('dialog', { name: '上传文档' })
  await uploadDialog.waitFor()
  const beforeRejectUploads = uploadRequests.length
  await uploadDialog.getByLabel('选择上传文件').setInputFiles({
    name: 'rejected.exe',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('not allowed'),
  })
  await uploadDialog.getByText('已拒绝 1 个文件（未上传）').waitFor()
  check('invalid_file_rejected_before_upload', uploadRequests.length === beforeRejectUploads, {
    upload_requests_after_reject: uploadRequests.length - beforeRejectUploads,
    alert: (await uploadDialog.getByRole('alert').innerText()).slice(0, 160),
  })
  await uploadDialog.getByLabel('选择上传文件').setInputFiles(uploadFile)
  const fileResPromise = page.waitForResponse(
    (res) => res.url().endsWith('/v1/files') && res.request().method() === 'POST',
  )
  const createDocResPromise = page.waitForResponse(
    (res) =>
      res.url().includes(`/v1/knowledge-bases/${kbId}/documents`) &&
      res.request().method() === 'POST',
  )
  await uploadDialog.getByRole('button', { name: /开始上传/ }).click()
  const fileRes = await fileResPromise
  const fileBody = await fileRes.json()
  const createDocRes = await createDocResPromise
  const createDocBody = await createDocRes.json()
  check('valid_file_upload_http', fileRes.status() === 201, {
    status: fileRes.status(),
    file_id: fileBody.id,
  })
  check(
    'document_created_pending_or_processing',
    createDocRes.status() === 202 && ['pending', 'processing'].includes(createDocBody.status),
    {
      status: createDocRes.status(),
      doc_status: createDocBody.status,
      progress: createDocBody.progress,
    },
  )
  await uploadDialog.getByText('已索引').first().waitFor({ timeout: 120000 })
  await uploadDialog.getByRole('button', { name: '完成' }).waitFor({ timeout: 15000 })
  await uploadDialog.getByRole('button', { name: '完成' }).click()
  await uploadDialog.waitFor({ state: 'hidden' })

  const docListRes = await apiCall(`/v1/knowledge-bases/${kbId}/documents`)
  const docList = docListRes.json?.items ?? docListRes.json
  const validDoc = Array.isArray(docList) ? docList.find((item) => item.name === fileName) : null
  if (!validDoc) throw new Error('uploaded document not found in API list')
  const docId = validDoc.id
  check('document_indexed_with_chunks', validDoc.status === 'indexed' && validDoc.chunk_count > 0, {
    status: validDoc.status,
    progress: validDoc.progress,
    chunk_count: validDoc.chunk_count,
    char_count: validDoc.char_count,
  })
  const chunkRes = await apiCall(`/v1/documents/${docId}/chunks?limit=20`)
  const chunks = chunkRes.json?.items ?? chunkRes.json
  check(
    'chunks_contain_source_text_and_model',
    Array.isArray(chunks) &&
      chunks.length > 0 &&
      chunks.every((item) => item.embedding_model_id === modelA.id) &&
      chunks.some((item) => String(item.content).includes(uniqueCode)),
    { chunk_count: chunks?.length, model_id: chunks?.[0]?.embedding_model_id },
  )
  const validRow = page.locator('tbody tr').filter({ hasText: fileName })
  await validRow.waitFor({ timeout: 15000 })
  check('document_row_shows_indexed', (await validRow.innerText()).includes('已索引'), {
    row: (await validRow.innerText()).slice(0, 160),
  })
  results.upload = {
    observed_document_gets: docStatuses.filter((item) => item.id === docId).slice(0, 30),
    final_status: validDoc.status,
    chunk_count: validDoc.chunk_count,
  }
  await shot('production_detail_indexed_1440_light')

  // ---------- Corrupt PDF: failure reason, error report download, and retry without stuck processing ----------
  const corruptPath = path.join(ROOT, 'apps/api/src/kb/fixtures/pipeline/corrupt.pdf')
  await page.getByRole('button', { name: '上传文档' }).first().click()
  uploadDialog = page.getByRole('dialog', { name: '上传文档' })
  await uploadDialog.waitFor()
  await uploadDialog.getByLabel('选择上传文件').setInputFiles(corruptPath)
  const corruptFilePromise = page.waitForResponse(
    (res) => res.url().endsWith('/v1/files') && res.request().method() === 'POST',
  )
  const corruptDocPromise = page.waitForResponse(
    (res) =>
      res.url().includes(`/v1/knowledge-bases/${kbId}/documents`) &&
      res.request().method() === 'POST',
  )
  await uploadDialog.getByRole('button', { name: /开始上传/ }).click()
  const corruptFileRes = await corruptFilePromise
  const corruptFileBody = await corruptFileRes.json()
  const corruptDocRes = await corruptDocPromise
  const corruptDocBody = await corruptDocRes.json()
  const corruptDocId = corruptDocBody.id
  await uploadDialog.getByText('上传或处理失败').first().waitFor({ timeout: 60000 })
  const corruptDialogText = await uploadDialog.innerText()
  check('corrupt_pdf_failed_visible_in_upload', corruptDialogText.includes('corrupt.pdf'), {
    status: corruptDocRes.status(),
    dialog_excerpt: corruptDialogText.slice(0, 220),
  })
  const uploadCloseButton = uploadDialog.getByRole('button', { name: '关闭', exact: true })
  if (await uploadCloseButton.count()) await uploadCloseButton.first().click()
  else await uploadDialog.getByRole('button', { name: '完成' }).click()
  await uploadDialog.waitFor({ state: 'hidden' })

  const failedDoc = await poll(
    async () => {
      const res = await apiCall(`/v1/documents/${corruptDocId}`)
      if (res.status === 200 && res.json?.status === 'failed') return res.json
      return null
    },
    60000,
    500,
    'corrupt document failed',
  )
  check(
    'corrupt_pdf_failed_with_reason',
    failedDoc.status === 'failed' &&
      Boolean(failedDoc.error_code) &&
      Boolean(failedDoc.error_message),
    {
      status: failedDoc.status,
      error_code: failedDoc.error_code,
      error_message: String(failedDoc.error_message ?? '').slice(0, 200),
      generation: failedDoc.generation,
    },
  )
  const corruptRow = page.locator('tbody tr').filter({ hasText: 'corrupt.pdf' })
  await corruptRow.waitFor()
  const corruptRowText = await corruptRow.innerText()
  check(
    'corrupt_pdf_row_has_report_and_retry',
    corruptRowText.includes('失败') &&
      corruptRowText.includes(failedDoc.error_code) &&
      (await corruptRow.getByRole('button', { name: '下载错误说明' }).count()) === 1 &&
      (await corruptRow.getByRole('button', { name: '重试', exact: true }).count()) === 1,
    { row: corruptRowText.slice(0, 240) },
  )
  await shot('production_detail_failed_document_1440_light')

  const downloadPromise = page.waitForEvent('download', { timeout: 20000 })
  await corruptRow.getByRole('button', { name: '下载错误说明' }).click()
  const download = await downloadPromise
  const downloadPath = await download.path()
  const reportText = readFileSync(downloadPath, 'utf8')
  check(
    'error_report_downloaded_and_readable',
    download.suggestedFilename().startsWith('document-error-') &&
      download.suggestedFilename().endsWith('.md') &&
      reportText.includes('corrupt.pdf') &&
      reportText.includes('文档解析失败说明') &&
      reportText.includes(failedDoc.error_code) &&
      reportText.includes('文档代次'),
    {
      filename: download.suggestedFilename(),
      bytes: Buffer.byteLength(reportText, 'utf8'),
      excerpt: reportText.slice(0, 220),
    },
  )

  const retryResPromise = page.waitForResponse(
    (res) =>
      res.url().endsWith(`/v1/documents/${corruptDocId}/retry`) &&
      res.request().method() === 'POST',
  )
  await corruptRow.getByRole('button', { name: '重试', exact: true }).click()
  const retryRes = await retryResPromise
  check('corrupt_pdf_retry_enqueued', retryRes.status() === 202, {
    status: retryRes.status(),
  })
  const failedAgain = await poll(
    async () => {
      const res = await apiCall(`/v1/documents/${corruptDocId}`)
      if (
        res.status === 200 &&
        res.json?.status === 'failed' &&
        Number(res.json?.generation) >= 2
      ) {
        return res.json
      }
      return null
    },
    60000,
    500,
    'corrupt document failed again after retry',
  )
  check(
    'corrupt_pdf_retry_failed_again_not_stuck',
    failedAgain.status === 'failed' && failedAgain.generation >= 2,
    {
      status: failedAgain.status,
      generation: failedAgain.generation,
      error_code: failedAgain.error_code,
      attempt: failedAgain.attempt,
    },
  )
  await corruptRow.getByRole('button', { name: '下载错误说明' }).waitFor()
  await corruptRow.getByRole('button', { name: '删除', exact: true }).click()
  const deleteDocDialog = page.getByRole('dialog', { name: '删除文档' })
  await deleteDocDialog.waitFor()
  const deleteDocPromise = page.waitForResponse(
    (res) =>
      res.url().endsWith(`/v1/documents/${corruptDocId}`) && res.request().method() === 'DELETE',
  )
  await deleteDocDialog.getByRole('button', { name: '确认删除' }).click()
  const deleteDocRes = await deleteDocPromise
  check('failed_document_deleted', deleteDocRes.status() === 204, {
    status: deleteDocRes.status(),
  })
  await deleteDocDialog.waitFor({ state: 'hidden' })
  await corruptRow.waitFor({ state: 'detached' })

  // ---------- Search configuration without a rerank model, full-text mode persistence ----------
  await openSettingsTab()
  await shot('production_settings_default_1440_light')
  let configDialog = await openSearchConfig()
  const rerankCheckboxBefore = configDialog.getByLabel('结果重排')
  await configDialog.getByText('暂无可用的重排模型').waitFor()
  const rerankDisabledBefore = await rerankCheckboxBefore.isDisabled()
  check(
    'rerank_disabled_without_model',
    rerankDisabledBefore && (await rerankCheckboxBefore.isChecked()) === false,
    { disabled: rerankDisabledBefore },
  )
  await shot('production_search_config_no_rerank_model_1440_light')
  await chooseSearchMode(configDialog, '全文检索')
  await configDialog.getByRole('tab', { name: '搜索过滤' }).click()
  await configDialog.locator('input[id$="-search-limit"]').fill('1200')
  await saveSearchConfig(configDialog)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: kbName, level: 1 }).waitFor()
  await openSettingsTab()
  await poll(
    async () => {
      const text = await page.getByTestId('kb-search-config-summary').innerText()
      return text.includes('全文检索') && text.includes('1,200') && text.includes('未开启')
    },
    10000,
    200,
    'full text config persisted after reload',
  )
  const fullTextSummary = await page.getByTestId('kb-search-config-summary').innerText()
  const configAfterFullText = await apiCall(`/v1/knowledge-bases/${kbId}/search-config`)
  check(
    'config_full_text_limit_persisted',
    configAfterFullText.status === 200 &&
      configAfterFullText.json?.search_mode === 'full_text' &&
      Number(configAfterFullText.json?.limit) === 1200 &&
      configAfterFullText.json?.using_rerank === false,
    {
      summary: fullTextSummary.slice(0, 240),
      api: {
        search_mode: configAfterFullText.json?.search_mode,
        limit: configAfterFullText.json?.limit,
        using_rerank: configAfterFullText.json?.using_rerank,
      },
    },
  )

  // ---------- Disabled document yields zero hits; re-enabled document yields sourced scored hit ----------
  await page.getByRole('tab', { name: '文件' }).click()
  await validRow.waitFor()
  const disablePromise = page.waitForResponse(
    (res) =>
      res.url().endsWith(`/v1/documents/${docId}`) &&
      ['PATCH', 'PUT'].includes(res.request().method()),
  )
  await validRow.getByRole('button', { name: '停用', exact: true }).click()
  const disableRes = await disablePromise
  await poll(
    async () => (await validRow.innerText()).includes('已停用'),
    10000,
    200,
    'row disabled',
  )
  check('document_disabled_ui', [200, 204].includes(disableRes.status()), {
    status: disableRes.status(),
  })
  await openSearchTestTab()
  const zeroSearch = await runSearchTest(uniqueCode)
  check(
    'disabled_document_search_zero_hits',
    zeroSearch.response.status() === 200 &&
      Array.isArray(zeroSearch.body?.items) &&
      zeroSearch.body.items.length === 0,
    {
      status: zeroSearch.response.status(),
      hits: zeroSearch.body?.items?.length,
      duration_ms: zeroSearch.body?.duration_ms,
    },
  )
  await page.getByText('没有命中分段').waitFor()
  await shot('production_search_zero_hits_1440_light')

  await page.getByRole('tab', { name: '文件' }).click()
  await validRow.waitFor()
  const enablePromise = page.waitForResponse(
    (res) =>
      res.url().endsWith(`/v1/documents/${docId}`) &&
      ['PATCH', 'PUT'].includes(res.request().method()),
  )
  await validRow.getByRole('button', { name: '启用', exact: true }).click()
  const enableRes = await enablePromise
  await poll(async () => (await validRow.innerText()).includes('已索引'), 10000, 200, 'row enabled')
  check('document_enabled_ui', [200, 204].includes(enableRes.status()), {
    status: enableRes.status(),
  })
  await openSearchTestTab()
  const enabledSearch = await runSearchTest(uniqueCode)
  const hit = enabledSearch.body?.items?.[0]
  check(
    'enabled_document_search_hits_with_source_and_score',
    enabledSearch.response.status() === 200 &&
      enabledSearch.body?.items?.length > 0 &&
      String(hit?.content ?? '').includes(uniqueCode) &&
      typeof hit?.score === 'number' &&
      String(hit?.doc_name ?? hit?.document_name ?? '').includes(fileName),
    {
      hits: enabledSearch.body?.items?.length,
      doc_name: hit?.doc_name ?? hit?.document_name,
      seq: hit?.seq,
      score: hit?.score,
      score_detail: hit?.score_detail,
      content_excerpt: String(hit?.content ?? '').slice(0, 150),
    },
  )
  await page.getByText(`查询「${uniqueCode}」命中`).waitFor()
  await shot('production_search_full_text_hit_1440_light')

  // ---------- Rerank enabled against local contract; mixed and embedding mode persistence ----------
  const chatModel = await createModel({
    name: `对话模型-${stamp}`,
    provider_id: providerA.id,
    model_key: env.PROVIDER_1_MODEL,
    type: 'chat',
    capabilities: { supports_vision: false },
    status: 'enabled',
  })
  const rerankModel = await createModel({
    name: `重排模型-${stamp}`,
    provider_id: providerA.id,
    model_key: `rerank-contract-${stamp}`,
    type: 'rerank',
    status: 'enabled',
  })
  results.seed.chat_model = { id: chatModel.id, name: chatModel.name }
  results.seed.rerank_model = { id: rerankModel.id, name: rerankModel.name }
  log('chat_and_rerank_seeded', {
    chat: chatModel.id,
    rerank: rerankModel.id,
  })

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: kbName, level: 1 }).waitFor()
  await openSettingsTab()
  configDialog = await openSearchConfig()
  const rerankCheckboxAfter = configDialog.getByLabel('结果重排')
  const rerankDisabledAfter = await rerankCheckboxAfter.isDisabled()
  check('rerank_enabled_with_model', !rerankDisabledAfter, {
    disabled: rerankDisabledAfter,
  })
  await toggleRerankSwitch(configDialog, true)
  await configDialog.locator('select[id$="-rerank-model"]').selectOption(rerankModel.id)
  await configDialog.getByLabel('重排权重', { exact: true }).fill('0.8')
  await shot('production_search_config_rerank_on_1440_light')
  await saveSearchConfig(configDialog)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await openSettingsTab()
  const rerankSummary = (await page.getByTestId('kb-search-config-summary').innerText()).replace(
    /\s+/g,
    ' ',
  )
  const rerankConfigApi = await apiCall(`/v1/knowledge-bases/${kbId}/search-config`)
  check(
    'rerank_config_persisted',
    rerankSummary.includes('结果重排 已开启') &&
      rerankConfigApi.json?.using_rerank === true &&
      rerankConfigApi.json?.rerank_model_id === rerankModel.id &&
      Number(rerankConfigApi.json?.rerank_weight) === 0.8,
    {
      summary: rerankSummary.slice(0, 260),
      using_rerank: rerankConfigApi.json?.using_rerank,
      rerank_model_id: rerankConfigApi.json?.rerank_model_id,
      rerank_weight: rerankConfigApi.json?.rerank_weight,
    },
  )
  await openSearchTestTab()
  const rerankSearch = await runSearchTest(uniqueCode)
  const rerankHit = rerankSearch.body?.items?.[0]
  await page.getByTestId('kb-rerank-status').waitFor()
  const rerankStatusText = await page.getByTestId('kb-rerank-status').innerText()
  check(
    'rerank_search_uses_local_contract_and_shows_score',
    rerankSearch.body?.rerank?.status === 'done' &&
      rerankSearch.body?.rerank?.degraded === false &&
      typeof rerankHit?.score_detail?.rerank_score === 'number' &&
      rerankStatusText.includes('结果重排完成') &&
      (await page.locator('[aria-label="得分明细"]').getByText('重排分').count()) > 0,
    {
      rerank: rerankSearch.body?.rerank,
      score_detail: rerankHit?.score_detail,
      status_text: rerankStatusText.slice(0, 240),
      contract_calls: results.contract.rerank_calls,
    },
  )
  await shot('production_search_rerank_result_1440_light')

  await openSettingsTab()
  configDialog = await openSearchConfig()
  await chooseSearchMode(configDialog, '混合检索')
  await configDialog.getByLabel('语义检索权重数值').fill('0.6')
  await saveSearchConfig(configDialog)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await openSettingsTab()
  const mixedSummary = (await page.getByTestId('kb-search-config-summary').innerText()).replace(
    /\s+/g,
    ' ',
  )
  const mixedConfigApi = await apiCall(`/v1/knowledge-bases/${kbId}/search-config`)
  check(
    'config_mixed_mode_persisted',
    mixedConfigApi.json?.search_mode === 'mixed' &&
      Number(mixedConfigApi.json?.embedding_weight) === 0.6 &&
      mixedSummary.includes('混合检索') &&
      mixedSummary.includes('0.60'),
    {
      summary: mixedSummary.slice(0, 260),
      embedding_weight: mixedConfigApi.json?.embedding_weight,
    },
  )

  await openSettingsTab()
  configDialog = await openSearchConfig()
  await chooseSearchMode(configDialog, '语义检索')
  await configDialog.getByRole('tab', { name: '搜索过滤' }).click()
  await configDialog.getByLabel('最低相关度数值').fill('0.2')
  await saveSearchConfig(configDialog)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await openSettingsTab()
  const embeddingSummary = (await page.getByTestId('kb-search-config-summary').innerText()).replace(
    /\s+/g,
    ' ',
  )
  const embeddingConfigApi = await apiCall(`/v1/knowledge-bases/${kbId}/search-config`)
  check(
    'config_embedding_mode_similarity_persisted',
    embeddingConfigApi.json?.search_mode === 'embedding' &&
      Number(embeddingConfigApi.json?.similarity) === 0.2 &&
      embeddingSummary.includes('语义检索') &&
      embeddingSummary.includes('0.20'),
    { summary: embeddingSummary.slice(0, 260), similarity: embeddingConfigApi.json?.similarity },
  )

  // Prepare embedding mode with similarity 0 and rerank off for reindex/search-after vector proof.
  await openSettingsTab()
  configDialog = await openSearchConfig()
  await toggleRerankSwitch(configDialog, false)
  await configDialog.getByRole('tab', { name: '搜索过滤' }).click()
  await configDialog.getByLabel('最低相关度数值').fill('0')
  await saveSearchConfig(configDialog)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await openSettingsTab()
  const preReindexConfig = await apiCall(`/v1/knowledge-bases/${kbId}/search-config`)
  check(
    'reindex_precondition_embedding_mode_ready',
    preReindexConfig.json?.search_mode === 'embedding' &&
      Number(preReindexConfig.json?.similarity) === 0 &&
      preReindexConfig.json?.using_rerank === false,
    {
      search_mode: preReindexConfig.json?.search_mode,
      similarity: preReindexConfig.json?.similarity,
      using_rerank: preReindexConfig.json?.using_rerank,
    },
  )

  // ---------- Embedding model change confirmation, reindex block, and new vector retrieval ----------
  await page.locator('#kb-target-embedding').selectOption(modelB.id)
  await page.getByRole('button', { name: '更换并重建索引' }).click()
  const reindexConfirm = page.getByRole('dialog', { name: '更换嵌入模型？' })
  await reindexConfirm.waitFor()
  await shot('production_reindex_confirm_1440_light')
  const reindexPromise = page.waitForResponse(
    (res) =>
      res.url().includes(`/v1/knowledge-bases/${kbId}/reindex`) &&
      res.request().method() === 'POST',
  )
  await reindexConfirm.getByRole('button', { name: '确认更换' }).click()
  const reindexRes = await reindexPromise
  const reindexBody = await reindexRes.json()
  check('reindex_accepted', reindexRes.status() === 202, {
    status: reindexRes.status(),
    job_id: reindexBody.id ?? reindexBody.job?.id,
  })
  await reindexConfirm.waitFor({ state: 'hidden' })
  await page.getByTestId('kb-reindex-banner').waitFor({ timeout: 10000 })
  await openSearchTestTab()
  await page.getByText('知识库正在重建索引，重建完成前无法执行搜索测试。').waitFor()
  const searchDisabledDuringReindex = await page.locator('#kb-search-test-query').isDisabled()
  check('search_blocked_during_reindex', searchDisabledDuringReindex, {
    disabled: searchDisabledDuringReindex,
  })
  await shot('production_reindexing_1440_light')

  const reindexedKb = await poll(
    async () => {
      const res = await apiCall(`/v1/knowledge-bases/${kbId}`)
      if (
        res.status === 200 &&
        res.json?.status === 'ready' &&
        res.json?.embedding_model_id === modelB.id
      ) {
        return res.json
      }
      return null
    },
    180000,
    1000,
    'knowledge base reindexed to model B',
  )
  check('reindex_completed_model_b', reindexedKb.embedding_model_id === modelB.id, {
    status: reindexedKb.status,
    embedding_model_id: reindexedKb.embedding_model_id,
  })
  const newChunksRes = await apiCall(`/v1/documents/${docId}/chunks?limit=20`)
  const newChunks = newChunksRes.json?.items ?? newChunksRes.json
  const oldModelChunkCount = await adminPool.query(
    `SELECT count(*)::int AS count FROM kb_chunks WHERE kb_id = $1 AND embedding_model_id = $2`,
    [kbId, modelA.id],
  )
  const newModelChunkCount = await adminPool.query(
    `SELECT count(*)::int AS count FROM kb_chunks WHERE kb_id = $1 AND embedding_model_id = $2`,
    [kbId, modelB.id],
  )
  check(
    'reindexed_chunks_use_new_embedding_model',
    Array.isArray(newChunks) &&
      newChunks.length > 0 &&
      newChunks.every((item) => item.embedding_model_id === modelB.id) &&
      oldModelChunkCount.rows[0].count === 0 &&
      newModelChunkCount.rows[0].count === newChunks.length,
    {
      chunks: newChunks?.length,
      old_model_chunks: oldModelChunkCount.rows[0].count,
      new_model_chunks: newModelChunkCount.rows[0].count,
    },
  )
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: kbName, level: 1 }).waitFor()
  await page
    .getByTestId('kb-reindex-banner')
    .waitFor({ state: 'hidden', timeout: 10000 })
    .catch(() => {})
  await openSearchTestTab()
  const afterReindexSearch = await runSearchTest(uniqueCode)
  const afterReindexHit = afterReindexSearch.body?.items?.[0]
  check(
    'search_after_reindex_uses_new_vectors',
    afterReindexSearch.response.status() === 200 &&
      afterReindexSearch.body?.items?.length > 0 &&
      String(afterReindexHit?.content ?? '').includes(uniqueCode) &&
      typeof afterReindexHit?.score_detail?.vector === 'number',
    {
      hits: afterReindexSearch.body?.items?.length,
      score: afterReindexHit?.score,
      score_detail: afterReindexHit?.score_detail,
    },
  )
  await shot('production_search_after_reindex_1440_light')
  results.reindex = {
    job_id: reindexBody.id ?? reindexBody.job?.id,
    observed_statuses: [reindexBody.status ?? 'accepted'],
    final_status: reindexedKb.status,
    model_b: modelB.id,
    chunks_model_b: newChunks.length,
  }

  // ---------- Real citations rendered in chat UI plus no-evidence conversation ----------
  const mainConfigRes = await apiCall(`/v1/knowledge-bases/${kbId}/search-config`)
  const mainConfig = mainConfigRes.json
  const patchConfigRes = await apiCall(`/v1/knowledge-bases/${kbId}/search-config`, {
    method: 'PATCH',
    body: JSON.stringify({
      search_mode: 'full_text',
      embedding_weight: Number(mainConfig.embedding_weight ?? 0.5),
      using_rerank: false,
      rerank_model_id: null,
      rerank_candidate_num: Number(mainConfig.rerank_candidate_num ?? 30),
      rerank_weight: Number(mainConfig.rerank_weight ?? 0.5),
      limit: Number(mainConfig.limit ?? 1200),
      similarity: 0,
      query_extension: Boolean(mainConfig.query_extension ?? false),
      query_extension_model_id: mainConfig.query_extension_model_id ?? null,
      query_extension_prompt: mainConfig.query_extension_prompt ?? null,
    }),
  })
  check('main_kb_config_ready_for_citations', patchConfigRes.status === 200, {
    status: patchConfigRes.status,
    search_mode: patchConfigRes.json?.search_mode,
    error: patchConfigRes.status === 200 ? undefined : patchConfigRes.text.slice(0, 260),
  })

  const emptyKbRes = await apiCall('/v1/knowledge-bases', {
    method: 'POST',
    body: JSON.stringify({
      name: `空知识库-${stamp}`,
      description: '用于无依据回答验证',
      embedding_model_id: modelA.id,
    }),
  })
  if (![200, 201].includes(emptyKbRes.status)) {
    throw new Error(`empty kb create failed ${emptyKbRes.status}`)
  }
  const emptyKb = emptyKbRes.json
  const mainChat = await streamChat({
    model_id: chatModel.id,
    content: uniqueCode,
    kb_ids: [kbId],
  })
  const citationItems = mainChat.citationsEvent?.items ?? []
  const firstCitation = citationItems[0]
  const metaConversationId = mainChat.meta?.conversation_id
  const metaMessageId = mainChat.meta?.message_id
  check(
    'chat_stream_has_real_citation_fields',
    Boolean(metaConversationId) &&
      Boolean(metaMessageId) &&
      mainChat.deltaText.includes('[1]') &&
      citationItems.length > 0 &&
      Boolean(firstCitation?.kb_name) &&
      Boolean(firstCitation?.doc_name) &&
      Number.isInteger(firstCitation?.seq) &&
      Boolean(firstCitation?.excerpt),
    {
      conversation_id: metaConversationId,
      event_types: mainChat.events.map((item) => item.event),
      answer_excerpt: mainChat.deltaText.slice(0, 160),
      citation: {
        index: firstCitation?.index,
        kb_name: firstCitation?.kb_name,
        doc_name: firstCitation?.doc_name,
        seq: firstCitation?.seq,
        excerpt: String(firstCitation?.excerpt ?? '').slice(0, 160),
        score_kind: firstCitation?.score_kind,
      },
    },
  )
  const chunkForCitation = chunks.find((item) => String(item.content).includes(uniqueCode))
  if (!chunkForCitation) throw new Error('source chunk for citation missing')
  check(
    'citation_excerpt_matches_source_chunk',
    String(chunkForCitation.content).includes(String(firstCitation.excerpt).slice(0, 24)),
    {
      citation_seq: firstCitation.seq,
      source_seq: chunkForCitation.seq,
      citation_excerpt: String(firstCitation.excerpt).slice(0, 120),
    },
  )
  const citationDetailRes = await apiCall(
    `/v1/conversations/${metaConversationId}/messages/${metaMessageId}/citations/1`,
  )
  check(
    'citation_detail_api_returns_current_original',
    citationDetailRes.status === 200 &&
      citationDetailRes.json?.content_source === 'current' &&
      String(citationDetailRes.json?.content ?? '').includes(uniqueCode),
    {
      status: citationDetailRes.status,
      content_source: citationDetailRes.json?.content_source,
      content_excerpt: String(citationDetailRes.json?.content ?? '').slice(0, 120),
    },
  )

  const noEvidenceChat = await streamChat({
    model_id: chatModel.id,
    content: '如何申请发票报销？',
    kb_ids: [emptyKb.id],
  })
  check(
    'no_evidence_chat_discloses_without_citations',
    noEvidenceChat.deltaText.includes('未在知识库中找到依据。') &&
      (noEvidenceChat.citationsEvent?.items ?? []).length === 0,
    {
      answer: noEvidenceChat.deltaText,
      citations: noEvidenceChat.citationsEvent?.items?.length,
      event_types: noEvidenceChat.events.map((item) => item.event),
    },
  )

  await page.goto(`${WEB}/chat/${metaConversationId}`, { waitUntil: 'domcontentloaded' })
  const citationsRegion = page.getByRole('region', { name: '知识库引用' })
  await citationsRegion.waitFor({ timeout: 15000 })
  const citationCard = citationsRegion.getByRole('button').first()
  await citationCard.waitFor()
  const citationsText = await citationsRegion.innerText()
  check(
    'chat_ui_citation_card_has_required_elements',
    citationsText.includes(kbName) &&
      citationsText.includes(fileName) &&
      citationsText.includes(`第 ${firstCitation.seq} 段`) &&
      citationsText.includes('相对得分'),
    { text: citationsText.slice(0, 320) },
  )
  await shot('production_chat_citations_1440_light')
  await citationCard.click()
  const citationDialog = page.getByRole('dialog')
  await citationDialog.waitFor()
  await citationDialog.getByLabel('引用原文').waitFor()
  const dialogText = await citationDialog.innerText()
  check(
    'chat_ui_citation_detail_shows_original',
    dialogText.includes(uniqueCode) || dialogText.includes('退款申请需要'),
    { excerpt: dialogText.slice(0, 260) },
  )
  await shot('production_citation_detail_1440_light')
  await citationDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await citationDialog.waitFor({ state: 'hidden' })

  await page.goto(`${WEB}/chat/${noEvidenceChat.meta.conversation_id}`, {
    waitUntil: 'domcontentloaded',
  })
  await page.getByText('未在知识库中找到依据。').waitFor({ timeout: 15000 })
  const noEvidenceCitationRegions = await page.getByRole('region', { name: '知识库引用' }).count()
  check('chat_ui_no_evidence_has_no_citation_cards', noEvidenceCitationRegions === 0, {
    citation_regions: noEvidenceCitationRegions,
  })
  await shot('production_no_evidence_1440_light')
  results.citations = {
    conversation_id: metaConversationId,
    message_id: metaMessageId,
    citation_count: citationItems.length,
    first_citation: {
      kb_name: firstCitation.kb_name,
      doc_name: firstCitation.doc_name,
      seq: firstCitation.seq,
      score_kind: firstCitation.score_kind,
    },
    detail_content_source: citationDetailRes.json?.content_source,
    no_evidence_conversation_id: noEvidenceChat.meta?.conversation_id,
  }

  // ---------- Knowledge-base deletion confirmation, 404s, cascade counts, and folder count reset ----------
  await gotoDetail(kbId)
  await openSettingsTab()
  await page.getByRole('button', { name: '删除知识库' }).click()
  const deleteKbDialog = page.getByRole('dialog', { name: '删除知识库' })
  await deleteKbDialog.waitFor()
  const deleteKbPromise = page.waitForResponse(
    (res) =>
      res.url().endsWith(`/v1/knowledge-bases/${kbId}`) && res.request().method() === 'DELETE',
  )
  await deleteKbDialog.getByRole('button', { name: '确认删除' }).click()
  const deleteKbRes = await deleteKbPromise
  check('delete_kb_ui_http', deleteKbRes.status() === 204, {
    status: deleteKbRes.status(),
  })
  await page.waitForURL(/\/knowledge$/, { timeout: 15000 })
  await page.getByRole('heading', { name: '知识库', level: 1 }).waitFor()
  const deletedLinkCount = await page
    .getByRole('link', { name: new RegExp(`打开知识库.*${kbName}`) })
    .count()
  const remainingKbLink = page.getByRole('link', {
    name: new RegExp(`打开知识库.*${emptyKb.name}`),
  })
  await remainingKbLink.waitFor({ timeout: 10000 })
  const remainingCount = await remainingKbLink.count()
  check('deleted_kb_removed_from_list', deletedLinkCount === 0 && remainingCount === 1, {
    deleted_link_count: deletedLinkCount,
    remaining_kb_count: remainingCount,
  })
  const folderNavAfter = page.getByRole('navigation', { name: '知识库文件夹' })
  await poll(
    async () => {
      const text = await folderNavAfter.innerText()
      return text.includes(folderName) && /\b0\b/.test(text)
    },
    10000,
    200,
    'folder count reset to 0',
  )

  const getKbAfter = await apiCall(`/v1/knowledge-bases/${kbId}`)
  const getDocAfter = await apiCall(`/v1/documents/${docId}`)
  const searchAfter = await apiCall(`/v1/knowledge-bases/${kbId}/search-test`, {
    method: 'POST',
    body: JSON.stringify({ query: uniqueCode }),
  })
  check(
    'deleted_kb_and_document_return_404',
    getKbAfter.status === 404 && getDocAfter.status === 404 && searchAfter.status === 404,
    {
      kb: getKbAfter.status,
      document: getDocAfter.status,
      search_test: searchAfter.status,
    },
  )
  const counts = await adminPool.query(
    `SELECT
       (SELECT count(*)::int FROM kb_documents WHERE kb_id = $1) AS documents,
       (SELECT count(*)::int FROM kb_chunks WHERE kb_id = $1) AS chunks,
       (SELECT count(*)::int FROM kb_test_history WHERE kb_id = $1) AS test_history,
       (SELECT count(*)::int FROM knowledge_bases WHERE id = $1) AS kbs`,
    [kbId],
  )
  const countRow = counts.rows[0]
  check(
    'delete_kb_cascades_documents_chunks_test_history',
    countRow.kbs === 0 &&
      countRow.documents === 0 &&
      countRow.chunks === 0 &&
      countRow.test_history === 0,
    countRow,
  )
  const auditRows = await adminPool.query(
    `SELECT count(*)::int AS count FROM audit_logs WHERE user_id = $1 AND action = 'kb.delete'`,
    [cleanupUserId],
  )
  check('delete_kb_audit_recorded', auditRows.rows[0].count >= 1, {
    audit_count: auditRows.rows[0].count,
  })
  results.delete = {
    kb_status: getKbAfter.status,
    document_status: getDocAfter.status,
    search_test_status: searchAfter.status,
    cascade_counts: countRow,
    audit_count: auditRows.rows[0].count,
  }

  // Empty KB cleanup via API to leave only folder + fresh user cleanup
  await apiCall(`/v1/knowledge-bases/${emptyKb.id}`, { method: 'DELETE' })

  check(
    'no_browser_console_errors',
    results.console_errors.length === 0,
    results.console_errors.slice(0, 3),
  )
  check('no_browser_page_errors', results.page_errors.length === 0, results.page_errors.slice(0, 3))
  check('no_unexpected_http_failures', results.failures.length === 0, results.failures.slice(0, 3))
  check('no_secret_leak_in_responses', results.secret_leak !== true, results.secret_leak ?? false)
  results.ok = true
} catch (error) {
  results.ok = false
  results.error = error instanceof Error ? (error.stack ?? error.message) : String(error)
  console.error('RUN FAILED', results.error)
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(OUT, 'debug_failure.png') }).catch(() => {})
    results.failure_page_text = await page
      .locator('body')
      .innerText()
      .then((text) => text.slice(0, 1500))
      .catch(() => '')
  }
} finally {
  try {
    if (preview && preview.exitCode === null) {
      preview.kill('SIGTERM')
      await Promise.race([new Promise((resolve) => preview.once('exit', resolve)), sleep(2500)])
      if (preview.exitCode === null) preview.kill('SIGKILL')
    }
  } catch {}
  try {
    if (context) await context.close()
  } catch {}
  try {
    if (browser) await browser.close()
  } catch {}
  try {
    if (runtime) await runtime.close()
  } catch {}
  try {
    await closeServer(contractServer)
  } catch {}
  try {
    if (cleanupUserId && adminPool) {
      await adminPool.query('DELETE FROM users WHERE id = $1', [cleanupUserId])
      const remaining = await adminPool.query(
        'SELECT count(*)::int AS count FROM users WHERE id = $1',
        [cleanupUserId],
      )
      deletedUser = remaining.rows[0].count === 0
    }
  } catch (error) {
    results.cleanup.delete_error = String(error).slice(0, 200)
  }
  try {
    if (cleanupEmailHash && redis) {
      await redis.del(
        `auth:code:${cleanupEmailHash}`,
        `auth:lock:${cleanupEmailHash}`,
        `auth:rl:cooldown:${cleanupEmailHash}`,
      )
    }
  } catch {}
  try {
    if (redis) await redis.quit()
  } catch {}
  try {
    if (adminPool) await adminPool.end()
  } catch {}
  results.cleanup = {
    ...results.cleanup,
    user_deleted: deletedUser,
    preview_exited: preview ? preview.exitCode !== null : true,
  }
  results.finished_at = new Date().toISOString()
  writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2), 'utf8')
  console.log(
    'RESULT',
    JSON.stringify({
      ok: results.ok,
      checks: Object.keys(results.checks).length,
      failed_checks: Object.entries(results.checks)
        .filter(([, item]) => !item.ok)
        .map(([name]) => name),
      screenshots: results.screenshots.length,
      cleanup: results.cleanup,
      error: results.error ? results.error.split('\n')[0] : undefined,
    }),
  )
}

if (!results.ok) process.exit(1)
