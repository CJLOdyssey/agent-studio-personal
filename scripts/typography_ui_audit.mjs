#!/usr/bin/env node
/**
 * 字体与文字色体系落地审计（桩驱动，真实浏览器）。
 *
 * 产出三类证据：
 *   1. /tmp/agentstudio_visual/typography/type_spec_desktop_{light,dark}.png —— 令牌样张，档位/色值/对比度
 *      全部由浏览器 getComputedStyle 读真实令牌后渲染，不是手写表。
 *   2. 关键页面截图（桌面浅/深 + 移动），用于确认字号基准提到 14px 后没有溢出或错位。
 *   3. /tmp/agentstudio_visual/typography/audit.json —— 每页横向溢出、运行时字号清单、
 *      非标尺字号（含相对单位派生值，仅记录不判红）。
 *
 * 运行前：cd apps/web && npx vite --port 5199 --strictPort
 * 然后：  node scripts/typography_ui_audit.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PAGE_COLOR_PROBE, PAGE_COLOR_SELFCHECK } from './page_color_probe.mjs'

const REPO = resolve(import.meta.dirname, '..')
const OUT = process.env.CAPTURE_OUT ?? '/tmp/agentstudio_visual/typography'
mkdirSync(OUT, { recursive: true })

const requireWeb = createRequire(join(REPO, 'apps/web/package.json'))
const { chromium } = requireWeb('@playwright/test')
const BASE = 'http://127.0.0.1:5199'
const EXEC =
  '/home/user/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'

/** 标尺直接取自生成产物 tokens.css，避免在脚本里手抄第二份字号档位。 */
const SCALE = [
  ...new Set(
    [
      ...readFileSync(join(REPO, 'apps/web/src/styles/tokens.css'), 'utf8').matchAll(
        /--as-font-size-[a-z0-9]+:\s*(\d+)px/g,
      ),
    ].map((match) => Number(match[1])),
  ),
].sort((a, b) => a - b)

const SETTINGS = {
  theme: 'light',
  default_model_id: 'model-deepseek-chat',
  global_instructions: '',
  language: 'zh-CN',
  timezone: 'Asia/Shanghai',
  version: 3,
}

const USER = {
  id: 'user-1',
  email_masked: 't***@example.com',
  status: 'active',
  created_at: '2026-12-01T00:00:00.000Z',
}

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** 单条 route 按 pathname 分发；只要 GET 能渲染列表，排版审计不需要写接口。 */
async function installStubs(page, state) {
  await page.route('**/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/v1/auth/refresh') {
      // 认证页必须处于未登录态：一旦 refresh 成功，前端会立刻把 /login 重定向到 /chat，
      // 截出来的「登录页」其实是别处（曾出现 chat_* 与 login_* 字节相同）。
      if (state.anonymous) return json(route, { detail: 'unauthenticated' }, 401)
      return json(route, { access_token: 'stub-access-token' })
    }
    if (path === '/v1/me') {
      // 注销页只在 /v1/me 带 deletion_due_at 时渲染倒计时面板
      return json(
        route,
        state.deletion
          ? { ...USER, status: 'pending_deletion', deletion_due_at: '2027-01-24T02:00:00.000Z' }
          : USER,
      )
    }
    if (path === '/v1/settings') return json(route, { ...SETTINGS, theme: state.theme })
    if (path === '/v1/settings/memories') return json(route, { items: [] })
    if (path === '/v1/settings/cleanup-preview') return json(route, { eligible_count: 0 })
    if (path === '/v1/usage/summary') {
      return json(route, {
        totals: { calls: 0, input_tokens: 0, output_tokens: 0, cost_estimate: 0 },
        by_model: [],
        by_source: [],
        series: [],
      })
    }
    if (path === '/v1/conversations')
      return json(route, { items: [CONVERSATION], next_cursor: null })
    if (path === `/v1/conversations/${CONVERSATION.id}`) return json(route, CONVERSATION)
    if (path === `/v1/conversations/${CONVERSATION.id}/messages`) {
      return json(route, { items: MESSAGES, next_cursor: null })
    }
    return json(route, { items: [], next_cursor: null })
  })
}

/** 一条真实会话 + 两条消息：用来量消息气泡、Markdown 三级标题与代码块的落地字号。 */
const CONVERSATION = {
  id: '11111111-1111-4111-8111-111111111111',
  title: '字体与反馈载体复盘',
  status: 'replied',
  version: 2,
  project_id: null,
  agent_id: null,
  model_id: null,
  kb_ids: [],
  agent_name_snapshot: null,
  model_name_snapshot: 'DeepSeek-V4.1-Flash',
  task_id: null,
  source_todo_id: null,
  created_at: '2026-12-25T02:00:00.000Z',
  updated_at: '2026-12-25T02:05:00.000Z',
}

const MESSAGES = [
  {
    id: '22222222-2222-4222-8222-222222222222',
    conversation_id: CONVERSATION.id,
    role: 'user',
    status: 'complete',
    content: '把反馈载体收敛成单一通道之后，正文和小字的字号基准现在是多少？',
    created_at: '2026-12-25T02:00:00.000Z',
    citations: [],
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    conversation_id: CONVERSATION.id,
    role: 'assistant',
    status: 'complete',
    content: [
      '### 结论',
      '',
      '正文基准 14px，辅助小字 12px，标题按 16 / 18 / 20 / 24 / 28 递进，同一页面不再出现半像素字号。',
      '',
      '- 字段级错误走内联，紧贴输入框',
      '- 页面级错误走横幅，独立容器',
      '- 瞬时结果走 Toast，最多 3 条',
      '',
      '```ts',
      'const TOAST_LIMIT = 3',
      'const TOAST_DURATION_MS = { success: 2500, error: 5000 }',
      '```',
      '',
      '正文行高 1.6，长段落保持可读；代码块使用等宽字体栈。',
    ].join('\n'),
    created_at: '2026-12-25T02:05:00.000Z',
    citations: [],
  },
]

async function newPage(browser, { viewport, theme, hasTouch = false }) {
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    hasTouch,
    isMobile: hasTouch,
  })
  const page = await ctx.newPage()
  await page.addInitScript({ content: PAGE_COLOR_PROBE })
  await page.addInitScript((t) => {
    localStorage.setItem('agentstudio.theme', t)
    localStorage.setItem('agentstudio.onboarded', '1')
  }, theme)
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e)))
  return { ctx, page, errors }
}

/** 在页面上下文里跑：横向溢出 + 运行时字号清单。 */
const auditInPage = (scale) => {
  const sizes = {}
  let nodes = 0
  for (const el of document.querySelectorAll('body *')) {
    const text = (el.textContent ?? '').trim()
    if (!text) continue
    const size = getComputedStyle(el).fontSize
    if (!size) continue
    sizes[size] = (sizes[size] ?? 0) + 1
    nodes += 1
  }
  const numeric = Object.keys(sizes).map((key) => ({
    size: key,
    px: Number.parseFloat(key),
    count: sizes[key],
  }))
  const offScale = numeric.filter((entry) => !scale.includes(Math.round(entry.px * 10) / 10))
  return {
    viewportWidth: window.innerWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    measuredNodes: nodes,
    fontSizes: numeric.sort((a, b) => a.px - b.px),
    offScale,
    bodyFontSize: getComputedStyle(document.body).fontSize,
    fontFamily: getComputedStyle(document.body).fontFamily,
  }
}

/** 令牌样张：数值全部读真实计算样式，对比度在同页算出。 */
const specInPage = () => {
  const root = getComputedStyle(document.documentElement)
  const token = (name) => root.getPropertyValue(name).trim()
  // 颜色解析统一走页面里的 __colorProbe：令牌现在是 sRGB + oklch 双声明，
  // 旧实现把 `oklch(1 0 0)` 的 L/C/H 当 RGB 读，样张底会变成 rgb(1,0,0)（近黑红）——
  // 这不是样式问题，是读数问题。交给浏览器渲染成 sRGB 像素再取，hex 与 oklch 都能读。
  const { parse, over, ratio } = window.__colorProbe

  // 入参既可能是指令名（--as-color-x）也可能是已解析的色值（oklch(...)/#hex）。
  // 改造前这里一律当令牌名去查，传入色值时查到空串，旧 parse 返回黑色而看不出来；
  // 现在空值会返回 null，所以显式分流，并且解析不出来直接抛错而不是画成黑色。
  const rgbOf = (input) => {
    const raw = input.startsWith('--') ? token(input) : input
    const parsed = parse(raw)
    if (!parsed) throw new Error(`样张色值解析失败：${input} -> ${JSON.stringify(raw)}`)
    const surface = over(parse(token('--as-color-surface')), parse('#ffffff'))
    const solid = over(parsed, surface)
    return `rgb(${Math.round(solid.r)}, ${Math.round(solid.g)}, ${Math.round(solid.b)})`
  }

  const scaleRungs = ['sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl']
  const tierRows = [
    ['primary', '--as-color-text-primary', '标题 / 强调'],
    ['secondary', '--as-color-text-secondary', '正文次要'],
    ['muted', '--as-color-text-muted', '辅助信息 / 元数据'],
    ['placeholder', '--as-color-text-placeholder', '输入占位'],
    ['disabled', '--as-color-text-disabled', '禁用（WCAG 1.4.3 豁免）'],
  ]

  const surface = over(parse(token('--as-color-surface')), parse('#ffffff'))
  const card = over(parse(token('--as-color-surface-card')), surface)

  const scaleHtml = scaleRungs
    .map((rung) => {
      const size = token(`--as-font-size-${rung}`)
      return `<tr>
        <td class="token">--as-font-size-${rung}</td>
        <td class="num">${size}</td>
        <td style="font-size:${size};line-height:1.35;overflow-wrap:anywhere">AgentStudio 字体层级 Aa 0123</td>
      </tr>`
    })
    .join('')

  const tierHtml = tierRows
    .map(([name, varName, note]) => {
      const value = token(varName)
      const colour = over(parse(value), surface)
      const measured = ratio(colour, surface).toFixed(2)
      return `<tr>
        <td class="token">${varName}</td>
        <td class="num"><span class="swatch" style="background:${rgbOf(value)}"></span><span class="value">${value}</span></td>
        <td class="num"><span class="ratio">${measured}</span></td>
        <td style="color:${rgbOf(value)}">${note}：设置已保存，将用于后续对话。</td>
      </tr>`
    })
    .join('')

  const onAccent = ratio(
    parse(token('--as-color-text-on-accent')),
    parse(token('--as-color-accent-solid')),
  )
  const fontSans = token('--as-font-sans')

  document.body.innerHTML = `
  <div id="spec" style="
    width:1440px;padding:40px 44px;box-sizing:border-box;
    background:rgb(${Math.round(surface.r)}, ${Math.round(surface.g)}, ${Math.round(surface.b)});
    color:${rgbOf('--as-color-text-primary')};
    font-family:${fontSans};">
    <div style="display:flex;align-items:baseline;justify-content:space-between;border-bottom:1px solid ${rgbOf('--as-color-border')};padding-bottom:14px">
      <div>
        <div style="font-size:var(--as-font-size-2xl);font-weight:600">字体与文字色体系样张</div>
        <div style="font-size:var(--as-font-size-sm);color:${rgbOf('--as-color-text-muted')};margin-top:6px">
          数值读自浏览器计算样式；对比度按 WCAG 2.1 §1.4.3 相对亮度计算，正文门槛 4.5:1
        </div>
      </div>
      <div style="font-size:var(--as-font-size-sm);color:${rgbOf('--as-color-text-muted')};text-align:right">
        主字号 ${token('--as-font-size-base')} · 最小 ${token('--as-font-size-sm')} · 7 档<br/>
        字体栈：系统字体优先
      </div>
    </div>

    <div style="display:grid;grid-template-columns:1fr 1fr;gap:28px;margin-top:26px">
      <section>
        <div class="h">字号标尺（7 档，单调递增）</div>
        <table><colgroup><col style="width:40%"><col style="width:14%"><col style="width:46%"></colgroup>${scaleHtml}</table>
      </section>
      <section>
        <div class="h">文字色令牌（surface 底实测对比度）</div>
        <table>
          <colgroup><col style="width:30%"><col style="width:31%"><col style="width:9%"><col style="width:30%"></colgroup>
          <tr><td class="token">--as-color-text-on-accent</td>
            <td class="num"><span class="swatch" style="background:${rgbOf('--as-color-text-on-accent')};border:1px solid #d0d5dd"></span><span class="value">${token('--as-color-text-on-accent')}</span></td>
            <td class="num"><span class="ratio">${onAccent.toFixed(2)}</span></td>
            <td>实底按钮文字：<span style="display:inline-block;padding:2px 10px;border-radius:6px;background:${rgbOf('--as-color-accent-solid')};color:${rgbOf('--as-color-text-on-accent')}">确定</span></td>
          </tr>
          ${tierHtml}
        </table>
        <div class="note">on-accent 的对比度是对 accent-solid 实底测量，不是对页面底：白字压在选择蓝上才是它真实的使用场景。</div>
      </section>
    </div>

    <section style="margin-top:26px">
      <div class="h">同一段正文的五种层级（视觉层级靠色阶与字重，不靠字号堆叠）</div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:18px;margin-top:10px">
        <div style="padding:14px 16px;border:1px solid ${rgbOf('--as-color-border')};border-radius:10px;background:${rgbOf('--as-color-surface-card')}">
          <div style="font-size:var(--as-font-size-base);font-weight:600">模型服务</div>
          <div style="font-size:var(--as-font-size-sm);color:${rgbOf('--as-color-text-secondary')};margin-top:4px">DeepSeek-V4.1-Flash · 已连接</div>
          <div style="font-size:var(--as-font-size-sm);color:${rgbOf('--as-color-text-muted')};margin-top:4px">最近一次调用 12 分钟前</div>
          <div style="font-size:var(--as-font-size-sm);color:${rgbOf('--as-color-text-placeholder')};margin-top:8px">请输入 API Key</div>
          <div style="font-size:var(--as-font-size-sm);color:${rgbOf('--as-color-text-disabled')};margin-top:4px">该供应商已停用</div>
        </div>
        <div style="padding:14px 16px;border:1px solid ${rgbOf('--as-color-border')};border-radius:10px;background:${rgbOf('--as-color-surface-card')}">
          <div class="h" style="margin:0 0 8px">Markdown 层级</div>
          <div style="font-size:var(--as-font-size-2xl);font-weight:600;line-height:1.3">一级标题</div>
          <div style="font-size:var(--as-font-size-xl);font-weight:600;margin-top:6px">二级标题</div>
          <div style="font-size:var(--as-font-size-lg);font-weight:600;margin-top:4px">三级标题</div>
          <div style="font-size:var(--as-font-size-base);margin-top:6px">正文：字号 14px，行高 1.6，长段落保持可读。</div>
        </div>
        <div style="padding:14px 16px;border:1px solid ${rgbOf('--as-color-border')};border-radius:10px;background:${rgbOf('--as-color-surface-card')}">
          <div class="h" style="margin:0 0 8px">字重与行高</div>
          <div style="font-weight:400;font-size:var(--as-font-size-base)">400 Regular 正文</div>
          <div style="font-weight:500;font-size:var(--as-font-size-base);margin-top:4px">500 Medium 强调</div>
          <div style="font-weight:600;font-size:var(--as-font-size-base);margin-top:4px">600 Semibold 小标题</div>
          <div style="font-weight:700;font-size:var(--as-font-size-base);margin-top:4px">700 Bold 数字/结论</div>
          <div style="font-size:var(--as-font-size-sm);color:${rgbOf('--as-color-text-muted')};margin-top:8px">行高 1.25 / 1.4 / 1.6 / 1.75</div>
        </div>
      </div>
    </section>

    <style>
      #spec table{width:100%;border-collapse:collapse;margin-top:8px;table-layout:fixed}
      #spec td{padding:5px 6px;vertical-align:middle;border-bottom:1px solid ${rgbOf('--as-color-border-subtle')};font-size:var(--as-font-size-sm)}
      #spec .token{font-family:var(--as-font-mono);color:${rgbOf('--as-color-text-muted')};font-size:var(--as-font-size-sm);white-space:normal;word-break:break-all;line-height:1.35}
      #spec .num{font-family:var(--as-font-mono);color:${rgbOf('--as-color-text-secondary')}}
      #spec .value{display:block;font-size:11px;line-height:1.35;white-space:normal;word-break:break-word}
      #spec .ratio{display:block;white-space:nowrap}
      #spec .h{font-size:var(--as-font-size-base);font-weight:600;color:${rgbOf('--as-color-text-primary')}}
      #spec .note{font-size:var(--as-font-size-sm);color:${rgbOf('--as-color-text-muted')};margin-top:10px;line-height:1.6}
      #spec .swatch{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:middle}
    </style>
  </div>`

  const specEl = document.getElementById('spec')
  const layout = {
    width: specEl.clientWidth,
    height: specEl.clientHeight,
    scrollWidth: specEl.scrollWidth,
    scrollHeight: specEl.scrollHeight,
    overflowX: specEl.scrollWidth > specEl.clientWidth + 1,
    overflowY: specEl.scrollHeight > specEl.clientHeight + 1,
  }
  return {
    onAccent: onAccent.toFixed(2),
    fontFamily: fontSans,
    base: token('--as-font-size-base'),
    layout,
  }
}

const AUTH_ROUTES = ['/login', '/register', '/reset-password']

const SHOTS = [
  { path: '/login', theme: 'light', name: 'login_desktop_light' },
  { path: '/chat', theme: 'light', name: 'chat_desktop_light' },
  { path: '/chat', theme: 'dark', name: 'chat_desktop_dark' },
  { path: '/workspace', theme: 'light', name: 'workspace_desktop_light' },
  { path: '/workspace', theme: 'dark', name: 'workspace_desktop_dark' },
  { path: '/settings', theme: 'light', name: 'settings_desktop_light' },
  { path: '/usage', theme: 'light', name: 'usage_desktop_light' },
  { path: '/legal/privacy', theme: 'light', name: 'legal_desktop_light' },
  {
    path: '/account/pending-deletion',
    theme: 'light',
    name: 'pending_desktop_light',
    deletion: true,
  },
  {
    path: '/account/pending-deletion',
    theme: 'dark',
    name: 'pending_desktop_dark',
    deletion: true,
  },
  {
    path: '/account/pending-deletion',
    theme: 'light',
    name: 'pending_mobile_light',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    deletion: true,
  },
  {
    path: '/chat',
    theme: 'light',
    name: 'chat_mobile_light',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  },
  {
    path: '/login',
    theme: 'light',
    name: 'login_mobile_light',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  },
]

const auditRoutes = [
  '/login',
  '/register',
  '/reset-password',
  '/chat',
  '/workspace',
  '/agents',
  '/knowledge',
  '/resources',
  '/models',
  '/usage',
  '/notifications',
  '/settings',
  '/settings/audit',
  '/legal/privacy',
  '/legal/terms',
  '/legal/ai',
]

async function main() {
  const browser = await chromium.launch({ executablePath: EXEC })
  const report = {
    generated_at: new Date().toISOString(),
    scale: SCALE,
    shots: [],
    audit: [],
    spec: {},
  }

  // 1) 令牌样张（浅色 / 深色）
  for (const theme of ['light', 'dark']) {
    const { ctx, page, errors } = await newPage(browser, {
      viewport: { width: 1440, height: 900 },
      theme,
    })
    await installStubs(page, { theme })
    await page.goto(`${BASE}/chat`, { waitUntil: 'networkidle' })
    const selfcheck = await page.evaluate(PAGE_COLOR_SELFCHECK)
    if (!selfcheck.ok) throw new Error(`颜色解析器自检失败：${JSON.stringify(selfcheck)}`)
    const spec = await page.evaluate(specInPage)
    report.spec[theme] = { ...spec, pageErrors: errors }
    // 样张被内部滚动或横向溢出时，clip 截图会静默少截一截，这种「看起来成功」必须判红
    if (spec.layout?.overflowX || spec.layout?.overflowY) {
      throw new Error(`样张布局溢出（${theme}）：${JSON.stringify(spec.layout)}`)
    }
    const box = await page.locator('#spec').boundingBox()
    await page.screenshot({
      path: join(OUT, `type_spec_desktop_${theme}.png`),
      clip: box ?? undefined,
    })
    await ctx.close()
  }

  // 2) 关键页面截图 + 每页审计
  for (const shot of SHOTS) {
    const viewport = shot.viewport ?? { width: 1440, height: 900 }
    const { ctx, page, errors } = await newPage(browser, {
      viewport,
      theme: shot.theme,
      hasTouch: shot.hasTouch ?? false,
    })
    const isAuthRoute = AUTH_ROUTES.includes(shot.path)
    await installStubs(page, {
      theme: shot.theme,
      deletion: shot.deletion ?? false,
      anonymous: isAuthRoute,
    })
    await page.goto(`${BASE}${shot.path}`, { waitUntil: 'networkidle' })
    // 认证恢复是异步的：未恢复前 /chat 这类受保护路由会先渲染认证页。
    // 只等固定毫秒会让「登录页」被当成「对话页」入库（曾发生 chat_* 与 login_* 字节相同），
    // 所以这里等页面身份到位，并在截图前再校验一次。
    try {
      await page.waitForFunction(
        (auth) => {
          const hasAuthForm = Boolean(document.querySelector('form.auth-form'))
          const painted = document.body.innerText.trim().length > 0
          return auth ? hasAuthForm : painted && !hasAuthForm
        },
        isAuthRoute,
        { timeout: 15000 },
      )
    } catch (err) {
      const diag = await page.evaluate(() => ({
        path: location.pathname,
        authForm: Boolean(document.querySelector('form.auth-form')),
        aside: Boolean(document.querySelector('aside')),
        main: Boolean(document.querySelector('main')),
        text: document.body.innerText.slice(0, 160),
      }))
      await page.screenshot({ path: `/tmp/diag_${shot.name}.png` })
      console.error(`[diag] ${shot.name} ${JSON.stringify(diag)}`)
      await ctx.close()
      continue
    }
    const identity = await page.evaluate(() => ({
      path: location.pathname,
      hasAuthForm: Boolean(document.querySelector('form.auth-form')),
      hasShell: Boolean(document.querySelector('aside') && document.querySelector('main')),
    }))
    if (isAuthRoute ? !identity.hasAuthForm : identity.hasAuthForm) {
      throw new Error(`${shot.name}：页面身份不符（${JSON.stringify(identity)}），拒绝入库`)
    }
    await page.waitForTimeout(350)
    const audit = await page.evaluate(auditInPage, SCALE)
    await page.screenshot({ path: join(OUT, `${shot.name}.png`) })
    report.shots.push({ ...shot, audit: { ...audit, pageErrors: errors } })
    await ctx.close()
  }

  // 2.5) 含消息的会话：气泡 / Markdown 三级标题 / 代码块
  {
    const { ctx, page, errors } = await newPage(browser, {
      viewport: { width: 1440, height: 900 },
      theme: 'light',
    })
    await installStubs(page, { theme: 'light' })
    await page.goto(`${BASE}/chat`, { waitUntil: 'networkidle' })
    await page.waitForFunction(
      () => Boolean(document.querySelector('aside') && document.querySelector('main')),
      undefined,
      { timeout: 15000 },
    )
    await page.getByText(CONVERSATION.title).first().click()
    await page.waitForTimeout(500)
    const audit = await page.evaluate(auditInPage, SCALE)
    await page.screenshot({ path: join(OUT, 'chat_thread_desktop_light.png') })
    report.shots.push({
      path: '/chat (含消息)',
      theme: 'light',
      name: 'chat_thread_desktop_light',
      audit: { ...audit, pageErrors: errors },
    })
    await ctx.close()
  }

  // 3) 全路由审计（桌面浅色）
  for (const path of auditRoutes) {
    const { ctx, page, errors } = await newPage(browser, {
      viewport: { width: 1440, height: 900 },
      theme: 'light',
    })
    await installStubs(page, { theme: 'light' })
    await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(250)
    const audit = await page.evaluate(auditInPage, SCALE)
    report.audit.push({ path, ...audit, pageErrors: errors })
    await ctx.close()
  }

  await browser.close()
  writeFileSync(join(OUT, 'audit.json'), JSON.stringify(report, null, 2))
  const overflows = report.audit.filter((entry) => entry.overflowX).map((entry) => entry.path)
  const shotOverflows = report.shots
    .filter((entry) => entry.audit.overflowX)
    .map((entry) => entry.name)
  console.log(
    JSON.stringify(
      {
        spec: report.spec,
        shotOverflows,
        routeOverflows: overflows,
        bodyFont: report.audit[0]?.bodyFontSize,
        offScale: report.audit.flatMap((entry) =>
          entry.offScale.map((size) => `${entry.path} ${size.size} x${size.count}`),
        ),
      },
      null,
      1,
    ),
  )
  console.log(`\n截图与审计已写入 ${OUT}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
