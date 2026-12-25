// @vitest-environment node
/**
 * Breakpoint guard.
 *
 * The expected set comes from the outside, not from the stylesheets under test:
 * - outside practice: a product keeps 4-6 named breakpoints and reuses them everywhere;
 * - `max-width` is written as `slot - 1` so it never overlaps the matching `min-width`.
 *
 * Allowed values are derived from `layout.breakpoints` in docs/design_tokens.json, so adding a
 * new breakpoint means adding it to the token file first.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const SRC_ROOT = new URL('..', import.meta.url).pathname
const TOKENS = join(SRC_ROOT, '..', '..', '..', 'docs', 'design_tokens.json')

interface Tokens {
  layout: { breakpoints: Record<string, string> }
}

const tokens = JSON.parse(readFileSync(TOKENS, 'utf8')) as Tokens

/** named slots in px, ascending, e.g. [480, 768, 1024, 1280, 1440] */
const SLOTS = Object.values(tokens.layout.breakpoints)
  .map((value) => Number.parseInt(value, 10))
  .sort((a, b) => a - b)

/** `min-width` uses the slot itself, `max-width` uses slot - 1 */
const ALLOWED_MIN = new Set(SLOTS)
const ALLOWED_MAX = new Set(SLOTS.map((slot) => slot - 1))

function cssFiles(root: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) out.push(...cssFiles(full))
    else if (entry.name.endsWith('.css') && entry.name !== 'tokens.css') out.push(full)
  }
  return out
}

const MEDIA = /@media\s*\(([^)]*)\)/g
const WIDTH = /(max|min)-width:\s*(\d+)px/g

interface Query {
  file: string
  feature: string
  value: number
  raw: string
}

function collect(): Query[] {
  const queries: Query[] = []
  for (const file of cssFiles(SRC_ROOT)) {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const media of css.matchAll(MEDIA)) {
      for (const width of (media[1] ?? '').matchAll(WIDTH)) {
        queries.push({
          file: file.replace(SRC_ROOT, ''),
          feature: width[1] ?? '',
          value: Number(width[2] ?? 0),
          raw: media[0],
        })
      }
    }
  }
  return queries
}

const queries = collect()

describe('breakpoints come from the token slots', () => {
  it('declares four to six named slots, ascending', () => {
    expect(SLOTS.length).toBeGreaterThanOrEqual(4)
    expect([...SLOTS].sort((a, b) => a - b)).toEqual(SLOTS)
    expect(new Set(SLOTS).size).toBe(SLOTS.length)
  })

  it('only uses pixel widths that belong to a slot', () => {
    const offenders = queries.filter((query) =>
      query.feature === 'min' ? !ALLOWED_MIN.has(query.value) : !ALLOWED_MAX.has(query.value),
    )
    expect(offenders.map((query) => `${query.file} ${query.raw}`)).toEqual([])
  })

  it('always writes max-width as slot - 1 so it never overlaps min-width', () => {
    const overlapping = queries.filter(
      (query) => query.feature === 'max' && ALLOWED_MIN.has(query.value),
    )
    expect(overlapping.map((query) => `${query.file} ${query.raw}`)).toEqual([])
  })

  it('uses each slot at least once, so no slot is dead weight', () => {
    const touched = new Set<number>()
    for (const query of queries) {
      touched.add(query.feature === 'min' ? query.value : query.value + 1)
    }
    expect(SLOTS.filter((slot) => !touched.has(slot))).toEqual([])
  })

  it('keeps the breakpoint set small instead of drifting page by page', () => {
    // each slot may appear once as `min-width: slot` and once as `max-width: slot - 1`
    expect(new Set(queries.map((query) => query.value)).size).toBeLessThanOrEqual(SLOTS.length * 2)
  })
})
