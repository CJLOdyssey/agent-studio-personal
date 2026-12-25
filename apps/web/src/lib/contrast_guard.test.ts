// @vitest-environment node
/**
 * WCAG 2.1 AA text contrast guard for the standalone shells (auth / legal / pending-deletion).
 *
 * The colours are read from the real stylesheets, but the pass mark does not come from them:
 * WCAG 2.1 §1.4.3 requires 4.5:1 for normal text and 3:1 for large text (>=18.66px bold or
 * >=24px). Everything asserted here is small text, so the floor is 4.5:1.
 *
 * Pairs are resolved through the global token layer, so a dark-theme mapping that points at the
 * wrong semantic token (e.g. light-blue `accent` where a solid `accent-solid` background is needed)
 * fails here instead of shipping.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC_ROOT = new URL('..', import.meta.url).pathname
const AA_NORMAL = 4.5
const AA_LARGE = 3

interface Rgba {
  r: number
  g: number
  b: number
  a: number
}

function parseColor(value: string): Rgba | null {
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

function luminance({ r, g, b }: Rgba): number {
  const channel = (value: number) => {
    const scaled = value / 255
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrast(foreground: Rgba, background: Rgba): number {
  const solid = composite(foreground, background)
  const values = [luminance(solid), luminance(background)]
  const high = Math.max(...values)
  const low = Math.min(...values)
  return (high + 0.05) / (low + 0.05)
}

function composite(color: Rgba, behind: Rgba): Rgba {
  if (color.a >= 1) return color
  return {
    r: color.r * color.a + behind.r * (1 - color.a),
    g: color.g * color.a + behind.g * (1 - color.a),
    b: color.b * color.a + behind.b * (1 - color.a),
    a: 1,
  }
}

const tokensCss = readFileSync(join(SRC_ROOT, 'styles/tokens.css'), 'utf8')

function tokenBlocks(): { light: Record<string, string>; dark: Record<string, string> } {
  const lightBlock =
    tokensCss.match(/:root(?:,\s*:root\[data-theme=["']light["']\])?\s*\{([^}]*)\}/)?.[1] ?? ''
  const darkBlock = tokensCss.match(/:root\[data-theme=["']dark["']\]\s*\{([^}]*)\}/)?.[1] ?? ''
  const collect = (block: string) =>
    Object.fromEntries(
      Array.from(block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi), (match) => [
        match[1] ?? '',
        (match[2] ?? '').trim(),
      ]),
    )
  return { light: collect(lightBlock), dark: collect(darkBlock) }
}

const tokens = tokenBlocks()

function shellValues(path: string, theme: 'light' | 'dark'): Record<string, string> {
  const css = readFileSync(join(SRC_ROOT, path), 'utf8')
  const pattern =
    theme === 'light' ? /:root\s*\{([^}]*)\}/ : /:root\[data-theme=["']dark["']\]\s*\{([^}]*)\}/
  const block = css.match(pattern)?.[1] ?? ''
  return Object.fromEntries(
    Array.from(block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi), (match) => [
      match[1] ?? '',
      (match[2] ?? '').trim(),
    ]),
  )
}

/** Resolves a shell value: local literal, rgba(), or var(--as-*) against the token layer. */
function resolve(value: string, theme: 'light' | 'dark', seen = 0): Rgba {
  const variable = value.match(/^var\(\s*(--[a-z0-9-]+)/i)
  if (variable) {
    if (seen > 5) throw new Error(`var chain too deep at ${value}`)
    const name = variable[1] ?? ''
    const next = tokens[theme][name]
    if (!next) throw new Error(`unresolved token ${name} for ${theme}`)
    return resolve(next, theme, seen + 1)
  }
  const parsed = parseColor(value)
  if (!parsed) throw new Error(`cannot parse colour: ${value}`)
  return parsed
}

interface Pair {
  file: string
  /** variable used as text/foreground */
  fg: string
  /** variable used as the surface behind it */
  bg: string
  large?: boolean
  note: string
}

/** The page surface a translucent soft-coloured block sits on. */
const PAGE_BG: Record<string, string> = {
  'styles/auth.css': '--auth-page-bg',
  'pages/legal_page.module.css': '--legal-page-bg',
  'pages/pending_deletion_page.module.css': '--pending-surface',
}

const PAIRS: Pair[] = [
  // auth shell
  { file: 'styles/auth.css', fg: '--auth-text', bg: '--auth-page-bg', note: '登录页标题/正文' },
  {
    file: 'styles/auth.css',
    fg: '--auth-text-muted',
    bg: '--auth-page-bg',
    note: '登录页次要说明',
  },
  {
    file: 'styles/auth.css',
    fg: '--auth-accent-text',
    bg: '--auth-page-bg',
    note: '登录页强调文字',
  },
  { file: 'styles/auth.css', fg: '--auth-on-solid', bg: '--auth-solid', note: '登录主按钮文字' },
  {
    file: 'styles/auth.css',
    fg: '--auth-danger-text',
    bg: '--auth-danger-surface',
    note: '登录错误提示',
  },
  {
    file: 'styles/auth.css',
    fg: '--auth-placeholder',
    bg: '--auth-input-bg',
    note: '输入框占位文本',
  },
  // legal shell
  {
    file: 'pages/legal_page.module.css',
    fg: '--legal-text',
    bg: '--legal-page-bg',
    note: '协议页标题',
  },
  {
    file: 'pages/legal_page.module.css',
    fg: '--legal-text-muted',
    bg: '--legal-page-bg',
    note: '协议页版本行',
  },
  {
    file: 'pages/legal_page.module.css',
    fg: '--legal-text-body',
    bg: '--legal-page-bg',
    note: '协议页正文',
  },
  {
    file: 'pages/legal_page.module.css',
    fg: '--legal-text-faint',
    bg: '--legal-page-bg',
    note: '协议页脚注',
  },
  {
    file: 'pages/legal_page.module.css',
    fg: '--legal-link',
    bg: '--legal-page-bg',
    note: '协议页链接',
  },
  // pending deletion shell
  {
    file: 'pages/pending_deletion_page.module.css',
    fg: '--pending-text',
    bg: '--pending-surface',
    note: '注销页标题',
  },
  {
    file: 'pages/pending_deletion_page.module.css',
    fg: '--pending-text-body',
    bg: '--pending-surface',
    note: '注销页正文',
  },
  {
    file: 'pages/pending_deletion_page.module.css',
    fg: '--pending-text-faint',
    bg: '--pending-surface-muted',
    note: '注销页摘要标签',
  },
  {
    file: 'pages/pending_deletion_page.module.css',
    fg: '--pending-on-accent',
    bg: '--pending-accent-solid',
    note: '注销页主按钮文字',
  },
  {
    file: 'pages/pending_deletion_page.module.css',
    fg: '--pending-accent',
    bg: '--pending-surface',
    note: '注销页链接',
  },
  {
    file: 'pages/pending_deletion_page.module.css',
    fg: '--pending-danger-text',
    bg: '--pending-surface',
    note: '注销页错误文字',
  },
  {
    file: 'pages/pending_deletion_page.module.css',
    fg: '--pending-warning-text',
    bg: '--pending-warning-surface',
    note: '注销页冷静期提示',
  },
]

describe.each(['light', 'dark'] as const)('%s theme meets WCAG AA', (theme) => {
  it.each(PAIRS)('$file $fg on $bg ($note)', ({ file, fg, bg, large, note }) => {
    const values = shellValues(file, theme)
    expect(values[fg], `${file} ${fg}`).toBeDefined()
    expect(values[bg], `${file} ${bg}`).toBeDefined()
    // a soft surface is usually rgba(); flatten it onto the page surface before measuring,
    // otherwise the raw rgb of a 14%-alpha colour is used as if it were opaque
    const pageBg = resolve(values[PAGE_BG[file] ?? ''] ?? '', theme)
    const background = composite(resolve(values[bg] ?? '', theme), pageBg)
    const foreground = composite(resolve(values[fg] ?? '', theme), background)
    const measured = contrast(foreground, background)
    const floor = large ? AA_LARGE : AA_NORMAL
    expect(
      Math.round(measured * 100) / 100,
      `${theme} ${file} ${fg} on ${bg} (${note}) = ${measured.toFixed(2)}:1, need ${floor}`,
    ).toBeGreaterThanOrEqual(floor)
  })
})
