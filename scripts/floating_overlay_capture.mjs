#!/usr/bin/env node
/**
 * 浮层行为证据采集。
 *
 * 四个真实浮层（会话更多菜单、用户菜单、待办「移动到…」、成果「更多」）都必须在视口内完整可见：
 * 面板渲染到 body、使用 position: fixed、rect 不越界。只截图看不出来，所以要同时断言 rect。
 *
 * 运行前：
 *   cd apps/web && ../../node_modules/.bin/vite build
 *   cd apps/web && ../../node_modules/.bin/vite preview --port 5199 --strictPort
 *   node scripts/floating_overlay_capture.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const OUT = process.env.CAPTURE_OUT ?? '/tmp/agentstudio_visual/floating_overlay'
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

const CONVERSATIONS = Array.from({ length: 30 }, (_, index) => ({
  id: `conv-${index + 1}`,
  title: `第 ${index + 1} 个对话：季度复盘与资料整理`,
  status: 'replied',
  message_count: index + 1,
  created_at: '2026-12-20T02:00:00.000Z',
  updated_at: '2026-12-25T02:00:00.000Z',
  last_message_at: '2026-12-25T02:00:00.000Z',
}))

const TODOS = Array.from({ length: 14 }, (_, index) => ({
  id: `todo-${index + 1}`,
  title: `待办 ${index + 1}：整理第 ${index + 1} 周的会议纪要`,
  priority: index % 3 === 0 ? 'high' : index % 3 === 1 ? 'medium' : 'low',
  repeat: 'none',
  status: 'todo',
  version: 1,
  created_at: '2026-12-20T02:00:00.000Z',
  updated_at: '2026-12-25T02:00:00.000Z',
}))

const ARTIFACTS = [
  {
    id: 'artifact-1',
    name: '季度复盘纪要',
    type: 'markdown',
    revision: 3,
    version: 3,
    version_count: 3,
    created_at: '2026-12-20T02:00:00.000Z',
    updated_at: '2026-12-25T02:00:00.000Z',
  },
]

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function installStubs(page, theme = 'light') {
  await page.route('**/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/v1/auth/refresh') return json(route, { access_token: 'stub' })
    if (path === '/v1/me') return json(route, USER)
    if (path === '/v1/settings') return json(route, { theme })
    if (path === '/v1/providers') return json(route, { items: [] })
    if (path.startsWith('/v1/conversations')) {
      return json(route, { items: CONVERSATIONS, next_cursor: null })
    }
    if (path.startsWith('/v1/todos/') && req.method() === 'PATCH') {
      const id = path.split('/').pop()
      const todo = TODOS.find((item) => item.id === id) ?? TODOS[0]
      return json(route, { ...todo, status: 'doing', version: 2 })
    }
    if (path.startsWith('/v1/todos')) return json(route, { items: TODOS, next_cursor: null })
    if (path.startsWith('/v1/artifacts/')) return json(route, ARTIFACTS[0])
    if (path.startsWith('/v1/artifacts'))
      return json(route, { items: ARTIFACTS, next_cursor: null })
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

const PANEL_PROBE = (selector) => {
  const panel = document.querySelector(selector)
  if (!panel) return { found: false }
  const rect = panel.getBoundingClientRect()
  const style = getComputedStyle(panel)
  return {
    found: true,
    rect: {
      top: Math.round(rect.top),
      left: Math.round(rect.left),
      right: Math.round(rect.right),
      bottom: Math.round(rect.bottom),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
    position: style.position,
    overflowY: style.overflowY,
    portaledToBody: panel.parentElement === document.body,
    insideViewport:
      rect.top >= -1 &&
      rect.left >= -1 &&
      rect.right <= window.innerWidth + 1 &&
      rect.bottom <= window.innerHeight + 1,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  }
}

const SCENES = [
  {
    id: 'sidebar_last_item_menu',
    url: '/chat',
    viewport: { width: 1280, height: 800 },
    theme: 'light',
    prepare: async (page) => {
      await page.evaluate(() => {
        const list = document.querySelector('[aria-label="对话列表"], nav')
        if (list) list.scrollTop = list.scrollHeight
      })
      const last = page.locator('button[aria-label^="对话操作："]').last()
      await last.scrollIntoViewIfNeeded()
      await last.click()
    },
    selector: '[role="menu"][aria-label^="对话操作："]',
    name: '会话列表末项更多菜单',
    // The panel is portaled out of the list item, so a mousedown on it must not
    // read as an outside click and close the menu before the item fires.
    verify: async (page) => {
      await page.getByRole('menuitem', { name: '重命名' }).first().click()
      await page.waitForTimeout(250)
      const opened = await page.locator('input[value*="第 30 个对话"]').count()
      return opened > 0
    },
  },
  {
    id: 'sidebar_last_item_menu_flip',
    url: '/chat',
    viewport: { width: 1280, height: 560 },
    theme: 'light',
    prepare: async (page) => {
      await page.evaluate(() => {
        const list = document.querySelector('[aria-label="对话列表"], nav')
        if (list) list.scrollTop = list.scrollHeight
      })
      const last = page.locator('button[aria-label^="对话操作："]').last()
      await last.scrollIntoViewIfNeeded()
      await last.click()
    },
    selector: '[role="menu"][aria-label^="对话操作："]',
    name: '会话末项菜单（短视口翻转）',
  },
  {
    id: 'sidebar_user_menu',
    url: '/chat',
    viewport: { width: 1280, height: 800 },
    theme: 'light',
    prepare: async (page) => {
      await page.locator('aside button[aria-haspopup="menu"][aria-expanded]').last().click()
    },
    selector: '[role="menu"][aria-label="用户菜单"]',
    name: '侧栏用户菜单',
    verify: async (page) => {
      await page.getByRole('menuitem', { name: '系统设置' }).first().click()
      await page.waitForTimeout(400)
      return new URL(page.url()).pathname === '/settings'
    },
  },
  {
    id: 'sidebar_user_menu_flip',
    url: '/chat',
    viewport: { width: 1280, height: 560 },
    theme: 'dark',
    prepare: async (page) => {
      await page.locator('aside button[aria-haspopup="menu"][aria-expanded]').last().click()
    },
    selector: '[role="menu"][aria-label="用户菜单"]',
    name: '侧栏用户菜单（短视口翻转・深色）',
  },
  {
    id: 'workspace_move_menu',
    url: '/workspace',
    viewport: { width: 1280, height: 800 },
    theme: 'light',
    prepare: async (page) => {
      await page.getByRole('button', { name: '看板' }).first().click()
      await page.waitForTimeout(300)
      await page
        .getByRole('button', { name: /移动到…/ })
        .first()
        .click()
    },
    selector: '[role="menu"][aria-label^="将「"]',
    name: '待办移动到菜单',
    verify: async (page) => {
      // The panel is portaled, so the click has to reach the item and issue the
      // status change; a mousedown read as an outside click would swallow it.
      const patch = page.waitForRequest(
        (request) =>
          /\/v1\/todos\/[^/]+$/.test(new URL(request.url()).pathname) &&
          request.method() === 'PATCH',
        { timeout: 4000 },
      )
      await page.getByRole('menuitem', { name: '移到进行中' }).first().click()
      const request = await patch
      return JSON.parse(request.postData() ?? '{}').status === 'doing'
    },
  },
  {
    id: 'workspace_artifact_more_menu',
    url: '/workspace?tab=artifacts',
    viewport: { width: 1280, height: 800 },
    theme: 'light',
    prepare: async (page) => {
      const tab = page.getByRole('tab', { name: /成果/ })
      if (await tab.count()) await tab.first().click()
      await page.waitForTimeout(300)
      await page.getByRole('button', { name: /预览/ }).first().click()
      await page.waitForTimeout(400)
      await page.getByRole('button', { name: '更多' }).first().click()
    },
    selector: '[role="menu"][aria-label="成果更多操作"]',
    name: '成果更多菜单',
    verify: async (page) => {
      await page
        .getByRole('menuitem', { name: /版本历史/ })
        .first()
        .click()
      await page.waitForTimeout(500)
      return (await page.getByRole('dialog').filter({ hasText: '历史版本' }).count()) > 0
    },
  },
]

const results = []
const browser = await chromium.launch({ executablePath: EXEC })
try {
  for (const scene of SCENES) {
    const ctx = await browser.newContext({
      viewport: scene.viewport,
      deviceScaleFactor: 2,
    })
    const page = await ctx.newPage()
    await page.addInitScript(
      (theme) => localStorage.setItem('agentstudio.theme', theme),
      scene.theme,
    )
    await installStubs(page, scene.theme)
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.goto(`${BASE}${scene.url}`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(400)
    let probe
    try {
      await scene.prepare(page)
      await page.waitForTimeout(250)
      probe = await page.evaluate(PANEL_PROBE, scene.selector)
    } catch (error) {
      probe = { found: false, error: String(error) }
    }
    await page.screenshot({ path: join(OUT, `${scene.id}.png`), fullPage: false })
    let verifyPassed = null
    if (scene.verify && probe.found) {
      try {
        verifyPassed = await scene.verify(page)
      } catch (error) {
        verifyPassed = false
        errors.push(String(error))
      }
    }
    results.push({ ...scene, prepare: undefined, verify: undefined, probe, verifyPassed, errors })
    console.log(
      `  ${scene.id.padEnd(32)} found=${probe.found} inside=${probe.insideViewport} ` +
        `position=${probe.position} body=${probe.portaledToBody} action=${verifyPassed} ${JSON.stringify(probe.rect ?? {})}`,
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
        { viewport: `${r.viewport.width}x${r.viewport.height}@2x`, theme: r.theme },
      ]),
    ),
    null,
    2,
  )}\n`,
)
writeFileSync(join(OUT, 'capture_results.json'), `${JSON.stringify(results, null, 2)}\n`)

const bad = results.filter(
  (r) =>
    !r.probe.found ||
    !r.probe.insideViewport ||
    r.probe.position !== 'fixed' ||
    !r.probe.portaledToBody ||
    r.verifyPassed === false,
)
console.log(`\nWrote ${results.length} views to ${OUT}`)
if (bad.length) {
  console.log(`broken overlays: ${bad.map((r) => r.id).join(', ')}`)
  process.exitCode = 1
}
