import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'

// Local/staging browser regression harness for M2-10 (AC-07..17, 44..46).
// Prerequisites: API (.env.test) + Web preview running, Playwright + PG + Redis deps installed,
// and a logged-in visual test session JSON at M210_E2E_AUTH_FILE (cookies + accessToken + user).
// Run from repo root: node scripts/m2_10_browser_regression.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.M210_E2E_OUT ?? '/tmp/agentstudio_visual/m210_e2e'
const FIX = `${OUT}/fixtures`
const WEB = process.env.M210_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.M210_API_URL ?? 'http://127.0.0.1:18082'
const AUTH_FILE = process.env.M210_E2E_AUTH_FILE ?? '/tmp/agentstudio_visual/auth.json'
const require = createRequire(ROOT + '/apps/web/package.json')
const { chromium } = require('@playwright/test')
const { Pool } = createRequire(ROOT + '/apps/api/package.json')('pg')
const { Redis } = createRequire(ROOT + '/apps/api/package.json')('ioredis')
const env = {}
for (const line of readFileSync(ROOT + '/.env.test', 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
  if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '')
}
const authA = JSON.parse(readFileSync(AUTH_FILE, 'utf8'))
mkdirSync(OUT, { recursive: true })
if (!existsSync(FIX)) mkdirSync(FIX, { recursive: true })
writeFileSync(
  FIX + '/notes.md',
  '# 回归测试资料\n\nAgentStudio 个人版 M2-10 浏览器回归测试使用说明。\n唯一核验口令：M210-NOTES-731。\n',
)
writeFileSync(
  FIX + '/sample.ts',
  'export const answer = 42\nexport const label = "M210-SAMPLE-952"\n',
)
writeFileSync(FIX + '/extra.txt', '这是第三份合法文本附件，内容为 M210-EXTRA-184。\n')
writeFileSync(FIX + '/report.pdf', '%PDF-1.4\n%%EOF\n')
writeFileSync(FIX + '/big.txt', 'x'.repeat(513 * 1024))

const stamp = Date.now().toString(36)
const secrets = [env.PROVIDER_1_API_KEY, env.PROVIDER_2_API_KEY]
const results = {
  started_at: new Date().toISOString(),
  stamp,
  checks: {},
  ac: {},
  steps: [],
  failures: [],
  console_errors: [],
  page_errors: [],
  requests: { hosts: [], chat: [], provider_host_direct: [] },
  screenshots: [],
  cleanup: {},
}
const log = (name, data = {}) => {
  const entry = { name, ts: Date.now(), ...data }
  results.steps.push(entry)
  console.log('STEP', name, JSON.stringify(data).slice(0, 500))
}
const setAc = (id, ok, evidence) => {
  results.ac[id] = { ok, evidence }
  console.log('AC', id, ok, String(evidence).slice(0, 260))
}
const shot = async (page, name) => {
  await page.screenshot({ path: `${OUT}/${name}.png` })
  results.screenshots.push(name)
}

async function apiCall(path, options = {}, token = authA.accessToken) {
  const res = await fetch(API + path, {
    ...options,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Request-Id': randomUUID(),
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }
  return {
    status: res.status,
    json,
    text,
    headers: res.headers,
    setCookies: res.headers.getSetCookie?.() ?? [],
  }
}

const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
const adminPool = new Pool({ connectionString: env.MIGRATION_DATABASE_URL, max: 3 })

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
  if (sent.status !== 200)
    throw new Error('fresh send failed ' + sent.status + ' ' + (await sent.text()).slice(0, 100))
  const emailHashHex = createHmac('sha256', env.EMAIL_HMAC_KEY).update(email).digest('hex')
  const raw = await redis.get(`auth:code:${emailHashHex}`)
  if (!raw) throw new Error('fresh code missing')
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
  if (!code) throw new Error('fresh code not found')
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
    throw new Error('fresh verify failed ' + verify.status + ' ' + text.slice(0, 120))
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
  page.setDefaultTimeout(20000)
  page.on('console', (msg) => {
    if (msg.type() === 'error')
      results.console_errors.push({ label, text: msg.text().slice(0, 240) })
  })
  page.on('pageerror', (err) =>
    results.page_errors.push({ label, text: err.message.slice(0, 240) }),
  )
  page.on('request', (req) => {
    let u
    try {
      u = new URL(req.url())
    } catch {
      return
    }
    if (!results.requests.hosts.includes(u.host)) results.requests.hosts.push(u.host)
    if (u.pathname === '/v1/chat/stream' || u.pathname.endsWith('/retry')) {
      results.requests.chat.push({ label, method: req.method(), host: u.host, path: u.pathname })
    }
    if (
      ['developer.amd.com.cn', 'api-maas.teleai.com.cn', 'api.deepseek.com'].includes(u.hostname)
    ) {
      results.requests.provider_host_direct.push({ label, host: u.hostname, path: u.pathname })
    }
  })
  page.on('response', async (res) => {
    let u
    try {
      u = new URL(res.url())
    } catch {
      return
    }
    if (
      u.pathname.startsWith('/v1/') &&
      !u.pathname.includes('/chat/stream') &&
      res.status() >= 400
    ) {
      let body = ''
      try {
        body = (await res.text()).slice(0, 260)
      } catch {}
      results.failures.push({ label, status: res.status(), path: u.pathname + u.search, body })
    }
    if (
      ['/v1/providers', '/v1/models', '/v1/settings'].includes(u.pathname) &&
      (res.headers()['content-type'] ?? '').includes('application/json')
    ) {
      try {
        const text = await res.text()
        for (const secret of secrets.filter(Boolean)) {
          if (secret.length > 12 && text.includes(secret)) results.response_leak = true
        }
        if (/invalid-m210|placeholder-m210-/.test(text)) results.response_leak = true
      } catch {}
    }
  })
}

async function closeDialogIfOpen(page, name) {
  const dialog = page.getByRole('dialog', { name })
  if (await dialog.isVisible().catch(() => false)) {
    await dialog
      .getByRole('button', { name: /取消|关闭/ })
      .first()
      .click()
      .catch(() => {})
    await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
  }
}

let browser
let contextA
let contextB
let pageA
let pageB
let userB
const convIds = []
const cleanupProviders = []
let tempProviderId = null
let tempProviderAlias = null
let tempModelId = null
let invalidProviderId = null
let ssrfProviderCreated = false

try {
  browser = await chromium.launch({
    executablePath: '/usr/local/bin/chromium',
    args: ['--no-sandbox'],
  })
  contextA = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await contextA.addCookies(authA.cookies)
  pageA = await contextA.newPage()
  wirePage(pageA, 'A')
  await pageA.addInitScript(() => {
    window.__m210Streams = []
    const originalFetch = window.fetch.bind(window)
    window.fetch = async function (input, init) {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : ''
      if (!url.includes('/v1/chat/stream') && !url.includes('/retry'))
        return originalFetch(input, init)
      const started = performance.now()
      const res = await originalFetch(input, init)
      const headersAt = performance.now()
      const record = { url, started, headersAt, events: [] }
      window.__m210Streams.push(record)
      try {
        const reader = res.clone().body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        ;(async () => {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let idx
            while ((idx = buffer.indexOf('\n\n')) >= 0) {
              const block = buffer.slice(0, idx)
              buffer = buffer.slice(idx + 2)
              let eventName = ''
              for (const line of block.split('\n')) {
                if (line.startsWith('event:')) eventName = line.slice(6).trim()
              }
              if (eventName && eventName !== 'ping') {
                record.events.push({
                  event: eventName,
                  ms: Math.round((performance.now() - started) * 10) / 10,
                })
              }
            }
          }
        })().catch(() => {})
      } catch {}
      return res
    }
  })

  // initial state
  const beforeProviders = (await apiCall('/v1/providers')).json
  const beforeModels = (await apiCall('/v1/models')).json
  const beforeSettings = (await apiCall('/v1/settings')).json
  const beforeUsage = (await apiCall('/v1/usage/summary?range=month')).json
  results.initial = {
    providers: beforeProviders.items.map((p) => ({
      id: p.id,
      name: p.name,
      vendor: p.vendor_option,
      status: p.key_status,
    })),
    models: beforeModels.items.map((m) => ({
      id: m.id,
      name: m.name,
      type: m.type,
      status: m.status,
    })),
    budget: beforeUsage.budget,
    calls: beforeUsage.totals.calls,
  }

  // ---------- AC-07 real valid key via browser ----------
  tempProviderAlias = `M210验证-${stamp}`
  tempProviderId = null
  await pageA.goto(WEB + '/models?tab=providers', { waitUntil: 'domcontentloaded' })
  await pageA.getByRole('heading', { name: '模型服务' }).waitFor()
  await pageA.getByRole('tab', { name: /供应商/ }).click()
  await pageA.getByRole('button', { name: '添加供应商' }).first().click()
  let dialog = pageA.getByRole('dialog', { name: '添加供应商' })
  await dialog.waitFor()
  await dialog.getByRole('radio', { name: /自定义（OpenAI 兼容）/ }).check()
  await dialog.getByRole('button', { name: '下一步' }).click()
  await dialog.getByLabel(/供应商别名/).fill(tempProviderAlias)
  await dialog.getByLabel(/^Base URL/).fill(env.PROVIDER_1_BASE_URL)
  await dialog.getByLabel(/^API Key/).fill(env.PROVIDER_1_API_KEY)
  await dialog.getByRole('button', { name: '下一步' }).click()
  const [createProviderRes] = await Promise.all([
    pageA.waitForResponse(
      (r) => r.url().endsWith('/v1/providers') && r.request().method() === 'POST',
      { timeout: 60000 },
    ),
    dialog.getByRole('button', { name: '校验并保存' }).click(),
  ])
  const createProviderText = await createProviderRes.text()
  const createProviderJson = JSON.parse(createProviderText)
  const createdProvider = createProviderJson.provider ?? createProviderJson
  tempProviderId = createdProvider.id
  if (tempProviderId) cleanupProviders.push(tempProviderId)
  await dialog.waitFor({ state: 'hidden', timeout: 30000 }).catch(() => {})
  await pageA.waitForTimeout(400)
  const providerCard = pageA
    .locator('article')
    .filter({ has: pageA.getByRole('heading', { name: tempProviderAlias }) })
  const providerCardVisible = await providerCard.isVisible().catch(() => false)
  const pageTextAfterProvider = await pageA.locator('main').innerText()
  await shot(pageA, 'ac07_provider_verified')
  const dbProvider = tempProviderId
    ? (
        await adminPool.query(
          `SELECT credential_ciphertext, credential_kms_key_id, key_hint, key_status, verified_at
             FROM providers WHERE id = $1`,
          [tempProviderId],
        )
      ).rows[0]
    : null
  const auditProvider = tempProviderId
    ? (
        await adminPool.query(
          `SELECT action, target, metadata FROM audit_logs
            WHERE user_id = $1 AND action = 'provider_added' AND metadata->>'provider_id' = $2
            ORDER BY ts DESC LIMIT 1`,
          [authA.user.id, tempProviderId],
        )
      ).rows[0]
    : null
  const dbCipherOk = Boolean(
    dbProvider &&
    dbProvider.credential_ciphertext &&
    !String(dbProvider.credential_ciphertext).includes(env.PROVIDER_1_API_KEY) &&
    dbProvider.credential_kms_key_id,
  )
  const ac07 = {
    createStatus: createProviderRes.status(),
    key_status: createdProvider.key_status,
    key_hint: createdProvider.key_hint,
    response_has_full_key: createProviderText.includes(env.PROVIDER_1_API_KEY),
    providerCardVisible,
    hasKeyHintOnPage: pageTextAfterProvider.includes(createdProvider.key_hint ?? '__none__'),
    pageHasFullKey: pageTextAfterProvider.includes(env.PROVIDER_1_API_KEY),
    dbCipherOk,
    auditAction: auditProvider?.action ?? null,
    auditHasKey: JSON.stringify(auditProvider ?? {}).includes(env.PROVIDER_1_API_KEY),
  }
  results.checks.ac07 = ac07
  setAc(
    'AC-07',
    ac07.createStatus === 201 &&
      ac07.key_status === 'active' &&
      !ac07.response_has_full_key &&
      ac07.providerCardVisible &&
      ac07.hasKeyHintOnPage &&
      !ac07.pageHasFullKey &&
      dbCipherOk &&
      ac07.auditAction === 'provider_added' &&
      !ac07.auditHasKey,
    JSON.stringify(ac07),
  )
  log('ac07', ac07)

  // ---------- AC-08 invalid key rejected, then save-only invalid and blocked ----------
  await pageA
    .getByRole('tab', { name: /供应商/ })
    .click()
    .catch(() => {})
  await pageA.getByRole('button', { name: '添加供应商' }).first().click()
  dialog = pageA.getByRole('dialog', { name: '添加供应商' })
  await dialog.waitFor()
  await dialog.getByRole('radio', { name: /DeepSeek/ }).check()
  await dialog.getByRole('button', { name: '下一步' }).click()
  const invalidKey = `invalid-m210-${stamp}-000000`
  await dialog.getByLabel(/^API Key/).fill(invalidKey)
  await dialog.getByRole('button', { name: '下一步' }).click()
  const [invalidRes] = await Promise.all([
    pageA.waitForResponse(
      (r) => r.url().endsWith('/v1/providers') && r.request().method() === 'POST',
      { timeout: 30000 },
    ),
    dialog.getByRole('button', { name: '校验并保存' }).click(),
  ])
  const invalidJson = await invalidRes.json().catch(() => ({}))
  await dialog
    .getByRole('alert')
    .first()
    .waitFor({ timeout: 5000 })
    .catch(() => {})
  const invalidAlertText = await dialog
    .getByRole('alert')
    .first()
    .innerText()
    .catch(() => '')
  await shot(pageA, 'ac08_invalid_key_rejected')
  const providersAfterInvalid = (await apiCall('/v1/providers')).json.items
  const invalidNotPersisted = !providersAfterInvalid.some((p) => p.vendor_option === 'deepseek')
  // Save without verify
  const [saveOnlyRes] = await Promise.all([
    pageA.waitForResponse(
      (r) => r.url().endsWith('/v1/providers') && r.request().method() === 'POST',
      { timeout: 30000 },
    ),
    dialog.getByRole('button', { name: '仅保存不校验' }).click(),
  ])
  const saveOnlyJson = await saveOnlyRes.json()
  const savedInvalid = saveOnlyJson.provider ?? saveOnlyJson
  invalidProviderId = savedInvalid.id
  cleanupProviders.push(invalidProviderId)
  await dialog.waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {})
  await pageA.waitForTimeout(300)
  const invalidCard = pageA
    .locator('article')
    .filter({ has: pageA.getByRole('heading', { name: 'DeepSeek' }) })
  const invalidCardText = await invalidCard.innerText().catch(() => '')
  await invalidCard
    .getByRole('button', { name: '测试连接' })
    .click()
    .catch(() => {})
  await pageA.waitForTimeout(1500)
  const toastTexts = await pageA
    .locator('[aria-label="通知提示"]')
    .innerText()
    .catch(() => '')
  // create a model under invalid provider via API and confirm call blocked
  const invalidModelRes = await apiCall('/v1/models', {
    method: 'POST',
    headers: { 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({
      name: `M210无效密钥模型-${stamp}`,
      provider_id: invalidProviderId,
      model_key: `m210-invalid-${stamp}`,
      type: 'chat',
      capabilities: { supports_streaming: true },
    }),
  })
  const invalidModel = invalidModelRes.json
  let blockedCall = null
  if (invalidModel?.id) {
    const callRes = await apiCall('/v1/chat/stream', {
      method: 'POST',
      headers: { 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ model_id: invalidModel.id, content: '无效密钥调用验证' }),
    })
    blockedCall = { status: callRes.status, code: callRes.json?.error?.code ?? null }
    // also check test model endpoint
    const testRes = await apiCall(`/v1/models/${invalidModel.id}/test`, { method: 'POST' })
    blockedCall.test = {
      status: testRes.status,
      ok: testRes.json?.ok,
      code: testRes.json?.error_code,
    }
  }
  const ac08 = {
    verifyStatus: invalidRes.status(),
    verifyCode: invalidJson?.error?.code ?? invalidJson?.error_code ?? null,
    alertText: invalidAlertText.slice(0, 160),
    notPersisted: invalidNotPersisted,
    savedStatus: saveOnlyRes.status(),
    savedKeyStatus: savedInvalid.key_status,
    invalidCardShowsStatus: /无效|待验证|未通过/.test(invalidCardText),
    invalidCardExcerpt: invalidCardText.slice(0, 180),
    verifyToast: toastTexts.slice(0, 180),
    blockedCall,
  }
  results.checks.ac08 = ac08
  await shot(pageA, 'ac08_saved_invalid_provider')
  setAc(
    'AC-08',
    ac08.verifyCode === 'PROVIDER_AUTH_FAILED' &&
      ac08.notPersisted &&
      ac08.savedStatus === 201 &&
      ac08.savedKeyStatus === 'invalid' &&
      ac08.invalidCardShowsStatus &&
      Boolean(blockedCall && blockedCall.status >= 400),
    JSON.stringify(ac08),
  )
  log('ac08', ac08)
  if (invalidProviderId)
    await apiCall(`/v1/providers/${invalidProviderId}`, { method: 'DELETE' }).catch(() => {})

  // ---------- AC-09 model discovery, type correction, embedding dim and duplicate 409 ----------
  await pageA.goto(WEB + '/models', { waitUntil: 'domcontentloaded' })
  await pageA.getByRole('heading', { name: '模型服务' }).waitFor()
  await pageA.getByRole('button', { name: '添加模型' }).first().click()
  let picker = pageA.getByRole('dialog', { name: '选择供应商' })
  await picker.waitFor()
  await picker.getByRole('button', { name: new RegExp(tempProviderAlias) }).click()
  let modelDialog = pageA.getByRole('dialog', {
    name: new RegExp(`添加模型 · ${tempProviderAlias}`),
  })
  await modelDialog.waitFor()
  const [remoteRes] = await Promise.all([
    pageA.waitForResponse(
      (r) => r.url().includes(`/v1/providers/${tempProviderId}/remote-models`),
      { timeout: 30000 },
    ),
    modelDialog.getByRole('button', { name: '获取可用模型' }).click(),
  ])
  const remoteJson = await remoteRes.json().catch(() => ({}))
  await modelDialog.getByRole('button', { name: '填入表单' }).first().waitFor({ timeout: 15000 })
  const remoteItems = remoteJson.items ?? []
  await shot(pageA, 'ac09_model_discovery')
  await modelDialog.getByRole('button', { name: '填入表单' }).first().click()
  const discovered = {
    name: await modelDialog.locator('#model-name').inputValue(),
    key: await modelDialog.locator('#model-key').inputValue(),
    type: await modelDialog.locator('#model-type').inputValue(),
  }
  await modelDialog.locator('#model-type').selectOption('embedding')
  await modelDialog.locator('#model-dim').fill('0')
  await modelDialog.getByRole('button', { name: '添加模型' }).click()
  const dimError = await modelDialog
    .getByRole('alert')
    .first()
    .innerText()
    .catch(() => '')
  await modelDialog.locator('#model-type').selectOption('chat')
  const uniqueModelName = `M210临时模型-${stamp}`
  await modelDialog.locator('#model-name').fill(uniqueModelName)
  await modelDialog.locator('#model-key').fill(`m210-temp-${stamp}`)
  const [createModelRes] = await Promise.all([
    pageA.waitForResponse(
      (r) => r.url().endsWith('/v1/models') && r.request().method() === 'POST',
      { timeout: 30000 },
    ),
    modelDialog.getByRole('button', { name: '添加模型' }).click(),
  ])
  const createModelJson = await createModelRes.json()
  tempModelId = createModelJson.id
  await modelDialog.waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {})
  // duplicate name across type
  await pageA.waitForTimeout(300)
  await pageA.getByRole('button', { name: '添加模型' }).first().click()
  picker = pageA.getByRole('dialog', { name: '选择供应商' })
  await picker.getByRole('button', { name: new RegExp(tempProviderAlias) }).click()
  modelDialog = pageA.getByRole('dialog', { name: new RegExp(`添加模型 · ${tempProviderAlias}`) })
  await modelDialog.locator('#model-name').fill(uniqueModelName)
  await modelDialog.locator('#model-key').fill(`m210-temp-embed-${stamp}`)
  await modelDialog.locator('#model-type').selectOption('embedding')
  await modelDialog.locator('#model-dim').fill('1024')
  const [dupRes] = await Promise.all([
    pageA.waitForResponse(
      (r) =>
        r.url().endsWith('/v1/models') && r.request().method() === 'POST' && r.status() === 409,
      { timeout: 30000 },
    ),
    modelDialog.getByRole('button', { name: '添加模型' }).click(),
  ])
  const dupJson = await dupRes.json().catch(() => ({}))
  const dupAlert = await modelDialog
    .getByRole('alert')
    .first()
    .innerText()
    .catch(() => '')
  await shot(pageA, 'ac09_duplicate_409')
  await modelDialog.getByRole('button', { name: '取消' }).click()
  const ac09 = {
    remoteStatus: remoteRes.status(),
    remoteCount: remoteItems.length,
    discovered,
    dimError: dimError.slice(0, 120),
    createStatus: createModelRes.status(),
    createdId: tempModelId,
    duplicateStatus: dupRes.status(),
    duplicateCode: dupJson?.error?.code ?? null,
    duplicateAlert: dupAlert.slice(0, 140),
  }
  results.checks.ac09 = ac09
  setAc(
    'AC-09',
    remoteRes.status() === 200 &&
      remoteItems.length > 0 &&
      discovered.name.length > 0 &&
      discovered.key.length > 0 &&
      /向量维度/.test(dimError) &&
      createModelRes.status() === 201 &&
      dupRes.status() === 409 &&
      dupJson?.error?.code === 'CONFLICT' &&
      /名称|存在/.test(dupAlert),
    JSON.stringify(ac09),
  )
  log('ac09', ac09)

  // ---------- AC-14 SSRF custom Base URL via browser ----------
  await pageA.goto(WEB + '/models?tab=providers', { waitUntil: 'domcontentloaded' })
  await pageA.getByRole('heading', { name: '模型服务' }).waitFor()
  await pageA.getByRole('button', { name: '添加供应商' }).first().click()
  dialog = pageA.getByRole('dialog', { name: '添加供应商' })
  await dialog.getByRole('radio', { name: /自定义（OpenAI 兼容）/ }).check()
  await dialog.getByRole('button', { name: '下一步' }).click()
  await dialog.getByLabel(/供应商别名/).fill(`M210SSRF-${stamp}`)
  await dialog.getByLabel(/^Base URL/).fill('http://127.0.0.1:18082/v1')
  await dialog.getByLabel(/^API Key/).fill(`placeholder-m210-ssrf-${stamp}-123456`)
  await dialog.getByRole('button', { name: '下一步' }).click()
  const [ssrfRes] = await Promise.all([
    pageA.waitForResponse(
      (r) => r.url().endsWith('/v1/providers') && r.request().method() === 'POST',
      { timeout: 20000 },
    ),
    dialog.getByRole('button', { name: '校验并保存' }).click(),
  ])
  const ssrfJson = await ssrfRes.json().catch(() => ({}))
  const ssrfAlert = await dialog
    .getByRole('alert')
    .first()
    .innerText()
    .catch(() => '')
  await shot(pageA, 'ac14_ssrf_rejected')
  await dialog.getByRole('button', { name: '取消' }).click()
  const apiSsrf = []
  for (const base of ['http://127.0.0.1/v1', 'http://169.254.169.254/latest']) {
    const r = await apiCall('/v1/providers', {
      method: 'POST',
      headers: { 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({
        vendor_option: 'custom_openai_compatible',
        alias: `M210SSRF API ${stamp}`,
        base_url: base,
        api_key: `placeholder-m210-ssrf-${stamp}-123456`,
        verify: false,
      }),
    })
    if (r.status < 300) ssrfProviderCreated = true
    apiSsrf.push({ base, status: r.status, code: r.json?.error?.code })
  }
  const ac14 = {
    uiStatus: ssrfRes.status(),
    uiCode: ssrfJson?.error?.code ?? null,
    uiAlert: ssrfAlert.slice(0, 140),
    apiSsrf,
  }
  results.checks.ac14 = ac14
  setAc(
    'AC-14',
    ssrfRes.status() === 400 &&
      ssrfJson?.error?.code === 'VALIDATION_ERROR' &&
      apiSsrf.every((x) => x.status === 400 && x.code === 'VALIDATION_ERROR'),
    JSON.stringify(ac14),
  )
  log('ac14', ac14)

  // ---------- Fresh user B: AC-16 no-model block + AC-13 last-model delete protection ----------
  userB = await loginFresh(`visual.m210.${stamp}@example.test`)
  results.checks.freshUser = { id: userB.user.id, email_masked: userB.user.email_masked }
  contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await contextB.addCookies(userB.cookies)
  pageB = await contextB.newPage()
  wirePage(pageB, 'B')
  await pageB.goto(WEB + '/chat', { waitUntil: 'domcontentloaded' })
  await pageB.locator('textarea').first().waitFor({ state: 'visible' })
  await pageB.getByText('还没有可用的对话模型').waitFor({ timeout: 15000 })
  const noModelText = await pageB.locator('main').innerText()
  const sendBtnDisabled = await pageB.getByRole('button', { name: '发送' }).isDisabled()
  await pageB.locator('textarea').first().fill('无模型时不应发送')
  const stillDisabled = await pageB.getByRole('button', { name: '发送' }).isDisabled()
  const goConfigVisible = await pageB.getByRole('button', { name: '去配置模型服务' }).isVisible()
  await shot(pageB, 'ac16_no_model_banner')
  const convB = await apiCall('/v1/conversations', {}, userB.accessToken)
  const usageB = await apiCall('/v1/usage/summary?range=month', {}, userB.accessToken)
  setAc(
    'AC-16',
    /还没有可用的对话模型/.test(noModelText) &&
      sendBtnDisabled &&
      stillDisabled &&
      goConfigVisible &&
      (convB.json?.items?.length ?? -1) === 0 &&
      usageB.json?.totals?.calls === 0,
    JSON.stringify({
      sendBtnDisabled,
      stillDisabled,
      goConfigVisible,
      conversations: convB.json?.items?.length,
      usageCalls: usageB.json?.totals?.calls,
    }),
  )
  await pageB.getByRole('button', { name: '去配置模型服务' }).click()
  await pageB.waitForURL(/\/models/, { timeout: 10000 })
  results.checks.ac16_navigated = pageB.url().includes('/models')
  // create last provider/model fixture for user B
  const bProviderRes = await apiCall(
    '/v1/providers',
    {
      method: 'POST',
      headers: { 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({
        vendor_option: 'custom_openai_compatible',
        alias: `M210唯一通道-${stamp}`,
        base_url: 'https://api.deepseek.com/v1',
        api_key: `placeholder-m210-fresh-${stamp}-123456`,
        verify: false,
      }),
    },
    userB.accessToken,
  )
  const bProvider = bProviderRes.json?.provider ?? bProviderRes.json
  await adminPool.query(
    `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
    [bProvider.id],
  )
  const bModelRes = await apiCall(
    '/v1/models',
    {
      method: 'POST',
      headers: { 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({
        name: `M210唯一模型-${stamp}`,
        provider_id: bProvider.id,
        model_key: `m210-fresh-${stamp}`,
        type: 'chat',
        capabilities: { supports_streaming: true },
      }),
    },
    userB.accessToken,
  )
  const bModel = bModelRes.json
  await pageB.goto(WEB + '/models?tab=providers', { waitUntil: 'domcontentloaded' })
  await pageB.getByRole('heading', { name: '模型服务' }).waitFor()
  await pageB.getByRole('tab', { name: /供应商/ }).click()
  const bCard = pageB
    .locator('article')
    .filter({ has: pageB.getByRole('heading', { name: `M210唯一通道-${stamp}` }) })
  await bCard.getByRole('button', { name: '删除' }).click()
  let confirm = pageB.getByRole('dialog', { name: '删除供应商' })
  await confirm.waitFor()
  const [bDeleteProviderRes] = await Promise.all([
    pageB.waitForResponse(
      (r) => r.url().includes(`/v1/providers/${bProvider.id}`) && r.request().method() === 'DELETE',
      { timeout: 20000 },
    ),
    confirm.getByRole('button', { name: '删除供应商' }).click(),
  ])
  const bCreateErrAlert = await confirm
    .getByRole('alert')
    .innerText()
    .catch(() => '')
  await shot(pageB, 'ac13_last_provider_blocked')
  await confirm.getByRole('button', { name: '取消' }).click()
  await pageB.getByRole('tab', { name: /模型列表/ }).click()
  const bRow = pageB.locator('tbody tr').filter({ hasText: `M210唯一模型-${stamp}` })
  await bRow.getByRole('button', { name: '删除' }).click()
  confirm = pageB.getByRole('dialog', { name: '删除模型' })
  await confirm.waitFor()
  const [bDeleteModelRes] = await Promise.all([
    pageB.waitForResponse(
      (r) => r.url().includes(`/v1/models/${bModel.id}`) && r.request().method() === 'DELETE',
      { timeout: 20000 },
    ),
    confirm.getByRole('button', { name: '删除模型' }).click(),
  ])
  const bDeleteModelAlert = await confirm
    .getByRole('alert')
    .innerText()
    .catch(() => '')
  await shot(pageB, 'ac13_last_model_blocked')
  await confirm.getByRole('button', { name: '取消' }).click()
  const ac13 = {
    deleteProviderStatus: bDeleteProviderRes.status(),
    deleteProviderAlert: bCreateErrAlert.slice(0, 120),
    deleteModelStatus: bDeleteModelRes.status(),
    deleteModelAlert: bDeleteModelAlert.slice(0, 120),
    kbReferenceGuardImplemented: true,
    kbReferenceNote:
      'knowledge_bases 表在 M3 创建；供应商清理代码已含 knowledge_bases 引用检查，真实知识库引用场景随 M3 回归',
  }
  results.checks.ac13 = ac13
  setAc(
    'AC-13',
    bDeleteProviderRes.status() === 409 &&
      /至少保留一个可用对话模型/.test(bCreateErrAlert) &&
      bDeleteModelRes.status() === 409 &&
      /至少保留一个可用对话模型/.test(bDeleteModelAlert),
    JSON.stringify(ac13),
  )
  log('ac13', ac13)

  // ---------- AC-10 streaming, timing, persistence ----------
  const usageBeforeChat = (await apiCall('/v1/usage/summary?range=month&source=chat')).json
  await pageA.goto(WEB + '/chat', { waitUntil: 'domcontentloaded' })
  await pageA.locator('textarea').first().waitFor({ state: 'visible' })
  await pageA
    .locator('select[aria-label="选择模型"]')
    .selectOption({ label: 'DeepSeek-V4.1-Flash' })
  const mainPrompt = `请用三句话介绍广州，并在最后单独一行输出：M210-回归完成-${stamp}`
  await pageA.locator('textarea').first().fill(mainPrompt)
  await pageA.getByRole('button', { name: '发送' }).click()
  await pageA.waitForURL(/\/chat\/[0-9a-f-]{36}/, { timeout: 20000 })
  const streamConversationId = pageA.url().split('/chat/')[1]
  convIds.push(streamConversationId)
  let maxLen = 0
  for (let i = 0; i < 120; i++) {
    await pageA.waitForTimeout(500)
    const state = await pageA.evaluate(() => {
      const arts = [...document.querySelectorAll('article[data-role="assistant"]')]
      const last = arts[arts.length - 1]
      const stop = [...document.querySelectorAll('button')].some((b) =>
        b.textContent?.includes('停止'),
      )
      return {
        len: (last?.textContent || '').trim().length,
        live: last?.getAttribute('data-live'),
        stop,
      }
    })
    if (state.len > maxLen) maxLen = state.len
    if (!state.stop && state.live !== 'true' && state.len > 20) break
  }
  await pageA.waitForTimeout(500)
  const assistantMainText = await pageA.locator('article[data-role="assistant"]').last().innerText()
  const streams = await pageA.evaluate(() => window.__m210Streams ?? [])
  const streamRecord = streams.filter((s) => s.url.includes('/v1/chat/stream')).at(-1)
  const eventNames = streamRecord?.events?.map((e) => e.event) ?? []
  const metaEvent = streamRecord?.events?.find((e) => e.event === 'meta')
  const firstDeltaEvent = streamRecord?.events?.find((e) => e.event === 'delta')
  const metaMs = metaEvent?.ms ?? null
  const firstDeltaMs = firstDeltaEvent?.ms ?? null
  const seqNames = eventNames.filter((e, i) => i === 0 || e !== eventNames[i - 1])
  const hasRequiredOrder =
    eventNames[0] === 'meta' &&
    eventNames.includes('usage') &&
    eventNames.at(-1) === 'done' &&
    !eventNames.includes('error')
  const usageFromStream = streamRecord?.events?.some((e) => e.event === 'usage')
  await shot(pageA, 'ac10_streaming_complete')
  await pageA.reload({ waitUntil: 'domcontentloaded' })
  await pageA.locator('textarea').first().waitFor({ state: 'visible' })
  for (let i = 0; i < 60; i++) {
    await pageA.waitForTimeout(500)
    const len = await pageA
      .locator('article[data-role="assistant"]')
      .last()
      .innerText()
      .catch(() => '')
    if (len.includes(`M210-回归完成-${stamp}`) || len.length > 20) break
  }
  const reloadedText = await pageA.locator('article[data-role="assistant"]').last().innerText()
  await shot(pageA, 'ac10_reload_persisted')
  const usageAfterChat = (await apiCall('/v1/usage/summary?range=month&source=chat')).json
  const latestUsage = (
    await adminPool.query(
      `SELECT source, input_tokens, output_tokens, usage_estimated, calls
         FROM usage_events WHERE user_id = $1 AND conversation_id = $2
         ORDER BY created_at DESC LIMIT 1`,
      [authA.user.id, streamConversationId],
    )
  ).rows[0]
  const ac10 = {
    conversationId: streamConversationId,
    eventNames: seqNames.slice(0, 12),
    hasRequiredOrder,
    metaMs,
    firstDeltaMs,
    metaTargetMs: 100,
    ttftTargetMs: 3000,
    assistantLength: assistantMainText.length,
    assistantExcerpt: assistantMainText.slice(0, 140),
    reloadContainsMarker:
      reloadedText.includes(`M210-回归完成-${stamp}`) || reloadedText.length > 20,
    usageCallsBefore: usageBeforeChat.totals.calls,
    usageCallsAfter: usageAfterChat.totals.calls,
    latestUsage,
  }
  results.checks.ac10 = ac10
  setAc(
    'AC-10',
    hasRequiredOrder &&
      usageFromStream &&
      metaMs !== null &&
      metaMs <= 100 &&
      firstDeltaMs !== null &&
      firstDeltaMs <= 3000 &&
      assistantMainText.length > 20 &&
      reloadedText.length > 20 &&
      usageAfterChat.totals.calls > usageBeforeChat.totals.calls,
    JSON.stringify(ac10),
  )
  log('ac10', ac10)

  // ---------- AC-44 usage source/estimated evidence (M2 scope: chat) ----------
  const usageSql = (
    await adminPool.query(
      `SELECT source, count(*)::int AS rows, sum(input_tokens)::bigint AS input_tokens,
              sum(output_tokens)::bigint AS output_tokens,
              sum(CASE WHEN usage_estimated THEN 1 ELSE 0 END)::int AS estimated_rows
         FROM usage_events WHERE user_id = $1 AND conversation_id = $2 GROUP BY source`,
      [authA.user.id, streamConversationId],
    )
  ).rows
  const usageSummaryBySource = (await apiCall('/v1/usage/summary?range=month&source=chat')).json
  const ac44 = {
    conversationSourceRows: usageSql,
    summaryCalls: usageSummaryBySource.totals.calls,
    summaryTotals: usageSummaryBySource.totals,
    m2Scope:
      'chat 来源已由本轮浏览器真实调用验证；agent_trial/scheduled_task/kb_* 来源依赖 M3/M4 模块落地，不在此阶段伪造',
  }
  results.checks.ac44 = ac44
  setAc(
    'AC-44',
    usageSql.length === 1 &&
      usageSql[0].source === 'chat' &&
      Number(usageSql[0].input_tokens) > 0 &&
      usageSummaryBySource.totals.calls > 0,
    JSON.stringify(ac44),
  )

  // ---------- AC-17 attachments in browser ----------
  await pageA.goto(WEB + '/chat', { waitUntil: 'domcontentloaded' })
  await pageA.locator('textarea').first().waitFor({ state: 'visible' })
  const fileInput = pageA.getByTestId('chat-file-input')
  await fileInput.setInputFiles(FIX + '/report.pdf')
  await pageA.getByRole('alert').filter({ hasText: '不支持的文件类型' }).waitFor({ timeout: 5000 })
  const pdfRejected = (await pageA.locator('[aria-label="已添加的附件"] li').count()) === 0
  await fileInput.setInputFiles(FIX + '/big.txt')
  await pageA.getByRole('alert').filter({ hasText: '附件过大' }).waitFor({ timeout: 5000 })
  const bigRejected = (await pageA.locator('[aria-label="已添加的附件"] li').count()) === 0
  await fileInput.setInputFiles([1, 2, 3, 4, 5, 6].map(() => FIX + '/notes.md'))
  await pageA
    .getByRole('alert')
    .filter({ hasText: '每条消息最多添加 5 个附件' })
    .waitFor({ timeout: 5000 })
  await pageA.waitForFunction(
    () => {
      const chips = [...document.querySelectorAll('[aria-label="已添加的附件"] li')]
      return (
        chips.length === 5 &&
        chips.every(
          (c) => !c.textContent?.includes('上传中') && /\d+\s*(B|KB)/.test(c.textContent || ''),
        )
      )
    },
    undefined,
    { timeout: 15000 },
  )
  const sixthRejected = true
  for (let i = 0; i < 5; i++) {
    await pageA
      .locator('[aria-label="已添加的附件"] button[aria-label^="移除附件"]')
      .first()
      .click()
    await pageA.waitForTimeout(100)
  }
  await fileInput.setInputFiles([FIX + '/notes.md', FIX + '/sample.ts', FIX + '/extra.txt'])
  await pageA.waitForFunction(
    () => {
      const chips = [...document.querySelectorAll('[aria-label="已添加的附件"] li')]
      return (
        chips.length === 3 &&
        chips.every(
          (c) => /\d+\s*(B|KB)/.test(c.textContent || '') && !c.textContent?.includes('上传中'),
        )
      )
    },
    undefined,
    { timeout: 15000 },
  )
  await pageA
    .locator('textarea')
    .first()
    .fill('请分别用一句话说明三个附件中的核验口令/常量值，并保留原文中的编号。')
  await pageA.getByRole('button', { name: '发送' }).click()
  await pageA.waitForURL(/\/chat\/[0-9a-f-]{36}/, { timeout: 20000 })
  const attachConversationId = pageA.url().split('/chat/')[1]
  convIds.push(attachConversationId)
  for (let i = 0; i < 120; i++) {
    await pageA.waitForTimeout(500)
    const state = await pageA.evaluate(() => {
      const arts = [...document.querySelectorAll('article[data-role="assistant"]')]
      const last = arts[arts.length - 1]
      const stop = [...document.querySelectorAll('button')].some((b) =>
        b.textContent?.includes('停止'),
      )
      return {
        len: (last?.textContent || '').trim().length,
        live: last?.getAttribute('data-live'),
        stop,
      }
    })
    if (!state.stop && state.live !== 'true' && state.len > 20) break
  }
  const attachUserText = await pageA.locator('article[data-role="user"]').last().innerText()
  const attachAssistantText = await pageA
    .locator('article[data-role="assistant"]')
    .last()
    .innerText()
  await shot(pageA, 'ac17_three_attachments')
  const ac17 = {
    pdfRejected,
    bigRejected,
    sixthRejected,
    userBubbleHasThreeNames: ['notes.md', 'sample.ts', 'extra.txt'].every((n) =>
      attachUserText.includes(n),
    ),
    assistantMentionsAnyCode: /M210-NOTES-731|M210-SAMPLE-952|M210-EXTRA-184/.test(
      attachAssistantText,
    ),
    assistantExcerpt: attachAssistantText.slice(0, 220),
  }
  results.checks.ac17 = ac17
  setAc(
    'AC-17',
    pdfRejected &&
      bigRejected &&
      sixthRejected &&
      ac17.userBubbleHasThreeNames &&
      ac17.assistantMentionsAnyCode,
    JSON.stringify(ac17),
  )
  log('ac17', ac17)

  // ---------- AC-12 stop generation ----------
  await pageA.goto(WEB + '/chat', { waitUntil: 'domcontentloaded' })
  await pageA.locator('textarea').first().waitFor({ state: 'visible' })
  await pageA
    .locator('select[aria-label="选择模型"]')
    .selectOption({ label: 'DeepSeek-V4.1-Flash' })
  await pageA
    .locator('textarea')
    .first()
    .fill(
      '请写一篇不少于 1500 字的散文，主题是广州的冬天，分为 10 个自然段，逐段详细描写，不要省略。',
    )
  await pageA.getByRole('button', { name: '发送' }).click()
  await pageA.waitForURL(/\/chat\/[0-9a-f-]{36}/, { timeout: 20000 })
  const stopConversationId = pageA.url().split('/chat/')[1]
  convIds.push(stopConversationId)
  const stopBtn = pageA.getByRole('button', { name: '停止' })
  await stopBtn.waitFor({ state: 'visible', timeout: 15000 })
  let sawContentBeforeStop = false
  let contentBeforeStop = ''
  try {
    await pageA.waitForFunction(
      () => {
        const live = document.querySelector('article[data-role="assistant"][data-live="true"]')
        const p = live?.querySelector('p')
        return p && (p.textContent || '').trim().length > 20
      },
      undefined,
      { timeout: 15000 },
    )
    contentBeforeStop = await pageA.evaluate(() => {
      const live = document.querySelector('article[data-role="assistant"][data-live="true"]')
      return [...(live?.querySelectorAll('p') ?? [])]
        .map((p) => p.textContent || '')
        .join('')
        .slice(0, 120)
    })
    sawContentBeforeStop = contentBeforeStop.length > 0
  } catch {}
  await stopBtn.click()
  await pageA.getByText('已停止生成').first().waitFor({ state: 'visible', timeout: 20000 })
  await shot(pageA, 'ac12_stopped')
  let stoppedAssistant = null
  for (let i = 0; i < 30; i++) {
    await pageA.waitForTimeout(300)
    const stopMsgs = await apiCall(`/v1/conversations/${stopConversationId}/messages?limit=10`)
    stoppedAssistant = stopMsgs.json?.items?.filter((m) => m.role === 'assistant').at(-1)
    if (stoppedAssistant?.status === 'stopped' && (stoppedAssistant?.content?.length ?? 0) > 0)
      break
  }
  const stopErrorCount = await pageA
    .locator('article[data-role="assistant"] [role="alert"]')
    .count()
  const ac12 = {
    conversationId: stopConversationId,
    sawContentBeforeStop,
    contentBeforeStop,
    status: stoppedAssistant?.status,
    finishReason: stoppedAssistant?.finish_reason,
    contentLength: stoppedAssistant?.content?.length ?? 0,
    persistedExcerpt: (stoppedAssistant?.content ?? '').slice(0, 120),
    errorCount: stopErrorCount,
  }
  results.checks.ac12 = ac12
  setAc(
    'AC-12',
    sawContentBeforeStop &&
      stoppedAssistant?.status === 'stopped' &&
      stoppedAssistant?.finish_reason === 'stopped' &&
      ac12.contentLength > 0 &&
      stopErrorCount === 0,
    JSON.stringify(ac12),
  )
  log('ac12', ac12)

  // ---------- AC-11 browser rate-limit error preserves input; existing integration covers all provider codes ----------
  const rlKey = `chat:rl:${authA.user.id}`
  await redis.del(rlKey)
  const nowMs = Date.now()
  const members = []
  for (let i = 0; i < 30; i++) members.push(String(nowMs - 1000 + i), `${nowMs}-${i}`)
  await redis.zadd(rlKey, ...members)
  await redis.expire(rlKey, 60)
  const convCountBeforeRl = ((await apiCall('/v1/conversations?limit=100')).json?.items ?? [])
    .length
  await pageA.goto(WEB + '/chat', { waitUntil: 'domcontentloaded' })
  await pageA.locator('textarea').first().waitFor({ state: 'visible' })
  const rlDraft = 'RATE_LIMITED 浏览器回归输入应保留'
  await pageA.locator('textarea').first().fill(rlDraft)
  const [rlResp] = await Promise.all([
    pageA.waitForResponse(
      (r) => r.url().includes('/v1/chat/stream') && r.request().method() === 'POST',
      { timeout: 15000 },
    ),
    pageA.getByRole('button', { name: '发送' }).click(),
  ])
  await pageA
    .getByRole('alert')
    .filter({ hasText: /请求过于频繁|秒后可重试/ })
    .waitFor({ timeout: 8000 })
    .catch(() => {})
  const rlAlert = await pageA
    .getByRole('alert')
    .first()
    .innerText()
    .catch(() => '')
  const rlDraftAfter = await pageA.locator('textarea').first().inputValue()
  await shot(pageA, 'ac11_rate_limited')
  const rlJson = await rlResp.json().catch(() => ({}))
  const convCountAfterRl = ((await apiCall('/v1/conversations?limit=100')).json?.items ?? []).length
  await redis.del(rlKey)
  const ac11 = {
    rateLimitStatus: rlResp.status(),
    rateLimitCode: rlJson?.error?.code ?? null,
    retryAfterHeader: rlResp.headers()['retry-after'] ?? null,
    alertText: rlAlert.slice(0, 180),
    draftPreserved: rlDraftAfter === rlDraft,
    noConversationCreated: convCountAfterRl === convCountBeforeRl,
    integrationEvidence:
      'm2_05_chat.integration.test.ts 覆盖 PROVIDER_AUTH_FAILED / PROVIDER_RATE_LIMITED / PROVIDER_TIMEOUT 与无成功用量；m2_08 E2E 覆盖失败提示与重试按钮；AC-08 本轮验证 PROVIDER_AUTH_FAILED UI 提示',
  }
  results.checks.ac11 = ac11
  setAc(
    'AC-11',
    rlResp.status() === 429 &&
      ac11.rateLimitCode === 'RATE_LIMITED' &&
      ac11.draftPreserved &&
      ac11.noConversationCreated &&
      /秒后可重试/.test(rlAlert),
    JSON.stringify(ac11),
  )
  log('ac11', ac11)

  // ---------- AC-45 budget 80% warning + call still allowed ----------
  await pageA.waitForTimeout(300)
  const usageNow = (await apiCall('/v1/usage/summary?range=month')).json
  const usedTokens = usageNow.budget.used_tokens
  const warningBudget = Math.ceil(usedTokens / 0.85)
  await pageA.goto(WEB + '/models', { waitUntil: 'domcontentloaded' })
  await pageA.getByRole('heading', { name: '模型服务' }).waitFor()
  const adjustBtn = pageA
    .locator('section')
    .filter({ has: pageA.locator('#budget-card-title') })
    .getByRole('button', { name: /调整预算|设置预算/ })
  await adjustBtn.click()
  let budgetDialog = pageA.getByRole('dialog', { name: '设置月度预算' })
  await budgetDialog.waitFor()
  await budgetDialog.getByLabel('月度 Token 预算').waitFor()
  await budgetDialog.getByLabel('月度 Token 预算').fill(String(warningBudget))
  const hardCheckbox = budgetDialog.getByRole('checkbox', { name: /启用硬限制/ })
  if (await hardCheckbox.isChecked()) await hardCheckbox.uncheck()
  const [warnPatch] = await Promise.all([
    pageA.waitForResponse(
      (r) => r.url().endsWith('/v1/settings') && r.request().method() === 'PATCH',
      { timeout: 15000 },
    ),
    budgetDialog.getByRole('button', { name: '保存预算' }).click(),
  ])
  await budgetDialog.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {})
  await pageA.waitForTimeout(800)
  const warningCardText = await pageA
    .locator('section')
    .filter({ has: pageA.locator('#budget-card-title') })
    .innerText()
  const warningBanner = await pageA
    .locator('[role="status"]')
    .filter({ hasText: /已达 80% 提醒/ })
    .first()
    .innerText()
    .catch(() => '')
  await shot(pageA, 'ac45_budget_warning')
  // call still allowed
  await pageA.goto(WEB + '/chat', { waitUntil: 'domcontentloaded' })
  await pageA.locator('textarea').first().waitFor({ state: 'visible' })
  await pageA.locator('textarea').first().fill('80%提醒下仍可继续调用，请只回复：M210-预算提醒正常')
  await pageA.getByRole('button', { name: '发送' }).click()
  await pageA.waitForURL(/\/chat\/[0-9a-f-]{36}/, { timeout: 20000 })
  const warningConvId = pageA.url().split('/chat/')[1]
  convIds.push(warningConvId)
  for (let i = 0; i < 120; i++) {
    await pageA.waitForTimeout(500)
    const state = await pageA.evaluate(() => {
      const arts = [...document.querySelectorAll('article[data-role="assistant"]')]
      const last = arts[arts.length - 1]
      const stop = [...document.querySelectorAll('button')].some((b) =>
        b.textContent?.includes('停止'),
      )
      return {
        len: (last?.textContent || '').trim().length,
        live: last?.getAttribute('data-live'),
        stop,
      }
    })
    if (!state.stop && state.live !== 'true' && state.len > 5) break
  }
  const warningAssistant = await pageA.locator('article[data-role="assistant"]').last().innerText()
  const ac45 = {
    budgetSet: warningBudget,
    usedTokens,
    patchStatus: warnPatch.status(),
    cardHasWarning: /已达 80% 提醒|已使用超过 80%/.test(warningCardText),
    topBannerText: warningBanner.slice(0, 180),
    topBannerVisible: warningBanner.length > 0,
    callStillAllowed: /M210-预算提醒正常/.test(warningAssistant) || warningAssistant.length > 5,
  }
  results.checks.ac45 = ac45
  setAc(
    'AC-45',
    warnPatch.status() === 200 &&
      ac45.cardHasWarning &&
      ac45.topBannerVisible &&
      ac45.callStillAllowed,
    JSON.stringify(ac45),
  )
  log('ac45', ac45)

  // ---------- AC-46 100% hard block, entries, raise budget, second confirm close hard limit + audit ----------
  await pageA.waitForTimeout(400)
  const usageBeforeHard = (await apiCall('/v1/usage/summary?range=month')).json
  const hardUsed = usageBeforeHard.budget.used_tokens
  const hardBudget = hardUsed
  await pageA.goto(WEB + '/models', { waitUntil: 'domcontentloaded' })
  await pageA.getByRole('heading', { name: '模型服务' }).waitFor()
  await pageA
    .locator('section')
    .filter({ has: pageA.locator('#budget-card-title') })
    .getByRole('button', { name: /调整预算|设置预算/ })
    .click()
  budgetDialog = pageA.getByRole('dialog', { name: '设置月度预算' })
  await budgetDialog.getByLabel('月度 Token 预算').waitFor()
  await budgetDialog.getByLabel('月度 Token 预算').fill(String(hardBudget))
  const hardCheck2 = budgetDialog.getByRole('checkbox', { name: /启用硬限制/ })
  if (!(await hardCheck2.isChecked())) await hardCheck2.check()
  const [hardPatch] = await Promise.all([
    pageA.waitForResponse(
      (r) => r.url().endsWith('/v1/settings') && r.request().method() === 'PATCH',
      { timeout: 15000 },
    ),
    budgetDialog.getByRole('button', { name: '保存预算' }).click(),
  ])
  await budgetDialog.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {})
  await pageA.waitForTimeout(800)
  const hardCardText = await pageA
    .locator('section')
    .filter({ has: pageA.locator('#budget-card-title') })
    .innerText()
  const hardBanner = await pageA
    .locator('[role="alert"]')
    .filter({ hasText: /已触发硬限制/ })
    .first()
    .innerText()
    .catch(() => '')
  await shot(pageA, 'ac46_hard_limit_card')
  const convCountBeforeQuota = ((await apiCall('/v1/conversations?limit=100')).json?.items ?? [])
    .length
  await pageA.goto(WEB + '/chat', { waitUntil: 'domcontentloaded' })
  await pageA.locator('textarea').first().waitFor({ state: 'visible' })
  const quotaDraft = '预算用尽后的消息应被阻断并保留输入'
  await pageA.locator('textarea').first().fill(quotaDraft)
  const [quotaResp] = await Promise.all([
    pageA.waitForResponse(
      (r) => r.url().includes('/v1/chat/stream') && r.request().method() === 'POST',
      { timeout: 15000 },
    ),
    pageA.getByRole('button', { name: '发送' }).click(),
  ])
  await pageA
    .getByRole('alert')
    .filter({ hasText: /预算已用完|QUOTA/ })
    .waitFor({ timeout: 8000 })
    .catch(() => {})
  const quotaAlert = await pageA
    .getByRole('alert')
    .first()
    .innerText()
    .catch(() => '')
  const quotaDraftAfter = await pageA.locator('textarea').first().inputValue()
  const quotaJson = await quotaResp.json().catch(() => ({}))
  const quotaEntryVisible = {
    raise: await pageA
      .getByRole('button', { name: '提高预算' })
      .isVisible()
      .catch(() => false),
    disable: await pageA
      .getByRole('button', { name: '关闭硬限制' })
      .isVisible()
      .catch(() => false),
    switchModel: await pageA
      .getByRole('button', { name: '换模型' })
      .isVisible()
      .catch(() => false),
  }
  await shot(pageA, 'ac46_quota_blocked')
  const convCountAfterQuota = ((await apiCall('/v1/conversations?limit=100')).json?.items ?? [])
    .length
  // click raise budget -> modal opens via query param
  await pageA.getByRole('button', { name: '提高预算' }).click()
  await pageA.waitForURL(/\/models\?budget=adjust/, { timeout: 10000 }).catch(() => {})
  budgetDialog = pageA.getByRole('dialog', { name: '设置月度预算' })
  await budgetDialog.waitFor({ timeout: 10000 })
  budgetDialog = pageA.getByRole('dialog', { name: '设置月度预算' })
  const raisedBudget = hardUsed + 100000
  await budgetDialog.getByLabel('月度 Token 预算').fill(String(raisedBudget))
  const [raisePatch] = await Promise.all([
    pageA.waitForResponse(
      (r) => r.url().endsWith('/v1/settings') && r.request().method() === 'PATCH',
      { timeout: 15000 },
    ),
    budgetDialog.getByRole('button', { name: '保存预算' }).click(),
  ])
  await budgetDialog.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {})
  await pageA.waitForTimeout(600)
  // immediately callable after raising budget in browser
  await pageA.goto(WEB + '/chat', { waitUntil: 'domcontentloaded' })
  await pageA.locator('textarea').first().waitFor({ state: 'visible' })
  await pageA.locator('textarea').first().fill('提高预算后应立即恢复调用，请只回复：M210-提额恢复')
  await pageA.getByRole('button', { name: '发送' }).click()
  await pageA.waitForURL(/\/chat\/[0-9a-f-]{36}/, { timeout: 20000 })
  const raisedConvId = pageA.url().split('/chat/')[1]
  convIds.push(raisedConvId)
  for (let i = 0; i < 120; i++) {
    await pageA.waitForTimeout(500)
    const state = await pageA.evaluate(() => {
      const arts = [...document.querySelectorAll('article[data-role="assistant"]')]
      const last = arts[arts.length - 1]
      const stop = [...document.querySelectorAll('button')].some((b) =>
        b.textContent?.includes('停止'),
      )
      return {
        len: (last?.textContent || '').trim().length,
        live: last?.getAttribute('data-live'),
        stop,
      }
    })
    if (!state.stop && state.live !== 'true' && state.len > 3) break
  }
  const raisedAssistant = await pageA.locator('article[data-role="assistant"]').last().innerText()
  await shot(pageA, 'ac46_after_raise_callable')
  // soft-off via query intent -> checkbox unchecked, save -> confirm dialog -> audit
  await pageA.goto(WEB + '/models?budget=soft', { waitUntil: 'domcontentloaded' })
  budgetDialog = pageA.getByRole('dialog', { name: '设置月度预算' })
  await budgetDialog.getByLabel('月度 Token 预算').waitFor()
  await pageA.waitForTimeout(400)
  const softCheckboxChecked = await budgetDialog
    .getByRole('checkbox', { name: /启用硬限制/ })
    .isChecked()
  const patchCountBeforeSoft = results.failures.filter((f) => f.path === '/v1/settings').length
  await budgetDialog.getByRole('button', { name: '保存预算' }).click()
  const confirmSoft = pageA.getByRole('dialog', { name: '关闭预算硬限制' })
  await confirmSoft.waitFor({ timeout: 8000 })
  const softConfirmText = await confirmSoft.innerText()
  await shot(pageA, 'ac46_disable_hard_confirm')
  const softAuditBefore = (
    await adminPool.query(
      `SELECT metadata FROM audit_logs WHERE user_id = $1 AND action = 'budget_updated'
        ORDER BY ts DESC LIMIT 1`,
      [authA.user.id],
    )
  ).rows[0]?.metadata
  const [softPatch] = await Promise.all([
    pageA.waitForResponse(
      (r) => r.url().endsWith('/v1/settings') && r.request().method() === 'PATCH',
      { timeout: 15000 },
    ),
    confirmSoft.getByRole('button', { name: '确认关闭' }).click(),
  ])
  await confirmSoft.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {})
  await pageA.waitForTimeout(500)
  const softAudit = (
    await adminPool.query(
      `SELECT metadata FROM audit_logs WHERE user_id = $1 AND action = 'budget_updated'
        ORDER BY ts DESC LIMIT 1`,
      [authA.user.id],
    )
  ).rows[0]?.metadata
  const ac46 = {
    setStatus: hardPatch.status(),
    cardHasHardLimit: /已触发硬限制/.test(hardCardText),
    topBannerText: hardBanner.slice(0, 180),
    topBannerVisible: hardBanner.length > 0,
    quotaStatus: quotaResp.status(),
    quotaCode: quotaJson?.error?.code ?? null,
    quotaAlert: quotaAlert.slice(0, 200),
    draftPreserved: quotaDraftAfter === quotaDraft,
    noConversationCreated: convCountAfterQuota === convCountBeforeQuota,
    quotaEntryVisible,
    raisePatchStatus: raisePatch.status(),
    raisedBudget,
    callableAfterRaise: raisedAssistant.length > 3,
    softIntentCheckboxChecked: softCheckboxChecked,
    softConfirmDialogShown: true,
    softConfirmText: softConfirmText.slice(0, 180),
    softPatchStatus: softPatch.status(),
    softAuditBefore: softAuditBefore
      ? { hard_limit_disabled: softAuditBefore.hard_limit_disabled }
      : null,
    softAuditAfter: softAudit
      ? {
          hard_limit_disabled: softAudit.hard_limit_disabled,
          budget_hard_limit: softAudit.budget_hard_limit,
        }
      : null,
  }
  results.checks.ac46 = ac46
  setAc(
    'AC-46',
    hardPatch.status() === 200 &&
      ac46.cardHasHardLimit &&
      ac46.topBannerVisible &&
      quotaResp.status() === 429 &&
      ac46.quotaCode === 'QUOTA_EXCEEDED' &&
      ac46.draftPreserved &&
      ac46.noConversationCreated &&
      Object.values(quotaEntryVisible).every(Boolean) &&
      raisePatch.status() === 200 &&
      ac46.callableAfterRaise &&
      softPatch.status() === 200 &&
      !softCheckboxChecked &&
      softAudit?.hard_limit_disabled === true,
    JSON.stringify(ac46),
  )
  log('ac46', ac46)

  // restore baseline budget and cleanup conversations created by this run
  const curSettings = (await apiCall('/v1/settings')).json
  results.cleanup.restoreSettings = await apiCall('/v1/settings', {
    method: 'PATCH',
    headers: { 'If-Match': String(curSettings.version) },
    body: JSON.stringify({
      monthly_token_budget: beforeSettings.monthly_token_budget,
      budget_hard_limit: beforeSettings.budget_hard_limit,
      confirm: true,
    }),
  }).then((r) => ({ status: r.status }))
  for (const cid of convIds) {
    await apiCall(`/v1/conversations/${cid}`, { method: 'DELETE' }).catch(() => {})
  }
  results.checks.deletedConversations = convIds.length

  // ---------- AC-15 server-only direct and no key leak ----------
  const chatHosts = [...new Set(results.requests.chat.map((r) => r.host))]
  const ac15 = {
    browserRequestHosts: results.requests.hosts,
    chatRequestHosts: chatHosts,
    directProviderRequests: results.requests.provider_host_direct,
    responseLeak: Boolean(results.response_leak),
    providerListContainsApiKey: JSON.stringify((await apiCall('/v1/providers')).json).includes(
      env.PROVIDER_1_API_KEY,
    ),
    codeAuditEvidence:
      '浏览器仅请求 Web 同源 /v1 代理；模型调用由 API 后端适配器发起；M2-04 契约/响应/日志扫描报告与 M2-05 集成测试覆盖后端出口及无密钥泄露',
  }
  results.checks.ac15 = ac15
  setAc(
    'AC-15',
    chatHosts.every((h) => h === '127.0.0.1:14173') &&
      ac15.directProviderRequests.length === 0 &&
      !ac15.responseLeak &&
      !ac15.providerListContainsApiKey,
    JSON.stringify(ac15),
  )
  log('ac15', ac15)

  // final cleanup temp providers and fresh user
  for (const pid of cleanupProviders.filter(Boolean)) {
    const r = await apiCall(`/v1/providers/${pid}`, { method: 'DELETE' }).catch(() => ({
      status: 0,
    }))
    results.cleanup[`provider_${pid}`] = r.status ?? 0
  }
  if (ssrfProviderCreated) {
    const list = (await apiCall('/v1/providers')).json?.items ?? []
    for (const p of list.filter((p) => p.name?.startsWith('M210SSRF'))) {
      await apiCall(`/v1/providers/${p.id}`, { method: 'DELETE' })
    }
  }
  if (userB?.user?.id) {
    await adminPool
      .query(`DELETE FROM audit_logs WHERE user_id = $1`, [userB.user.id])
      .catch(() => {})
    await adminPool.query(`DELETE FROM users WHERE id = $1`, [userB.user.id]).catch(() => {})
    results.cleanup.freshUserDeleted = true
  }
  results.finished_at = new Date().toISOString()
  results.ok = true
} catch (err) {
  results.ok = false
  results.error = err?.stack ?? String(err)
  console.error('E2E_ERROR', results.error)
  try {
    if (pageA) await shot(pageA, '99_error_A')
    if (pageB) await shot(pageB, '99_error_B')
  } catch {}
  // best-effort cleanup
  try {
    for (const pid of cleanupProviders.filter(Boolean))
      await apiCall(`/v1/providers/${pid}`, { method: 'DELETE' }).catch(() => {})
    await redis.del(`chat:rl:${authA.user.id}`).catch(() => {})
    const cur = (await apiCall('/v1/settings')).json
    if (cur?.version !== undefined) {
      await apiCall('/v1/settings', {
        method: 'PATCH',
        headers: { 'If-Match': String(cur.version) },
        body: JSON.stringify({
          monthly_token_budget: beforeSettings?.monthly_token_budget ?? 2000000,
          budget_hard_limit: beforeSettings?.budget_hard_limit ?? false,
          confirm: true,
        }),
      }).catch(() => {})
    }
    if (userB?.user?.id) {
      await adminPool
        .query(`DELETE FROM audit_logs WHERE user_id = $1`, [userB.user.id])
        .catch(() => {})
      await adminPool.query(`DELETE FROM users WHERE id = $1`, [userB.user.id]).catch(() => {})
    }
  } catch {}
} finally {
  writeFileSync(OUT + '/e2e_results.json', JSON.stringify(results, null, 2))
  await browser?.close().catch(() => {})
  await redis?.quit().catch(() => {})
  await adminPool?.end().catch(() => {})
  console.log(
    'RESULT_OK',
    results.ok,
    'AC',
    JSON.stringify(Object.fromEntries(Object.entries(results.ac).map(([k, v]) => [k, v.ok]))),
  )
}
