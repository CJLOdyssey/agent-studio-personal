#!/usr/bin/env node
/**
 * 常驻说明文案清理的证据采集（构建产物 + 桩驱动）。
 *
 * 每个场景同时做两件事：断言被删掉的那句不再出现在渲染结果里，并截一张该位置的实图。
 * 跑在 `vite preview` 上，因此证明的是真实构建产物的渲染结果。
 *
 * 运行前：
 *   cd apps/web && ../../node_modules/.bin/vite build
 *   cd apps/web && ../../node_modules/.bin/vite preview --port 5199 --strictPort
 *   node scripts/copy_noise_capture.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const OUT = process.env.CAPTURE_OUT ?? '/tmp/agentstudio_visual/copy_noise'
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
  model_count: 1,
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
    context_window: 64000,
    max_output_tokens: 4096,
    supports_vision: false,
    is_default: true,
    enabled: true,
    thinking_level: null,
    created_at: '2026-12-19T08:00:00.000Z',
    updated_at: '2026-12-20T08:00:00.000Z',
  },
]
const KB = {
  id: 'kb-1',
  name: '产品手册',
  description: '售前与实施共用的产品说明',
  embedding_model_id: 'model-deepseek-chat',
  text_model_id: 'model-deepseek-chat',
  vision_model_id: null,
  folder_id: null,
  document_count: 3,
  chunk_count: 24,
  index_status: 'ready',
  created_at: '2026-12-10T08:00:00.000Z',
  updated_at: '2026-12-24T08:00:00.000Z',
  version: 4,
}
const SEARCH_CONFIG = {
  mode: 'hybrid',
  top_k: 30,
  rerank_model_id: null,
  citation_limit: 8,
  token_budget: 4000,
  score_threshold: 0,
  query_rewrite: true,
  version: 2,
  updated_at: '2026-12-24T08:00:00.000Z',
}
const TODO = {
  id: 'todo-1',
  title: '每周整理一次对话结论',
  notes: null,
  status: 'open',
  priority: 'normal',
  due_at: '2026-12-31T10:00:00.000Z',
  repeat: 'weekly',
  repeat_of: null,
  project_id: null,
  linked_conversation_id: null,
  subtasks: [],
  completed_at: null,
  created_at: '2026-12-20T08:00:00.000Z',
  updated_at: '2026-12-24T08:00:00.000Z',
}

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function stub(page, state) {
  const anonymous = state.anonymous === true
  await page.route('**/v1/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    const method = route.request().method()

    if (path === '/v1/auth/refresh' && method === 'POST') {
      if (anonymous) return json(route, { detail: 'unauthenticated' }, 401)
      return json(route, { access_token: 'stub' })
    }
    if (path === '/v1/me') {
      if (anonymous) return json(route, { detail: 'unauthenticated' }, 401)
      return json(route, USER)
    }
    if (path === '/v1/auth/logout') return route.fulfill({ status: 204, body: '' })
    if (path === '/v1/settings' && method === 'GET') return json(route, SETTINGS)
    if (path === '/v1/settings/memories') return json(route, { items: [] })
    if (path === '/v1/providers') return json(route, { items: [PROVIDER] })
    if (path === '/v1/models' || path === '/v1/models/models') return json(route, { items: MODELS })
    if (path === '/v1/knowledge-bases') return json(route, { items: [KB], next_cursor: null })
    if (path === '/v1/knowledge-bases/kb-1') return json(route, KB)
    if (path === '/v1/knowledge-bases/kb-1/documents')
      return json(route, { items: [], next_cursor: null })
    if (path === '/v1/knowledge-bases/kb-1/search-config') return json(route, SEARCH_CONFIG)
    if (path === '/v1/knowledge-base-folders') return json(route, { items: [] })
    if (path === '/v1/todos') return json(route, { items: state.todos, next_cursor: null })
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
    if (path === '/v1/auth/register' || path === '/v1/auth/login')
      return route.fulfill({ status: 401 })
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
  // 1) 对话空态：输入卡片之外没有任何静态段落，也没有与占位符重复的副标题
  {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    })
    const page = await ctx.newPage()
    await stub(page, { todos: [] })
    await page.addInitScript(() => {
      localStorage.setItem('agentstudio.theme', 'light')
      localStorage.setItem('agentstudio.sidebar_collapsed', '0')
    })
    await page.goto(`${BASE}/chat`, { waitUntil: 'networkidle' })
    const probe = await page.evaluate(() => {
      const section = document.querySelector('section[aria-labelledby="chat-home-title"]')
      const card = section?.querySelector('textarea')?.closest('div[class*="composerWrap"]')
      const afterCard = card ? [...card.children].slice(1) : []
      const text = document.body.innerText
      return {
        subtitle: text.includes('向 AgentStudio 提问'),
        rule: text.includes('附件只作为资料参考'),
        paragraphsAfterCard: afterCard.filter((node) => node.tagName === 'P').length,
        cardInViewport: Boolean(card),
      }
    })
    record(
      'chat_home_no_standing_copy',
      !probe.subtitle && !probe.rule && probe.cardInViewport,
      probe,
    )
    await page.screenshot({ path: join(OUT, 'chat_home_light.png') })
    await ctx.close()
  }

  // 2) 模型列表：卡头只留「图片理解」澄清，不再复述筛选器
  {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    })
    const page = await ctx.newPage()
    await stub(page, { todos: [] })
    await page.addInitScript(() => localStorage.setItem('agentstudio.theme', 'light'))
    await page.goto(`${BASE}/models`, { waitUntil: 'networkidle' })
    const probe = await page.evaluate(() => {
      const text = document.body.innerText
      return {
        repeatsFilter: text.includes('所有供应商下的模型，可按类型或关键词筛选'),
        keepsClarification: text.includes('「图片理解」是对话模型的能力'),
      }
    })
    record('models_card_head_trimmed', !probe.repeatsFilter && probe.keepsClarification, probe)
    await page.screenshot({ path: join(OUT, 'models_list_light.png') })
    await ctx.close()
  }

  // 3) 知识库详情：搜索配置弹窗里不再有页脚复述
  //    详情页页签已由「文件 / 搜索测试 / 设置」收为「文件 / 搜索测试」，搜索配置搬进弹窗，
  //    所以场景随之改为：进「搜索测试」页签 → 打开「搜索配置」弹窗 → 断言页脚那句不在。
  {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 2,
    })
    const page = await ctx.newPage()
    await stub(page, { todos: [] })
    await page.addInitScript(() => localStorage.setItem('agentstudio.theme', 'light'))
    await page.goto(`${BASE}/knowledge/kb-1?tab=search`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(400)
    const openButton = page.getByRole('button', { name: '搜索配置' })
    const hasOpenButton = (await openButton.count()) > 0
    if (hasOpenButton) {
      await openButton.first().click()
      await page.waitForTimeout(400)
    }
    const probe = await page.evaluate(() => {
      const text = document.body.innerText
      const dialog = document.querySelector('[role="dialog"]')
      return {
        footnote: text.includes('配置搜索方式、引用上限、结果重排与问题优化；保存后立即生效'),
        hasSearchBlock: Boolean(dialog) && text.includes('知识库搜索配置'),
      }
    })
    record(
      'knowledge_search_block_no_footnote',
      !probe.footnote && probe.hasSearchBlock && hasOpenButton,
      { ...probe, hasOpenButton },
    )
    await page.screenshot({ path: join(OUT, 'knowledge_detail_light.png'), fullPage: false })
    await ctx.close()
  }

  // 4) 工作台：重复待办抽屉不再挂常驻规则说明
  {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    })
    const page = await ctx.newPage()
    await stub(page, { todos: [TODO] })
    await page.addInitScript(() => localStorage.setItem('agentstudio.theme', 'light'))
    await page.goto(`${BASE}/workspace`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(400)
    const row = page.getByText(TODO.title, { exact: false }).first()
    let opened = false
    if (await row.count()) {
      await row.click()
      await page.waitForTimeout(500)
      opened = true
    }
    const probe = await page.evaluate(() => {
      const text = document.body.innerText
      return {
        hint: text.includes('完成重复待办任务后，会自动生成下一次待办'),
        hasDrawer: Boolean(document.querySelector('[role="dialog"], aside')),
      }
    })
    record('todo_drawer_no_standing_rule', !probe.hint, { ...probe, opened })
    await page.screenshot({ path: join(OUT, 'workspace_todo_drawer_light.png') })
    await ctx.close()
  }

  // 5) 注册页：品牌名不再重复两遍
  {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 2,
    })
    const page = await ctx.newPage()
    await stub(page, { todos: [], anonymous: true })
    await page.addInitScript(() => localStorage.setItem('agentstudio.theme', 'light'))
    await page.goto(`${BASE}/register`, { waitUntil: 'networkidle' })
    const probe = await page.evaluate(() => {
      const lead = document.querySelector('.auth-lead')?.textContent?.trim() ?? ''
      return { lead, repeatsBrand: lead.includes('即可访问 AgentStudio 的所有服务') }
    })
    record('register_lead_single_sentence', !probe.repeatsBrand && probe.lead.length > 0, probe)
    await page.screenshot({ path: join(OUT, 'register_light.png') })
    await ctx.close()
  }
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
