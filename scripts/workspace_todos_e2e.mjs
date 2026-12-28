import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'

// Real-backend browser verification and visual capture for workspace todos.
// Requires running local API and web preview plus PostgreSQL/Redis/Vault from `.env.test`.
// Usage: node scripts/workspace_todos_e2e.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.WORKSPACE_E2E_OUT ?? ROOT + '/docs/visual_baselines/workspace'
const WEB = process.env.WORKSPACE_E2E_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.WORKSPACE_E2E_API_URL ?? 'http://127.0.0.1:18082'
const PROTOTYPE =
  process.env.WORKSPACE_E2E_PROTOTYPE ??
  new URL('../docs/prototype/prototype_baseline.html', import.meta.url).pathname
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
const PROTO_OUT = process.env.PROTOTYPE_SCREENS_OUT ?? `${ROOT}/tmp/prototype_screens/workspace`
mkdirSync(PROTO_OUT, { recursive: true })
mkdirSync(OUT, { recursive: true })

const stamp = Date.now().toString(36)
const results = {
  started_at: new Date().toISOString(),
  stamp,
  screenshots: [],
  checks: {},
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
function addDays(dateKey, days) {
  const [year, month, day] = dateKey.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + days))
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}
function addMonthsClamped(dateKey, months) {
  const [year, month, day] = dateKey.split('-').map(Number)
  const targetFirst = new Date(Date.UTC(year, month - 1 + months, 1))
  const targetYear = targetFirst.getUTCFullYear()
  const targetMonth = targetFirst.getUTCMonth() + 1
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate()
  const pad = (value) => String(value).padStart(2, '0')
  return `${targetYear}-${pad(targetMonth)}-${pad(Math.min(day, lastDay))}`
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

async function waitForText(page, locator, expected, label) {
  await page
    .waitForFunction(
      ([selector, text, exact]) => {
        const nodes = Array.from(document.querySelectorAll(selector))
        return nodes.some((node) => {
          const value = (node.textContent ?? '').replace(/\s+/g, ' ').trim()
          return exact ? value === text : value.includes(text)
        })
      },
      [
        await locator.evaluate((node) => {
          if (node.id) return `#${CSS.escape(node.id)}`
          if (node.getAttribute('aria-label')) {
            return `${node.tagName.toLowerCase()}[aria-label="${node.getAttribute('aria-label')}"]`
          }
          return node.tagName.toLowerCase()
        }),
        expected,
        true,
      ],
      15000,
    )
    .catch(async () => {
      const actual = await locator
        .first()
        .innerText()
        .catch(() => '')
      throw new Error(
        `waitForText failed for ${label}: expected ${expected}, actual ${actual.slice(0, 200)}`,
      )
    })
}

const check = (name, ok, evidence) => {
  results.checks[name] = { ok: Boolean(ok), evidence }
  console.log('CHECK', name, Boolean(ok), String(evidence).slice(0, 300))
  if (!ok) throw new Error(`CHECK FAILED: ${name}: ${String(evidence).slice(0, 400)}`)
}

async function main() {
  const today = shanghaiTodayKey()
  const nextMonthDue = addMonthsClamped(today, 1)
  const email = `workspace.e2e.${stamp}@example.test`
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
  const project = await createProject('会员运营', '维护会员积分与每周运营动作')
  const archivedProject = await createProject('历史项目', '已结束的历史项目')
  const createTodo = async (body) => {
    const res = await apiCall('/v1/todos', { method: 'POST', body: JSON.stringify(body) })
    if (res.status !== 201) throw new Error(`todo create ${res.status} ${res.text.slice(0, 240)}`)
    return res.json
  }
  const seededDoing = await createTodo({
    title: '确认积分兑换范围',
    notes: '与运营确认积分兑换门槛和库存上限',
    project_id: project.id,
    status: 'doing',
    priority: 'high',
    due_date: today,
    repeat: 'none',
    subtasks: [
      { title: '整理规则', done: true },
      { title: '核对库存', done: false },
    ],
  })
  const seededOverdue = await createTodo({
    title: '补交周报',
    notes: '补充渠道转化数据',
    status: 'todo',
    priority: 'medium',
    due_date: addDays(today, -2),
    repeat: 'none',
  })
  const seededMonthly = await createTodo({
    title: '每月对账',
    project_id: project.id,
    status: 'todo',
    priority: 'medium',
    due_date: today,
    repeat: 'monthly',
    subtasks: [],
  })
  const seededDone = await createTodo({
    title: '已完成示例',
    project_id: archivedProject.id,
    status: 'done',
    priority: 'low',
    due_date: today,
    repeat: 'none',
    subtasks: [],
  })
  const archiveRes = await apiCall(`/v1/projects/${archivedProject.id}/archive`, {
    method: 'POST',
  })
  if (archiveRes.status !== 200) {
    throw new Error(`project archive ${archiveRes.status} ${archiveRes.text.slice(0, 240)}`)
  }
  results.seeded = {
    project_id: project.id,
    archived_project_id: archivedProject.id,
    doing_id: seededDoing.id,
    overdue_id: seededOverdue.id,
    monthly_id: seededMonthly.id,
    done_id: seededDone.id,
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
    await page.waitForTimeout(180)
  }
  const setViewport = async (width, height, theme = 'light') => {
    await page.setViewportSize({ width, height })
    await setTheme(theme)
    await page.waitForTimeout(220)
  }
  const shot = async (name, checkOverflow = true) => {
    await page.evaluate(() => {
      document
        .querySelectorAll('[aria-label="通知提示"] button[aria-label="关闭提示"]')
        .forEach((button) => button.click())
    })
    await page.waitForTimeout(200)
    if (checkOverflow) {
      const overflow = await page.evaluate(() => {
        const root = document.documentElement
        const dialog = document.querySelector('[role="dialog"]')
        return {
          page: root.scrollWidth > root.clientWidth + 1,
          dialog: dialog ? dialog.scrollWidth > dialog.clientWidth + 1 : false,
        }
      })
      results.checks[`no_overflow_${name}`] = !overflow.page && !overflow.dialog
      if (overflow.page || overflow.dialog) {
        throw new Error(`horizontal overflow in ${name}: ${JSON.stringify(overflow)}`)
      }
    }
    await page.screenshot({ path: `${OUT}/${name}.png` })
    results.screenshots.push(name)
  }

  await page.goto(`${WEB}/workspace`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '我的工作', level: 1 }).waitFor()
  await page.getByRole('button', { name: /查看待办任务详情.*确认积分兑换范围/ }).waitFor()
  await page.getByRole('link', { name: /我的工作.*未完成待办 3 项/ }).waitFor()
  const summary = page.getByRole('region', { name: '未完成待办任务摘要' })
  check(
    'initial_open_summary',
    (await summary.innerText()).includes('3'),
    await summary.innerText(),
  )
  const todaySummary = page.getByRole('region', { name: '今天需要关注摘要' })
  check(
    'initial_today_focus',
    (await todaySummary.innerText()).includes('3') &&
      (await todaySummary.innerText()).includes('含已逾期 1 项'),
    await todaySummary.innerText(),
  )
  check(
    'tab_badge_unified',
    (await page.getByRole('tab', { name: /待办任务/ }).innerText()).includes('3'),
    await page.getByRole('tab', { name: /待办任务/ }).innerText(),
  )

  // Desktop list matrix
  await setViewport(1440, 900, 'light')
  await shot('production_workspace_list_1440_light')
  await setTheme('dark')
  await shot('production_workspace_list_1440_dark')
  await setViewport(390, 844, 'light')
  await shot('production_workspace_list_390_light')
  await setTheme('dark')
  await shot('production_workspace_list_390_dark')
  await setViewport(1440, 900, 'light')

  // Quick add with project and due date
  await page.getByLabel('快速添加待办任务', { exact: true }).fill('整理会议纪要')
  await page.getByLabel('快速添加待办任务的项目').selectOption({ label: '会员运营' })
  check(
    'quick_add_default_today',
    (await page.getByLabel('快速添加待办任务的截止日期').inputValue()) === today,
    await page.getByLabel('快速添加待办任务的截止日期').inputValue(),
  )
  await page.getByRole('button', { name: '添加待办任务' }).click()
  await page.getByText('待办任务已添加到「待处理」').waitFor()
  await page.getByRole('button', { name: /查看待办任务详情.*整理会议纪要/ }).waitFor()
  await page.getByRole('link', { name: /我的工作.*未完成待办 4 项/ }).waitFor()
  check(
    'quick_add_updates_summary',
    (await summary.innerText()).includes('4'),
    await summary.innerText(),
  )

  // Board drag and drop
  await page.getByRole('button', { name: '看板', exact: true }).click()
  await page.getByLabel('待办任务看板').waitFor()
  const board = page.getByLabel('待办任务看板')
  const quickCard = board.locator('article').filter({ hasText: '整理会议纪要' })
  const doingCol = board.locator('section[data-col="doing"]')
  await quickCard.dragTo(doingCol)
  await page.getByText('待办任务已移动到「进行中」').waitFor()
  await board
    .locator('section[data-col="doing"] article')
    .filter({ hasText: '整理会议纪要' })
    .waitFor()
  check(
    'board_drag_moves_status',
    (await summary.innerText()).includes('进行中 2 项 · 待处理 2 项'),
    await summary.innerText(),
  )
  await shot('production_workspace_board_1440_light')

  // Recurring completion via move menu
  const monthlyCard = board.locator('article').filter({ hasText: '每月对账' })
  await monthlyCard.getByRole('button', { name: /移动待办任务 每月对账/ }).click()
  await page.getByRole('menuitem', { name: '移到已完成' }).click()
  await page.getByText(/已生成下一次待办/).waitFor()
  await board.locator('section[data-col="done"] article').filter({ hasText: '每月对账' }).waitFor()
  await board.locator('section[data-col="todo"] article').filter({ hasText: '每月对账' }).waitFor()
  check(
    'recurring_spawns_next_on_board',
    (await board
      .locator('section[data-col="todo"] article')
      .filter({ hasText: '每月对账' })
      .count()) === 1,
    'new monthly instance in todo column',
  )
  check(
    'recurring_keeps_open_count',
    (await summary.innerText()).includes('4'),
    await summary.innerText(),
  )

  // Drawer subtask update
  await board.getByRole('button', { name: /查看待办任务详情.*确认积分兑换范围/ }).click()
  const drawer = page.getByRole('dialog', { name: '确认积分兑换范围' })
  await drawer.waitFor()
  check(
    'drawer_initial_subtask_progress',
    (await drawer.innerText()).includes('子任务 · 1 / 2'),
    (await drawer.innerText()).slice(0, 240),
  )
  await shot('production_workspace_drawer_1440_light')
  await drawer.getByLabel('核对库存').check()
  await drawer.getByText('子任务 · 2 / 2').waitFor()
  await page.waitForFunction(() => {
    const dialog = document.querySelector('[role="dialog"]')
    const checkbox = dialog?.querySelector('input[type="checkbox"]')
    return Boolean(checkbox && checkbox.checked && !checkbox.disabled)
  })
  await page.keyboard.press('Escape')
  await drawer.waitFor({ state: 'detached' })

  // Calendar, create from date cell and modal checks
  await page.getByRole('button', { name: '日历', exact: true }).click()
  const calendar = page.getByRole('grid', { name: '待办任务日历' })
  await calendar.waitFor()
  const todayCell = page.locator(`[data-date="${today}"]`)
  check(
    'calendar_contains_today_task',
    (await todayCell.innerText()).includes('确认积分兑换范围'),
    await todayCell.innerText(),
  )
  await page.getByRole('button', { name: `在 ${today} 新建待办任务` }).click()
  const createDialog = page.getByRole('dialog', { name: '新建待办任务' })
  await createDialog.waitFor()
  check(
    'calendar_create_preset_date',
    (await createDialog.getByLabel('截止日期').inputValue()) === today,
    await createDialog.getByLabel('截止日期').inputValue(),
  )
  check(
    'create_modal_no_reminder_field',
    (await createDialog.getByLabel(/提醒/).count()) === 0,
    'no reminder control rendered',
  )
  check(
    'create_modal_project_options',
    (await createDialog.getByLabel('关联项目').locator('option').allTextContents()).join(',') ===
      '不归属项目,会员运营',
    (await createDialog.getByLabel('关联项目').locator('option').allTextContents()).join(','),
  )
  await setViewport(1440, 900, 'light')
  await shot('production_workspace_create_1440_light')
  await setViewport(390, 844, 'light')
  await shot('production_workspace_create_390_light')
  await setViewport(1440, 900, 'light')
  await createDialog.getByLabel('待办任务标题').fill('日历新建任务')
  await createDialog.getByRole('button', { name: '创建待办任务' }).click()
  await page.getByText('待办任务已创建').waitFor()
  await todayCell.getByText('日历新建任务').waitFor()
  await calendar.scrollIntoViewIfNeeded()
  await shot('production_workspace_calendar_1440_light')

  // List edit with subtask and delete confirmation
  await page.getByRole('button', { name: '列表', exact: true }).click()
  await page.getByRole('button', { name: '编辑待办任务 补交周报' }).click()
  const editDialog = page.getByRole('dialog', { name: '编辑待办任务' })
  await editDialog.waitFor()
  check(
    'edit_modal_no_reminder_field',
    (await editDialog.getByLabel(/提醒/).count()) === 0,
    'no reminder control rendered',
  )
  await editDialog.getByLabel('优先级').selectOption('high')
  await editDialog.getByLabel('备注').fill('补充渠道转化数据，并在周会上说明')
  await editDialog.getByLabel('添加子任务').fill('核对转化口径')
  await editDialog.getByLabel('添加子任务').press('Enter')
  await editDialog.getByRole('button', { name: '保存修改' }).click()
  await page.getByText('待办任务已保存').waitFor()
  const overdueRow = page
    .locator('[aria-label="待办任务列表"] > div')
    .filter({ hasText: '补交周报' })
  await overdueRow.getByText('高', { exact: true }).waitFor()
  await overdueRow.getByText('子任务 0/1').waitFor()

  await page.getByRole('button', { name: '删除待办任务 日历新建任务' }).click()
  const confirm = page.getByRole('dialog', { name: '删除待办任务「日历新建任务」？' })
  await confirm.waitFor()
  await confirm.getByRole('button', { name: '删除待办任务' }).click()
  await page.getByText('待办任务已删除').waitFor()
  await page
    .getByRole('button', { name: /查看待办任务详情.*日历新建任务/ })
    .waitFor({ state: 'detached' })

  // Search and project filters
  await page.getByLabel('按项目筛选待办任务').selectOption('none')
  await page.getByRole('button', { name: /查看待办任务详情.*补交周报/ }).waitFor()
  await page.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('button')).some((button) =>
        (button.textContent ?? '').includes('确认积分兑换范围'),
      ),
  )
  await page.getByLabel('按项目筛选待办任务').selectOption('all')
  await page.getByLabel('搜索待办任务').fill('周报')
  await page.waitForTimeout(360)
  await page.getByRole('button', { name: /查看待办任务详情.*补交周报/ }).waitFor()
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('button')).filter((button) =>
        (button.textContent ?? '').trim().startsWith('查看待办任务详情 '),
      ).length === 1,
  )
  await page.getByLabel('搜索待办任务').fill('')
  await page.waitForTimeout(360)
  await page.getByRole('button', { name: /查看待办任务详情.*整理会议纪要/ }).waitFor()

  // Projects tab and count synchronization
  await page.getByRole('tab', { name: /^项目/ }).click()
  const memberCard = page.locator('article').filter({ hasText: '会员运营' })
  await memberCard.waitFor()
  check(
    'project_open_count_sync',
    (await memberCard.innerText()).includes('未完成待办 3 项') &&
      (await memberCard.innerText()).includes('待办共 4 项'),
    await memberCard.innerText(),
  )
  const archivedCard = page.locator('article').filter({ hasText: '历史项目' })
  check(
    'archived_project_visible',
    (await archivedCard.innerText()).includes('已归档') &&
      (await archivedCard.innerText()).includes('未完成待办 0 项'),
    await archivedCard.innerText(),
  )
  await shot('production_workspace_projects_1440_light')
  await memberCard.getByRole('button', { name: /查看项目待办/ }).click()
  await page.getByLabel('按项目筛选待办任务').waitFor()
  check(
    'project_card_filters_todos',
    (await page.getByLabel('按项目筛选待办任务').inputValue()) === project.id,
    await page.getByLabel('按项目筛选待办任务').inputValue(),
  )
  await page.getByRole('button', { name: /查看待办任务详情.*确认积分兑换范围/ }).waitFor()
  await page.getByLabel('按项目筛选待办任务').selectOption('all')
  await page.getByRole('button', { name: /查看待办任务详情.*补交周报/ }).waitFor()

  // Mobile board with move menu, calendar and drawer
  await page.getByRole('button', { name: '看板', exact: true }).click()
  await setViewport(390, 844, 'light')
  await page.getByLabel('待办任务看板').waitFor()
  await page.getByLabel('待办任务看板').scrollIntoViewIfNeeded()
  await shot('production_workspace_board_390_light')
  const mobileOverdueCard = page
    .getByLabel('待办任务看板')
    .locator('article')
    .filter({ hasText: '补交周报' })
  await mobileOverdueCard.getByRole('button', { name: /移动待办任务 补交周报/ }).click()
  await page.getByRole('menuitem', { name: '移到进行中' }).click()
  await page.getByText('待办任务已移动到「进行中」').waitFor()
  await page
    .getByLabel('待办任务看板')
    .locator('section[data-col="doing"] article')
    .filter({ hasText: '补交周报' })
    .waitFor()
  await page.getByRole('button', { name: /查看待办任务详情.*确认积分兑换范围/ }).click()
  await page.getByRole('dialog', { name: '确认积分兑换范围' }).waitFor()
  await shot('production_workspace_drawer_390_light')
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: '确认积分兑换范围' }).waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '日历', exact: true }).click()
  await page.getByRole('grid', { name: '待办任务日历' }).waitFor()
  await page.getByRole('grid', { name: '待办任务日历' }).scrollIntoViewIfNeeded()
  await shot('production_workspace_calendar_390_light')
  await page.getByRole('button', { name: '列表', exact: true }).click()
  await setViewport(390, 844, 'light')
  await shot('production_workspace_list_after_390_light')
  await setViewport(1440, 900, 'light')

  // API state assertions after UI flows
  const listRes = await apiCall('/v1/todos?scope=all')
  if (listRes.status !== 200) throw new Error(`todos list ${listRes.status}`)
  const finalTodos = listRes.json.items
  const confirmTodo = finalTodos.find((item) => item.id === seededDoing.id)
  check(
    'api_subtask_persisted',
    confirmTodo?.subtasks?.every((item) => item.done) === true,
    JSON.stringify(confirmTodo?.subtasks),
  )
  const doneMonthly = finalTodos.find((item) => item.id === seededMonthly.id)
  const spawnedMonthly = finalTodos.find((item) => item.repeat_of === seededMonthly.id)
  check(
    'api_recurring_persisted',
    doneMonthly?.status === 'done' &&
      spawnedMonthly?.status === 'todo' &&
      spawnedMonthly?.due_date === nextMonthDue &&
      spawnedMonthly?.title === '每月对账' &&
      spawnedMonthly?.project_id === project.id,
    JSON.stringify({
      parent: doneMonthly?.status,
      spawned: spawnedMonthly
        ? {
            due_date: spawnedMonthly.due_date,
            status: spawnedMonthly.status,
            project_id: spawnedMonthly.project_id,
          }
        : null,
      nextMonthDue,
    }),
  )
  const overdueFinal = finalTodos.find((item) => item.id === seededOverdue.id)
  check(
    'api_edit_persisted',
    overdueFinal?.priority === 'high' &&
      overdueFinal?.status === 'doing' &&
      overdueFinal?.notes?.includes('周会') &&
      overdueFinal?.subtasks?.[0]?.title === '核对转化口径',
    JSON.stringify({
      priority: overdueFinal?.priority,
      status: overdueFinal?.status,
      notes: overdueFinal?.notes,
      subtasks: overdueFinal?.subtasks,
    }),
  )
  check(
    'api_deleted_absent',
    finalTodos.every((item) => item.title !== '日历新建任务'),
    `count=${finalTodos.length}`,
  )
  const projectRes = await apiCall('/v1/projects?limit=100')
  const projectFinal = projectRes.json.items.find((item) => item.id === project.id)
  check(
    'api_project_counts',
    projectFinal?.counts?.doing === 2 &&
      projectFinal?.counts?.todo === 1 &&
      projectFinal?.counts?.done === 1 &&
      projectFinal?.counts?.total_todos === 4,
    JSON.stringify(projectFinal?.counts),
  )
  results.api_state = {
    todos: finalTodos.map((item) => ({
      id: item.id,
      title: item.title,
      status: item.status,
      priority: item.priority,
      due_date: item.due_date,
      repeat: item.repeat,
      repeat_of: item.repeat_of,
      project_id: item.project_id,
      subtasks: item.subtasks,
    })),
    project_counts: projectFinal?.counts,
  }

  // Prototype visual references (skipped when the local prototype file is unavailable, e.g. CI)
  const hasPrototype = existsSync(PROTOTYPE)
  results.prototype_skipped = !hasPrototype
  if (!hasPrototype) {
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
    return
  }
  const protoContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  const proto = await protoContext.newPage()
  proto.setDefaultTimeout(15000)
  await proto.goto('file://' + PROTOTYPE, { waitUntil: 'load' })
  await proto.waitForTimeout(500)
  const protoShot = async (name, mobile = false) => {
    if (mobile) await proto.setViewportSize({ width: 390, height: 844 })
    else await proto.setViewportSize({ width: 1440, height: 900 })
    await proto.waitForTimeout(220)
    await proto.screenshot({ path: `${PROTO_OUT}/${name}.png` })
    results.screenshots.push(name)
  }
  await proto.evaluate(() => {
    showView('workspace')
    setWorkspaceTab('tasks')
    state.todoView = 'list'
    renderWorkspace()
  })
  await protoShot('prototype_workspace_list_1440_light')
  await protoShot('prototype_workspace_list_390_light', true)
  await proto.setViewportSize({ width: 1440, height: 900 })
  await proto.evaluate(() => {
    state.todoView = 'board'
    renderWorkspace()
  })
  await protoShot('prototype_workspace_board_1440_light')
  await proto.setViewportSize({ width: 1440, height: 900 })
  await proto.evaluate(() => {
    state.todoView = 'calendar'
    renderWorkspace()
  })
  await protoShot('prototype_workspace_calendar_1440_light')
  await proto.setViewportSize({ width: 1440, height: 900 })
  await proto.evaluate(() => {
    state.todoView = 'list'
    renderWorkspace()
    openTodoModal()
  })
  await protoShot('prototype_workspace_create_1440_light')
  await proto.evaluate(() => closeModal())
  await proto.evaluate(() => {
    var ws = currentWs()
    var target =
      ws.todos.find(function (t) {
        return t.status !== 'done'
      }) || ws.todos[0]
    if (target) openTaskDrawer(target.id)
  })
  await protoShot('prototype_workspace_drawer_1440_light')
  await protoContext.close()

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
        error: results.error,
      },
      null,
      2,
    ),
  )
}
