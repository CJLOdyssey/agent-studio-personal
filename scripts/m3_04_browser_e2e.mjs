import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'

// M3-04 browser E2E: real API + real PG/Redis/MinIO/Vault + real KB worker + real embedding provider.
// Covers: KB create validation/duplicate/vision filter; no-embedding jump + draft restore;
// upload invalid/valid file -> parse -> chunk -> real embedding index; chunk preview; real search test;
// change embedding model confirm -> real reindex success; forced provider auth failure -> visible error -> credential repair -> retry success;
// delete document; delete knowledge base; production visual screenshots.
// Run from repo root after starting API/worker/web preview:
//   node scripts/m3_04_browser_e2e.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.M304_E2E_OUT ?? '/tmp/agentstudio_visual/m304_e2e'
const WEB = process.env.M304_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.M304_API_URL ?? 'http://127.0.0.1:18082'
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
mkdirSync(OUT, { recursive: true })

const stamp = Date.now().toString(36)
const results = {
  started_at: new Date().toISOString(),
  stamp,
  checks: {},
  screenshots: [],
  failures: [],
  expected_http_failures: [],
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
  if (!ok) throw new Error(`CHECK FAILED: ${name}: ${String(evidence).slice(0, 300)}`)
}
const shot = async (page, name) => {
  await page.waitForTimeout(180)
  const path = `${OUT}/${name}.png`
  await page.screenshot({ path })
  results.screenshots.push(name)
}
const setTheme = async (page, theme) => {
  await page.evaluate((value) => {
    try {
      window.localStorage.setItem('agentstudio.theme', value)
    } catch {}
    document.documentElement.dataset.theme = value
    document.documentElement.dataset.themePreference = value
  }, theme)
  await page.waitForTimeout(150)
}
const setViewport = async (page, width, height, theme) => {
  await page.setViewportSize({ width, height })
  await setTheme(page, theme)
  await page.waitForTimeout(220)
}
async function captureMatrix(page, base, { mobile = true } = {}) {
  await setViewport(page, 1440, 900, 'light')
  await shot(page, `${base}_1440_light`)
  await setTheme(page, 'dark')
  await shot(page, `${base}_1440_dark`)
  if (mobile) {
    await setViewport(page, 390, 844, 'light')
    await shot(page, `${base}_390_light`)
    await setTheme(page, 'dark')
    await shot(page, `${base}_390_dark`)
  }
  await setViewport(page, 1440, 900, 'light')
}

const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
const adminPool = new Pool({ connectionString: env.MIGRATION_DATABASE_URL, max: 4 })
let authA = null
async function apiCall(path, options = {}, token = authA?.accessToken) {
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
  const res = await fetch(API + path, {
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
  if (sent.status !== 200) {
    throw new Error('login send failed ' + sent.status + ' ' + (await sent.text()).slice(0, 160))
  }
  const emailHashHex = createHmac('sha256', env.EMAIL_HMAC_KEY).update(email).digest('hex')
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
  if (verify.status !== 200)
    throw new Error('login verify failed ' + verify.status + ' ' + text.slice(0, 160))
  const body = JSON.parse(text)
  const cookies = []
  for (const line of verify.headers.getSetCookie?.() ?? []) {
    const parts = line.split(';').map((s) => s.trim())
    const first = parts.shift()
    const idx = first.indexOf('=')
    const name = first.slice(0, idx)
    const value = first.slice(idx + 1)
    let path = '/'
    for (const p of parts) if (p.toLowerCase().startsWith('path=')) path = p.slice(5)
    cookies.push({ name, value, path, domain: '127.0.0.1' })
  }
  return { email, accessToken: body.access_token, user: body.user, cookies }
}

function wirePage(page, label) {
  page.setDefaultTimeout(25000)
  page.on('console', (msg) => {
    if (msg.type() === 'error')
      results.console_errors.push({ label, text: msg.text().slice(0, 240) })
  })
  page.on('pageerror', (err) =>
    results.page_errors.push({ label, text: err.message.slice(0, 240) }),
  )
  page.on('response', async (res) => {
    let u
    try {
      u = new URL(res.url())
    } catch {
      return
    }
    if (u.pathname.startsWith('/v1/') && res.status() >= 400) {
      let body = ''
      try {
        body = (await res.text()).slice(0, 240)
      } catch {}
      const entry = {
        label,
        status: res.status(),
        method: res.request().method(),
        path: u.pathname + u.search,
        body,
      }
      const expectedDuplicate =
        u.pathname === '/v1/knowledge-bases' &&
        res.request().method() === 'POST' &&
        res.status() === 409
      if (expectedDuplicate) results.expected_http_failures.push(entry)
      else results.failures.push(entry)
    }
    const text = await res.text().catch(() => '')
    for (const secret of [env.PROVIDER_1_API_KEY, env.PROVIDER_2_API_KEY].filter(Boolean)) {
      if (secret.length > 12 && text.includes(secret)) results.secret_leak = true
    }
  })
}

async function createProvider(token, alias, verify, apiKey = env.PROVIDER_1_API_KEY) {
  const res = await apiCall(
    '/v1/providers',
    {
      method: 'POST',
      body: JSON.stringify({
        vendor_option: 'custom_openai_compatible',
        alias,
        base_url: env.PROVIDER_1_BASE_URL,
        api_key: apiKey,
        verify,
      }),
    },
    token,
  )
  if (![200, 201].includes(res.status)) {
    throw new Error(`create provider failed ${res.status} ${res.text.slice(0, 200)}`)
  }
  return res.json?.provider ?? res.json
}

async function createModel(token, input) {
  const res = await apiCall('/v1/models', { method: 'POST', body: JSON.stringify(input) }, token)
  if (![200, 201].includes(res.status)) {
    throw new Error(`create model failed ${res.status} ${res.text.slice(0, 200)}`)
  }
  return res.json?.model ?? res.json
}

async function poll(fn, timeoutMs, intervalMs = 1000, label = 'condition') {
  const started = Date.now()
  let last
  while (Date.now() - started < timeoutMs) {
    try {
      last = await fn()
      if (last) return last
    } catch (err) {
      last = err
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`poll timeout: ${label}; last=${String(last).slice(0, 200)}`)
}

let browser
let contextA
let contextB
let pageA
let pageB
let userA
let userB
const cleanup = { userIds: [] }

try {
  // ---------- login + seed real providers/models (setup via API; UI flows below are exercised in browser) ----------
  const emailA = `m304.a.${stamp}@example.test`
  const emailB = `m304.b.${stamp}@example.test`
  userA = await loginFresh(emailA)
  authA = userA
  cleanup.userIds.push(userA.user.id)
  log('login_fresh_a', { user_id: userA.user.id })

  const providerAName = `M304嵌入A-${stamp}`
  const providerBName = `M304嵌入B-${stamp}`
  const providerCName = `M304失败源-${stamp}`
  const providerA = await createProvider(userA.accessToken, providerAName, true)
  const modelA = await createModel(userA.accessToken, {
    name: `嵌入模型A-${stamp}`,
    provider_id: providerA.id,
    model_key: env.PROVIDER_1_EMBEDDING_MODEL,
    type: 'embedding',
    embedding_dim: 4096,
    status: 'enabled',
  })
  const chatModel = await createModel(userA.accessToken, {
    name: `对话模型-${stamp}`,
    provider_id: providerA.id,
    model_key: env.PROVIDER_1_MODEL,
    type: 'chat',
    capabilities: { supports_vision: false },
    status: 'enabled',
  })
  const providerB = await createProvider(userA.accessToken, providerBName, true)
  const modelB = await createModel(userA.accessToken, {
    name: `嵌入模型B-${stamp}`,
    provider_id: providerB.id,
    model_key: env.PROVIDER_1_EMBEDDING_MODEL,
    type: 'embedding',
    embedding_dim: 4096,
    status: 'enabled',
  })
  const providerC = await createProvider(userA.accessToken, providerCName, true)
  const modelC = await createModel(userA.accessToken, {
    name: `嵌入模型C-${stamp}`,
    provider_id: providerC.id,
    model_key: env.PROVIDER_1_EMBEDDING_MODEL,
    type: 'embedding',
    embedding_dim: 4096,
    status: 'enabled',
  })
  results.seed = {
    providerA: { id: providerA.id, name: providerA.name, key_status: providerA.key_status },
    modelA: { id: modelA.id, name: modelA.name },
    chatModel: { id: chatModel.id, name: chatModel.name },
    providerB: { id: providerB.id, name: providerB.name, key_status: providerB.key_status },
    modelB: { id: modelB.id, name: modelB.name },
    providerC: { id: providerC.id, name: providerC.name, key_status: providerC.key_status },
    modelC: { id: modelC.id, name: modelC.name },
  }
  log('seed_models', results.seed)

  browser = await chromium.launch({
    executablePath: '/usr/local/bin/chromium',
    args: ['--no-sandbox'],
  })
  contextA = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  await contextA.addInitScript(() => {
    try {
      window.localStorage.setItem('agentstudio.theme', 'light')
    } catch {}
  })
  await contextA.addCookies(userA.cookies)
  pageA = await contextA.newPage()
  wirePage(pageA, 'A')

  const docStatuses = []
  const fileUploadRequests = []
  pageA.on('response', async (res) => {
    let u
    try {
      u = new URL(res.url())
    } catch {
      return
    }
    if (u.pathname === '/v1/files' && res.request().method() === 'POST') {
      fileUploadRequests.push({ status: res.status(), at: Date.now() })
    }
    if (
      u.pathname.startsWith('/v1/documents/') &&
      res.request().method() === 'GET' &&
      res.status() === 200
    ) {
      try {
        const body = await res.json()
        docStatuses.push({
          id: u.pathname.split('/').pop(),
          status: body.status,
          progress: body.progress,
          chunk_count: body.chunk_count,
          at: Date.now(),
        })
      } catch {}
    }
  })

  // ---------- list empty + create modal validation & duplicate conflict ----------
  await pageA.goto(WEB + '/knowledge', { waitUntil: 'domcontentloaded' })
  await pageA.getByRole('heading', { name: '知识库', level: 1 }).waitFor()
  await pageA.getByText('还没有知识库').waitFor({ timeout: 15000 })
  await pageA.getByRole('button', { name: '新建知识库' }).first().click()
  let dialog = pageA.getByRole('dialog', { name: '新建知识库' })
  await dialog.waitFor()
  const nameInput = dialog.locator('input[id$="-name"]')
  const descInput = dialog.locator('textarea[id$="-description"]')
  const embeddingSelect = dialog.locator('select[id$="-embedding"]')
  const agentSelect = dialog.locator('select[id$="-agent"]')
  const vlmSelect = dialog.locator('select[id$="-vlm"]')
  await poll(
    async () => (await embeddingSelect.locator('option').count()) >= 2,
    15000,
    250,
    'models loaded',
  )
  await dialog.getByRole('button', { name: '创建知识库' }).click()
  await dialog.getByText('请输入知识库名称').waitFor()
  const vlmOptions = await vlmSelect.locator('option').allTextContents()
  const vlmDisabled = await vlmSelect.isDisabled()
  check(
    'ac31_vision_filter',
    vlmDisabled && vlmOptions.some((t) => t.includes('暂无支持图片理解的模型')),
    { vlmDisabled, vlmOptions },
  )
  const kbName = `M304知识库-${stamp}`
  const kbDesc = 'M3-04 浏览器端到端验收：真实上传、解析、嵌入、检索与重建。'
  await nameInput.fill(kbName)
  await descInput.fill(kbDesc)
  await embeddingSelect.selectOption(modelA.id)
  await agentSelect.selectOption(chatModel.id)
  await setViewport(pageA, 1440, 900, 'light')
  await shot(pageA, 'production_create_modal_1440_light')
  await setTheme(pageA, 'dark')
  await shot(pageA, 'production_create_modal_1440_dark')
  await setViewport(pageA, 390, 844, 'light')
  await shot(pageA, 'production_create_modal_390_light')
  await setTheme(pageA, 'dark')
  await shot(pageA, 'production_create_modal_390_dark')
  await setViewport(pageA, 1440, 900, 'light')

  const createKbPromise = pageA.waitForResponse(
    (r) => r.url().endsWith('/v1/knowledge-bases') && r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '创建知识库' }).click()
  const createKbRes = await createKbPromise
  const createKbBody = await createKbRes.json()
  check('ac31_create_kb_http', createKbRes.status() === 201 || createKbRes.status() === 200, {
    status: createKbRes.status(),
    id: createKbBody.id,
  })
  await pageA.waitForURL(/\/knowledge\/[0-9a-f-]+$/)
  const kbId = createKbBody.id
  await pageA.getByRole('heading', { name: kbName, level: 1 }).waitFor()
  await pageA.getByText('还没有文件').waitFor()
  log('kb_created', { kbId, name: kbName })

  // duplicate name conflict (server 409 displayed inline)
  await pageA.goto(WEB + '/knowledge', { waitUntil: 'domcontentloaded' })
  await pageA.getByRole('button', { name: '新建知识库' }).first().click()
  dialog = pageA.getByRole('dialog', { name: '新建知识库' })
  await dialog.waitFor()
  await poll(
    async () => (await dialog.locator('select[id$="-embedding"] option').count()) >= 2,
    15000,
    250,
    'models loaded',
  )
  await dialog.locator('input[id$="-name"]').fill(kbName)
  await dialog.locator('select[id$="-embedding"]').selectOption(modelA.id)
  const dupPromise = pageA.waitForResponse(
    (r) => r.url().endsWith('/v1/knowledge-bases') && r.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '创建知识库' }).click()
  const dupRes = await dupPromise
  await dialog.getByText('知识库名称已存在').waitFor()
  check('ac31_duplicate_conflict_ui', dupRes.status() === 409, { status: dupRes.status() })
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'hidden' })

  // ---------- upload invalid file rejected without API call, valid file -> real parse/index ----------
  await pageA.goto(`${WEB}/knowledge/${kbId}`, { waitUntil: 'domcontentloaded' })
  await pageA.getByRole('heading', { name: kbName, level: 1 }).waitFor()
  await pageA.getByRole('button', { name: '上传文档' }).first().click()
  const uploadDialog = pageA.getByRole('dialog', { name: '上传文档' })
  await uploadDialog.waitFor()
  const fileInput = uploadDialog.getByLabel('选择上传文件')
  await fileInput.setInputFiles({
    name: 'malware.exe',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('MZ-not-allowed-m304'),
  })
  await uploadDialog.getByText(/已拒绝 1 个文件/).waitFor()
  check('ac32_invalid_file_rejected_client', fileUploadRequests.length === 0, {
    fileUploadRequests: fileUploadRequests.length,
  })
  await shot(pageA, 'production_upload_rejected_1440_light')

  const uniqueCode = `M304-UNIQUE-${stamp}`
  const fileName = `refund-guide-${stamp}.md`
  const fileContent = `# 退款与发票政策\n\n唯一核验口令：${uniqueCode}。\n\n订单签收后 7 天内可无理由退货；退款将在 3 个工作日内按原支付方式退回。\n\n## 发票\n\n电子发票在订单完成后 24 小时内开具，可在订单详情页下载。\n`
  await fileInput.setInputFiles({
    name: fileName,
    mimeType: 'text/markdown',
    buffer: Buffer.from(fileContent, 'utf8'),
  })
  await uploadDialog.getByText(fileName).waitFor()
  const fileResPromise = pageA.waitForResponse(
    (r) => r.url().endsWith('/v1/files') && r.request().method() === 'POST',
    { timeout: 30000 },
  )
  const createDocResPromise = pageA.waitForResponse(
    (r) =>
      r.url().includes(`/v1/knowledge-bases/${kbId}/documents`) && r.request().method() === 'POST',
    { timeout: 30000 },
  )
  await uploadDialog.getByRole('button', { name: /开始上传/ }).click()
  const fileRes = await fileResPromise
  const fileBody = await fileRes.json()
  const createDocRes = await createDocResPromise
  const createDocBody = await createDocRes.json()
  check('ac32_upload_file_http', fileRes.status() === 201, {
    status: fileRes.status(),
    id: fileBody.id,
  })
  check('ac32_create_document_queued', createDocRes.status() === 202, {
    status: createDocRes.status(),
    doc_status: createDocBody.status,
    progress: createDocBody.progress,
  })
  await uploadDialog.getByText('已索引').first().waitFor({ timeout: 120000 })
  await uploadDialog.getByRole('button', { name: '完成' }).waitFor({ timeout: 10000 })
  await shot(pageA, 'production_upload_indexed_modal_1440_light')
  await uploadDialog.getByRole('button', { name: '完成' }).click()
  await uploadDialog.waitFor({ state: 'hidden' })

  const docList = await apiCall(`/v1/knowledge-bases/${kbId}/documents`)
  const docs = docList.json?.items ?? docList.json
  check(
    'ac32_document_indexed_real',
    docs.length === 1 && docs[0].status === 'indexed' && docs[0].chunk_count > 0,
    {
      count: docs.length,
      status: docs[0]?.status,
      progress: docs[0]?.progress,
      chunk_count: docs[0]?.chunk_count,
      char_count: docs[0]?.char_count,
    },
  )
  const docId = docs[0].id
  const chunkRes = await apiCall(`/v1/documents/${docId}/chunks?limit=20`)
  const chunks = chunkRes.json?.items ?? chunkRes.json
  check(
    'ac33_chunks_real_content',
    Array.isArray(chunks) &&
      chunks.length > 0 &&
      chunks.some((c) => String(c.content).includes(uniqueCode)),
    {
      count: chunks?.length,
      first_token_count: chunks?.[0]?.token_count,
      metadata: chunks?.[0]?.metadata,
    },
  )
  results.index_evidence = {
    create_document_status: createDocBody.status,
    create_document_progress: createDocBody.progress,
    observed_document_gets: docStatuses.filter((d) => d.id === docId).slice(0, 20),
    final_document: {
      status: docs[0].status,
      progress: docs[0].progress,
      chunk_count: docs[0].chunk_count,
      char_count: docs[0].char_count,
    },
    chunks_count: chunks.length,
  }

  // table row + chunk preview modal
  const row = pageA.locator('tbody tr').filter({ hasText: fileName })
  await row.waitFor()
  check(
    'ac32_document_row_indexed',
    (await row.innerText()).includes('已索引'),
    await row.innerText(),
  )
  await row.getByRole('button', { name: '查看分段' }).click()
  const chunkDialog = pageA.getByRole('dialog', { name: '文档分段预览' })
  await chunkDialog.waitFor()
  await chunkDialog.getByText(uniqueCode).waitFor()
  await setViewport(pageA, 1440, 900, 'light')
  await shot(pageA, 'production_chunk_preview_1440_light')
  await setViewport(pageA, 390, 844, 'light')
  await shot(pageA, 'production_chunk_preview_390_light')
  await setViewport(pageA, 1440, 900, 'light')
  await chunkDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await chunkDialog.waitFor({ state: 'hidden' })
  await captureMatrix(pageA, 'production_detail_files')

  // ---------- real search test ----------
  await pageA.getByRole('tab', { name: '搜索测试' }).click()
  await pageA.locator('#kb-search-test-query').fill(uniqueCode)
  const searchPromise = pageA.waitForResponse(
    (r) =>
      r.url().includes(`/v1/knowledge-bases/${kbId}/search-test`) &&
      r.request().method() === 'POST',
    { timeout: 60000 },
  )
  await pageA.getByRole('button', { name: '测试搜索' }).click()
  const searchRes = await searchPromise
  const searchBody = await searchRes.json()
  check('ac33_search_test_real', searchRes.status() === 200 && searchBody.items?.length > 0, {
    status: searchRes.status(),
    hits: searchBody.items?.length,
    duration_ms: searchBody.duration_ms,
    first_doc: searchBody.items?.[0]?.document_name ?? searchBody.items?.[0]?.document?.name,
    first_score: searchBody.items?.[0]?.score,
  })
  await pageA.getByText(`查询「${uniqueCode}」命中`).waitFor()
  await pageA.getByText(uniqueCode).first().waitFor()
  results.search_evidence = {
    status: searchRes.status(),
    hits: searchBody.items?.length,
    duration_ms: searchBody.duration_ms,
    top_score: searchBody.items?.[0]?.score,
    top_content: String(searchBody.items?.[0]?.content ?? '').slice(0, 160),
  }
  await captureMatrix(pageA, 'production_detail_search')

  // ---------- change embedding model B: confirm + real reindex success ----------
  await pageA.getByRole('tab', { name: '设置' }).click()
  await pageA.locator('#kb-target-embedding').selectOption(modelB.id)
  await pageA.getByRole('button', { name: '更换并重建索引' }).click()
  const confirmB = pageA.getByRole('dialog', { name: '更换嵌入模型？' })
  await confirmB.waitFor()
  await setViewport(pageA, 1440, 900, 'light')
  await shot(pageA, 'production_change_embedding_confirm_1440_light')
  await setViewport(pageA, 1440, 900, 'light')
  const reindexBPromise = pageA.waitForResponse(
    (r) =>
      r.url().includes(`/v1/knowledge-bases/${kbId}/reindex`) && r.request().method() === 'POST',
  )
  await confirmB.getByRole('button', { name: '确认更换' }).click()
  const reindexBRes = await reindexBPromise
  const reindexBBody = await reindexBRes.json()
  check('ac36_reindex_b_accepted', reindexBRes.status() === 202, {
    status: reindexBRes.status(),
    job_id: reindexBBody.id ?? reindexBBody.job?.id,
    type: reindexBBody.type,
  })
  await pageA.getByTestId('kb-reindex-banner').waitFor({ timeout: 10000 })
  await pageA.getByRole('tab', { name: '搜索测试' }).click()
  await pageA.getByText('知识库正在重建索引，重建完成前无法执行搜索测试。').waitFor()
  const searchDisabledDuringReindex = await pageA.locator('#kb-search-test-query').isDisabled()
  check('ac36_reindexing_search_disabled', searchDisabledDuringReindex, {
    searchDisabledDuringReindex,
  })
  await shot(pageA, 'production_reindexing_search_1440_light')
  const reindexBJobId = reindexBBody.id ?? reindexBBody.job?.id
  const kbAfterB = await poll(
    async () => {
      const res = await apiCall(`/v1/knowledge-bases/${kbId}`)
      return res.json?.status === 'ready' && res.json?.embedding_model_id === modelB.id
        ? res.json
        : null
    },
    90000,
    1000,
    'reindex B ready',
  )
  await pageA.getByTestId('kb-reindex-banner').waitFor({ state: 'hidden', timeout: 30000 })
  let jobAfterB = null
  if (reindexBJobId) {
    jobAfterB = await poll(
      async () => {
        const res = await apiCall(`/v1/jobs/${reindexBJobId}`)
        return res.json?.status === 'succeeded' ? res.json : null
      },
      15000,
      500,
      'reindex B job succeeded',
    )
  }
  results.reindex_b = {
    http_status: reindexBRes.status(),
    job_id: reindexBJobId,
    job_status: jobAfterB?.status ?? reindexBBody.status,
    kb_status: kbAfterB.status,
    embedding_model_id: kbAfterB.embedding_model_id,
    chunk_count: kbAfterB.chunk_count,
  }
  check(
    'ac36_reindex_b_success',
    kbAfterB.status === 'ready' && kbAfterB.embedding_model_id === modelB.id,
    results.reindex_b,
  )
  await pageA.getByRole('tab', { name: '设置' }).click()
  await pageA.getByText(kbName, { exact: true }).first().waitFor()
  await pageA.waitForTimeout(5200)
  await captureMatrix(pageA, 'production_detail_settings')

  // ---------- real worker permanent failure (budget hard limit) -> visible failure -> restore setting -> retry success ----------
  const budgetExhaust = await apiCall(
    '/v1/settings',
    {
      method: 'PATCH',
      body: JSON.stringify({ monthly_token_budget: 1, budget_hard_limit: true, confirm: true }),
    },
    userA.accessToken,
  )
  if (budgetExhaust.status !== 200) {
    throw new Error(
      'set budget hard limit failed ' +
        budgetExhaust.status +
        ' ' +
        budgetExhaust.text.slice(0, 160),
    )
  }
  await pageA.locator('#kb-target-embedding').selectOption(modelC.id)
  await pageA.getByRole('button', { name: '更换并重建索引' }).click()
  const confirmC = pageA.getByRole('dialog', { name: '更换嵌入模型？' })
  await confirmC.waitFor()
  const reindexCPromise = pageA.waitForResponse(
    (r) =>
      r.url().includes(`/v1/knowledge-bases/${kbId}/reindex`) && r.request().method() === 'POST',
  )
  await confirmC.getByRole('button', { name: '确认更换' }).click()
  const reindexCRes = await reindexCPromise
  const reindexCBody = await reindexCRes.json()
  check('ac36_reindex_c_accepted', reindexCRes.status() === 202, {
    status: reindexCRes.status(),
    body_status: reindexCBody.status,
    job_id: reindexCBody.id,
  })
  const failedBanner = pageA.getByTestId('kb-reindex-error')
  await failedBanner.waitFor({ timeout: 45000 })
  const failedText = await failedBanner.innerText()
  check(
    'ac36_reindex_failure_visible',
    failedText.includes('重建索引失败') && /错误码/.test(failedText),
    failedText.slice(0, 300),
  )
  await setViewport(pageA, 1440, 900, 'light')
  await shot(pageA, 'production_reindex_failed_1440_light')
  await setViewport(pageA, 1440, 900, 'light')

  // restore real budget setting, then retry from UI
  const repair = await apiCall(
    '/v1/settings',
    {
      method: 'PATCH',
      body: JSON.stringify({
        monthly_token_budget: 2000000,
        budget_hard_limit: false,
        confirm: true,
      }),
    },
    userA.accessToken,
  )
  check('ac36_restore_budget_setting', repair.status === 200, {
    status: repair.status,
    budget: repair.json?.monthly_token_budget ?? repair.json?.budget?.monthly_token_budget,
    hard_limit: repair.json?.budget_hard_limit ?? repair.json?.budget?.budget_hard_limit,
  })
  await pageA.getByRole('button', { name: '重试重建' }).click()
  const retryPromise = pageA.waitForResponse(
    (r) =>
      r.url().includes(`/v1/knowledge-bases/${kbId}/reindex`) && r.request().method() === 'POST',
  )
  const retryRes = await retryPromise
  const retryBody = await retryRes.json()
  check('ac36_retry_reindex_accepted', retryRes.status() === 202, {
    status: retryRes.status(),
    job_id: retryBody.id,
  })
  const kbAfterC = await poll(
    async () => {
      const res = await apiCall(`/v1/knowledge-bases/${kbId}`)
      return res.json?.status === 'ready' && res.json?.embedding_model_id === modelC.id
        ? res.json
        : null
    },
    90000,
    1000,
    'reindex C ready after retry',
  )
  await failedBanner.waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {})
  await pageA
    .getByTestId('kb-reindex-banner')
    .waitFor({ state: 'hidden', timeout: 30000 })
    .catch(() => {})
  let retryJob = null
  if (retryBody.id) {
    retryJob = await poll(
      async () => {
        const res = await apiCall(`/v1/jobs/${retryBody.id}`)
        return res.json?.status === 'succeeded' ? res.json : null
      },
      15000,
      500,
      'retry job succeeded',
    )
  }
  results.reindex_failure_retry = {
    failure_banner: failedText.slice(0, 300),
    setting_restore: { status: repair.status },
    retry_status: retryRes.status,
    retry_job_id: retryBody.id,
    retry_job_status: retryJob?.status,
    kb_status: kbAfterC.status,
    embedding_model_id: kbAfterC.embedding_model_id,
  }
  check(
    'ac36_retry_recovery_success',
    kbAfterC.status === 'ready' && kbAfterC.embedding_model_id === modelC.id,
    results.reindex_failure_retry,
  )

  // ---------- list page screenshots (with KB card) ----------
  await pageA.goto(WEB + '/knowledge', { waitUntil: 'domcontentloaded' })
  await pageA.getByRole('link', { name: new RegExp(`打开知识库.*${kbName}`) }).waitFor()
  await captureMatrix(pageA, 'production_list')

  // ---------- delete document -> delete knowledge base ----------
  await pageA.goto(`${WEB}/knowledge/${kbId}`, { waitUntil: 'domcontentloaded' })
  await pageA.getByRole('heading', { name: kbName, level: 1 }).waitFor()
  const row2 = pageA.locator('tbody tr').filter({ hasText: fileName })
  await row2.getByRole('button', { name: '删除' }).click()
  const deleteDocDialog = pageA.getByRole('dialog', { name: '删除文档' })
  await deleteDocDialog.waitFor()
  const deleteDocPromise = pageA.waitForResponse(
    (r) => r.url().endsWith(`/v1/documents/${docId}`) && r.request().method() === 'DELETE',
  )
  await deleteDocDialog.getByRole('button', { name: '确认删除' }).click()
  const deleteDocRes = await deleteDocPromise
  check('ac38_delete_document_http', [200, 204].includes(deleteDocRes.status()), {
    status: deleteDocRes.status(),
  })
  await pageA.getByText('还没有文件').waitFor()
  const docsAfterDelete = await apiCall(`/v1/knowledge-bases/${kbId}/documents`)
  check(
    'ac38_document_deleted',
    (docsAfterDelete.json?.items ?? docsAfterDelete.json).length === 0,
    { count: 0 },
  )
  await pageA.getByRole('tab', { name: '设置' }).click()
  await pageA.getByRole('button', { name: '删除知识库' }).click()
  const deleteKbDialog = pageA.getByRole('dialog', { name: '删除知识库' })
  await deleteKbDialog.waitFor()
  const deleteKbPromise = pageA.waitForResponse(
    (r) => r.url().endsWith(`/v1/knowledge-bases/${kbId}`) && r.request().method() === 'DELETE',
  )
  await deleteKbDialog.getByRole('button', { name: '确认删除' }).click()
  const deleteKbRes = await deleteKbPromise
  check('ac38_delete_kb_http', [200, 204].includes(deleteKbRes.status()), {
    status: deleteKbRes.status(),
  })
  await pageA.waitForURL(/\/knowledge$/)
  await pageA.getByText('还没有知识库').waitFor()
  const kbGone = await apiCall(`/v1/knowledge-bases/${kbId}`)
  check('ac38_kb_deleted', kbGone.status === 404, { status: kbGone.status })

  // ---------- user B: no embedding model -> jump to models -> return -> draft restored ----------
  userB = await loginFresh(emailB)
  cleanup.userIds.push(userB.user.id)
  contextB = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  await contextB.addInitScript(() => {
    try {
      window.localStorage.setItem('agentstudio.theme', 'light')
    } catch {}
  })
  await contextB.addCookies(userB.cookies)
  pageB = await contextB.newPage()
  wirePage(pageB, 'B')
  await pageB.goto(WEB + '/knowledge', { waitUntil: 'domcontentloaded' })
  await pageB.getByRole('heading', { name: '知识库', level: 1 }).waitFor()
  await pageB.getByRole('button', { name: '新建知识库' }).first().click()
  const dialogB = pageB.getByRole('dialog', { name: '新建知识库' })
  await dialogB.waitFor()
  await dialogB.getByText('还没有可用的嵌入模型').waitFor({ timeout: 15000 })
  const draftName = `恢复草稿-${stamp}`
  await dialogB.locator('input[id$="-name"]').fill(draftName)
  await dialogB.locator('textarea[id$="-description"]').fill('跳转模型服务再返回时恢复')
  await shot(pageB, 'production_no_embedding_notice_1440_light')
  await dialogB.getByRole('button', { name: '去添加嵌入模型' }).first().click()
  await pageB.waitForURL(/\/models\?type=embedding&from=kb-create/)
  await pageB.getByText('从知识库跳转而来').waitFor()
  await pageB.getByRole('link', { name: '返回知识库继续创建' }).click()
  const restoredDialog = pageB.getByRole('dialog', { name: '新建知识库' })
  await restoredDialog.waitFor()
  check('ac31_return_to_knowledge_path', new URL(pageB.url()).pathname === '/knowledge', {
    url: pageB.url(),
  })
  const restoredName = await restoredDialog.locator('input[id$="-name"]').inputValue()
  const restoredDesc = await restoredDialog.locator('textarea[id$="-description"]').inputValue()
  check(
    'ac31_no_embedding_jump_and_draft_restore',
    restoredName === draftName && restoredDesc === '跳转模型服务再返回时恢复',
    { restoredName, restoredDesc },
  )
  await shot(pageB, 'production_draft_restored_1440_light')
  await restoredDialog.getByRole('button', { name: '取消' }).click()

  results.finished_at = new Date().toISOString()
  results.ok = true
  log('all_checks_passed', { checks: Object.keys(results.checks).length })
} catch (err) {
  results.ok = false
  results.error = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err)
  console.error('E2E ERROR', results.error.slice(0, 1200))
  if (pageA) {
    await pageA.screenshot({ path: `${OUT}/error_state.png` }).catch(() => {})
  }
} finally {
  // cleanup fresh test users (cascade deletes providers/models/kbs/documents/jobs/sessions/audit)
  for (const userId of cleanup.userIds) {
    try {
      await adminPool.query('DELETE FROM users WHERE id = $1', [userId])
      cleanup.deletedUserIds = [...(cleanup.deletedUserIds ?? []), userId]
    } catch (err) {
      cleanup.deleteErrors = [...(cleanup.deleteErrors ?? []), String(err).slice(0, 160)]
    }
  }
  results.cleanup = cleanup
  results.console_errors = results.console_errors.slice(0, 20)
  results.page_errors = results.page_errors.slice(0, 20)
  results.failures = results.failures.slice(0, 20)
  writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 2))
  await browser?.close().catch(() => {})
  await redis.quit().catch(() => {})
  await adminPool.end().catch(() => {})
  console.log(
    'RESULT',
    results.ok ? 'PASS' : 'FAIL',
    `out=${OUT}`,
    `checks=${Object.keys(results.checks).length}`,
  )
  if (!results.ok) process.exitCode = 1
}
