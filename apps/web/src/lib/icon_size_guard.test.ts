// @vitest-environment node
/**
 * Icon size guard.
 *
 * The expected slots come from the outside, not from the component under test:
 * - outside practice: an icon set ships 3-6 size steps and one stroke weight;
 * - here they are declared once in docs/design_tokens.json (`icon.size`, `icon.stroke_width`)
 *   and mirrored by lib/icon_size.ts, so the two cannot drift apart.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { ICON_SIZE, ICON_STROKE } from './icon_size'

const SRC_ROOT = new URL('..', import.meta.url).pathname
const TOKENS = join(SRC_ROOT, '..', '..', '..', 'docs', 'design_tokens.json')

interface Tokens {
  icon: { size: Record<string, number>; stroke_width: number }
}

const tokens = JSON.parse(readFileSync(TOKENS, 'utf8')) as Tokens
const TOKEN_SIZES = Object.values(tokens.icon.size).sort((a, b) => a - b)
const CODE_SIZES = Object.values(ICON_SIZE).sort((a, b) => a - b)

function tsxFiles(root: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) out.push(...tsxFiles(full))
    else if (entry.name.endsWith('.tsx')) out.push(full)
  }
  return out
}

const ICON_TAG = /<Icon\b[^>]*?\/>/g
const LITERAL_SIZE = /\bsize=\{(\d+)\}/g
const SLOT_SIZE = /\bsize=\{ICON_SIZE\.([a-z0-9]+)\}/g
/** same pattern without `g`, safe for boolean checks */
const SLOT_ONLY = /^[\s\S]*\bsize=\{ICON_SIZE\.[a-z0-9]+\}/

const tags = tsxFiles(SRC_ROOT).flatMap((file) => {
  const source = readFileSync(file, 'utf8')
  return [...source.matchAll(ICON_TAG)].map((match) => ({
    file: file.replace(SRC_ROOT, ''),
    tag: match[0],
  }))
})

describe('icon sizes stay on the declared slots', () => {
  it('keeps the code slots identical to the token slots', () => {
    expect(CODE_SIZES).toEqual(TOKEN_SIZES)
    expect(ICON_STROKE).toBe(tokens.icon.stroke_width)
  })

  it('ships between three and six slots, which is what a design system needs', () => {
    expect(CODE_SIZES.length).toBeGreaterThanOrEqual(3)
    expect(CODE_SIZES.length).toBeLessThanOrEqual(6)
  })

  it('never passes a raw pixel size to an icon', () => {
    const offenders = tags.flatMap(({ file, tag }) =>
      [...tag.matchAll(LITERAL_SIZE)].map((match) => `${file} size={${match[1]}}`),
    )
    expect(offenders).toEqual([])
  })

  it('only references existing slots', () => {
    const known = new Set(Object.keys(ICON_SIZE))
    const offenders = tags.flatMap(({ file, tag }) =>
      [...tag.matchAll(SLOT_SIZE)]
        .filter((match) => !known.has(match[1] ?? ''))
        .map((match) => `${file} ICON_SIZE.${match[1] ?? ''}`),
    )
    expect(offenders).toEqual([])
  })

  it('reaches every size through the component default or a slot', () => {
    const withSize = tags.filter(({ tag }) => /size=/.test(tag))
    const literal = withSize.filter(({ tag }) => !SLOT_ONLY.test(tag))
    expect(literal.map(({ file }) => file)).toEqual([])
  })

  it('declares the stroke weight once, in the component', () => {
    const component = readFileSync(join(SRC_ROOT, 'components/ui/icon.tsx'), 'utf8')
    expect(component).toContain('strokeWidth={ICON_STROKE}')
    expect(component).not.toMatch(/strokeWidth="[\d.]+"/)
    expect(component).toContain('size = ICON_SIZE.md')
  })

  it('keeps every slot in use, so none is dead weight', () => {
    const used = new Set(tags.flatMap(({ tag }) => [...tag.matchAll(SLOT_SIZE)].map((m) => m[1])))
    expect(Object.keys(ICON_SIZE).filter((slot) => !used.has(slot))).toEqual([])
  })
})
