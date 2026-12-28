import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'

// Visual capture for the skill and prompt resource library, editor dialogs, references and batch mode.
// Requires running local API and web preview plus PostgreSQL/Redis from `.env.test`.
// Usage: node scripts/resources_visual_capture.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.RESOURCES_VISUAL_OUT ?? ROOT + '/docs/visual_baselines/resources'
const WEB = process.env.RESOURCES_VISUAL_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.RESOURCES_VISUAL_API_URL ?? 'http://127.0.0.1:18082'
const PROTOTYPE =
  process.env.RESOURCES_VISUAL_PROTOTYPE ??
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
const PROTO_OUT = process.env.PROTOTYPE_SCREENS_OUT ?? `${ROOT}/tmp/prototype_screens/resources`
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

async function main() {
  const email = `resources.visual.${stamp}@example.test`
  auth = await loginFresh(email)
  results.userId = auth.user.id

  const createResource = async (payload) => {
    const res = await apiCall('/v1/resources', { method: 'POST', body: JSON.stringify(payload) })
    if (res.status !== 201) {
      throw new Error(`resource create ${res.status} ${res.text.slice(0, 200)}`)
    }
    return res.json
  }
  const skillReq = await createResource({
    type: 'skill',
    name: '需求拆解',
    description: '把用户描述拆成目标、用户故事、验收标准与风险',
    content:
      '# 需求拆解\n\n## 适用场景\n用于需求评审前的结构化梳理。\n\n## 步骤\n1. 识别目标与用户；\n2. 输出用户故事与验收标准；\n3. 列出风险与待确认项。',
  })
  const skillWeekly = await createResource({
    type: 'skill',
    name: '销售周报',
    description: '按渠道汇总本周数据并生成周报草稿',
    content: '# 销售周报\n\n## 步骤\n1. 按渠道汇总数据；\n2. 给出环比与关键结论。',
    status: 'disabled',
  })
  const skillMinutes = await createResource({
    type: 'skill',
    name: '会议纪要',
    description: '提炼会议结论、待办负责人和截止时间',
    content: '# 会议纪要\n\n## 步骤\n1. 记录议题与结论；\n2. 汇总待办与负责人。',
  })
  const promptWeekly = await createResource({
    type: 'prompt',
    name: '周报生成',
    description: '按渠道汇总数据并生成周报草稿',
    content:
      '你是一名销售运营分析师。\n\n输入：{{weekly_data}}\n要求：按渠道汇总本周数据，与上周环比，给出 3 条以内的关键结论与下周建议。',
  })
  const promptReq = await createResource({
    type: 'prompt',
    name: '需求分析提示词',
    description: '从原始需求中提炼目标、范围与验收标准',
    content: '请围绕 {{requirement}} 输出目标用户、功能清单、验收标准与风险点。',
  })
  await createResource({
    type: 'prompt',
    name: '周报润色（草稿）',
    description: null,
    content: '把 {{ draft }} 润色为面向 {{ audience }} 的周报，保留关键数据。',
    status: 'disabled',
  })

  const toolWeather = await createResource({
    type: 'tool',
    name: '天气查询',
    description: '按城市查询实时天气与未来三天预报',
    tool_kind: 'custom',
    source_type: 'manual',
    base_url: 'https://api.example.com',
    auth: { type: 'none' },
    tools: [
      {
        name: 'get_weather',
        description: '查询指定城市天气',
        method: 'GET',
        path: '/weather',
        parameters_schema: {
          type: 'object',
          properties: { city: { type: 'string', description: '城市名称' } },
          required: ['city'],
        },
      },
    ],
  })
  const toolOpenApi = await createResource({
    type: 'tool',
    name: '文档搜索接口',
    description: '从 OpenAPI 文档导入的站内搜索接口',
    tool_kind: 'http_api',
    source_type: 'openapi_paste',
    schema_text:
      'openapi: 3.0.3\ninfo:\n  title: Docs Search\n  version: 1.0.0\nservers:\n  - url: https://search.example.com\npaths:\n  /search:\n    get:\n      operationId: search_docs\n      summary: 搜索文档\n      responses:\n        "200":\n          description: ok\n',
    auth: { type: 'none' },
  })
  const toolBuiltin = await createResource({
    type: 'tool',
    name: '网页搜索',
    description: '平台内置网页搜索工具',
    tool_kind: 'builtin',
    source_type: 'template',
    builtin_adapter: 'web_search',
    auth: {
      type: 'api_key',
      location: 'header',
      key_name: 'X-API-Key',
      value: 'visual-test-search-key',
    },
  })
  const toolSandbox = await createResource({
    type: 'tool',
    name: '代码沙箱',
    description: '在隔离沙箱中运行 Python 与 Node 代码',
    tool_kind: 'sandbox',
    source_type: 'template',
    builtin_adapter: 'code_runner',
    auth: { type: 'none' },
  })
  const mcpApiKey = await createResource({
    type: 'mcp',
    name: '知识检索服务',
    description: '内部知识库 MCP 服务（API Key 鉴权）',
    transport: 'streamable_http',
    url: 'https://mcp.example.com/mcp',
    auth: {
      type: 'api_key',
      location: 'header',
      key_name: 'Authorization',
      value: 'visual-test-mcp-key',
    },
  })
  const mcpOAuth = await createResource({
    type: 'mcp',
    name: '项目管理服务',
    description: '通过 OAuth 2.0 授权访问项目与任务',
    transport: 'sse',
    url: 'https://projects.example.com/mcp',
    auth: {
      type: 'oauth2',
      client_id: 'agentstudio-visual-client',
      scopes: 'read:projects',
    },
  })
  results.checks.seed_resources = {
    skill_weekly_id: skillWeekly.id,
    prompt_req_id: promptReq.id,
    tool_ids: [toolWeather.id, toolOpenApi.id, toolBuiltin.id, toolSandbox.id],
    mcp_ids: [mcpApiKey.id, mcpOAuth.id],
  }

  const createAgent = async (body) => {
    const res = await apiCall('/v1/agents', { method: 'POST', body: JSON.stringify(body) })
    if (res.status !== 201) {
      throw new Error(`agent create ${res.status} ${res.text.slice(0, 200)}`)
    }
    return res.json?.agent ?? res.json
  }
  const agentReq = await createAgent({
    name: '需求分析助手',
    description: '把模糊想法整理为结构化需求清单与验收标准',
  })
  const patchReq = await apiCall(`/v1/agents/${agentReq.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      version: 1,
      skill_ids: [skillReq.id],
      prompt_id: promptWeekly.id,
    }),
  })
  if (patchReq.status !== 200) {
    throw new Error(`agent patch ${patchReq.status} ${patchReq.text.slice(0, 200)}`)
  }
  const agentOps = await createAgent({
    name: '销售运营助手',
    description: '汇总渠道数据并起草周报',
  })
  const patchOps = await apiCall(`/v1/agents/${agentOps.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      version: 1,
      skill_ids: [skillReq.id, skillMinutes.id],
    }),
  })
  if (patchOps.status !== 200) {
    throw new Error(`agent patch ops ${patchOps.status} ${patchOps.text.slice(0, 200)}`)
  }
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
  const shot = async (name, checkOverflow = true) => {
    await page.waitForTimeout(150)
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
    await shot(`${base}_1440_light`)
    await setTheme('dark')
    await shot(`${base}_1440_dark`)
    await setViewport(390, 844, 'light')
    await shot(`${base}_390_light`)
    await setTheme('dark')
    await shot(`${base}_390_dark`)
    await setViewport(1440, 900, 'light')
  }

  // Production skills tab
  await page.goto(`${WEB}/resources`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: '资源库', level: 1 }).waitFor()
  await page.getByText('需求拆解', { exact: true }).waitFor()
  results.checks.skills_cards = await page.locator('article').count()
  results.checks.skills_summary = await page.getByText(/共 3 项技能/).innerText()
  results.checks.skills_reference_badge = await page
    .getByRole('button', { name: /查看技能 需求拆解 的引用智能体（2）/ })
    .innerText()
  await matrix('production_resources_skills')

  // Production prompts tab
  await page.getByRole('tab', { name: /^提示词/ }).click()
  await page.getByText('周报生成', { exact: true }).waitFor()
  results.checks.prompts_summary = await page.getByText(/共 3 项提示词/).innerText()
  results.checks.prompts_meta = await page
    .locator('article')
    .filter({ hasText: '周报生成' })
    .getByText('系统提示词 · 1 个变量')
    .innerText()
  await matrix('production_resources_prompts')

  // Prompt create dialog with invalid variable position
  await page.getByRole('button', { name: '新建提示词' }).first().click()
  let dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await dialog.getByLabel('提示词名称').fill('周报模板')
  await dialog.getByLabel('提示词说明').fill('面向管理层的一页式周报')
  await dialog.getByLabel('提示词内容').fill('请围绕 {{ bad-name }} 为 {{audience}} 输出一页式周报')
  await dialog.getByText(/变量名不合法/).waitFor()
  results.checks.prompt_variable_error = await dialog.getByRole('alert').first().innerText()
  await setViewport(1440, 900, 'light')
  await shot('production_resource_prompt_create_invalid_1440_light')
  await setViewport(390, 844, 'light')
  await shot('production_resource_prompt_create_invalid_390_light')
  await setViewport(1440, 900, 'light')
  await dialog
    .getByLabel('提示词内容')
    .fill('请围绕 {{topic}} 为 {{audience}} 输出周报，并在结尾复盘 {{ topic }}。')
  await dialog.getByLabel('topic 出现 2 次').waitFor()
  results.checks.prompt_variable_chips = await dialog.locator('[aria-label*="出现"]').count()
  await shot('production_resource_prompt_create_valid_1440_light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'detached' })

  // Prompt edit dialog
  await page.getByRole('button', { name: /编辑提示词.*周报生成/ }).click()
  dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await dialog.getByLabel('weekly_data 出现 1 次').waitFor()
  await shot('production_resource_prompt_edit_1440_light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'detached' })

  // References dialog
  await page.getByRole('button', { name: /查看提示词 周报生成 的引用智能体（1）/ }).click()
  dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await dialog.getByText('需求分析助手').waitFor()
  results.checks.reference_dialog_title = await dialog
    .getByText('引用「周报生成」的智能体')
    .innerText()
  await setViewport(1440, 900, 'light')
  await shot('production_resource_references_1440_light')
  await setViewport(390, 844, 'light')
  await shot('production_resource_references_390_light')
  await setViewport(1440, 900, 'light')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })

  // Skill create dialog
  await page.getByRole('tab', { name: /^技能/ }).click()
  await page.getByText('需求拆解', { exact: true }).waitFor()
  await page.getByRole('button', { name: '新建技能' }).first().click()
  dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await dialog.getByLabel('技能名称').fill('复盘整理')
  await dialog.getByLabel('技能说明').fill('整理本周结论并生成下周行动项')
  await dialog
    .getByLabel('技能内容')
    .fill('# 复盘整理\n\n## 步骤\n1. 汇总本周结论；\n2. 列出下周行动项与负责人。')
  await shot('production_resource_skill_create_1440_light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'detached' })

  // Batch management mode
  await page.getByRole('button', { name: '批量管理' }).click()
  await page.getByRole('button', { name: /选择技能.*需求拆解/ }).click()
  await page.getByRole('button', { name: /选择技能.*销售周报/ }).click()
  await page.getByText('已选 2 项').waitFor()
  results.checks.batch_bar = await page.getByRole('region', { name: '批量操作' }).innerText()
  await shot('production_resource_batch_1440_light')
  await page.getByRole('button', { name: '退出批量管理' }).click()

  // Production tools tab and dialogs
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => {
    try {
      window.localStorage.setItem('agentstudio.theme', 'light')
    } catch {}
    document.documentElement.dataset.theme = 'light'
  })
  await page.getByRole('tab', { name: /^工具/ }).click()
  await page.getByText('天气查询', { exact: true }).waitFor()
  results.checks.tools_cards = await page.locator('article').count()
  results.checks.tools_summary = await page.getByText(/共 4 项工具/).innerText()
  results.checks.tools_custom_meta = await page
    .locator('article')
    .filter({ hasText: '天气查询' })
    .locator('[class*="cardMeta"]')
    .innerText()
  await matrix('production_resources_tools')

  await page.getByRole('button', { name: '新建工具' }).first().click()
  dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await dialog.getByLabel('工具名称').fill('发货查询')
  await dialog.getByRole('radio', { name: /自定义工具/ }).check()
  await dialog.getByLabel('工具 1 名称').fill('track_order')
  await dialog.getByLabel('工具 1 说明').fill('查询订单物流轨迹')
  await dialog.getByLabel('工具 1 路径').fill('/track')
  await dialog.getByRole('button', { name: '创建工具' }).click()
  results.checks.tool_custom_required_error = await dialog
    .getByText('请填写 HTTPS Base URL')
    .innerText()
  await dialog.getByLabel('工具 Base URL').fill('https://logistics.example.com')
  await setViewport(1440, 900, 'light')
  await shot('production_resource_tool_custom_create_1440_light')
  await setViewport(390, 844, 'light')
  await shot('production_resource_tool_custom_create_390_light')
  await setViewport(1440, 900, 'light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'detached' })

  await page.getByRole('button', { name: '新建工具' }).first().click()
  dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await dialog.getByLabel('工具名称').fill('搜索接口')
  await dialog.getByRole('radio', { name: /OpenAPI 工具/ }).check()
  await dialog.getByLabel('工具鉴权方式').selectOption('none')
  await dialog.getByRole('button', { name: '创建工具' }).click()
  results.checks.tool_openapi_required_error = await dialog
    .getByText('请粘贴 OpenAPI / Swagger 文档内容')
    .innerText()
  await dialog
    .getByLabel('OpenAPI 文档内容')
    .fill(
      'openapi: 3.0.3\ninfo:\n  title: Search\n  version: 1.0.0\npaths:\n  /search:\n    get:\n      operationId: search\n      responses:\n        "200":\n          description: ok\n',
    )
  await shot('production_resource_tool_openapi_create_1440_light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'detached' })

  await page.getByRole('button', { name: '编辑工具 天气查询' }).click()
  dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await dialog.getByText('自定义工具').first().waitFor()
  results.checks.tool_edit_auth_note = await dialog
    .getByText(/自定义工具/)
    .first()
    .innerText()
  await shot('production_resource_tool_edit_1440_light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'detached' })

  // Production MCP tab, batch restriction and create dialog
  await page.getByRole('tab', { name: /^MCP 服务/ }).click()
  await page.getByText('知识检索服务', { exact: true }).waitFor()
  results.checks.mcp_cards = await page.locator('article').count()
  results.checks.mcp_summary = await page.getByText(/共 2 项MCP 服务/).innerText()
  results.checks.mcp_pending_badges = await page.getByText('待连接', { exact: true }).count()
  await matrix('production_resources_mcp')

  await page.getByRole('button', { name: '批量管理' }).click()
  await page.getByLabel('全选当前列表').check()
  results.checks.mcp_batch_restriction = await page
    .getByText('MCP 连接状态由真实连接维护，不支持批量启停')
    .innerText()
  results.checks.mcp_batch_enable_disabled = await page
    .getByRole('button', { name: '批量启用' })
    .isDisabled()
  await shot('production_resource_mcp_batch_1440_light')
  await page.getByRole('button', { name: '退出批量管理' }).click()

  await page.getByRole('button', { name: '新建MCP 服务' }).first().click()
  dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await dialog.getByLabel('MCP 服务名称').fill('工单服务')
  await dialog.getByLabel('MCP 服务说明').fill('通过 OAuth 2.0 访问工单系统')
  await dialog.getByLabel('MCP 服务地址').fill('https://tickets.example.com/mcp')
  await dialog.getByLabel('MCP 鉴权方式').selectOption('oauth2')
  await dialog.getByLabel('OAuth Client ID').fill('agentstudio-ticket-client')
  await dialog.getByLabel('OAuth Scopes').fill('read:tickets')
  await setViewport(1440, 900, 'light')
  await shot('production_resource_mcp_oauth_create_1440_light')
  await dialog.getByRole('button', { name: '取消' }).click()
  await dialog.waitFor({ state: 'detached' })

  // Prototype comparison
  const protoContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  const proto = await protoContext.newPage()
  proto.setDefaultTimeout(15000)
  await proto.goto('file://' + PROTOTYPE, { waitUntil: 'load' })
  await proto.waitForTimeout(500)
  const protoShot = async (name) => {
    await proto.waitForTimeout(220)
    await proto.screenshot({ path: `${PROTO_OUT}/${name}.png` })
    results.screenshots.push(name)
  }
  await proto.evaluate(() => {
    showView('resources')
    setResourceTab('skills', false)
    renderResources()
  })
  await proto.waitForTimeout(300)
  await proto.setViewportSize({ width: 1440, height: 900 })
  await proto.evaluate(() => setTheme('light'))
  await protoShot('prototype_resources_skills_1440_light')
  await proto.evaluate(() => setTheme('dark'))
  await protoShot('prototype_resources_skills_1440_dark')
  await proto.setViewportSize({ width: 390, height: 844 })
  await proto.evaluate(() => setTheme('light'))
  await protoShot('prototype_resources_skills_390_light')
  await proto.setViewportSize({ width: 1440, height: 900 })
  await proto.evaluate(() => setTheme('light'))
  await proto.evaluate(() => {
    setResourceTab('prompts', false)
    renderResources()
  })
  await protoShot('prototype_resources_prompts_1440_light')
  await proto.evaluate(() => openResourceModal('prompts', null))
  await protoShot('prototype_resource_prompt_create_1440_light')
  await proto.evaluate(() => closeModal())
  await proto.evaluate(() => {
    setResourceTab('skills', false)
    renderResources()
    openResourceRefs('skills', 'skill_req')
  })
  await protoShot('prototype_resource_references_1440_light')
  await proto.evaluate(() => closeModal())
  await proto.evaluate(() => openResourceModal('skills', 'skill_req'))
  await protoShot('prototype_resource_skill_edit_1440_light')
  await proto.evaluate(() => closeModal())
  await proto.evaluate(() => {
    setResourceTab('tools', false)
    renderResources()
  })
  await protoShot('prototype_resources_tools_1440_light')
  await proto.evaluate(() => openResourceModal('tools', null))
  await protoShot('prototype_resource_tool_create_1440_light')
  await proto.evaluate(() => closeModal())
  await proto.evaluate(() => {
    setResourceTab('mcp', false)
    renderResources()
  })
  await protoShot('prototype_resources_mcp_1440_light')
  await proto.evaluate(() => openConnectorModal(null))
  await protoShot('prototype_resource_mcp_create_1440_light')
  await proto.evaluate(() => closeModal())
  await protoContext.close()

  results.checks.no_console_errors = results.console_errors.length === 0
  results.checks.no_page_errors = results.page_errors.length === 0
  results.checks.no_http_failures = results.http_failures.length === 0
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
        checks: results.checks,
        error: results.error,
      },
      null,
      2,
    ),
  )
}
