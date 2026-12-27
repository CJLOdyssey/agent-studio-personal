/**
 * 页面内颜色解析与对比度计算（采集脚本共用，单一实现）。
 *
 * 为什么需要它：P2 之后令牌是「sRGB + oklch 双声明」，`getComputedStyle` 返回的可能是
 * `oklch(0.9617 0.0027 286.3)`。此前各采集脚本用 `match(/rgba?\(([^)]+)\)/)` 取三个数当
 * RGB，遇到 oklch 要么直接抛错，要么把 L/C/H 当成 RGB 算出「对比度 1.0」这种假结论
 * （静默错了比报错更危险）。这里让**浏览器自己**把任意色彩空间渲染成 sRGB 像素再量，
 * 不手抄色值、不复刻色彩数学。
 *
 * 用法：
 *   import { PAGE_COLOR_PROBE, PAGE_COLOR_SELFCHECK } from './page_color_probe.mjs'
 *   await page.addInitScript({ content: PAGE_COLOR_PROBE })      // 页面里定义 window.__colorProbe
 *   const ok = await page.evaluate(PAGE_COLOR_SELFCHECK)          // 自检：oklch(1 0 0) ≈ 白
 */
export const PAGE_COLOR_PROBE = `
window.__colorProbe = (() => {
  const canvasContext = () => {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    return canvas.getContext('2d', { willReadFrequently: true })
  }
  const ctx = canvasContext()
  const parse = (value) => {
    if (!value) return null
    const m = value.match(/rgba?\\(([^)]+)\\)/)
    if (m) {
      const parts = m[1].split(/[,/]/).map((p) => parseFloat(p.trim()))
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 }
    }
    // 任意色彩空间（oklch / color() / lab …）：交给渲染器落成 sRGB 像素
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = '#000'
    ctx.fillStyle = value
    ctx.fillRect(0, 0, 1, 1)
    const data = ctx.getImageData(0, 0, 1, 1).data
    return { r: data[0], g: data[1], b: data[2], a: data[3] / 255 }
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
  const styleOf = (el) => getComputedStyle(el)
  /** 沿祖先链把半透明底色合成到不透明为止；根底按 color-scheme 取白或深底。 */
  const surfaceBehind = (el) => {
    const stack = []
    let node = el
    while (node) {
      const bg = parse(styleOf(node).backgroundColor)
      if (bg && bg.a > 0) stack.push(bg)
      if (bg && bg.a === 1) break
      node = node.parentElement
    }
    const dark = styleOf(document.documentElement).colorScheme.includes('dark')
    let base = dark ? { r: 20, g: 21, b: 24, a: 1 } : { r: 255, g: 255, b: 255, a: 1 }
    for (let i = stack.length - 1; i >= 0; i -= 1) base = over(stack[i], base)
    return base
  }
  const tokenColor = (name) => {
    const probe = document.createElement('div')
    probe.style.color = 'var(' + name + ')'
    document.body.appendChild(probe)
    const value = getComputedStyle(probe).color
    probe.remove()
    return value
  }
  return { parse, over, lum, ratio, surfaceBehind, tokenColor }
})()
`

/** 自检：解析器认不认 oklch。返回 false 说明当前浏览器不支持，量出来的对比度不可信。 */
export const PAGE_COLOR_SELFCHECK = () => {
  const probe = window.__colorProbe
  if (!probe) return { ok: false, reason: 'window.__colorProbe 未注入' }
  const white = probe.parse('oklch(1 0 0)')
  const black = probe.parse('oklch(0 0 0)')
  const ok =
    Math.abs(white.r - 255) <= 2 &&
    Math.abs(white.g - 255) <= 2 &&
    Math.abs(white.b - 255) <= 2 &&
    black.r <= 2 &&
    black.g <= 2 &&
    black.b <= 2
  return { ok, white, black }
}
