#!/usr/bin/env node
/**
 * 断点矩阵证据采集。
 *
 * 每个断点档各截一张应用内页面，并量测 `scrollWidth` 是否超出视口——断点收敛后最容易出的是
 * 横向溢出，光看图看不出来，必须同时断言。
 *
 * 运行前：
 *   cd apps/web && ../../node_modules/.bin/vite build
 *   cd apps/web && ../../node_modules/.bin/vite preview --port 5199 --strictPort
 *   node scripts/layout_breakpoint_capture.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const OUT = process.env.CAPTURE_OUT ?? '/tmp/agentstudio_visual/layout_breakpoints'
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

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function installStubs(page) {
  await page.route('**/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/v1/auth/refresh') {
      return json(route, path.includes('login') ? { code: 'X' } : { access_token: 'stub' })
    }
    if (path === '/v1/me') return json(route, USER)
    if (path === '/v1/settings') return json(route, { theme: 'light' })
    if (path === '/v1/providers') return json(route, { items: [PROVIDER] })
    if (path.startsWith('/v1/models')) return json(route, { items: MODELS })
    if (path.startsWith('/v1/agents')) return json(route, { items: AGENTS, next_cursor: null })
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
    if (req.method() === 'GET') return json(route, { items: [], next_cursor: null })
    return json(route, {})
  })
}

const OVERFLOW = () => {
  const doc = document.documentElement
  const offenders = []
  for (const el of document.querySelectorAll('*')) {
    const rect = el.getBoundingClientRect()
    if (rect.width === 0) continue
    if (rect.right > window.innerWidth + 1) {
      offenders.push({
        tag: el.tagName.toLowerCase(),
        cls: (el.className || '').toString().slice(0, 60),
        right: Math.round(rect.right),
      })
    }
  }
  return {
    innerWidth: window.innerWidth,
    scrollWidth: doc.scrollWidth,
    horizontalOverflow: doc.scrollWidth > window.innerWidth + 1,
    offenders: offenders.slice(0, 5),
  }
}

const VIEWS = [
  { id: 'login_375', url: '/login', viewport: { width: 375, height: 812 }, touch: true },
  { id: 'models_768', url: '/models', viewport: { width: 768, height: 1024 } },
  { id: 'agents_768', url: '/agents', viewport: { width: 768, height: 1024 } },
  { id: 'models_1024', url: '/models', viewport: { width: 1024, height: 768 } },
  { id: 'agents_1024', url: '/agents', viewport: { width: 1024, height: 768 } },
  { id: 'workspace_1280', url: '/workspace', viewport: { width: 1280, height: 800 } },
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
    await installStubs(page)
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.goto(`${BASE}${view.url}`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(400)
    const overflow = await page.evaluate(OVERFLOW)
    await page.screenshot({ path: join(OUT, `${view.id}.png`), fullPage: false })
    results.push({ ...view, overflow, errors })
    console.log(
      `  ${view.id.padEnd(16)} ${view.viewport.width}x${view.viewport.height} ` +
        `scroll=${overflow.scrollWidth} overflow=${overflow.horizontalOverflow}`,
    )
    await ctx.close()
  }
} finally {
  await browser.close()
}

writeFileSync(
  join(OUT, 'meta.json'),
  `${JSON.stringify(
    Object.fromEntries(
      results.map((r) => [
        `${r.id}.png`,
        { viewport: `${r.viewport.width}x${r.viewport.height}@2x`, theme: 'light' },
      ]),
    ),
    null,
    2,
  )}\n`,
)
writeFileSync(join(OUT, 'capture_results.json'), `${JSON.stringify(results, null, 2)}\n`)
const bad = results.filter((r) => r.overflow.horizontalOverflow)
console.log(`\nWrote ${results.length} views to ${OUT}`)
if (bad.length) {
  console.log(`horizontal overflow on: ${bad.map((r) => r.id).join(', ')}`)
  process.exitCode = 1
}
