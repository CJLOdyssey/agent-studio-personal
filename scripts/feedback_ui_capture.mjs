#!/usr/bin/env node
/**
 * 反馈体系界面证据采集（桩驱动）。
 *
 * 用途：为 docs/archive/test_cases_feedback_ui_2026_12_25.md 的界面对应用例产出真实截图与实测数值。
 * 所有接口由 page.route 桩返回，桩数据形状取自 apps/web/src/test/test_fixtures.ts 与
 * docs/openapi.yaml 的公开字段；因此这些截图证明的是「渲染 + 交互 + 反馈载体」，
 * 不是接口联调 —— 联调需要带数据库的预发环境。
 *
 * 运行前：
 *   cd apps/web && npx vite --port 5199 --strictPort
 *   node scripts/feedback_ui_capture.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const OUT = join(REPO, 'docs/visual_baselines/feedback_ui')
mkdirSync(OUT, { recursive: true })

const requireWeb = createRequire(join(REPO, 'apps/web/package.json'))
const { chromium } = requireWeb('@playwright/test')
const BASE = 'http://127.0.0.1:5199'
const EXEC =
  '/home/user/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'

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

const USER = {
  id: 'user-1',
  email_masked: 't***@example.com',
  status: 'active',
  created_at: '2026-12-01T00:00:00.000Z',
}

const results = []

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
}

/** 单条 route 按 pathname 分发；分多条注册会被后者覆盖，之前的截图脚本已踩过。 */
async function installStubs(page, state, { authed = true } = {}) {
  await page.route('**/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const method = req.method()

    if (path === '/v1/auth/refresh' && method === 'POST') {
      if (!authed) return json(route, { code: 'UNAUTHENTICATED', message: '未登录' }, 401)
      return json(route, { access_token: 'stub-access-token' })
    }
    if (path === '/v1/me' && method === 'GET') {
      return authed
        ? json(route, USER)
        : json(route, { code: 'UNAUTHENTICATED', message: '未登录' }, 401)
    }
    if (path === '/v1/auth/logout') return route.fulfill({ status: 204, body: '' })

    if (path === '/v1/settings' && method === 'GET') {
      return json(route, { ...SETTINGS, theme: state.theme })
    }
    if (path === '/v1/settings' && method === 'PATCH') {
      if (state.settingsPatchFails) {
        return json(route, { code: 'INTERNAL', message: '设置保存失败，请稍后重试' }, 500)
      }
      const patch = req.postDataJSON() ?? {}
      Object.assign(SETTINGS, patch, { version: (SETTINGS.version ?? 1) + 1 })
      if (patch.theme) state.theme = patch.theme
      // PATCH /v1/settings 按契约返回完整 Settings 对象（docs/openapi.yaml）
      return json(route, { ...SETTINGS, ...patch, theme: state.theme })
    }
    if (path === '/v1/settings/memories' && method === 'GET') return json(route, { items: [] })
    if (path === '/v1/settings/cleanup-preview') return json(route, { eligible_count: 0 })

    // 数据导出：先建任务，再由 /v1/jobs/:id 给出终态
    if (path === '/v1/exports' && method === 'POST') {
      state.exportCalls += 1
      const id = `job-export-${state.exportCalls}`
      state.jobs[id] = state.failExport
        ? {
            id,
            type: 'export',
            status: 'failed',
            error_code: 'export_failed',
            error_message: '导出包打包失败，请稍后重试',
          }
        : {
            id,
            type: 'export',
            status: 'succeeded',
            result: { download_url: 'https://example.com/export-stub.zip', count: 42 },
          }
      return json(route, { id, type: 'export', status: 'queued' })
    }

    if (path === '/v1/audit-logs/export' && method === 'POST') {
      state.jobs['job-audit'] = {
        id: 'job-audit',
        type: 'export',
        status: 'failed',
        error_code: 'archive_unavailable',
        error_message: '审计日志归档服务不可用',
      }
      return json(route, { id: 'job-audit', type: 'export', status: 'queued' })
    }
    if (path === '/v1/usage/export' && method === 'POST') {
      state.jobs['job-usage'] = {
        id: 'job-usage',
        type: 'export',
        status: 'failed',
        error_code: 'export_failed',
        error_message: '导出队列繁忙，请稍后重试',
      }
      return json(route, { id: 'job-usage', type: 'export', status: 'queued' })
    }

    const jobMatch = path.match(/^\/v1\/jobs\/([^/]+)$/)
    if (jobMatch) {
      const job = state.jobs[jobMatch[1]]
      return job ? json(route, job) : json(route, { code: 'NOT_FOUND', message: '任务不存在' }, 404)
    }

    if (path === '/v1/audit-logs') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/usage/events') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/usage/summary') {
      return json(route, {
        totals: { calls: 0, input_tokens: 0, output_tokens: 0, cost_estimate: 0 },
        by_model: [],
        by_source: [],
        series: [],
      })
    }
    if (path === '/v1/models/models' || path === '/v1/models') return json(route, { items: [] })
    if (path === '/v1/providers') return json(route, { items: [] })
    if (path === '/v1/notifications') return json(route, { items: [], next_cursor: null })

    if (method === 'GET') return json(route, { items: [], next_cursor: null })
    return json(route, {})
  })
}

async function newPage(browser, { viewport, theme, hasTouch = false }) {
  const ctx = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    hasTouch,
    isMobile: hasTouch,
  })
  const page = await ctx.newPage()
  if (theme) await page.addInitScript((t) => localStorage.setItem('agentstudio.theme', t), theme)
  const errors = []
  const failed = []
  page.on('pageerror', (e) => errors.push(String(e)))
  page.on('requestfailed', (req) => failed.push(`${req.method()} ${req.url()}`))
  return { ctx, page, errors, failed }
}

const contrastInPage = () => {
  const parse = (value) => {
    const nums = value.match(/[\d.]+/g)?.map(Number) ?? []
    return { r: nums[0] ?? 0, g: nums[1] ?? 0, b: nums[2] ?? 0, a: nums[3] ?? 1 }
  }
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  })
  const lum = (c) => {
    const f = (v) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
  }
  const ratio = (a, b) => {
    const l1 = lum(a)
    const l2 = lum(b)
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
  }
  const surfaceBehind = (el) => {
    let node = el
    const stack = []
    while (node) {
      const bg = parse(getComputedStyle(node).backgroundColor)
      if (bg.a > 0) stack.push(bg)
      if (bg.a === 1) break
      node = node.parentElement
    }
    let base = { r: 255, g: 255, b: 255, a: 1 }
    const bodyBg = parse(getComputedStyle(document.body).backgroundColor)
    if (bodyBg.a === 1) base = bodyBg
    return stack.reverse().reduce((acc, layer) => over(layer, acc), base)
  }
  return { parse, over, ratio, surfaceBehind }
}

async function main() {
  const browser = await chromium.launch({ executablePath: EXEC })
  const state = {
    theme: 'light',
    settingsPatchFails: false,
    exportCalls: 0,
    failExport: true,
    jobs: {},
  }

  const record = (id, data) => {
    results.push({ id, ...data })
    console.log(id, JSON.stringify(data))
  }

  // ---------- 设置页：成功/失败 Toast、堆叠、Esc、退出登录、导出恢复 ----------
  {
    const { ctx, page, errors, failed } = await newPage(browser, {
      viewport: { width: 1440, height: 900 },
      theme: 'light',
    })
    await installStubs(page, state)
    await page.goto(`${BASE}/settings`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(600)

    const textarea = page.locator('#global-instructions')
    await textarea.fill('回答先给结论，再给依据。')

    // TC-F-01 成功 Toast
    const startedAt = Date.now()
    await page.getByRole('button', { name: '保存指令' }).click()
    const toast = page.locator('[aria-label="通知提示"] [role="status"]').first()
    await toast.waitFor({ state: 'visible' })
    const toastText = (await toast.textContent()) ?? ''
    await page.screenshot({ path: join(OUT, 'toast_success_desktop_light.png') })
    const toastBox = await toast.boundingBox()
    const viewportBox = page.viewportSize()
    await toast.waitFor({ state: 'detached', timeout: 6000 })
    const dwell = Date.now() - startedAt
    record('TC-F-01', {
      message: toastText,
      rightAligned: toastBox ? toastBox.x + toastBox.width > viewportBox.width - 40 : null,
      topAligned: toastBox ? toastBox.y < 120 : null,
      vanishedAfterMs: dwell,
    })

    // TC-F-03 堆叠上限
    for (const text of ['第一条', '第二条', '第三条', '第四条']) {
      await textarea.fill(`指令 ${text}`)
      await page.getByRole('button', { name: '保存指令' }).click()
      await page.waitForTimeout(120)
    }
    await page.waitForTimeout(200)
    const stackCount = await page.locator('[aria-label="通知提示"] [role="status"]').count()
    await page.screenshot({ path: join(OUT, 'toast_stack_desktop_light.png') })
    record('TC-F-03', { visibleToasts: stackCount })

    // TC-F-04 Esc 关闭最新
    const before = await page.locator('[aria-label="通知提示"] [role="status"]').count()
    const newestText = await page
      .locator('[aria-label="通知提示"] [role="status"]')
      .last()
      .textContent()
    await page.keyboard.press('Escape')
    await page.waitForTimeout(150)
    const after = await page.locator('[aria-label="通知提示"] [role="status"]').count()
    await page.screenshot({ path: join(OUT, 'toast_esc_desktop_light.png') })
    record('TC-F-04', { before, after, newestText, closedNewest: after === before - 1 })

    // TC-F-02 错误 Toast（5s）
    state.settingsPatchFails = true
    await textarea.fill('触发一次保存失败')
    const errorStarted = Date.now()
    await page.getByRole('button', { name: '保存指令' }).click()
    const errorToast = page.locator('[aria-label="通知提示"] [role="alert"]').first()
    await errorToast.waitFor({ state: 'visible' })
    const errorText = (await errorToast.textContent()) ?? ''
    await page.screenshot({ path: join(OUT, 'toast_error_desktop_light.png') })
    await errorToast.waitFor({ state: 'detached', timeout: 8000 })
    record('TC-F-02', {
      text: errorText,
      role: 'alert',
      dwellMs: Date.now() - errorStarted,
      containsRequestId: /req_|request[_-]?id|x-request/i.test(errorText),
    })
    state.settingsPatchFails = false

    // TC-F-16 失败态页面无追踪号
    const bodyText = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
    record('TC-F-16', {
      pageHasTraceId: /req_|request[_-]?id|x-request/i.test(bodyText),
      note: '设置页失败提示取样',
    })

    // TC-F-10 / TC-F-11 设置页导出失败与重试
    await page.goto(`${BASE}/settings#settings-data`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(500)
    state.failExport = true
    const exportBtn = page.getByRole('button', { name: '创建导出任务' })
    await exportBtn.scrollIntoViewIfNeeded()
    await exportBtn.click()
    await page
      .getByText(/导出包打包失败/)
      .first()
      .waitFor({ state: 'visible' })
    const alertCount = await page.locator('[role="alert"]').count()
    await page.screenshot({
      path: join(OUT, 'settings_export_failed_desktop_light.png'),
      fullPage: false,
    })
    record('TC-F-10', {
      alerts: alertCount,
      retryVisible: await page.getByRole('button', { name: '重新导出' }).isVisible(),
    })

    state.failExport = false
    await page.getByRole('button', { name: '重新导出' }).click()
    await page
      .getByRole('link', { name: '下载数据包' })
      .waitFor({ state: 'visible', timeout: 8000 })
      .catch(async () => {
        await page
          .getByText(/已生成|下载/)
          .first()
          .waitFor({ state: 'visible' })
          .catch(() => {})
      })
    await page.screenshot({ path: join(OUT, 'settings_export_retry_desktop_light.png') })
    record('TC-F-11', {
      exportCreateCalls: state.exportCalls,
      retryRecreatedJob: state.exportCalls >= 2,
    })

    // TC-F-14 退出登录短 Toast
    await page.getByRole('button', { name: '退出登录' }).click()
    await page.waitForURL('**/login', { timeout: 8000 }).catch(() => {})
    const logoutToast = page.locator('[aria-label="通知提示"] [role="status"]').first()
    await logoutToast.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {})
    await page.screenshot({ path: join(OUT, 'logout_toast_desktop_light.png') })
    const logoutText = (await logoutToast.textContent().catch(() => '')) ?? ''
    record('TC-F-14', {
      url: new URL(page.url()).pathname,
      toast: logoutText,
      containsRequestId: /req_|request[_-]?id/i.test(logoutText),
    })

    record('SETTINGS_PAGE_ERRORS', { pageErrors: errors, failedRequests: failed })
    await ctx.close()
  }

  // ---------- 账号主题偏好（无本地缓存）+ 深色下的成功 Toast ----------
  {
    const { ctx, page, errors } = await newPage(browser, {
      viewport: { width: 1440, height: 900 },
      theme: null,
    })
    await installStubs(page, { ...state, theme: 'dark' })
    await page.goto(`${BASE}/settings`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(900)
    const themeState = await page.evaluate(() => ({
      htmlDataTheme: document.documentElement.dataset.theme,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      storage: localStorage.getItem('agentstudio.theme'),
    }))
    await page.screenshot({ path: join(OUT, 'settings_theme_from_account_desktop_dark.png') })
    record('TC-F-19', { ...themeState, pageErrors: errors })
    await page.locator('#global-instructions').fill('深色主题下触发一次提示')
    await page.getByRole('button', { name: '保存指令' }).click()
    const darkToast = page.locator('[aria-label="通知提示"] [role="status"]').first()
    await darkToast.waitFor({ state: 'visible' })
    const darkText = (await darkToast.textContent()) ?? ''
    const darkStyle = await darkToast.evaluate((el) => {
      const cs = getComputedStyle(el)
      return { background: cs.backgroundColor, color: cs.color }
    })
    await page.screenshot({ path: join(OUT, 'toast_success_desktop_dark.png') })
    record('TC-F-18', { text: darkText, style: darkStyle, pageErrors: errors })
    await ctx.close()
  }

  // ---------- 审计页：导出失败恢复 ----------
  {
    const { ctx, page, errors, failed } = await newPage(browser, {
      viewport: { width: 1440, height: 900 },
      theme: 'light',
    })
    await installStubs(page, state)
    await page.goto(`${BASE}/settings/audit`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(600)
    await page.getByRole('button', { name: '导出 CSV' }).click()
    await page
      .getByText(/审计日志归档服务不可用/)
      .first()
      .waitFor({ state: 'visible' })
    await page.screenshot({ path: join(OUT, 'audit_export_failed_desktop_light.png') })
    record('TC-F-12', {
      alerts: await page.locator('[role="alert"]').count(),
      retryVisible: await page.getByRole('button', { name: '重新导出' }).isVisible(),
      pageErrors: errors,
      failedRequests: failed,
    })
    await ctx.close()
  }

  // ---------- 用量页：导出失败恢复（深色） ----------
  {
    const { ctx, page, errors, failed } = await newPage(browser, {
      viewport: { width: 1440, height: 900 },
      theme: 'dark',
    })
    // 主题必须与文件名一致：桩也要返回 dark，否则页面会被 settings.theme 拉回浅色
    await installStubs(page, { ...state, theme: 'dark' })
    await page.goto(`${BASE}/usage`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(600)
    await page.getByRole('button', { name: '导出 CSV' }).click()
    await page
      .getByText(/导出队列繁忙/)
      .first()
      .waitFor({ state: 'visible' })
    await page.screenshot({ path: join(OUT, 'usage_export_failed_desktop_dark.png') })
    record('TC-F-13', {
      alerts: await page.locator('[role="alert"]').count(),
      retryVisible: await page.getByRole('button', { name: '重新导出' }).isVisible(),
      pageErrors: errors,
      failedRequests: failed,
    })
    await ctx.close()
  }

  // ---------- 登录页 / 协议页：字标双资源与对比度 ----------
  for (const theme of ['light', 'dark']) {
    const { ctx, page, errors, failed } = await newPage(browser, {
      viewport: { width: 1440, height: 900 },
      theme,
    })
    await installStubs(page, state, { authed: false })
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(400)
    const logo = await page.evaluate(() => {
      const light = document.querySelector('img.auth-brand-logo-light')
      const dark = document.querySelector('img.auth-brand-logo-dark')
      const read = (el) =>
        el ? { display: getComputedStyle(el).display, filter: getComputedStyle(el).filter } : null
      return { light: read(light), dark: read(dark) }
    })
    const placeholder = await page.evaluate((helpersSource) => {
      const { ratio, surfaceBehind } = new Function(`return (${helpersSource})()`)()
      const input = document.querySelector('input')
      const ph = getComputedStyle(input, '::placeholder')
      const fg = (() => {
        const nums = ph.color.match(/[\d.]+/g)?.map(Number) ?? []
        return { r: nums[0], g: nums[1], b: nums[2], a: nums[3] ?? 1 }
      })()
      const bg = surfaceBehind(input)
      return { color: ph.color, ratio: Number(ratio(fg, bg).toFixed(2)) }
    }, contrastInPage.toString())
    // 浅色登录页与 typography 组同视口同内容，重复留档等于伪造第二份证据，故只留深色截图
    if (theme === 'dark') await page.screenshot({ path: join(OUT, `login_desktop_${theme}.png`) })
    record(`TC-F-07/09-${theme}`, {
      logos: logo,
      placeholder,
      pageErrors: errors,
      failedRequests: failed,
    })
    await ctx.close()
  }

  {
    const { ctx, page, errors } = await newPage(browser, {
      viewport: { width: 1440, height: 900 },
      theme: 'dark',
    })
    await installStubs(page, state)
    await page.goto(`${BASE}/legal/privacy`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(400)
    const version = await page.evaluate((helpersSource) => {
      const { ratio, surfaceBehind } = new Function(`return (${helpersSource})()`)()
      const node = [...document.querySelectorAll('p,span,div')].find((el) =>
        /^版本：/.test((el.textContent ?? '').trim()),
      )
      if (!node) return null
      const nums =
        getComputedStyle(node)
          .color.match(/[\d.]+/g)
          ?.map(Number) ?? []
      const fg = { r: nums[0], g: nums[1], b: nums[2], a: nums[3] ?? 1 }
      return {
        color: getComputedStyle(node).color,
        ratio: Number(ratio(fg, surfaceBehind(node)).toFixed(2)),
      }
    }, contrastInPage.toString())
    await page.screenshot({ path: join(OUT, 'legal_desktop_dark.png') })
    record('TC-F-08', { version, pageErrors: errors })
    await ctx.close()
  }

  // ---------- 移动端：Toast 位置与触控区 ----------
  {
    const { ctx, page, errors } = await newPage(browser, {
      viewport: { width: 390, height: 844 },
      theme: 'light',
      hasTouch: true,
    })
    await installStubs(page, state)
    await page.goto(`${BASE}/settings`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(600)
    const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
    await page.locator('#global-instructions').fill('移动端触发一次提示')
    await page.getByRole('button', { name: '保存指令' }).click()
    const toast = page.locator('[aria-label="通知提示"] [role="status"]').first()
    await toast.waitFor({ state: 'visible' })
    await page.screenshot({ path: join(OUT, 'toast_mobile_light.png') })
    const metrics = await page.evaluate(() => {
      const wrap = document.querySelector('[aria-label="通知提示"]')
      const item = wrap?.querySelector('[role="status"]')
      const close = item?.querySelector('button')
      const rect = item?.getBoundingClientRect()
      const after = close ? getComputedStyle(close, '::after') : null
      return {
        viewportWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        toast: rect
          ? { x: Math.round(rect.x), width: Math.round(rect.width), y: Math.round(rect.y) }
          : null,
        closeHit: after ? { width: after.width, height: after.height, inset: after.inset } : null,
        wrapJustify: wrap ? getComputedStyle(wrap).justifyContent : null,
        wrapAlign: wrap ? getComputedStyle(wrap).alignItems : null,
      }
    })
    await page.keyboard.press('Escape')
    record('TC-F-05/06', { coarsePointer: coarse, ...metrics, pageErrors: errors })
    await ctx.close()
  }

  await browser.close()
  writeFileSync(join(OUT, 'capture_results.json'), `${JSON.stringify(results, null, 2)}\n`)
  console.log(`\n截图与结果已写入 ${OUT}`)
}

await main()
