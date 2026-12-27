import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'

// Real-backend browser E2E for settings, export/import, reset, clear, audit list/CSV and visual baselines.
// Uses real PostgreSQL, Redis, MinIO, auth, API app, data worker dist and web preview.
// Usage: node scripts/data_rights_e2e.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.DATA_RIGHTS_E2E_OUT ?? ROOT + '/docs/visual_baselines/settings_audit'
const WEB = process.env.DATA_RIGHTS_E2E_WEB_URL ?? 'http://127.0.0.1:14173'
const API_PORT = Number(process.env.DATA_RIGHTS_E2E_API_PORT ?? 18082)
const API = `http://127.0.0.1:${API_PORT}`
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
mkdirSync(OUT, { recursive: true })

const { createApp } = await import(pathToFileURL(ROOT + '/apps/api/dist/main.js').href)
const { CaptureMailProvider } = await import(
  pathToFileURL(ROOT + '/apps/api/dist/auth/mail-provider.js').href
)
const platform = await import(pathToFileURL(ROOT + '/packages/platform/dist/index.js').href)
const worker = await import(pathToFileURL(ROOT + '/apps/worker/dist/data_jobs.js').href)

const stamp = Date.now().toString(36)
const email = `settings.e2e.${stamp}@example.test`
const results = {
  started_at: new Date().toISOString(),
  stamp,
  email_domain: 'example.test',
  screenshots: [],
  checks: {},
  visual_comparison: [],
  api_state: {},
  console_errors: [],
  page_errors: [],
  http_failures: [],
  allowed_http_failures: [],
  expected_http_failures: [],
}
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
const adminPool = new Pool({ connectionString: env.MIGRATION_DATABASE_URL, max: 4 })
const workerPool = new Pool({ connectionString: env.DATABASE_URL, max: 4 })
const maintenancePool = new Pool({
  connectionString: env.MAINTENANCE_DATABASE_URL ?? env.MIGRATION_DATABASE_URL,
  max: 4,
})
let auth = null
let browser
let runtime
let storage
let capture
let processorTimer
let processing = false
let userId = null

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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

const check = (name, ok, evidence) => {
  results.checks[name] = { ok: Boolean(ok), evidence }
  console.log('CHECK', name, Boolean(ok), String(evidence).slice(0, 320))
  if (!ok) throw new Error(`CHECK FAILED: ${name}: ${String(evidence).slice(0, 400)}`)
}

async function waitUntil(fn, timeoutMs = 15000, intervalMs = 200) {
  const start = Date.now()
  let last
  while (Date.now() - start < timeoutMs) {
    last = await fn()
    if (last) return last
    await sleep(intervalMs)
  }
  return last
}

function startJobProcessor() {
  processorTimer = setInterval(async () => {
    if (processing || !userId) return
    processing = true
    try {
      const rows = await adminPool.query(
        `SELECT id, user_id FROM async_jobs
         WHERE user_id = $1 AND status = 'queued'
           AND type IN ('user_export','kb_export','backup_import','audit_export','data_clear')
         ORDER BY created_at ASC LIMIT 4`,
        [userId],
      )
      for (const row of rows.rows) {
        await worker.processDataJob({
          pool: workerPool,
          maintenancePool,
          storage,
          jobId: row.id,
          userId: row.user_id,
        })
      }
    } catch (err) {
      results.job_processor_error = err instanceof Error ? err.message : String(err)
    } finally {
      processing = false
    }
  }, 250)
}

async function main() {
  const config = platform.loadConfig()
  storage = new platform.ObjectStorage({
    endpoint: config.S3_ENDPOINT,
    bucket: config.S3_BUCKET,
    region: config.S3_REGION,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
  })
  await storage.ensureBucket()
  capture = new CaptureMailProvider()
  runtime = await createApp({ mailProvider: capture })
  await runtime.app.listen(API_PORT, '127.0.0.1')

  auth = await loginFresh(email)
  userId = auth.user.id
  results.userId = userId
  startJobProcessor()

  const projectRes = await apiCall('/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ name: `设置验收项目-${stamp}` }),
  })
  check('seed_project_created', projectRes.status === 201, projectRes.text.slice(0, 200))
  const memorySeed = await apiCall('/v1/settings/memories', {
    method: 'POST',
    body: JSON.stringify({ content: `初始记忆-${stamp}` }),
  })
  check('seed_memory_created', memorySeed.status === 201, memorySeed.text.slice(0, 200))
  const settings0 = await apiCall('/v1/settings')
  const defaultInstruction = settings0.json.global_instructions
  const patch = await apiCall('/v1/settings', {
    method: 'PATCH',
    headers: { 'If-Match': String(settings0.json.version) },
    body: JSON.stringify({ audit_retention_days: 365 }),
  })
  check('seed_retention_365', patch.status === 200, patch.text.slice(0, 200))

  browser = await chromium.launch({
    executablePath: '/usr/local/bin/chromium',
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    acceptDownloads: true,
  })
  await context.addCookies(auth.cookies)
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    results.console_errors.push(msg.text().slice(0, 240))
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
    const failure = {
      status: res.status(),
      method: res.request().method(),
      path: url.pathname + url.search,
    }
    const expected = results.allowed_http_failures.some(
      (item) =>
        item.status === failure.status &&
        item.method === failure.method &&
        (item.path === failure.path || item.path === url.pathname),
    )
    if (expected) results.expected_http_failures.push(failure)
    else results.http_failures.push(failure)
  })

  const clearToasts = async () => {
    await page.evaluate(() => {
      document
        .querySelectorAll('[aria-label="通知提示"] button[aria-label="关闭提示"]')
        .forEach((button) => button.click())
    })
  }
  const shot = async (name) => {
    await clearToasts()
    await page.waitForTimeout(220)
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false })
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
    await page.waitForTimeout(200)
  }
  const setViewport = async (width, height, theme = 'light') => {
    await page.setViewportSize({ width, height })
    await setTheme(theme)
    await page.waitForTimeout(160)
  }

  await page.goto(`${WEB}/settings`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: '系统设置' }).waitFor()
  await page.locator('#settings-data').waitFor()
  check(
    'settings_sections_visible',
    (await page
      .locator('#settings-appearance, #settings-assistant, #settings-privacy, #settings-data')
      .count()) === 4,
    'appearance/assistant/privacy/data cards present',
  )
  await shot('production_settings_1440_light')

  await page.locator('#settings-privacy').scrollIntoViewIfNeeded()
  await page.waitForTimeout(150)
  await shot('production_settings_privacy_1440_light')

  // Update global instructions via UI and verify real API persistence.
  await page.locator('#settings-assistant').scrollIntoViewIfNeeded()
  const instruction = `E2E 全局指令 ${stamp}`
  await page.locator('#global-instructions').fill(instruction)
  await page.getByRole('button', { name: '保存指令' }).click()
  const savedInstruction = await waitUntil(async () => {
    const res = await apiCall('/v1/settings')
    return res.status === 200 && res.json.global_instructions === instruction
  })
  check('settings_instruction_saved', Boolean(savedInstruction), instruction)

  const newMemory = `E2E 长期记忆 ${stamp}`
  await page.getByLabel('新增长期记忆内容').fill(newMemory)
  await page.getByRole('button', { name: /添加记忆/ }).click()
  const savedMemory = await waitUntil(async () => {
    const res = await apiCall('/v1/settings/memories')
    return res.json?.items?.some((item) => item.content === newMemory)
  })
  check('settings_memory_added', Boolean(savedMemory), newMemory)

  await page.locator('#settings-data').scrollIntoViewIfNeeded()
  await page.waitForTimeout(150)
  await shot('production_settings_data_1440_light')

  // Export via UI, wait for real worker ZIP job, and download the archive.
  await page.getByRole('button', { name: '创建导出任务' }).click()
  await page.getByText('导出已完成。文件保留 24 小时').waitFor({ timeout: 20000 })
  const exportLink = page.getByRole('link', { name: '下载导出包（ZIP）' })
  await exportLink.waitFor()
  const exportUrl = await exportLink.getAttribute('href')
  const zipRes = await fetch(exportUrl)
  const zipBuffer = Buffer.from(await zipRes.arrayBuffer())
  check(
    'export_job_ui_and_download',
    zipRes.status === 200 &&
      zipBuffer.length > 200 &&
      zipBuffer[0] === 0x50 &&
      zipBuffer[1] === 0x4b,
    `status=${zipRes.status} bytes=${zipBuffer.length}`,
  )
  results.api_state.exportBytes = zipBuffer.length
  await shot('production_settings_export_done_1440_light')

  // Import the real archive through the UI file upload + worker pipeline.
  const zipPath = `${tmpdir()}/settings_export_${stamp}.zip`
  writeFileSync(zipPath, zipBuffer)
  await page.getByLabel('选择备份 ZIP 文件').setInputFiles(zipPath)
  await page.getByRole('button', { name: '上传并导入' }).click()
  await page.getByText('导入已完成：新增').waitFor({ timeout: 20000 })
  const projectsAfterImport = await apiCall('/v1/projects?limit=100')
  const projectNames = (projectsAfterImport.json?.items ?? []).map((item) => item.name)
  check(
    'import_job_ui_and_unique_name',
    projectsAfterImport.status === 200 &&
      projectNames.length === 2 &&
      projectNames.some((name) => name.endsWith('（导入）')),
    JSON.stringify(projectNames),
  )
  results.api_state.importedProjectNames = projectNames
  await shot('production_settings_import_done_1440_light')
  rmSync(zipPath, { force: true })

  // Reset defaults via UI confirm dialog, retention must remain 365.
  await page.getByRole('button', { name: '恢复默认设置' }).click()
  const resetDialog = page.getByRole('dialog', { name: '恢复默认设置' })
  await resetDialog.waitFor()
  await resetDialog.getByRole('button', { name: '确认恢复默认' }).click()
  const resetOk = await waitUntil(async () => {
    const [settingsRes, memRes] = await Promise.all([
      apiCall('/v1/settings'),
      apiCall('/v1/settings/memories'),
    ])
    return (
      settingsRes.json?.global_instructions === defaultInstruction &&
      settingsRes.json?.audit_retention_days === 365 &&
      (memRes.json?.items ?? []).length === 0
    )
  })
  check(
    'settings_reset_ui',
    Boolean(resetOk),
    'global_instructions cleared, memories cleared, retention kept 365',
  )

  // Clear business data via modal + real email code + typed confirmation.
  await page.getByRole('button', { name: '清空业务数据…' }).click()
  const clearDialog = page.getByRole('dialog', { name: '清空业务数据' })
  await clearDialog.waitFor()
  await clearDialog.locator('#clear-email').fill(email)
  const emailHashHex = createHmac('sha256', env.EMAIL_HMAC_KEY).update(email).digest('hex')
  await redis.del(`auth:rl:cooldown:${emailHashHex}`)
  const beforeClearCode = capture.lastCodeFor(email)
  await clearDialog.getByRole('button', { name: '发送验证码' }).click()
  const clearCode = await waitUntil(
    async () => {
      const code = capture.lastCodeFor(email)
      return code && code !== beforeClearCode ? code : null
    },
    12000,
    200,
  )
  check(
    'clear_email_code_sent',
    Boolean(clearCode),
    'capture provider received clear verification code',
  )
  await clearDialog.locator('#clear-code').fill(clearCode)
  await clearDialog.locator('#clear-confirm').fill('清空')
  await page.waitForTimeout(150)
  await shot('production_settings_clear_modal_1440_light')
  await clearDialog.getByRole('button', { name: '确认清空业务数据' }).click()
  await page
    .getByRole('dialog', { name: '清空业务数据' })
    .waitFor({ state: 'detached', timeout: 20000 })
  const clearedProjectState = await waitUntil(async () => {
    const res = await apiCall('/v1/projects?limit=100')
    return res.status === 200 && (res.json?.items ?? []).length === 0
  })
  const settingsAfterClear = await apiCall('/v1/settings')
  check(
    'clear_business_ui',
    Boolean(clearedProjectState) &&
      settingsAfterClear.status === 200 &&
      settingsAfterClear.json?.audit_retention_days === 365,
    `projects=0 retention=${settingsAfterClear.json?.audit_retention_days}`,
  )
  await shot('production_settings_cleared_1440_light')

  // Dark + mobile settings screenshots (top and data sections).
  await setViewport(1440, 900, 'dark')
  await page.locator('#settings-appearance').scrollIntoViewIfNeeded()
  await page.waitForTimeout(150)
  await shot('production_settings_1440_dark')
  await setViewport(390, 844, 'light')
  await page.locator('#settings-data').scrollIntoViewIfNeeded()
  await page.waitForTimeout(150)
  await shot('production_settings_data_390_light')

  // Audit page real list/filter/CSV export + visual screenshots.
  await setViewport(1440, 900, 'light')
  await page.goto(`${WEB}/settings/audit`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: '操作记录' }).waitFor()
  await page.locator('section[aria-label="操作记录列表"] tbody tr').first().waitFor()
  check(
    'audit_rows_visible',
    (await page.locator('section[aria-label="操作记录列表"] tbody tr').count()) > 0,
    'audit list has rows',
  )
  await shot('production_audit_1440_light')

  await page.locator('#audit-range').selectOption('90d')
  await page.locator('#audit-category').selectOption('账号')
  await page.getByRole('button', { name: '查询' }).click()
  await page.waitForTimeout(500)
  const filteredText = await page.locator('section[aria-label="操作记录列表"]').innerText()
  check(
    'audit_filter_account_category',
    filteredText.includes('清空业务数据') ||
      filteredText.includes('data_cleared') ||
      filteredText.includes('登录'),
    filteredText.slice(0, 240),
  )
  await shot('production_audit_filtered_1440_light')

  await page.getByRole('button', { name: '导出 CSV' }).click()
  await page.getByText('审计 CSV 已生成，筛选范围与当前列表一致').waitFor({ timeout: 20000 })
  const csvLink = page.getByRole('link', { name: '下载 CSV' })
  await csvLink.waitFor()
  const csvUrl = await csvLink.getAttribute('href')
  const csvRes = await fetch(csvUrl)
  const csvText = await csvRes.text()
  check(
    'audit_csv_export_ui',
    csvRes.status === 200 && csvText.includes('action') && csvText.includes('data_cleared'),
    `status=${csvRes.status} rows=${csvText.split('\n').length - 1} sample=${csvText.slice(0, 120)}`,
  )
  results.api_state.auditCsvRows = csvText.split('\n').length - 1
  await shot('production_audit_csv_exported_1440_light')

  await setViewport(1440, 900, 'dark')
  await shot('production_audit_1440_dark')
  await setViewport(390, 844, 'light')
  await shot('production_audit_390_light')

  check(
    'no_unexpected_console_errors',
    results.console_errors.length === 0 && results.page_errors.length === 0,
    JSON.stringify({ console: results.console_errors, page: results.page_errors }),
  )
  check(
    'no_unexpected_http_failures',
    results.http_failures.length === 0,
    JSON.stringify(results.http_failures),
  )
  check(
    'visual_evidence_saved',
    results.screenshots.length >= 14,
    `screenshots=${results.screenshots.length}`,
  )

  results.visual_comparison = [
    {
      area: 'settings',
      prototype_reference: 'docs/prototype/prototype_baseline.html 5216-5440 设置分区与卡片布局',
      production_evidence: [
        'production_settings_1440_light.png',
        'production_settings_privacy_1440_light.png',
        'production_settings_data_1440_light.png',
        'production_settings_1440_dark.png',
        'production_settings_data_390_light.png',
      ],
      matched:
        '侧栏设置分组、卡片标题+描述、分段控件、开关、表单与危险区域层级、设计令牌与暗色/移动断点',
      differences:
        '原型使用 localStorage 演示数据与 JSON 演示导出；生产改为真实账号 API、真实 ZIP 导出/导入任务、邮箱验证码清空、保留模型服务配置并说明范围，不包含任何本地演示状态',
      status: 'accepted_with_documented_differences',
    },
    {
      area: 'audit',
      prototype_reference: 'docs/prototype/prototype_baseline.html 4787-4865 操作记录列表',
      production_evidence: [
        'production_audit_1440_light.png',
        'production_audit_filtered_1440_light.png',
        'production_audit_csv_exported_1440_light.png',
        'production_audit_1440_dark.png',
        'production_audit_390_light.png',
      ],
      matched:
        '顶部操作区、筛选条、表格时间/动作/对象/结果列、结果 chip、分页/加载更多与移动端横向滚动',
      differences:
        '原型为静态演示数据；生产接真实审计 API、留存期内范围限制、动作中文映射、光标加载更多与真实 CSV 导出任务',
      status: 'accepted_with_documented_differences',
    },
  ]
}

try {
  await main()
  results.finished_at = new Date().toISOString()
  results.status = 'passed'
} catch (err) {
  results.finished_at = new Date().toISOString()
  results.status = 'failed'
  results.error = err instanceof Error ? err.message : String(err)
  console.error('E2E FAILED', results.error)
  process.exitCode = 1
} finally {
  if (processorTimer) clearInterval(processorTimer)
  await browser?.close().catch(() => undefined)
  await Promise.race([runtime?.app.close().catch(() => undefined), sleep(2000)])
  await redis.quit().catch(() => undefined)
  await adminPool.end().catch(() => undefined)
  await workerPool.end().catch(() => undefined)
  await maintenancePool.end().catch(() => undefined)
  writeFileSync(`${OUT}/e2e_results.json`, JSON.stringify(results, null, 2) + '\n')
  console.log(
    'WROTE',
    `${OUT}/e2e_results.json`,
    results.status,
    'screenshots',
    results.screenshots.length,
  )
  process.exit(results.status === 'passed' ? 0 : 1)
}
