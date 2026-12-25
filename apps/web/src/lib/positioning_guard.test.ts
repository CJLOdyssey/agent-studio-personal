/**
 * Positioning and entrance offsets are a scale, not free numbers.
 *
 * Outside practice (WCAG 2.2 SC 2.5.8 target size, Apple HIG 44pt, Material 48dp,
 * Ant Design / AtlasKit overlay spacing) is: offsets come from the spacing scale,
 * a negative offset is written as `calc(-1 * var(--as-space-N))` so the scale
 * stays the single source of truth, and a hit-area expansion is declared once as
 * a token instead of being repeated as `inset: -6px` in every close button.
 *
 * This guard fails when:
 *   - an offset property carries a raw pixel value;
 *   - a transform translation carries a raw pixel value;
 *   - a negative offset is written as a bare literal;
 *   - the tap-expand ladder is missing, duplicated or unused;
 *   - a referenced offset token is not declared in the token layer.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const SRC_ROOT = new URL('..', import.meta.url).pathname
const TOKENS = join(SRC_ROOT, '..', '..', '..', 'docs', 'design_tokens.json')

interface Tokens {
  spacing: Record<string, string>
  layout: { tap_expand?: Record<string, string> }
}

const tokens = JSON.parse(readFileSync(TOKENS, 'utf8')) as Tokens
const SPACING = Object.keys(tokens.spacing)
const TAP_EXPAND = tokens.layout.tap_expand ?? {}

const OFFSET_PROPERTY = /^[ \t]*(top|right|bottom|left|inset|inset-[a-z]+)\s*:\s*([^;]+);/gm
const TRANSFORM_PROPERTY = /^[ \t]*transform\s*:\s*([^;]+);/gm
const TOKEN_REF = /var\(--as-([a-z0-9-]+)/g

function cssFiles(root: string): { file: string; css: string }[] {
  const out: { file: string; css: string }[] = []
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full, `${prefix}${entry.name}/`)
      else if (entry.name.endsWith('.css')) {
        out.push({ file: `${prefix}${entry.name}`, css: readFileSync(full, 'utf8') })
      }
    }
  }
  walk(root, '')
  return out
}

const cssSources = cssFiles(SRC_ROOT)

describe('offsets come from the scale', () => {
  it('never writes a raw pixel offset', () => {
    const offenders: string[] = []
    for (const { file, css } of cssSources) {
      for (const match of css.matchAll(OFFSET_PROPERTY)) {
        const value = match[2] ?? ''
        if (/\d+px/.test(value)) offenders.push(`${file} ${match[1]}: ${value.trim()}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('never writes a raw pixel translation', () => {
    const offenders: string[] = []
    for (const { file, css } of cssSources) {
      for (const match of css.matchAll(TRANSFORM_PROPERTY)) {
        const value = match[1] ?? ''
        if (/\d+px/.test(value)) offenders.push(`${file} transform: ${value.trim()}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('writes negative offsets through the scale, not as bare literals', () => {
    const offenders: string[] = []
    for (const { file, css } of cssSources) {
      for (const match of css.matchAll(OFFSET_PROPERTY)) {
        const value = (match[2] ?? '').trim()
        if (/(^|[\s(,])-\d/.test(value) && !value.includes('calc(-1 * var(--as-')) {
          offenders.push(`${file} ${match[1]}: ${value}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('declares every offset token it references', () => {
    const declared = new Set(SPACING.map((key) => `space-${key}`))
    for (const key of Object.keys(TAP_EXPAND)) declared.add(`tap-expand-${key}`)
    const missing = new Set<string>()
    for (const { file, css } of cssSources) {
      for (const match of css.matchAll(TOKEN_REF)) {
        const name = match[1] ?? ''
        if (!name.startsWith('space-') && !name.startsWith('tap-expand-')) continue
        if (!declared.has(name)) missing.add(`${file}: --as-${name}`)
      }
    }
    expect([...missing]).toEqual([])
  })
})

describe('hit-area expansion is a declared ladder', () => {
  it('declares one to three tap-expand steps', () => {
    const steps = Object.values(TAP_EXPAND)
    expect(steps.length).toBeGreaterThan(0)
    expect(steps.length).toBeLessThanOrEqual(3)
    for (const value of steps) expect(value).toMatch(/^\d+px$/)
  })

  it('keeps the ladder ascending so intent stays readable', () => {
    const values = Object.values(TAP_EXPAND).map((value) => Number.parseInt(value, 10))
    expect(values).toEqual([...values].sort((a, b) => a - b))
    expect(new Set(values).size).toBe(values.length)
  })

  it('keeps every step in use, so none is dead weight', () => {
    const used = new Set<string>()
    for (const { css } of cssSources) {
      for (const match of css.matchAll(/var\(--as-tap-expand-([a-z0-9]+)\)/g))
        used.add(match[1] ?? '')
    }
    expect(Object.keys(TAP_EXPAND).sort()).toEqual([...used].sort())
  })
})
