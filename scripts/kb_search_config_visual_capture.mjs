import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'

// Production/prototype screenshot capture for knowledge search configuration and document enablement.
// Requires running local API, web preview, worker, PG, Redis, Vault, MinIO and provider credentials in `.env.test`.
// Usage: node scripts/kb_search_config_visual_capture.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.KB_VISUAL_OUT ?? '/tmp/agentstudio_visual/kb_search_config'
const WEB = process.env.KB_VISUAL_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.KB_VISUAL_API_URL ?? 'http://127.0.0.1:18082'
const PROTOTYPE =
  process.env.KB_VISUAL_PROTOTYPE ??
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
const PROTO_OUT =
  process.env.PROTOTYPE_SCREENS_OUT ?? `${ROOT}/tmp/prototype_screens/kb_search_config`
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
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  throw new Error(`poll timeout: ${label}; last=${String(last).slice(0, 200)}`)
}

async function multipartFile(name, content) {
  const form = new FormData()
  form.append('purpose', 'kb_document')
  form.append('file', new Blob([content], { type: 'text/markdown' }), name)
  return form
}

async function main() {
  const email = `searchcfg.visual.${stamp}@example.test`
  auth = await loginFresh(email)
  results.userId = auth.user.id

  const providerRes = await apiCall('/v1/providers', {
    method: 'POST',
    body: JSON.stringify({
      vendor_option: 'custom_openai_compatible',
      alias: `配置截图供应商-${stamp}`,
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
    name: `配置截图嵌入-${stamp}`,
    provider_id: provider.id,
    model_key: env.PROVIDER_1_EMBEDDING_MODEL,
    type: 'embedding',
    embedding_dim: 4096,
    status: 'enabled',
  })
  const chat = await createModel({
    name: `配置截图对话-${stamp}`,
    provider_id: provider.id,
    model_key: env.PROVIDER_1_MODEL,
    type: 'chat',
    capabilities: { supports_vision: false },
    status: 'enabled',
  })
  const rerank = await createModel({
    name: `配置截图重排-${stamp}`,
    provider_id: provider.id,
    model_key: `rerank-${stamp}`,
    type: 'rerank',
    status: 'enabled',
  })

  const kbRes = await apiCall('/v1/knowledge-bases', {
    method: 'POST',
    body: JSON.stringify({
      name: `搜索配置演示-${stamp}`,
      description: '用于核对搜索配置弹窗、配置摘要与文档启停状态',
      embedding_model_id: embedding.id,
      agent_model_id: chat.id,
    }),
  })
  if (kbRes.status !== 201) throw new Error(`kb create ${kbRes.status} ${kbRes.text.slice(0, 160)}`)
  const kb = kbRes.json

  const fileForm = await multipartFile(
    'refund_policy.md',
    [
      '# 退款政策',
      '退款申请需要在签收后七日内提交，退款金额将原路退回支付账户。',
      '退款审核通常在三个工作日内完成，到账时间取决于支付渠道。',
      '',
      '## 物流说明',
      '快递通常在三到五个工作日送达，偏远地区可能需要额外一到两天。',
    ].join('\n'),
  )
  const fileRes = await apiCall('/v1/files', { method: 'POST', body: fileForm })
  if (fileRes.status !== 201) throw new Error(`file upload ${fileRes.status}`)
  const docRes = await apiCall(`/v1/knowledge-bases/${kb.id}/documents`, {
    method: 'POST',
    body: JSON.stringify({ file_id: fileRes.json.id, name: 'refund_policy.md' }),
  })
  if (docRes.status !== 202)
    throw new Error(`document create ${docRes.status} ${docRes.text.slice(0, 160)}`)
  const docId = docRes.json.id
  const indexed = await poll(
    async () => {
      const res = await apiCall(`/v1/documents/${docId}`)
      if (res.json?.status === 'indexed') return res.json
      if (res.json?.status === 'failed') throw new Error(`document failed: ${res.json.error_code}`)
      return null
    },
    90000,
    1200,
    'document indexed',
  )

  const configRes = await apiCall(`/v1/knowledge-bases/${kb.id}/search-config`, {
    method: 'PATCH',
    body: JSON.stringify({
      search_mode: 'mixed',
      embedding_weight: 0.5,
      using_rerank: true,
      rerank_model_id: rerank.id,
      rerank_candidate_num: 30,
      rerank_weight: 0.5,
      limit: 5000,
      similarity: 0,
      query_extension: false,
      query_extension_model_id: null,
      query_extension_prompt: null,
    }),
  })
  if (configRes.status !== 200)
    throw new Error(`search config patch ${configRes.status} ${configRes.text.slice(0, 160)}`)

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
  const shot = async (name, checkOverflow = false) => {
    await page.waitForTimeout(180)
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
    await shot(`${base}_1440_light`, true)
    await setTheme('dark')
    await shot(`${base}_1440_dark`, true)
    await setViewport(390, 844, 'light')
    await shot(`${base}_390_light`, true)
    await setTheme('dark')
    await shot(`${base}_390_dark`, true)
    await setViewport(1440, 900, 'light')
  }

  await page.goto(`${WEB}/knowledge/${kb.id}?tab=settings`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: kb.name, level: 1 }).waitFor()
  const summary = page.getByTestId('kb-search-config-summary')
  await summary.waitFor()
  const summaryText = await summary.innerText()
  results.checks.settings_summary = summaryText
  await matrix('production_search_config_settings')

  await page.getByRole('button', { name: '打开搜索配置' }).click()
  const dialog = page.getByRole('dialog', { name: '搜索配置' })
  await dialog.waitFor()
  await matrix('production_search_config_modal_mode')

  await dialog.getByRole('tab', { name: '搜索过滤' }).click()
  await setViewport(1440, 900, 'light')
  await shot('production_search_config_modal_limit_1440_light', true)
  await setTheme('dark')
  await shot('production_search_config_modal_limit_1440_dark', true)
  await setViewport(390, 844, 'light')
  await shot('production_search_config_modal_limit_390_light', true)

  await setViewport(1440, 900, 'light')
  await dialog.getByRole('tab', { name: '问题优化' }).click()
  await dialog.getByRole('checkbox', { name: '使用问题优化' }).check()
  await shot('production_search_config_modal_query_extension_1440_light', true)
  await setViewport(390, 844, 'light')
  await shot('production_search_config_modal_query_extension_390_light', true)

  await setViewport(1440, 900, 'light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'detached' })
  await page.getByRole('tab', { name: '搜索测试' }).click()
  await page.getByRole('textbox', { name: '搜索测试' }).fill('退款')
  await page.getByRole('button', { name: '测试搜索' }).click()
  await page.getByText(/命中 \d+ 个分段/).waitFor()
  const resultText = await page.getByText(/命中 \d+ 个分段/).innerText()
  results.checks.search_result = resultText
  await shot('production_search_config_search_result_1440_light', true)
  await setViewport(390, 844, 'light')
  await shot('production_search_config_search_result_390_light', true)

  await setViewport(1440, 900, 'light')
  await page.getByRole('tab', { name: /文件（/ }).click()
  await page.getByRole('button', { name: '停用' }).click()
  await page.getByText('已停用', { exact: true }).waitFor()
  results.checks.doc_disabled = await page.getByRole('button', { name: '启用' }).isVisible()
  await shot('production_document_disabled_1440_light', true)
  await setViewport(390, 844, 'light')
  await shot('production_document_disabled_390_light', true)

  // Prototype modal screenshots in matching states.
  const protoContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  const proto = await protoContext.newPage()
  proto.setDefaultTimeout(15000)
  await proto.goto('file://' + PROTOTYPE, { waitUntil: 'load' })
  await proto.waitForTimeout(500)
  const protoShots = async (base) => {
    await proto.setViewportSize({ width: 1440, height: 900 })
    await proto.evaluate(() => setTheme('light'))
    await proto.waitForTimeout(200)
    await proto.screenshot({ path: `${PROTO_OUT}/${base}_1440_light.png` })
    results.screenshots.push(`${base}_1440_light`)
    await proto.evaluate(() => setTheme('dark'))
    await proto.waitForTimeout(200)
    await proto.screenshot({ path: `${PROTO_OUT}/${base}_1440_dark.png` })
    results.screenshots.push(`${base}_1440_dark`)
    await proto.setViewportSize({ width: 390, height: 844 })
    await proto.evaluate(() => setTheme('light'))
    await proto.waitForTimeout(200)
    await proto.screenshot({ path: `${PROTO_OUT}/${base}_390_light.png` })
    results.screenshots.push(`${base}_390_light`)
    await proto.evaluate(() => setTheme('dark'))
    await proto.waitForTimeout(200)
    await proto.screenshot({ path: `${PROTO_OUT}/${base}_390_dark.png` })
    results.screenshots.push(`${base}_390_dark`)
  }
  await proto.evaluate(() => {
    showView('kb')
    const name = typeof KBS !== 'undefined' && KBS[0] ? KBS[0].name : null
    if (name) {
      openKbDetail(name)
      openKbSearchConfigModal()
    }
  })
  await proto.waitForTimeout(500)
  const protoHasModal = await proto.locator('#fgCfgBody').count()
  results.checks.prototype_modal = protoHasModal > 0
  if (protoHasModal > 0) {
    await protoShots('prototype_search_config_modal_mode')
    await proto.evaluate(() => fgCfgSwitchTab('limit'))
    await proto.setViewportSize({ width: 1440, height: 900 })
    await proto.evaluate(() => setTheme('light'))
    await proto.waitForTimeout(200)
    await proto.screenshot({
      path: `${PROTO_OUT}/prototype_search_config_modal_limit_1440_light.png`,
    })
    results.screenshots.push('prototype_search_config_modal_limit_1440_light')
    await proto.evaluate(() => fgCfgSwitchTab('queryExtension'))
    await proto.waitForTimeout(200)
    await proto.screenshot({
      path: `${OUT}/prototype_search_config_modal_query_extension_1440_light.png`,
    })
    results.screenshots.push('prototype_search_config_modal_query_extension_1440_light')
  }
  await protoContext.close()

  results.indexed_doc = { id: indexed.id, chunk_count: indexed.chunk_count, name: indexed.name }
  results.checks.no_console_errors = results.console_errors.length === 0
  results.checks.no_page_errors = results.page_errors.length === 0
  results.checks.no_http_failures = results.http_failures.length === 0
  if (!results.checks.settings_summary?.includes('搜索方式'))
    throw new Error('settings summary missing')
  if (!results.checks.doc_disabled) throw new Error('document enable button missing after disable')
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
