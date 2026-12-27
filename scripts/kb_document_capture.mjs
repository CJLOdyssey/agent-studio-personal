#!/usr/bin/env node
/**
 * 知识库 → 单个知识库 → 单文件数据详情 的证据采集（对齐 docs/prototype/prototype_baseline.html）。
 *
 * 跑在 `vite preview` 的真实构建产物上；后端接口由 page.route 打桩，因为本机没有
 * PostgreSQL/Redis/MinIO/API。断言与截图同源：先量 DOM，再截同一帧。
 *
 * 运行前：
 *   cd apps/web && ../../node_modules/.bin/vite build
 *   cd apps/web && ../../node_modules/.bin/vite preview --port 5199 --strictPort
 *   node scripts/kb_document_capture.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const OUT = join(REPO, 'docs/visual_baselines/kb_document')
mkdirSync(OUT, { recursive: true })

const requireWeb = createRequire(join(REPO, 'apps/web/package.json'))
const { chromium } = requireWeb('@playwright/test')
const BASE = process.env.CAPTURE_BASE || 'http://127.0.0.1:5199'
const EXEC =
  '/home/user/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'

const USER = {
  id: 'user-1',
  email_masked: 't***@example.com',
  status: 'active',
  created_at: '2026-12-01T00:00:00.000Z',
}
const SETTINGS = {
  theme: 'light',
  default_model_id: 'model-deepseek-chat',
  monthly_token_budget: 2000000,
  hard_limit_enabled: false,
  global_system_prompt: '',
  memory_enabled: true,
  preflight_enabled: false,
  audit_retention_days: 180,
  auto_cleanup_enabled: false,
  cleanup_retention_days: 180,
  version: 3,
  updated_at: '2026-12-26T00:00:00.000Z',
}
const PROVIDER = {
  id: 'provider-deepseek',
  name: 'DeepSeek',
  vendor_option: 'deepseek',
  alias: null,
  base_url: null,
  key_hint: 'sk-****abcd',
  key_status: 'active',
  verified_at: '2026-12-20T08:00:00.000Z',
  last_error_code: null,
  model_count: 2,
  version: 2,
  created_at: '2026-12-19T08:00:00.000Z',
  updated_at: '2026-12-20T08:00:00.000Z',
}
const MODELS = [
  {
    id: 'model-deepseek-chat',
    provider_id: 'provider-deepseek',
    name: 'DeepSeek Chat',
    model_key: 'deepseek-chat',
    type: 'chat',
    embedding_dim: null,
    capabilities: { supports_vision: false },
    status: 'enabled',
  },
  {
    id: 'model-bge-m3',
    provider_id: 'provider-deepseek',
    name: 'BGE-M3',
    model_key: 'bge-m3',
    type: 'embedding',
    embedding_dim: 1024,
    capabilities: {},
    status: 'enabled',
  },
]
const KB = {
  id: 'kb-1',
  name: '产品手册',
  description: '售前与实施共用的产品说明',
  folder_id: null,
  embedding_model_id: 'model-bge-m3',
  agent_model_id: 'model-deepseek-chat',
  vlm_model_id: null,
  status: 'ready',
  reindex_job_id: null,
  reindex_from_model_id: null,
  document_count: 3,
  chunk_count: 24,
  agent_count: 2,
  created_at: '2026-12-10T08:00:00.000Z',
  updated_at: '2026-12-24T08:00:00.000Z',
}
const KB_LIST = [
  KB,
  {
    ...KB,
    id: 'kb-2',
    name: '帮助中心文档',
    description: '常见问题与使用指南，按模块整理',
    document_count: 5,
    chunk_count: 46,
    agent_count: 1,
    created_at: '2026-12-06T08:00:00.000Z',
    updated_at: '2026-12-21T09:30:00.000Z',
  },
  {
    ...KB,
    id: 'kb-3',
    name: '个人笔记',
    description: null,
    document_count: 0,
    chunk_count: 0,
    agent_count: 0,
    created_at: '2026-12-02T08:00:00.000Z',
    updated_at: '2026-12-05T02:10:00.000Z',
  },
]
const SEARCH_CONFIG = {
  search_mode: 'mixed',
  embedding_weight: 0.5,
  using_rerank: false,
  rerank_model_id: null,
  rerank_candidate_num: 30,
  rerank_weight: 0.5,
  limit: 5000,
  similarity: 0,
  query_extension: false,
  query_extension_model_id: null,
  query_extension_prompt: null,
  updated_at: '2026-12-24T08:00:00.000Z',
}
const DOCS = [
  {
    id: 'doc-1',
    kb_id: 'kb-1',
    name: '产品手册_v3.2.pdf',
    file_id: 'file-1',
    size_bytes: 1843200,
    source_type: 'upload',
    status: 'indexed',
    progress: 100,
    enabled: true,
    chunk_mode: 'auto',
    chunk_size: null,
    chunk_overlap: null,
    chunk_count: 8,
    char_count: 26840,
    created_at: '2026-12-21T08:00:00.000Z',
    updated_at: '2026-12-24T09:12:00.000Z',
  },
  {
    id: 'doc-2',
    kb_id: 'kb-1',
    name: '常见问题.md',
    file_id: 'file-2',
    size_bytes: 92160,
    source_type: 'upload',
    status: 'indexed',
    progress: 100,
    enabled: true,
    chunk_mode: 'custom',
    chunk_size: 800,
    chunk_overlap: 80,
    chunk_count: 10,
    char_count: 11250,
    created_at: '2026-12-22T08:00:00.000Z',
    updated_at: '2026-12-23T16:40:00.000Z',
  },
  {
    id: 'doc-3',
    kb_id: 'kb-1',
    name: '安装指南.docx',
    file_id: 'file-3',
    size_bytes: 457728,
    source_type: 'upload',
    status: 'processing',
    progress: 45,
    enabled: true,
    chunk_mode: 'auto',
    chunk_size: null,
    chunk_overlap: null,
    chunk_count: 6,
    char_count: 6900,
    created_at: '2026-12-25T02:00:00.000Z',
    updated_at: '2026-12-26T22:40:00.000Z',
  },
]
const CHUNK_TEXTS = [
  '系统支持邮箱验证码与密码两种登录方式。首次登录需在「设置 — 安全」中绑定邮箱，绑定后可使用验证码快捷登录。同一账号最多同时保持 3 个会话，超出时最早建立的会话会被安全下线。',
  '权限按「组织 — 项目 — 资源」三级收敛：组织级管理员可管理供应商与模型凭据，项目成员仅能访问被授权的知识库、智能体与成果。越权请求统一返回 403，且不会暴露资源是否存在。',
  '支持 PDF、DOCX、Markdown、CSV 与纯文本，单文件上限 512 MB。上传后进入解析队列，解析完成自动分块并写入全文与向量索引。',
  '默认采用语义自动分段，也可切换为自定义分段（指定每段字符数与重叠）或问答对提取。',
  '检索支持向量、全文与混合三种方式，混合模式下可按权重调和两路召回。',
  '最低相关度用于过滤低质量片段，默认 0 表示不过滤；开启结果重排后会先召回候选集再由重排模型精排。',
  '更换索引模型会触发全量重建，重建期间知识库保持可读但不可写入。',
  '停用文档后其分段不再参与检索，但向量与原文保留，可随时恢复。',
]
const CHUNKS = CHUNK_TEXTS.map((content, index) => ({
  id: `chunk-${index + 1}`,
  document_id: 'doc-1',
  seq: index + 1,
  content,
  token_count: 248 + index * 6,
  enabled: true,
  embedding_model_id: 'model-bge-m3',
  embedding_dim: 1024,
  metadata: { page: 3 + index },
  created_at: '2026-12-24T09:12:00.000Z',
  updated_at: '2026-12-24T09:12:00.000Z',
}))

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function stub(page) {
  await page.route('**/v1/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    const method = route.request().method()

    if (path === '/v1/auth/refresh' && method === 'POST')
      return json(route, { access_token: 'stub' })
    if (path === '/v1/me') return json(route, USER)
    if (path === '/v1/auth/logout') return route.fulfill({ status: 204, body: '' })
    if (path === '/v1/settings' && method === 'GET') return json(route, SETTINGS)
    if (path === '/v1/settings/memories') return json(route, { items: [] })
    if (path === '/v1/providers') return json(route, { items: [PROVIDER] })
    if (path === '/v1/models' || path === '/v1/models/models') return json(route, { items: MODELS })
    if (path === '/v1/knowledge-bases') return json(route, { items: KB_LIST, next_cursor: null })
    if (path === '/v1/knowledge-bases/kb-1') return json(route, KB)
    if (path === '/v1/knowledge-bases/kb-1/agents')
      return json(route, { items: [{ id: 'agent-1', name: '售前顾问' }] })
    if (path === '/v1/knowledge-bases/kb-1/test-history') return json(route, { items: [] })
    if (path === '/v1/knowledge-bases/kb-1/documents')
      return json(route, { items: DOCS, next_cursor: null })
    if (path === '/v1/knowledge-bases/kb-1/search-config') return json(route, SEARCH_CONFIG)
    if (path === '/v1/kb-folders') return json(route, { items: [] })
    if (path === '/v1/knowledge-base-folders') return json(route, { items: [] })
    if (path === '/v1/documents/doc-1') return json(route, DOCS[0])
    if (path === '/v1/documents/doc-1/chunks')
      return json(route, { items: CHUNKS, next_cursor: null })
    if (path.startsWith('/v1/documents/') && path.endsWith('/chunks'))
      return json(route, { items: [], next_cursor: null })
    if (path === '/v1/todos') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/projects') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/conversations') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/scheduled-tasks') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/artifacts') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/notifications') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/usage/summary')
      return json(route, {
        range: { from: '2026-12-01', to: '2026-12-26' },
        totals: { calls: 0, prompt_tokens: 0, completion_tokens: 0, cost: 0 },
        items: [],
      })
    return json(route, { items: [], next_cursor: null })
  })
}

const results = []
const record = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(detail)}`)
}

const browser = await chromium.launch({ executablePath: EXEC })
try {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  })
  const page = await ctx.newPage()
  await stub(page)
  await page.addInitScript(() => {
    localStorage.setItem('agentstudio.theme', 'light')
    localStorage.setItem('agentstudio.sidebar_collapsed', '0')
  })

  // 1) 知识库列表：单行头部（标题+搜索+排序）、批量管理、新建分裂按钮、3 卡
  await page.goto(`${BASE}/knowledge`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(500)
  const listProbe = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[class*="kbCardProto"]')]
    const text = document.body.innerText
    const rect = (selector) => {
      const node = document.querySelector(selector)
      if (!node) return null
      const box = node.getBoundingClientRect()
      return { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width) }
    }
    return {
      cardCount: cards.length,
      names: cards.map(
        (card) => card.querySelector('[class*="kbCardName"]')?.textContent?.trim() ?? '',
      ),
      appLabels: cards.map(
        (card) => card.querySelector('[class*="kbCardApps"]')?.textContent?.trim() ?? '',
      ),
      footTimes: cards.map(
        (card) => card.querySelector('[class*="kbCardTime"]')?.textContent?.trim() ?? '',
      ),
      hasSearch: Boolean(document.querySelector('input[aria-label="搜索知识库名称"]')),
      hasSort: text.includes('最近修改'),
      hasBatchToggle: [...document.querySelectorAll('button')].some(
        (button) => button.textContent?.trim() === '批量管理',
      ),
      hasCreateSplit: Boolean(document.querySelector('button[aria-label="新建与导入选项"]')),
      menuButtons: cards.map(
        (card) =>
          card.querySelector('button[aria-haspopup="menu"]')?.getAttribute('aria-label') ?? '',
      ),
      headerTitle: rect('[class*="listTitle"]'),
      searchBox: rect('input[aria-label="搜索知识库名称"]'),
    }
  })
  record(
    'kb_list_matches_prototype',
    listProbe.cardCount === 3 &&
      listProbe.names.join(',') === '产品手册,帮助中心文档,个人笔记' &&
      listProbe.appLabels.join(',') === '应用 2,应用 1,应用 0' &&
      listProbe.hasSearch &&
      listProbe.hasSort &&
      listProbe.hasBatchToggle &&
      listProbe.hasCreateSplit &&
      listProbe.menuButtons.every((label) => label.startsWith('更多操作')) &&
      listProbe.headerTitle !== null &&
      Math.abs(listProbe.headerTitle.y - listProbe.searchBox.y) <= 16,
    listProbe,
  )
  await page.screenshot({ path: join(OUT, 'kb_list_light.png') })

  // 1.1) 批量态：勾选框 + 底部悬浮条
  await page.getByRole('button', { name: '批量管理' }).click()
  await page.waitForTimeout(200)
  await page.getByRole('checkbox', { name: '选择知识库 帮助中心文档' }).click()
  await page.waitForTimeout(200)
  const batchProbe = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[class*="kbCardProto"]')]
    const bar = document.querySelector('[role="region"][aria-label="批量管理操作栏"]')
    return {
      checkboxes: document.querySelectorAll('[role="checkbox"][aria-label^="选择知识库"]').length,
      selectedCards: document.querySelectorAll('[class*="kbCardSelected"]').length,
      barText: bar?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      barFixed: bar ? getComputedStyle(bar).position : '',
    }
  })
  record(
    'kb_list_batch_state',
    batchProbe.checkboxes === 3 &&
      batchProbe.selectedCards === 1 &&
      batchProbe.barText.includes('已选 1 项') &&
      batchProbe.barText.includes('移动到') &&
      batchProbe.barText.includes('批量删除'),
    batchProbe,
  )
  await page.screenshot({ path: join(OUT, 'kb_list_batch_light.png') })

  // 1.2) 新建分裂按钮下拉
  await page.getByRole('button', { name: '批量管理' }).click()
  await page.getByRole('button', { name: '新建与导入选项' }).click()
  await page.waitForTimeout(200)
  const createMenuProbe = await page.evaluate(() => {
    const items = [...document.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    )
    return { items }
  })
  record(
    'kb_list_create_split_menu',
    createMenuProbe.items.some((item) => item.includes('新建文件夹')),
    createMenuProbe,
  )
  await page.screenshot({ path: join(OUT, 'kb_list_create_menu_light.png') })

  // 2) 单知识库详情：两 tab + 9 列文件表 + 信息卡
  await page.goto(`${BASE}/knowledge/kb-1`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(600)
  const docsProbe = await page.evaluate(() => {
    const table = document.querySelector('table[aria-label="知识库文件列表"]')
    const headers = table
      ? [...table.querySelectorAll('thead th')].map((th) => th.textContent?.trim() ?? '')
      : []
    const rows = table ? [...table.querySelectorAll('tbody tr')] : []
    const tabs = [...document.querySelectorAll('[role="tab"]')].map((tab) =>
      tab.textContent?.trim(),
    )
    return {
      rowCount: rows.length,
      headers,
      tabs,
      hasSwitch: document.querySelectorAll('[role="switch"]').length,
      sideText: document.querySelector('aside[aria-label="知识库信息"]')?.textContent ?? '',
      hasBackLink: [...document.querySelectorAll('button')].some((b) =>
        (b.textContent ?? '').includes('返回知识库'),
      ),
      hasBreadcrumb: Boolean(document.querySelector('nav[aria-label="面包屑"]')),
      selectAllBox: (() => {
        const box = table?.querySelector('thead th button')
        if (!box) return null
        const rect = box.getBoundingClientRect()
        return { w: Math.round(rect.width), h: Math.round(rect.height) }
      })(),
      tableBoxWidth: (() => {
        const box = table?.parentElement
        return box ? { client: box.clientWidth, scroll: box.scrollWidth } : null
      })(),
      thWidths: table
        ? [...table.querySelectorAll('thead th')].map((th) =>
            Math.round(th.getBoundingClientRect().width),
          )
        : [],
    }
  })
  record(
    'kb_detail_matches_prototype_table',
    docsProbe.rowCount === 3 &&
      docsProbe.headers.length === 9 &&
      docsProbe.headers.includes('处理模式') &&
      docsProbe.headers.includes('启用') &&
      docsProbe.headers.includes('创建时间') &&
      docsProbe.tabs?.length === 2 &&
      docsProbe.hasSwitch === 3 &&
      docsProbe.hasBackLink &&
      docsProbe.tableBoxWidth !== null &&
      docsProbe.tableBoxWidth.scroll <= docsProbe.tableBoxWidth.client + 1,
    docsProbe,
  )
  await page.screenshot({ path: join(OUT, 'kb_documents_light.png') })

  // 3) 点文件名 → 单文件整页数据详情
  await page.getByRole('button', { name: '产品手册_v3.2.pdf', exact: true }).first().click()
  await page.waitForTimeout(700)
  const cardProbe = await page.evaluate(() => {
    const meta = document.querySelector('aside[aria-label="元数据"]')
    const metaLabels = meta
      ? [...meta.querySelectorAll('dt')].map((dt) => dt.textContent?.trim() ?? '')
      : []
    const items = [...document.querySelectorAll('[class*="chunkItem"]')]
    return {
      title: document.querySelector('h1')?.textContent?.trim() ?? '',
      hasDialog: Boolean(document.querySelector('[role="dialog"]')),
      countText:
        [...document.querySelectorAll('span')]
          .map((span) => span.textContent?.trim() ?? '')
          .find((text) => /组数据/.test(text)) ?? '',
      metaLabelCount: metaLabels.length,
      metaLabels,
      chunkCount: items.length,
      firstSeq: items[0]?.querySelector('[class*="chunkSeq"]')?.textContent?.trim() ?? '',
      hasExport: [...document.querySelectorAll('button')].some(
        (button) => button.textContent?.trim() === '导出分块',
      ),
    }
  })
  record(
    'document_data_card_matches_prototype',
    cardProbe.title === '产品手册_v3.2.pdf' &&
      !cardProbe.hasDialog &&
      cardProbe.countText.includes('8 组数据') &&
      cardProbe.metaLabelCount === 12 &&
      cardProbe.chunkCount === 8 &&
      cardProbe.firstSeq === '#1' &&
      cardProbe.hasExport,
    cardProbe,
  )
  await page.evaluate(() => {
    const sidebar = document.querySelector('#app-sidebar')
    if (sidebar) sidebar.style.height = `${document.documentElement.scrollHeight}px`
  })
  await page.screenshot({ path: join(OUT, 'kb_data_card_light.png'), fullPage: true })

  // 4) 测试 tab：左右分栏 + 空态 + 历史
  await page.goto(`${BASE}/knowledge/kb-1?tab=search`, { waitUntil: 'networkidle' })
  await page.waitForTimeout(500)
  const testProbe = await page.evaluate(() => ({
    emptyState: document.body.innerText.includes('测试结果将在这里展示'),
    label: document.body.innerText.includes('输入测试内容'),
    hasHistory: document.body.innerText.includes('测试历史'),
    hasConfigButton: [...document.querySelectorAll('button')].some(
      (button) => button.textContent?.trim() === '搜索配置',
    ),
    testButton: [...document.querySelectorAll('button')].some(
      (button) => button.textContent?.trim() === '测试',
    ),
  }))
  record(
    'search_test_two_column_layout',
    testProbe.emptyState && testProbe.label && testProbe.hasHistory && testProbe.testButton,
    testProbe,
  )
  await page.screenshot({ path: join(OUT, 'kb_test_tab_light.png') })

  await ctx.close()
} finally {
  await browser.close()
}

const failed = results.filter((item) => !item.ok)
writeFileSync(
  join(OUT, 'capture_results.json'),
  `${JSON.stringify({ ok: failed.length === 0, generated_at: new Date().toISOString(), results }, null, 2)}\n`,
)
console.log(`\n${failed.length === 0 ? 'ALL PASS' : 'FAILURES PRESENT'} · ${results.length} checks`)
process.exit(failed.length === 0 ? 0 : 1)
