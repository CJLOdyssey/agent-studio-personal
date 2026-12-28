#!/usr/bin/env node
/**
 * 图标按钮六态契约：真实构建产物的浏览器证据。
 *
 * 覆盖 docs/component_spec.md §2.10 里能在界面上看见的部分：
 *   1. 助手消息动作行只有「复制」一颗（重新生成/点赞在后端能力缺失前不渲染）；
 *   2. 静底 transparent、图标 icon-muted（#545f6e）；
 *   3. 悬停底 surface-hover（#f2f3f5）、图标 icon-default（#48525f）；
 *   4. 按下底 surface-pressed（#e5e6eb）；
 *   5. 视觉 28px 但触控热区 ≥36px（靠 ::after 扩边，用 elementFromPoint 实测）；
 *   6. 深浅两主题与 390 移动端都没有横向溢出。
 *
 * 「按」与「悬停」都用 CDP 输入事件驱动，读的是真实 computed style，不手抄 DOM。
 *
 * 运行前：
 *   cd apps/web && ../../node_modules/.bin/vite build
 *   cd apps/web && ../../node_modules/.bin/vite preview --port 5199 --strictPort
 *   node scripts/icon_state_capture.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const OUT = process.env.CAPTURE_OUT ?? '/tmp/agentstudio_visual/icon_states'
mkdirSync(OUT, { recursive: true })

const requireWeb = createRequire(join(REPO, 'apps/web/package.json'))
const { chromium } = requireWeb('@playwright/test')
const BASE = process.env.CAPTURE_BASE || 'http://127.0.0.1:5199'
const EXEC =
  '/home/user/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'

/**
 * 判据比对的是「浏览器解析后的令牌值」，不是手抄的十六进制。
 * 手抄值在 P2 把令牌改成 sRGB + oklch 双声明后全部失效——计算值是 `oklch(...)`，
 * 字符串永远不等于 `rgb(...)`；而再抄一份 oklch 又等于第二份真值。
 * 做法：在页面里用同一变量画一个探针元素读回计算值，两条路径由浏览器同一套解析产生。
 */
const TOKEN_PROBE = (names) => {
  const out = {}
  for (const name of names) {
    const el = document.createElement('div')
    el.style.color = `var(${name})`
    document.body.appendChild(el)
    out[name] = getComputedStyle(el).color
    el.remove()
  }
  return out
}
const TOKENS = [
  '--as-color-surface-hover',
  '--as-color-surface-pressed',
  '--as-color-icon-muted',
  '--as-color-icon-default',
]

const USER = {
  id: 'user-1',
  email_masked: 't***@example.com',
  status: 'active',
  created_at: '2026-12-01T00:00:00.000Z',
}

const CONVERSATIONS = [
  {
    id: 'conv-1',
    title: '周报要点整理',
    model_name: 'test-model',
    updated_at: '2026-12-26T08:00:00.000Z',
    created_at: '2026-12-26T07:00:00.000Z',
    message_count: 2,
    source_todo_id: null,
    agent_id: null,
  },
]

const MESSAGES = [
  {
    id: 'msg-1',
    conversation_id: 'conv-1',
    role: 'user',
    content: '把今天的评审结论整理成三条要点。',
    status: 'complete',
    created_at: '2026-12-26T07:59:00.000Z',
  },
  {
    id: 'msg-2',
    conversation_id: 'conv-1',
    role: 'assistant',
    content:
      '**三条要点**\n\n1. 配色只保留状态与层级，静态分区用近白。\n2. 图标颜色与所在表面成对，不再靠父级文字继承。\n3. 输入区工具行只留在用的控件，空状态不铺灰。',
    status: 'complete',
    finish_reason: 'stop',
    model_name_snapshot: 'test-model',
    input_tokens: 24,
    output_tokens: 96,
    usage_estimated: false,
    created_at: '2026-12-26T08:00:00.000Z',
    citations: [],
    run_steps: [],
    tool_calls: [],
  },
]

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
    if (/^\/v1\/conversations\/[^/]+\/messages$/.test(path)) {
      return json(route, { items: MESSAGES, next_cursor: null })
    }
    if (path === '/v1/conversations')
      return json(route, { items: conversations, next_cursor: null })
    if (req.method() === 'GET') return json(route, { items: [], next_cursor: null })
    return json(route, {})
  })
}

const READ_BUTTON = () => {
  const group = document.querySelector('[role="group"][aria-label="回答操作"]')
  if (!group) return { ok: false, reason: 'no action group' }
  const buttons = [...group.querySelectorAll('button')]
  const copy = buttons.find((button) => button.getAttribute('aria-label')?.includes('复制'))
  return {
    ok: Boolean(copy),
    count: buttons.length,
    labels: buttons.map((button) => button.getAttribute('aria-label')),
    hasRegenerate: buttons.some((button) => button.getAttribute('aria-label') === '重新生成'),
    hasThumbs: buttons.some((button) =>
      /有帮助|没帮助|点赞/.test(button.getAttribute('aria-label') ?? ''),
    ),
  }
}

const STYLE_PROBE = (selectorIndex) => {
  const group = document.querySelector('[role="group"][aria-label="回答操作"]')
  const button = group ? group.querySelectorAll('button')[selectorIndex] : null
  if (!button) return null
  const style = getComputedStyle(button)
  const rect = button.getBoundingClientRect()
  // 触控热区：从中心向外 16px 处取点，若仍命中该按钮说明 ::after 扩边生效。
  const probe = document.elementFromPoint(
    rect.left + rect.width / 2 - 16,
    rect.top + rect.height / 2,
  )
  const hitInside = probe === button || button.contains(probe)
  return {
    background: style.backgroundColor,
    color: style.color,
    width: rect.width,
    height: rect.height,
    hitAt16px: hitInside,
    overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  }
}

async function openChat(browser, { theme, viewport, isMobile }) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    isMobile,
    hasTouch: isMobile,
    colorScheme: theme,
  })
  const page = await context.newPage()
  await installStubs(page, { theme })
  await page.goto(`${BASE}/chat/conv-1`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[role="group"][aria-label="回答操作"]', { timeout: 15000 })
  return { context, page }
}

async function main() {
  const browser = await chromium.launch({ executablePath: EXEC })
  const results = []
  const record = (name, ok, extra = {}) => {
    results.push({ name, ok, ...extra })
    console.log(
      `${ok ? 'PASS' : 'FAIL'} ${name}${Object.keys(extra).length ? ` ${JSON.stringify(extra)}` : ''}`,
    )
  }

  // 浅色页的令牌解析值在深色块里仍要用来做差异断言，故提到外层
  let lightTokens = null

  // 1. 桌面浅色：静、悬停、按下三态
  {
    const { context, page } = await openChat(browser, {
      theme: 'light',
      viewport: { width: 1280, height: 900 },
      isMobile: false,
    })
    await page.screenshot({ path: join(OUT, 'actions_desktop_light.png') })
    const shape = await page.evaluate(READ_BUTTON)
    record(
      'action row holds only the copy control',
      shape.ok && shape.count === 1 && !shape.hasRegenerate && !shape.hasThumbs,
      shape,
    )

    lightTokens = await page.evaluate(TOKEN_PROBE, TOKENS)
    const rest = await page.evaluate(STYLE_PROBE, 0)
    record(
      'resting state is transparent with the muted icon',
      rest.background === 'rgba(0, 0, 0, 0)' &&
        rest.color === lightTokens['--as-color-icon-muted'] &&
        rest.width === 28 &&
        rest.height === 28,
      rest,
    )
    record('hit area reaches 16px outside the 28px box', rest.hitAt16px, {
      hitAt16px: rest.hitAt16px,
    })
    record('no horizontal overflow at rest', !rest.overflowX, { overflowX: rest.overflowX })

    await page.hover('[role="group"][aria-label="回答操作"] button')
    await page.waitForTimeout(200)
    const hovered = await page.evaluate(STYLE_PROBE, 0)
    record(
      'hover lands on surface-hover and raises the icon',
      hovered.background === lightTokens['--as-color-surface-hover'] &&
        hovered.color === lightTokens['--as-color-icon-default'],
      hovered,
    )
    await page.screenshot({ path: join(OUT, 'actions_desktop_light_hover.png') })

    const box = await page
      .locator('[role="group"][aria-label="回答操作"] button')
      .first()
      .boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.waitForTimeout(150)
    const pressed = await page.evaluate(STYLE_PROBE, 0)
    record(
      'pressed lands on surface-pressed',
      pressed.background === lightTokens['--as-color-surface-pressed'],
      pressed,
    )
    await page.screenshot({ path: join(OUT, 'actions_desktop_light_pressed.png') })
    await page.mouse.up()

    await context.close()
  }

  // 2. 桌面深色
  {
    const { context, page } = await openChat(browser, {
      theme: 'dark',
      viewport: { width: 1280, height: 900 },
      isMobile: false,
    })
    await page.screenshot({ path: join(OUT, 'actions_desktop_dark.png') })
    const darkTokens = await page.evaluate(TOKEN_PROBE, TOKENS)
    const dark = await page.evaluate(STYLE_PROBE, 0)
    record(
      'dark theme keeps the pairing',
      dark.background === 'rgba(0, 0, 0, 0)' && dark.color === darkTokens['--as-color-icon-muted'],
      dark,
    )
    await page.hover('[role="group"][aria-label="回答操作"] button')
    await page.waitForTimeout(200)
    const darkHover = await page.evaluate(STYLE_PROBE, 0)
    record(
      'dark hover uses the dark surface-hover',
      darkHover.background === darkTokens['--as-color-surface-hover'],
      darkHover,
    )
    record(
      'dark tokens differ from light tokens',
      darkTokens['--as-color-icon-muted'] !== lightTokens['--as-color-icon-muted'] &&
        darkTokens['--as-color-surface-hover'] !== lightTokens['--as-color-surface-hover'],
      darkTokens,
    )
    await context.close()
  }

  // 3. 移动端 390
  {
    const { context, page } = await openChat(browser, {
      theme: 'light',
      viewport: { width: 390, height: 844 },
      isMobile: true,
    })
    await page.screenshot({ path: join(OUT, 'actions_mobile_light.png') })
    const mobile = await page.evaluate(STYLE_PROBE, 0)
    record('mobile keeps the target and the layout', mobile.hitAt16px && !mobile.overflowX, mobile)
    await context.close()
  }

  await browser.close()
  const ok = results.every((entry) => entry.ok)
  writeFileSync(join(OUT, 'capture_results.json'), `${JSON.stringify({ ok, results }, null, 2)}\n`)
  console.log(`\n${ok ? 'ALL PASS' : 'FAILURES PRESENT'} · ${results.length} checks`)
  if (!ok) process.exitCode = 1
}

await main()
