/**
 * WCAG 2.1 relative-luminance maths shared by the contrast guards.
 *
 * Kept apart from the guards themselves: the formula never changes, while the pairings each
 * guard asserts change with the product. Values arrive as CSS colour strings taken from the
 * real stylesheets, so a token edit is measured rather than trusted.
 */

const linearToSrgb = (value: number): number => {
  const clamped = Math.min(1, Math.max(0, value))
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055
}

/** OKLCH → sRGB（8 位）。与 scripts/oklch_color.mjs 同一套矩阵常数。 */
export function oklchToRgba(L: number, C: number, H: number): Omit<Rgba, 'a'> {
  const rad = (H * Math.PI) / 180
  const a = C * Math.cos(rad)
  const b = C * Math.sin(rad)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return {
    r: Math.round(linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) * 255),
    g: Math.round(linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) * 255),
    b: Math.round(linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s) * 255),
  }
}

export interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

/** Parses `#rgb`, `#rrggbb`, `rgb()` and `rgba()` (comma or slash separated). */
export function parseColor(value: string): Rgba | null {
  const trimmed = value.trim()
  const hex = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hex) {
    const body = hex[1] ?? ''
    const full =
      body.length === 3
        ? body
            .split('')
            .map((char) => char + char)
            .join('')
        : body
    return {
      r: Number.parseInt(full.slice(0, 2), 16),
      g: Number.parseInt(full.slice(2, 4), 16),
      b: Number.parseInt(full.slice(4, 6), 16),
      a: 1,
    }
  }
  // oklch() 是 tokens.css 里 sRGB 之后的那条覆盖声明：现代浏览器采用它，因此守卫必须量它，
  // 否则量到的是回退值而不是实际渲染值。L 可按百分比写，alpha 用 `/ a` 或 `/ a%`。
  const oklch = trimmed.match(
    /^oklch\(\s*([\d.]+%?)\s+([\d.]+%?)\s+([\d.]+)(?:deg)?\s*(?:\/\s*([\d.]+%?))?\s*\)$/i,
  )
  if (oklch) {
    const [, rawL, rawC, rawH, rawAlpha] = oklch
    const light = rawL ?? '0'
    const L = light.endsWith('%') ? Number.parseFloat(light) / 100 : Number.parseFloat(light)
    const chroma = rawC ?? '0'
    const C = chroma.endsWith('%')
      ? (Number.parseFloat(chroma) / 100) * 0.4
      : Number.parseFloat(chroma)
    const H = Number.parseFloat(rawH ?? '0')
    const alpha =
      rawAlpha === undefined || rawAlpha === ''
        ? 1
        : rawAlpha.endsWith('%')
          ? Number.parseFloat(rawAlpha) / 100
          : Number.parseFloat(rawAlpha)
    return { ...oklchToRgba(L, C, H), a: alpha }
  }
  const rgba = trimmed.match(/^rgba?\(([^)]+)\)$/i)
  if (rgba) {
    const parts = (rgba[1] ?? '').split(/[,/]/).map((part) => part.trim())
    const [r, g, b, a] = parts
    if (!r || !g || !b) return null
    return {
      r: Number.parseFloat(r),
      g: Number.parseFloat(g),
      b: Number.parseFloat(b),
      a: a === undefined ? 1 : Number.parseFloat(a),
    }
  }
  return null
}

/** WCAG 2.1 §1.4.3 relative luminance (sRGB, D65). */
export function luminance({ r, g, b }: Rgba): number {
  const channel = (value: number) => {
    const scaled = value / 255
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/** Flattens a translucent colour onto the surface behind it. */
export function composite(color: Rgba, behind: Rgba): Rgba {
  if (color.a >= 1) return color
  return {
    r: color.r * color.a + behind.r * (1 - color.a),
    g: color.g * color.a + behind.g * (1 - color.a),
    b: color.b * color.a + behind.b * (1 - color.a),
    a: 1,
  }
}

/** Contrast ratio between a (possibly translucent) foreground and its background. */
export function contrast(foreground: Rgba, background: Rgba): number {
  const solid = composite(foreground, background)
  const values = [luminance(solid), luminance(background)]
  const high = Math.max(...values)
  const low = Math.min(...values)
  return (high + 0.05) / (low + 0.05)
}

/** Parses `--name: value;` declarations out of a declaration block body. */
export function parseDeclarations(block: string): Record<string, string> {
  return Object.fromEntries(
    Array.from(block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi), (match) => [
      match[1] ?? '',
      (match[2] ?? '').trim(),
    ]),
  )
}

/**
 * Splits the generated token stylesheet into its light and dark declaration maps.
 * The selectors are fixed by scripts/generate_tokens.mjs.
 */
export function tokenBlocks(tokensCss: string): {
  light: Record<string, string>
  dark: Record<string, string>
} {
  const lightBlock =
    tokensCss.match(/:root(?:,\s*:root\[data-theme=["']light["']\])?\s*\{([^}]*)\}/)?.[1] ?? ''
  const darkBlock = tokensCss.match(/:root\[data-theme=["']dark["']\]\s*\{([^}]*)\}/)?.[1] ?? ''
  return { light: parseDeclarations(lightBlock), dark: parseDeclarations(darkBlock) }
}

/** Follows `var(--as-*)` references against one theme's token map, then parses the colour. */
export function resolveToken(value: string, theme: Record<string, string>, seen = 0): Rgba {
  const variable = value.match(/^var\(\s*(--[a-z0-9-]+)/i)
  if (variable) {
    if (seen > 5) throw new Error(`var chain too deep at ${value}`)
    const name = variable[1] ?? ''
    const next = theme[name]
    if (!next) throw new Error(`unresolved token ${name}`)
    return resolveToken(next, theme, seen + 1)
  }
  const parsed = parseColor(value)
  if (!parsed) throw new Error(`cannot parse colour: ${value}`)
  return parsed
}
