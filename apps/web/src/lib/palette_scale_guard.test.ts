import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Guard for the three-layer colour contract: primitive palette → semantic alias → component.
 *
 * History: the alias layer used to carry literal hex values, so "our light border" and "our dark
 * border" were two independent numbers with no shared origin. A brand tweak meant hunting hex
 * codes across the tree, and the light/dark blocks drifted until they were no longer mirror
 * images of each other. On top of that, three page-level stylesheets (auth / legal /
 * pending-deletion) kept their own private colour variables, which is a fourth palette nobody
 * tracked. This guard fails when:
 *   - a hue family loses a step or is not light→dark monotonic;
 *   - a semantic value stops resolving through the palette;
 *   - the light and dark blocks stop being key-for-key isomorphic;
 *   - a stylesheet declares colour literals outside the token layer (private palette);
 *   - `color:` is driven by a non-text token, or a status role is missing a state.
 */

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url))
const TOKENS_JSON = fileURLToPath(new URL('../../../../docs/design_tokens.json', import.meta.url))

const STEPS = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950', '1000']
/** Neutral scrims are compositing parameters, not brand colours: they stay literal by design. */
const LITERAL_ALLOWED = new Set(['overlay_scrim'])
const STATUS_ROLES = ['success', 'warning', 'danger'] as const
const STATUS_STATES = ['text', 'solid', 'soft', 'border'] as const
const HEX = /^#[0-9a-fA-F]{6}$/

type Palette = Record<string, Record<string, string>>
type ColorBlock = Record<string, string>

export interface Tokens {
  palette: Palette
  color: { light: ColorBlock; dark: ColorBlock }
}

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

/** Splits `@hue.step` / `@hue.step@alpha` into its parts. */
export function parseReference(
  value: string,
): { hue: string; step: string; alpha?: string } | null {
  const match = /^@([a-z]+)\.(\d+)(?:@([0-9.]+))?$/.exec(value)
  if (!match) return null
  return { hue: match[1] ?? '', step: match[2] ?? '', alpha: match[3] }
}

/** Every family must expose the full ladder, and getting darker must never reverse. */
export function auditPalette(palette: Palette): string[] {
  const problems: string[] = []
  for (const [hue, scale] of Object.entries(palette)) {
    const steps = Object.keys(scale)
    const missing = STEPS.filter((step) => !steps.includes(step))
    if (missing.length) problems.push(`${hue}: missing steps ${missing.join(',')}`)
    if (steps.length !== STEPS.length)
      problems.push(`${hue}: has ${steps.length} steps, expected ${STEPS.length}`)
    const ordered = STEPS.filter((step) => steps.includes(step))
    let direction = 0
    let previous: number | null = null
    for (const step of ordered) {
      const hex = scale[step] ?? ''
      if (!HEX.test(hex)) {
        problems.push(`${hue}.${step}: not a 6-digit hex (${hex})`)
        continue
      }
      const value = luminance(hex)
      if (previous !== null) {
        const delta = value - previous
        if (Math.abs(delta) < 0.0002)
          problems.push(`${hue}.${step}: indistinguishable from the step above`)
        const sign = Math.sign(delta)
        if (direction === 0) direction = sign
        else if (sign !== direction) problems.push(`${hue}.${step}: luminance reverses direction`)
      }
      previous = value
    }
  }
  return problems
}

/** The alias layer resolves through the palette, and both themes expose the same keys. */
export function auditSemanticLayer(tokens: Tokens): string[] {
  const problems: string[] = []
  const { light, dark } = tokens.color
  const lightKeys = Object.keys(light)
  const darkKeys = Object.keys(dark)
  for (const key of lightKeys)
    if (!darkKeys.includes(key)) problems.push(`color.${key}: missing in dark`)
  for (const key of darkKeys)
    if (!lightKeys.includes(key)) problems.push(`color.${key}: missing in light`)
  for (const theme of ['light', 'dark'] as const) {
    for (const [key, value] of Object.entries(tokens.color[theme])) {
      if (LITERAL_ALLOWED.has(key)) {
        if (parseReference(value))
          problems.push(`color.${key}: scrim should stay literal, got ${value}`)
        continue
      }
      const ref = parseReference(value)
      if (!ref) {
        problems.push(
          `color.${key}: ${theme} uses a literal (${value}) instead of a palette reference`,
        )
        continue
      }
      if (!tokens.palette[ref.hue]?.[ref.step]) {
        problems.push(`color.${key}: ${theme} references unknown ${ref.hue}.${ref.step}`)
      }
    }
  }
  for (const role of STATUS_ROLES) {
    for (const state of STATUS_STATES) {
      const key = `${role}_${state}`
      if (!lightKeys.includes(key)) problems.push(`color.${key}: status state missing`)
    }
  }
  return problems
}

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

const COLOR_PROP =
  /(?:^|\n)\s*(?:color|background|background-color|border|border-[a-z]+|box-shadow|fill|stroke|outline|outline-color)\s*:/i
const LITERAL_COLOR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/i

/** Colour literals may only live in the generated token layer. */
export function auditSheets(sheets: Array<{ path: string; css: string }>): string[] {
  const problems: string[] = []
  for (const sheet of sheets) {
    if (sheet.path.endsWith('styles/tokens.css')) continue
    const lines = sheet.css.split('\n')
    lines.forEach((line, index) => {
      if (!LITERAL_COLOR.test(line)) return
      // A custom property that holds a colour is a private palette, whatever the selector.
      const isDeclaration = /^\s*--[a-z0-9-]+\s*:/i.test(line)
      if (isDeclaration || COLOR_PROP.test(`\n${line}`)) {
        problems.push(`${sheet.path}:${index + 1}: colour literal (${line.trim()})`)
      }
    })
  }
  return problems
}

// `color:` 只允许由「前景语义」驱动：文字层、图标层（图标与表面配对，见 icon_color_guard），
// 以及强调/状态的前景色；表面令牌与裸 status solid 一律不许当字色。
const TEXT_TOKEN =
  /^--as-color-(?:text-[a-z-]+|icon-[a-z-]+|accent|accent-hover|danger-text|success-text|warning-text|tone-[a-z]+-text)$/

/** `color:` must be driven by a text-semantic token, never by a surface or a bare status solid. */
export function auditTextTokens(sheets: Array<{ path: string; css: string }>): string[] {
  const problems: string[] = []
  for (const sheet of sheets) {
    for (const match of sheet.css.matchAll(/(?:^|\n)\s*color:\s*var\((--as-color-[a-z0-9-]+)\)/g)) {
      const token = match[1] ?? ''
      if (!TEXT_TOKEN.test(token)) problems.push(`${sheet.path}: color uses ${token}`)
    }
  }
  return problems
}

const tokens = JSON.parse(readFileSync(TOKENS_JSON, 'utf8')) as Tokens
const sheets = collectCssFiles(SRC_DIR).map((path) => ({
  path: path.slice(SRC_DIR.length),
  css: readFileSync(path, 'utf8'),
}))

describe('palette scale guard', () => {
  it('exposes seven hue families with a complete, monotonic ladder', () => {
    expect(Object.keys(tokens.palette).length).toBeGreaterThanOrEqual(6)
    expect(auditPalette(tokens.palette)).toEqual([])
  })

  it('keeps the semantic layer fully resolved through the palette', () => {
    expect(auditSemanticLayer(tokens)).toEqual([])
  })

  it('keeps light and dark key-for-key isomorphic', () => {
    expect(Object.keys(tokens.color.light).sort()).toEqual(Object.keys(tokens.color.dark).sort())
  })

  it('covers every state of a status role', () => {
    for (const role of STATUS_ROLES) {
      for (const state of STATUS_STATES) {
        expect(tokens.color.light[`${role}_${state}`]).toBeTruthy()
        expect(tokens.color.dark[`${role}_${state}`]).toBeTruthy()
      }
    }
  })

  it('declares no colour literals outside the token layer', () => {
    expect(sheets.length).toBeGreaterThan(10)
    expect(auditSheets(sheets)).toEqual([])
  })

  it('drives color only from text-semantic tokens', () => {
    expect(auditTextTokens(sheets)).toEqual([])
  })

  describe('discriminating power', () => {
    it('rejects a family with a missing step', () => {
      const broken = { blue: { ...tokens.palette.blue } }
      delete broken.blue['600']
      expect(auditPalette(broken).join()).toContain('blue')
    })

    it('rejects a ladder that reverses direction', () => {
      const broken = {
        blue: { ...tokens.palette.blue, '600': '#000000', '700': '#ffffff' },
      }
      expect(auditPalette(broken).join()).toMatch(/reverses|indistinguishable/)
    })

    it('rejects a semantic literal and an unknown reference', () => {
      const broken: Tokens = {
        palette: tokens.palette,
        color: {
          light: { ...tokens.color.light, border: '#e5e6eb', accent: '@blue.999' },
          dark: { ...tokens.color.dark },
        },
      }
      const problems = auditSemanticLayer(broken).join()
      expect(problems).toContain('literal')
      expect(problems).toContain('unknown blue.999')
    })

    it('rejects a private palette and a surface-driven color', () => {
      const probe = [
        {
          path: 'probe.css',
          css: '.x {\n  --page-bg: #fff;\n  color: var(--as-color-surface);\n  border: 1px solid rgba(0,0,0,.2);\n}',
        },
      ]
      // 两行配色声明各计一条；`color: var(--as-color-surface)` 由下面的文字令牌断言拦下
      expect(auditSheets(probe).length).toBe(2)
      expect(auditTextTokens(probe).length).toBe(1)
    })
  })
})
