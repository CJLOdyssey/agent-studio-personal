// @vitest-environment node
/**
 * Spacing and radius guard.
 *
 * The expected rules come from the outside, not from the stylesheets under test:
 * - spacing follows a 4pt grid (plus 2px and 1px hairlines), which is the common product scale;
 * - radius uses a small ladder, so controls stay flatter than cards and cards flatter than modals;
 * - component CSS consumes tokens only, no free pixel values.
 *
 * Fluid boundaries are viewport functions, not spacing steps, so they live as `--as-fluid-*`
 * tokens in docs/design_tokens.json. Component CSS therefore has zero pixel exemptions.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const SRC_ROOT = new URL('..', import.meta.url).pathname
const TOKENS = join(SRC_ROOT, '..', '..', '..', 'docs', 'design_tokens.json')

interface Tokens {
  spacing: Record<string, string>
  radius: Record<string, string>
  layout: { fluid?: Record<string, string> }
}

const tokens = JSON.parse(readFileSync(TOKENS, 'utf8')) as Tokens
const SPACING = Object.entries(tokens.spacing)
const RADIUS = Object.entries(tokens.radius)

/** 4pt grid plus Tailwind's half steps (2/6px) and a 1px hairline. Expected from outside. */
const EXPECTED_STEPS = [1, 2, 4, 6, 8, 12, 16, 20, 24, 28, 32, 36, 40, 48, 56, 64]

function files(root: string, extension: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) out.push(...files(full, extension))
    else if (entry.name.endsWith(extension) && entry.name !== 'tokens.css') out.push(full)
  }
  return out
}

const cssFiles = files(SRC_ROOT, '.css')
const cssSources = cssFiles.map((file) => ({
  file: file.replace(SRC_ROOT, ''),
  css: readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''),
}))
const tsxSources = files(SRC_ROOT, '.tsx').map((file) => ({
  file: file.replace(SRC_ROOT, ''),
  css: readFileSync(file, 'utf8'),
}))

const SPACING_PROPERTY = /(?:^|[;{]\s*)(padding|margin|gap)(?:-[a-z]+)?\s*:\s*([^;{}]+)/g
const RADIUS_PROPERTY = /(?:^|[;{]\s*)border-radius\s*:\s*([^;{}]+)/g
const PIXEL = /(?:^|[^\w.-])(\d+(?:\.\d+)?)px/g

function pixelLiterals(value: string): string[] {
  return [...value.matchAll(PIXEL)].map((match) => `${match[1]}px`)
}

describe('spacing scale is a 4pt grid', () => {
  it('matches the outside scale exactly', () => {
    const actual = SPACING.map(([, value]) => Number.parseInt(value, 10)).sort((a, b) => a - b)
    expect(actual).toEqual(EXPECTED_STEPS)
  })

  it('never declares the same step twice', () => {
    const values = SPACING.map(([, value]) => value)
    expect(new Set(values).size).toBe(values.length)
  })

  it('keeps the scale small enough to stay predictable', () => {
    expect(SPACING.length).toBeLessThanOrEqual(20)
  })
})

describe('component CSS consumes spacing and radius tokens only', () => {
  it('never writes a raw pixel padding, margin or gap', () => {
    const offenders: string[] = []
    for (const { file, css } of cssSources) {
      for (const match of css.matchAll(SPACING_PROPERTY)) {
        const value = match[2] ?? ''
        if (pixelLiterals(value).length > 0) offenders.push(`${file} ${match[1]}: ${value.trim()}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('declares every fluid boundary as a token instead of inline clamp()', () => {
    const inline: string[] = []
    for (const { file, css } of cssSources) {
      for (const match of css.matchAll(SPACING_PROPERTY)) {
        const value = match[2] ?? ''
        const isFluid = /clamp\(|min\(|max\(/.test(value)
        const isSafeArea = value.includes('env(safe-area-inset')
        if (isFluid && !isSafeArea) inline.push(`${file} ${match[1]}: ${value.trim()}`)
        if (/clamp\(/.test(value) && isSafeArea) inline.push(`${file} ${match[1]}: ${value.trim()}`)
      }
    }
    expect(inline).toEqual([])
    const fluid = Object.entries(tokens.layout.fluid ?? {})
    expect(fluid.length).toBeGreaterThan(0)
    for (const [, value] of fluid) expect(String(value)).toContain('clamp(')
  })

  it('never writes a raw pixel border-radius', () => {
    const offenders: string[] = []
    for (const { file, css } of cssSources) {
      for (const match of css.matchAll(RADIUS_PROPERTY)) {
        if (pixelLiterals(match[1] ?? '').length > 0) {
          offenders.push(`${file} ${match[0].trim()}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('only uses radius steps from the ladder, plus the used circular forms', () => {
    const allowed = new Set(Object.keys(tokens.radius))
    const values = RADIUS.map(([, value]) => value)
    expect(values).toEqual(['4px', '8px', '10px', '12px', '16px', '20px', '9999px'])
    expect(allowed.has('full')).toBe(true)

    const offenders: string[] = []
    for (const { file, css } of cssSources) {
      for (const match of css.matchAll(RADIUS_PROPERTY)) {
        const value = (match[1] ?? '').trim()
        if (value === '0' || value === 'inherit' || value === '50%') continue
        for (const part of value.split(/\s+/)) {
          if (part === '0') continue
          expect(
            /^var\(--as-radius-[a-z0-9]+\)$/.test(part),
            `${file} border-radius part "${part}" must be a radius token`,
          ).toBe(true)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('defines every spacing token it references', () => {
    const defined = new Set(SPACING.map(([key]) => `--as-space-${key}`))
    const offenders: string[] = []
    for (const { file, css } of [...cssSources, ...tsxSources]) {
      for (const match of css.matchAll(/var\((--as-space-[a-z0-9]+)/g)) {
        const name = match[1] ?? ''
        if (!defined.has(name)) offenders.push(`${file} ${name}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('keeps every spacing step in use, so none is dead weight', () => {
    const used = new Set<string>()
    for (const { css } of [...cssSources, ...tsxSources]) {
      for (const match of css.matchAll(/var\((--as-space-[a-z0-9]+)/g)) used.add(match[1] ?? '')
    }
    const unused = SPACING.map(([key]) => `--as-space-${key}`).filter((name) => !used.has(name))
    expect(unused).toEqual([])
  })
})
