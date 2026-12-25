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
import { composite, contrast, type Rgba, resolveToken, tokenBlocks } from './color_contrast'

const SRC_ROOT = new URL('..', import.meta.url).pathname
const AA_NORMAL = 4.5
const AA_LARGE = 3

const tokensCss = readFileSync(join(SRC_ROOT, 'styles/tokens.css'), 'utf8')
const tokens = tokenBlocks(tokensCss)

function shellValues(path: string, theme: 'light' | 'dark'): Record<string, string> {
  const css = readFileSync(join(SRC_ROOT, path), 'utf8')
  const lightBlock = css.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
  // The shells are pure mappings onto the token layer, so the light block holds the whole
  // mapping and the theme switch happens inside the tokens. A shell that still ships its own
  // dark overrides is read on top of the light block.
  const darkBlock =
    theme === 'dark' ? (css.match(/:root\[data-theme=["']dark["']\]\s*\{([^}]*)\}/)?.[1] ?? '') : ''
  const parse = (block: string) =>
    Object.fromEntries(
      Array.from(block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi), (match) => [
        match[1] ?? '',
        (match[2] ?? '').trim(),
      ]),
    )
  return { ...parse(lightBlock), ...parse(darkBlock) }
}

/** Resolves a shell value: local literal, rgba(), or var(--as-*) against the token layer. */
function resolve(value: string, theme: 'light' | 'dark', scope: Record<string, string> = {}): Rgba {
  return resolveToken(value, { ...tokens[theme], ...scope })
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
    const pageBg = resolve(values[PAGE_BG[file] ?? ''] ?? '', theme, values)
    const background = composite(resolve(values[bg] ?? '', theme, values), pageBg)
    const foreground = composite(resolve(values[fg] ?? '', theme, values), background)
    const measured = contrast(foreground, background)
    const floor = large ? AA_LARGE : AA_NORMAL
    expect(
      Math.round(measured * 100) / 100,
      `${theme} ${file} ${fg} on ${bg} (${note}) = ${measured.toFixed(2)}:1, need ${floor}`,
    ).toBeGreaterThanOrEqual(floor)
  })
})
