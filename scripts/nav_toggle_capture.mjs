#!/usr/bin/env node
/**
 * 侧栏开关：双态镜像、同一颗逻辑、窄屏两处同态的浏览器证据。
 *
 * 判据（与原型 2026-12-28 版一致）：
 *   1. 桌面只有侧栏头这一颗：展开态「收起侧边栏」panel-left，折叠态镜像成「展开侧边栏」panel-right；
 *   2. 两态同尺寸（36×36）、同垂直中心线（±1px）；折叠态导轨里不放品牌，开关水平居中；
 *   3. 窄屏是同一颗逻辑的第二实例：顶栏 + 抽屉头两处同名同态，
 *      关态「打开导航」panel-right、开态「关闭导航」panel-left-close，点击任一处分两处一起镜像；
 *   4. 顶栏不再有三横线汉堡按钮。
 *
 * 运行前：
 *   cd apps/web && ../../node_modules/.bin/vite build
 *   cd apps/web && ../../node_modules/.bin/vite preview --port 5199 --strictPort
 *   node scripts/nav_toggle_capture.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const OUT = process.env.CAPTURE_OUT ?? '/tmp/agentstudio_visual/nav_toggle'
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

const CONVERSATIONS = Array.from({ length: 5 }, (_, index) => ({
  id: `conv-${index + 1}`,
  title: `对话 ${index + 1}`,
  model_name: 'test-model',
  updated_at: '2026-12-26T08:00:00.000Z',
  created_at: '2026-12-25T07:00:00.000Z',
  message_count: 2,
  source_todo_id: null,
  agent_id: null,
}))

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function installStubs(page, { theme = 'light', conversations = CONVERSATIONS } = {}) {
  await page.route('**/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/v1/auth/refresh') return json(route, { access_token: 'stub' })
    if (path === '/v1/me') return json(route, USER)
    if (path === '/v1/settings') return json(route, { theme })
    if (path === '/v1/providers') return json(route, { items: [] })
    if (path === '/v1/models') return json(route, { items: [] })
    if (path === '/v1/conversations')
      return json(route, { items: conversations, next_cursor: null })
    if (req.method() === 'GET') return json(route, { items: [], next_cursor: null })
    return json(route, {})
  })
}

/** 读一颗开关的几何与图标：连线都从 SVG path 的 d 里取，不靠肉眼。 */
const TOGGLE_PROBE = () => {
  const rail = document.querySelector('[aria-label="侧栏"]')
  const railRight = rail ? rail.getBoundingClientRect().right : 0
  const mainCol = document.querySelector('header')?.parentElement
  const mainLeft = mainCol ? mainCol.getBoundingClientRect().left : 0
  const buttons = [...document.querySelectorAll('button[aria-label]')].filter((button) =>
    ['收起侧边栏', '展开侧边栏', '打开导航', '关闭导航'].includes(
      button.getAttribute('aria-label') ?? '',
    ),
  )
  const describe = (button) => {
    const box = button.getBoundingClientRect()
    const paths = [...button.querySelectorAll('path')].map((path) => path.getAttribute('d') ?? '')
    return {
      label: button.getAttribute('aria-label'),
      width: Math.round(box.width),
      height: Math.round(box.height),
      rectLeft: Math.round(box.left),
      rectTop: Math.round(box.top),
      centerY: Math.round(box.top + box.height / 2),
      centerX: Math.round(box.left + box.width / 2),
      panelLeft: paths.includes('M9 3v18'),
      panelRight: paths.includes('M15 3v18'),
      hamburger: paths.some((d) => d.includes('M4 6h16M4 12h16M4 18h16')),
      insetFromRailRight: Math.round(railRight - box.right),
      insetFromMainLeft: Math.round(box.left - mainLeft),
    }
  }
  return {
    railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : null,
    railRight: Math.round(railRight),
    mainLeft: Math.round(mainLeft),
    toggles: buttons.map(describe),
    hamburgerCount: [...document.querySelectorAll('button svg path')].filter((path) =>
      (path.getAttribute('d') ?? '').includes('M4 6h16M4 12h16M4 18h16'),
    ).length,
    overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }
}

async function openShell(browser, { theme = 'light', viewport, isMobile = false, collapsed }) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    isMobile,
    hasTouch: isMobile,
    colorScheme: theme,
  })
  const page = await context.newPage()
  if (collapsed) {
    await page.addInitScript(() =>
      window.localStorage.setItem('agentstudio.sidebar_collapsed', '1'),
    )
  }
  await installStubs(page, { theme })
  await page.goto(`${BASE}/chat`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[aria-label="侧栏"]', { timeout: 15000 })
  await page.waitForTimeout(400)
  return { context, page }
}

async function main() {
  const browser = await chromium.launch({ executablePath: EXEC })
  const results = []
  const record = (name, ok, extra = {}) => {
    results.push({ name, ok, ...extra })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(extra)}`)
  }

  let expanded
  let collapsed

  // 1. 桌面展开
  {
    const { context, page } = await openShell(browser, {
      viewport: { width: 1440, height: 900 },
      collapsed: false,
    })
    await page.screenshot({ path: join(OUT, 'desktop_expanded_light.png') })
    expanded = await page.evaluate(TOGGLE_PROBE)
    await context.close()
  }

  // 2. 桌面折叠
  {
    const { context, page } = await openShell(browser, {
      viewport: { width: 1440, height: 900 },
      collapsed: true,
    })
    await page.screenshot({ path: join(OUT, 'desktop_collapsed_light.png') })
    collapsed = await page.evaluate(TOGGLE_PROBE)
    await context.close()
  }

  const expandedToggle = expanded.toggles.find((toggle) => toggle.label === '收起侧边栏')
  const collapsedToggle = collapsed.toggles.find((toggle) => toggle.label === '展开侧边栏')

  record('desktop expanded keeps a single collapse control', expanded.toggles.length === 1, {
    labels: expanded.toggles.map((toggle) => toggle.label),
  })
  record('desktop collapsed keeps a single expand control', collapsed.toggles.length === 1, {
    labels: collapsed.toggles.map((toggle) => toggle.label),
  })
  record(
    'expanded shows the panel-left icon',
    Boolean(expandedToggle?.panelLeft) && !expandedToggle?.hamburger,
    { panelLeft: expandedToggle?.panelLeft, hamburger: expandedToggle?.hamburger },
  )
  record('collapsed shows the mirrored panel-right icon', Boolean(collapsedToggle?.panelRight), {
    panelRight: collapsedToggle?.panelRight,
  })
  record(
    'both states share one size',
    expandedToggle?.width === 36 &&
      expandedToggle?.height === 36 &&
      collapsedToggle?.width === 36 &&
      collapsedToggle?.height === 36,
    {
      expanded: [expandedToggle?.width, expandedToggle?.height],
      collapsed: [collapsedToggle?.width, collapsedToggle?.height],
    },
  )
  record(
    'both states share one vertical centre line',
    Math.abs((expandedToggle?.centerY ?? 0) - (collapsedToggle?.centerY ?? 999)) <= 1,
    { expanded: expandedToggle?.centerY, collapsed: collapsedToggle?.centerY },
  )
  record(
    'collapsed toggle sits centred in the 64px rail',
    (collapsed.railWidth ?? 0) === 64 &&
      Math.abs((collapsedToggle?.centerX ?? 0) - (collapsed.railWidth ?? 0) / 2) <= 1,
    { centreX: collapsedToggle?.centerX, railWidth: collapsed.railWidth },
  )
  record(
    'collapsed toggle stays inside the rail',
    (collapsedToggle?.rectLeft ?? 0) >= 0 && (collapsedToggle?.rectLeft ?? 0) < collapsed.railRight,
    { rectLeft: collapsedToggle?.rectLeft, railRight: collapsed.railRight },
  )
  record(
    'no hamburger glyph on desktop',
    expanded.hamburgerCount === 0 && collapsed.hamburgerCount === 0,
    {
      expanded: expanded.hamburgerCount,
      collapsed: collapsed.hamburgerCount,
    },
  )

  // 3. 窄屏 390
  {
    const { context, page } = await openShell(browser, {
      viewport: { width: 390, height: 844 },
      isMobile: true,
      collapsed: true,
    })
    // 整页 390 截图与 typography/chat_mobile_light.png 是同一屏同一状态，留着等于同一份证据登记两次；
    // 本组要证明的是「折叠入口」这颗控件，故只截顶部 120px 顶栏（整页版由 typography 组承担）。
    await page.screenshot({
      path: join(OUT, 'mobile_compact_light.png'),
      clip: { x: 0, y: 0, width: 390, height: 120 },
    })
    const mobile = await page.evaluate(TOGGLE_PROBE)
    record(
      'compact width shows the same toggle twice (topbar + drawer head)',
      mobile.toggles.length === 2 &&
        mobile.toggles.every((toggle) => toggle.label === '打开导航') &&
        mobile.hamburgerCount === 0,
      { labels: mobile.toggles.map((entry) => entry.label), hamburger: mobile.hamburgerCount },
    )
    record(
      'compact closed state uses the panel-right icon',
      mobile.toggles.length === 2 && mobile.toggles.every((toggle) => toggle.panelRight),
      {
        icons: mobile.toggles.map((toggle) => ({
          left: toggle.panelLeft,
          right: toggle.panelRight,
        })),
      },
    )
    record('compact width has no horizontal overflow', !mobile.overflowX, {
      overflowX: mobile.overflowX,
    })

    await page.click('header button[aria-label="打开导航"]')
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(OUT, 'mobile_drawer_open_light.png') })
    const drawer = await page.evaluate(() => {
      const labels = [...document.querySelectorAll('button[aria-label]')]
        .map((button) => button.getAttribute('aria-label'))
        .filter((label) => label === '打开导航' || label === '关闭导航' || label === '关闭导航菜单')
      const toggles = [...document.querySelectorAll('button[aria-label="关闭导航"]')]
      const paths = toggles.map((toggle) =>
        [...toggle.querySelectorAll('path')].map((path) => path.getAttribute('d') ?? ''),
      )
      return {
        labels,
        closeToggles: toggles.length,
        allClosedIcons: paths.every((list) => list.includes('m16 15-3-3 3-3')),
        expanded: toggles.map((toggle) => toggle.getAttribute('aria-expanded')),
      }
    })
    record(
      'both instances flip to the close state together',
      drawer.closeToggles === 2 &&
        drawer.labels.includes('关闭导航菜单') &&
        drawer.allClosedIcons &&
        drawer.expanded.every((value) => value === 'true'),
      drawer,
    )
    await context.close()
  }

  await browser.close()
  const ok = results.every((entry) => entry.ok)
  writeFileSync(join(OUT, 'capture_results.json'), `${JSON.stringify({ ok, results }, null, 2)}\n`)
  console.log(`\n${ok ? 'ALL PASS' : 'FAILURES PRESENT'} · ${results.length} checks`)
  if (!ok) process.exitCode = 1
}

await main()
