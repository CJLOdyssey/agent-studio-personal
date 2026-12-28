import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHmac, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

// End-to-end visual, responsive, keyboard and axe audit across all product pages.
// Requires local API/web preview plus PostgreSQL/Redis/Vault/MinIO (and data worker for CSV export).
// Usage: node scripts/m5_02_visual_a11y_audit.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.M5_02_OUT ?? ROOT + '/docs/visual_baselines/m5_02'
const WEB = process.env.M5_02_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.M5_02_API_URL ?? 'http://127.0.0.1:18082'
const PROTOTYPE =
  process.env.M5_02_PROTOTYPE ??
  new URL('../docs/prototype/prototype_baseline.html', import.meta.url).pathname
const requireWeb = createRequire(ROOT + '/apps/web/package.json')
const { chromium } = requireWeb('@playwright/test')
const axe = requireWeb('axe-core')
const apiRequire = createRequire(ROOT + '/apps/api/package.json')
const { Pool } = apiRequire('pg')
const { Redis } = apiRequire('ioredis')

const env = {}
for (const line of readFileSync(ROOT + '/.env.test', 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
  if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '')
}
const PROTO_OUT = process.env.PROTOTYPE_SCREENS_OUT ?? `${ROOT}/tmp/prototype_screens/m5_02`
mkdirSync(PROTO_OUT, { recursive: true })
mkdirSync(OUT, { recursive: true })

const stamp = Date.now().toString(36)
const VIEWPORTS = [
  { name: '1440', width: 1440, height: 900 },
  { name: '1280', width: 1280, height: 800 },
  { name: '1024', width: 1024, height: 768 },
  { name: '768', width: 768, height: 1024 },
  { name: '390', width: 390, height: 844 },
]
const SCREENSHOT_VIEWPORTS = [
  { name: '1440_light', width: 1440, height: 900, theme: 'light' },
  { name: '390_light', width: 390, height: 844, theme: 'light' },
  { name: '1440_dark', width: 1440, height: 900, theme: 'dark' },
  { name: '390_dark', width: 390, height: 844, theme: 'dark' },
]
const results = {
  started_at: new Date().toISOString(),
  stamp,
  screenshots: [],
  scenarios: {},
  keyboard: {},
  seeded: {},
  console_errors: [],
  page_errors: [],
  http_failures: [],
  summary: {},
}
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
const adminPool = new Pool({ connectionString: env.MIGRATION_DATABASE_URL, max: 4 })
let auth = null
let browser
const failures = []

function fail(message, detail) {
  failures.push({ message, detail })
}

function check(name, ok, detail) {
  results.keyboard[name] = ok
  if (!ok) fail(`keyboard:${name}`, detail)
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
    const attrText = String(entry).slice(String(entry).indexOf(';'))
    const pathMatch = attrText.match(/;\s*Path=([^;]+)/i)
    cookies.push({
      name: nameValue.slice(0, eq),
      value: decodeURIComponent(nameValue.slice(eq + 1)),
      path: pathMatch ? pathMatch[1].trim() : '/',
      domain: '127.0.0.1',
    })
  }
  return { email, accessToken: res.json?.access_token, user: res.json?.user, cookies }
}

async function sendCode(email) {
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
  return ip
}

async function codeFor(email) {
  const emailHashHex = createHmac('sha256', env.EMAIL_HMAC_KEY).update(email).digest('hex')
  const raw = await redis.get(`auth:code:${emailHashHex}`)
  if (!raw) throw new Error('login code missing')
  const record = JSON.parse(raw)
  for (let i = 0; i < 1_000_000; i += 1) {
    const candidate = String(i).padStart(6, '0')
    const digest = createHmac('sha256', env.EMAIL_HMAC_KEY)
      .update(`email_code:login:${emailHashHex}:${candidate}`)
      .digest('hex')
    if (digest === record.hash) return candidate
  }
  throw new Error('login code not found')
}

async function loginFresh(email) {
  const ip = await sendCode(email)
  const code = await codeFor(email)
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

async function seed() {
  auth = await loginFresh(`visual.m502.${stamp}@example.test`)
  results.seeded.user_id = auth.user.id

  const providerRes = await apiCall('/v1/providers', {
    method: 'POST',
    body: JSON.stringify({
      vendor_option: 'custom_openai_compatible',
      alias: '验收上游',
      base_url: env.PROVIDER_1_BASE_URL || 'https://api.deepseek.com/v1',
      api_key: env.PROVIDER_1_API_KEY || 'sk-m502-placeholder',
      verify: false,
    }),
  })
  if (![200, 201].includes(providerRes.status))
    throw new Error(`provider ${providerRes.status} ${providerRes.text.slice(0, 160)}`)
  const provider = providerRes.json?.provider ?? providerRes.json
  await adminPool.query(
    `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
    [provider.id],
  )
  const createModel = async (payload) => {
    const res = await apiCall('/v1/models', { method: 'POST', body: JSON.stringify(payload) })
    if (res.status !== 201) throw new Error(`model ${res.status} ${res.text.slice(0, 160)}`)
    return res.json?.model ?? res.json
  }
  const embedding = await createModel({
    name: '文本嵌入模型',
    provider_id: provider.id,
    model_key: env.PROVIDER_1_EMBEDDING_MODEL || 'embedding-model',
    type: 'embedding',
    embedding_dim: 4096,
    status: 'enabled',
  })
  const chat = await createModel({
    name: '验收对话模型',
    provider_id: provider.id,
    model_key: `chat-${stamp}`,
    type: 'chat',
    capabilities: {
      supports_streaming: true,
      context_window: 128000,
      max_output_tokens: 4096,
      supports_temperature: true,
      temperature_min: 0.2,
      temperature_max: 1.2,
      temperature_step: 0.1,
      supports_reasoning: true,
    },
    status: 'enabled',
  })
  const settingsGet = await apiCall('/v1/settings')
  const settingsPatch = await apiCall('/v1/settings', {
    method: 'PATCH',
    headers: { 'If-Match': String(settingsGet.json.version) },
    body: JSON.stringify({
      default_model_id: chat.id,
      monthly_token_budget: 120000,
      budget_hard_limit: true,
      global_instructions: '先给结论，再列出证据与下一步行动。',
      confirm: true,
    }),
  })
  if (settingsPatch.status !== 200) throw new Error(`settings ${settingsPatch.status}`)

  const kbRes = await apiCall('/v1/knowledge-bases', {
    method: 'POST',
    body: JSON.stringify({
      name: '产品知识库',
      description: '产品功能、使用说明与常见问题',
      embedding_model_id: embedding.id,
      agent_model_id: chat.id,
    }),
  })
  if (kbRes.status !== 201) throw new Error(`kb ${kbRes.status} ${kbRes.text.slice(0, 160)}`)
  const kb = kbRes.json
  await apiCall('/v1/knowledge-bases', {
    method: 'POST',
    body: JSON.stringify({
      name: '售后政策库',
      description: '退款、换货与保修政策',
      embedding_model_id: embedding.id,
      agent_model_id: chat.id,
    }),
  })

  const agentRes = await apiCall('/v1/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: '需求分析助手',
      description: '梳理需求要点，生成结构化需求说明与验收清单',
    }),
  })
  if (agentRes.status !== 201) throw new Error(`agent ${agentRes.status}`)
  const agent = agentRes.json?.agent ?? agentRes.json
  const agentPatch = await apiCall(`/v1/agents/${agent.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      version: 1,
      system_prompt:
        '你是需求分析助手。请先澄清目标用户、使用场景与约束，再输出结构化需求说明和可验证的验收标准。',
      model_id: chat.id,
      model_params: { thinking_level: 'high', temperature: 0.7, max_tokens: 4096 },
      history_turns: 8,
      kb_ids: [kb.id],
    }),
  })
  if (agentPatch.status !== 200) throw new Error(`agent patch ${agentPatch.status}`)
  await apiCall('/v1/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: '客服质检助手',
      description: '对照售后政策检查客服回复是否准确合规',
    }),
  })

  const createResource = async (payload) => {
    const res = await apiCall('/v1/resources', { method: 'POST', body: JSON.stringify(payload) })
    if (res.status !== 201) throw new Error(`resource ${res.status} ${res.text.slice(0, 160)}`)
    return res.json
  }
  await createResource({
    type: 'skill',
    name: '需求拆解',
    description: '把用户描述拆成目标、用户故事、验收标准与风险',
    content:
      '# 需求拆解\n\n## 步骤\n1. 识别目标与用户；\n2. 输出用户故事与验收标准；\n3. 列出风险与待确认项。',
  })
  await createResource({
    type: 'prompt',
    name: '周报生成',
    description: '按渠道汇总数据并生成周报草稿',
    content:
      '你是一名销售运营分析师。\n\n输入：{{weekly_data}}\n要求：按渠道给出关键结论与下周建议。',
  })
  await createResource({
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
  await createResource({
    type: 'mcp',
    name: '知识检索服务',
    description: '内部知识库 MCP 服务（API Key 鉴权）',
    transport: 'streamable_http',
    url: 'https://mcp.example.com/mcp',
    auth: { type: 'api_key', location: 'header', key_name: 'Authorization', value: 'test-mcp-key' },
  })

  const projectRes = await apiCall('/v1/projects', {
    method: 'POST',
    body: JSON.stringify({
      name: '客户成功复盘',
      description: '汇总续费风险与客户成功动作',
      instructions: '先给结论，再列证据与下一步负责人。',
    }),
  })
  if (projectRes.status !== 201) throw new Error(`project ${projectRes.status}`)
  const project = projectRes.json
  await apiCall(`/v1/projects/${project.id}/memories`, {
    method: 'POST',
    body: JSON.stringify({ content: '周报先给结论，控制在三条以内' }),
  })
  const form = new FormData()
  form.append('purpose', 'project_file')
  form.append(
    'file',
    new Blob(['# 客户成功复盘资料\n\n续费风险名单与动作记录。'], { type: 'text/markdown' }),
    'customer-success-notes.md',
  )
  const uploadRes = await apiCall('/v1/files', { method: 'POST', body: form })
  if (uploadRes.status === 201) {
    await apiCall(`/v1/projects/${project.id}/files`, {
      method: 'POST',
      body: JSON.stringify({ file_id: uploadRes.json.id }),
    })
  }

  const todoBodies = [
    { title: '整理续费风险名单', status: 'doing', priority: 'high', due_date: '2026-12-24' },
    { title: '核对本周客户回访记录', status: 'todo', priority: 'medium', due_date: '2026-12-26' },
    { title: '归档上月复盘纪要', status: 'done', priority: 'low', due_date: '2026-12-20' },
  ]
  const todos = []
  for (const body of todoBodies) {
    const res = await apiCall('/v1/todos', {
      method: 'POST',
      body: JSON.stringify({ ...body, project_id: project.id, repeat: 'none', subtasks: [] }),
    })
    if (res.status !== 201) throw new Error(`todo ${res.status} ${res.text.slice(0, 160)}`)
    todos.push(res.json)
  }

  const convRes = await adminPool.query(
    `INSERT INTO conversations (user_id, project_id, title, status, created_at, updated_at)
     VALUES ($1, $2, '客户续费复盘讨论', 'idle', now() - interval '2 hours', now())
     RETURNING id`,
    [auth.user.id, project.id],
  )
  const conversationId = convRes.rows[0].id
  await adminPool.query(
    `INSERT INTO messages (user_id, conversation_id, role, content, status, finish_reason,
                           model_name_snapshot, created_at, updated_at)
     VALUES
       ($1, $2, 'user', '请整理本周客户续费风险，并给出下一步跟进建议。', 'complete', NULL, NULL,
        now() - interval '2 hours', now() - interval '2 hours'),
       ($1, $2, 'assistant', '## 续费风险摘要\\n\\n- 高风险客户 2 家，集中在到期前 14 天\\n- 建议优先安排客户成功回访\\n- 本周内确认续费方案与负责人\\n\\n> 依据客户成功复盘项目资料整理。',
        'complete', 'stop', '验收对话模型', now() - interval '119 minutes', now() - interval '119 minutes')`,
    [auth.user.id, conversationId],
  )
  const homeConvRes = await adminPool.query(
    `INSERT INTO conversations (user_id, title, status, created_at, updated_at)
     VALUES ($1, '本周销售数据整理', 'idle', now() - interval '1 day', now() - interval '1 day')
     RETURNING id`,
    [auth.user.id],
  )
  const homeConversationId = homeConvRes.rows[0].id

  const taskRes = await apiCall('/v1/scheduled-tasks', {
    method: 'POST',
    body: JSON.stringify({
      name: '客户成功周报',
      project_id: project.id,
      schedule_preset: 'weekdays_0900',
      prompt: '汇总客户成功风险并输出周报',
    }),
  })
  if (taskRes.status !== 201)
    throw new Error(`task ${taskRes.status} ${taskRes.text.slice(0, 160)}`)
  const task = taskRes.json
  await adminPool.query(
    `INSERT INTO task_runs
       (user_id, task_id, status, trigger, attempt, idempotency_key, scheduled_for,
        queued_at, started_at, finished_at, duration_ms, summary, conversation_id)
     VALUES ($1, $2, 'succeeded', 'manual', 1, $3, now(), now(), now(), now(), 1250, $4, $5)`,
    [auth.user.id, task.id, `m502-visual-${stamp}`, '已生成客户成功周报与对话。', conversationId],
  )

  const artifactRes = await apiCall('/v1/artifacts', {
    method: 'POST',
    body: JSON.stringify({
      name: '客户续费周报',
      project_id: project.id,
      content:
        '# 客户续费周报\n\n## 本周结论\n\n- 续费风险客户 2 家，已安排回访\n- 客户成功动作按计划推进\n\n## 下一步\n\n1. 周五前确认续费方案\n2. 更新客户跟进记录',
      source_todo_id: todos[0].id,
    }),
  })
  if (artifactRes.status !== 201) throw new Error(`artifact ${artifactRes.status}`)
  await apiCall('/v1/artifacts', {
    method: 'POST',
    body: JSON.stringify({
      name: '运营复盘',
      content: '# 运营复盘\n\n本季度聚焦线上商城、线下门店与社群团购三个渠道。',
    }),
  })

  for (const [type, title, body] of [
    ['success', '周报已生成', '定时任务「客户成功周报」已执行完成。'],
    ['info', '用量提醒', '本月 Token 用量已更新，可前往用量统计查看明细。'],
    ['warning', '预算提示', '本月 Token 预算已使用超过 50%，请留意用量变化。'],
  ]) {
    await adminPool.query(
      `INSERT INTO notifications (user_id, type, title, body, created_at)
       VALUES ($1, $2, $3, $4, now() - interval '10 minutes')`,
      [auth.user.id, type, title, body],
    )
  }

  const usageFixtures = [
    {
      days: 0,
      source: 'chat',
      model: chat,
      input: 4200,
      output: 980,
      estimated: false,
      cost: 0.0156,
      status: 'succeeded',
    },
    {
      days: 0,
      source: 'agent_trial',
      model: chat,
      input: 1800,
      output: 600,
      estimated: false,
      cost: 0.0092,
      status: 'succeeded',
    },
    {
      days: 1,
      source: 'chat',
      model: chat,
      input: 5200,
      output: 1300,
      estimated: false,
      cost: 0.021,
      status: 'succeeded',
    },
    {
      days: 2,
      source: 'chat',
      model: chat,
      input: 2600,
      output: 700,
      estimated: true,
      cost: 0.0088,
      status: 'succeeded',
    },
    {
      days: 4,
      source: 'scheduled_task',
      model: chat,
      input: 3200,
      output: 900,
      estimated: false,
      cost: 0.0124,
      status: 'succeeded',
    },
    {
      days: 6,
      source: 'model_test',
      model: chat,
      input: 500,
      output: 120,
      estimated: false,
      cost: 0.0021,
      status: 'succeeded',
    },
    {
      days: 3,
      source: 'kb_ingest_embedding',
      model: embedding,
      input: 9000,
      output: 0,
      estimated: true,
      cost: 0.0018,
      status: 'succeeded',
    },
    {
      days: 8,
      source: 'kb_query_embedding',
      model: embedding,
      input: 4000,
      output: 0,
      estimated: true,
      cost: 0.0008,
      status: 'succeeded',
    },
    {
      days: 2,
      source: 'model_test',
      model: chat,
      input: 300,
      output: 0,
      estimated: false,
      cost: 0.0005,
      status: 'failed',
    },
  ]
  for (const item of usageFixtures) {
    await adminPool.query(
      `INSERT INTO usage_events
         (user_id, ts, model_id, model_name, provider_name, source, input_tokens, output_tokens,
          calls, usage_estimated, cost_estimate, status)
       VALUES ($1, now() - ($2 || ' days')::interval, $3, $4, '验收上游', $5::usage_source,
               $6, $7, 1, $8, $9, $10::usage_status)`,
      [
        auth.user.id,
        item.days,
        item.model.id,
        item.model.name,
        item.source,
        item.input,
        item.output,
        item.estimated,
        item.cost,
        item.status,
      ],
    )
  }

  const eventsRes = await apiCall('/v1/usage/events?range=month&limit=3')
  const eventsJson = eventsRes.json
  const eventsOk =
    eventsRes.status === 200 &&
    Array.isArray(eventsJson?.items) &&
    eventsJson.items.length === 3 &&
    typeof eventsJson.next_cursor === 'string'
  if (!eventsOk)
    fail('usage_events_api', { status: eventsRes.status, body: eventsRes.text.slice(0, 200) })
  const modelFilterRes = await apiCall(
    `/v1/usage/events?range=month&limit=50&model=${encodeURIComponent('验收对话模型')}`,
  )
  const modelFiltered = modelFilterRes.json?.items ?? []
  const modelFilterOk =
    modelFilterRes.status === 200 &&
    modelFiltered.length > 0 &&
    modelFiltered.every((item) => item.model_name === '验收对话模型')
  if (!modelFilterOk) fail('usage_events_model_filter', { status: modelFilterRes.status })
  const sourceFilterRes = await apiCall('/v1/usage/events?range=month&limit=50&source=chat')
  const sourceFiltered = sourceFilterRes.json?.items ?? []
  const sourceFilterOk =
    sourceFilterRes.status === 200 &&
    sourceFiltered.length > 0 &&
    sourceFiltered.every((item) => item.source === 'chat')
  if (!sourceFilterOk) fail('usage_events_source_filter', { status: sourceFilterRes.status })
  results.usage_api = {
    events_status: eventsRes.status,
    page_items: eventsJson?.items?.length ?? 0,
    next_cursor: Boolean(eventsJson?.next_cursor),
    model_filter_count: modelFiltered.length,
    source_filter_count: sourceFiltered.length,
  }

  Object.assign(results.seeded, {
    provider_id: provider.id,
    chat_model_id: chat.id,
    embedding_model_id: embedding.id,
    kb_id: kb.id,
    agent_id: agent.id,
    project_id: project.id,
    conversation_id: conversationId,
    home_conversation_id: homeConversationId,
    task_id: task.id,
    artifact_id: artifactRes.json.id,
  })
}

function scenarios() {
  const s = results.seeded
  return [
    { name: 'chat_home', path: '/chat', waitSelector: '#chat-input-home' },
    { name: 'chat_thread', path: `/chat/${s.conversation_id}`, waitText: '续费风险摘要' },
    { name: 'workspace_list', path: '/workspace', waitText: '整理续费风险名单' },
    {
      name: 'workspace_board',
      path: '/workspace',
      waitText: '整理续费风险名单',
      prepare: async (page) => {
        await page.getByRole('button', { name: '看板', exact: true }).click()
        await page.waitForTimeout(250)
      },
    },
    {
      name: 'workspace_calendar',
      path: '/workspace',
      waitText: '整理续费风险名单',
      prepare: async (page) => {
        await page.getByRole('button', { name: '日历', exact: true }).click()
        await page.waitForTimeout(250)
      },
    },
    { name: 'workspace_projects', path: '/workspace?tab=projects', waitText: '客户成功复盘' },
    {
      name: 'project_detail',
      path: `/workspace/projects/${s.project_id}`,
      waitText: '客户成功复盘',
    },
    { name: 'workspace_scheduled', path: '/workspace?tab=scheduled', waitText: '客户成功周报' },
    { name: 'workspace_artifacts', path: '/workspace?tab=artifacts', waitText: '客户续费周报' },
    { name: 'agents_list', path: '/agents', waitText: '需求分析助手' },
    { name: 'agent_detail', path: `/agents/${s.agent_id}`, waitText: '需求分析助手' },
    { name: 'knowledge_list', path: '/knowledge', waitText: '产品知识库' },
    { name: 'kb_detail_files', path: `/knowledge/${s.kb_id}`, waitText: '产品知识库' },
    { name: 'kb_detail_search', path: `/knowledge/${s.kb_id}?tab=search`, waitText: '产品知识库' },
    { name: 'resources_skills', path: '/resources', waitText: '需求拆解' },
    { name: 'resources_prompts', path: '/resources?tab=prompts', waitText: '周报生成' },
    { name: 'resources_tools', path: '/resources?tab=tools', waitText: '天气查询' },
    { name: 'resources_mcp', path: '/resources?tab=mcp', waitText: '知识检索服务' },
    { name: 'models_list', path: '/models', waitSelector: 'table tbody tr' },
    {
      name: 'models_providers',
      path: '/models?tab=providers',
      waitSelector: 'article:has-text("验收上游")',
    },
    { name: 'usage', path: '/usage', waitText: '估算费用' },
    { name: 'notifications', path: '/notifications', waitText: '周报已生成' },
    { name: 'settings', path: '/settings', waitText: '系统设置' },
    { name: 'audit', path: '/settings/audit', waitText: '操作记录' },
    {
      name: 'usage_budget_modal',
      path: '/usage',
      waitText: '估算费用',
      modal: true,
      prepare: async (page) => {
        await page.getByRole('button', { name: '设置预算', exact: true }).click()
        await page.getByRole('dialog', { name: '设置月度预算' }).waitFor()
      },
    },
    {
      name: 'kb_create_modal',
      path: '/knowledge',
      waitText: '产品知识库',
      modal: true,
      prepare: async (page) => {
        await page
          .getByRole('button', { name: /新建知识库/ })
          .first()
          .click()
        await page.getByRole('dialog', { name: '创建知识库' }).waitFor()
      },
    },
    {
      name: 'tool_create_modal',
      path: '/resources?tab=tools',
      waitText: '天气查询',
      modal: true,
      prepare: async (page) => {
        await page.getByRole('button', { name: '新建工具' }).first().click()
        await page.getByRole('dialog', { name: '新建工具' }).waitFor()
      },
    },
  ]
}

async function setTheme(page, theme) {
  await page.evaluate((value) => {
    try {
      window.localStorage.setItem('agentstudio.theme', value)
    } catch {}
    document.documentElement.dataset.theme = value
    document.documentElement.dataset.themePreference = value
  }, theme)
  await page.waitForTimeout(180)
}

function attachErrorCollectors(page) {
  const isAuthPath = (path) =>
    path === '/login' ||
    path.startsWith('/login/') ||
    path === '/register' ||
    path.startsWith('/register/') ||
    path === '/reset-password' ||
    path.startsWith('/reset-password/')
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    let pagePath = ''
    try {
      pagePath = new URL(page.url()).pathname
    } catch {}
    const text = msg.text()
    if (isAuthPath(pagePath) && /status of 401/.test(text)) return
    results.console_errors.push({ url: page.url(), text: text.slice(0, 300) })
  })
  page.on('pageerror', (err) => {
    results.page_errors.push({ url: page.url(), text: err.message.slice(0, 300) })
  })
  page.on('response', (res) => {
    let url
    try {
      url = new URL(res.url())
    } catch {
      return
    }
    if (!url.pathname.startsWith('/v1/') || res.status() < 400) return
    let pagePath = ''
    try {
      pagePath = new URL(page.url()).pathname
    } catch {}
    if (isAuthPath(pagePath) && url.pathname === '/v1/auth/refresh' && res.status() === 401) return
    results.http_failures.push({
      url: page.url(),
      status: res.status(),
      method: res.request().method(),
      path: url.pathname + url.search,
    })
  })
}

async function collectLayout(page, viewport, modal) {
  return page.evaluate(
    ({ width, modal }) => {
      const root = document.documentElement
      const body = document.body
      const main = document.querySelector('#main-content')
      const content = main?.firstElementChild
      const sidebar = document.querySelector('aside[aria-label="侧栏"]')
      const topbar = document.querySelector('header')
      const sidebarRect = sidebar?.getBoundingClientRect()
      const topbarRect = topbar?.getBoundingClientRect()
      const contentStyle = content ? getComputedStyle(content) : null
      const sidebarStyle = sidebar ? getComputedStyle(sidebar) : null
      const offCanvasSidebar =
        Boolean(sidebarRect) && sidebarStyle?.position === 'fixed' && sidebarRect.left < -1

      const isScrollableX = (el) => {
        let node = el.parentElement
        while (node && node !== body && node !== root) {
          const style = getComputedStyle(node)
          if (
            (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
            node.scrollWidth > node.clientWidth + 1
          ) {
            return true
          }
          node = node.parentElement
        }
        return false
      }
      const visible = (el) => {
        const style = getComputedStyle(el)
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          Number(style.opacity) === 0
        )
          return false
        const rect = el.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
      }
      const labelOf = (el) => {
        const text = (
          el.getAttribute('aria-label') ||
          el.textContent ||
          el.getAttribute('placeholder') ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim()
        return text.slice(0, 80)
      }
      const offenders = []
      const overflowSelector =
        'a,button,input,select,textarea,h1,h2,h3,p,td,th,[role="button"],[role="tab"],[role="dialog"]'
      for (const el of document.querySelectorAll(overflowSelector)) {
        if (!visible(el)) continue
        if (offCanvasSidebar && sidebar?.contains(el)) continue
        const rect = el.getBoundingClientRect()
        if (rect.right > window.innerWidth + 1 || rect.left < -1) {
          if (isScrollableX(el)) continue
          offenders.push({
            tag: el.tagName.toLowerCase(),
            label: labelOf(el),
            left: Math.round(rect.left * 10) / 10,
            right: Math.round(rect.right * 10) / 10,
            width: Math.round(rect.width * 10) / 10,
          })
          if (offenders.length >= 8) break
        }
      }
      const clippedControls = []
      for (const el of document.querySelectorAll('button,a[href],input,select,textarea')) {
        if (!visible(el)) continue
        if (offCanvasSidebar && sidebar?.contains(el)) continue
        const rect = el.getBoundingClientRect()
        if (rect.width <= 1 && rect.height <= 1) continue
        if (rect.width < 8 || rect.height < 8) {
          clippedControls.push({
            tag: el.tagName.toLowerCase(),
            label: labelOf(el),
            w: rect.width,
            h: rect.height,
          })
        }
      }
      const dialog = document.querySelector('[role="dialog"]')
      return {
        viewport: width,
        page_overflow:
          root.scrollWidth > root.clientWidth + 1 || body.scrollWidth > root.clientWidth + 1,
        scroll_width: root.scrollWidth,
        client_width: root.clientWidth,
        modal_overflow: modal && dialog ? dialog.scrollWidth > dialog.clientWidth + 1 : false,
        offenders,
        clipped_controls: clippedControls.slice(0, 8),
        sidebar_width: sidebarRect ? Math.round(sidebarRect.width) : null,
        sidebar_position: sidebarStyle?.position ?? null,
        topbar_height: topbarRect ? Math.round(topbarRect.height) : null,
        content_padding_left: contentStyle
          ? Math.round(Number.parseFloat(contentStyle.paddingLeft))
          : null,
        content_padding_right: contentStyle
          ? Math.round(Number.parseFloat(contentStyle.paddingRight))
          : null,
      }
    },
    { width: viewport.width, modal },
  )
}

async function runAxe(page) {
  let exists = await page.evaluate(() => typeof window.axe !== 'undefined').catch(() => false)
  if (!exists) {
    await page.addScriptTag({ content: axe.source }).catch(() => undefined)
    exists = await page.evaluate(() => typeof window.axe !== 'undefined').catch(() => false)
  }
  if (!exists) return { error: 'axe_not_available', violations: [] }
  const raw = await page.evaluate(async () => {
    const result = await window.axe.run(document, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
      },
    })
    return result.violations.map((item) => ({
      id: item.id,
      impact: item.impact,
      help: item.help,
      nodes: item.nodes.slice(0, 3).map((node) => ({
        target: node.target,
        html: node.html.slice(0, 180),
        failureSummary: node.failureSummary?.slice(0, 220),
      })),
      nodeCount: item.nodes.length,
    }))
  })
  return { violations: raw }
}

function summarizeAxe(scenarioName, viewportName, axeResult) {
  const serious = axeResult.violations.filter((item) =>
    ['serious', 'critical'].includes(item.impact),
  )
  const moderate = axeResult.violations.filter((item) => item.impact === 'moderate')
  const minor = axeResult.violations.filter((item) => item.impact === 'minor')
  if (axeResult.error) fail(`axe:${scenarioName}:${viewportName}`, axeResult.error)
  if (serious.length > 0) {
    fail(`axe_serious:${scenarioName}:${viewportName}`, serious)
  }
  return {
    serious: serious.length,
    moderate: moderate.length,
    minor: minor.length,
    details: serious.slice(0, 3),
  }
}

async function resetScroll(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0)
    for (const el of document.querySelectorAll('main, main *')) {
      if (el.scrollTop > 0) el.scrollTop = 0
    }
  })
}

async function auditScenario(page, scenario) {
  const record = { path: scenario.path, viewports: {}, axe: {}, screenshots: [] }
  const modal = Boolean(scenario.modal)
  await page.setViewportSize({ width: 1440, height: 900 })
  await setTheme(page, 'light')
  await page.goto(WEB + scenario.path, { waitUntil: 'networkidle' })
  try {
    if (scenario.waitText) {
      await page.getByText(scenario.waitText, { exact: false }).first().waitFor({ timeout: 15000 })
    }
    if (scenario.waitSelector) {
      await page.locator(scenario.waitSelector).first().waitFor({ timeout: 15000 })
    }
  } catch (err) {
    console.log(
      'WAITFAIL',
      scenario.name,
      page.url(),
      (await page.locator('body').innerText()).slice(0, 600).replace(/\n+/g, ' | '),
    )
    throw err
  }
  if (scenario.prepare) await scenario.prepare(page)
  await page.waitForTimeout(220)
  await page.evaluate(() => document.fonts?.ready)

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await resetScroll(page)
    await page.waitForTimeout(320)
    const layout = await collectLayout(page, viewport, modal)
    record.viewports[viewport.name] = layout
    const overflowBad = layout.page_overflow || layout.modal_overflow
    if (overflowBad) {
      fail(`overflow:${scenario.name}:${viewport.name}`, {
        page_overflow: layout.page_overflow,
        modal_overflow: layout.modal_overflow,
        scroll_width: layout.scroll_width,
        client_width: layout.client_width,
        offenders: layout.offenders,
      })
    }
    if (layout.offenders.length > 0) {
      fail(`offenders:${scenario.name}:${viewport.name}`, layout.offenders)
    }
    if (layout.clipped_controls.length > 0) {
      fail(`clipped:${scenario.name}:${viewport.name}`, layout.clipped_controls)
    }
    if (!modal && scenario.name !== 'login') {
      if (viewport.width >= 1024) {
        if (!layout.sidebar_width || layout.sidebar_width < 280 || layout.sidebar_width > 320) {
          fail(`sidebar_width:${scenario.name}:${viewport.name}`, layout.sidebar_width)
        }
        if (layout.topbar_height !== 56) {
          fail(`topbar_height:${scenario.name}:${viewport.name}`, layout.topbar_height)
        }
        const chatLayout = scenario.name === 'chat_home' || scenario.name === 'chat_thread'
        const expectedPadding = viewport.width >= 1280 ? 32 : 24
        if (
          !chatLayout &&
          (layout.content_padding_left !== expectedPadding ||
            layout.content_padding_right !== expectedPadding)
        ) {
          fail(`content_padding:${scenario.name}:${viewport.name}`, {
            left: layout.content_padding_left,
            right: layout.content_padding_right,
            expected: expectedPadding,
          })
        }
      }
    }
    if (viewport.width === 1440 || viewport.width === 390) {
      const key = `${viewport.width}_light`
      const axeResult = await runAxe(page)
      record.axe[key] = summarizeAxe(scenario.name, key, axeResult)
      const shotName = `${scenario.name}_${key}.png`
      await page.screenshot({ path: `${OUT}/${shotName}`, fullPage: true, animations: 'disabled' })
      results.screenshots.push(shotName)
      record.screenshots.push(shotName)
    }
  }

  // Dark theme checks at desktop and mobile without reloading (state preserved).
  await page.setViewportSize({ width: 390, height: 844 })
  await setTheme(page, 'dark')
  await resetScroll(page)
  await page.waitForTimeout(180)
  const axe390Dark = await runAxe(page)
  record.axe['390_dark'] = summarizeAxe(scenario.name, '390_dark', axe390Dark)
  if (scenario.name === 'usage' || scenario.name === 'usage_budget_modal') {
    const name = `${scenario.name}_390_dark.png`
    await page.screenshot({ path: `${OUT}/${name}`, fullPage: true, animations: 'disabled' })
    results.screenshots.push(name)
    record.screenshots.push(name)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await resetScroll(page)
  await page.waitForTimeout(180)
  const axe1440Dark = await runAxe(page)
  record.axe['1440_dark'] = summarizeAxe(scenario.name, '1440_dark', axe1440Dark)
  if (scenario.name === 'usage' || scenario.name === 'usage_budget_modal') {
    const name = `${scenario.name}_1440_dark.png`
    await page.screenshot({ path: `${OUT}/${name}`, fullPage: true, animations: 'disabled' })
    results.screenshots.push(name)
    record.screenshots.push(name)
  }
  await setTheme(page, 'light')
  results.scenarios[scenario.name] = record
}

async function capturePrototypeUsage() {
  if (!existsSync(PROTOTYPE)) {
    results.prototype_skipped = true
    return
  }
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  const page = await context.newPage()
  await page.goto('file://' + PROTOTYPE, { waitUntil: 'load' })
  await page.waitForTimeout(500)
  await page.evaluate(() => showView('quota'))
  await page.waitForTimeout(300)
  for (const target of [
    { key: '1440_light', width: 1440, height: 900, theme: 'light' },
    { key: '1440_dark', width: 1440, height: 900, theme: 'dark' },
    { key: '390_light', width: 390, height: 844, theme: 'light' },
    { key: '390_dark', width: 390, height: 844, theme: 'dark' },
  ]) {
    await page.setViewportSize({ width: target.width, height: target.height })
    await page.evaluate((theme) => setTheme(theme), target.theme)
    await page.waitForTimeout(220)
    const name = `prototype_usage_${target.key}.png`
    await page.screenshot({ path: `${PROTO_OUT}/${name}`, fullPage: true, animations: 'disabled' })
    results.screenshots.push(name)
  }
  await context.close()
}

async function runUsageExport(page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await setTheme(page, 'light')
  await page.goto(WEB + '/usage', { waitUntil: 'networkidle' })
  await page.getByText('估算费用').first().waitFor()
  await page.getByRole('button', { name: '导出 CSV' }).click()
  await page.getByText(/已按当前筛选导出 9 条用量记录/).waitFor({ timeout: 45000 })
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.getByRole('link', { name: '下载 CSV' }).click(),
  ])
  const stream = await download.createReadStream()
  const chunks = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk))
  const csv = Buffer.concat(chunks).toString('utf8')
  const lines = csv.trimEnd().split(/\r?\n/)
  const header = lines[0] ?? ''
  const expectedHeader =
    'ts,model_id,model_name,provider_name,source,agent_id,task_id,conversation_id,input_tokens,output_tokens,calls,usage_estimated,cost_estimate,status'
  const formulaFree = lines
    .slice(1)
    .every((line) => !/["',=+\-@]/.test(line.slice(0, 1)) && !line.startsWith('='))
  const ok =
    header === expectedHeader &&
    lines.length - 1 === 9 &&
    csv.includes('验收对话模型') &&
    csv.includes('验收上游') &&
    formulaFree
  results.usage_export = {
    header,
    row_count: lines.length - 1,
    suggested_filename: download.suggestedFilename(),
    formula_free: formulaFree,
    ok,
  }
  if (!ok) fail('usage_export_csv', results.usage_export)
}

async function runKeyboardTests(context) {
  const page = await context.newPage()
  attachErrorCollectors(page)
  page.setDefaultTimeout(20000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(WEB + '/usage', { waitUntil: 'networkidle' })
  await page.getByText('估算费用').first().waitFor()
  const trigger = page.getByRole('button', { name: '设置预算', exact: true }).first()
  await trigger.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: '设置月度预算' })
  await dialog.waitFor()
  const focusInDialog = await page
    .waitForFunction(() => Boolean(document.activeElement?.closest('[role="dialog"]')), null, {
      timeout: 3000,
    })
    .then(() => true)
    .catch(() => false)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  const focusReturned = await trigger.evaluate((el) => document.activeElement === el)
  check('dialog_escape_returns_focus_usage_budget', focusInDialog && focusReturned, {
    focusInDialog,
    focusReturned,
  })

  const userButton = page.getByRole('button', { name: /打开用户菜单/ })
  await userButton.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('menu', { name: '用户菜单' }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('menu', { name: '用户菜单' }).waitFor({ state: 'hidden' })
  const userFocusReturned = await userButton.evaluate((el) => document.activeElement === el)
  check('menu_escape_returns_focus_user_menu', userFocusReturned, { userFocusReturned })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(WEB + '/usage', { waitUntil: 'networkidle' })
  await page.getByText('估算费用').first().waitFor()
  const mobileTrigger = page.getByRole('button', { name: '打开导航菜单' })
  await mobileTrigger.focus()
  await page.keyboard.press('Enter')
  await page.locator('#app-sidebar').waitFor()
  await page.waitForTimeout(250)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(250)
  const mobileFocusReturned = await mobileTrigger.evaluate((el) => document.activeElement === el)
  check('drawer_escape_returns_focus_mobile_menu', mobileFocusReturned, { mobileFocusReturned })

  // Keyboard login with a brand-new account.
  const loginEmail = `visual.m502.keyboard.${stamp}@example.test`
  const loginContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const loginPage = await loginContext.newPage()
  attachErrorCollectors(loginPage)
  loginPage.setDefaultTimeout(20000)
  await loginPage.goto(WEB + '/login/code', { waitUntil: 'networkidle' })
  await loginPage.locator('#code-login-email').focus()
  await loginPage.keyboard.type(loginEmail)
  const focusChecks = []
  const checkFocus = async (expectedId) => {
    const info = await loginPage.evaluate(() => {
      const el = document.activeElement
      const style = el ? getComputedStyle(el) : null
      return {
        id: el?.id ?? '',
        focusVisible: el?.matches?.(':focus-visible') ?? false,
        hasRing:
          Boolean(style) &&
          (style.outlineStyle !== 'none' || (style.boxShadow !== 'none' && style.boxShadow !== '')),
      }
    })
    focusChecks.push({ expectedId, ...info })
    return info.id === expectedId && info.focusVisible && info.hasRing
  }
  await loginPage.keyboard.press('Tab') // #code-login-code
  await checkFocus('code-login-code')
  await loginPage.keyboard.press('Tab') // send button
  const sendButtonFocused = await loginPage.evaluate(
    () => document.activeElement?.textContent?.includes('发送验证码') ?? false,
  )
  await loginPage.keyboard.press('Enter')
  await loginPage.getByText(/验证码已发送至/).waitFor()
  const code = await codeFor(loginEmail)
  // The send button becomes disabled during its cooldown, so focus moves back to the code input explicitly.
  await loginPage.locator('#code-login-code').focus()
  await loginPage.keyboard.type(code)
  await loginPage.keyboard.press('Tab') // checkbox (send button is disabled and skipped)
  const checkboxFocused = await loginPage.evaluate(
    () => document.activeElement?.getAttribute('type') === 'checkbox',
  )
  await loginPage.keyboard.press('Space')
  // Consent label contains three legal links before the submit button.
  await loginPage.keyboard.press('Tab') // 《用户协议》
  await loginPage.keyboard.press('Tab') // 《隐私政策》
  await loginPage.keyboard.press('Tab') // 《AI 生成内容说明》
  await loginPage.keyboard.press('Tab') // submit
  const submitFocused = await loginPage.evaluate(
    () => document.activeElement?.getAttribute('type') === 'submit',
  )
  await loginPage.keyboard.press('Enter')
  await loginPage.waitForURL('**/chat', { timeout: 15000 })
  check(
    'keyboard_login_complete',
    sendButtonFocused &&
      checkboxFocused &&
      submitFocused &&
      focusChecks.every((item) => item.focusVisible && item.hasRing),
    { sendButtonFocused, checkboxFocused, submitFocused, focusChecks },
  )

  // Keyboard send on an existing conversation using a deterministic UI-only SSE boundary.
  const sendPage = await context.newPage()
  attachErrorCollectors(sendPage)
  sendPage.setDefaultTimeout(20000)
  await sendPage.setViewportSize({ width: 1440, height: 900 })
  let streamRequestSeen = false
  let userMessageSeenDuringStream = false
  const assistantId = randomUUID()
  const sseBody = [
    'event: meta',
    `data: ${JSON.stringify({ seq: 1, conversation_id: results.seeded.conversation_id, message_id: assistantId, model: '验收对话模型', agent_id: null })}`,
    '',
    'event: delta',
    `data: ${JSON.stringify({ seq: 2, text: '已完成键盘发送验收。' })}`,
    '',
    'event: done',
    `data: ${JSON.stringify({ seq: 3, message_id: assistantId, finish_reason: 'stop', duration_ms: 12 })}`,
    '',
    '',
  ].join('\n')
  await sendPage.route('**/v1/chat/stream', async (route) => {
    streamRequestSeen = true
    // The deterministic SSE boundary does not persist to the database; assert the
    // optimistic user bubble while the request is still in flight.
    userMessageSeenDuringStream = await sendPage
      .waitForFunction(
        () => {
          const main = document.querySelector('#main-content') ?? document.body
          return Array.from(main.querySelectorAll('*')).some(
            (el) =>
              el.children.length === 0 &&
              (el.textContent ?? '').includes('请用一句话总结续费风险') &&
              (el.getClientRects().length > 0 || el.getBoundingClientRect().height > 0),
          )
        },
        undefined,
        { timeout: 5000 },
      )
      .then(() => true)
      .catch(() => false)
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
      body: sseBody,
    })
  })
  await sendPage.goto(WEB + `/chat/${results.seeded.conversation_id}`, { waitUntil: 'networkidle' })
  const composer = sendPage.getByLabel('输入消息')
  await composer.waitFor()
  await composer.focus()
  await sendPage.keyboard.type('请用一句话总结续费风险')
  // Wait for model metadata to settle so the composer is actually sendable before pressing Enter.
  await sendPage.waitForFunction(
    () => {
      const button = Array.from(document.querySelectorAll('button')).find(
        (item) => item.textContent?.trim() === '发送',
      )
      return Boolean(button && !button.disabled)
    },
    undefined,
    { timeout: 10_000 },
  )
  // 只断言「曾渲染」而不是「此刻还在」：流结束后前端会用服务端消息列表刷新，
  // 而这条 SSE 是纯 UI 桩、不落库，刷新会把乐观气泡换回历史消息。用例要证明的是
  // 「Enter 触发发送并渲染流式回复」，不是「桩消息被持久化」，所以用 MutationObserver
  // 记录渲染瞬间，避免与列表刷新顺序耦合（曾在 CI 上因此单点失败一次）。
  const replyProbe = '已完成键盘发送验收。'
  await sendPage.evaluate((probe) => {
    window.__keyboardReplySeen = document.body.innerText.includes(probe)
    if (window.__keyboardReplySeen) return
    const observer = new MutationObserver(() => {
      if (document.body.innerText.includes(probe)) {
        window.__keyboardReplySeen = true
        observer.disconnect()
      }
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  }, replyProbe)
  await sendPage.keyboard.press('Enter')
  try {
    await sendPage.waitForFunction(() => window.__keyboardReplySeen === true, undefined, {
      timeout: 15000,
    })
  } catch (error) {
    const diagnostics = await sendPage.evaluate(() => ({
      path: location.pathname,
      replySeen: window.__keyboardReplySeen === true,
      bodyText: document.body.innerText.slice(0, 800),
      composerValue: document.querySelector('textarea')?.value ?? null,
      alerts: Array.from(document.querySelectorAll('[role="alert"]')).map(
        (node) => node.textContent?.trim() ?? '',
      ),
    }))
    throw new Error(
      `keyboard send reply timeout: streamRequestSeen=${streamRequestSeen}, userMessageSeenDuringStream=${userMessageSeenDuringStream}, diagnostics=${JSON.stringify(diagnostics)}`,
      { cause: error },
    )
  }
  check('keyboard_send_message', streamRequestSeen && userMessageSeenDuringStream, {
    streamRequestSeen,
    userMessageVisible: userMessageSeenDuringStream,
  })
  await sendPage.close()
  await loginPage.close()
  await loginContext.close()
  await page.close()
}

async function main() {
  await seed()
  browser = await chromium.launch({
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: ['--no-sandbox'],
  })

  const anonContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    bypassCSP: true,
  })
  const anonPage = await anonContext.newPage()
  attachErrorCollectors(anonPage)
  await auditScenario(anonPage, { name: 'login', path: '/login', waitSelector: '#login-email' })
  await anonContext.close()

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    acceptDownloads: true,
    bypassCSP: true,
  })
  await context.addCookies(auth.cookies)
  const page = await context.newPage()
  attachErrorCollectors(page)
  page.setDefaultTimeout(20000)

  for (const scenario of scenarios()) {
    process.stdout.write(`SCENARIO ${scenario.name}\n`)
    await auditScenario(page, scenario)
  }
  process.stdout.write('USAGE_EXPORT\n')
  await runUsageExport(page)
  process.stdout.write('KEYBOARD\n')
  await runKeyboardTests(context)
  await context.close()
  await capturePrototypeUsage()
  await browser.close()

  const axeTotals = { serious: 0, moderate: 0, minor: 0 }
  let overflowChecks = 0
  for (const record of Object.values(results.scenarios)) {
    for (const layout of Object.values(record.viewports)) {
      if (layout.page_overflow || layout.modal_overflow) overflowChecks += 1
    }
    for (const axeRecord of Object.values(record.axe)) {
      axeTotals.serious += axeRecord.serious
      axeTotals.moderate += axeRecord.moderate
      axeTotals.minor += axeRecord.minor
    }
  }
  results.summary = {
    scenarios: Object.keys(results.scenarios).length,
    viewport_checks: Object.keys(results.scenarios).length * VIEWPORTS.length,
    overflow_failures: overflowChecks,
    axe_serious_critical: axeTotals.serious,
    axe_moderate: axeTotals.moderate,
    axe_minor: axeTotals.minor,
    console_errors: results.console_errors.length,
    page_errors: results.page_errors.length,
    http_failures: results.http_failures.length,
    failures: failures.length,
    passed: failures.length === 0,
  }
  results.failures = failures
  results.finished_at = new Date().toISOString()
  const resultPath = `${OUT}/audit_results.json`
  writeFileSync(resultPath, `${JSON.stringify(results, null, 2)}\n`)
  console.log('SUMMARY', JSON.stringify(results.summary))
  if (failures.length > 0) {
    console.log('FAILURES', JSON.stringify(failures.slice(0, 20), null, 2))
  }
  await adminPool.end()
  await redis.quit()
  if (failures.length > 0) process.exit(1)
}

main().catch(async (err) => {
  console.error(err)
  results.summary = { passed: false, fatal: String(err?.stack ?? err) }
  results.failures = failures
  writeFileSync(`${OUT}/audit_results.json`, `${JSON.stringify(results, null, 2)}\n`)
  await adminPool.end().catch(() => undefined)
  await redis.quit().catch(() => undefined)
  if (browser) await browser.close().catch(() => undefined)
  process.exit(1)
})
