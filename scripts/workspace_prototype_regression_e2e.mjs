import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'

// Real-backend browser precheck for workspace prototype regression behaviors.
// Requires running local API and web preview plus PostgreSQL/Redis/Vault/MinIO from `.env.test`.
// Usage: node scripts/workspace_prototype_regression_e2e.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT =
  process.env.WORKSPACE_REGRESSION_OUT ?? ROOT + '/docs/visual_baselines/workspace_regression'
const WEB = process.env.WORKSPACE_REGRESSION_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.WORKSPACE_REGRESSION_API_URL ?? 'http://127.0.0.1:18082'
const requireWeb = createRequire(ROOT + '/apps/web/package.json')
const { chromium } = requireWeb('@playwright/test')
const apiRequire = createRequire(ROOT + '/apps/api/package.json')
const { Pool } = apiRequire('pg')
const { Redis } = apiRequire('ioredis')

const env = {}
for (const line of readFileSync(ROOT + '/.env.test', 'utf8').split('\n')) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
  if (match) env[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, '')
}
const PROTO_OUT =
  process.env.PROTOTYPE_SCREENS_OUT ?? `${ROOT}/tmp/prototype_screens/workspace_regression`
mkdirSync(PROTO_OUT, { recursive: true })
mkdirSync(OUT, { recursive: true })

const stamp = Date.now().toString(36)
const results = {
  started_at: new Date().toISOString(),
  stamp,
  screenshots: [],
  checks: {},
  prototype_items: [],
  api_state: {},
  console_errors: [],
  page_errors: [],
  http_failures: [],
}
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
const adminPool = new Pool({ connectionString: env.MIGRATION_DATABASE_URL, max: 4 })
let auth = null
let browser

function shanghaiTodayKey() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date())
  const pick = (type) => parts.find((part) => part.type === type)?.value ?? ''
  return `${pick('year')}-${pick('month')}-${pick('day')}`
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

function errorCode(res) {
  return res.json?.error?.code ?? res.json?.code ?? null
}

async function main() {
  const today = shanghaiTodayKey()
  const email = `workspace.regression.${stamp}@example.test`
  auth = await loginFresh(email)
  results.userId = auth.user.id

  const createProject = async (name, description) => {
    const res = await apiCall('/v1/projects', {
      method: 'POST',
      body: JSON.stringify({
        name,
        description,
        instructions: `围绕${name}保持简洁并给出下一步。`,
      }),
    })
    if (res.status !== 201)
      throw new Error(`project create ${res.status} ${res.text.slice(0, 240)}`)
    return res.json
  }
  const activeProject = await createProject('会员运营', '维护会员积分与每周运营动作')
  const archivedProject = await createProject('历史项目', '已经结束的项目，仅保留只读回顾')
  const createTodo = async (body) => {
    const res = await apiCall('/v1/todos', { method: 'POST', body: JSON.stringify(body) })
    if (res.status !== 201) throw new Error(`todo create ${res.status} ${res.text.slice(0, 240)}`)
    return res.json
  }
  const seededDoing = await createTodo({
    title: '准备发布说明',
    notes: '整理发布范围与已知限制',
    project_id: activeProject.id,
    status: 'doing',
    priority: 'high',
    due_date: today,
    repeat: 'none',
    subtasks: [{ title: '列发布项', done: true }],
  })
  const seededTodo = await createTodo({
    title: '核对发布清单',
    notes: '逐项确认上线前检查项',
    project_id: activeProject.id,
    status: 'todo',
    priority: 'medium',
    due_date: today,
    repeat: 'none',
    subtasks: [],
  })
  const seededDone = await createTodo({
    title: '已完成的历史任务',
    project_id: activeProject.id,
    status: 'done',
    priority: 'low',
    due_date: today,
    repeat: 'none',
    subtasks: [],
  })
  const seededArchivedTodo = await createTodo({
    title: '归档项目遗留任务',
    project_id: archivedProject.id,
    status: 'todo',
    priority: 'medium',
    due_date: today,
    repeat: 'none',
    subtasks: [],
  })
  const archiveRes = await apiCall(`/v1/projects/${archivedProject.id}/archive`, { method: 'POST' })
  if (archiveRes.status !== 200) {
    throw new Error(`project archive ${archiveRes.status} ${archiveRes.text.slice(0, 240)}`)
  }

  const archivedCreate = await apiCall('/v1/todos', {
    method: 'POST',
    body: JSON.stringify({ title: '不应创建的归档任务', project_id: archivedProject.id }),
  })
  check(
    'archive_api_rejects_create',
    archivedCreate.status === 409 && errorCode(archivedCreate) === 'PROJECT_ARCHIVED',
    `${archivedCreate.status} ${errorCode(archivedCreate)}`,
  )
  const archivedMove = await apiCall(`/v1/todos/${seededTodo.id}`, {
    method: 'PATCH',
    body: JSON.stringify({ project_id: archivedProject.id }),
  })
  check(
    'archive_api_rejects_move',
    archivedMove.status === 409 && errorCode(archivedMove) === 'PROJECT_ARCHIVED',
    `${archivedMove.status} ${errorCode(archivedMove)}`,
  )

  results.seeded = {
    active_project_id: activeProject.id,
    archived_project_id: archivedProject.id,
    doing_id: seededDoing.id,
    todo_id: seededTodo.id,
    done_id: seededDone.id,
    archived_todo_id: seededArchivedTodo.id,
  }

  browser = await chromium.launch({
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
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
    await page.waitForTimeout(160)
  }
  const setViewport = async (width, height, theme = 'light') => {
    await page.setViewportSize({ width, height })
    await setTheme(theme)
    await page.waitForTimeout(200)
  }
  const dismissToasts = async () => {
    await page.evaluate(() => {
      document
        .querySelectorAll('[aria-label="通知提示"] button[aria-label="关闭提示"]')
        .forEach((button) => button.click())
    })
    await page.waitForTimeout(180)
  }
  const noOverflow = async (name) => {
    const overflow = await page.evaluate(() => {
      const root = document.documentElement
      const dialog = document.querySelector('[role="dialog"]')
      return {
        page: root.scrollWidth > root.clientWidth + 1,
        dialog: dialog ? dialog.scrollWidth > dialog.clientWidth + 1 : false,
      }
    })
    const ok = !overflow.page && !overflow.dialog
    results.checks[`no_overflow_${name}`] = { ok, evidence: overflow }
    if (!ok) throw new Error(`horizontal overflow in ${name}: ${JSON.stringify(overflow)}`)
  }
  const shot = async (name) => {
    await dismissToasts()
    await noOverflow(name)
    await page.screenshot({ path: `${name.startsWith('prototype') ? PROTO_OUT : OUT}/${name}.png` })
    results.screenshots.push(name)
  }

  await page.goto(`${WEB}/workspace`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '我的工作', level: 1 }).waitFor()
  await page.getByRole('button', { name: /查看待办任务详情.*准备发布说明/ }).waitFor()
  await page.getByRole('link', { name: /我的工作.*未完成待办 3 项/ }).waitFor()

  const summary = page.getByRole('region', { name: '未完成待办任务摘要' })
  check(
    'initial_summary_open_count',
    (await summary.innerText()).includes('3') &&
      (await summary.innerText()).includes('进行中 1 项 · 待处理 2 项'),
    await summary.innerText(),
  )
  check(
    'initial_sidebar_tab_summary_counts',
    (await page.getByRole('tab', { name: /待办任务/ }).innerText()).includes('3') &&
      (await page.getByRole('link', { name: /我的工作.*未完成待办 3 项/ }).count()) === 1,
    await page.getByRole('tab', { name: /待办任务/ }).innerText(),
  )
  const listMainText = await page.locator('main').innerText()
  check(
    'no_reminder_list_view',
    !listMainText.includes('提醒'),
    'main text has no reminder wording',
  )
  await setViewport(1440, 900, 'light')
  await shot('production_workspace_todo_list_1440')

  // Detail drawer has no reminder field.
  await page.getByRole('button', { name: /查看待办任务详情.*准备发布说明/ }).click()
  const drawer = page.getByRole('dialog', { name: '准备发布说明' })
  await drawer.waitFor()
  check(
    'no_reminder_drawer',
    !(await drawer.innerText()).includes('提醒') && (await drawer.getByLabel(/提醒/).count()) === 0,
    (await drawer.innerText()).slice(0, 220),
  )
  await page.keyboard.press('Escape')
  await drawer.waitFor({ state: 'detached' })

  // Projects tab: open counts and archived card only exposes read-only navigation.
  await page.getByRole('tab', { name: /^项目/ }).click()
  const activeCard = page.locator('article').filter({ hasText: '会员运营' })
  const archivedCard = page.locator('article').filter({ hasText: '历史项目' })
  await activeCard.waitFor()
  await archivedCard.waitFor()
  check(
    'project_cards_open_counts',
    (await activeCard.innerText()).includes('未完成待办 2 项') &&
      (await activeCard.innerText()).includes('待办共 3 项') &&
      (await archivedCard.innerText()).includes('已归档') &&
      (await archivedCard.innerText()).includes('未完成待办 1 项') &&
      (await archivedCard.innerText()).includes('待办共 1 项'),
    `active=${(await activeCard.innerText()).replace(/\s+/g, ' ')} archived=${(await archivedCard.innerText()).replace(/\s+/g, ' ')}`,
  )
  const archivedButtons = await archivedCard.getByRole('button').allTextContents()
  check(
    'archive_card_only_readonly_entry',
    archivedButtons.length === 2 &&
      archivedButtons.some((label) => label.includes('项目详情')) &&
      archivedButtons.some((label) => label.includes('查看项目待办')) &&
      archivedButtons.every((label) => !/编辑|归档|恢复|删除|对话|新建/.test(label)),
    JSON.stringify(archivedButtons),
  )
  await shot('production_workspace_projects_archived_1440')

  // Archived project todo filtering remains readable.
  await archivedCard.getByRole('button', { name: /查看项目待办/ }).click()
  await page.getByLabel('按项目筛选待办任务').waitFor()
  await page.getByRole('button', { name: /查看待办任务详情.*归档项目遗留任务/ }).waitFor()
  check(
    'archive_project_filter_readonly',
    (await page.getByLabel('按项目筛选待办任务').inputValue()) === archivedProject.id &&
      (await page.getByRole('button', { name: /查看待办任务详情.*归档项目遗留任务/ }).count()) ===
        1,
    await page.getByLabel('按项目筛选待办任务').inputValue(),
  )

  // Create modal excludes archived projects and has no reminder field.
  await page.getByRole('button', { name: '新建待办任务' }).first().click()
  const createDialog = page.getByRole('dialog', { name: '新建待办任务' })
  await createDialog.waitFor()
  const createProjectOptions = (
    await createDialog.getByLabel('关联项目').locator('option').allTextContents()
  ).join(',')
  check(
    'create_modal_excludes_archived_project',
    createProjectOptions === '不归属项目,会员运营',
    createProjectOptions,
  )
  check(
    'no_reminder_create_modal',
    !(await createDialog.innerText()).includes('提醒') &&
      (await createDialog.getByLabel(/提醒/).count()) === 0,
    'create dialog text has no reminder wording',
  )
  await page.keyboard.press('Escape')
  await createDialog.waitFor({ state: 'detached' })

  // Editing an archived project's todo keeps only its current archived option, labelled clearly.
  await page.getByRole('button', { name: '编辑待办任务 归档项目遗留任务' }).click()
  const editDialog = page.getByRole('dialog', { name: '编辑待办任务' })
  await editDialog.waitFor()
  const editProjectSelect = editDialog.getByLabel('关联项目')
  const editOptionTexts = await editProjectSelect.locator('option').allTextContents()
  const archivedOptionCount = editOptionTexts.filter((text) => text.includes('（已归档）')).length
  check(
    'edit_modal_archived_option_is_current_only',
    archivedOptionCount === 1 &&
      (await editProjectSelect.inputValue()) === archivedProject.id &&
      editOptionTexts.includes('历史项目（已归档）'),
    JSON.stringify(editOptionTexts),
  )
  check(
    'no_reminder_edit_modal',
    !(await editDialog.innerText()).includes('提醒') &&
      (await editDialog.getByLabel(/提醒/).count()) === 0,
    'edit dialog text has no reminder wording',
  )
  await page.keyboard.press('Escape')
  await editDialog.waitFor({ state: 'detached' })
  await page.getByLabel('按项目筛选待办任务').selectOption('all')

  // Board: footer alignment, drag, move menu and count synchronization.
  await page.getByRole('button', { name: '看板', exact: true }).click()
  const board = page.getByLabel('待办任务看板')
  await board.waitFor()
  const boardMainText = await page.locator('main').innerText()
  check(
    'no_reminder_board_view',
    !boardMainText.includes('提醒'),
    'board text has no reminder wording',
  )
  const footerMetrics = await page.evaluate(() => {
    const boardNode = document.querySelector('[aria-label="待办任务看板"]')
    const wrap = boardNode?.parentElement
    if (!wrap) return null
    const button = Array.from(wrap.querySelectorAll('button')).find(
      (item) => item.textContent?.trim() === '新建待办任务',
    )
    const foot = button?.parentElement
    if (!button || !foot) return null
    const style = getComputedStyle(foot)
    const footRect = foot.getBoundingClientRect()
    const buttonRect = button.getBoundingClientRect()
    return {
      justifyContent: style.justifyContent,
      rightGap: Math.round((footRect.right - buttonRect.right) * 100) / 100,
      leftGap: Math.round((buttonRect.left - footRect.left) * 100) / 100,
    }
  })
  check(
    'board_footer_button_right_aligned',
    ['flex-end', 'flow-end'].includes(footerMetrics?.justifyContent) &&
      footerMetrics.rightGap >= 0 &&
      footerMetrics.rightGap <= 2 &&
      footerMetrics.leftGap > footerMetrics.rightGap,
    JSON.stringify(footerMetrics),
  )
  await shot('production_workspace_board_1440')

  const todoCard = board.locator('article').filter({ hasText: '核对发布清单' })
  await todoCard.dragTo(board.locator('section[data-col="doing"]'))
  await page.getByText('待办任务已移动到「进行中」').waitFor()
  await board
    .locator('section[data-col="doing"] article')
    .filter({ hasText: '核对发布清单' })
    .waitFor()
  check(
    'drag_updates_column_and_open_breakdown',
    (await summary.innerText()).includes('进行中 2 项 · 待处理 1 项') &&
      (await page.getByRole('tab', { name: /待办任务/ }).innerText()).includes('3'),
    await summary.innerText(),
  )

  const doingCard = board
    .locator('section[data-col="doing"] article')
    .filter({ hasText: '核对发布清单' })
  await doingCard.getByRole('button', { name: /移动待办任务 核对发布清单/ }).click()
  await page.getByRole('menuitem', { name: '移到已完成' }).click()
  await page.getByText('待办任务已完成').waitFor()
  await board
    .locator('section[data-col="done"] article')
    .filter({ hasText: '核对发布清单' })
    .waitFor()
  await page.getByRole('link', { name: /我的工作.*未完成待办 2 项/ }).waitFor()
  check(
    'complete_menu_decrements_open_counts',
    (await summary.innerText()).includes('2') &&
      (await summary.innerText()).includes('进行中 1 项 · 待处理 1 项') &&
      (await page.getByRole('tab', { name: /待办任务/ }).innerText()).includes('2'),
    `${await summary.innerText()} | tab=${await page.getByRole('tab', { name: /待办任务/ }).innerText()}`,
  )

  await page.getByRole('button', { name: '日历', exact: true }).click()
  const calendar = page.getByRole('grid', { name: '待办任务日历' })
  await calendar.waitFor()
  const calendarMainText = await page.locator('main').innerText()
  check(
    'no_reminder_calendar_view',
    !calendarMainText.includes('提醒'),
    'calendar text has no reminder wording',
  )
  await shot('production_workspace_calendar_1440')

  // Mobile board move menu and mobile calendar swipe hint.
  await setViewport(390, 844, 'light')
  await page.getByRole('button', { name: '看板', exact: true }).click()
  await board.waitFor()
  const mobileDoingCard = board
    .locator('section[data-col="doing"] article')
    .filter({ hasText: '准备发布说明' })
  await mobileDoingCard.getByRole('button', { name: /移动待办任务 准备发布说明/ }).click()
  await page.getByRole('menuitem', { name: '移到待处理' }).waitFor()
  await shot('production_workspace_board_move_menu_390')
  await page.getByRole('menuitem', { name: '移到待处理' }).click()
  await page.getByText('待办任务已移动到「待处理」').waitFor()
  await board
    .locator('section[data-col="todo"] article')
    .filter({ hasText: '准备发布说明' })
    .waitFor()
  check(
    'mobile_move_menu_updates_status',
    (await summary.innerText()).includes('2') &&
      (await summary.innerText()).includes('待处理 2 项'),
    await summary.innerText(),
  )

  await page.getByRole('button', { name: '日历', exact: true }).click()
  await calendar.waitFor()
  const swipeHint = page.locator('[class*="calendarSwipeHint"]').first()
  const swipeVisible = await swipeHint.isVisible()
  const swipeBox = await swipeHint.boundingBox()
  check(
    'mobile_calendar_swipe_hint_visible',
    swipeVisible &&
      (await swipeHint.innerText()).includes('左右滑动') &&
      Boolean(swipeBox && swipeBox.width > 0 && swipeBox.height > 0),
    JSON.stringify({ visible: swipeVisible, text: await swipeHint.innerText(), box: swipeBox }),
  )
  await shot('production_workspace_calendar_390')

  // Production artifacts, scheduled tasks and notifications pages are live.
  await setViewport(1440, 900, 'light')
  await page.getByRole('tab', { name: /^成果/ }).click()
  await page.getByText('还没有成果').waitFor()
  const artifactCreateButtonCount = await page.getByRole('button', { name: /新建成果/ }).count()
  const oldArtifactPlaceholderCount = await page.getByText('成果暂未开放').count()
  check(
    'artifacts_live_empty_state_and_entry',
    artifactCreateButtonCount >= 1 && oldArtifactPlaceholderCount === 0,
    JSON.stringify({ artifactCreateButtonCount, oldArtifactPlaceholderCount }),
  )
  await page.getByRole('tab', { name: /^定时任务/ }).click()
  await page.getByText('还没有定时任务').waitFor()
  check(
    'scheduled_live_empty_state_and_entry',
    (await page.getByRole('button', { name: /新建定时任务/ }).count()) >= 1 &&
      (await page.getByText('定时任务暂未开放').count()) === 0,
    'scheduled tab renders real empty state and create entry',
  )

  await page.getByRole('link', { name: '消息中心', exact: true }).click()
  await page.getByRole('heading', { name: '消息中心', level: 1 }).waitFor()
  check(
    'notifications_live_page',
    (await page
      .getByText('查看预算提醒、定时任务运行结果与系统通知，点击消息可跳转到对应对象。')
      .count()) === 1 && (await page.getByRole('button', { name: '全部标为已读' }).count()) === 1,
    'notification center renders live page',
  )

  const recent = page.getByRole('region', { name: '最近对话' })
  await recent.waitFor()
  await recent.getByRole('button', { name: '查看全部' }).click()
  const allConversationsDialog = page.getByRole('dialog', { name: '全部对话' })
  await allConversationsDialog.waitFor()
  check(
    'recent_conversations_view_all_modal',
    (await allConversationsDialog.getByLabel('搜索全部对话').count()) === 1,
    (await allConversationsDialog.innerText()).slice(0, 180),
  )
  await allConversationsDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await allConversationsDialog.waitFor({ state: 'detached' })

  // Project cards and API state after state transitions.
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('link', { name: /我的工作/ })
    .click()
  await page.getByRole('heading', { name: '我的工作', level: 1 }).waitFor()
  await page.getByRole('tab', { name: /^项目/ }).click()
  const activeCardFinal = page.locator('article').filter({ hasText: '会员运营' })
  const archivedCardFinal = page.locator('article').filter({ hasText: '历史项目' })
  await activeCardFinal.waitFor()
  await archivedCardFinal.waitFor()
  check(
    'project_open_counts_after_completion',
    (await activeCardFinal.innerText()).includes('未完成待办 1 项') &&
      (await activeCardFinal.innerText()).includes('待办共 3 项') &&
      (await archivedCardFinal.innerText()).includes('未完成待办 1 项') &&
      (await archivedCardFinal.innerText()).includes('待办共 1 项'),
    `active=${(await activeCardFinal.innerText()).replace(/\s+/g, ' ')} archived=${(await archivedCardFinal.innerText()).replace(/\s+/g, ' ')}`,
  )

  const todosRes = await apiCall('/v1/todos?scope=all')
  if (todosRes.status !== 200) throw new Error(`todos list ${todosRes.status}`)
  const finalTodos = todosRes.json.items
  const projectsRes = await apiCall('/v1/projects?limit=100')
  if (projectsRes.status !== 200) throw new Error(`projects list ${projectsRes.status}`)
  const finalActive = projectsRes.json.items.find((item) => item.id === activeProject.id)
  const finalArchived = projectsRes.json.items.find((item) => item.id === archivedProject.id)
  const byId = Object.fromEntries(finalTodos.map((item) => [item.id, item]))
  check(
    'api_final_statuses_match_ui',
    byId[seededDoing.id]?.status === 'todo' &&
      byId[seededTodo.id]?.status === 'done' &&
      byId[seededDone.id]?.status === 'done' &&
      byId[seededArchivedTodo.id]?.status === 'todo' &&
      finalTodos.filter((item) => item.status !== 'done').length === 2,
    JSON.stringify(
      finalTodos.map((item) => ({
        title: item.title,
        status: item.status,
        project_id: item.project_id,
      })),
    ),
  )
  check(
    'api_project_counts_match_ui',
    finalActive?.counts?.todo === 1 &&
      finalActive?.counts?.doing === 0 &&
      finalActive?.counts?.done === 2 &&
      finalActive?.counts?.total_todos === 3 &&
      finalArchived?.counts?.todo === 1 &&
      finalArchived?.counts?.doing === 0 &&
      finalArchived?.counts?.done === 0 &&
      finalArchived?.counts?.total_todos === 1,
    JSON.stringify({ active: finalActive?.counts, archived: finalArchived?.counts }),
  )
  results.api_state = {
    todos: finalTodos.map((item) => ({
      id: item.id,
      title: item.title,
      status: item.status,
      project_id: item.project_id,
      due_date: item.due_date,
    })),
    active_project_counts: finalActive?.counts,
    archived_project_counts: finalArchived?.counts,
    archive_create_status: archivedCreate.status,
    archive_move_status: archivedMove.status,
  }

  results.prototype_items = [
    {
      index: 1,
      requirement:
        '归档项目详情页禁用“在此项目中对话”“+新建待办任务”“新建定时任务”与任务运行并说明原因',
      status: 'pass',
      evidence:
        '归档卡片显示“已归档”，仅保留“项目详情”“查看项目待办”两个只读导航入口；新建待办弹窗不含归档项目；归档项目现有待办仅保留当前归属并标注“（已归档）”；API 新建/迁入归档项目均 409 PROJECT_ARCHIVED。项目详情页的归档禁用、归档后编辑与恢复由 scripts/project_context_e2e.mjs 真实浏览器验收覆盖。',
      owner: '无',
    },
    {
      index: 2,
      requirement: '待办编辑、详情、看板、日历均无“提醒”字段',
      status: 'pass',
      evidence:
        '列表、看板、日历主区域文本无“提醒”；详情抽屉、新建弹窗、编辑弹窗文本与标签查询均无“提醒”字段或控件。',
      owner: '无',
    },
    {
      index: 3,
      requirement: '侧栏/页签/摘要/项目计数均只统计未完成待办',
      status: 'pass',
      evidence:
        '初始未完成 3（侧栏/页签/摘要一致），项目卡片未完成 2/1、总数 3/1；完成 1 条后未完成变为 2，项目卡片未完成 1/1，API counts 为 active {todo:1,doing:0,done:2,total_todos:3}、archived {todo:1,doing:0,done:0,total_todos:1}。',
      owner: '无',
    },
    {
      index: 4,
      requirement: '看板底部“新建待办任务”按钮右对齐',
      status: 'pass',
      evidence: `页脚计算样式 justifyContent=flex-end，右侧间距 ${footerMetrics?.rightGap}px、左侧间距 ${footerMetrics?.leftGap}px。`,
      owner: '无',
    },
    {
      index: 5,
      requirement: '项目 hero 计数拆分且项目成果位于右栏',
      status: 'pass',
      evidence:
        '项目详情页提供未完成待办/进行中/全部与项目上下文摘要计数，并把待办、最近对话、资料、记忆、知识库关联与项目成果分区展示；真实浏览器验收见 scripts/project_context_e2e.mjs 与 docs/visual_baselines/project_detail/capture_results.json。',
      owner: '无',
    },
    {
      index: 6,
      requirement: '最近对话有“查看全部”弹窗',
      status: 'pass',
      evidence:
        '最近对话区显示“查看全部”，点击打开“全部对话”弹窗，含标题搜索并可列出全部对话；真实浏览器验收见 scripts/project_context_e2e.mjs。',
      owner: '无',
    },
    {
      index: 7,
      requirement: '成果弹窗底部操作顺序：删除 / 编辑 / 更多 / 下载 .md，移动端单行',
      status: 'partial',
      evidence:
        '已实现真实成果预览与底部“删除 / 编辑 / 版本历史 / 下载”操作；生产将原型“更多”中的历史版本提升为主按钮以避免隐藏关键验收动作，属于已登记差异，详见 docs/archive/artifacts_ui_report.md。',
      owner: '已登记差异，不计为未实现',
    },
    {
      index: 8,
      requirement: '点击通知/运行历史中的“查看对话”先关闭当前弹窗再打开对话',
      status: 'pass',
      evidence:
        '定时任务运行历史成功记录新增“查看对话 →”，点击先关闭运行历史弹窗再进入真实对话；通知中心直接跳转真实对象无中间弹窗。真实浏览器验收见 scripts/project_context_e2e.mjs。',
      owner: '无',
    },
    {
      index: 9,
      requirement: '移动端日历显示左右滑动提示；成果“更多”菜单在底部不溢出',
      status: 'partial',
      evidence:
        '390 宽度日历可见“左右滑动查看完整一周”提示且无横向溢出；成果弹窗采用提升后的版本历史主按钮，无原型“更多”菜单，底部操作在 1440/390 无溢出已由成果 E2E 与报告记录。',
      owner: '已登记差异：不渲染原型“更多”菜单',
    },
  ]

  await dismissToasts()
  check(
    'no_console_errors',
    results.console_errors.length === 0,
    JSON.stringify(results.console_errors),
  )
  check('no_page_errors', results.page_errors.length === 0, JSON.stringify(results.page_errors))
  check(
    'no_http_failures',
    results.http_failures.length === 0,
    JSON.stringify(results.http_failures),
  )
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
        checks: Object.keys(results.checks).length,
        prototype_items: results.prototype_items.length,
        error: results.error,
      },
      null,
      2,
    ),
  )
}
