import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

// Real-backend browser E2E: agent trial (SSE + KB citation + sessionStorage clear),
// notification target jumps/deleted targets, and 90-day conversation cleanup → deleted link.
// Runs a real API app on :18082 with only the upstream chat HTTP boundary pointed at a local
// OpenAI-compatible streaming server; PostgreSQL, Redis, Vault, auth, SSE and persistence are real.
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT =
  process.env.AGENT_TRIAL_E2E_OUT ?? ROOT + '/docs/visual_baselines/agent_trial_notifications'
const WEB = process.env.AGENT_TRIAL_E2E_WEB_URL ?? 'http://127.0.0.1:14173'
const API_PORT = Number(process.env.AGENT_TRIAL_E2E_API_PORT ?? 18082)
const API = `http://127.0.0.1:${API_PORT}`
const PROTOTYPE =
  process.env.AGENT_TRIAL_E2E_PROTOTYPE ??
  new URL('../docs/prototype/prototype_baseline.html', import.meta.url).pathname
const requireWeb = createRequire(ROOT + '/apps/web/package.json')
const { chromium } = requireWeb('@playwright/test')
const apiRequire = createRequire(ROOT + '/apps/api/package.json')
const { Pool } = apiRequire('pg')
const { Redis } = apiRequire('ioredis')

const env = {}
for (const line of readFileSync(ROOT + '/.env.test', 'utf8').split('\n')) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
  if (match) {
    const value = match[2].trim().replace(/^['"]|['"]$/g, '')
    env[match[1]] = value
    if (process.env[match[1]] === undefined) process.env[match[1]] = value
  }
}
const PROTO_OUT =
  process.env.PROTOTYPE_SCREENS_OUT ?? `${ROOT}/tmp/prototype_screens/agent_trial_notifications`
mkdirSync(PROTO_OUT, { recursive: true })
mkdirSync(OUT, { recursive: true })

const { createApp } = await import(pathToFileURL(ROOT + '/apps/api/dist/main.js').href)
const { CaptureMailProvider } = await import(
  pathToFileURL(ROOT + '/apps/api/dist/auth/mail-provider.js').href
)
const { OpenAICompatibleAdapter } = await import(
  pathToFileURL(ROOT + '/apps/api/dist/models/provider_adapter.js').href
)
const moduleUrl = pathToFileURL(ROOT + '/apps/api/dist/models/outbound_url.js').href
const { OutboundRequestError } = await import(moduleUrl)

const stamp = Date.now().toString(36)
const results = {
  started_at: new Date().toISOString(),
  stamp,
  screenshots: [],
  checks: {},
  visual_comparison: [],
  api_state: {},
  console_errors: [],
  expected_console_errors: [],
  page_errors: [],
  http_failures: [],
  expected_http_failures: [],
}
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
const adminPool = new Pool({ connectionString: env.MIGRATION_DATABASE_URL, max: 4 })
let auth = null
let browser
let runtime
let upstreamServer
let upstreamPort = 0
const upstreamRequests = []

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const check = (name, ok, evidence) => {
  results.checks[name] = { ok: Boolean(ok), evidence }
  console.log('CHECK', name, Boolean(ok), String(evidence).slice(0, 320))
  if (!ok) throw new Error(`CHECK FAILED: ${name}: ${String(evidence).slice(0, 400)}`)
}

async function apiCall(path, options = {}, token = auth?.accessToken) {
  const method =
    options.method ?? (options.body && !(options.body instanceof FormData) ? 'POST' : 'GET')
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    'X-Request-Id': randomUUID(),
    ...(options.body && !(options.body instanceof FormData)
      ? { 'Content-Type': 'application/json' }
      : {}),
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

function cookiesFrom(res, email) {
  const getSetCookie = res.headers.getSetCookie?.bind(res.headers)
  const raw = getSetCookie ? getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean)
  const cookies = []
  for (const entry of raw) {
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
  return { email, accessToken: res.json?.access_token, user: res.json?.user, cookies }
}

async function loginFresh(email) {
  const ip = `198.51.100.${Math.floor(Math.random() * 60) + 20}`
  const sent = await fetch(API + '/v1/auth/email/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': randomUUID(),
      'X-Forwarded-For': ip,
    },
    body: JSON.stringify({ email }),
  })
  if (sent.status !== 200) throw new Error(`send failed ${sent.status} ${await sent.text()}`)
  const emailHashHex = createHmac('sha256', env.EMAIL_HMAC_KEY).update(email).digest('hex')
  const raw = await redis.get(`auth:code:${emailHashHex}`)
  if (!raw) throw new Error('login code missing')
  const record = JSON.parse(raw)
  let code = null
  for (let i = 0; i < 1_000_000; i += 1) {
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
  if (verify.status !== 200)
    throw new Error(`verify failed ${verify.status} ${await verify.text()}`)
  const json = await verify.json()
  return cookiesFrom({ headers: verify.headers, json }, email)
}

function localStreamTransport() {
  return (url, options) =>
    new Promise((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new OutboundRequestError('ABORTED', 'aborted before connect'))
        return
      }
      const target = new URL(url)
      let responseRef = null
      let settled = false
      const req = createRequire(import.meta.url)('node:http').request(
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
          const body = (async function* iterate() {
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

function startUpstream() {
  upstreamServer = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      if (req.url !== '/chat/completions') {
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
      upstreamRequests.push({
        model: body.model ?? null,
        messages: body.messages ?? [],
        temperature: body.temperature,
        max_tokens: body.max_tokens,
      })
      if (body.model === 'chat-trial-fail') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'upstream unauthorized' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const chunk = (content, finish = null) => ({
        id: 'chatcmpl-e2e-trial',
        object: 'chat.completion.chunk',
        created: 1_700_000_000,
        model: body.model,
        choices: [
          { index: 0, delta: finish ? {} : { role: 'assistant', content }, finish_reason: finish },
        ],
      })
      const payloads = [
        chunk('alpha milestone 验收结论：'),
        chunk('beta 验收通过 [1]。'),
        {
          ...chunk('', 'stop'),
          usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 },
        },
      ]
      let index = 0
      const timer = setInterval(() => {
        if (res.destroyed) {
          clearInterval(timer)
          return
        }
        if (index < payloads.length) {
          res.write(`data: ${JSON.stringify(payloads[index])}\n\n`)
          index += 1
          return
        }
        clearInterval(timer)
        res.end('data: [DONE]\n\n')
      }, 35)
    })
  })
  return new Promise((resolve) => {
    upstreamServer.listen(0, '127.0.0.1', () => {
      upstreamPort = upstreamServer.address().port
      resolve()
    })
  })
}

async function main() {
  await startUpstream()
  const capture = new CaptureMailProvider()
  runtime = await createApp({
    mailProvider: capture,
    chat: {
      adapter: new OpenAICompatibleAdapter(undefined, localStreamTransport()),
      streamTimeouts: { connectMs: 1000, firstTokenMs: 3000, idleMs: 1500, totalMs: 15000 },
      retryDelayMs: 5,
      heartbeatMs: 60,
    },
  })
  await runtime.app.listen(API_PORT, '127.0.0.1')

  auth = await loginFresh(`trial.e2e.${stamp}@example.test`)
  results.userId = auth.user.id

  const providerRes = await apiCall('/v1/providers', {
    method: 'POST',
    body: JSON.stringify({
      vendor_option: 'deepseek',
      api_key: 'sk-e2e-trial-provider-key-abcdef1234567890',
      verify: false,
    }),
  })
  check(
    'provider_created',
    providerRes.status === 201,
    `${providerRes.status} ${providerRes.text.slice(0, 200)}`,
  )
  const providerId = providerRes.json.id
  await adminPool.query(
    `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
    [providerId],
  )

  const chatModelRes = await apiCall('/v1/models', {
    method: 'POST',
    body: JSON.stringify({
      name: '试运行验收模型',
      provider_id: providerId,
      model_key: 'chat-trial-ok',
      type: 'chat',
      capabilities: {
        supports_streaming: true,
        context_window: 8192,
        max_output_tokens: 4096,
        supports_temperature: true,
        temperature_min: 0,
        temperature_max: 2,
        temperature_step: 0.1,
      },
    }),
  })
  const chatModel = chatModelRes.json
  check(
    'chat_model_created',
    chatModelRes.status === 201,
    `${chatModelRes.status} ${chatModelRes.text.slice(0, 200)}`,
  )
  const embeddingRes = await apiCall('/v1/models', {
    method: 'POST',
    body: JSON.stringify({
      name: '试运行嵌入模型',
      provider_id: providerId,
      model_key: 'embed-trial-stub',
      type: 'embedding',
      embedding_dim: 4,
      capabilities: {},
    }),
  })
  const embeddingModel = embeddingRes.json
  check(
    'embedding_model_created',
    embeddingRes.status === 201,
    `${embeddingRes.status} ${embeddingRes.text.slice(0, 200)}`,
  )
  await apiCall('/v1/settings', {
    method: 'PATCH',
    headers: { 'If-Match': '"1"' },
    body: JSON.stringify({
      default_model_id: chatModel.id,
      global_instructions: '回答保持简洁并标注引用。',
    }),
  })

  const kbRes = await apiCall('/v1/knowledge-bases', {
    method: 'POST',
    body: JSON.stringify({
      name: `试运行验收知识库 ${stamp}`,
      embedding_model_id: embeddingModel.id,
    }),
  })
  const kb = kbRes.json
  check('kb_created', kbRes.status === 201, `${kbRes.status} ${kbRes.text.slice(0, 200)}`)
  const searchConfigRes = await apiCall(`/v1/knowledge-bases/${kb.id}/search-config`, {
    method: 'PATCH',
    body: JSON.stringify({ search_mode: 'full_text' }),
  })
  check('kb_full_text_search_config', searchConfigRes.status === 200, searchConfigRes.status)
  const doc = await adminPool.query(
    `INSERT INTO kb_documents (user_id, kb_id, name, source_type, size_bytes, status, chunk_count, char_count)
     VALUES ($1, $2, '验收手册.txt', 'blank', 64, 'indexed', 1, 64) RETURNING id`,
    [auth.user.id, kb.id],
  )
  await adminPool.query(
    `INSERT INTO kb_chunks
       (user_id, kb_id, document_id, generation, seq, content, token_count, embedding_model_id,
        embedding_dim, embedding, search_tsv)
     VALUES ($1, $2, $3, 1, 1, 'alpha milestone 是 beta 验收的唯一依据。', 10, $4, 4,
             '[0,0,0,0]'::vector, to_tsvector('simple', 'alpha milestone 是 beta 验收的唯一依据。'))`,
    [auth.user.id, kb.id, doc.rows[0].id, embeddingModel.id],
  )
  const skillRes = await apiCall('/v1/resources', {
    method: 'POST',
    body: JSON.stringify({
      type: 'skill',
      name: `引用技能 ${stamp}`,
      description: '要求标注引用',
      content: '回答时保留知识库引用编号。',
    }),
  })
  check(
    'skill_created',
    skillRes.status === 201,
    `${skillRes.status} ${skillRes.text.slice(0, 200)}`,
  )
  const skill = skillRes.json
  const agentCreateRes = await apiCall('/v1/agents', {
    method: 'POST',
    body: JSON.stringify({ name: `试运行验收助手 ${stamp}`, description: '真实试运行浏览器验收' }),
  })
  const agent = agentCreateRes.json
  const agentPatchRes = await apiCall(`/v1/agents/${agent.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      system_prompt: '你是严谨的验收助手。',
      model_id: chatModel.id,
      kb_ids: [kb.id],
      skill_ids: [skill.id],
      model_params: { temperature: 0.3, max_tokens: 256 },
    }),
  })
  check(
    'agent_configured',
    agentPatchRes.status === 200,
    `${agentPatchRes.status} ${agentPatchRes.text.slice(0, 240)}`,
  )

  // Failure model/agent for visible trial error.
  const failModelRes = await apiCall('/v1/models', {
    method: 'POST',
    body: JSON.stringify({
      name: '试运行失败模型',
      provider_id: providerId,
      model_key: 'chat-trial-fail',
      type: 'chat',
      capabilities: { supports_streaming: true, context_window: 8192, max_output_tokens: 1024 },
    }),
  })
  const failModel = failModelRes.json
  const failAgentCreate = await apiCall('/v1/agents', {
    method: 'POST',
    body: JSON.stringify({ name: `失败验收助手 ${stamp}`, description: '失败可见验收' }),
  })
  const failAgent = failAgentCreate.json
  await apiCall(`/v1/agents/${failAgent.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ system_prompt: '失败可见。', model_id: failModel.id }),
  })

  // Scheduled task + conversations + notifications for target jump and cleanup target deletion.
  const taskRow = await adminPool.query(
    `INSERT INTO scheduled_tasks
       (user_id, name, schedule_kind, schedule_time, schedule_preset, prompt, next_run_at)
     VALUES ($1, $2, 'daily', '09:00', 'daily_0830', '每日摘要验收', now() + interval '1 day')
     RETURNING id`,
    [auth.user.id, `消息跳转任务 ${stamp}`],
  )
  const taskId = taskRow.rows[0].id
  const oldConv = await adminPool.query(
    `INSERT INTO conversations (user_id, title, status, created_at, updated_at)
     VALUES ($1, '超期验收对话', 'idle', now() - interval '120 days', now() - interval '120 days')
     RETURNING id`,
    [auth.user.id],
  )
  const oldConvId = oldConv.rows[0].id
  const seedNotification = async (type, title, body, link) => {
    const res = await adminPool.query(
      `INSERT INTO notifications (user_id, type, title, body, link, created_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, now()) RETURNING id`,
      [auth.user.id, type, title, body, JSON.stringify(link)],
    )
    return res.rows[0].id
  }
  const nTask = await seedNotification('info', '定时任务可跳转', '点击打开对应任务运行历史', {
    view: 'workspace',
    tab: 'scheduled',
    task_id: taskId,
  })
  const nDeleted = await seedNotification('warning', '已删除对话通知', '该对话已不存在', {
    view: 'chat',
    conversation_id: randomUUID(),
  })
  const nOld = await seedNotification('info', '超期对话通知', '清理后应提示目标已删除', {
    view: 'chat',
    conversation_id: oldConvId,
  })
  const nUsage = await seedNotification('success', '用量入口', '查看用量账本', { view: 'usage' })
  results.api_state.notifications = { nTask, nDeleted, nOld, nUsage }

  browser = await chromium.launch({
    executablePath: '/usr/local/bin/chromium',
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  await context.addCookies(auth.cookies)
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text().slice(0, 240)
    results.console_errors.push(text)
  })
  page.on('pageerror', (err) => results.page_errors.push(err.message.slice(0, 240)))
  page.on('response', (res) => {
    let url
    try {
      url = new URL(res.url())
    } catch {
      return
    }
    if (!url.pathname.startsWith('/v1/') || res.status() < 400) return
    results.http_failures.push({
      status: res.status(),
      method: res.request().method(),
      path: url.pathname + url.search,
    })
  })

  const shot = async (name, options = {}) => {
    await page.evaluate(() => {
      document
        .querySelectorAll('[aria-label="通知提示"] button[aria-label="关闭提示"]')
        .forEach((button) => button.click())
    })
    await page.waitForTimeout(200)
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: options.fullPage ?? false })
    results.screenshots.push(`${name}.png`)
  }
  const setTheme = async (theme) => {
    await page.evaluate((value) => {
      try {
        window.localStorage.setItem('agentstudio.theme', value)
      } catch {}
      document.documentElement.dataset.theme = value
      document.documentElement.dataset.themePreference = value
    }, theme)
    await page.waitForTimeout(180)
  }
  const setViewport = async (width, height, theme = 'light') => {
    await page.setViewportSize({ width, height })
    await setTheme(theme)
  }

  // --- Trial: real SSE, citation, duration, usage, sessionStorage and clear ---
  await page.goto(`${WEB}/agents/${agent.id}`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="agent-trial-panel"]')
  check(
    'trial_panel_visible',
    await page.locator('[data-testid="agent-trial-panel"]').isVisible(),
    'right panel rendered',
  )
  const panel = page.locator('[data-testid="agent-trial-panel"]')
  await panel.locator('#agent-trial-input').fill('alpha milestone')
  await panel.locator('#agent-trial-input').press('Enter')
  await page.waitForSelector('[data-trial-exchange] [data-status="done"]', { timeout: 20000 })
  const exchangeText = await page.locator('[data-trial-exchange]').first().innerText()
  check('trial_answer_rendered', exchangeText.includes('beta 验收通过'), exchangeText.slice(0, 180))
  check(
    'trial_citation_rendered',
    exchangeText.includes('验收手册.txt'),
    exchangeText.slice(0, 240),
  )
  check('trial_usage_rendered', exchangeText.includes('30 tokens'), exchangeText.slice(0, 240))
  check('trial_duration_rendered', /耗时/.test(exchangeText), exchangeText.slice(0, 240))
  const lastUpstream = upstreamRequests.at(-1)
  const systemText = (lastUpstream?.messages ?? [])
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n')
  check(
    'trial_real_upstream_prompt',
    Boolean(lastUpstream) &&
      systemText.includes('你是严谨的验收助手。') &&
      systemText.includes('回答时保留知识库引用编号。') &&
      systemText.includes('alpha milestone') &&
      lastUpstream.temperature === 0.3 &&
      lastUpstream.max_tokens === 256,
    JSON.stringify({
      model: lastUpstream?.model,
      temperature: lastUpstream?.temperature,
      max_tokens: lastUpstream?.max_tokens,
    }),
  )
  const sessionBefore = await page.evaluate(() => {
    const key = Object.keys(window.sessionStorage).find((k) =>
      k.startsWith('agentstudio:agent-trial:v1:'),
    )
    if (!key) return { key: null, count: 0 }
    const value = JSON.parse(window.sessionStorage.getItem(key) || '{}')
    return { key, count: Array.isArray(value.items) ? value.items.length : 0 }
  })
  check('trial_saved_in_session_storage', sessionBefore.count === 1, JSON.stringify(sessionBefore))
  const usageRes = await apiCall('/v1/usage/summary?range=month')
  const trialUsage = (usageRes.json?.items ?? usageRes.json?.by_source ?? []).find?.(
    (item) => item.source === 'agent_trial',
  )
  const trialUsageCount = await adminPool.query(
    `SELECT count(*)::int AS count FROM usage_events WHERE user_id = $1 AND source = 'agent_trial'`,
    [auth.user.id],
  )
  check(
    'trial_usage_event_recorded',
    trialUsageCount.rows[0].count === 1,
    JSON.stringify(trialUsageCount.rows[0]),
  )
  const noConversation = await adminPool.query(
    `SELECT count(*)::int AS count FROM conversations WHERE user_id = $1`,
    [auth.user.id],
  )
  check(
    'trial_creates_no_conversation',
    noConversation.rows[0].count === 1,
    `conversations=${noConversation.rows[0].count}`,
  )

  await setViewport(1440, 900, 'light')
  await shot('production_trial_done_1440_light')
  await setViewport(1440, 900, 'dark')
  await shot('production_trial_done_1440_dark')
  await setViewport(390, 844, 'light')
  await page.locator('button', { hasText: '试运行' }).first().click()
  await page.waitForSelector('[data-testid="agent-trial-panel"]')
  await shot('production_trial_done_390_light')
  await setViewport(390, 844, 'dark')
  await shot('production_trial_done_390_dark')
  await setViewport(1440, 900, 'light')

  // Clear only browser sessionStorage; usage ledger and audit remain.
  await page.locator('[data-testid="agent-trial-panel"] button', { hasText: '清空记录' }).click()
  await page.waitForFunction(() => {
    return !Object.keys(window.sessionStorage).some((k) =>
      k.startsWith('agentstudio:agent-trial:v1:'),
    )
  })
  await page.waitForFunction(() => document.querySelectorAll('[data-trial-exchange]').length === 0)
  const clearToastVisible = await page
    .getByText('用量账本与审计记录保留')
    .first()
    .isVisible()
    .catch(() => false)
  check('trial_clear_only_browser', clearToastVisible, 'toast shown and sessionStorage cleared')
  const afterClearUsage = await adminPool.query(
    `SELECT count(*)::int AS count FROM usage_events WHERE user_id = $1 AND source = 'agent_trial'`,
    [auth.user.id],
  )
  const clearAudit = await adminPool.query(
    `SELECT count(*)::int AS count FROM audit_logs WHERE user_id = $1 AND action = 'agent_trial_cleared'`,
    [auth.user.id],
  )
  check(
    'trial_clear_keeps_usage_and_audit',
    afterClearUsage.rows[0].count === 1 && clearAudit.rows[0].count >= 1,
    JSON.stringify({ usage: afterClearUsage.rows[0].count, audit: clearAudit.rows[0].count }),
  )
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="agent-trial-panel"]')
  await page.waitForTimeout(350)
  check(
    'trial_clear_persists_after_reload',
    (await page.locator('[data-trial-exchange]').count()) === 0,
    'no restored trial exchanges after reload',
  )

  // Failure visible on trial panel.
  await page.goto(`${WEB}/agents/${failAgent.id}`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-testid="agent-trial-panel"]')
  await page.locator('[data-testid="agent-trial-panel"] #agent-trial-input').fill('触发失败可见')
  await page.locator('[data-testid="agent-trial-panel"] #agent-trial-input').press('Enter')
  await page.waitForSelector(
    '[data-testid="agent-trial-panel"] [data-status="failed"] [role="alert"]',
    {
      timeout: 20000,
    },
  )
  const failText = await page
    .locator('[data-testid="agent-trial-panel"] [data-status="failed"]')
    .innerText()
  check('trial_failure_visible', failText.length > 0, failText.slice(0, 160))
  await shot('production_trial_failed_1440_light')

  // --- Notifications: target status, deleted toast, jump to scheduled task ---
  await page.goto(`${WEB}/notifications`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('[data-notification-id]')
  check(
    'notifications_list_rendered',
    (await page.locator('[data-notification-id]').count()) === 4,
    `items=${await page.locator('[data-notification-id]').count()}`,
  )
  const deletedItem = page.locator(`[data-notification-id="${nDeleted}"]`)
  check(
    'notification_deleted_status',
    (await deletedItem.getAttribute('data-target-status')) === 'deleted',
    await deletedItem.innerText(),
  )
  check(
    'notification_deleted_chip',
    (await deletedItem.innerText()).includes('目标已删除'),
    await deletedItem.innerText(),
  )
  await deletedItem.click()
  await page.getByText('目标已删除', { exact: true }).last().waitFor({ timeout: 5000 })
  check(
    'notification_deleted_click_toast',
    new URL(page.url()).pathname === '/notifications',
    page.url(),
  )
  await page.waitForTimeout(1200)

  await page.locator(`[data-notification-id="${nTask}"]`).click()
  await page.waitForURL(/\/workspace\?tab=scheduled&task=/)
  check('notification_jump_scheduled_task', page.url().includes(`task=${taskId}`), page.url())
  await page
    .waitForSelector(`[data-task-id="${taskId}"]`, { timeout: 10000 })
    .catch(() => undefined)
  const focused = await page
    .locator(`[data-task-id="${taskId}"]`)
    .getAttribute('data-focused')
    .catch(() => null)
  check('scheduled_task_focused_from_notification', focused === 'true', `data-focused=${focused}`)

  await page.goto(`${WEB}/notifications`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector(`[data-notification-id="${nUsage}"]`)
  await page.locator(`[data-notification-id="${nUsage}"]`).click()
  await page.waitForURL(/\/usage$/)
  check('notification_jump_usage', new URL(page.url()).pathname === '/usage', page.url())

  // Cleanup preview + manual cleanup; old notification link becomes deleted target.
  const settingsRes = await apiCall('/v1/settings')
  const patchedSettings = await apiCall('/v1/settings', {
    method: 'PATCH',
    headers: { 'If-Match': `"${settingsRes.json.version}"` },
    body: JSON.stringify({ auto_cleanup_enabled: true, auto_cleanup_days: 90 }),
  })
  check('cleanup_settings_saved', patchedSettings.status === 200, patchedSettings.status)
  const previewRes = await apiCall('/v1/settings/cleanup-preview')
  check(
    'cleanup_preview_one',
    previewRes.status === 200 && previewRes.json.eligible_count === 1,
    previewRes.text,
  )
  const cleanupRes = await apiCall('/v1/settings/cleanup', { method: 'POST' })
  check(
    'cleanup_deleted_one',
    cleanupRes.status === 200 && cleanupRes.json.deleted_count === 1,
    cleanupRes.text,
  )
  const oldConvGone = await adminPool.query(
    `SELECT count(*)::int AS count FROM conversations WHERE id = $1`,
    [oldConvId],
  )
  check(
    'cleanup_old_conversation_removed',
    oldConvGone.rows[0].count === 0,
    JSON.stringify(oldConvGone.rows[0]),
  )

  await page.goto(`${WEB}/notifications`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector(`[data-notification-id="${nOld}"]`)
  const oldItem = page.locator(`[data-notification-id="${nOld}"]`)
  check(
    'notification_target_deleted_after_cleanup',
    (await oldItem.getAttribute('data-target-status')) === 'deleted',
    await oldItem.innerText(),
  )
  await oldItem.click()
  await page.getByText('目标已删除', { exact: true }).last().waitFor({ timeout: 5000 })
  check(
    'cleaned_notification_click_toast',
    new URL(page.url()).pathname === '/notifications',
    page.url(),
  )
  await page.waitForTimeout(900)

  await setViewport(1440, 900, 'light')
  await shot('production_notifications_1440_light')
  await setViewport(1440, 900, 'dark')
  await shot('production_notifications_1440_dark')
  await setViewport(390, 844, 'light')
  await shot('production_notifications_390_light', { fullPage: false })
  await setViewport(390, 844, 'dark')
  await shot('production_notifications_390_dark', { fullPage: false })
  await setViewport(1440, 900, 'light')

  // Prototype references (static HTML) for visual comparison.
  try {
    const proto = await context.newPage()
    await proto.goto(pathToFileURL(PROTOTYPE).href, { waitUntil: 'load' })
    await proto.waitForTimeout(500)
    await proto.locator('[data-nav="notifications"]').first().click()
    await proto.waitForTimeout(400)
    await proto.screenshot({ path: `${PROTO_OUT}/prototype_notifications_1440_light.png` })
    results.screenshots.push('prototype_notifications_1440_light.png')
    await proto.evaluate(() => document.body.classList.add('dark'))
    await proto.waitForTimeout(250)
    await proto.screenshot({ path: `${PROTO_OUT}/prototype_notifications_1440_dark.png` })
    results.screenshots.push('prototype_notifications_1440_dark.png')
    await proto.close()
  } catch (error) {
    results.visual_comparison.push({
      item: 'prototype_notifications',
      status: 'capture_failed',
      detail: String(error).slice(0, 200),
    })
  }

  results.visual_comparison.push(
    {
      item: 'V-TRL-01',
      production: 'production_trial_done_1440_light.png',
      prototype: 'docs/visual_baselines/agents/prototype_agent_detail_1440_light.png',
      status: 'difference_logged',
      detail:
        '生产为持久化右栏试运行面板（真实 SSE、引用、耗时、Token、sessionStorage 清空），原型为配置/能力/试运行三 Tab 本地模拟；生产改为右栏便于边配置边试运行，记录与审计口径按真实试运行约束落地。',
    },
    {
      item: 'V-TRL-02',
      production: 'production_trial_done_390_light.png',
      prototype: 'docs/visual_baselines/agents/prototype_agent_detail_390_light.png',
      status: 'difference_logged',
      detail:
        '移动端生产以底部抽屉 + FAB 展示试运行，保留输入、停止与清空；原型为 Tab 内联本地模拟。',
    },
    {
      item: 'V-NTF-01',
      production: 'production_notifications_1440_light.png',
      prototype: 'prototype_notifications_1440_light.png',
      status: 'difference_logged',
      detail:
        '生产消息中心按真实通知展示筛选、未读、类型标签与目标状态；目标已删除显示 chip 与点击 toast，不跳转。原型为演示通知列表且含「清理已读」「演示主线」按钮，生产仅保留有 API 契约的「全部标为已读」（清理已读无对应接口，不在本任务范围）。',
    },
    {
      item: 'V-NTF-02',
      production: 'production_notifications_390_dark.png',
      prototype: 'prototype_notifications_1440_dark.png',
      status: 'difference_logged',
      detail: '生产增加 390 移动端单列响应式与暗色令牌；原型暗色参考仅验证配色层级。',
    },
  )

  results.completed_at = new Date().toISOString()
  results.console_errors = results.console_errors.filter(
    (text) => !/Failed to load resource.*status of (?!2..)/.test(text),
  )
  check(
    'no_unexpected_page_errors',
    results.page_errors.length === 0,
    results.page_errors.join('; '),
  )
  check(
    'no_unexpected_http_failures',
    results.http_failures.length === 0,
    JSON.stringify(results.http_failures),
  )
  writeFileSync(`${OUT}/e2e_results.json`, JSON.stringify(results, null, 2))
  console.log('Agent trial/notifications E2E PASSED', Object.keys(results.checks).length, 'checks')
}

try {
  await main()
} catch (error) {
  results.failure = String(error?.stack ?? error)
  writeFileSync(`${OUT}/e2e_results.json`, JSON.stringify(results, null, 2))
  console.error(error)
  process.exitCode = 1
} finally {
  if (browser) await browser.close().catch(() => undefined)
  if (runtime) await runtime.close().catch(() => undefined)
  if (upstreamServer) await new Promise((resolve) => upstreamServer.close(() => resolve()))
  if (adminPool) await adminPool.end().catch(() => undefined)
  await redis.quit().catch(() => undefined)
}
