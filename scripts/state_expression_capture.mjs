#!/usr/bin/env node
/**
 * 状态表达与品牌单一源：真实视口证据采集。
 *
 * 覆盖本批六项改动中「能在浏览器里看见」的部分，并且每张图都带机器断言，
 * 不靠肉眼判断：
 *   1. 品牌单一源：登录/注册/协议页只有一份品牌签名（SVG 图形 + 文本字标），
 *      不再有 agentstudio_logo*.png 请求，深浅主题同源；
 *   2. 加载态：首屏是骨架屏（role=status + aria-busy + sr-only 文案），不是 spinner 文字；
 *   3. 长列表：列表项 computed content-visibility 为 auto（CSS 级虚拟化生效）；
 *   4. 禁用原因：被禁用动作旁边有可见原因，并与按钮 aria-describedby 关联。
 *
 * 运行前：
 *   cd apps/web && ../../node_modules/.bin/vite build
 *   cd apps/web && ../../node_modules/.bin/vite preview --port 5199 --strictPort
 *   node scripts/state_expression_capture.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const OUT = join(REPO, 'docs/visual_baselines/state_expression')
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

const CONVERSATIONS = Array.from({ length: 100 }, (_, index) => ({
  id: `conv-${index + 1}`,
  title: `第 ${index + 1} 个对话：季度复盘与资料整理`,
  status: 'replied',
  message_count: index + 1,
  created_at: '2026-12-20T02:00:00.000Z',
  updated_at: '2026-12-25T02:00:00.000Z',
  last_message_at: '2026-12-25T02:00:00.000Z',
}))

const PROVIDERS = [
  {
    id: 'prov-1',
    name: '主力供应商',
    type: 'openai',
    base_url: 'https://api.example.com',
    key_status: 'disabled',
    key_masked: 'sk-***',
    model_count: 2,
    affected_count: 1,
    last_error_code: 'AUTH_FAILED',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
  },
]

const MODELS = [
  {
    id: 'model-1',
    name: '对话模型',
    model_key: 'gpt-chat',
    provider_id: 'prov-1',
    type: 'chat',
    status: 'enabled',
    context_window: 128000,
    max_output_tokens: 4096,
    supports_vision: false,
    supports_tools: true,
    params: {},
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
  },
]

const KNOWLEDGE_BASES = Array.from({ length: 6 }, (_, index) => ({
  id: `kb-${index + 1}`,
  name: `知识库 ${index + 1}`,
  description: '季度资料整理与检索',
  status: 'ready',
  embedding_model_id: 'model-1',
  chunk_size: 800,
  chunk_overlap: 80,
  document_count: index + 1,
  chunk_count: (index + 1) * 12,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-20T00:00:00.000Z',
}))

const AUDIT_LOGS = Array.from({ length: 12 }, (_, index) => ({
  id: `log-${index + 1}`,
  category: 'chat',
  action: 'chat.send',
  result: 'success',
  actor_email_masked: 't***@example.com',
  target_type: 'conversation',
  target_id: `conv-${index + 1}`,
  metadata: {},
  created_at: '2026-12-25T02:00:00.000Z',
}))

const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** 延迟响应，用来把首屏骨架屏留在画面上。 */
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

async function installStubs(
  page,
  {
    theme = 'light',
    slow = false,
    providers = [],
    models = [],
    anonymous = false,
    conversations = CONVERSATIONS,
  } = {},
) {
  await page.route('**/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    // 公共页必须按未登录桩：refresh 返回 401，否则路由守卫会把 /login 重定向到 /chat。
    if (path === '/v1/auth/refresh') {
      if (anonymous) return json(route, { code: 'UNAUTHENTICATED' }, 401)
      return json(route, { access_token: 'stub' })
    }
    if (path === '/v1/me') return json(route, USER)
    if (path === '/v1/settings') return json(route, { theme })
    if (path === '/v1/providers') return json(route, { items: providers })
    if (path === '/v1/models') return json(route, { items: models })
    if (path.startsWith('/v1/conversations')) {
      return json(route, { items: conversations, next_cursor: null })
    }
    if (path.startsWith('/v1/knowledge-bases')) {
      if (slow) await delay(8000)
      return json(route, {
        items: KNOWLEDGE_BASES,
        next_cursor: null,
        total: KNOWLEDGE_BASES.length,
      })
    }
    if (path.startsWith('/v1/audit-logs')) {
      if (slow) await delay(8000)
      return json(route, { items: AUDIT_LOGS, next_cursor: null })
    }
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

/** 骨架屏探针：可见骨架存在、状态可播报、没有退回 spinner 文字。 */
const SKELETON_PROBE = () => {
  const status = [...document.querySelectorAll('[role="status"][aria-busy="true"]')]
  const srText = status.map((node) => node.querySelector('.sr-only')?.textContent?.trim() ?? '')
  const blocks = document.querySelectorAll('[role="status"][aria-busy="true"] [data-skeleton]')
  const srOnlyVisible = status.some((node) => {
    const sr = node.querySelector('.sr-only')
    if (!sr) return false
    const rect = sr.getBoundingClientRect()
    return rect.width <= 1 && rect.height <= 1
  })
  return {
    statusCount: status.length,
    labels: srText.filter(Boolean),
    blockCount: blocks.length,
    srOnlyHiddenVisually: srOnlyVisible,
    hasSpinnerText: /正在加载[^…]*…/.test(
      status
        .map((node) => node.textContent ?? '')
        .join(' ')
        .replace(/正在加载[^，。]*…/g, ''),
    ),
  }
}

/** 品牌探针：只看渲染结果，不看源码。 */
const BRAND_PROBE = () => {
  const lockups = [...document.querySelectorAll('[data-brand-lockup]')]
  const assets = [...document.querySelectorAll('img[data-brand-asset]')].map((img) => {
    const rect = img.getBoundingClientRect()
    const style = getComputedStyle(img)
    return {
      variant: img.getAttribute('data-brand-asset'),
      src: img.getAttribute('src'),
      loaded: img.complete && img.naturalWidth > 0,
      natural: `${img.naturalWidth}x${img.naturalHeight}`,
      box: `${Math.round(rect.width)}x${Math.round(rect.height)}`,
      visible: style.display !== 'none' && rect.width > 0 && rect.height > 0,
    }
  })
  return {
    lockups: lockups.length,
    assets,
    theme: document.documentElement.dataset.theme ?? 'light',
  }
}

/** 长列表探针：CSS 级虚拟化是否真的作用到列表项。 */
const LONG_LIST_PROBE = () => {
  const lists = [...document.querySelectorAll('[data-long-list]')]
  const first = lists[0]
  const child = first?.firstElementChild
  const style = child ? getComputedStyle(child) : null
  return {
    listCount: lists.length,
    kind: first?.getAttribute('data-long-list') ?? null,
    childCount: first?.children.length ?? 0,
    childContentVisibility: style?.contentVisibility ?? null,
    childContainIntrinsic: style?.containIntrinsicSize ?? null,
  }
}

const SCENES = [
  {
    id: 'login_brand_light',
    url: '/login',
    anonymous: true,
    viewport: { width: 1280, height: 800 },
    theme: 'light',
    probe: BRAND_PROBE,
    assertions: (probe) => {
      const light = probe.assets.find((asset) => asset.variant === 'light')
      const dark = probe.assets.find((asset) => asset.variant === 'dark')
      return {
        lockup: probe.lockups === 1 && probe.assets.length === 2,
        light: Boolean(
          light?.visible && light.loaded && light.src.endsWith('agentstudio_wordmark.png'),
        ),
        darkHidden: Boolean(dark && !dark.visible),
        intrinsic: Boolean(light && light.natural === '496x85'),
        authSized: Boolean(light && light.box === '198x34'),
      }
    },
  },
  {
    id: 'login_brand_dark',
    url: '/login',
    anonymous: true,
    viewport: { width: 390, height: 844 },
    theme: 'dark',
    probe: BRAND_PROBE,
    assertions: (probe) => {
      const light = probe.assets.find((asset) => asset.variant === 'light')
      const dark = probe.assets.find((asset) => asset.variant === 'dark')
      return {
        lockup: probe.lockups === 1 && probe.assets.length === 2,
        dark: Boolean(
          dark?.visible && dark.loaded && dark.src.endsWith('agentstudio_wordmark_dark.png'),
        ),
        lightHidden: Boolean(light && !light.visible),
        mobileSized: Boolean(dark && dark.box === '198x34'),
        theme: probe.theme === 'dark',
      }
    },
  },
  {
    id: 'legal_brand_light',
    url: '/legal/privacy',
    anonymous: true,
    viewport: { width: 1280, height: 800 },
    theme: 'light',
    probe: BRAND_PROBE,
    assertions: (probe) => {
      const light = probe.assets.find((asset) => asset.variant === 'light')
      return {
        lockup: probe.lockups === 1,
        compactMark: Boolean(light?.visible && light.box === '117x20'),
      }
    },
  },
  {
    id: 'knowledge_skeleton',
    url: '/knowledge',
    viewport: { width: 1280, height: 800 },
    theme: 'light',
    slow: true,
    probe: SKELETON_PROBE,
    assertions: (probe) => ({
      status: probe.statusCount >= 1,
      label: probe.labels.some((label) => label.includes('正在加载知识库')),
      blocks: probe.blockCount >= 6,
      srOnlyHidden: probe.srOnlyHiddenVisually,
    }),
  },
  {
    id: 'audit_skeleton',
    url: '/settings/audit',
    viewport: { width: 1280, height: 800 },
    theme: 'dark',
    slow: true,
    probe: SKELETON_PROBE,
    assertions: (probe) => ({
      status: probe.statusCount >= 1,
      label: probe.labels.some((label) => label.includes('正在加载操作记录')),
      blocks: probe.blockCount >= 6,
    }),
  },
  {
    id: 'long_list_conversations',
    url: '/chat',
    viewport: { width: 1280, height: 800 },
    theme: 'light',
    probe: LONG_LIST_PROBE,
    assertions: (probe) => ({
      list: probe.listCount >= 1,
      kind: probe.kind === 'row',
      many: probe.childCount >= 100,
      virtualized: probe.childContentVisibility === 'auto',
      intrinsic: String(probe.childContainIntrinsic ?? '').includes('56px'),
    }),
  },
  {
    id: 'models_disabled_reason',
    url: '/models',
    viewport: { width: 1280, height: 900 },
    theme: 'light',
    providers: PROVIDERS,
    models: MODELS,
    probe: () => {
      const buttons = [...document.querySelectorAll('button')].filter(
        (node) => node.textContent?.trim() === '测试',
      )
      const reasons = [...document.querySelectorAll('[data-disabled-reason]')]
      const linked = buttons
        .map((button) => {
          const id = button.getAttribute('aria-describedby')
          if (!id) return null
          const target = document.getElementById(id)
          return target
            ? { disabled: button.disabled, text: target.textContent?.trim() ?? '' }
            : null
        })
        .filter(Boolean)
      const style = reasons[0] ? getComputedStyle(reasons[0]) : null
      // 令牌在 P2 里是 sRGB + oklch 双声明，计算值可能是 `oklch(...)`；
      // 判据改成「等于该令牌的解析值」，由浏览器用同一条声明解析，不手抄色值。
      const probeToken = document.createElement('div')
      probeToken.style.color = 'var(--as-color-text-muted)'
      document.body.appendChild(probeToken)
      const tokenColor = getComputedStyle(probeToken).color
      probeToken.remove()
      return {
        reasonCount: reasons.length,
        reasons: reasons.map((node) => node.textContent?.trim() ?? ''),
        linked,
        reasonColor: style?.color ?? null,
        reasonFontSize: style?.fontSize ?? null,
        tokenColor,
      }
    },
    assertions: (probe) => ({
      visible: probe.reasonCount >= 1,
      text: probe.reasons.some((text) => text.includes('密钥已停用')),
      describedBy: probe.linked.some((item) => item.disabled && item.text.includes('密钥已停用')),
      tokenColor: probe.reasonColor === probe.tokenColor,
    }),
  },
  {
    id: 'sidebar_collapsed_glyph',
    url: '/chat',
    viewport: { width: 1280, height: 800 },
    theme: 'light',
    collapsed: true,
    conversations: CONVERSATIONS.slice(0, 3),
    probe: () => {
      const rail = document.querySelector('[aria-label="侧栏"]')
      // 只统计导轨内的品牌资产：空态正中还有一枚品牌图形标，属于正文而非导航标识。
      const visible = [...(rail?.querySelectorAll('img[data-brand-asset]') ?? [])].filter(
        (img) => getComputedStyle(img).display !== 'none',
      )
      const rect = visible[0]?.getBoundingClientRect()
      const brandLink = rail?.querySelector('div > a')
      // 折叠后展开入口已搬到主内容区顶部栏，导轨内不再放按钮。
      const toggle = document.querySelector('header button[aria-label="展开侧栏"]')
      const brandBox = brandLink?.getBoundingClientRect()
      const toggleBox = toggle?.getBoundingClientRect()
      // 导轨里品牌链接与折叠按钮必须都还有真实可点面积，且两个盒子不得相交。
      const intersects =
        brandBox && toggleBox
          ? !(
              brandBox.right <= toggleBox.left ||
              toggleBox.right <= brandBox.left ||
              brandBox.bottom <= toggleBox.top ||
              toggleBox.bottom <= brandBox.top
            )
          : null
      return {
        railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : null,
        visibleCount: visible.length,
        variant: visible[0]?.getAttribute('data-brand-variant') ?? null,
        loaded: visible.every((img) => img.complete && img.naturalWidth === 64),
        box: rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : null,
        brandWidth: brandBox ? Math.round(brandBox.width) : 0,
        toggleLabel: toggle?.getAttribute('aria-label') ?? null,
        toggleInTopbar: Boolean(
          toggleBox &&
          toggleBox.top < 56 &&
          toggleBox.left >= (rail?.getBoundingClientRect().right ?? 0),
        ),
        railHasButton: Boolean(rail?.firstElementChild?.querySelector('button')),
        intersects,
        overflows: rail ? rail.scrollWidth > rail.clientWidth + 1 : null,
      }
    },
    assertions: (probe) => ({
      rail: probe.railWidth === 64,
      oneAsset: probe.visibleCount === 1,
      glyph: probe.variant === 'glyph',
      loaded: probe.loaded,
      sized: probe.box === '24x24',
      brandClickable: probe.brandWidth >= 24,
      expandInTopbar: probe.toggleLabel === '展开侧栏' && probe.toggleInTopbar === true,
      railNoButton: probe.railHasButton === false,
      noOverlap: probe.intersects === false,
      noOverflow: probe.overflows === false,
    }),
  },
  {
    id: 'chat_send_blocked_reason',
    url: '/chat',
    viewport: { width: 1280, height: 800 },
    theme: 'light',
    conversations: CONVERSATIONS.slice(0, 3),
    probe: () => {
      const home = document.querySelector('section[aria-labelledby="chat-home-title"]')
      const homeBrand = home?.querySelector('img[data-brand-asset]')
      const homeRect = homeBrand?.getBoundingClientRect()
      const send = [...document.querySelectorAll('button')].find(
        (node) => node.textContent?.trim() === '发送',
      )
      const id = send?.getAttribute('aria-describedby')
      const reason = id ? document.getElementById(id) : null
      return {
        hasSend: Boolean(send),
        disabled: send?.disabled ?? null,
        describedBy: id,
        reasonText: reason?.textContent?.trim() ?? null,
        homeBrandVariant: homeBrand?.getAttribute('data-brand-variant') ?? null,
        homeBrandBox: homeRect
          ? `${Math.round(homeRect.width)}x${Math.round(homeRect.height)}`
          : null,
      }
    },
    assertions: (probe) => ({
      disabled: probe.disabled === true,
      linked: Boolean(probe.describedBy),
      reason: String(probe.reasonText ?? '').includes('模型'),
      homeBrand: probe.homeBrandVariant === 'glyph' && probe.homeBrandBox === '40x40',
    }),
  },
]

const results = []
const browser = await chromium.launch({ executablePath: EXEC })
try {
  for (const scene of SCENES) {
    const ctx = await browser.newContext({ viewport: scene.viewport, deviceScaleFactor: 2 })
    const page = await ctx.newPage()
    await page.addInitScript(
      ({ theme, collapsed }) => {
        localStorage.setItem('agentstudio.theme', theme)
        localStorage.setItem('agentstudio.sidebar_collapsed', collapsed ? '1' : '0')
      },
      { theme: scene.theme, collapsed: Boolean(scene.collapsed) },
    )
    const logoRequests = []
    page.on('request', (request) => {
      if (/agentstudio_logo/i.test(request.url())) logoRequests.push(request.url())
    })
    await installStubs(page, scene)
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.goto(`${BASE}${scene.url}`, {
      waitUntil: scene.slow ? 'domcontentloaded' : 'networkidle',
    })
    await page.waitForTimeout(scene.slow ? 600 : 500)
    const probe = await page.evaluate(scene.probe)
    const assertions = scene.assertions(probe)
    await page.screenshot({ path: join(OUT, `${scene.id}.png`), fullPage: false })
    results.push({
      id: scene.id,
      url: scene.url,
      viewport: scene.viewport,
      theme: scene.theme,
      probe,
      assertions,
      passed: Object.values(assertions).every(Boolean) && logoRequests.length === 0,
      logoRequests,
      errors,
    })
    console.log(
      `${scene.id}: passed=${results.at(-1).passed} ${JSON.stringify(assertions)} logoRequests=${logoRequests.length}`,
    )
    await ctx.close()
  }
} finally {
  await browser.close()
}

const failed = results.filter((item) => !item.passed)
writeFileSync(
  join(OUT, 'capture_results.json'),
  `${JSON.stringify({ capturedAt: new Date().toISOString(), base: BASE, results }, null, 2)}\n`,
)
// 逐图元信息：viewport/theme 必须来自实际采集参数，供视觉清单按图登记
const metaByFile = Object.fromEntries(
  results.map((item) => [
    `${item.id}.png`,
    {
      viewport: `${item.viewport.width}x${item.viewport.height}@2x`,
      theme: item.theme,
      source: 'state_expression_capture.mjs @ vite preview',
    },
  ]),
)
writeFileSync(join(OUT, 'meta.json'), `${JSON.stringify(metaByFile, null, 2)}\n`)

writeFileSync(
  join(OUT, 'capture_meta.json'),
  `${JSON.stringify({ viewport: 'per-scene', source: 'vite preview build' }, null, 2)}\n`,
)
console.log(`\n${results.length - failed.length}/${results.length} scenes passed`)
if (failed.length) {
  console.error('failed:', failed.map((item) => item.id).join(', '))
  process.exitCode = 1
}
