import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

// Real-backend browser E2E for artifact create/edit/version/restore/download/delete cascade
// and production visual baselines. Uses real PostgreSQL, Redis, Vault, auth, API app and web preview.
// Usage: node scripts/artifacts_e2e.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.ARTIFACTS_E2E_OUT ?? ROOT + '/docs/visual_baselines/artifacts'
const WEB = process.env.ARTIFACTS_E2E_WEB_URL ?? 'http://127.0.0.1:14173'
const API_PORT = Number(process.env.ARTIFACTS_E2E_API_PORT ?? 18082)
const API = `http://127.0.0.1:${API_PORT}`
const PROTOTYPE =
  process.env.ARTIFACTS_E2E_PROTOTYPE ??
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
const PROTO_OUT = process.env.PROTOTYPE_SCREENS_OUT ?? `${ROOT}/tmp/prototype_screens/artifacts`
mkdirSync(PROTO_OUT, { recursive: true })
mkdirSync(OUT, { recursive: true })

const { createApp } = await import(pathToFileURL(ROOT + '/apps/api/dist/main.js').href)
const { CaptureMailProvider } = await import(
  pathToFileURL(ROOT + '/apps/api/dist/auth/mail-provider.js').href
)

const stamp = Date.now().toString(36)
const results = {
  started_at: new Date().toISOString(),
  stamp,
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
let auth = null
let browser
let runtime

const FIRST_NAME_INPUT = `E2E 周会要点-${stamp}.markdown`
const FIRST_NAME_NORMALIZED = `E2E 周会要点-${stamp}.md`
const CONTENT_V1 =
  '# 项目周会第一版\n\n## 目标\n- 跑通成果创建、版本与恢复\n\n## 结论\n- 第一版内容应可恢复'
const CONTENT_V2 =
  '# 项目周会第二版\n\n## 目标\n- 验证编辑生成新版本\n\n## 结论\n- 第二版为当前版本'
const CONTENT_SERVER = '# 服务端并发更新\n\n其他页面先保存了这份成果。'
const CONTENT_FINAL =
  '# 项目周会最终版\n\n## 结论\n- 已完成真实成果版本恢复与下载验收\n- 下载文件带 AI 生成内容隐式标识\n\n## 下一步\n- 按计划继续版本历史验收'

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

async function openArtifactMore(dialog) {
  await dialog.getByRole('button', { name: '更多', exact: true }).click()
  // 浮层渲染到 body 并取视口坐标，不再是被对话框包裹的 DOM 后代；菜单项后续可被正常点击，
  // 这同时证明菜单画在对话框之上（被遮罩覆盖时 Playwright 会以 pointer-events 拦截失败）。
  const menu = dialog.page().getByRole('menu', { name: '成果更多操作' })
  await menu.waitFor()
  return menu
}

const check = (name, ok, evidence) => {
  results.checks[name] = { ok: Boolean(ok), evidence }
  console.log('CHECK', name, Boolean(ok), String(evidence).slice(0, 320))
  if (!ok) throw new Error(`CHECK FAILED: ${name}: ${String(evidence).slice(0, 400)}`)
}

async function waitForCardCount(page, count) {
  await page.waitForFunction(
    (expected) => document.querySelectorAll('[data-artifact-id]').length === expected,
    count,
    { timeout: 12000 },
  )
}

async function main() {
  const capture = new CaptureMailProvider()
  runtime = await createApp({ mailProvider: capture })
  await runtime.app.listen(API_PORT, '127.0.0.1')

  auth = await loginFresh(`artifacts.e2e.${stamp}@example.test`)
  results.userId = auth.user.id

  const projectRes = await apiCall('/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ name: `成果验收项目-${stamp}` }),
  })
  check(
    'project_created',
    projectRes.status === 201,
    `${projectRes.status} ${projectRes.text.slice(0, 240)}`,
  )
  const projectId = projectRes.json.id
  results.api_state.projectId = projectId

  const todoRes = await apiCall('/v1/todos', {
    method: 'POST',
    body: JSON.stringify({ title: `删除演练来源待办-${stamp}` }),
  })
  check(
    'source_todo_created',
    todoRes.status === 201,
    `${todoRes.status} ${todoRes.text.slice(0, 240)}`,
  )
  const todoId = todoRes.json.id
  results.api_state.todoId = todoId

  browser = await chromium.launch({
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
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

  await page.goto(`${WEB}/workspace?tab=artifacts`, { waitUntil: 'domcontentloaded' })
  await page.getByText('还没有成果', { exact: true }).waitFor()
  const initialTabText = await page.getByRole('tab', { name: /成果/ }).innerText()
  check(
    'empty_state_visible',
    initialTabText.includes('0') &&
      (await page.getByRole('button', { name: '新建成果' }).count()) >= 1,
    initialTabText,
  )
  await shot('production_artifacts_empty_1440_light')

  // Create via UI with a .markdown suffix; server must normalize to .md.
  await page.getByRole('button', { name: '新建成果' }).first().click()
  const createDialog = page.getByRole('dialog', { name: '新建成果' })
  await createDialog.waitFor()
  await createDialog.locator('input[type="text"]').fill(FIRST_NAME_INPUT)
  await createDialog.locator('select').selectOption(projectId)
  await createDialog.locator('textarea').fill(CONTENT_V1)
  await createDialog.getByRole('button', { name: '创建成果' }).click()

  const previewV1 = page.getByRole('dialog', { name: FIRST_NAME_NORMALIZED })
  await previewV1.waitFor()
  await previewV1.locator('pre').filter({ hasText: '项目周会第一版' }).waitFor()
  const previewTextV1 = await previewV1.locator('pre').innerText()
  check(
    'create_artifact_normalized_name',
    previewTextV1.includes('第一版内容应可恢复') &&
      (await previewV1.getByText('v1', { exact: true }).count()) >= 1,
    previewTextV1.slice(0, 160),
  )
  check(
    'preview_shows_ai_implicit_notice',
    (await previewV1.innerText()).includes('AI 生成内容隐式标识'),
    (await previewV1.innerText()).slice(0, 260),
  )
  const createdId = await page.evaluate(() => {
    const params = new URLSearchParams(window.location.search)
    return params.get('artifact') ?? ''
  })
  const listAfterCreate = await apiCall(`/v1/artifacts?project_id=${projectId}&limit=100`)
  const createdArtifact = listAfterCreate.json.items.find(
    (item) => item.name === FIRST_NAME_NORMALIZED,
  )
  check(
    'artifact_created_in_backend',
    listAfterCreate.status === 200 && Boolean(createdArtifact),
    listAfterCreate.text.slice(0, 220),
  )
  const artifactId = createdArtifact.id
  results.api_state.artifactId = artifactId
  results.api_state.firstArtifactId = artifactId
  void createdId
  await previewV1.getByRole('button', { name: '关闭弹窗' }).click()

  // Edit -> v2.
  await page.getByRole('button', { name: new RegExp(`预览成果.*${FIRST_NAME_NORMALIZED}`) }).click()
  await previewV1.waitFor()
  await previewV1.getByRole('button', { name: '编辑' }).click()
  const editDialog = page.getByRole('dialog', { name: '编辑成果' })
  await editDialog.waitFor()
  await editDialog.locator('textarea').fill(CONTENT_V2)
  await editDialog.getByRole('button', { name: '保存为新版本' }).click()
  const previewV2 = page.getByRole('dialog', { name: FIRST_NAME_NORMALIZED })
  await previewV2.locator('pre').filter({ hasText: '项目周会第二版' }).waitFor()
  const moreV2 = await openArtifactMore(previewV2)
  const moreV2Items = await moreV2.getByRole('menuitem').allInnerTexts()
  check(
    'edit_creates_v2',
    (await previewV2.getByText('v2', { exact: true }).count()) >= 1 &&
      moreV2Items.includes('版本历史（2）'),
    await previewV2.innerText(),
  )

  // History and restore v1 -> v3.
  await moreV2.getByRole('menuitem', { name: '版本历史（2）' }).click()
  const historyDialog = page.getByRole('dialog', { name: `历史版本 · ${FIRST_NAME_NORMALIZED}` })
  await historyDialog.waitFor()
  const historyRowV2Text = await historyDialog.locator('[data-version-revision="2"]').innerText()
  const historyRowV1Text = await historyDialog.locator('[data-version-revision="1"]').innerText()
  const restoreV1ButtonCount = await historyDialog
    .locator('[data-version-revision="1"]')
    .getByRole('button', { name: '恢复此版本' })
    .count()
  check(
    'history_lists_v2_and_v1',
    historyRowV2Text.includes('当前版本') &&
      historyRowV2Text.includes('正在使用') &&
      historyRowV1Text.includes('创建') &&
      restoreV1ButtonCount === 1,
    `${historyRowV2Text} | ${historyRowV1Text}`,
  )
  await historyDialog
    .locator('[data-version-revision="1"]')
    .getByRole('button', { name: '恢复此版本' })
    .click()
  const restoreConfirm = page.getByRole('dialog', { name: '恢复 v1 为当前版本？' })
  await restoreConfirm.waitFor()
  await restoreConfirm.getByRole('button', { name: '恢复此版本' }).click()
  const previewV3 = page.getByRole('dialog', { name: FIRST_NAME_NORMALIZED })
  await previewV3.locator('pre').filter({ hasText: '项目周会第一版' }).waitFor()
  const moreV3 = await openArtifactMore(previewV3)
  const moreV3Items = await moreV3.getByRole('menuitem').allInnerTexts()
  await page.keyboard.press('Escape')
  check(
    'restore_creates_v3',
    moreV3Items.includes('版本历史（3）') &&
      (await previewV3.getByText('v3', { exact: true }).count()) >= 1 &&
      (await page.getByRole('menu', { name: '成果更多操作' }).count()) === 0,
    await previewV3.innerText(),
  )
  const versionsAfterRestore = await apiCall(
    `/v1/artifacts/${artifactId}/versions?include_content=true`,
  )
  const sources = versionsAfterRestore.json.items
    .map((item) => item.source)
    .sort()
    .join(',')
  check(
    'version_rows_create_edit_restore',
    versionsAfterRestore.status === 200 &&
      versionsAfterRestore.json.items.length === 3 &&
      sources === 'create,edit,restore',
    `${versionsAfterRestore.status} ${sources}`,
  )

  // Download: real Authorization header fetch -> blob, Content-Disposition filename and implicit metadata.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    previewV3.getByRole('button', { name: '下载 .md' }).click(),
  ])
  const suggestedFilename = download.suggestedFilename()
  const downloadPath = `${OUT}/downloaded_artifact_sample.md`
  await download.saveAs(downloadPath)
  const downloadedText = readFileSync(downloadPath, 'utf8')
  check(
    'download_filename_normalized',
    suggestedFilename === FIRST_NAME_NORMALIZED,
    `suggested=${suggestedFilename}`,
  )
  check(
    'download_contains_implicit_ai_metadata',
    downloadedText.includes('第一版内容应可恢复') &&
      downloadedText.includes('AI 生成内容隐式标识') &&
      downloadedText.includes('服务提供者：AgentStudio Personal') &&
      downloadedText.includes(`内容 ID：${artifactId}:3`),
    downloadedText.slice(0, 420),
  )
  results.api_state.download = {
    filename: suggestedFilename,
    bytes: Buffer.byteLength(downloadedText, 'utf8'),
    path: 'docs/visual_baselines/artifacts/downloaded_artifact_sample.md',
  }

  // Conflict: another client updates while edit dialog is open -> 409 + recovery.
  const detailBeforeConflict = await apiCall(`/v1/artifacts/${artifactId}`)
  check(
    'detail_before_conflict_ok',
    detailBeforeConflict.status === 200 && detailBeforeConflict.json.revision === 3,
    detailBeforeConflict.text.slice(0, 200),
  )
  await previewV3.getByRole('button', { name: '编辑' }).click()
  const conflictEditor = page.getByRole('dialog', { name: '编辑成果' })
  await conflictEditor.waitFor()
  await conflictEditor.locator('textarea').fill('冲突前的编辑内容')
  const serverUpdate = await apiCall(`/v1/artifacts/${artifactId}`, {
    method: 'PATCH',
    headers: { 'If-Match': String(detailBeforeConflict.json.version) },
    body: JSON.stringify({ content: CONTENT_SERVER }),
  })
  check(
    'concurrent_server_update_succeeds',
    serverUpdate.status === 200 && serverUpdate.json.revision === 4,
    serverUpdate.text.slice(0, 220),
  )
  results.allowed_http_failures.push({
    status: 409,
    method: 'PATCH',
    path: `/v1/artifacts/${artifactId}`,
  })
  await conflictEditor.getByRole('button', { name: '保存为新版本' }).click()
  await conflictEditor.getByText(/成果已在其他页面或窗口更新/).waitFor()
  check(
    'conflict_prompt_and_reload_action',
    (await conflictEditor.getByRole('button', { name: '加载最新内容' }).count()) === 1,
    await conflictEditor.innerText(),
  )
  await shot('production_artifacts_conflict_1440_light')
  await conflictEditor.getByRole('button', { name: '加载最新内容' }).click()
  const previewV4 = page.getByRole('dialog', { name: FIRST_NAME_NORMALIZED })
  await previewV4.locator('pre').filter({ hasText: '服务端并发更新' }).waitFor()
  check(
    'conflict_reload_shows_latest',
    (await previewV4.getByText('v4', { exact: true }).count()) >= 1,
    await previewV4.innerText(),
  )

  // Final edit -> v5 for visual baselines and persistence check.
  await previewV4.getByRole('button', { name: '编辑' }).click()
  const finalEditor = page.getByRole('dialog', { name: '编辑成果' })
  await finalEditor.waitFor()
  await finalEditor.locator('textarea').fill(CONTENT_FINAL)
  await finalEditor.getByRole('button', { name: '保存为新版本' }).click()
  const previewV5 = page.getByRole('dialog', { name: FIRST_NAME_NORMALIZED })
  await previewV5.locator('pre').filter({ hasText: '已完成真实成果版本恢复与下载验收' }).waitFor()
  const moreV5 = await openArtifactMore(previewV5)
  const moreV5Items = await moreV5.getByRole('menuitem').allInnerTexts()
  const footerButtons = await previewV5
    .locator('footer button:not([role="menuitem"])')
    .allInnerTexts()
  check('final_edit_v5', moreV5Items.includes('版本历史（5）'), await previewV5.innerText())
  check(
    'preview_footer_order_matches_prototype',
    footerButtons.map((text) => text.trim()).join('|') === '删除|编辑|更多|下载 .md',
    footerButtons.join('|'),
  )
  await page.keyboard.press('Escape')
  await previewV5.getByRole('button', { name: '关闭弹窗' }).click()

  // Create second artifact and a deletion-cascade artifact via real API.
  const secondRes = await apiCall('/v1/artifacts', {
    method: 'POST',
    body: JSON.stringify({
      name: `运营复盘-${stamp}`,
      content:
        '# 运营复盘\n\n本季度聚焦三个渠道：线上商城、线下门店、社群团购。\n\n## 要点\n- 线上商城转化稳定\n- 门店复购持续提升\n- 社群团购待优化',
    }),
  })
  check('second_artifact_created', secondRes.status === 201, secondRes.text.slice(0, 220))
  results.api_state.secondArtifactId = secondRes.json.id

  const deleteName = `删除演练-${stamp}.md`
  const deleteRes = await apiCall('/v1/artifacts', {
    method: 'POST',
    body: JSON.stringify({
      name: deleteName.replace(/\.md$/, ''),
      content: '# 待删除成果\n\n删除后版本、关联通知应清理，来源待办应保留。',
      source_todo_id: todoId,
    }),
  })
  check('delete_target_created', deleteRes.status === 201, deleteRes.text.slice(0, 220))
  const deleteArtifactId = deleteRes.json.id
  results.api_state.deleteArtifactId = deleteArtifactId

  const notificationRes = await adminPool.query(
    `INSERT INTO notifications (user_id, type, title, body, link, created_at)
     VALUES ($1, 'success', $2, $3, $4::jsonb, now()) RETURNING id`,
    [
      auth.user.id,
      '成果已保存',
      `查看 ${FIRST_NAME_NORMALIZED}`,
      JSON.stringify({ view: 'workspace', tab: 'artifacts', artifact_id: deleteArtifactId }),
    ],
  )
  const notificationId = notificationRes.rows[0].id
  results.api_state.notificationId = notificationId
  results.api_state.deleteName = deleteName
  void apiCall

  // Reload for 3 real artifacts, then test search and project filter.
  await page.goto(`${WEB}/workspace?tab=artifacts`, { waitUntil: 'domcontentloaded' })
  await waitForCardCount(page, 3)
  const firstCardText = await page
    .getByRole('button', { name: new RegExp(`预览成果.*${FIRST_NAME_NORMALIZED}`) })
    .innerText()
  check(
    'list_shows_project_and_manual_source',
    firstCardText.includes(`成果验收项目-${stamp}`) &&
      firstCardText.includes('手动创建') &&
      firstCardText.includes('v5 · 5 个版本'),
    firstCardText,
  )
  const tabCountText = await page.getByRole('tab', { name: /成果/ }).innerText()
  check('tab_count_tracks_real_artifacts', tabCountText.includes('3'), tabCountText)

  const searchInput = page.getByRole('searchbox', { name: '搜索成果' })
  await searchInput.fill(`运营复盘-${stamp}`)
  await waitForCardCount(page, 1)
  check(
    'search_filters_by_name_or_content',
    (await page.locator('[data-artifact-id]').innerText()).includes(`运营复盘-${stamp}`),
    await page.locator('[data-artifact-id]').innerText(),
  )
  await searchInput.fill('')
  await waitForCardCount(page, 3)

  const projectSelect = page.getByRole('combobox', { name: '按项目筛选成果' })
  await projectSelect.selectOption(projectId)
  await waitForCardCount(page, 1)
  check(
    'project_filter_limits_results',
    (await page.locator('[data-artifact-id]').innerText()).includes(FIRST_NAME_NORMALIZED),
    await page.locator('[data-artifact-id]').innerText(),
  )
  await projectSelect.selectOption('all')
  await waitForCardCount(page, 3)

  // Delete target with source todo + notification cascade.
  await page.getByRole('button', { name: new RegExp(`预览成果.*${deleteName}`) }).click()
  const deletePreview = page.getByRole('dialog', { name: deleteName })
  await deletePreview.waitFor()
  await deletePreview.getByRole('button', { name: '删除', exact: true }).click()
  const deleteConfirm = page.getByRole('dialog', { name: `删除成果「${deleteName}」？` })
  await deleteConfirm.waitFor()
  await deleteConfirm.getByRole('button', { name: '删除成果', exact: true }).click()
  await waitForCardCount(page, 2)
  check(
    'delete_removes_card',
    (await page.getByRole('button', { name: new RegExp(`预览成果.*${deleteName}`) }).count()) === 0,
    await page.locator('[data-artifact-list], [data-artifact-id]').allInnerTexts(),
  )

  const deletedGet = await apiCall(`/v1/artifacts/${deleteArtifactId}`)
  const deletedVersions = await adminPool.query(
    `SELECT count(*)::int AS count FROM artifact_versions WHERE artifact_id = $1`,
    [deleteArtifactId],
  )
  const deletedNotifications = await adminPool.query(
    `SELECT count(*)::int AS count FROM notifications WHERE id = $1`,
    [notificationId],
  )
  const keptTodo = await apiCall(`/v1/todos/${todoId}`)
  check(
    'delete_cascade_removes_versions_and_notifications',
    deletedGet.status === 404 &&
      deletedVersions.rows[0].count === 0 &&
      deletedNotifications.rows[0].count === 0,
    `artifact=${deletedGet.status} versions=${deletedVersions.rows[0].count} notifications=${deletedNotifications.rows[0].count}`,
  )
  check(
    'delete_keeps_source_todo',
    keptTodo.status === 200 && keptTodo.json.id === todoId,
    `${keptTodo.status} ${keptTodo.text.slice(0, 160)}`,
  )

  // Persistence after reload.
  await page.reload({ waitUntil: 'domcontentloaded' })
  await waitForCardCount(page, 2)
  await page.getByRole('button', { name: new RegExp(`预览成果.*${FIRST_NAME_NORMALIZED}`) }).click()
  const persistedPreview = page.getByRole('dialog', { name: FIRST_NAME_NORMALIZED })
  await persistedPreview
    .locator('pre')
    .filter({ hasText: '已完成真实成果版本恢复与下载验收' })
    .waitFor()
  const persistedMore = await openArtifactMore(persistedPreview)
  check(
    'persisted_after_reload',
    (await persistedMore.getByRole('menuitem', { name: '版本历史（5）' }).count()) === 1,
    await persistedPreview.innerText(),
  )
  await page.keyboard.press('Escape')
  await persistedPreview.getByRole('button', { name: '关闭弹窗' }).click()

  // Production screenshots: list light/dark 1440 + 390.
  await setViewport(1440, 900, 'light')
  await shot('production_artifacts_list_1440_light')
  await setViewport(1440, 900, 'dark')
  await shot('production_artifacts_list_1440_dark')
  await setViewport(390, 844, 'light')
  await shot('production_artifacts_list_390_light')
  await setViewport(390, 844, 'dark')
  await shot('production_artifacts_list_390_dark')

  // Preview screenshots at 1440 light/dark and 390 light/dark.
  await setViewport(1440, 900, 'light')
  await page.getByRole('button', { name: new RegExp(`预览成果.*${FIRST_NAME_NORMALIZED}`) }).click()
  const previewForShots = page.getByRole('dialog', { name: FIRST_NAME_NORMALIZED })
  await previewForShots.waitFor()
  await shot('production_artifacts_preview_1440_light')
  await setTheme('dark')
  await shot('production_artifacts_preview_1440_dark')
  await setViewport(390, 844, 'light')
  await shot('production_artifacts_preview_390_light')
  await setViewport(390, 844, 'dark')
  await shot('production_artifacts_preview_390_dark')
  await setViewport(390, 844, 'light')
  const mobileFooterBoxes = await previewForShots
    .locator('footer button:not([role="menuitem"])')
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect()
        return {
          text: (node.textContent ?? '').trim(),
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
        }
      }),
    )
  check(
    'mobile_preview_footer_single_row',
    mobileFooterBoxes.length === 4 &&
      Math.max(...mobileFooterBoxes.map((box) => box.top)) -
        Math.min(...mobileFooterBoxes.map((box) => box.top)) <=
        1 &&
      mobileFooterBoxes.every((box) => box.left >= 0 && box.right <= 390),
    JSON.stringify(mobileFooterBoxes),
  )
  const mobileMore = await openArtifactMore(previewForShots)
  await shot('production_artifacts_more_menu_390_light')
  const mobileMenuBox = await mobileMore.boundingBox()
  check(
    'mobile_more_menu_within_viewport',
    Boolean(mobileMenuBox) &&
      mobileMenuBox.x >= 0 &&
      mobileMenuBox.y >= 0 &&
      mobileMenuBox.x + mobileMenuBox.width <= 390 &&
      mobileMenuBox.y + mobileMenuBox.height <= 844,
    JSON.stringify(mobileMenuBox),
  )
  await page.keyboard.press('Escape')
  await previewForShots.getByRole('button', { name: '关闭弹窗' }).click()

  // Editor dialog screenshot at 1440 light.
  await setViewport(1440, 900, 'light')
  await page.getByRole('button', { name: '新建成果' }).first().click()
  const editorShotDialog = page.getByRole('dialog', { name: '新建成果' })
  await editorShotDialog.waitFor()
  await shot('production_artifacts_editor_1440_light')
  await editorShotDialog.getByRole('button', { name: '关闭弹窗' }).click()

  // History dialog screenshot at 1440 light.
  await page.getByRole('button', { name: new RegExp(`预览成果.*${FIRST_NAME_NORMALIZED}`) }).click()
  const previewForHistory = page.getByRole('dialog', { name: FIRST_NAME_NORMALIZED })
  const moreForHistory = await openArtifactMore(previewForHistory)
  await moreForHistory.getByRole('menuitem', { name: '版本历史（5）' }).click()
  const historyShotDialog = page.getByRole('dialog', {
    name: `历史版本 · ${FIRST_NAME_NORMALIZED}`,
  })
  await historyShotDialog.waitFor()
  await shot('production_artifacts_history_1440_light')
  await historyShotDialog.getByRole('button', { name: '返回预览' }).click()
  await previewForHistory.getByRole('button', { name: '关闭弹窗' }).click()

  // Prototype reference screenshots (only when the local prototype reference is available).
  const hasPrototype = existsSync(PROTOTYPE)
  results.prototype_skipped = !hasPrototype
  if (!hasPrototype) {
    results.visual_comparison.push({
      item: 'prototype_artifacts',
      status: 'skipped_in_ci',
      detail:
        '高保真原型文件不在当前环境，功能与生产截图断言照常执行；原型视觉对照基线由本地完整运行归档。',
    })
  } else
    try {
      const proto = await context.newPage()
      await proto.setViewportSize({ width: 1440, height: 900 })
      await proto.goto(pathToFileURL(PROTOTYPE).href, { waitUntil: 'load' })
      await proto.waitForTimeout(600)
      await proto.locator('[data-nav="workspace"]').first().click()
      await proto.waitForTimeout(350)
      await proto.locator('[data-workspace-tab="artifacts"]').first().click()
      await proto.waitForTimeout(450)
      await proto.screenshot({ path: `${PROTO_OUT}/prototype_artifacts_list_1440_light.png` })
      results.screenshots.push('prototype_artifacts_list_1440_light.png')
      await proto.evaluate(() => document.body.classList.add('dark'))
      await proto.waitForTimeout(260)
      await proto.screenshot({ path: `${PROTO_OUT}/prototype_artifacts_list_1440_dark.png` })
      results.screenshots.push('prototype_artifacts_list_1440_dark.png')
      await proto.evaluate(() => document.body.classList.remove('dark'))
      const firstArtifactOpen = proto.locator('[data-artifact-open]').first()
      if ((await firstArtifactOpen.count()) > 0) {
        await firstArtifactOpen.click()
        await proto.waitForTimeout(350)
        await proto.screenshot({ path: `${PROTO_OUT}/prototype_artifacts_preview_1440_light.png` })
        results.screenshots.push('prototype_artifacts_preview_1440_light.png')
      }
      const protoMobile = await context.newPage()
      await protoMobile.setViewportSize({ width: 390, height: 844 })
      await protoMobile.goto(pathToFileURL(PROTOTYPE).href, { waitUntil: 'load' })
      await protoMobile.waitForTimeout(600)
      await protoMobile.evaluate(() => {
        document.querySelector('[data-nav="workspace"]')?.click()
        setTimeout(() => document.querySelector('[data-workspace-tab="artifacts"]')?.click(), 120)
      })
      await protoMobile.waitForTimeout(450)
      await protoMobile.screenshot({ path: `${PROTO_OUT}/prototype_artifacts_list_390_light.png` })
      results.screenshots.push('prototype_artifacts_list_390_light.png')
      await protoMobile.close()
      await proto.close()
    } catch (error) {
      results.visual_comparison.push({
        item: 'prototype_artifacts',
        status: 'capture_failed',
        detail: String(error).slice(0, 240),
      })
    }

  results.visual_comparison.push(
    {
      item: 'V-ART-01',
      production: 'production_artifacts_list_1440_light.png',
      prototype: 'prototype_artifacts_list_1440_light.png',
      status: 'difference_logged',
      detail:
        '生产成果列表使用真实 PostgreSQL 数据、服务端搜索/项目筛选、真实数量页签与服务端版本数；原型为本地演示种子数据。卡片结构、图标、项目/来源/更新时间、摘要与版本信息保持一致；原型历史版本数量口径为旧版本条数，生产按真实版本总数展示并附「当前版本」标识。',
    },
    {
      item: 'V-ART-02',
      production: 'production_artifacts_preview_1440_light.png',
      prototype: 'prototype_artifacts_preview_1440_light.png',
      status: 'difference_logged',
      detail:
        '生产预览保留原型大弹窗、元数据胶囊、Markdown 等宽预览与「删除 / 编辑 / 更多 / 下载 .md」底部操作顺序，移动端保持单行；「更多」菜单向上展开、右对齐且位于视口内，内含真实版本历史入口；另外增加 AI 生成内容隐式标识提示以对应下载文件元数据；来源对象可回跳真实对话/待办/定时任务。',
    },
    {
      item: 'V-ART-03',
      production: 'production_artifacts_history_1440_light.png',
      prototype: 'prototype_artifacts_list_1440_light.png',
      status: 'difference_logged',
      detail:
        '历史版本弹窗沿用原型列表卡、版本胶囊、时间与恢复操作；生产显示服务端 content_chars 与摘要，并标记当前版本不可恢复。原型展示旧版本数量，生产展示真实来源（创建/编辑/恢复）与当前版本状态；恢复语义由后端先补存当前内容再生成新 revision。',
    },
    {
      item: 'V-ART-04',
      production: 'production_artifacts_editor_1440_light.png',
      prototype: 'prototype_artifacts_list_1440_light.png',
      status: 'difference_logged',
      detail:
        '编辑器保留原型名称、项目与 Markdown 文本域，增加字符计数、服务端名称规范提示与 If-Match 版本冲突恢复入口（加载最新内容）。原型本地直接保存；生产显示真实乐观锁冲突提示并保留明确恢复路径。',
    },
    {
      item: 'V-ART-05',
      production: 'production_artifacts_list_390_light.png',
      prototype: 'prototype_artifacts_list_390_light.png',
      status: 'difference_logged',
      detail:
        '390 移动端生产列表单列卡片，弹窗转换为底部抽屉；暗色使用应用主题令牌。原型 390 参考用于核对卡片层叠与留白。',
    },
    {
      item: 'V-ART-06',
      production: 'production_artifacts_empty_1440_light.png',
      prototype: 'prototype_artifacts_list_1440_light.png',
      status: 'difference_logged',
      detail:
        '生产空态仅展示当前账号真实空数据与「新建成果」「去对话生成」入口，不预置演示成果；原型初始工作区含演示种子数据，因此不存在可对照的初始空态图。',
    },
  )

  results.completed_at = new Date().toISOString()
  results.console_errors = results.console_errors.filter(
    (text) => !/Failed to load resource.*status of (?!2..)/.test(text),
  )
  const visualCount = results.screenshots.length
  check(
    'visual_evidence_saved',
    visualCount >= (hasPrototype ? 14 : 13),
    `screenshots=${visualCount}`,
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
  console.log('Artifacts E2E PASSED', Object.keys(results.checks).length, 'checks')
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
  if (adminPool) await adminPool.end().catch(() => undefined)
  await redis.quit().catch(() => undefined)
}
