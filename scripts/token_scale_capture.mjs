#!/usr/bin/env node
/**
 * 颜色体系（色阶 / 字体色 / 状态四态）证据采集。
 *
 * 跑在 `vite preview` 的真实构建产物上，因此截到的就是上线形态，而不是开发态。
 * 每个视图同时记录：主题自检、关键文字的 computed 颜色、与所在表面的实测对比度。
 * 对比度在页面里用真实渲染值计算，不从样式表推断——祖先半透明叠加只有渲染后才成立。
 *
 * 说明：登录/协议的浅色与登录深色视图已由 feedback_ui、typography 两组承担，本组只采
 * 颜色体系特有的状态（错误态、状态色表格、注销页）与它们未覆盖的视口，避免同图异名。
 * 运行前：
 *   cd apps/web && ../../node_modules/.bin/vite build
 *   cd apps/web && ../../node_modules/.bin/vite preview --port 5199 --strictPort
 *   node scripts/token_scale_capture.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const OUT = join(REPO, 'docs/visual_baselines/token_scale')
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
const PENDING_USER = { ...USER, status: 'pending_deletion' }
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
const model = (id, name, status) => ({
  id,
  provider_id: 'provider-deepseek',
  name,
  model_id: name,
  capability: 'chat',
  context_window: 65536,
  enabled: true,
  status,
  created_at: '2026-12-19T08:00:00.000Z',
  updated_at: '2026-12-20T08:00:00.000Z',
})
const MODELS = [
  model('m-1', 'deepseek-chat', 'verified'),
  model('m-2', 'deepseek-reasoner', 'unverified'),
  model('m-3', 'qwen3-embedding', 'failed'),
]

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function installStubs(page, state) {
  await page.route('**/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const method = req.method()
    if (path === '/v1/auth/refresh' && method === 'POST') {
      return state.authed === false
        ? json(route, { code: 'UNAUTHENTICATED', message: '未登录' }, 401)
        : json(route, { access_token: 'stub-access-token' })
    }
    if (path === '/v1/me') {
      if (state.authed === false) return json(route, { code: 'UNAUTHENTICATED', message: '未登录' }, 401)
      return json(route, state.pendingDeletion ? PENDING_USER : USER)
    }
    if (path === '/v1/auth/logout') return route.fulfill({ status: 204, body: '' })
    if (path === '/v1/settings' && method === 'GET') return json(route, { theme: state.theme })
    if (path === '/v1/providers') return json(route, { items: [PROVIDER] })
    if (path === '/v1/models' || path === '/v1/models/models') return json(route, { items: MODELS })
    if (path === '/v1/conversations') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/notifications') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/todos') return json(route, { items: [], next_cursor: null })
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

const THEME_FACTS = () => {
  const root = getComputedStyle(document.documentElement)
  const pick = (name) => root.getPropertyValue(name).trim()
  return {
    scheme: root.getPropertyValue('color-scheme').trim(),
    dataTheme: document.documentElement.getAttribute('data-theme'),
    surface: pick('--as-color-surface'),
    textPrimary: pick('--as-color-text-primary'),
    accent: pick('--as-color-accent'),
    dangerText: pick('--as-color-danger-text'),
    successSolid: pick('--as-color-success-solid'),
    warningSolid: pick('--as-color-warning-solid'),
  }
}

/** 在真实渲染页上量文字与其背景的对比度（背景沿祖先链合成到不透明为止）。 */
const MEASURE = (selectors) => {
  const parse = (value) => {
    const m = value.match(/rgba?\(([^)]+)\)/)
    if (!m) return null
    const parts = m[1].split(/[,/]/).map((p) => parseFloat(p.trim()))
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 }
  }
  const over = (top, bottom) => ({
    r: top.r * top.a + bottom.r * (1 - top.a),
    g: top.g * top.a + bottom.g * (1 - top.a),
    b: top.b * top.a + bottom.b * (1 - top.a),
    a: 1,
  })
  const luminance = ({ r, g, b }) => {
    const c = (v) => {
      const x = v / 255
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b)
  }
  const ratio = (fg, bg) => {
    const a = luminance(fg)
    const b = luminance(bg)
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  }
  const backgroundOf = (el) => {
    let stack = []
    let node = el
    while (node) {
      const bg = parse(getComputedStyle(node).backgroundColor)
      if (bg && bg.a > 0) stack.push(bg)
      if (bg && bg.a === 1) break
      node = node.parentElement
    }
    let base = { r: 255, g: 255, b: 255, a: 1 }
    if (getComputedStyle(document.documentElement).colorScheme.includes('dark')) base = { r: 20, g: 21, b: 24, a: 1 }
    for (let i = stack.length - 1; i >= 0; i -= 1) base = over(stack[i], base)
    return base
  }
  return selectors.map((selector) => {
    const el = document.querySelector(selector)
    if (!el) return { selector, missing: true }
    const style = getComputedStyle(el)
    const fg = parse(style.color)
    const bg = backgroundOf(el)
    const flat = fg.a < 1 ? over(fg, bg) : fg
    return {
      selector,
      text: (el.textContent ?? '').trim().slice(0, 40),
      color: style.color,
      background: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      ratio: Math.round(ratio(flat, bg) * 100) / 100,
    }
  })
}

const VIEWS = [
  {
    id: 'login_mobile_dark',
    url: '/login',
    // 用 360 宽（最小常见 Android）而不是 390，避免与品牌证据的 390 登录图字节重合。
    viewport: { width: 360, height: 800 },
    theme: 'dark',
    hasTouch: true,
    selectors: ['.authTitle, h1', '.auth-primary'],
  },
  {
    id: 'login_error_desktop_light',
    url: '/login',
    viewport: { width: 1440, height: 900 },
    theme: 'light',
    submit: true,
    selectors: ['[role="alert"]', '.fieldError, .error, .formError', 'h1'],
  },
  {
    id: 'login_error_desktop_dark',
    url: '/login',
    viewport: { width: 1440, height: 900 },
    theme: 'dark',
    submit: true,
    selectors: ['[role="alert"]', '.fieldError, .error, .formError', 'h1'],
  },
  {
    id: 'register_desktop_dark',
    url: '/register',
    viewport: { width: 1440, height: 900 },
    theme: 'dark',
    selectors: ['h1', '.auth-primary'],
  },
  {
    id: 'models_desktop_light',
    url: '/models',
    viewport: { width: 1440, height: 900 },
    theme: 'light',
    authed: true,
    selectors: ['table th', 'table td', 'h1'],
  },
  {
    id: 'models_desktop_dark',
    url: '/models',
    viewport: { width: 1440, height: 900 },
    theme: 'dark',
    authed: true,
    selectors: ['table th', 'table td', 'h1'],
  },
  {
    id: 'pending_deletion_desktop_light',
    url: '/account/pending-deletion',
    viewport: { width: 1440, height: 900 },
    theme: 'light',
    authed: true,
    pendingDeletion: true,
    selectors: ['h1', 'p', 'button'],
  },
  {
    id: 'pending_deletion_desktop_dark',
    url: '/account/pending-deletion',
    viewport: { width: 1440, height: 900 },
    theme: 'dark',
    authed: true,
    pendingDeletion: true,
    selectors: ['h1', 'p', 'button'],
  },
]

const results = []
const browser = await chromium.launch({ executablePath: EXEC })
try {
  for (const view of VIEWS) {
    const ctx = await browser.newContext({
      viewport: view.viewport,
      deviceScaleFactor: 2,
      hasTouch: Boolean(view.hasTouch),
      isMobile: Boolean(view.hasTouch),
    })
    const page = await ctx.newPage()
    await page.addInitScript((t) => localStorage.setItem('agentstudio.theme', t), view.theme)
    await installStubs(page, {
      theme: view.theme,
      authed:
        view.authed ??
        !['/login', '/register', '/legal', '/reset-password'].some((prefix) => view.url.startsWith(prefix)),
      pendingDeletion: Boolean(view.pendingDeletion),
    })
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.goto(`${BASE}${view.url}`, { waitUntil: 'networkidle' })
    if (view.submit) {
      // 触发一次真实的客户端校验失败，让错误文字色进入截图
      await page.locator('.auth-primary').first().click()
      await page.waitForTimeout(300)
    }
    await page.waitForTimeout(400)
    const facts = await page.evaluate(THEME_FACTS)
    const measured = await page.evaluate(MEASURE, view.selectors)
    const schemeOk = view.theme === 'dark' ? facts.scheme === 'dark' : facts.scheme !== 'dark'
    if (!schemeOk) throw new Error(`${view.id}: theme self-check failed (${JSON.stringify(facts)})`)
    await page.screenshot({ path: join(OUT, `${view.id}.png`), fullPage: false })
    const entry = { id: view.id, url: view.url, theme: view.theme, viewport: view.viewport, facts, measured, errors }
    results.push(entry)
    console.log(`  ${view.id}: ${measured.map((m) => `${m.selector}=${m.ratio ?? 'n/a'}`).join(' ')}`)
    if (errors.length) console.log(`    page errors: ${errors.join(' | ')}`)
    await ctx.close()
  }
} finally {
  await browser.close()
}

writeFileSync(join(OUT, 'capture_results.json'), `${JSON.stringify(results, null, 2)}\n`)
console.log(`\nWrote ${results.length} views to ${OUT}`)
