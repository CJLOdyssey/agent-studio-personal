/**
 * OKLCH / OKLab 与 sRGB 的互转、色差与 sRGB 色域压缩，供生成器、色彩重算脚本与对比度报告共用。
 *
 * 为什么单独立一份：同一套换算在「生成 tokens.css」「重算调色板」「量对比度」三处都要用，
 * 各自手抄一份就会各自漂移——改了 L 的定义而只改一处，报告和产物说的就不是同一个颜色。
 */

/* ---------- sRGB ↔ OKLab ↔ OKLCH ---------- */

const srgbToLinear = (channel) => {
  const c = channel / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

const linearToSrgb = (value) => {
  const c = Math.min(1, Math.max(0, value))
  return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055
}

const cbrt = (value) => Math.sign(value) * Math.abs(value) ** (1 / 3)

export function hexToOklch(hex) {
  const body = hex.replace('#', '')
  const full =
    body.length === 3
      ? body
          .split('')
          .map((char) => char + char)
          .join('')
      : body
  const [r, g, b] = [0, 2, 4].map((offset) =>
    srgbToLinear(Number.parseInt(full.slice(offset, offset + 2), 16)),
  )
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b
  const [l_, m_, s_] = [cbrt(l), cbrt(m), cbrt(s)]
  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_
  const bb = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_
  const C = Math.hypot(a, bb)
  const H = ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360
  return { L, C, H }
}

const oklabToLinearRgb = (L, C, H) => {
  const rad = (H * Math.PI) / 180
  const a = C * Math.cos(rad)
  const bb = C * Math.sin(rad)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * bb
  const m_ = L - 0.1055613458 * a - 0.0638541728 * bb
  const s_ = L - 0.0894841775 * a - 1.291485548 * bb
  const l = l_ ** 3
  const m = m_ ** 3
  const s = s_ ** 3
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
}

export const inSrgbGamut = (L, C, H) =>
  oklabToLinearRgb(L, C, H).every((value) => value >= -1e-4 && value <= 1 + 1e-4)

export function oklchToHex(L, C, H) {
  const [r, g, b] = oklabToLinearRgb(L, C, H)
  const to255 = (value) => Math.round(linearToSrgb(value) * 255)
  return `#${[to255(r), to255(g), to255(b)]
    .map((value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0'))
    .join('')}`
}

/** 在 OKLab 空间量色差，乘 100 得到常用的 ΔE_ok 标度。 */
export function deltaEok(a, b) {
  const toLab = ({ L, C, H }) => {
    const rad = (H * Math.PI) / 180
    return [L, C * Math.cos(rad), C * Math.sin(rad)]
  }
  const [l1, a1, b1] = toLab(a)
  const [l2, a2, b2] = toLab(b)
  return 100 * Math.hypot(l1 - l2, a1 - a2, b1 - b2)
}

/** 把色度压进 sRGB 色域：保持 L 与 H，二分降 C。 */
export function clampChroma(L, C, H) {
  if (C === 0 || inSrgbGamut(L, C, H)) return C
  let low = 0
  let high = C
  for (let i = 0; i < 24; i += 1) {
    const mid = (low + high) / 2
    if (inSrgbGamut(L, mid, H)) low = mid
    else high = mid
  }
  return low
}

const round = (value, digits) => Number(value.toFixed(digits))
export const formatOklch = ({ L, C, H }) => {
  // 零色度的色相没有意义（白/黑/纯灰），统一写 0，避免出现 oklch(1 0 89.9) 这种假色相。
  const hue = round(C, 4) === 0 ? 0 : round(H, 1)
  return `oklch(${round(L, 4)} ${round(C, 4)} ${hue})`
}

/* ---------- APCA（WCAG 3 草案算法，0.0.98G-4g） ---------- */

/**
 * 把 sRGB 通道（0–255）换成 APCA 用的「Y」：故意不做线性化，直接用 2.4 次幂。
 * 这是 APCA 与 WCAG 2 相对亮度的根本差别之一——它按显示器的实际伽马做感知估计。
 */
export function apcaY(rgb) {
  const channel = (value) => (value / 255) ** 2.4
  return 0.2126729 * channel(rgb.r) + 0.7151522 * channel(rgb.g) + 0.072175 * channel(rgb.b)
}

const APCA = {
  normBG: 0.56,
  normTXT: 0.57,
  revTXT: 0.62,
  revBG: 0.65,
  blkThrs: 0.022,
  blkClmp: 1.414,
  scale: 1.14,
  lowOffset: 0.027,
  deltaYmin: 0.0005,
  loClip: 0.1,
}

/** 黑阶软化：极暗色（#000 附近）按 APCA 规范抬到 blkThrs 之上再算。 */
const softClamp = (y) => (y > APCA.blkThrs ? y : y + (APCA.blkThrs - y) ** APCA.blkClmp)

/**
 * 返回 APCA 的 Lc（-108…106）。正数＝深字浅底（normal polarity），负数＝浅字深底（reverse）。
 * 取值含义：|Lc| 60 是正文的可用下限，75 是正文的舒适线，45 只够大字与非文本。
 */
export function apcaLc(foreground, background) {
  const txtY = softClamp(apcaY(foreground))
  const bgY = softClamp(apcaY(background))
  if (Math.abs(bgY - txtY) < APCA.deltaYmin) return 0
  if (bgY > txtY) {
    const sapc = (bgY ** APCA.normBG - txtY ** APCA.normTXT) * APCA.scale
    return (sapc < APCA.loClip ? 0 : sapc - APCA.lowOffset) * 100
  }
  const sapc = (bgY ** APCA.revBG - txtY ** APCA.revTXT) * APCA.scale
  return (sapc > -APCA.loClip ? 0 : sapc + APCA.lowOffset) * 100
}

/** WCAG 2.1 相对亮度（合规判定仍用它，APCA 只做设计判据）。 */
export function wcagLuminance(rgb) {
  const channel = (value) => {
    const scaled = value / 255
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
}

/** WCAG 对比度比值（1–21）。 */
export function wcagRatio(a, b) {
  const la = wcagLuminance(a)
  const lb = wcagLuminance(b)
  const [light, dark] = la >= lb ? [la, lb] : [lb, la]
  return (light + 0.05) / (dark + 0.05)
}
