#!/usr/bin/env node
/**
 * 层叠换代（@layer 分层 + 去 !important）的等价性证据采集。
 *
 * 判据不是「看起来一样」，而是同视口、同桩数据下量测到的计算样式与像素差：
 *   1. base 层必须低于 components 层——用「组件内 margin 是否被 base 的 `p{margin:0}` 吃掉」直接探；
 *   2. 关键表面与控件（壳层底色、侧栏宽、顶栏高、主按钮、表格单元格）取值必须与改前一致；
 *   3. 整页截图逐张留档，供人工比对拍板。
 *
 * 运行前：
 *   cd apps/web && ../../node_modules/.bin/vite build
 *   cd apps/web && ../../node_modules/.bin/vite preview --port 5199 --strictPort
 *   node scripts/cascade_layer_capture.mjs                 # 默认写 docs/visual_baselines/cascade_layers
 *   CAPTURE_OUT=/tmp/cascade_before node scripts/cascade_layer_capture.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const OUT = process.env.CAPTURE_OUT || join(REPO, 'docs/visual_baselines/cascade_layers')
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
const TODOS = [
  {
    id: 't1',
    project_id: null,
    title: '对齐层叠换代证据',
    status: 'todo',
    priority: 'high',
    due_date: '2026-12-28',
    created_at: '2026-12-26T00:00:00.000Z',
    updated_at: '2026-12-26T00:00:00.000Z',
  },
  {
    id: 't2',
    project_id: null,
    title: '补 95 条视觉基线的人工签署',
    status: 'doing',
    priority: 'medium',
    due_date: '2026-12-31',
    created_at: '2026-12-25T00:00:00.000Z',
    updated_at: '2026-12-25T00:00:00.000Z',
  },
]

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function installStubs(page, { authenticated = true } = {}) {
  await page.route('**/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/v1/auth/refresh') {
      // 登录页必须保持未登录，否则前端会直接跳 /chat，两张图会变成同一页。
      if (!authenticated) {
        return route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: '请先登录' } }),
        })
      }
      return json(route, { access_token: 'stub' })
    }
    if (path === '/v1/me') return json(route, USER)
    if (path === '/v1/settings') return json(route, { theme: 'light' })
    if (path === '/v1/providers') return json(route, { items: [PROVIDER] })
    if (path.startsWith('/v1/models')) return json(route, { items: MODELS })
    if (path.startsWith('/v1/agents')) return json(route, { items: [], next_cursor: null })
    if (path.startsWith('/v1/todos')) return json(route, { items: TODOS, next_cursor: null })
    if (path.startsWith('/v1/projects')) return json(route, { items: [], next_cursor: null })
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
        by_model: [
          {
            model_id: 'm1',
            model_name: 'deepseek-chat',
            calls: 12,
            input_tokens: 42000,
            output_tokens: 18000,
            cost_estimate: 1.36,
          },
        ],
        by_source: [],
        series: [],
      })
    }
    if (req.method() === 'GET') return json(route, { items: [], next_cursor: null })
    return json(route, {})
  })
}

const MEASURE = () => {
  const pick = (selector) => {
    const el = document.querySelector(selector)
    if (!el) return null
    const cs = getComputedStyle(el)
    const rect = el.getBoundingClientRect()
    return {
      fontSize: cs.fontSize,
      color: cs.color,
      background: cs.backgroundColor,
      marginTop: cs.marginTop,
      paddingTop: cs.paddingTop,
      borderRadius: cs.borderTopLeftRadius,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    }
  }
  const info = document.querySelector('[class*="defaultInfo"]')
  const infoP = info ? info.querySelector('p') : null
  const cell = document.querySelector('table tbody td')
  const layerFirst = Array.from(document.styleSheets).findIndex((sheet) => {
    try {
      return Array.from(sheet.cssRules).some(
        (rule) => rule.constructor.name === 'CSSLayerStatementRule',
      )
    } catch {
      return false
    }
  })
  return {
    body: pick('body'),
    shell: pick('[class*="shell"]'),
    sidebar: pick('[class*="sidebar"]'),
    topbar: pick('[class*="topbar"]'),
    primaryButton: pick('button[class*="btn"]'),
    infoParagraph: infoP
      ? {
          marginTop: getComputedStyle(infoP).marginTop,
          fontSize: getComputedStyle(infoP).fontSize,
          color: getComputedStyle(infoP).color,
        }
      : null,
    tableCell: cell
      ? {
          paddingTop: getComputedStyle(cell).paddingTop,
          color: getComputedStyle(cell).color,
        }
      : null,
    layerStatementSheetIndex: layerFirst,
  }
}

const VIEWS = [
  { id: 'login_1440', url: '/login', viewport: { width: 1440, height: 900 } },
  { id: 'chat_1440', url: '/chat', viewport: { width: 1440, height: 900 } },
  { id: 'models_1440', url: '/models', viewport: { width: 1440, height: 900 } },
  { id: 'usage_1440', url: '/usage', viewport: { width: 1440, height: 900 } },
  { id: 'workspace_1440', url: '/workspace', viewport: { width: 1440, height: 900 } },
  { id: 'knowledge_1440', url: '/knowledge', viewport: { width: 1440, height: 900 } },
  { id: 'knowledge_390', url: '/knowledge', viewport: { width: 390, height: 844 }, touch: true },
]

const results = []
const browser = await chromium.launch({ executablePath: EXEC })
try {
  for (const view of VIEWS) {
    const ctx = await browser.newContext({
      viewport: view.viewport,
      deviceScaleFactor: 2,
      hasTouch: Boolean(view.touch),
      isMobile: Boolean(view.touch),
    })
    const page = await ctx.newPage()
    await page.addInitScript(() => localStorage.setItem('agentstudio.theme', 'light'))
    await installStubs(page, { authenticated: view.url !== '/login' })
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.goto(`${BASE}${view.url}`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(800)
    if (view.url !== '/login' && new URL(page.url()).pathname === '/login') {
      throw new Error(`${view.id}: 采集落到登录页，证据无效（检查桩或等待时长）`)
    }
    const metrics = await page.evaluate(MEASURE)
    const overflow = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }))
    await page.screenshot({ path: join(OUT, `${view.id}.png`), fullPage: false })
    results.push({ ...view, metrics, overflow, errors })
    console.log(`  ${view.id.padEnd(16)} scroll=${overflow.scrollWidth}/${overflow.innerWidth}`)
    await ctx.close()
  }
} finally {
  await browser.close()
}

writeFileSync(join(OUT, 'capture_results.json'), `${JSON.stringify(results, null, 2)}\n`)
const bad = results.filter((r) => r.overflow.scrollWidth > r.overflow.innerWidth + 1)
console.log(`\nWrote ${results.length} views to ${OUT}`)
if (bad.length) {
  console.log(`horizontal overflow on: ${bad.map((r) => r.id).join(', ')}`)
  process.exitCode = 1
}
