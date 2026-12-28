#!/usr/bin/env node
/**
 * 外部规范复查证据采集（构建产物 + 桩驱动）。
 *
 * 用途：为 docs/archive/external_standards_review_2026_12_25.md 的表格语义、滚动容器键盘可达、
 * 路由级代码分割三项产出真实截图与实测数值。
 *
 * 与 feedback_ui_capture.mjs 的区别：本脚本跑在 `vite preview`（真实构建产物）上，
 * 因此能同时证明路由 chunk 是否真的分包，以及产物渲染与开发态一致。
 *
 * 运行前：
 *   pnpm --filter @agentstudio/web exec vite build
 *   cd apps/web && ../../node_modules/.bin/vite preview --port 5199 --strictPort
 *   node scripts/external_standards_capture.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const OUT = process.env.CAPTURE_OUT ?? '/tmp/agentstudio_visual/external_standards'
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
    capabilities: { context_window: 128000, max_output_tokens: 8192, supports_vision: true },
    status: 'enabled',
    tested_at: '2026-12-20T09:00:00.000Z',
  },
  {
    id: 'model-deepseek-embedding',
    provider_id: 'provider-deepseek',
    name: 'DeepSeek Embedding',
    model_key: 'deepseek-embedding',
    type: 'embedding',
    embedding_dim: 1024,
    capabilities: {},
    status: 'enabled',
    tested_at: null,
  },
]

const KB = {
  id: 'kb-1',
  name: '产品手册',
  description: '售前与售后文档',
  folder_id: null,
  embedding_model_id: 'model-deepseek-embedding',
  agent_model_id: null,
  vlm_model_id: null,
  status: 'ready',
  reindex_job_id: null,
  reindex_from_model_id: null,
  document_count: 3,
  chunk_count: 42,
  created_at: '2026-12-20T08:00:00.000Z',
  updated_at: '2026-12-21T09:30:00.000Z',
}

const DOCS = [
  {
    id: 'doc-1',
    kb_id: 'kb-1',
    name: '退款政策.md',
    file_id: 'file-1',
    size_bytes: 2048,
    source_type: 'upload',
    status: 'indexed',
    progress: 100,
    enabled: true,
    chunk_mode: 'auto',
    chunk_count: 12,
    char_count: 1200,
    created_at: '2026-12-21T08:00:00.000Z',
    updated_at: '2026-12-21T09:00:00.000Z',
  },
  {
    id: 'doc-2',
    kb_id: 'kb-1',
    name: '售后流程说明与常见问题汇总（含退换货时效、寄修地址与客服话术）.pdf',
    file_id: 'file-2',
    size_bytes: 512000,
    source_type: 'upload',
    status: 'indexed',
    progress: 100,
    enabled: true,
    chunk_mode: 'auto',
    chunk_count: 24,
    char_count: 18600,
    created_at: '2026-12-21T08:10:00.000Z',
    updated_at: '2026-12-21T09:10:00.000Z',
  },
  {
    id: 'doc-3',
    kb_id: 'kb-1',
    name: '损坏文件.pdf',
    file_id: 'file-3',
    size_bytes: 1024,
    source_type: 'upload',
    status: 'failed',
    progress: 20,
    enabled: true,
    chunk_mode: 'auto',
    chunk_count: 0,
    char_count: 0,
    error_code: 'PARSE_CORRUPTED',
    error_message: '文件已损坏或受密码保护',
    created_at: '2026-12-21T08:20:00.000Z',
    updated_at: '2026-12-21T09:20:00.000Z',
  },
]

const AUDIT_ITEMS = [
  {
    id: 'audit-1',
    ts: '2026-12-25T10:12:00.000Z',
    action: 'provider_updated',
    target: 'DeepSeek',
    result: 'success',
    metadata: { model_count: 2, key_status: 'active' },
  },
  {
    id: 'audit-2',
    ts: '2026-12-25T09:40:00.000Z',
    action: 'kb_document_uploaded',
    target: '售后流程说明与常见问题汇总.pdf',
    result: 'success',
    metadata: { size_bytes: 512000, chunks: 24 },
  },
  {
    id: 'audit-3',
    ts: '2026-12-24T18:02:00.000Z',
    action: 'tool_invoked',
    target: 'web_search',
    result: 'blocked',
    metadata: { reason: 'quota_exceeded' },
  },
]

const SETTINGS = {
  theme: 'light',
  default_model_id: 'model-deepseek-chat',
  global_instructions: '',
  memory_enabled: true,
  sensitive_filter_enabled: true,
  auto_cleanup_enabled: true,
  auto_cleanup_days: 180,
  monthly_token_budget: 1000000,
  budget_hard_limit: true,
  audit_retention_days: 180,
  version: 4,
  updated_at: '2026-12-21T08:00:00.000Z',
}

const results = []

function record(id, payload) {
  results.push({ id, ...payload })
  console.log(`  ${id}: ${JSON.stringify(payload)}`)
}

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function installStubs(page, state) {
  await page.route('**/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const method = req.method()

    if (path === '/v1/auth/refresh' && method === 'POST') {
      if (state.authed === false)
        return json(route, { code: 'UNAUTHENTICATED', message: '未登录' }, 401)
      return json(route, { access_token: 'stub-access-token' })
    }
    if (path === '/v1/me') {
      if (state.authed === false)
        return json(route, { code: 'UNAUTHENTICATED', message: '未登录' }, 401)
      return json(route, USER)
    }
    if (path === '/v1/auth/logout') return route.fulfill({ status: 204, body: '' })
    if (path === '/v1/settings' && method === 'GET') {
      return json(route, { ...SETTINGS, theme: state.theme })
    }
    if (path === '/v1/settings/memories') return json(route, { items: [] })
    if (path === '/v1/settings/cleanup-preview') return json(route, { eligible_count: 0 })
    if (path === '/v1/providers') return json(route, { items: [PROVIDER] })
    if (path === '/v1/models' || path === '/v1/models/models') return json(route, { items: MODELS })
    if (path === '/v1/knowledge-bases') return json(route, { items: [KB], next_cursor: null })
    if (path === '/v1/knowledge-bases/kb-1') return json(route, KB)
    if (path === '/v1/knowledge-bases/kb-1/documents') {
      return json(route, { items: DOCS, next_cursor: null })
    }
    if (path === '/v1/knowledge-bases/kb-1/search-config') {
      return json(route, {
        mode: 'hybrid',
        top_k: 6,
        score_threshold: 0.2,
        rerank_enabled: false,
        rerank_model_id: null,
        limit: 5000,
        similarity: 0,
        query_extension: false,
        query_extension_model_id: null,
        query_extension_prompt: null,
        updated_at: '2026-12-21T09:00:00.000Z',
      })
    }
    if (path === '/v1/knowledge-base-folders') return json(route, { items: [] })
    if (path === '/v1/audit-logs') return json(route, { items: AUDIT_ITEMS, next_cursor: null })
    if (path === '/v1/notifications') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/todos') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/conversations') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/usage/summary') {
      return json(route, {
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
      })
    }
    if (method === 'GET') return json(route, { items: [], next_cursor: null })
    return json(route, {})
  })
}

async function newPage(browser, { viewport, theme = 'light', hasTouch = false }) {
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    hasTouch,
    isMobile: hasTouch,
  })
  const page = await ctx.newPage()
  await page.addInitScript((t) => localStorage.setItem('agentstudio.theme', t), theme)
  const errors = []
  const failed = []
  const chunks = new Set()
  page.on('pageerror', (error) => errors.push(String(error)))
  page.on('requestfailed', (req) => failed.push(`${req.method()} ${req.url()}`))
  page.on('response', (res) => {
    const url = res.url()
    if (/\/assets\/[^/]+\.js$/.test(url) && !url.includes('vendor-react'))
      chunks.add(url.split('/').pop())
  })
  return { ctx, page, errors, failed, chunks }
}

/** Reads the accessibility surface the guard asserts in unit tests, from the live DOM. */
const tableFacts = () => {
  const tables = [...document.querySelectorAll('table')]
  return tables.map((table) => {
    const cells = [...table.querySelectorAll('th')]
    const scoped = cells.filter((cell) => cell.getAttribute('scope') === 'col').length
    const wrapper = table.closest('[role="region"]')
    return {
      label: table.getAttribute('aria-label') ?? table.getAttribute('aria-labelledby') ?? null,
      headers: cells.length,
      scopedHeaders: scoped,
      wrapper: wrapper
        ? {
            role: wrapper.getAttribute('role'),
            tabIndex: wrapper.getAttribute('tabindex'),
            label: wrapper.getAttribute('aria-label'),
            focusable: wrapper.tabIndex === 0,
          }
        : null,
    }
  })
}

/**
 * Walks the real Tab order until the named scroll region receives focus. Reading
 * `tabindex` back proves nothing; only keyboard traversal proves WCAG 2.1.1, and it also
 * surfaces whether a focus ring is actually drawn (WCAG 2.4.7).
 */
async function tabToRegion(page, labelFragment, maxSteps = 120) {
  for (let step = 1; step <= maxSteps; step += 1) {
    await page.keyboard.press('Tab')
    const info = await page.evaluate((fragment) => {
      const el = document.activeElement
      if (!el) return null
      const style = getComputedStyle(el)
      const outlineWidth = Number.parseFloat(style.outlineWidth) || 0
      const outlineVisible = style.outlineStyle !== 'none' && outlineWidth > 0
      return {
        role: el.getAttribute('role'),
        label: el.getAttribute('aria-label') ?? '',
        boxShadow: style.boxShadow,
        outline: `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`,
        focusVisible: outlineVisible || style.boxShadow !== 'none',
      }
    }, labelFragment)
    if (info && info.role === 'region' && info.label.includes(labelFragment)) {
      return {
        reachedAtTabStep: step,
        label: info.label,
        focusIndicator: info.focusVisible ? info.outline : 'MISSING',
        boxShadow: info.boxShadow,
      }
    }
  }
  return null
}

async function assertTheme(page, expected, label) {
  const resolved = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    preference: document.documentElement.dataset.themePreference,
    bodyBg: getComputedStyle(document.body).backgroundColor,
  }))
  if (resolved.theme !== expected) {
    throw new Error(`${label}: expected theme ${expected}, got ${JSON.stringify(resolved)}`)
  }
  return resolved
}

async function main() {
  const browser = await chromium.launch({ executablePath: EXEC })
  const state = { theme: 'light' }

  // ---------- 知识库文件表：表格语义 + 滚动容器 + 桌面/深色/移动 ----------
  for (const view of [
    { name: 'desktop_light', viewport: { width: 1440, height: 900 }, theme: 'light' },
    { name: 'desktop_dark', viewport: { width: 1440, height: 900 }, theme: 'dark' },
    { name: 'mobile_light', viewport: { width: 390, height: 844 }, theme: 'light', hasTouch: true },
  ]) {
    const { ctx, page, errors, failed, chunks } = await newPage(browser, view)
    state.theme = view.theme
    await installStubs(page, state)
    await page.goto(`${BASE}/knowledge/kb-1`, { waitUntil: 'networkidle' })
    const table = page.locator('table').first()
    await table.waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForTimeout(400)

    const facts = await page.evaluate(tableFacts)
    const scrollable = await page.evaluate(() => {
      const wrapper = document.querySelector('[role="region"][aria-label*="知识库文件列表"]')
      if (!wrapper) return null
      return {
        scrollWidth: wrapper.scrollWidth,
        clientWidth: wrapper.clientWidth,
        overflows: wrapper.scrollWidth > wrapper.clientWidth + 1,
      }
    })
    // Focusability is proven by moving focus, not by reading the attribute back.
    const themeFacts = await assertTheme(page, view.theme, `KB-TABLE-${view.name}`)
    // 基线图取未聚焦形态，键盘焦点态单独留一张，避免把焦点环混进视觉基线
    await page.screenshot({ path: join(OUT, `kb_table_${view.name}.png`) })
    const keyboard = await tabToRegion(page, '知识库文件列表，可横向滚动')
    if (keyboard) {
      await page.screenshot({ path: join(OUT, `kb_table_${view.name}_keyboard_focus.png`) })
    }
    record(`KB-TABLE-${view.name}`, {
      theme: themeFacts,
      table: facts[0] ?? null,
      scroll: scrollable,
      keyboardReach: keyboard,
      chunksLoadedBeyondEntry: [...chunks],
      pageErrors: errors,
      failedRequests: failed,
    })
    await ctx.close()
  }

  // ---------- 模型服务表：宽表容器 + 深色 ----------
  {
    const { ctx, page, errors } = await newPage(browser, {
      viewport: { width: 1440, height: 900 },
      theme: 'light',
    })
    state.theme = 'light'
    await installStubs(page, state)
    await page.goto(`${BASE}/models`, { waitUntil: 'networkidle' })
    await page.locator('table').first().waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForTimeout(400)
    const facts = await page.evaluate(tableFacts)
    await page.screenshot({ path: join(OUT, 'models_table_desktop_light.png') })
    record('MODELS-TABLE-desktop_light', { table: facts[0] ?? null, pageErrors: errors })
    await ctx.close()
  }

  // ---------- 操作记录表：桌面浅色/深色 + 键盘可达 ----------
  for (const theme of ['light', 'dark']) {
    const { ctx, page, errors } = await newPage(browser, {
      viewport: { width: 1440, height: 900 },
      theme,
    })
    state.theme = theme
    await installStubs(page, state)
    await page.goto(`${BASE}/settings/audit`, { waitUntil: 'networkidle' })
    await page.locator('table').first().waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForTimeout(400)
    const facts = await page.evaluate(tableFacts)
    const themeFacts = await assertTheme(page, theme, `AUDIT-TABLE-desktop_${theme}`)
    await page.screenshot({ path: join(OUT, `audit_table_desktop_${theme}.png`) })
    const keyboard = await tabToRegion(page, '操作记录，可横向滚动')
    if (keyboard) {
      await page.screenshot({ path: join(OUT, `audit_table_desktop_${theme}_keyboard_focus.png`) })
    }
    record(`AUDIT-TABLE-desktop_${theme}`, {
      theme: themeFacts,
      table: facts[0] ?? null,
      keyboardReach: keyboard,
      pageErrors: errors,
    })
    await ctx.close()
  }

  // ---------- 登录页：未登录入口，只应加载入口 chunk 组，不得拉业务页 chunk ----------
  {
    const { ctx, page, errors, chunks } = await newPage(browser, {
      viewport: { width: 1440, height: 900 },
      theme: 'light',
    })
    state.authed = false
    state.theme = 'light'
    await installStubs(page, state)
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' })
    await page.getByRole('heading').first().waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForTimeout(300)
    // 登录页浅色基线已由 typography/login_desktop_light.png 单点持有，这里不再重拍同一画面，
    // 只登记入口 chunk 的加载事实，避免出现两张字节相同的"证据"。
    const routeChunks = [...chunks].filter(
      (name) => !/^(vendor-|index-|rolldown-runtime|errors-|cn-|modal-)/.test(name),
    )
    record('LOGIN-ENTRY-desktop_light', {
      routeChunks,
      loaded: [...chunks],
      businessChunksLeaked: routeChunks,
      pageErrors: errors,
    })
    state.authed = true
    await ctx.close()
  }

  await browser.close()
  writeFileSync(join(OUT, 'capture_results.json'), `${JSON.stringify(results, null, 2)}\n`)
  console.log(`\n截图与结果已写入 ${OUT}`)
}

await main()
