#!/usr/bin/env node
/**
 * 像素基线共用件：屏注册表、变更 → 屏的映射、离线数据桩、确定性采集。
 *
 * 三个约束决定了这里必须自己做桩，而不是连真后端：
 *   1. CI 只对改动的屏跑 diff，不能为了截图把 PostgreSQL/Vault/MinIO 全拉起来；
 *   2. 差分要求同一份数据两次采集字节一致，真库里的 id/时间戳做不到；
 *   3. 本地要能复跑出与 CI 相同的结果，否则 CI 红了没法定位。
 * 所以 /v1/** 全部在这里应答固定夹具，页面只负责渲染。
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const PAGES_DIR = join(REPO, 'docs/visual_baselines/pages')
export const REGISTRY = join(PAGES_DIR, 'screens.json')

export function loadRegistry() {
  return JSON.parse(readFileSync(REGISTRY, 'utf8'))
}

/**
 * 变更文件 → 受影响屏。
 *
 * 命中共享目录（组件库/样式令牌/路由/认证）时全屏重跑：这些文件的影响面本来就不可枚举，
 * 漏检的代价比多截 30 张图高得多。web 源码里出现无法归属的文件同样按全屏处理，
 * 宁可慢一点，也不允许「改了却没人比」。
 */
export function screensForFiles(files, registry = loadRegistry()) {
  const allScreens = registry.screens.map((screen) => screen.name)
  const statesOf = (screens) =>
    (registry.states ?? [])
      .filter((state) => screens.includes(state.screen))
      .map((state) => state.name)
  // 采集链路自身（渲染环境、采集参数、像素比对、注册表）一变，所有 golden 的可得性都变，
  // 必须全屏复验——2026-12-27 的假阳性就是「只改脚本、脚本把浏览器换了」引起的。
  const tooling = files.filter((file) => /^scripts\/visual_/.test(file))
  if (tooling.length) {
    return {
      screens: allScreens,
      states: statesOf(allScreens),
      reason: `采集链路改动：${tooling.join('、')}`,
      unmapped: [],
    }
  }
  if (files.includes('docs/visual_baselines/pages/screens.json')) {
    return {
      screens: allScreens,
      states: statesOf(allScreens),
      reason: '屏与关键态注册表改动',
      unmapped: [],
    }
  }
  const webFiles = files
    .filter((file) => file.startsWith('apps/web/src/'))
    .map((file) => file.slice('apps/web/src/'.length))
  const shared = registry.shared_sources ?? []
  const hitShared = webFiles.filter((file) => shared.some((prefix) => file.startsWith(prefix)))
  if (hitShared.length) {
    return {
      screens: allScreens,
      states: statesOf(allScreens),
      reason: `共享层改动：${hitShared.slice(0, 5).join('、')}${hitShared.length > 5 ? ` 等 ${hitShared.length} 个` : ''}`,
      unmapped: [],
    }
  }
  const screens = new Set()
  const unmapped = []
  for (const file of webFiles) {
    const owners = registry.screens.filter((screen) =>
      screen.sources.some((prefix) => file.startsWith(prefix)),
    )
    if (owners.length) for (const owner of owners) screens.add(owner.name)
    else unmapped.push(file)
  }
  if (unmapped.length) {
    return {
      screens: allScreens,
      states: statesOf(allScreens),
      reason: `存在未登记的 web 源码改动（按全屏处理）：${unmapped.slice(0, 5).join('、')}`,
      unmapped,
    }
  }
  const matched = [...screens]
  return {
    screens: matched,
    states: statesOf(matched),
    reason: matched.length ? '按归属屏命中' : '无 web 源码改动',
    unmapped,
  }
}

/** 关键态可自带视口档（如仅桌面态取 1440/1024），未声明时取注册表默认两档。 */
export function stateWidths(state, registry = loadRegistry()) {
  const widths = state.widths?.length ? state.widths : (registry.state_widths ?? [])
  return widths.filter((width) => Number.isFinite(width) && width > 0)
}

/**
 * 扁平化的采集目标清单：默认屏 × 全部档 + 关键态 × 各自档。
 *
 * 采集、指纹清单、同步、差分与守卫都从这里取目标，避免五处各写一套遍历后漏掉关键态。
 */
export function captureTargets(registry = loadRegistry()) {
  const targets = []
  for (const screen of registry.screens) {
    for (const width of registry.widths) {
      targets.push({
        kind: 'screen',
        name: `${screen.name}_${width}`,
        screen: screen.name,
        route: screen.path ?? screen.route,
        width,
        height: registry.heights[String(width)] ?? 900,
        file: `${screen.name}_${width}.png`,
        theme: 'light',
        config: screen,
      })
    }
  }
  for (const state of registry.states ?? []) {
    for (const width of stateWidths(state, registry)) {
      targets.push({
        kind: 'state',
        name: `${state.name}_${width}`,
        state: state.name,
        screen: state.screen,
        route: state.route,
        width,
        height: registry.heights[String(width)] ?? 900,
        file: `${state.name}_${width}.png`,
        theme: state.theme ?? 'light',
      })
    }
  }
  return targets
}

/** 按屏名筛出采集目标：选中一屏时，它的默认态与归属关键态一起纳入。 */
export function targetsForScreens(screenNames, registry = loadRegistry()) {
  const wanted = new Set(screenNames)
  return captureTargets(registry).filter((target) => wanted.has(target.screen))
}

const USER = {
  id: 'user-1',
  email_masked: 't***@example.com',
  status: 'active',
  created_at: '2026-12-01T00:00:00.000Z',
}
const PROVIDER = { id: 'provider-deepseek', name: 'DeepSeek', vendor_option: 'deepseek' }
const MODELS = [
  {
    id: 'm1',
    name: 'deepseek-chat',
    model_key: 'deepseek-chat',
    provider_id: 'provider-deepseek',
    type: 'chat',
    status: 'enabled',
    created_at: '2026-12-02T00:00:00.000Z',
  },
  {
    id: 'm2',
    name: 'qwen3-embedding',
    model_key: 'qwen3-embedding',
    provider_id: 'provider-deepseek',
    type: 'embedding',
    status: 'enabled',
    created_at: '2026-12-03T00:00:00.000Z',
  },
]
const AGENTS = [
  {
    id: 'a1',
    name: '资料整理助手',
    description: '整理会议纪要并生成待办',
    status: 'active',
    created_at: '2026-12-02T00:00:00.000Z',
    updated_at: '2026-12-02T00:00:00.000Z',
  },
  {
    id: 'a2',
    name: '知识库问答',
    description: '基于知识库回答内部问题',
    status: 'active',
    created_at: '2026-12-03T00:00:00.000Z',
    updated_at: '2026-12-03T00:00:00.000Z',
  },
]
const KNOWLEDGE_BASES = [
  {
    id: 'kb1',
    name: '产品手册',
    description: '对外发布的产品说明与常见问题',
    document_count: 12,
    chunk_count: 340,
    status: 'ready',
    updated_at: '2026-12-05T00:00:00.000Z',
    created_at: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'kb2',
    name: '客服话术库',
    description: '一线客服答复口径',
    document_count: 5,
    chunk_count: 128,
    status: 'ready',
    updated_at: '2026-12-04T00:00:00.000Z',
    created_at: '2026-12-02T00:00:00.000Z',
  },
]
const CONVERSATIONS = [
  {
    id: 'c1',
    title: '季度复盘要点',
    updated_at: '2026-12-06T00:00:00.000Z',
    created_at: '2026-12-05T00:00:00.000Z',
  },
  {
    id: 'c2',
    title: '知识库接入方案',
    updated_at: '2026-12-05T12:00:00.000Z',
    created_at: '2026-12-04T00:00:00.000Z',
  },
]
const TODOS = [
  {
    id: 't1',
    title: '补齐知识库权限说明',
    status: 'pending',
    priority: 'high',
    due_at: '2026-12-10T00:00:00.000Z',
    created_at: '2026-12-02T00:00:00.000Z',
    updated_at: '2026-12-02T00:00:00.000Z',
  },
  {
    id: 't2',
    title: '整理本周会议纪要',
    status: 'done',
    priority: 'normal',
    due_at: '2026-12-08T00:00:00.000Z',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-03T00:00:00.000Z',
  },
]
const PROJECTS = [
  {
    id: 'p1',
    name: '企业知识库上线',
    description: '知识库与智能体的联合上线项目',
    status: 'active',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-05T00:00:00.000Z',
  },
]
const RESOURCES = [
  {
    id: 'r1',
    name: '内部检索工具',
    type: 'tool',
    status: 'ready',
    description: '按关键词检索内部文档',
    created_at: '2026-12-02T00:00:00.000Z',
    updated_at: '2026-12-02T00:00:00.000Z',
  },
]

const USAGE_SUMMARY = {
  totals: { calls: 12, input_tokens: 42000, output_tokens: 18000, cost_estimate: 1.36 },
  budget: {
    monthly_token_budget: 1000000,
    used_tokens: 60000,
    remaining_tokens: 940000,
    ratio: 0.06,
    status: 'normal',
  },
  by_model: [],
  by_source: [],
  series: [],
}

const list = (items) => ({ items, next_cursor: null })

const AGENT_DETAIL = {
  ...AGENTS[0],
  system_prompt: '你是资料整理助手，负责把会议纪要整理成结构化待办，并标注负责人和截止时间。',
  model_id: 'm1',
  model_params: {
    thinking_level: null,
    temperature: 0.7,
    max_tokens: 2048,
    context_tier: null,
  },
  history_turns: 6,
  kb_ids: ['kb1'],
  skill_ids: [],
  prompt_id: null,
  prompt_version: null,
  prompt_latest_version: null,
  tool_ids: [],
  mcp_ids: [],
  version: 1,
  warnings: [],
}

const KNOWLEDGE_DETAIL = {
  ...KNOWLEDGE_BASES[0],
  document_count: 2,
  chunk_count: 60,
  agent_count: 0,
  embedding_model_id: 'm2',
  agent_model_id: null,
  vlm_model_id: null,
  folder_id: null,
}

const KNOWLEDGE_SEARCH_CONFIG = {
  search_mode: 'mixed',
  embedding_weight: 0.7,
  using_rerank: false,
  rerank_candidate_num: 20,
  rerank_weight: 0.3,
  limit: 10,
  similarity: 0.3,
  query_extension: false,
  updated_at: '2026-12-05T00:00:00.000Z',
}

const KNOWLEDGE_DOCUMENTS = [
  {
    id: 'd1',
    kb_id: 'kb1',
    name: '产品介绍.pdf',
    size_bytes: 182340,
    source_type: 'upload',
    status: 'indexed',
    enabled: true,
    chunk_count: 42,
    created_at: '2026-12-02T00:00:00.000Z',
    updated_at: '2026-12-02T00:00:00.000Z',
  },
  {
    id: 'd2',
    kb_id: 'kb1',
    name: '常见问题.md',
    size_bytes: 12800,
    source_type: 'upload',
    status: 'indexed',
    enabled: true,
    chunk_count: 18,
    created_at: '2026-12-03T00:00:00.000Z',
    updated_at: '2026-12-03T00:00:00.000Z',
  },
]

const PROJECT_DETAIL = {
  ...PROJECTS[0],
  instructions: '围绕企业知识库上线目标，推进文档整理、问答验证与上线复盘。',
  tone: 'blue',
  kb_ids: ['kb1'],
  counts: {
    total_todos: 2,
    todo: 1,
    doing: 0,
    done: 1,
    conversations: 2,
    artifacts: 1,
    files: 1,
  },
  archived_at: null,
  version: 1,
}

const CONVERSATION_DETAIL = {
  id: 'c1',
  title: '季度复盘要点',
  project_id: null,
  agent_id: null,
  model_id: 'm1',
  kb_ids: [],
  agent_name_snapshot: null,
  model_name_snapshot: 'deepseek-chat',
  task_id: null,
  source_todo_id: null,
  status: 'replied',
  message_count: 2,
  last_message_at: '2026-12-06T09:00:05.000Z',
  version: 1,
  created_at: '2026-12-05T00:00:00.000Z',
  updated_at: '2026-12-06T00:00:00.000Z',
}

const CHAT_MESSAGES = [
  {
    id: 'msg1',
    conversation_id: 'c1',
    role: 'user',
    status: 'complete',
    content: '帮我总结一下本季度的主要进展。',
    citations: [],
    created_at: '2026-12-06T09:00:00.000Z',
  },
  {
    id: 'msg2',
    conversation_id: 'c1',
    role: 'assistant',
    status: 'complete',
    content:
      '## 本季度主要进展\n\n- 完成知识库首次上线，支持 2 个知识库、17 份文档。\n- 智能体支持绑定模型与知识库，对话可引用来源。\n- 用量统计支持按时间、模型与来源筛选。',
    finish_reason: 'stop',
    model_name_snapshot: 'deepseek-chat',
    citations: [
      {
        index: 1,
        kb_id: 'kb1',
        kb_name: '产品手册',
        doc_id: 'd1',
        doc_name: '产品介绍.pdf',
        chunk_id: 'chunk-1',
        seq: 1,
        score: 0.92,
        excerpt: '知识库首次上线已覆盖产品手册与客服话术库。',
      },
    ],
    input_tokens: 128,
    output_tokens: 96,
    created_at: '2026-12-06T09:00:05.000Z',
  },
]

const PENDING_DELETION_USER = {
  ...USER,
  status: 'pending_deletion',
  deletion_due_at: '2027-01-12T02:00:00.000Z',
}

/** 详情/账号态屏专属的数据桩：只加在对应屏上，不影响其它屏的默认夹具。 */
const SCREEN_FIXTURES = {
  chat_detail: {
    '/v1/conversations/c1': CONVERSATION_DETAIL,
    '/v1/conversations/c1/messages': list(CHAT_MESSAGES),
  },
  project_detail: {
    '/v1/projects/p1': PROJECT_DETAIL,
    '/v1/projects/p1/conversations': list(CONVERSATIONS),
  },
  agent_detail: {
    '/v1/agents/a1': AGENT_DETAIL,
  },
  knowledge_detail: {
    '/v1/knowledge-bases/kb1': KNOWLEDGE_DETAIL,
    '/v1/knowledge-bases/kb1/search-config': KNOWLEDGE_SEARCH_CONFIG,
    '/v1/knowledge-bases/kb1/documents': list(KNOWLEDGE_DOCUMENTS),
  },
  pending_deletion: {
    '/v1/me': PENDING_DELETION_USER,
  },
}

/**
 * 页面侧的数据桩。
 *
 * 只固化「渲染用得到」的字段，形状与 api_types 生成的一致；返回空列表也比连真库好——
 * 空态同样是产品的一部分，同样需要像素基线兜住。
 */
export async function installStubs(page, overrides = {}, { anonymous = false } = {}) {
  const json = (route, body, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  await page.route('**/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    // 关键态需要的特定应答优先于默认夹具：先匹配带查询串的精确键，再退回纯路径匹配。
    const pathWithQuery = `${path}${url.search}`
    if (Object.hasOwn(overrides, pathWithQuery)) return json(route, overrides[pathWithQuery])
    if (Object.hasOwn(overrides, path)) return json(route, overrides[path])
    if (path === '/v1/auth/refresh') {
      if (anonymous) return json(route, { detail: 'unauthenticated' }, 401)
      return json(route, { access_token: 'stub-token' })
    }
    if (path === '/v1/me') return json(route, USER)
    if (path === '/v1/settings') return json(route, { theme: 'light' })
    if (path === '/v1/notifications/unread-count') return json(route, { unread_count: 0 })
    if (path === '/v1/providers') return json(route, list([PROVIDER]))
    if (path === '/v1/models') return json(route, list(MODELS))
    if (path === '/v1/agents') return json(route, list(AGENTS))
    if (path === '/v1/knowledge-bases') return json(route, list(KNOWLEDGE_BASES))
    if (path === '/v1/kb-folders') return json(route, list([]))
    if (path === '/v1/resources') {
      const type = url.searchParams.get('type')
      const status = url.searchParams.get('status')
      const items = RESOURCES.filter(
        (item) =>
          (!type || item.type === type) && (!status || item.status === status),
      )
      return json(route, list(items))
    }
    if (path === '/v1/projects') return json(route, list(PROJECTS))
    if (path === '/v1/conversations') return json(route, list(CONVERSATIONS))
    if (path === '/v1/todos') return json(route, list(TODOS))
    if (path === '/v1/scheduled-tasks') return json(route, list([]))
    if (path === '/v1/usage/summary') return json(route, USAGE_SUMMARY)
    if (path === '/v1/notifications') return json(route, list([]))
    if (request.method() === 'GET') return json(route, list([]))
    return json(route, {})
  })
}

/** 冻结 Date：页面里的「今天」不能随运行日期漂移，否则基线每天都在变 */
export const FROZEN_NOW = '2026-12-06T10:00:00+08:00'

export async function preparePage(
  page,
  { local_storage = {}, stubs = {}, anonymous = false } = {},
) {
  const storage = { 'agentstudio.theme': 'light', ...local_storage }
  await page.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value)
  }, storage)
  await page.clock.setFixedTime(new Date(FROZEN_NOW))
  await installStubs(page, stubs, { anonymous })
}

/**
 * 采集一张。用 DSF=1：差分只需要几何与颜色，2 倍图会让仓库体积翻四倍而判据不变。
 */
export async function captureScreen(browser, target, width, height, filePath) {
  const config = target.config ?? target
  const route = target.route
  const fixture = config.fixture ? SCREEN_FIXTURES[config.fixture] : undefined
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await preparePage(page, {
    local_storage: config.local_storage ?? {},
    stubs: { ...(fixture ?? {}), ...(config.stub ?? {}) },
    anonymous: config.anonymous === true,
  })
  await page.goto(`${BASE_URL()}${route}`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(400)
  if (config.ready) {
    try {
      await page.locator(config.ready).first().waitFor({ state: 'visible', timeout: 5000 })
    } catch (error) {
      const message = error instanceof Error ? error.message.split('\n')[0] : String(error)
      errors.push(`未进入目标态：${message}`)
    }
  }
  const layout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    text: document.body.innerText.slice(0, 200),
  }))
  await page.screenshot({ path: filePath, fullPage: false, animations: 'disabled' })
  await context.close()
  return { layout, errors }
}

export function BASE_URL() {
  return process.env.VISUAL_BASE_URL ?? 'http://127.0.0.1:5299'
}

export function loadPlaywright() {
  const requireWeb = createRequire(join(REPO, 'apps/web/package.json'))
  const { chromium } = requireWeb('@playwright/test')
  return chromium
}

/**
 * 两端必须跑同一份浏览器二进制，否则字形栅格化不同，任何 golden 都会假阳性。
 *
 * 实测（2026-12-27）：同一台机器、同一份 golden，只把浏览器从 headless shell 换成完整
 * Chromium，`knowledge_1440` 就有 1.27% 像素变化、单通道最大差 224——比真实视觉回归
 * （0.14%）大一个量级。所以这里不猜“哪个更好”，一律钉到 Playwright 锁文件对应的
 * headless shell：从 `chromium.executablePath()` 推出同版本 shell 路径，本地与 CI 同源。
 * `PLAYWRIGHT_EXEC` 保留为逃生口。
 */
export function launchOptions(chromium) {
  const override = process.env.PLAYWRIGHT_EXEC
  if (override) return { executablePath: override }
  const shell = findHeadlessShell(chromium)
  return shell ? { executablePath: shell } : {}
}

/**
 * 找出本机装好的 headless shell 二进制：**只接受与默认 chromium 同版本的那一个**。
 *
 * 曾经在这里留了「找不到就取已安装的最高版本」的兜底，结果本地缓存里的 1260 顶替了锁文件
 * 对应的 1259，golden 盖上 1260 的戳，CI 用 1259 采出来整屏 1%~5% 的假阳性——兜底会把
 * 「环境不一致」伪装成「视觉回归」，所以这里宁可不返回，让上层明确报不同源。
 *
 * 缓存根按 Playwright 自己的顺序找：`PLAYWRIGHT_BROWSERS_PATH` → `$XDG_CACHE_HOME/ms-playwright`
 * → `~/.cache/ms-playwright`。本机三种根并存（预装 1259 的 chromium、XDG 下新装的 1259 shell、
 * home 下旧的 1260 shell），CI 只有 home 下的一种。
 */
function findHeadlessShell(chromium) {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.XDG_CACHE_HOME && join(process.env.XDG_CACHE_HOME, 'ms-playwright'),
    join(homedir(), '.cache/ms-playwright'),
  ]
    .filter(Boolean)
    .filter((root, index, list) => list.indexOf(root) === index)
  const defaultVersion = Number(
    /chromium-(\d+)\//.exec(chromium?.executablePath?.() ?? '')?.[1] ?? Number.NaN,
  )
  if (!Number.isFinite(defaultVersion)) return undefined
  for (const root of roots) {
    if (!existsSync(root)) continue
    const binary = join(
      root,
      `chromium_headless_shell-${defaultVersion}`,
      'chrome-headless-shell-linux64/chrome-headless-shell',
    )
    if (existsSync(binary)) return binary
  }
  return undefined
}

/**
 * golden 的“戳”：哪一版浏览器画的。像素门禁只有在两端同版本时才成立，
 * 所以版本必须记进清单，比对时对不上就明确报基建不一致，而不是报视觉回归。
 */
export function browserStamp(launch) {
  const binary = launch?.executablePath ?? ''
  const matched = /chromium_headless_shell-(\d+)/.exec(binary)
  return {
    channel: matched ? 'chromium-headless-shell' : 'playwright-default',
    version: matched ? Number(matched[1]) : null,
  }
}

// 供守卫调用：`node scripts/visual_screens.mjs --screens-for a/b.ts,scripts/visual_x.mjs`
// 打印映射结果。守卫必须能验证「哪些改动会触发哪些屏」，而映射逻辑只在这里实现一次。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = process.argv.indexOf('--screens-for')
  if (index >= 0) {
    const files = (process.argv[index + 1] ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    console.log(JSON.stringify(screensForFiles(files)))
  }
}
