import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'

// Captures production web preview states for knowledge search results with real backend storage,
// real retrieval, and a local HTTP rerank contract service injected through the API transport.
// Requires local API, web preview, worker, PostgreSQL, Redis, Vault, MinIO and credentials in `.env.test`.
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.KB_SEARCH_RESULT_VISUAL_OUT ?? '/tmp/agentstudio_visual/kb_search_result'
const WEB = process.env.KB_SEARCH_RESULT_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.KB_SEARCH_RESULT_API_URL ?? 'http://127.0.0.1:18082'
const PROTOTYPE =
  process.env.KB_SEARCH_RESULT_PROTOTYPE ??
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
  process.env.PROTOTYPE_SCREENS_OUT ?? `${ROOT}/tmp/prototype_screens/kb_search_result`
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

async function uploadDocument(kbId, name, content) {
  const fileForm = new FormData()
  fileForm.append('purpose', 'kb_document')
  fileForm.append('file', new Blob([content], { type: 'text/markdown' }), name)
  const fileRes = await apiCall('/v1/files', { method: 'POST', body: fileForm })
  if (fileRes.status !== 201) throw new Error(`file upload ${fileRes.status}`)
  const docRes = await apiCall(`/v1/knowledge-bases/${kbId}/documents`, {
    method: 'POST',
    body: JSON.stringify({
      file_id: fileRes.json.id,
      name,
      chunk_mode: 'custom',
      chunk_size: 200,
      chunk_overlap: 0,
    }),
  })
  if (docRes.status !== 202)
    throw new Error(`document create ${docRes.status} ${docRes.text.slice(0, 160)}`)
  const docId = docRes.json.id
  return poll(
    async () => {
      const res = await apiCall(`/v1/documents/${docId}`)
      if (res.json?.status === 'indexed') return res.json
      if (res.json?.status === 'failed') throw new Error(`document failed: ${res.json.error_code}`)
      return null
    },
    90000,
    1200,
    `document indexed ${name}`,
  )
}

async function main() {
  const email = `searchresult.visual.${stamp}@example.test`
  auth = await loginFresh(email)

  const providerRes = await apiCall('/v1/providers', {
    method: 'POST',
    body: JSON.stringify({
      vendor_option: 'custom_openai_compatible',
      alias: `搜索结果截图供应商-${stamp}`,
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
    name: `搜索结果截图嵌入-${stamp}`,
    provider_id: provider.id,
    model_key: env.PROVIDER_1_EMBEDDING_MODEL,
    type: 'embedding',
    embedding_dim: 4096,
    status: 'enabled',
  })
  const chat = await createModel({
    name: `搜索结果截图对话-${stamp}`,
    provider_id: provider.id,
    model_key: env.PROVIDER_1_MODEL,
    type: 'chat',
    capabilities: { supports_vision: false },
    status: 'enabled',
  })
  const rerank = await createModel({
    name: `搜索结果截图重排-${stamp}`,
    provider_id: provider.id,
    model_key: `rerank-${stamp}`,
    type: 'rerank',
    status: 'enabled',
  })

  const kbRes = await apiCall('/v1/knowledge-bases', {
    method: 'POST',
    body: JSON.stringify({
      name: `搜索结果演示-${stamp}`,
      description: '用于核对搜索测试的得分明细、重排状态与分段来源',
      embedding_model_id: embedding.id,
      agent_model_id: chat.id,
    }),
  })
  if (kbRes.status !== 201) throw new Error(`kb create ${kbRes.status} ${kbRes.text.slice(0, 160)}`)
  const kb = kbRes.json

  const docs = [
    await uploadDocument(
      kb.id,
      'refund_priority.md',
      '# 退款优先处理\n退款申请提交后，退款次日原路退回支付账户，退款审核优先处理。',
    ),
    await uploadDocument(
      kb.id,
      'refund_policy.md',
      '# 退款政策\n退款申请需要在签收后七日内提交，退款常规审核在三个工作日内完成，退款将原路退回。',
    ),
    await uploadDocument(
      kb.id,
      'refund_manual_review.md',
      '# 退款人工审核\n退款金额较大或信息异常时需要人工审核，退款到账时间会相应顺延。',
    ),
  ]

  const configRes = await apiCall(`/v1/knowledge-bases/${kb.id}/search-config`, {
    method: 'PATCH',
    body: JSON.stringify({
      search_mode: 'mixed',
      embedding_weight: 0.5,
      using_rerank: true,
      rerank_model_id: rerank.id,
      rerank_candidate_num: 10,
      rerank_weight: 0.8,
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
        return { page: root.scrollWidth > root.clientWidth + 1 }
      })
      results.checks[`no_overflow_${name}`] = !overflow.page
      if (overflow.page)
        throw new Error(`horizontal overflow in ${name}: ${JSON.stringify(overflow)}`)
    }
    await page.screenshot({ path: `${OUT}/${name}.png` })
    results.screenshots.push(name)
  }
  const matrix = async (base) => {
    await setViewport(1440, 900, 'light')
    await page.evaluate(() => window.scrollTo(0, 0))
    await shot(`${base}_1440_light`, true)
    await setTheme('dark')
    await shot(`${base}_1440_dark`, true)
    await setViewport(390, 844, 'light')
    await page.getByTestId('kb-rerank-status').evaluate((node) => {
      node.scrollIntoView({ block: 'center' })
    })
    await shot(`${base}_390_light`, true)
    await setTheme('dark')
    await shot(`${base}_390_dark`, true)
    await setViewport(1440, 900, 'light')
    await page.evaluate(() => window.scrollTo(0, 0))
  }

  await page.goto(`${WEB}/knowledge/${kb.id}`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: kb.name, level: 1 }).waitFor()
  await page.getByRole('tab', { name: '搜索测试' }).click()
  await page.getByRole('textbox', { name: '搜索测试' }).fill('退款')
  await page.getByRole('button', { name: '测试搜索' }).click()
  const doneStatus = page.getByTestId('kb-rerank-status')
  await doneStatus.waitFor()
  const doneStatusText = await doneStatus.innerText()
  if (!doneStatusText.includes('结果重排完成')) {
    throw new Error(`rerank done state missing: ${doneStatusText}`)
  }
  results.checks.rerank_done_status = doneStatusText
  results.checks.rerank_done_score_chips = await page.locator('[aria-label="得分明细"]').count()
  results.checks.rerank_done_source_visible = await page
    .getByText(/来源：.* · 分段 #\d+/)
    .first()
    .isVisible()
  results.checks.rerank_done_has_source_id = await page.getByText(/分段 ID [0-9a-f]{8}…/).count()
  if (results.checks.rerank_done_score_chips < 1) throw new Error('score detail chips missing')
  if (!results.checks.rerank_done_source_visible) throw new Error('chunk source missing')
  await matrix('production_search_result_rerank_done')

  await setViewport(1440, 900, 'light')
  // The configured embedding provider allows 4 requests/minute; document ingestion used 3
  // and the first query used the fourth, so wait for the next window before the degraded query.
  await page.waitForTimeout(62000)
  await page.getByRole('textbox', { name: '搜索测试' }).fill('退款 降级')
  await page.getByRole('button', { name: '测试搜索' }).click()
  await page.waitForFunction(() => {
    const node = document.querySelector('[data-testid="kb-rerank-status"]')
    return node?.textContent?.includes('结果重排失败')
  })
  const degradedStatus = page.getByTestId('kb-rerank-status')
  const degradedStatusText = await degradedStatus.innerText()
  results.checks.rerank_degraded_status = degradedStatusText
  results.checks.rerank_degraded_role = await degradedStatus.getAttribute('role')
  results.checks.rerank_degraded_score_chips = await page.getByText(/重排分/).count()
  results.checks.rerank_degraded_source_visible = await page
    .getByText(/来源：.* · 分段 #\d+/)
    .first()
    .isVisible()
  if (results.checks.rerank_degraded_role !== 'alert')
    throw new Error('degraded banner is not alert')
  if (results.checks.rerank_degraded_score_chips !== 0) {
    throw new Error('rerank score must not appear in degraded state')
  }
  await matrix('production_search_result_rerank_degraded')

  const protoContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  const proto = await protoContext.newPage()
  proto.setDefaultTimeout(15000)
  await proto.goto('file://' + PROTOTYPE, { waitUntil: 'load' })
  await proto.waitForTimeout(500)
  const protoMatrix = async (base) => {
    const capture = async (width, height, theme) => {
      await proto.setViewportSize({ width, height })
      await proto.evaluate((value) => setTheme(value), theme)
      if (width === 390) {
        await proto.evaluate(() => {
          const box = document.getElementById('kbTestResults')
          box?.scrollIntoView({ block: 'start' })
          window.scrollBy(0, -48)
        })
      } else {
        await proto.evaluate(() => window.scrollTo(0, 0))
      }
      // Let the prototype's theme toast (2.2s) clear so captures show the steady state.
      await proto.waitForTimeout(2450)
      await proto.screenshot({ path: `${PROTO_OUT}/${base}_${width}_${theme}.png` })
      results.screenshots.push(`${base}_${width}_${theme}`)
    }
    await capture(1440, 900, 'light')
    await capture(1440, 900, 'dark')
    await capture(390, 844, 'light')
    await capture(390, 844, 'dark')
    await proto.setViewportSize({ width: 1440, height: 900 })
  }
  await proto.evaluate(() => {
    showView('kb')
    const name = typeof KBS !== 'undefined' && KBS[0] ? KBS[0].name : null
    if (name) {
      openKbDetail(name)
      showKbDetailTab('test')
    }
  })
  await proto.waitForTimeout(500)
  const protoInput = proto.locator('#kbTestInput')
  if ((await protoInput.count()) > 0) {
    await protoInput.fill('退款')
    await proto.evaluate(() => {
      if (typeof syncKbTestBtn === 'function') syncKbTestBtn()
      if (typeof runKbSearchTest === 'function') runKbSearchTest()
    })
    await proto.waitForTimeout(700)
  }
  results.checks.prototype_search_test_visible = await proto.getByText('测试结果').count()
  await protoMatrix('prototype_search_result')
  await protoContext.close()

  results.indexed_docs = docs.map((doc) => ({
    id: doc.id,
    name: doc.name,
    chunk_count: doc.chunk_count,
  }))
  results.checks.no_console_errors = results.console_errors.length === 0
  results.checks.no_page_errors = results.page_errors.length === 0
  results.checks.no_http_failures = results.http_failures.length === 0
  if (!results.checks.no_console_errors) throw new Error('browser console errors detected')
  if (!results.checks.no_page_errors) throw new Error('browser page errors detected')
  if (!results.checks.no_http_failures) throw new Error('browser HTTP failures detected')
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
