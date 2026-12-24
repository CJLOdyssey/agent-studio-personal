import { createHmac, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

// Real-backend browser regression for project detail, project context entry,
// recent-conversation view-all modal and scheduled run conversation link.
// Requires local API (18082), web preview (14173) and PostgreSQL/Redis.
// Usage: node scripts/project_context_e2e.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.PROJECT_CONTEXT_E2E_OUT ?? ROOT + '/docs/visual_baselines/project_detail'
const WEB = process.env.PROJECT_CONTEXT_E2E_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.PROJECT_CONTEXT_E2E_API_URL ?? 'http://127.0.0.1:18082'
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
mkdirSync(OUT, { recursive: true })

const stamp = Date.now().toString(36)
const results = {
  started_at: new Date().toISOString(),
  stamp,
  screenshots: [],
  checks: {},
  seeded: {},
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
  console.log('CHECK', name, Boolean(ok), String(evidence).slice(0, 300))
  if (!ok) throw new Error(`CHECK FAILED: ${name}: ${String(evidence).slice(0, 400)}`)
}

async function main() {
  const email = `project.context.e2e.${stamp}@example.test`
  auth = await loginFresh(email)
  results.userId = auth.user.id

  const projectRes = await apiCall('/v1/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: '客户成功复盘',
      description: '汇总续费风险与客户成功动作',
      instructions: '先给结论，再列证据与下一步负责人。',
    }),
  })
  if (projectRes.status !== 201)
    throw new Error(`project create ${projectRes.status} ${projectRes.text}`)
  const project = projectRes.json

  const todoRes = await apiCall('/v1/todos', {
    method: 'POST',
    body: JSON.stringify({
      title: '整理续费风险名单',
      project_id: project.id,
      status: 'doing',
      priority: 'high',
      due_date: '2026-12-26',
      repeat: 'none',
      subtasks: [],
    }),
  })
  if (todoRes.status !== 201) throw new Error(`todo create ${todoRes.status} ${todoRes.text}`)

  const memoryRes = await apiCall(`/v1/projects/${project.id}/memories`, {
    method: 'POST',
    body: JSON.stringify({ content: '周报先给结论，控制在三条以内' }),
  })
  if (memoryRes.status !== 201)
    throw new Error(`memory create ${memoryRes.status} ${memoryRes.text}`)

  const form = new FormData()
  form.append('purpose', 'project_file')
  form.append(
    'file',
    new Blob(['# 客户成功复盘资料\n\n续费风险名单与动作记录。'], { type: 'text/markdown' }),
    'customer-success-notes.md',
  )
  const uploadRes = await apiCall('/v1/files', { method: 'POST', body: form })
  if (uploadRes.status !== 201) throw new Error(`file upload ${uploadRes.status} ${uploadRes.text}`)
  const addFileRes = await apiCall(`/v1/projects/${project.id}/files`, {
    method: 'POST',
    body: JSON.stringify({ file_id: uploadRes.json.id }),
  })
  if (addFileRes.status !== 201)
    throw new Error(`project file link ${addFileRes.status} ${addFileRes.text}`)

  const projectConversation = await adminPool.query(
    `INSERT INTO conversations (user_id, project_id, title, status, created_at, updated_at)
     VALUES ($1, $2, $3, 'idle', now(), now()) RETURNING id`,
    [auth.user.id, project.id, '客户续费复盘讨论'],
  )
  const extraConversations = []
  for (const title of ['产品发布节奏讨论', '知识库整理进度']) {
    const row = await adminPool.query(
      `INSERT INTO conversations (user_id, title, status, created_at, updated_at)
       VALUES ($1, $2, 'idle', now(), now()) RETURNING id`,
      [auth.user.id, title],
    )
    extraConversations.push(row.rows[0].id)
  }
  const projectConversationId = projectConversation.rows[0].id

  const taskName = `客户成功周报-${stamp}`.slice(0, 30)
  const taskRes = await apiCall('/v1/scheduled-tasks', {
    method: 'POST',
    body: JSON.stringify({
      name: taskName,
      project_id: project.id,
      schedule_preset: 'weekdays_0900',
      prompt: '汇总客户成功风险并输出周报',
    }),
  })
  if (taskRes.status !== 201) throw new Error(`task create ${taskRes.status} ${taskRes.text}`)
  const task = taskRes.json
  const runRes = await adminPool.query(
    `INSERT INTO task_runs
       (user_id, task_id, status, trigger, attempt, idempotency_key, scheduled_for,
        queued_at, started_at, finished_at, duration_ms, summary, conversation_id)
     VALUES ($1, $2, 'succeeded', 'manual', 1, $3, now(), now(), now(), now(), 1250, $4, $5)
     RETURNING id`,
    [
      auth.user.id,
      task.id,
      `project-context-${stamp}`,
      '已生成客户成功周报与对话。',
      projectConversationId,
    ],
  )
  results.seeded = {
    project_id: project.id,
    todo_id: todoRes.json.id,
    file_id: uploadRes.json.id,
    conversation_id: projectConversationId,
    extra_conversations: extraConversations,
    task_id: task.id,
    run_id: runRes.rows[0].id,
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
  const shot = async (name) => {
    await page.evaluate(() => {
      document
        .querySelectorAll('[aria-label="通知提示"] button[aria-label="关闭提示"]')
        .forEach((button) => button.click())
    })
    await page.waitForTimeout(180)
    const overflow = await page.evaluate(() => {
      const root = document.documentElement
      const dialog = document.querySelector('[role="dialog"]')
      return {
        page: root.scrollWidth > root.clientWidth + 1,
        dialog: dialog ? dialog.scrollWidth > dialog.clientWidth + 1 : false,
      }
    })
    check(`no_overflow_${name}`, !overflow.page && !overflow.dialog, JSON.stringify(overflow))
    await page.screenshot({ path: `${OUT}/${name}.png` })
    results.screenshots.push(name)
  }

  const spaNavigate = async (path) => {
    await page.evaluate((target) => {
      window.history.pushState({}, '', target)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, path)
    await page.waitForTimeout(320)
  }

  await page.goto(`${WEB}/workspace/projects/${project.id}`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '客户成功复盘', level: 1 }).waitFor()
  const pageText = (await page.locator('main').innerText()).replace(/\s+/g, ' ')
  check(
    'project_detail_real_context',
    pageText.includes('项目指令') &&
      pageText.includes('先给结论，再列证据与下一步负责人。') &&
      pageText.includes('整理续费风险名单') &&
      pageText.includes('客户续费复盘讨论') &&
      pageText.includes('customer-success-notes.md') &&
      pageText.includes('周报先给结论，控制在三条以内'),
    pageText.slice(0, 500),
  )
  check(
    'project_detail_actions_enabled',
    !(await page.getByRole('button', { name: '在此项目中对话', exact: true }).isDisabled()) &&
      !(await page.getByRole('button', { name: '新建待办任务' }).isDisabled()) &&
      !(await page.getByRole('button', { name: '新建定时任务' }).isDisabled()),
    'active project actions enabled',
  )
  await setViewport(1440, 900, 'light')
  await shot('production_project_detail_1440_light')
  await setViewport(1440, 900, 'dark')
  await shot('production_project_detail_1440_dark')
  await setViewport(390, 844, 'light')
  await shot('production_project_detail_390_light')
  await setViewport(1440, 900, 'light')

  // Project creation entry presets the project into the todo modal.
  await page.getByRole('button', { name: '新建待办任务' }).click()
  await page.getByRole('dialog', { name: '新建待办任务' }).waitFor()
  const presetTodoProjectId = await page
    .getByRole('dialog', { name: '新建待办任务' })
    .getByLabel('关联项目')
    .inputValue()
  check(
    'project_todo_entry_presets_project',
    presetTodoProjectId === project.id,
    JSON.stringify({ actual: presetTodoProjectId, expected: project.id }),
  )
  await page
    .getByRole('dialog', { name: '新建待办任务' })
    .getByRole('button', { name: '取消' })
    .click()
  await page.getByRole('dialog', { name: '新建待办任务' }).waitFor({ state: 'detached' })

  await spaNavigate(`/workspace/projects/${project.id}`)
  await page.getByRole('heading', { name: '客户成功复盘', level: 1 }).waitFor()
  await page.getByRole('button', { name: '新建定时任务' }).click()
  const createTaskDialog = page.getByRole('dialog', { name: '新建定时任务' })
  await createTaskDialog.waitFor()
  const presetScheduledProjectId = await createTaskDialog.getByLabel('关联项目').inputValue()
  check(
    'project_scheduled_entry_presets_project',
    presetScheduledProjectId === project.id,
    JSON.stringify({ actual: presetScheduledProjectId, expected: project.id }),
  )
  await createTaskDialog.getByRole('button', { name: '取消' }).click()
  await createTaskDialog.waitFor({ state: 'detached' })

  // Project chat context banner and direct archived project block.
  await spaNavigate(`/workspace/projects/${project.id}`)
  await page.getByRole('heading', { name: '客户成功复盘', level: 1 }).waitFor()
  await page.getByRole('button', { name: '在此项目中对话', exact: true }).click()
  await page.waitForURL(/\/chat\?project=/)
  await page.getByText(/正在项目「客户成功复盘」中对话/).waitFor()
  check('project_chat_entry_banner', true, page.url())
  await page.getByRole('button', { name: '退出项目上下文' }).click()
  await page.waitForURL(/\/chat$/)

  // Recent conversations view-all modal from the sidebar.
  await page.getByRole('button', { name: '查看全部' }).click()
  const allDialog = page.getByRole('dialog', { name: '全部对话' })
  await allDialog.waitFor()
  await allDialog.getByText('客户续费复盘讨论').waitFor()
  await allDialog.getByText('产品发布节奏讨论').waitFor()
  await allDialog.getByText('知识库整理进度').waitFor()
  check('recent_conversations_view_all_modal', true, (await allDialog.innerText()).slice(0, 300))
  await allDialog.getByLabel('搜索全部对话').fill('产品发布')
  await allDialog.getByText('产品发布节奏讨论').waitFor()
  await allDialog.getByText('客户续费复盘讨论').waitFor({ state: 'detached' })
  check('recent_conversations_view_all_search', true, 'filtered by 产品发布')
  await shot('production_conversations_view_all_1440_light')
  await allDialog.getByRole('button', { name: '关闭', exact: true }).click()
  await allDialog.waitFor({ state: 'detached' })

  // Scheduled run history: view conversation closes modal and opens chat.
  await page
    .getByRole('link', { name: /我的工作/ })
    .first()
    .click()
  await page.getByRole('heading', { name: '我的工作', level: 1 }).waitFor()
  await page.getByRole('tab', { name: '定时任务' }).click()
  const taskCard = page.locator('article').filter({ hasText: taskName })
  await taskCard.waitFor()
  await taskCard.getByRole('button', { name: '运行历史' }).click()
  const historyDialog = page.getByRole('dialog', { name: new RegExp(`运行历史 · ${taskName}`) })
  await historyDialog.waitFor()
  await historyDialog.getByText('已生成客户成功周报与对话。').waitFor()
  await shot('production_scheduled_run_view_chat_1440_light')
  await historyDialog.getByRole('button', { name: /查看对话/ }).click()
  await page.waitForURL(new RegExp(`/chat/${projectConversationId}`))
  await historyDialog.waitFor({ state: 'detached' })
  check('run_history_view_chat_closes_modal', true, page.url())

  // Archive from project detail disables all context actions and editor stays available.
  await spaNavigate(`/workspace/projects/${project.id}`)
  await page.getByRole('heading', { name: '客户成功复盘', level: 1 }).waitFor()
  await page.getByRole('button', { name: '归档项目' }).click()
  await page.getByText('项目已归档', { exact: true }).first().waitFor()
  check(
    'archived_project_actions_disabled',
    (await page.getByRole('button', { name: '在此项目中对话', exact: true }).isDisabled()) &&
      (await page.getByRole('button', { name: '新建待办任务' }).isDisabled()) &&
      (await page.getByRole('button', { name: '新建定时任务' }).isDisabled()) &&
      (await page.getByLabel('上传项目资料').isDisabled()) &&
      (await page.getByLabel('项目记忆内容').isDisabled()) &&
      (await page.getByRole('button', { name: '保存关联' }).isDisabled()),
    'all project context actions disabled',
  )
  await page.getByRole('button', { name: '编辑项目' }).click()
  const editDialog = page.getByRole('dialog', { name: '编辑项目' })
  await editDialog.waitFor()
  await editDialog.getByLabel('项目名称').fill('客户成功复盘（已归档）')
  await editDialog.getByRole('button', { name: '保存项目' }).click()
  await page.getByText('项目基本信息已保存').waitFor()
  await page.getByRole('heading', { name: '客户成功复盘（已归档）', level: 1 }).waitFor()
  check('archived_project_edit_allowed', true, 'project updated while archived')
  await shot('production_project_detail_archived_1440_light')

  // Direct chat URL with archived project shows blocked banner.
  await spaNavigate(`/chat?project=${project.id}`)
  await page.getByText(/已归档，请先恢复项目后再开始对话/).waitFor()
  check('archived_project_chat_blocked', true, 'archived project banner shown')

  // Restore re-enables actions.
  await spaNavigate(`/workspace/projects/${project.id}`)
  await page.getByRole('heading', { name: '客户成功复盘（已归档）', level: 1 }).waitFor()
  await page.getByRole('button', { name: '恢复项目' }).click()
  await page.getByRole('heading', { name: '客户成功复盘（已归档）', level: 1 }).waitFor()
  await page.getByText('项目已归档', { exact: true }).waitFor({ state: 'detached' })
  check(
    'restored_project_actions_enabled',
    !(await page.getByRole('button', { name: '在此项目中对话', exact: true }).isDisabled()) &&
      !(await page.getByRole('button', { name: '新建待办任务' }).isDisabled()),
    'actions re-enabled after restore',
  )

  // Delete an archived project: keep objects with project_id null and pause tasks without archive flag.
  await page.getByRole('button', { name: '归档项目', exact: true }).click()
  await page.getByText('项目已归档', { exact: true }).first().waitFor()
  await page.getByRole('button', { name: '删除项目', exact: true }).click()
  const deleteDialog = page.getByRole('dialog', { name: /删除项目「/ })
  await deleteDialog.waitFor()
  await deleteDialog.getByRole('button', { name: '删除项目', exact: true }).click()
  await page.waitForURL(/\/workspace\?tab=projects/)
  await page.getByRole('heading', { name: '我的工作', level: 1 }).waitFor()
  const deletedProject = await apiCall(`/v1/projects/${project.id}`)
  const todosAfterDelete = await apiCall('/v1/todos?scope=all&limit=100')
  const conversationsAfterDelete = await apiCall('/v1/conversations?limit=100')
  const tasksAfterDelete = await apiCall('/v1/scheduled-tasks')
  const keptTodo = todosAfterDelete.json?.items?.find((item) => item.id === todoRes.json.id)
  const keptConversation = conversationsAfterDelete.json?.items?.find(
    (item) => item.id === projectConversationId,
  )
  const keptTask = tasksAfterDelete.json?.items?.find((item) => item.id === task.id)
  check(
    'project_delete_unbinds_objects_and_keeps_task_paused',
    deletedProject.status === 404 &&
      keptTodo?.project_id === null &&
      keptConversation?.project_id === null &&
      keptTask?.project_id === null &&
      keptTask?.status === 'paused' &&
      keptTask?.paused_by_project_archive === false,
    JSON.stringify({
      project_status: deletedProject.status,
      todo_project_id: keptTodo?.project_id,
      conversation_project_id: keptConversation?.project_id,
      task: keptTask && {
        project_id: keptTask.project_id,
        status: keptTask.status,
        paused_by_project_archive: keptTask.paused_by_project_archive,
      },
    }),
  )
  await shot('production_workspace_projects_after_delete_1440_light')

  check(
    'no_console_errors',
    results.console_errors.length === 0,
    results.console_errors.join(' | '),
  )
  check('no_page_errors', results.page_errors.length === 0, results.page_errors.join(' | '))
  check(
    'no_http_failures',
    results.http_failures.length === 0,
    JSON.stringify(results.http_failures),
  )

  results.finished_at = new Date().toISOString()
  writeFileSync(`${OUT}/capture_results.json`, JSON.stringify(results, null, 2))
  console.log('WROTE', `${OUT}/capture_results.json`)
}

main()
  .catch(async (error) => {
    results.finished_at = new Date().toISOString()
    results.failure = String(error?.stack || error)
    try {
      writeFileSync(`${OUT}/capture_results.json`, JSON.stringify(results, null, 2))
    } catch {}
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await browser?.close().catch(() => {})
    await redis.quit().catch(() => {})
    await adminPool.end().catch(() => {})
  })
