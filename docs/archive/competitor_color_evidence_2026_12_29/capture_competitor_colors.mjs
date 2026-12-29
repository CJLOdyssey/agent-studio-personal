#!/usr/bin/env node
/**
 * 竞品取色证据采集脚本（一次性归档证据，不可作为实现依据）。
 *
 * 采集方式：1440×900、DPR 1、zh-CN、未登录态，无头 Chromium 打开竞品公开页面，
 * 截图后用 PNG 逐像素读取实测色值（取色器语义），并把元素的 getComputedStyle 只作交叉校验记录。
 *
 * 复现：仓库根目录执行
 *   PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/ms-playwright node docs/archive/competitor_color_evidence_2026_12_29/capture_competitor_colors.mjs
 *
 * 说明：竞品的登录后界面（豆包项目/云盘、DeepSeek 对话页）在未登录时不可达，脚本记录可达的公开真实界面；
 * 不可达的画面写进 samples.json 的 unavailable 字段，不伪造截图。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..')
const { chromium } = await import(
  pathToFileURL(join(ROOT, 'apps/web/node_modules/@playwright/test/index.mjs')).href
)
const { decodePng } = await import(pathToFileURL(join(ROOT, 'scripts/png_pixels.mjs')).href)
const { hexToOklch, formatOklch, wcagRatio, apcaLc } = await import(
  pathToFileURL(join(ROOT, 'scripts/oklch_color.mjs')).href
)

const VIEWPORT = { width: 1440, height: 900 }
const clock = (offsetMinutes = 0) => new Date(Date.now() + offsetMinutes * 60_000)

/* ---------------- PNG 像素取样（取色器） ---------------- */

const toHex = (r, g, b) =>
  `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`
const hexToRgb = (hex) => {
  const body = hex.replace('#', '')
  return { r: parseInt(body.slice(0, 2), 16), g: parseInt(body.slice(2, 4), 16), b: parseInt(body.slice(4, 6), 16) }
}
const pixel = (img, x, y) => {
  const px = Math.max(0, Math.min(img.width - 1, Math.round(x)))
  const py = Math.max(0, Math.min(img.height - 1, Math.round(y)))
  const i = (py * img.width + px) * 4
  return { r: img.data[i], g: img.data[i + 1], b: img.data[i + 2], x: px, y: py }
}
const rectPixels = (img, [x, y, w, h], inset = 0) => {
  const out = []
  const x0 = Math.max(0, Math.round(x + inset))
  const y0 = Math.max(0, Math.round(y + inset))
  const x1 = Math.min(img.width - 1, Math.round(x + w - inset))
  const y1 = Math.min(img.height - 1, Math.round(y + h - inset))
  for (let py = y0; py <= y1; py += 1) for (let px = x0; px <= x1; px += 1) out.push(pixel(img, px, py))
  return out
}
const dominant = (pixels) => {
  if (pixels.length === 0) return { hex: null, share: 0, point: [0, 0], distinct: 0 }
  const counts = new Map()
  for (const p of pixels) {
    const key = toHex(p.r, p.g, p.b)
    const entry = counts.get(key) ?? { count: 0, x: p.x, y: p.y }
    entry.count += 1
    counts.set(key, entry)
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1].count - a[1].count)
  const [hex, info] = sorted[0]
  return { hex, share: Number((info.count / pixels.length).toFixed(3)), point: [info.x, info.y], distinct: counts.size }
}
const inkAgainst = (pixels, bgHex) => {
  const bg = hexToRgb(bgHex)
  let best = null
  for (const p of pixels) {
    const ratio = wcagRatio(p, bg)
    if (!best || ratio > best.ratio) best = { ...p, ratio }
  }
  return best
}
const topBorder = (img, rect, interiorHex) => {
  const [x, y, w, h] = rect
  const interior = hexToRgb(interiorHex)
  let best = null
  const yStart = Math.round(y) - 2
  const yEnd = Math.round(y) + 4
  for (let py = yStart; py <= Math.min(yEnd, y + h - 1); py += 1) {
    for (let px = Math.round(x + Math.min(16, w * 0.1)); px <= Math.round(x + w - Math.min(16, w * 0.1)); px += 1) {
      const p = pixel(img, px, py)
      const ratio = wcagRatio(p, interior)
      if (!best || ratio > best.ratio) best = { ...p, ratio }
    }
  }
  return best
}

/* ---------------- 页面内目标定位 ---------------- */

const PAGE_HELPERS = `
  const __visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' }
  const __leafByText = (text, exact = true) => {
    const all = [...document.querySelectorAll('body *')].filter((el) => __visible(el) && el.children.length === 0)
    return all.find((el) => { const t = (el.textContent || '').trim(); return exact ? t === text : t.includes(text) }) ?? null
  }
  const __box = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] }
  const __style = (el) => { const cs = getComputedStyle(el); return { color: cs.color, backgroundColor: cs.backgroundColor, borderColor: cs.borderColor, borderWidth: cs.borderWidth, fontSize: cs.fontSize, fontWeight: cs.fontWeight, borderRadius: cs.borderRadius } }
  const __composerShell = (el) => {
    let node = el
    let candidate = null
    while (node && node !== document.body) {
      const r = node.getBoundingClientRect()
      const cs = getComputedStyle(node)
      if (r.width > 500 && r.height > 50 && (parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderRadius) >= 12)) { candidate = node }
      if (r.width > 900 && r.height > 100) break
      node = node.parentElement
    }
    return candidate
  }
`

async function collect(page, body) {
  return page.evaluate(`(() => { ${PAGE_HELPERS}; ${body} })()`)
}

/* ---------------- 采样与条目构造 ---------------- */

function measure(img, target, samplesByKey) {
  const rect = target.rect
  if (rect[0] + rect[2] < 0 || rect[1] + rect[3] < 0 || rect[0] > img.width || rect[1] > img.height) return null
  const directive = target.sample
  const out = { point: undefined, hex: undefined }
  if (directive === 'dominant') {
    const d = dominant(rectPixels(img, rect, target.inset ?? 3))
    out.hex = d.hex
    out.point = d.point
    out.share = d.share
    out.distinct = d.distinct
  } else if (directive === 'ink') {
    const bgKey = target.refBgKey
    const bgHex = samplesByKey[bgKey]?.hex ?? dominant(rectPixels(img, rect, target.inset ?? 1)).hex
    const ink = inkAgainst(rectPixels(img, rect, target.inset ?? 1), bgHex)
    if (!ink) return null
    out.hex = toHex(ink.r, ink.g, ink.b)
    out.point = [ink.x, ink.y]
    out.contrastAgainst = bgHex
    out.wcag = Number(ink.ratio.toFixed(2))
    const bgRgb = hexToRgb(bgHex)
    out.apca = Number(apcaLc(ink, bgRgb).toFixed(1))
  } else if (directive === 'topborder') {
    const bgKey = target.refBgKey
    const bgHex = samplesByKey[bgKey]?.hex ?? dominant(rectPixels(img, rect, (target.inset ?? 3))).hex
    const b = topBorder(img, rect, bgHex)
    if (!b) return null
    out.hex = toHex(b.r, b.g, b.b)
    out.point = [b.x, b.y]
  } else if (Array.isArray(directive)) {
    const p = pixel(img, directive[0], directive[1])
    out.hex = toHex(p.r, p.g, p.b)
    out.point = [p.x, p.y]
  } else if (target.point) {
    const p = pixel(img, target.point[0], target.point[1])
    out.hex = toHex(p.r, p.g, p.b)
    out.point = [p.x, p.y]
  }
  if (!out.hex) return null
  const oklch = hexToOklch(out.hex)
  const computed = target.style ? {
    color: target.style.color,
    backgroundColor: target.style.backgroundColor,
    borderColor: target.style.borderColor,
    borderWidth: target.style.borderWidth,
  } : undefined
  return {
    key: target.key,
    slot: target.slot,
    label: target.label,
    element: target.element,
    rect,
    sample: Array.isArray(directive) ? `point(${directive.join(',')})` : directive ?? `point(${target.point?.join(',')})`,
    point: out.point,
    hex: out.hex,
    oklch: formatOklch(oklch),
    share: out.share,
    distinct: out.distinct,
    contrastAgainst: out.contrastAgainst,
    wcag: out.wcag,
    apca: out.apca,
    computed,
  }
}

/* ---------------- 场景定义 ---------------- */

const screens = []

async function captureScreen({ id, vendor, kind, url, uiVersion, note, act, collectBody, settle = 8000, waitUntil = 'load', postActDelay = 1500 }) {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] })
  const ctx = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    ignoreHTTPSErrors: true,
  })
  const page = await ctx.newPage()
  let finalUrl = url
  await page.goto(url, { waitUntil, timeout: 90000 })
  await page.waitForTimeout(settle)
  if (act) await act(page)
  await page.waitForTimeout(postActDelay)
  finalUrl = page.url()
  const shot = join(HERE, `${id}.png`)
  await page.screenshot({ path: shot })
  const targets = await collect(page, collectBody)
  await ctx.close()
  await browser.close()

  const img = decodePng(readFileSync(shot))
  const byKey = {}
  const measured = []
  for (const t of targets) {
    const m = measure(img, t, byKey)
    if (!m) { console.log(`[skip] ${id}:${t.key} 空取样区 rect=${JSON.stringify(t.rect)}`); continue }
    byKey[t.key] = m
    measured.push(m)
  }
  screens.push({
    id,
    vendor,
    kind,
    url: finalUrl,
    ui_version: uiVersion,
    note,
    screenshot: `${id}.png`,
    targets: measured,
  })
  console.log(`[captured] ${id} targets=${measured.length}`)
}

const unavailable = [
  {
    vendor: '豆包',
    kind: '知识库 / 文件列表',
    url: 'https://www.doubao.com/chat/（左侧「更多」→「项目」）',
    reason: '未登录态点击「项目」不展开任何列表；云盘/知识库类页面需登录后才可见（/drive、/cloud、/project 等路径返回「未找到页面」）',
    evidence: 'doubao_chat_input.png 左侧导航只有「新工作任务 / 新对话 / 更多（项目）」',
  },
  {
    vendor: 'DeepSeek',
    kind: '对话输入区（登录后）/ 历史对话列表',
    url: 'https://chat.deepseek.com/',
    reason: '未登录访问 chat.deepseek.com 直接 302 到 /sign_in，对话界面与历史列表不可达；公开可见的输入区只有官网首页的提问框（deepseek_home_composer）',
    evidence: 'deepseek_sign_in.png',
  },
]

/* ---------------- 场景 1：豆包 对话输入区 ---------------- */

await captureScreen({
  id: 'doubao_chat_input',
  vendor: '豆包',
  kind: '对话输入区',
  url: 'https://www.doubao.com/chat/',
  uiVersion: '豆包网页版（www.doubao.com/chat，未登录态，2026-12-29 实测）',
  note: '首屏空态；欢迎区推荐问题随 A/B 变化，仅作为画面说明',
  collectBody: `
    const out = [];
    const pageBg = [720, 200]; // 主区空白处
    out.push({ key: 'page_bg', slot: '背景', label: '主内容区背景', element: 'point', rect: [pageBg[0]-1, pageBg[1]-1, 3, 3], sample: pageBg });
    const sidebarPoint = [120, 400];
    out.push({ key: 'sidebar_bg', slot: '背景', label: '侧栏背景', element: 'point', rect: [sidebarPoint[0]-1, sidebarPoint[1]-1, 3, 3], sample: sidebarPoint });
    const editor = document.querySelector('[contenteditable="true"], textarea');
    if (editor) {
      const shell = __composerShell(editor);
      if (shell) {
        const rect = __box(shell);
        out.push({ key: 'composer_bg', slot: '背景', label: '输入区容器背景', element: 'composer shell（含 contenteditable 的圆角容器）', rect, sample: 'dominant', style: __style(shell) });
        out.push({ key: 'composer_border', slot: '描边', label: '输入区容器描边', element: 'composer shell 上边缘', rect, sample: 'topborder', refBgKey: 'page_bg' });
      }
      const ph = editor.querySelector('[data-placeholder]') || editor;
      out.push({ key: 'placeholder', slot: '次级文字', label: '输入框占位（发消息...）', element: editor.tagName + ' [data-placeholder]', rect: __box(ph), sample: 'ink', refBgKey: 'composer_bg', style: __style(editor) });
    }
    const title = __leafByText('有什么我能帮你的吗？');
    if (title) out.push({ key: 'title', slot: '主文字', label: '空态欢迎标题', element: 'DIV（28px/600）', rect: __box(title), sample: 'ink', refBgKey: 'page_bg', style: __style(title) });
    const recommend = __leafByText('为你推荐');
    if (recommend) out.push({ key: 'recommend', slot: '次级文字', label: '推荐区标签（为你推荐）', element: 'SPAN', rect: __box(recommend), sample: 'ink', refBgKey: 'page_bg', style: __style(recommend) });
    const chip = [...document.querySelectorAll('button')].find((b) => __visible(b) && (b.getAttribute('aria-label') || b.textContent || '').trim().length > 3 && b.getBoundingClientRect().width > 100 && b.getBoundingClientRect().height === 42);
    if (chip) {
      out.push({ key: 'chip_bg', slot: '背景', label: '推荐问题胶囊背景', element: 'BUTTON 推荐问题', rect: __box(chip), sample: 'dominant', style: __style(chip) });
      out.push({ key: 'chip_border', slot: '描边', label: '推荐问题胶囊描边', element: 'BUTTON 推荐问题上边缘', rect: __box(chip), sample: 'topborder', refBgKey: 'page_bg' });
    }
    const login = [...document.querySelectorAll('button')].find((b) => __visible(b) && (b.textContent || '').trim() === '登录');
    if (login) out.push({ key: 'primary_button', slot: '强调色', label: '登录按钮（实底主操作）', element: 'BUTTON 登录', rect: __box(login), sample: 'dominant', style: __style(login) });
    const fast = [...document.querySelectorAll('button')].find((b) => __visible(b) && (b.textContent || '').trim() === '快速');
    if (fast) out.push({ key: 'mode_button', slot: '次级文字', label: '输入区模式按钮（快速）', element: 'BUTTON 快速', rect: __box(fast), sample: 'ink', refBgKey: 'composer_bg', style: __style(fast) });
    return out;
  `,
})

/* ---------------- 场景 2：豆包 模型/模式选择浮层 ---------------- */

await captureScreen({
  id: 'doubao_model_menu',
  vendor: '豆包',
  kind: '模型 / 模式选择',
  url: 'https://www.doubao.com/chat/',
  uiVersion: '豆包网页版（www.doubao.com/chat，未登录态，2026-12-29 实测）',
  note: '点击输入区右下「快速」展开的模式选择浮层（快速 / 专家）',
  act: async (page) => {
    await page.getByText('快速', { exact: true }).first().click()
    await page.waitForTimeout(1200)
  },
  collectBody: `
    const out = [];
    const menu = document.querySelector('[role="menu"]');
    if (menu) {
      out.push({ key: 'menu_bg', slot: '背景', label: '浮层背景', element: 'DIV[role=menu]', rect: __box(menu), sample: 'dominant', style: __style(menu) });
      out.push({ key: 'menu_border', slot: '描边', label: '浮层描边', element: 'DIV[role=menu] 上边缘', rect: __box(menu), sample: 'topborder', refBgKey: 'page_bg_menu' });
      const items = [...menu.querySelectorAll('*')].filter((el) => __visible(el) && el.children.length === 0 && ['快速', '专家'].includes((el.textContent || '').trim()));
      if (items[0]) out.push({ key: 'menu_item_selected', slot: '主文字', label: '浮层选中项文字（快速）', element: 'SPAN 快速', rect: __box(items[0]), sample: 'ink', refBgKey: 'menu_bg', style: __style(items[0]) });
      if (items[1]) out.push({ key: 'menu_item', slot: '主文字', label: '浮层未选项文字（专家）', element: 'SPAN 专家', rect: __box(items[1]), sample: 'ink', refBgKey: 'menu_bg', style: __style(items[1]) });
      const badge = [...menu.querySelectorAll('*')].filter((el) => __visible(el) && el.children.length === 0 && (el.textContent || '').includes('即将升级'));
      if (badge[0]) {
        out.push({ key: 'menu_badge_bg', slot: '背景', label: '浮层标签底（即将升级到工作模式）', element: 'SPAN 即将升级到工作模式 自身', rect: __box(badge[0]), sample: 'dominant', style: __style(badge[0]) });
        out.push({ key: 'menu_badge_text', slot: '次级文字', label: '浮层标签文字（即将升级到工作模式）', element: 'SPAN 即将升级到工作模式', rect: __box(badge[0]), sample: 'ink', refBgKey: 'menu_badge_bg', style: __style(badge[0]) });
      }
    }
    return out;
  `,
})

/* ---------------- 场景 3：Kimi 对话输入区 ---------------- */

await captureScreen({
  id: 'kimi_chat_input',
  vendor: 'Kimi',
  kind: '对话输入区',
  url: 'https://www.kimi.com/',
  uiVersion: 'Kimi 网页版（www.kimi.com，未登录态，2026-12-29 实测）',
  note: '首屏空态，输入框默认收起在全宽圆角卡片内',
  collectBody: `
    const out = [];
    out.push({ key: 'page_bg', slot: '背景', label: '主内容区背景', element: 'point', rect: [719, 149, 3, 3], sample: [720, 150] });
    out.push({ key: 'sidebar_bg', slot: '背景', label: '侧栏背景', element: 'point', rect: [119, 399, 3, 3], sample: [120, 400] });
    const editor = document.querySelector('[contenteditable="true"], textarea');
    if (editor) {
      const shell = __composerShell(editor);
      if (shell) {
        out.push({ key: 'composer_bg', slot: '背景', label: '输入区容器背景', element: 'composer shell', rect: __box(shell), sample: 'dominant', style: __style(shell) });
        out.push({ key: 'composer_border', slot: '描边', label: '输入区容器描边', element: 'composer shell 上边缘', rect: __box(shell), sample: 'topborder', refBgKey: 'page_bg' });
      }
    }
    const ph = [...document.querySelectorAll('*')].find((el) => __visible(el) && el.children.length === 0 && (el.textContent || '').trim().startsWith('尽管问'));
    if (ph) out.push({ key: 'placeholder', slot: '次级文字', label: '输入框占位（尽管问，或做个 Agent 任务...）', element: 'SPAN 占位', rect: __box(ph), sample: 'ink', refBgKey: 'composer_bg', style: __style(ph) });
    const primary = __leafByText('下载 Kimi 客户端');
    if (primary) out.push({ key: 'primary_text', slot: '主文字', label: '顶部操作文字（下载 Kimi 客户端）', element: 'SPAN 下载 Kimi 客户端', rect: __box(primary), sample: 'ink', refBgKey: 'page_bg', style: __style(primary) });
    const secondary = __leafByText('登录以同步历史会话');
    if (secondary) out.push({ key: 'secondary_text', slot: '次级文字', label: '侧栏提示（登录以同步历史会话）', element: 'SPAN 登录以同步历史会话', rect: __box(secondary), sample: 'ink', refBgKey: 'sidebar_bg', style: __style(secondary) });
    const login = [...document.querySelectorAll('button')].find((b) => __visible(b) && (b.textContent || '').trim() === '登录');
    if (login) out.push({ key: 'primary_button', slot: '强调色', label: '登录按钮（品牌实底）', element: 'BUTTON 登录', rect: __box(login), sample: 'dominant', style: __style(login) });
    const send = document.querySelector('.send-button-container');
    if (send) {
      out.push({ key: 'send_disabled_bg', slot: '禁用态', label: '发送按钮（空输入禁用态圆钮底，class 含 disabled）', element: 'DIV.send-button-container.disabled', rect: __box(send), sample: 'dominant', style: __style(send) });
      out.push({ key: 'send_disabled_icon', slot: '禁用态', label: '发送按钮图标（箭头，取圆钮内区）', element: 'DIV.send-button-container svg 箭头', rect: __box(send), sample: 'ink', refBgKey: 'send_disabled_bg', inset: 9 });
      out.push({ key: 'send_disabled_border', slot: '描边', label: '发送按钮圆钮轮廓', element: 'DIV.send-button-container 上边缘', rect: __box(send), sample: 'topborder', refBgKey: 'composer_bg' });
    }
    return out;
  `,
})

/* ---------------- 场景 4：Kimi 模型选择浮层 ---------------- */

await captureScreen({
  id: 'kimi_model_menu',
  vendor: 'Kimi',
  kind: '模型选择',
  url: 'https://www.kimi.com/',
  uiVersion: 'Kimi 网页版（www.kimi.com，未登录态，2026-12-29 实测）',
  note: '点击输入区「进阶」展开的模型选择浮层（K3.1 Pro / K3.2 Flash / 快速 / 更多模型 / 思考强度）',
  act: async (page) => {
    await page.getByText('进阶', { exact: true }).first().click()
    await page.waitForTimeout(1200)
  },
  collectBody: `
    const out = [];
    const menu = document.querySelector('[role="menu"], [role="listbox"], [data-radix-popper-content-wrapper] div');
    const item3 = __leafByText('K3.1 Pro');
    const container = (item3 && item3.closest('[role="menu"], [role="listbox"]')) || menu;
    if (container) {
      out.push({ key: 'menu_bg', slot: '背景', label: '浮层背景', element: container.tagName + '[role=' + (container.getAttribute('role') || '') + ']', rect: __box(container), sample: 'dominant', style: __style(container) });
      out.push({ key: 'menu_border', slot: '描边', label: '浮层描边', element: container.tagName + ' 上边缘', rect: __box(container), sample: 'topborder', refBgKey: 'page_bg_menu' });
    }
    if (item3) out.push({ key: 'model_title', slot: '主文字', label: '模型名（K3.1 Pro）', element: 'SPAN K3.1 Pro', rect: __box(item3), sample: 'ink', refBgKey: 'menu_bg', style: __style(item3) });
    const desc = __leafByText('复杂任务与专业工作兼备，全能旗舰');
    if (desc) out.push({ key: 'model_desc', slot: '次级文字', label: '模型说明（复杂任务与专业工作兼备，全能旗舰）', element: 'SPAN 模型说明', rect: __box(desc), sample: 'ink', refBgKey: 'menu_bg', style: __style(desc) });
    const scope = container || document;
    const fast = [...scope.querySelectorAll('*')].find((el) => __visible(el) && el.children.length === 0 && (el.textContent || '').trim() === '快速');
    if (fast) out.push({ key: 'model_item_selected', slot: '主文字', label: '选中项文字（快速）', element: 'SPAN 快速', rect: __box(fast), sample: 'ink', refBgKey: 'menu_bg', style: __style(fast) });
    return out;
  `,
})

/* ---------------- 场景 5：Kimi 资料库（文件列表） ---------------- */

await captureScreen({
  id: 'kimi_library',
  vendor: 'Kimi',
  kind: '知识库 / 文件列表',
  url: 'https://www.kimi.com/library',
  uiVersion: 'Kimi 网页版（www.kimi.com/library，未登录态，2026-12-29 实测）',
  note: '登录弹窗按 Esc 关闭后可见的「资料库」页（产物 / 与我共享 / 上传的文件）',
  waitUntil: 'domcontentloaded',
  settle: 5500,
  postActDelay: 250,
  act: async (page) => {
    if (await page.getByText('微信扫码登录', { exact: true }).count()) {
      await page.keyboard.press('Escape')
      await page.waitForTimeout(600)
    }
  },
  collectBody: `
    const out = [];
    out.push({ key: 'page_bg', slot: '背景', label: '主内容区背景', element: 'point', rect: [719, 159, 3, 3], sample: [720, 160] });
    out.push({ key: 'sidebar_bg', slot: '背景', label: '侧栏背景', element: 'point', rect: [119, 499, 3, 3], sample: [120, 500] });
    const title = __leafByText('资料库');
    if (title) out.push({ key: 'title', slot: '主文字', label: '页面标题（资料库）', element: 'SPAN 资料库', rect: __box(title), sample: 'ink', refBgKey: 'page_bg', style: __style(title) });
    const desc = __leafByText('Kimi 生成的产物以及你所上传的文件');
    if (desc) out.push({ key: 'desc', slot: '次级文字', label: '页面说明文字', element: 'SPAN 说明', rect: __box(desc), sample: 'ink', refBgKey: 'page_bg', style: __style(desc) });
    const activeTab = [...document.querySelectorAll('*')].find((el) => __visible(el) && el.children.length === 0 && (el.textContent || '').trim() === '产物');
    if (activeTab) {
      const pill = activeTab;
      out.push({ key: 'tab_active_bg', slot: '背景', label: '页签选中底（产物）', element: '选中页签容器', rect: __box(pill), sample: 'dominant', style: __style(pill) });
      out.push({ key: 'tab_active_text', slot: '主文字', label: '页签选中文字（产物）', element: 'SPAN 产物', rect: __box(activeTab), sample: 'ink', refBgKey: 'tab_active_bg', style: __style(activeTab) });
    }
    const inactive = [...document.querySelectorAll('*')].find((el) => __visible(el) && el.children.length === 0 && (el.textContent || '').trim() === '上传的文件');
    if (inactive) out.push({ key: 'tab_inactive_text', slot: '次级文字', label: '页签未选文字（上传的文件）', element: 'SPAN 上传的文件', rect: __box(inactive), sample: 'ink', refBgKey: 'page_bg', style: __style(inactive) });
    const cards = [...document.querySelectorAll('*')].filter((el) => { if (!__visible(el)) return false; const r = el.getBoundingClientRect(); return r.width >= 240 && r.width <= 270 && r.height >= 220 && r.height <= 270 && Math.round(r.y) === 236 });
    if (cards[0]) {
      const card = cards[0];
      out.push({ key: 'card_border', slot: '描边', label: '列表卡片描边（骨架态卡片）', element: 'DIV 卡片容器上边缘', rect: __box(card), sample: 'topborder', refBgKey: 'page_bg' });
      const block = [...card.querySelectorAll('*')].find((el) => { const r = el.getBoundingClientRect(); return r.width >= 230 && r.height >= 140 });
      if (block) out.push({ key: 'card_bg', slot: '背景', label: '列表卡片骨架块背景', element: 'DIV 卡片骨架块', rect: __box(block), sample: 'dominant', style: __style(block) });
    }
    return out;
  `,
})

/* ---------------- 场景 6：DeepSeek 官网首页输入区（对话输入区 + 模式开关） ---------------- */

await captureScreen({
  id: 'deepseek_home_composer',
  vendor: 'DeepSeek',
  kind: '对话输入区',
  url: 'https://www.deepseek.com/',
  uiVersion: 'DeepSeek 官网（www.deepseek.com，未登录态，2026-12-29 实测）',
  note: '官网首页的公开提问框（含「深度思考 / 智能搜索」模式开关与发送按钮）；登录后的 chat.deepseek.com 直达 /sign_in 不可达',
  collectBody: `
    const out = [];
    out.push({ key: 'page_bg', slot: '背景', label: '页面背景（渐变区空白点）', element: 'point', rect: [1299, 799, 3, 3], sample: [1300, 800] });
    const ta = document.querySelector('textarea, [contenteditable="true"], input[type="text"]');
    if (ta) {
      const shell = __composerShell(ta);
      if (shell) {
        out.push({ key: 'composer_bg', slot: '背景', label: '输入区容器背景（容器众数）', element: 'composer shell', rect: __box(shell), sample: 'dominant', style: __style(shell) });
        out.push({ key: 'composer_fill', slot: '背景', label: '输入区容器底色（空白内区单点）', element: 'composer shell 内空白点', rect: [819, 499, 3, 3], sample: [820, 500] });
        out.push({ key: 'composer_border', slot: '描边', label: '输入区容器描边/发光边', element: 'composer shell 上边缘', rect: __box(shell), sample: 'topborder', refBgKey: 'page_bg' });
      }
      out.push({ key: 'placeholder', slot: '次级文字', label: '输入框占位（问点什么，一起探索）', element: ta.getAttribute('placeholder') ? ta.tagName + '[placeholder]' : ta.tagName, rect: __box(ta), sample: 'ink', refBgKey: 'composer_bg', style: __style(ta) });
    }
    const title = __leafByText('探索未至之境');
    if (title) out.push({ key: 'title', slot: '主文字', label: '主标题（探索未至之境）', element: 'H1/SPAN 探索未至之境', rect: __box(title), sample: 'ink', refBgKey: 'page_bg', style: __style(title) });
    const toggleOff = [...document.querySelectorAll('button')].find((el) => __visible(el) && (el.textContent || '').trim() === '深度思考');
    if (toggleOff) {
      const leaf = [...toggleOff.querySelectorAll('*')].find((el) => el.children.length === 0 && (el.textContent || '').trim() === '深度思考') || toggleOff;
      out.push({ key: 'toggle_off_bg', slot: '背景', label: '模式开关底（未选：深度思考，单点空白处）', element: 'BUTTON 深度思考 内空白点', rect: [299, 559, 3, 3], sample: [300, 560] });
      out.push({ key: 'toggle_off_bg_dominant', slot: '背景', label: '模式开关底（未选：深度思考，容器众数）', element: 'BUTTON 深度思考', rect: __box(toggleOff), sample: 'dominant', style: __style(toggleOff) });
      out.push({ key: 'toggle_off_border', slot: '描边', label: '模式开关描边（未选：深度思考）', element: 'BUTTON 深度思考 上边缘', rect: __box(toggleOff), sample: 'topborder', refBgKey: 'composer_bg', style: __style(toggleOff) });
      out.push({ key: 'toggle_off_text', slot: '主文字', label: '模式开关文字（未选：深度思考）', element: 'SPAN 深度思考', rect: __box(leaf), sample: 'ink', refBgKey: 'toggle_off_bg', style: __style(leaf) });
    }
    const toggleOn = [...document.querySelectorAll('button')].find((el) => __visible(el) && (el.textContent || '').trim() === '智能搜索');
    if (toggleOn) {
      const leaf = [...toggleOn.querySelectorAll('*')].find((el) => el.children.length === 0 && (el.textContent || '').trim() === '智能搜索') || toggleOn;
      out.push({ key: 'toggle_on_bg', slot: '背景', label: '模式开关底（已选：智能搜索，单点空白处）', element: 'BUTTON 智能搜索 内空白点', rect: [405, 559, 3, 3], sample: [406, 560] });
      out.push({ key: 'toggle_on_bg_dominant', slot: '背景', label: '模式开关底（已选：智能搜索，容器众数）', element: 'BUTTON 智能搜索', rect: __box(toggleOn), sample: 'dominant', style: __style(toggleOn) });
      out.push({ key: 'toggle_on_border', slot: '描边', label: '模式开关描边（已选：智能搜索）', element: 'BUTTON 智能搜索 上边缘', rect: __box(toggleOn), sample: 'topborder', refBgKey: 'composer_bg', style: __style(toggleOn) });
      out.push({ key: 'toggle_on_text', slot: '强调色', label: '模式开关文字（已选：智能搜索）', element: 'SPAN 智能搜索', rect: __box(leaf), sample: 'ink', refBgKey: 'toggle_on_bg', style: __style(leaf) });
    }
    const send = [...document.querySelectorAll('button')].find((b) => { if (!__visible(b)) return false; const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); return r.width >= 30 && r.width <= 48 && r.y > 500 && r.y < 620 && cs.borderRadius.startsWith('999') });
    if (send) {
      out.push({ key: 'send_bg', slot: '强调色', label: '发送按钮底（品牌实底）', element: 'BUTTON 发送（圆形）', rect: __box(send), sample: 'dominant', style: __style(send) });
    }
    return out;
  `,
})

/* ---------------- 场景 7：DeepSeek 模型服务（API 文档 模型 & 价格） ---------------- */

await captureScreen({
  id: 'deepseek_pricing',
  vendor: 'DeepSeek',
  kind: '模型服务（模型列表与价格）',
  url: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing',
  uiVersion: 'DeepSeek API 文档（api-docs.deepseek.com，未登录可见，2026-12-29 实测）',
  note: 'DeepSeek 公开的模型服务页面：模型 & 价格表（deepseek-flash / deepseek-v4-pro 等）',
  collectBody: `
    const out = [];
    out.push({ key: 'page_bg', slot: '背景', label: '文档主区背景', element: 'point', rect: [899, 199, 3, 3], sample: [900, 200] });
    out.push({ key: 'sidebar_bg', slot: '背景', label: '文档左侧导航背景', element: 'point', rect: [99, 399, 3, 3], sample: [100, 400] });
    const title = [...document.querySelectorAll('h1,h2,h3')].find((el) => __visible(el) && (el.textContent || '').trim() === '模型 & 价格') || __leafByText('模型 & 价格');
    if (title) out.push({ key: 'title', slot: '主文字', label: '页面标题（模型 & 价格）', element: title.tagName + ' 模型 & 价格', rect: __box(title), sample: 'ink', refBgKey: 'page_bg', style: __style(title) });
    const nav = __leafByText('首次调用 API');
    if (nav) out.push({ key: 'nav_text', slot: '次级文字', label: '侧栏导航文字（首次调用 API）', element: 'A 首次调用 API', rect: __box(nav), sample: 'ink', refBgKey: 'sidebar_bg', style: __style(nav) });
    const inView = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= 900 }
    const headCell = [...document.querySelectorAll('th, td')].find((el) => __visible(el) && inView(el) && (el.textContent || '').includes('deepseek-flash'));
    if (headCell) {
      out.push({ key: 'table_head_bg', slot: '背景', label: '表格表头背景（deepseek-flash 单元格）', element: headCell.tagName, rect: __box(headCell), sample: 'dominant', style: __style(headCell) });
      out.push({ key: 'table_head_text', slot: '主文字', label: '表格表头文字（deepseek-flash）', element: headCell.tagName, rect: __box(headCell), sample: 'ink', refBgKey: 'table_head_bg', style: __style(headCell) });
    }
    const td = [...document.querySelectorAll('td')].filter((el) => __visible(el) && inView(el) && (el.textContent || '').trim().length > 0)[0];
    if (td) out.push({ key: 'table_cell_text', slot: '主文字', label: '表格正文文字', element: 'TD', rect: __box(td), sample: 'ink', refBgKey: 'page_bg', style: __style(td) });
    const link = [...document.querySelectorAll('a')].find((el) => __visible(el) && inView(el) && (el.textContent || '').trim() === '思考模式');
    if (link) out.push({ key: 'link', slot: '强调色', label: '正文链接文字（思考模式）', element: 'A 思考模式', rect: __box(link), sample: 'ink', refBgKey: 'page_bg', style: __style(link) });
    const activeNav = [...document.querySelectorAll('a')].find((el) => __visible(el) && inView(el) && (el.textContent || '').trim() === '快速开始');
    if (activeNav) out.push({ key: 'active_nav', slot: '强调色', label: '当前页导航文字（快速开始）', element: 'A 快速开始', rect: __box(activeNav), sample: 'ink', refBgKey: 'page_bg', style: __style(activeNav) });
    const banner = [...document.querySelectorAll('*')].find((el) => __visible(el) && el.children.length === 0 && (el.textContent || '').includes('Search API 现已支持图片搜索'));
    if (banner) {
      out.push({ key: 'banner_bg', slot: '背景', label: '顶部公告条背景', element: 'DIV 公告条', rect: [0, 0, 1440, 42], sample: [700, 20], style: __style(banner.parentElement || banner) });
      out.push({ key: 'banner_text', slot: '主文字', label: '顶部公告条文字', element: 'SPAN 公告文字', rect: __box(banner), sample: 'ink', refBgKey: 'banner_bg', style: __style(banner) });
    }
    return out;
  `,
})

/* ---------------- 场景 8：DeepSeek 登录页（未登录门槛，含实底主按钮与禁用/次要态） ---------------- */

await captureScreen({
  id: 'deepseek_sign_in',
  vendor: 'DeepSeek',
  kind: '登录门槛（chat.deepseek.com 未登录直达页）',
  url: 'https://chat.deepseek.com/sign_in',
  uiVersion: 'DeepSeek 网页版登录页（chat.deepseek.com/sign_in，2026-12-29 实测）',
  note: '访问 chat.deepseek.com 未登录被重定向到本页；用于采强调色（登录按钮）、描边、次级文字与卡片底',
  collectBody: `
    const out = [];
    out.push({ key: 'page_bg', slot: '背景', label: '页面背景', element: 'point', rect: [199, 199, 3, 3], sample: [200, 200] });
    const inputWrap = (input) => { let n = input.parentElement; for (let i = 0; i < 6 && n; i += 1) { const cs = getComputedStyle(n); if (parseFloat(cs.borderTopWidth) > 0) return n; n = n.parentElement } return input }
    const inputs = [...document.querySelectorAll('input')].filter((el) => __visible(el));
    if (inputs[0]) {
      const w = inputWrap(inputs[0]);
      out.push({ key: 'input_border', slot: '描边', label: '输入框描边（聚焦态 手机号）', element: 'INPUT 手机号 外层描边容器', rect: __box(w), sample: 'topborder', refBgKey: 'page_bg', style: __style(w) });
      out.push({ key: 'input_bg', slot: '背景', label: '输入框背景', element: 'INPUT 手机号 外层描边容器', rect: __box(w), sample: 'dominant', style: __style(w) });
    }
    if (inputs[1]) {
      const w = inputWrap(inputs[1]);
      out.push({ key: 'input_border_rest', slot: '描边', label: '输入框描边（非聚焦 验证码）', element: 'INPUT 验证码 外层描边容器', rect: __box(w), sample: 'topborder', refBgKey: 'page_bg', style: __style(w) });
    }
    const sendCode = [...document.querySelectorAll('span, div')].find((el) => __visible(el) && el.children.length === 0 && (el.textContent || '').trim() === '发送验证码');
    if (sendCode) out.push({ key: 'link_text', slot: '强调色', label: '文字链接（发送验证码）', element: 'SPAN 发送验证码', rect: __box(sendCode), sample: 'ink', refBgKey: 'input_bg', style: __style(sendCode) });
    const login = [...document.querySelectorAll('.ds-button--primary')].find((b) => __visible(b) && (b.textContent || '').trim() === '登录');
    if (login) out.push({ key: 'primary_button', slot: '强调色', label: '主按钮实底（登录）', element: 'DIV.ds-button--primary 登录', rect: __box(login), sample: 'dominant', style: __style(login) });
    const secondary = __leafByText('密码登录');
    if (secondary) out.push({ key: 'secondary_text', slot: '次级文字', label: '次要操作文字（密码登录）', element: 'SPAN 密码登录', rect: __box(secondary), sample: 'ink', refBgKey: 'page_bg', style: __style(secondary) });
    const legal = [...document.querySelectorAll('*')].find((el) => __visible(el) && el.children.length === 0 && (el.textContent || '').includes('注册登录即代表'));
    if (legal) out.push({ key: 'legal_text', slot: '次级文字', label: '协议说明文字', element: 'SPAN 协议说明', rect: __box(legal), sample: 'ink', refBgKey: 'page_bg', style: __style(legal) });
    const qr = [...document.querySelectorAll('*')].find((el) => { if (!__visible(el)) return false; const r = el.getBoundingClientRect(); return Math.round(r.width) === 240 && r.height > 200 && r.height < 400 });
    if (qr) {
      out.push({ key: 'qr_card_bg', slot: '背景', label: '扫码登录卡片底', element: 'DIV 扫码卡片', rect: __box(qr), sample: 'dominant', style: __style(qr) });
      out.push({ key: 'qr_card_border', slot: '描边', label: '扫码登录卡片描边', element: 'DIV 扫码卡片 上边缘', rect: __box(qr), sample: 'topborder', refBgKey: 'page_bg' });
    }
    return out;
  `,
})

/* ---------------- 汇总写出 ---------------- */

const payload = {
  captured_at: clock(0).toISOString(),
  timezone: 'Asia/Shanghai',
  method: '无头 Chromium 1440×900 DPR1 截图 → PNG 逐像素取样（取色器）；元素 getComputedStyle 仅作交叉校验',
  viewport: { ...VIEWPORT, device_scale_factor: 1 },
  playwright: '1.66.0 / Chromium headless',
  screens,
  unavailable,
}
writeFileSync(join(HERE, 'samples.json'), `${JSON.stringify(payload, null, 2)}\n`)
console.log(`[done] ${screens.length} screens → ${join(HERE, 'samples.json')}`)
