import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

// Real-backend browser E2E for scheduled task scheduling, retry and run history.
// Requires running local API + web preview, PostgreSQL/Redis/Vault, .env.test,
// and built worker/platform packages (pnpm --filter ... build).
// Usage: node scripts/scheduled_tasks_e2e.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.SCHEDULED_TASKS_OUT ?? ROOT + '/docs/visual_baselines/scheduled_tasks'
const WEB = process.env.SCHEDULED_TASKS_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.SCHEDULED_TASKS_API_URL ?? 'http://127.0.0.1:18082'
const PROTOTYPE =
  process.env.SCHEDULED_TASKS_PROTOTYPE ??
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
const PROTO_OUT =
  process.env.PROTOTYPE_SCREENS_OUT ?? `${ROOT}/tmp/prototype_screens/scheduled_tasks`
mkdirSync(PROTO_OUT, { recursive: true })
mkdirSync(OUT, { recursive: true })

const platform = await import(pathToFileURL(ROOT + '/packages/platform/dist/index.js').href)
const worker = await import(
  pathToFileURL(ROOT + '/apps/worker/dist/scheduled_tasks_executor.js').href
)
const kmsConfig = {
  VAULT_ADDR: env.VAULT_ADDR,
  VAULT_TOKEN: env.VAULT_TOKEN,
  KMS_KEY_ID: env.KMS_KEY_ID,
}
const cipher = new platform.ProviderCredentialCipher(new platform.VaultTransitKms(kmsConfig))

const stamp = Date.now().toString(36)
const results = {
  started_at: new Date().toISOString(),
  stamp,
  screenshots: [],
  checks: {},
  worker_runs: [],
  visual_comparison: [],
  api_state: {},
  console_errors: [],
  expected_console_errors: [],
  page_errors: [],
  http_failures: [],
  expected_http_failures: [],
}
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
const adminPool = new Pool({ connectionString: env.MIGRATION_DATABASE_URL, max: 4 })
const runtimePool = new Pool({ connectionString: env.DATABASE_URL, max: 6 })
let auth = null
let browser
let localServer
let localPort = 0
let providerFailCalls = 0
const providerRequests = []

const originalFetch = globalThis.fetch.bind(globalThis)
globalThis.fetch = async (input, init) => {
  const url =
    typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  if (url.startsWith('https://provider.example/v1')) {
    return originalFetch(
      url.replace('https://provider.example', `http://127.0.0.1:${localPort}`),
      init,
    )
  }
  return originalFetch(input, init)
}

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

async function seedProviderAndModels(userId) {
  const providerId = randomUUID()
  const apiKey = 'sk-e2e-scheduled-provider-key'
  const encrypted = await cipher.encrypt(providerId, apiKey)
  await adminPool.query(
    `INSERT INTO providers
       (id, user_id, name, vendor_option, base_url, credential_ciphertext, credential_iv,
        credential_tag, credential_dek_wrapped, credential_kms_key_id, key_hint, key_status,
        verified_at)
     VALUES ($1, $2, '本地测试供应商', 'custom_openai_compatible', 'https://provider.example/v1',
             $3, $4, $5, $6, $7, $8, 'active', now())`,
    [
      providerId,
      userId,
      encrypted.ciphertext,
      encrypted.iv,
      encrypted.tag,
      encrypted.dekWrapped,
      encrypted.kmsKeyId,
      `••••${apiKey.slice(-4)}`,
    ],
  )
  const chatModelId = randomUUID()
  await adminPool.query(
    `INSERT INTO models (id, user_id, provider_id, name, model_key, type, status, capabilities)
     VALUES ($1, $2, $3, '定时简报模型', 'chat-stub', 'chat', 'enabled', $4::jsonb)`,
    [
      chatModelId,
      userId,
      providerId,
      JSON.stringify({ max_output_tokens: 4096, context_window: 8192 }),
    ],
  )
  const embedModelId = randomUUID()
  await adminPool.query(
    `INSERT INTO models (id, user_id, provider_id, name, model_key, type, status, embedding_dim, capabilities)
     VALUES ($1, $2, $3, '定时嵌入模型', 'embed-stub', 'embedding', 'enabled', 4, '{}'::jsonb)`,
    [embedModelId, userId, providerId],
  )
  await adminPool.query(
    `INSERT INTO user_settings (user_id, default_model_id, global_instructions)
     VALUES ($1, $2, '保持简洁并给出可执行建议')
     ON CONFLICT (user_id) DO UPDATE
       SET default_model_id = EXCLUDED.default_model_id,
           global_instructions = EXCLUDED.global_instructions`,
    [userId, chatModelId],
  )
  return { providerId, chatModelId, embedModelId }
}

function startLocalProvider() {
  localServer = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (req.url !== '/v1/chat/completions') {
        res.writeHead(404)
        res.end()
        return
      }
      let parsed = {}
      try {
        parsed = raw ? JSON.parse(raw) : {}
      } catch {
        parsed = {}
      }
      providerRequests.push({
        url: req.url,
        model: parsed.model ?? null,
        has_messages: Array.isArray(parsed.messages),
      })
      const text = JSON.stringify(parsed)
      if (text.includes('失败测试')) {
        providerFailCalls += 1
        if (providerFailCalls <= 2) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: { message: 'upstream temporary failure' } }))
          return
        }
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '## 定时运行结果\n\n- 已读取项目上下文\n- 建议跟进会员续费',
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 42, completion_tokens: 18 },
        }),
      )
    })
  })
  return new Promise((resolve) => {
    localServer.listen(0, '127.0.0.1', () => {
      const address = localServer.address()
      if (address && typeof address === 'object') localPort = address.port
      resolve()
    })
  })
}

const workerLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}

async function runWorkerForRun(runId, attempt) {
  const result = await worker.processScheduledTaskRun({
    pool: runtimePool,
    userId: auth.user.id,
    taskRunId: runId,
    attempt,
    kmsConfig,
    cipher,
    logger: workerLogger,
  })
  results.worker_runs.push({ run_id: runId, attempt, ...result })
  return result
}

async function taskRuns(taskId) {
  const res = await adminPool.query(
    `SELECT id, task_id, status::text AS status, trigger::text AS trigger, attempt,
            idempotency_key, scheduled_for, queued_at, started_at, finished_at,
            duration_ms, error_code, error_message, summary, artifact_id, conversation_id
       FROM task_runs WHERE task_id = $1 ORDER BY created_at DESC, id DESC`,
    [taskId],
  )
  return res.rows
}

async function waitForTaskRun(taskId, predicate, timeoutMs = 8000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const runs = await taskRuns(taskId)
    const found = runs.find(predicate)
    if (found) return { run: found, runs }
    await sleep(120)
  }
  throw new Error(`timed out waiting for task run on ${taskId}`)
}

async function main() {
  await startLocalProvider()
  const email = `scheduled.e2e.${stamp}@example.test`
  auth = await loginFresh(email)
  results.userId = auth.user.id
  const { chatModelId, embedModelId } = await seedProviderAndModels(auth.user.id)
  results.seededModels = { chat_model_id: chatModelId, embed_model_id: embedModelId }

  const projectRes = await apiCall('/v1/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: '会员运营',
      description: '会员续费与运营动作跟进',
      instructions: '聚焦会员续费率与本周运营动作。',
    }),
  })
  if (projectRes.status !== 201)
    throw new Error(`project create ${projectRes.status} ${projectRes.text.slice(0, 240)}`)
  const project = projectRes.json
  const agentRes = await apiCall('/v1/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: '运营简报助手',
      description: '汇总项目进展并输出简报',
    }),
  })
  if (agentRes.status !== 201)
    throw new Error(`agent create ${agentRes.status} ${agentRes.text.slice(0, 240)}`)
  const agent = agentRes.json
  const agentPatch = await apiCall(`/v1/agents/${agent.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      system_prompt: '你是运营简报助手，请标注引用编号并给出可执行建议。',
      model_id: chatModelId,
    }),
  })
  if (agentPatch.status !== 200)
    throw new Error(`agent update ${agentPatch.status} ${agentPatch.text.slice(0, 240)}`)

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
    if (msg.type() !== 'error') return
    const text = msg.text().slice(0, 240)
    // The intentional duplicate-run 409 is asserted via expected_http_failures.
    if (/Failed to load resource:.*status of 409/.test(text)) {
      results.expected_console_errors.push(text)
    } else {
      results.console_errors.push(text)
    }
  })
  page.on('pageerror', (err) => results.page_errors.push(err.message.slice(0, 240)))
  page.on('response', async (res) => {
    let url
    try {
      url = new URL(res.url())
    } catch {
      return
    }
    if (!url.pathname.startsWith('/v1/') || res.status() < 400) return
    const entry = {
      status: res.status(),
      method: res.request().method(),
      path: url.pathname + url.search,
    }
    if (
      res.status() === 409 &&
      res.request().method() === 'POST' &&
      /^\/v1\/scheduled-tasks\/[^/]+\/run$/.test(url.pathname)
    ) {
      results.expected_http_failures.push(entry)
    } else {
      results.http_failures.push(entry)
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
  }
  const dismissToasts = async () => {
    await page.evaluate(() => {
      document
        .querySelectorAll('[aria-label="通知提示"] button[aria-label="关闭提示"]')
        .forEach((button) => button.click())
    })
    await page.waitForTimeout(160)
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
    check(`no_overflow_${name}`, !overflow.page && !overflow.dialog, JSON.stringify(overflow))
  }
  const shot = async (name) => {
    await dismissToasts()
    await noOverflow(name)
    await page.screenshot({ path: `${OUT}/${name}.png` })
    results.screenshots.push(name)
  }
  const cardFor = (name) => page.locator('article').filter({ hasText: name })

  await page.goto(`${WEB}/workspace?tab=scheduled`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '我的工作', level: 1 }).waitFor()
  await page.getByText('还没有定时任务').waitFor()
  await page.getByRole('button', { name: '新建定时任务' }).first().waitFor()
  check(
    'empty_state_honest',
    (await page.locator('main').innerText()).includes('还没有定时任务') &&
      (await page.locator('main').innerText()).includes(
        '创建定时任务后，系统会按预设时间自动运行并生成对话与成果。',
      ),
    'empty state text and create button visible',
  )
  await setViewport(1440, 900, 'light')
  await shot('production_scheduled_empty_1440_light')

  // Keyboard Esc closes modal and returns focus to the trigger.
  const headerCreate = page.getByRole('button', { name: '新建定时任务' }).first()
  await headerCreate.click()
  const createDialog = page.getByRole('dialog', { name: '新建定时任务' })
  await createDialog.waitFor()
  await page.keyboard.press('Escape')
  await createDialog.waitFor({ state: 'detached' })
  const focusReturned = await page.evaluate(
    () => document.activeElement?.textContent?.includes('新建定时任务') ?? false,
  )
  check('modal_escape_and_focus_return', focusReturned, `focusReturned=${focusReturned}`)

  // Validation errors appear in-place before saving.
  await headerCreate.click()
  const validateDialog = page.getByRole('dialog', { name: '新建定时任务' })
  await validateDialog.waitFor()
  await validateDialog.getByRole('button', { name: '创建定时任务' }).click()
  await validateDialog.getByText('请输入定时任务名称').waitFor()
  await validateDialog.getByText('请输入定时任务提示词').waitFor()
  check('create_validation_inline', true, 'name and prompt errors visible')
  await validateDialog.getByRole('button', { name: '取消' }).click()
  await validateDialog.waitFor({ state: 'detached' })

  // Task A: preset daily 08:30.
  await headerCreate.click()
  const presetDialog = page.getByRole('dialog', { name: '新建定时任务' })
  await presetDialog.waitFor()
  await presetDialog.getByLabel('任务名称').fill('每日运营简报')
  await presetDialog.getByLabel('运行时间', { exact: true }).selectOption('daily_0830')
  await presetDialog.getByLabel('关联项目').selectOption(project.id)
  await presetDialog.getByLabel('关联智能体').selectOption(agent.id)
  await presetDialog.getByLabel('任务提示词').fill('请汇总 alpha 项目进展与今日待办，输出简报')
  check(
    'preset_modal_has_five_presets_and_custom',
    (await presetDialog.getByLabel('运行时间', { exact: true }).locator('option').allTextContents())
      .length === 6,
    JSON.stringify(
      await presetDialog
        .getByLabel('运行时间', { exact: true })
        .locator('option')
        .allTextContents(),
    ),
  )
  await shot('production_scheduled_create_preset_1440_light')
  await presetDialog.getByRole('button', { name: '创建定时任务' }).click()
  await presetDialog.waitFor({ state: 'detached' })
  const cardA = cardFor('每日运营简报')
  await cardA.waitFor()
  const cardAText = (await cardA.innerText()).replace(/\s+/g, ' ')
  check(
    'create_preset_card',
    cardAText.includes('每天 08:30') &&
      cardAText.includes('启用中') &&
      cardAText.includes('下次运行：') &&
      !cardAText.includes('已暂停，不自动调度') &&
      cardAText.includes('项目：会员运营') &&
      cardAText.includes('智能体：运营简报助手'),
    cardAText,
  )
  await dismissToasts()

  // Task B: custom weekly Wednesday 09:45.
  await headerCreate.click()
  const customDialog = page.getByRole('dialog', { name: '新建定时任务' })
  await customDialog.waitFor()
  await customDialog.getByLabel('任务名称').fill('每周经营复盘')
  await customDialog.getByLabel('运行时间', { exact: true }).selectOption('custom')
  await customDialog.getByLabel('计划类型').selectOption('weekly')
  await customDialog.getByLabel('自定义运行时间').fill('09:45')
  await customDialog.getByLabel('每周运行日').selectOption('3')
  await customDialog.getByLabel('关联项目').selectOption(project.id)
  await customDialog.getByLabel('任务提示词').fill('失败测试：复盘本周项目进展，输出周报')
  await shot('production_scheduled_create_custom_1440_light')
  await customDialog.getByRole('button', { name: '创建定时任务' }).click()
  await customDialog.waitFor({ state: 'detached' })
  const cardB = cardFor('每周经营复盘')
  await cardB.waitFor()
  const cardBText = (await cardB.innerText()).replace(/\s+/g, ' ')
  check(
    'create_custom_card',
    cardBText.includes('每周三 09:45') && cardBText.includes('启用中'),
    cardBText,
  )
  await dismissToasts()

  // Edit custom schedule -> weekly Wednesday 10:15.
  await cardB.getByRole('button', { name: '编辑' }).click()
  const editDialog = page.getByRole('dialog', { name: '编辑定时任务' })
  await editDialog.waitFor()
  check(
    'edit_custom_prefill',
    (await editDialog.getByLabel('计划类型').inputValue()) === 'weekly' &&
      (await editDialog.getByLabel('自定义运行时间').inputValue()) === '09:45' &&
      (await editDialog.getByLabel('每周运行日').inputValue()) === '3',
    'weekly 09:45 weekday 3 prefilled',
  )
  await editDialog.getByLabel('自定义运行时间').fill('10:15')
  await editDialog.getByRole('button', { name: '保存修改' }).click()
  await editDialog.waitFor({ state: 'detached' })
  await cardB.getByText('每周三 10:15').waitFor()
  check(
    'edit_custom_card',
    (await cardB.innerText()).includes('每周三 10:15'),
    await cardB.innerText(),
  )
  await dismissToasts()

  // Pause/resume Task A.
  await cardA.getByRole('button', { name: '暂停' }).click()
  await cardA.getByText('已暂停', { exact: true }).waitFor()
  const pausedText = (await cardA.innerText()).replace(/\s+/g, ' ')
  check(
    'pause_ui',
    pausedText.includes('已暂停，不自动调度') &&
      (await cardA.getByRole('button', { name: '立即运行' }).isDisabled()) &&
      (await cardA.getByRole('button', { name: '启用' }).isVisible()),
    pausedText,
  )
  await dismissToasts()
  await shot('production_scheduled_paused_1440_light')
  await cardA.getByRole('button', { name: '启用' }).click()
  await cardA.getByText('启用中', { exact: true }).waitFor()
  const resumedText = (await cardA.innerText()).replace(/\s+/g, ' ')
  check(
    'resume_ui',
    resumedText.includes('下次运行：') &&
      !resumedText.includes('已暂停，不自动调度') &&
      !(await cardA.getByRole('button', { name: '立即运行' }).isDisabled()),
    resumedText,
  )
  await dismissToasts()

  // Run A now -> queued -> duplicate run rejected -> worker executes -> UI poll shows success.
  await cardA.getByRole('button', { name: '立即运行' }).click()
  let dialogA = page.getByRole('dialog', { name: /运行历史 · 每日运营简报/ })
  await dialogA.waitFor()
  await dialogA.getByText('排队中').waitFor()
  check(
    'run_history_queued_visible',
    (await dialogA.innerText()).includes('任务正在由后台 Worker 执行，页面会自动刷新。'),
    (await dialogA.innerText()).slice(0, 260),
  )
  await dialogA.getByRole('button', { name: '关闭', exact: true }).click()
  await dialogA.waitFor({ state: 'detached' })
  await dismissToasts()

  // A second immediate run while the first is queued must be rejected.
  await cardA.getByRole('button', { name: '立即运行' }).click()
  await page.getByText('该定时任务已有进行中的运行，请稍后再试').waitFor()
  const duplicateRunRejected = results.expected_http_failures.some(
    (item) => item.status === 409 && item.path.endsWith('/run'),
  )
  check(
    'duplicate_run_rejected_ui',
    duplicateRunRejected,
    JSON.stringify(results.expected_http_failures),
  )
  await dismissToasts()
  let taskAId = null
  for (const item of (await apiCall('/v1/scheduled-tasks')).json.items) {
    if (item.name === '每日运营简报') taskAId = item.id
  }
  const runsA = await taskRuns(taskAId)
  const queuedA = runsA.find((run) => run.status === 'queued')
  if (!queuedA) throw new Error(`no queued run for task A: ${JSON.stringify(runsA)}`)
  check('duplicate_run_only_one_record', runsA.length === 1, `runs=${runsA.length}`)

  await cardA.getByRole('button', { name: '运行历史' }).click()
  dialogA = page.getByRole('dialog', { name: /运行历史 · 每日运营简报/ })
  await dialogA.waitFor()
  await dialogA.getByText('排队中').waitFor()
  const resultA = await runWorkerForRun(queuedA.id, 1)
  check(
    'worker_success_result',
    resultA.processed === true && resultA.status === 'succeeded',
    JSON.stringify(resultA),
  )
  await dialogA.getByText('已完成', { exact: true }).waitFor({ timeout: 12000 })
  const successDialogText = (await dialogA.innerText()).replace(/\s+/g, ' ')
  check(
    'run_history_success_ui',
    successDialogText.includes('手动运行') &&
      successDialogText.includes('第 1 次尝试') &&
      successDialogText.includes('已生成对话') &&
      successDialogText.includes('与成果文件'),
    successDialogText.slice(0, 420),
  )
  await shot('production_scheduled_history_success_1440_light')
  await dialogA.getByRole('button', { name: '关闭', exact: true }).click()
  await dialogA.waitFor({ state: 'detached' })
  await cardA.getByText(/上次运行：.*成功/).waitFor()
  check('card_last_run_success', true, (await cardA.innerText()).replace(/\s+/g, ' '))
  await dismissToasts()

  const successState = await adminPool.query(
    `SELECT
       (SELECT count(*)::int FROM conversations WHERE user_id = $1 AND task_id = $2 AND title = $3) AS conversations,
       (SELECT count(*)::int FROM messages m JOIN conversations c ON c.id = m.conversation_id
          WHERE c.user_id = $1 AND c.task_id = $2) AS messages,
       (SELECT count(*)::int FROM artifacts WHERE user_id = $1 AND source_task_id = $2) AS artifacts,
       (SELECT count(*)::int FROM notifications WHERE user_id = $1 AND type = 'success' AND link->>'task_id' = $2::text) AS notifications,
       (SELECT count(*)::int FROM usage_events WHERE user_id = $1 AND source = 'scheduled_task') AS usage_events`,
    [auth.user.id, taskAId, '[定时] 每日运营简报'],
  )
  const successCounts = successState.rows[0]
  const artifactRes = await adminPool.query(
    `SELECT name, content, source_conversation_id FROM artifacts WHERE user_id = $1 AND source_task_id = $2`,
    [auth.user.id, taskAId],
  )
  const successArtifact = artifactRes.rows[0]
  const shanghaiDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
  check(
    'run_success_db_evidence',
    successCounts.conversations === 1 &&
      successCounts.messages === 2 &&
      successCounts.artifacts === 1 &&
      successCounts.notifications === 1 &&
      successCounts.usage_events === 1 &&
      successArtifact?.name === `每日运营简报（${shanghaiDate}）.md` &&
      typeof successArtifact?.content === 'string' &&
      successArtifact.content.includes('定时运行结果'),
    JSON.stringify({ successCounts, artifact: successArtifact?.name }),
  )

  // Task B: fail once -> auto retry attempt 2 queued for +30s -> fails terminally -> manual retry succeeds.
  await cardB.getByRole('button', { name: '立即运行' }).click()
  let dialogB = page.getByRole('dialog', { name: /运行历史 · 每周经营复盘/ })
  await dialogB.waitFor()
  await dialogB.getByText('排队中').waitFor()
  const taskBId = (await (await apiCall('/v1/scheduled-tasks')).json.items).find(
    (item) => item.name === '每周经营复盘',
  ).id
  const firstQueuedB = await waitForTaskRun(
    taskBId,
    (run) => run.status === 'queued' && run.attempt === 1 && run.trigger === 'manual',
  )
  const firstResult = await runWorkerForRun(firstQueuedB.run.id, 1)
  results.worker_runs.push({ tag: 'first_failure_result', ...firstResult })
  const retryQueued = await waitForTaskRun(
    taskBId,
    (run) => run.trigger === 'retry' && run.attempt === 2,
  )
  const firstFailed = retryQueued.runs.find((run) => run.id === firstQueuedB.run.id)
  const retryDelayMs =
    new Date(retryQueued.run.queued_at).getTime() -
    new Date(firstFailed?.finished_at ?? Date.now()).getTime()
  check(
    'auto_retry_record_created',
    firstFailed?.status === 'failed' &&
      firstFailed.error_code === 'PROVIDER_UNAVAILABLE' &&
      retryQueued.run.status === 'queued' &&
      retryQueued.run.idempotency_key.endsWith(':retry1') &&
      retryDelayMs >= 28_000 &&
      retryDelayMs <= 35_000,
    JSON.stringify({
      first_status: firstFailed?.status,
      first_code: firstFailed?.error_code,
      retry_attempt: retryQueued.run.attempt,
      retry_trigger: retryQueued.run.trigger,
      retry_delay_ms: retryDelayMs,
    }),
  )
  await dialogB.getByText('自动重试').waitFor({ timeout: 8000 })
  await dialogB.getByText('失败', { exact: true }).first().waitFor({ timeout: 8000 })
  check(
    'auto_retry_ui_visible',
    (await dialogB.innerText()).includes('自动重试') &&
      (await dialogB.innerText()).includes('排队中'),
    (await dialogB.innerText()).slice(0, 360),
  )

  // Wait until the +30s retry run becomes due, then execute it.
  const waitMs = Math.max(0, new Date(retryQueued.run.queued_at).getTime() - Date.now() + 300)
  await sleep(waitMs)
  const retryResult = await runWorkerForRun(retryQueued.run.id, 2)
  results.worker_runs.push({ tag: 'terminal_failure_result', ...retryResult })
  const finalFailureState = await waitForTaskRun(
    taskBId,
    (run) => run.id === retryQueued.run.id && run.status === 'failed',
  )
  const taskBRunsAfterFailure = await taskRuns(taskBId)
  const failureNotifications = await adminPool.query(
    `SELECT id, type::text AS type, title, link, idempotency_key FROM notifications
      WHERE user_id = $1 AND link->>'task_id' = $2::text AND type = 'danger'`,
    [auth.user.id, taskBId],
  )
  check(
    'retry_terminal_failure_db',
    finalFailureState.run.error_code === 'PROVIDER_UNAVAILABLE' &&
      taskBRunsAfterFailure.length === 2 &&
      failureNotifications.rows.length === 1 &&
      failureNotifications.rows[0].idempotency_key === `task-run:${retryQueued.run.id}:failed`,
    JSON.stringify({
      runs: taskBRunsAfterFailure.map((run) => ({
        trigger: run.trigger,
        attempt: run.attempt,
        status: run.status,
        error_code: run.error_code,
      })),
      notifications: failureNotifications.rows.length,
    }),
  )
  await dialogB.getByText('失败', { exact: true }).first().waitFor({ timeout: 8000 })
  await dialogB.getByRole('button', { name: '手动重试' }).first().waitFor({ timeout: 8000 })
  check(
    'failed_history_ui_visible',
    (await dialogB.innerText()).includes('自动重试') &&
      (await dialogB.innerText()).includes('第 2 次尝试') &&
      (await dialogB.getByRole('button', { name: '手动重试' }).count()) >= 1,
    (await dialogB.innerText()).slice(0, 420),
  )
  await shot('production_scheduled_history_failed_1440_light')

  // Manual retry -> new manual record -> provider recovers -> success.
  await dialogB.getByRole('button', { name: '手动重试' }).first().click()
  const manualQueued = await waitForTaskRun(
    taskBId,
    (run) => run.trigger === 'manual' && run.status === 'queued' && run.id !== firstQueuedB.run.id,
  )
  const manualResult = await runWorkerForRun(manualQueued.run.id, 1)
  results.worker_runs.push({ tag: 'manual_retry_result', ...manualResult })
  const manualDone = await waitForTaskRun(
    taskBId,
    (run) => run.id === manualQueued.run.id && run.status === 'succeeded',
  )
  await dialogB.getByText('已完成', { exact: true }).first().waitFor({ timeout: 12000 })
  await dialogB.getByText('手动运行', { exact: true }).first().waitFor()
  check(
    'manual_retry_creates_manual_and_succeeds',
    manualDone.run.trigger === 'manual' &&
      manualDone.run.attempt === 1 &&
      manualDone.run.conversation_id !== null &&
      manualDone.run.artifact_id !== null &&
      taskBRunsAfterFailure.length === 2 &&
      (await taskRuns(taskBId)).length === 3,
    JSON.stringify({
      trigger: manualDone.run.trigger,
      attempt: manualDone.run.attempt,
      conversation_id: manualDone.run.conversation_id,
      artifact_id: manualDone.run.artifact_id,
    }),
  )
  check(
    'manual_retry_ui_success',
    (await dialogB.innerText()).includes('已完成') &&
      (await dialogB.innerText()).includes('第 1 次尝试'),
    (await dialogB.innerText()).slice(0, 420),
  )
  await dialogB.getByRole('button', { name: '关闭', exact: true }).click()
  await dialogB.waitFor({ state: 'detached' })
  await cardB.getByText(/上次运行：.*成功/).waitFor()
  await dismissToasts()

  const taskBConversation = await adminPool.query(
    `SELECT title FROM conversations WHERE user_id = $1 AND task_id = $2 ORDER BY created_at DESC LIMIT 1`,
    [auth.user.id, taskBId],
  )
  check(
    'manual_retry_db_conversation_artifact',
    taskBConversation.rows[0]?.title === '[定时] 每周经营复盘' &&
      (await taskRuns(taskBId)).filter((run) => run.trigger === 'manual').length === 2,
    JSON.stringify(taskBConversation.rows),
  )

  // Baseline list screenshots, light and dark.
  await setViewport(1440, 900, 'light')
  await shot('production_scheduled_list_1440_light')
  await setViewport(1440, 900, 'dark')
  await shot('production_scheduled_list_1440_dark')

  // Archive linkage visible in UI: two active tasks become paused by archive, then restore.
  const archiveProject = await apiCall('/v1/projects', {
    method: 'POST',
    body: JSON.stringify({ name: '归档联动项目', description: '验证项目归档联动定时任务' }),
  })
  if (archiveProject.status !== 201)
    throw new Error(`archive project create failed ${archiveProject.status}`)
  const archiveProjectId = archiveProject.json.id
  const archiveTaskNames = [`归档任务一-${stamp}`, `归档任务二-${stamp}`]
  for (const name of archiveTaskNames) {
    const res = await apiCall('/v1/scheduled-tasks', {
      method: 'POST',
      body: JSON.stringify({
        name: name.slice(0, 30),
        project_id: archiveProjectId,
        schedule_preset: 'weekdays_0900',
        prompt: '归档联动验证',
      }),
    })
    if (res.status !== 201) throw new Error(`archive task create failed ${res.status} ${res.text}`)
  }
  const archiveRes = await apiCall(`/v1/projects/${archiveProjectId}/archive`, { method: 'POST' })
  if (archiveRes.status !== 200)
    throw new Error(`archive failed ${archiveRes.status} ${archiveRes.text}`)
  check(
    'archive_api_affected_two',
    archiveRes.json.affected_task_count === 2,
    JSON.stringify(archiveRes.json.affected_task_count),
  )
  await setViewport(1440, 900, 'light')
  await page.reload({ waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '我的工作', level: 1 }).waitFor()
  await page.getByRole('tab', { name: '定时任务' }).click()
  const archivedCard = cardFor(archiveTaskNames[0].slice(0, 30))
  await archivedCard.waitFor()
  const archivedCardText = (await archivedCard.innerText()).replace(/\s+/g, ' ')
  const archivedRunDisabled = await archivedCard
    .getByRole('button', { name: '立即运行' })
    .isDisabled()
  const archivedSecondText = (await cardFor(archiveTaskNames[1].slice(0, 30)).innerText()).replace(
    /\s+/g,
    ' ',
  )
  check(
    'archive_pause_ui',
    archivedCardText.includes('项目归档已暂停') &&
      archivedCardText.includes('已暂停，不自动调度') &&
      archivedCardText.includes('（已归档）') &&
      archivedRunDisabled &&
      archivedSecondText.includes('项目归档已暂停'),
    `${archivedCardText} | disabled=${archivedRunDisabled}`,
  )
  await dismissToasts()
  await shot('production_scheduled_archive_paused_1440_light')

  const restoreRes = await apiCall(`/v1/projects/${archiveProjectId}/restore`, { method: 'POST' })
  if (restoreRes.status !== 200)
    throw new Error(`restore failed ${restoreRes.status} ${restoreRes.text}`)
  await page.reload({ waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '我的工作', level: 1 }).waitFor()
  await page.getByRole('tab', { name: '定时任务' }).click()
  const restoredCard = cardFor(archiveTaskNames[0].slice(0, 30))
  await restoredCard.getByText('启用中', { exact: true }).waitFor()
  const restoredText = (await restoredCard.innerText()).replace(/\s+/g, ' ')
  check(
    'archive_restore_ui',
    restoredText.includes('启用中') &&
      restoredText.includes('下次运行：') &&
      !restoredText.includes('已暂停，不自动调度') &&
      !(await restoredCard.getByRole('button', { name: '立即运行' }).isDisabled()),
    restoredText,
  )

  // Mobile 390 and dark 390 screenshots.
  await setViewport(390, 844, 'light')
  await shot('production_scheduled_list_390_light')
  const smallCreate = page.getByRole('button', { name: '新建定时任务' }).first()
  await smallCreate.click()
  const mobileDialog = page.getByRole('dialog', { name: '新建定时任务' })
  await mobileDialog.waitFor()
  await mobileDialog.getByLabel('运行时间', { exact: true }).selectOption('custom')
  await mobileDialog.getByLabel('计划类型').selectOption('monthly')
  await mobileDialog.getByLabel('每月运行日期').fill('15')
  await shot('production_scheduled_create_custom_390_light')
  await page.keyboard.press('Escape')
  await mobileDialog.waitFor({ state: 'detached' })
  await setViewport(390, 844, 'dark')
  await shot('production_scheduled_list_390_dark')
  await setViewport(1440, 900, 'light')

  // API state summary for report.
  const finalTasks = (await apiCall('/v1/scheduled-tasks')).json.items
  results.api_state = {
    tasks: finalTasks.map((task) => ({
      id: task.id,
      name: task.name,
      schedule_preset: task.schedule_preset,
      schedule_kind: task.schedule_kind,
      schedule_time: task.schedule_time,
      schedule_weekday: task.schedule_weekday,
      schedule_day: task.schedule_day,
      status: task.status,
      paused_by_project_archive: task.paused_by_project_archive,
      next_run_at: task.next_run_at,
      last_run_status: task.last_run_status,
    })),
    task_a_runs: (await taskRuns(taskAId)).map((run) => ({
      trigger: run.trigger,
      attempt: run.attempt,
      status: run.status,
      error_code: run.error_code,
      conversation_id: run.conversation_id,
      artifact_id: run.artifact_id,
    })),
    task_b_runs: (await taskRuns(taskBId)).map((run) => ({
      trigger: run.trigger,
      attempt: run.attempt,
      status: run.status,
      error_code: run.error_code,
      conversation_id: run.conversation_id,
      artifact_id: run.artifact_id,
    })),
    success_counts: successCounts,
    artifact_name: successArtifact?.name ?? null,
    failure_notifications: failureNotifications.rows.length,
    provider_requests: providerRequests.map((request) => ({
      model: request.model,
      has_messages: request.has_messages,
    })),
  }

  // Capture prototype reference screens in the same states.
  const protoContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  const proto = await protoContext.newPage()
  proto.setDefaultTimeout(15000)
  await proto.goto('file://' + PROTOTYPE, { waitUntil: 'load' })
  await proto.waitForTimeout(500)
  await proto.evaluate(() => {
    showView('workspace')
    setWorkspaceTab('scheduled')
    renderWorkspace()
  })
  await proto.waitForTimeout(300)
  await proto.screenshot({ path: `${PROTO_OUT}/prototype_scheduled_list_1440_light.png` })
  results.screenshots.push('prototype_scheduled_list_1440_light')
  await proto.evaluate(() => openTaskModal())
  await proto.waitForTimeout(200)
  await proto.screenshot({ path: `${PROTO_OUT}/prototype_scheduled_create_1440_light.png` })
  results.screenshots.push('prototype_scheduled_create_1440_light')
  await proto.evaluate(() => closeModal())
  await proto.evaluate(() => {
    var ws = currentWs()
    if (ws.tasks[0]) openTaskHistoryModal(ws.tasks[0].id)
  })
  await proto.waitForTimeout(200)
  await proto.screenshot({ path: `${PROTO_OUT}/prototype_scheduled_history_1440_light.png` })
  results.screenshots.push('prototype_scheduled_history_1440_light')
  await proto.evaluate(() => closeModal())
  await proto.setViewportSize({ width: 390, height: 844 })
  await proto.evaluate(() => {
    setWorkspaceTab('scheduled')
    renderWorkspace()
  })
  await proto.waitForTimeout(300)
  await proto.screenshot({ path: `${PROTO_OUT}/prototype_scheduled_list_390_light.png` })
  results.screenshots.push('prototype_scheduled_list_390_light')
  await protoContext.close()

  results.visual_comparison = [
    {
      item: '页签头部与说明',
      prototype:
        '说明文案“按执行计划自动生成成果，与手动待办不同；演示环境不会后台自动执行。”+ 新建入口',
      production:
        '说明文案“按预设时间自动运行任务，查看下次运行时间与最近运行历史。”+ 右侧“新建定时任务”按钮',
      verdict: '信息层级一致；生产移除演示环境提示，文案按真实后端能力改写',
    },
    {
      item: '任务卡片信息架构',
      prototype:
        '单列卡片：状态点 + 名称 + 启用/暂停 pill + 指令摘要 + 项目/执行计划/下次运行元信息 + 运行历史/暂停/更多/立即运行',
      production:
        '双列网格卡片：图标 + 名称 + 计划 + 状态 pill + 指令（最多 3 行）+ 下次/上次运行 + 项目/智能体 pill + 立即运行/暂停/运行历史/编辑/删除',
      verdict:
        '已登记差异：生产按桌面双列、移动单列布局并展示智能体与上次运行；操作按钮平铺，不提供“更多”折叠菜单',
    },
    {
      item: '自定义计划',
      prototype: '仅 5 个计划预设',
      production: '5 个预设 + 自定义计划（每天/工作日/每周/每月 + 北京时间 + 周几/日期）',
      verdict: '按任务条款新增，已登记为对原型的增强差异',
    },
    {
      item: '新建/编辑弹窗',
      prototype: '名称、所属项目、使用的智能体、执行计划、执行指令；默认“每周一 09:00”',
      production:
        '任务名称、运行时间（预设/自定义）、关联项目、关联智能体、任务提示词（0/1200 计数）；默认“每天 08:30”',
      verdict: '字段等价；生产增加字符计数与自定义计划字段，默认预设不同已登记',
    },
    {
      item: '运行历史弹窗',
      prototype: '标题 + 演示运行历史行 + 重试/查看成果按钮',
      production:
        '标题“运行历史 · 名称”+ 最近 10 条说明 + 状态/触发/尝试/时间/耗时/错误 + 失败记录“手动重试”；不含假“查看成果”按钮',
      verdict: '真实实现与原型演示态有结构差异，已登记；生产仅展示真实运行记录与可执行操作',
    },
    {
      item: '空态/加载/错误态',
      prototype: '空态卡片 + 演示提示条',
      production: '空态文案 + 新建按钮；加载/错误带重试按钮（错误态由集成/组件路径覆盖）',
      verdict: '一致；生产不渲染演示提示条',
    },
    {
      item: '响应式',
      prototype: '390 宽度单列卡片',
      production: '390 宽度单列卡片，无横向溢出；1440 双列；暗色主题正常',
      verdict: '一致；五视口/axe 全量验收由后续全量视觉验收覆盖',
    },
  ]
  writeFileSync(`${OUT}/capture_results.json`, JSON.stringify(results, null, 2))

  check(
    'no_console_errors',
    results.console_errors.length === 0,
    JSON.stringify(results.console_errors),
  )
  check('no_page_errors', results.page_errors.length === 0, JSON.stringify(results.page_errors))
  check(
    'no_unexpected_http_failures',
    results.http_failures.length === 0,
    JSON.stringify(results.http_failures),
  )
  check(
    'screenshots_captured',
    results.screenshots.length >= 12,
    JSON.stringify(results.screenshots),
  )
}

try {
  await main()
} catch (error) {
  results.error = error instanceof Error ? error.message : String(error)
  process.exitCode = 1
} finally {
  writeFileSync(`${OUT}/capture_results.json`, JSON.stringify(results, null, 2))
  await browser?.close().catch(() => undefined)
  if (localServer) await new Promise((resolve) => localServer.close(() => resolve()))
  if (auth?.user?.id) {
    await adminPool
      .query(`DELETE FROM outbox WHERE payload->>'user_id' = $1`, [auth.user.id])
      .catch(() => undefined)
    await adminPool
      .query(`DELETE FROM audit_logs WHERE user_id = $1`, [auth.user.id])
      .catch(() => undefined)
    await adminPool.query('DELETE FROM users WHERE id = $1', [auth.user.id]).catch(() => undefined)
  }
  if (auth?.email) {
    const hash = createHmac('sha256', env.EMAIL_HMAC_KEY).update(auth.email).digest('hex')
    await redis
      .del(
        `auth:code:${hash}`,
        `auth:lock:${hash}`,
        `auth:rl:cooldown:${hash}`,
        `auth:rl:email:hour:${hash}`,
        `auth:rl:email:day:${hash}`,
      )
      .catch(() => undefined)
  }
  await redis?.quit().catch(() => undefined)
  await runtimePool?.end().catch(() => undefined)
  await adminPool?.end().catch(() => undefined)
}
