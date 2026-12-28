import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'

// Production/prototype visual capture for the agent list, creation dialog and configuration detail.
// Requires running local API and web preview plus PostgreSQL/Redis/Vault/MinIO from `.env.test`.
// Usage: node scripts/agents_visual_capture.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.AGENTS_VISUAL_OUT ?? ROOT + '/docs/visual_baselines/agents'
const WEB = process.env.AGENTS_VISUAL_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.AGENTS_VISUAL_API_URL ?? 'http://127.0.0.1:18082'
const PROTOTYPE =
  process.env.AGENTS_VISUAL_PROTOTYPE ??
  new URL('../docs/prototype/prototype_baseline.html', import.meta.url).pathname
const requireWeb = createRequire(ROOT + '/apps/web/package.json')
const { chromium } = requireWeb('@playwright/test')
const apiRequire = createRequire(ROOT + '/apps/api/package.json')
const { Pool } = apiRequire('pg')
const { Redis } = apiRequire('ioredis')

const env = {}
for (const line of readFileSync(ROOT + '/.env.test', 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
  if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '')
}
const PROTO_OUT = process.env.PROTOTYPE_SCREENS_OUT ?? `${ROOT}/tmp/prototype_screens/agents`
mkdirSync(PROTO_OUT, { recursive: true })
mkdirSync(OUT, { recursive: true })

const stamp = Date.now().toString(36)
const results = {
  started_at: new Date().toISOString(),
  stamp,
  screenshots: [],
  checks: {},
  console_errors: [],
  page_errors: [],
  http_failures: [],
}
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
const adminPool = new Pool({ connectionString: env.MIGRATION_DATABASE_URL, max: 4 })
let auth = null
let browser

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
    cookies.push({
      name: nameValue.slice(0, eq),
      value: decodeURIComponent(nameValue.slice(eq + 1)),
      path: '/',
      domain: '127.0.0.1',
    })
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
  if (sent.status !== 200) throw new Error(`send failed ${sent.status}`)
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
  if (verify.status !== 200) throw new Error(`verify failed ${verify.status}`)
  const json = await verify.json()
  return cookiesFrom({ headers: verify.headers, json }, email)
}

async function main() {
  const email = `agents.visual.${stamp}@example.test`
  auth = await loginFresh(email)
  results.userId = auth.user.id

  const providerRes = await apiCall('/v1/providers', {
    method: 'POST',
    body: JSON.stringify({
      vendor_option: 'custom_openai_compatible',
      alias: `智能体截图供应商-${stamp}`,
      base_url: env.PROVIDER_1_BASE_URL,
      api_key: env.PROVIDER_1_API_KEY,
      verify: false,
    }),
  })
  if (![200, 201].includes(providerRes.status))
    throw new Error(`provider create ${providerRes.status}`)
  const provider = providerRes.json?.provider ?? providerRes.json
  await adminPool.query(
    `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
    [provider.id],
  )

  const createModel = async (payload) => {
    const res = await apiCall('/v1/models', { method: 'POST', body: JSON.stringify(payload) })
    if (![200, 201].includes(res.status))
      throw new Error(`model create ${res.status} ${res.text.slice(0, 160)}`)
    return res.json?.model ?? res.json
  }
  const embedding = await createModel({
    name: `截图嵌入-${stamp}`,
    provider_id: provider.id,
    model_key: env.PROVIDER_1_EMBEDDING_MODEL,
    type: 'embedding',
    embedding_dim: 4096,
    status: 'enabled',
  })
  const chat = await createModel({
    name: `DeepSeek 对话-${stamp}`,
    provider_id: provider.id,
    model_key: `chat-${stamp}`,
    type: 'chat',
    capabilities: {
      supports_streaming: true,
      context_window: 128000,
      max_output_tokens: 4096,
      supports_temperature: true,
      temperature_min: 0.2,
      temperature_max: 1.2,
      temperature_step: 0.1,
      supports_reasoning: true,
      reasoning_levels: [
        { value: 'low', label: '快速' },
        { value: 'high', label: '深度思考' },
      ],
      context_tiers: [
        { value: '32k', label: '32K', tokens: 32768 },
        { value: '128k', label: '128K', tokens: 128000 },
      ],
    },
    status: 'enabled',
  })

  const createKb = async (name, description) => {
    const res = await apiCall('/v1/knowledge-bases', {
      method: 'POST',
      body: JSON.stringify({
        name,
        description,
        embedding_model_id: embedding.id,
        agent_model_id: chat.id,
      }),
    })
    if (res.status !== 201) throw new Error(`kb create ${res.status} ${res.text.slice(0, 160)}`)
    return res.json
  }
  const kb1 = await createKb('产品手册', '产品功能与使用说明')
  const kb2 = await createKb('售后政策库', '退款、换货与保修政策')

  const createAgent = async (body) => {
    const res = await apiCall('/v1/agents', { method: 'POST', body: JSON.stringify(body) })
    if (res.status !== 201) throw new Error(`agent create ${res.status} ${res.text.slice(0, 160)}`)
    return res.json?.agent ?? res.json
  }
  const agent1 = await createAgent({
    name: '需求分析助手',
    description: '梳理需求要点，生成结构化需求说明与验收清单',
  })
  const patch1 = await apiCall(`/v1/agents/${agent1.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      version: 1,
      system_prompt:
        '你是需求分析助手。请先澄清目标用户、使用场景与约束，再输出结构化需求说明和可验证的验收标准。',
      model_id: chat.id,
      model_params: {
        thinking_level: 'high',
        temperature: 1.55,
        max_tokens: 8200,
        context_tier: '128k',
      },
      history_turns: 8,
      kb_ids: [kb1.id, kb2.id],
    }),
  })
  if (patch1.status !== 200)
    throw new Error(`agent patch ${patch1.status} ${patch1.text.slice(0, 160)}`)
  const configured = patch1.json?.agent ?? patch1.json
  results.checks.initial_warnings = (patch1.json?.warnings ?? []).map((item) => item.code)
  results.checks.normalized_params = configured.model_params

  const agent2 = await createAgent({
    name: '客服质检助手',
    description: '对照售后政策检查客服回复是否准确、合规',
  })
  const patch2 = await apiCall(`/v1/agents/${agent2.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      version: 1,
      model_id: chat.id,
      history_turns: 6,
      kb_ids: [kb2.id],
    }),
  })
  if (patch2.status !== 200) throw new Error(`agent2 patch ${patch2.status}`)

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
  page.setDefaultTimeout(25000)
  page.on('console', (msg) => {
    if (msg.type() === 'error') results.console_errors.push(msg.text().slice(0, 240))
  })
  page.on('pageerror', (err) => results.page_errors.push(err.message.slice(0, 240)))
  page.on('response', async (res) => {
    let url
    try {
      url = new URL(res.url())
    } catch {
      return
    }
    if (url.pathname.startsWith('/v1/') && res.status() >= 400) {
      results.http_failures.push({
        status: res.status(),
        method: res.request().method(),
        path: url.pathname + url.search,
      })
    }
  })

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
  const setViewport = async (width, height, theme) => {
    await page.setViewportSize({ width, height })
    await setTheme(theme)
    await page.waitForTimeout(220)
  }
  const shot = async (name, checkOverflow = true) => {
    await page.waitForTimeout(150)
    if (checkOverflow) {
      const overflow = await page.evaluate(() => {
        const root = document.documentElement
        const modal = document.querySelector('[role="dialog"]')
        return {
          page: root.scrollWidth > root.clientWidth + 1,
          modal: modal ? modal.scrollWidth > modal.clientWidth + 1 : false,
        }
      })
      results.checks[`no_overflow_${name}`] = !overflow.page && !overflow.modal
      if (overflow.page || overflow.modal) {
        throw new Error(`horizontal overflow in ${name}: ${JSON.stringify(overflow)}`)
      }
    }
    await page.screenshot({ path: `${OUT}/${name}.png` })
    results.screenshots.push(name)
  }
  const matrix = async (base) => {
    await setViewport(1440, 900, 'light')
    await shot(`${base}_1440_light`)
    await setTheme('dark')
    await shot(`${base}_1440_dark`)
    await setViewport(390, 844, 'light')
    await shot(`${base}_390_light`)
    await setTheme('dark')
    await shot(`${base}_390_dark`)
    await setViewport(1440, 900, 'light')
  }

  // Production list
  await page.goto(`${WEB}/agents`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '我的智能体', level: 1 }).waitFor()
  await page.getByRole('heading', { name: '需求分析助手' }).waitFor()
  results.checks.list_cards = await page.locator('article').count()
  results.checks.list_summary = await page.getByText(/共 2 个智能体/).innerText()
  await matrix('production_agents_list')

  // Production create dialog with inline validation
  await page
    .getByRole('button', { name: /新建智能体/ })
    .first()
    .click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await dialog.getByLabel('智能体名称').fill('A<bad')
  await dialog.getByText('名称不能包含引号、尖括号、反引号或控制字符').waitFor()
  results.checks.create_validation_visible = true
  await setViewport(1440, 900, 'light')
  await shot('production_agent_create_invalid_1440_light')
  await setViewport(390, 844, 'light')
  await shot('production_agent_create_invalid_390_light')
  await setViewport(1440, 900, 'light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'detached' })

  // Production detail via in-app navigation (keeps the in-memory access token)
  const targetCard = page.locator('article').filter({ hasText: '需求分析助手' })
  await targetCard.getByRole('link', { name: '配置' }).click()
  await page.getByRole('heading', { name: '需求分析助手', level: 1 }).waitFor()
  results.checks.detail_route = new URL(page.url()).pathname === `/agents/${configured.id}`
  await page.getByLabel('对话模型').waitFor()
  results.checks.detail_model = await page.getByLabel('对话模型').inputValue()
  results.checks.detail_temperature = await page.getByLabel('温度').inputValue()
  results.checks.detail_max_tokens = await page.getByLabel('回复上限').inputValue()
  results.checks.detail_history = await page.getByLabel('记忆轮数').inputValue()
  results.checks.detail_thinking = await page.getByLabel('思考强度').inputValue()
  results.checks.detail_context = await page.getByLabel('上下文长度').inputValue()
  results.checks.detail_kb_checked = await page.locator('input[type="checkbox"]:checked').count()
  results.checks.detail_kb_summary = await page.getByText(/已选 2\/10/).innerText()
  await matrix('production_agent_detail')

  const maxTokens = page.getByLabel('回复上限')
  await maxTokens.fill('9000')
  await page.getByText('模型参数已按当前模型能力调整').waitFor({ timeout: 15000 })
  await page.waitForFunction(
    () => document.querySelector('input[aria-label="回复上限"]')?.value === '4096',
    null,
    { timeout: 15000 },
  )
  results.checks.warning_banner = await page
    .getByText(/已裁剪为 4096|裁剪为 4096/)
    .first()
    .innerText()
  results.checks.max_tokens_after_save = await maxTokens.inputValue()
  await setViewport(1440, 900, 'light')
  await page.evaluate(() => {
    window.scrollTo(0, 0)
    for (const el of document.querySelectorAll('main, main *')) {
      if (el.scrollTop > 0) el.scrollTop = 0
    }
  })
  await page.waitForTimeout(200)
  await shot('production_agent_detail_warning_1440_light')

  // Prototype comparison
  const protoContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  const proto = await protoContext.newPage()
  proto.setDefaultTimeout(15000)
  await proto.goto('file://' + PROTOTYPE, { waitUntil: 'load' })
  await proto.waitForTimeout(500)
  const protoShot = async (name) => {
    await proto.waitForTimeout(220)
    await proto.screenshot({ path: `${PROTO_OUT}/${name}.png` })
    results.screenshots.push(name)
  }
  await proto.evaluate(() => showView('agents'))
  await proto.waitForTimeout(300)
  await proto.setViewportSize({ width: 1440, height: 900 })
  await proto.evaluate(() => setTheme('light'))
  await protoShot('prototype_agents_list_1440_light')
  await proto.evaluate(() => setTheme('dark'))
  await protoShot('prototype_agents_list_1440_dark')
  await proto.setViewportSize({ width: 390, height: 844 })
  await proto.evaluate(() => setTheme('light'))
  await protoShot('prototype_agents_list_390_light')
  await proto.setViewportSize({ width: 1440, height: 900 })
  await proto.evaluate(() => setTheme('light'))
  await proto.evaluate(() => openCreateAgentModal())
  await protoShot('prototype_agent_create_modal_1440_light')
  await proto.evaluate(() => closeModal?.())
  await proto.waitForTimeout(200)
  await proto.evaluate(() => showAgentDetail('需求分析助手'))
  await proto.waitForTimeout(350)
  await protoShot('prototype_agent_detail_1440_light')
  await proto.setViewportSize({ width: 390, height: 844 })
  await protoShot('prototype_agent_detail_390_light')
  await protoContext.close()

  results.checks.no_console_errors = results.console_errors.length === 0
  results.checks.no_page_errors = results.page_errors.length === 0
  results.checks.no_http_failures = results.http_failures.length === 0
}

try {
  await main()
} catch (error) {
  results.error = error instanceof Error ? error.message : String(error)
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => undefined)
  if (auth?.user?.id) {
    await adminPool.query('DELETE FROM users WHERE id = $1', [auth.user.id]).catch(() => undefined)
  }
  if (auth?.email) {
    const hash = createHmac('sha256', env.EMAIL_HMAC_KEY).update(auth.email).digest('hex')
    await redis
      .del([`auth:code:${hash}`, `auth:lock:${hash}`, `auth:rl:cooldown:${hash}`])
      .catch(() => undefined)
  }
  await redis.quit().catch(() => undefined)
  await adminPool.end().catch(() => undefined)
  results.finished_at = new Date().toISOString()
  writeFileSync(`${OUT}/capture_results.json`, JSON.stringify(results, null, 2))
  console.log(
    JSON.stringify(
      {
        ok: !results.error,
        shots: results.screenshots.length,
        checks: results.checks,
        error: results.error,
      },
      null,
      2,
    ),
  )
}
