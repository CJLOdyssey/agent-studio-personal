// @vitest-environment node
/**
 * Typography scale guard.
 *
 * Two kinds of drift this freezes:
 *
 * 1. Scale. The scale shipped with duplicate rungs — `xs: 11px` next to `sm: 12px`, and
 *    `base: 13px` next to `md: 14px` — so "which rung is body text?" had two answers and body
 *    text never reached the 14px mainstream baseline. It also shipped 98 literal
 *    `font-size: …px` declarations across 20 distinct values, including half pixels
 *    (11.5 / 12.5 / 13.5 / 14.5 / 15.5) that land on different device pixels per DPR.
 *
 * 2. Families. `--as-font-sans` led with 'Geist', but the repo ships no @font-face and no font
 *    file, and the CSP is `font-src 'self' data:` — the first entry could never resolve, so the
 *    declaration and the rendering disagreed. A custom family must now be self-hosted to pass.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseDeclarations } from './color_contrast'

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url))
const tokensCss = readFileSync(`${SRC_DIR}/styles/tokens.css`, 'utf8')

/** Mainland-Chinese product baseline: 14px body, 12px floor (Arco Design style guideline). */
const BODY_SIZE = 14
const MIN_SIZE = 12

const SCALE = ['sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl'] as const

/** Fonts we never ship: they are installed by the OS, so no @font-face is expected. */
const SYSTEM_FAMILIES = new Set([
  '-apple-system',
  'BlinkMacSystemFont',
  'Segoe UI',
  'PingFang SC',
  'Microsoft YaHei',
  'Noto Sans SC',
  'Hiragino Sans GB',
  'Helvetica Neue',
  'Arial',
  'system-ui',
  'sans-serif',
  'serif',
  'monospace',
  'ui-monospace',
  'SFMono-Regular',
  'Menlo',
  'Consolas',
  'ui-sans-serif',
  'inherit',
])

function collectCssFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = `${dir}/${entry}`
    if (statSync(full).isDirectory()) {
      files.push(...collectCssFiles(full))
      continue
    }
    if (entry.endsWith('.css')) files.push(full)
  }
  return files
}

const sheets = collectCssFiles(SRC_DIR)
  .filter((path) => !path.endsWith('styles/tokens.css'))
  .map((path) => ({ path: path.slice(SRC_DIR.length), css: readFileSync(path, 'utf8') }))

/** Literal pixel font sizes, ignoring the token layer (which is where literals belong). */
export function literalFontSizes(css: string): string[] {
  return Array.from(css.matchAll(/font-size:\s*([0-9.]+px)/g), (match) => match[1] ?? '')
}

/** Every `--as-font-size-*` rung the stylesheets consume. */
export function referencedScaleRungs(css: string): string[] {
  return Array.from(
    new Set(
      Array.from(css.matchAll(/var\(\s*--as-font-size-([a-z0-9-]+)/g), (match) => match[1] ?? ''),
    ),
  )
}

/** Splits a font stack into family names, dropping the generic keyword. */
function fontFamilies(stack: string): string[] {
  return stack
    .split(',')
    .map((part) => part.trim().replace(/^['"]|['"]$/g, ''))
    .filter((part) => part.length > 0)
}

/** Families declared through @font-face anywhere in the app source. */
function declaredFontFaces(): Set<string> {
  const names = new Set<string>()
  for (const sheet of sheets) {
    for (const match of sheet.css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
      const family = (match[1] ?? '').match(/font-family:\s*['"]?([^;'"]+)/i)?.[1]?.trim()
      if (family) names.add(family)
    }
  }
  return names
}

/** Families in the stack that neither the OS nor a shipped @font-face can resolve. */
export function unresolvableFamilies(stack: string, faces: Set<string>): string[] {
  return fontFamilies(stack).filter((family) => !SYSTEM_FAMILIES.has(family) && !faces.has(family))
}

const rootBlock = tokensCss.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
const root = parseDeclarations(rootBlock)

describe('type scale', () => {
  it('defines exactly the documented rungs, with no duplicate value', () => {
    const declared = Object.keys(root)
      .filter((key) => key.startsWith('--as-font-size-'))
      .map((key) => key.replace('--as-font-size-', ''))
    expect(declared.sort()).toEqual([...SCALE].sort())
    const values = SCALE.map((rung) => Number.parseFloat(root[`--as-font-size-${rung}`] ?? ''))
    expect(new Set(values).size, `values: ${values.join(', ')}`).toBe(SCALE.length)
  })

  it('starts at 14px body text and never drops below 12px', () => {
    expect(Number.parseFloat(root['--as-font-size-base'] ?? '')).toBe(BODY_SIZE)
    for (const rung of SCALE) {
      const size = Number.parseFloat(root[`--as-font-size-${rung}`] ?? '')
      expect(size, rung).toBeGreaterThanOrEqual(MIN_SIZE)
    }
  })

  it('is monotonic: each rung is larger than the previous one', () => {
    const values = SCALE.map((rung) => Number.parseFloat(root[`--as-font-size-${rung}`] ?? ''))
    for (let index = 1; index < values.length; index += 1) {
      expect(values[index], `${SCALE[index]} vs ${SCALE[index - 1]}`).toBeGreaterThan(
        values[index - 1] ?? 0,
      )
    }
  })

  it('never declares a literal pixel font size outside the token layer', () => {
    const offenders = sheets.flatMap((sheet) =>
      literalFontSizes(sheet.css).map((size) => `${sheet.path}: font-size: ${size}`),
    )
    expect(offenders).toEqual([])
  })

  it('only consumes rungs that exist (relative units like em/% stay allowed)', () => {
    const unknown = sheets.flatMap((sheet) =>
      referencedScaleRungs(sheet.css)
        .filter((rung) => !SCALE.includes(rung as (typeof SCALE)[number]))
        .map((rung) => `${sheet.path}: --as-font-size-${rung}`),
    )
    expect(unknown).toEqual([])
  })

  it('flags a half-pixel literal (probe: guard is not vacuous)', () => {
    expect(literalFontSizes('.x {\n  font-size: 12.5px;\n}')).toEqual(['12.5px'])
    expect(literalFontSizes('.x {\n  font-size: var(--as-font-size-sm);\n}')).toEqual([])
    expect(literalFontSizes('.x {\n  font-size: 0.9em;\n}')).toEqual([])
  })

  it('flags a dropped rung (probe)', () => {
    expect(referencedScaleRungs('.x { font-size: var(--as-font-size-xs); }')).toEqual(['xs'])
    expect(SCALE.includes('xs' as (typeof SCALE)[number])).toBe(false)
  })
})

describe('font families', () => {
  const faces = declaredFontFaces()

  it('ships no stack entry that cannot resolve, for sans and mono alike', () => {
    for (const key of ['--as-font-sans', '--as-font-mono']) {
      const stack = root[key] ?? ''
      expect(stack, key).not.toBe('')
      expect(unresolvableFamilies(stack, faces), `${key}: ${stack}`).toEqual([])
    }
  })

  it('keeps the CJK system fallbacks Chinese copy needs', () => {
    const stack = root['--as-font-sans'] ?? ''
    for (const family of ['PingFang SC', 'Microsoft YaHei']) {
      expect(fontFamilies(stack), family).toContain(family)
    }
  })

  it('flags an unhosted custom family (probe)', () => {
    expect(unresolvableFamilies("'Geist', -apple-system, sans-serif", faces)).toEqual(['Geist'])
    expect(unresolvableFamilies("-apple-system, 'PingFang SC', sans-serif", faces)).toEqual([])
  })

  it('declares @font-face for any custom family that is added later', () => {
    // the assertion that keeps a self-hosted family honest: adding 'Inter' to the stack requires
    // shipping its @font-face block, which this same check enforces.
    const stack = root['--as-font-sans'] ?? ''
    const custom = fontFamilies(stack).filter((family) => !SYSTEM_FAMILIES.has(family))
    const undeclared = custom.filter((family) => !faces.has(family))
    expect(undeclared).toEqual([])
  })
})
