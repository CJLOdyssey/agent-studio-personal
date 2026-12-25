// @vitest-environment node
/**
 * WCAG 2.1 AA guard for the GLOBAL text palette (`--as-color-text-*` x `--as-color-surface*`).
 *
 * History: the earlier guard only measured the three hand-tokenised shells (auth / legal /
 * pending-deletion) through their page-level variables. The palette every other page uses —
 * text-primary/secondary/muted on surface / sidebar / raised / card / hover / pressed — was
 * never measured, so `warning-text` (#b45309) sat at 4.03:1 on `surface-pressed` while the suite
 * stayed green. This guard measures the token layer itself, for both themes.
 *
 * Floor: 4.5:1 (WCAG 2.1 §1.4.3, text below 18.66px bold / 24px). Disabled text is exempt per
 * that criterion, so it is only asserted to be *weaker* than the readable tiers — which is what
 * keeps "disabled" from being repainted into a readable grey by accident.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { composite, contrast, resolveToken, tokenBlocks, type Rgba } from './color_contrast'

const SRC_ROOT = new URL('..', import.meta.url).pathname
const AA_NORMAL = 4.5
const tokens = tokenBlocks(readFileSync(join(SRC_ROOT, 'styles/tokens.css'), 'utf8'))

/** Surfaces that carry text in the shipped layouts (page, sidebar, cards, menus, list rows). */
const SURFACES = [
  'surface',
  'surface-sidebar',
  'surface-raised',
  'surface-elevated',
  'surface-card',
  'surface-hover',
  'surface-pressed',
] as const

/** Readable text tiers, in decreasing strength. All must clear AA on every surface above. */
const READABLE_TIERS = ['text-primary', 'text-secondary', 'text-muted'] as const

function colour(name: string, theme: 'light' | 'dark'): Rgba {
  const raw = tokens[theme][`--as-color-${name}`]
  if (!raw) throw new Error(`missing token --as-color-${name} for ${theme}`)
  return resolveToken(raw, tokens[theme])
}

/** Foreground flattened onto background, then measured — soft/tinted surfaces are rgba in dark. */
function measure(fg: string, bg: string, theme: 'light' | 'dark'): number {
  // A soft surface (banner, chip) is translucent in dark mode: flatten it onto the page first,
  // otherwise the raw 14%-alpha rgb is used as if it were an opaque background and the measured
  // ratio is meaningless (danger-text read as 1.35:1 instead of a real pass).
  const background = composite(colour(bg, theme), colour('surface', theme))
  return contrast(composite(colour(fg, theme), background), background)
}

function expectAA(fg: string, bg: string, theme: 'light' | 'dark', note: string) {
  const measured = measure(fg, bg, theme)
  expect(
    Math.round(measured * 100) / 100,
    `${theme} ${fg} on ${bg} (${note}) = ${measured.toFixed(2)}:1, need ${AA_NORMAL}`,
  ).toBeGreaterThanOrEqual(AA_NORMAL)
}

describe.each(['light', 'dark'] as const)('%s palette definition', (theme) => {
  it('defines the text tiers the components reference', () => {
    for (const name of [...READABLE_TIERS, 'text-placeholder', 'text-disabled', 'text-on-accent']) {
      expect(tokens[theme][`--as-color-${name}`], `${theme} ${name}`).toBeDefined()
    }
  })

  it('keeps one semantic per value: no two text tiers share a colour', () => {
    // muted and tertiary were byte-identical in light mode, so a "four tier" scale rendered as
    // three and components picked between two names at random.
    const tiers = [...READABLE_TIERS, 'text-placeholder', 'text-disabled']
    const values = tiers.map((name) => tokens[theme][`--as-color-${name}`])
    expect(new Set(values).size, `${theme} tiers: ${values.join(', ')}`).toBe(tiers.length)
  })

  it('keeps the readable tiers monotonic: primary darker/stronger than muted', () => {
    const onSurface = READABLE_TIERS.map((fg) => measure(fg, 'surface', theme))
    // primary on surface must be the strongest, muted the weakest — a repaint that inverts the
    // hierarchy (e.g. muted brighter than secondary) fails here.
    expect(onSurface[0]).toBeGreaterThan(onSurface[1] ?? 0)
    expect(onSurface[1]).toBeGreaterThan(onSurface[2] ?? 0)
  })

  it('keeps disabled weaker than every readable tier (WCAG 1.4.3 exemption, not a readable grey)', () => {
    const disabled = measure('text-disabled', 'surface', theme)
    for (const fg of READABLE_TIERS) {
      expect(disabled, `${theme} disabled vs ${fg}`).toBeLessThan(measure(fg, 'surface', theme))
    }
    expect(disabled).toBeLessThan(AA_NORMAL)
  })

  it.each(READABLE_TIERS.flatMap((fg) => SURFACES.map((bg) => [fg, bg] as const)))(
    '%s on %s clears AA',
    (fg, bg) => {
      expectAA(fg, bg, theme, 'body/auxiliary text')
    },
  )

  // 占位符同样按全部表面校验：输入框可能落在卡片、侧栏、菜单行或按压态底色上，
  // 只要它比 muted 更淡就必须单独过关，不能靠「输入框不会在 hover/pressed 上」豁免。
  it.each(SURFACES)('placeholder on %s clears AA', (bg) => {
    expectAA('text-placeholder', bg, theme, 'input placeholder')
  })

  it.each([
    ['text-on-accent', 'accent-solid', 'primary button label'],
    ['text-on-accent', 'accent-solid-hover', 'primary button label, hover'],
    ['text-on-accent', 'accent-solid-pressed', 'primary button label, pressed'],
    ['text-on-accent', 'danger-solid', 'destructive button label'],
    ['text-on-accent', 'danger-solid-hover', 'destructive button label, hover'],
  ] as const)('%s on %s clears AA', (fg, bg, note) => {
    expectAA(fg, bg, theme, note)
  })

  it.each([
    'surface',
    'surface-card',
    'surface-raised',
    'surface-hover',
    'surface-pressed',
  ] as const)('status text on %s clears AA', (bg) => {
    expectAA('success-text', bg, theme, 'success message')
    expectAA('danger-text', bg, theme, 'error message')
    expectAA('warning-text', bg, theme, 'warning message')
  })

  it.each(['success', 'danger', 'warning'] as const)(
    '%s-text on its own soft surface clears AA',
    (tone) => {
      const soft = tone === 'danger' ? 'danger-soft' : `${tone}-soft`
      expectAA(`${tone}-text`, soft, theme, 'tinted banner')
    },
  )

  it.each(['blue', 'green', 'amber', 'purple'] as const)(
    'tone %s text on its soft chip clears AA',
    (tone) => {
      // chip text sits on the chip's own soft fill, which is rgba() in dark and must be flattened
      // onto the page first — measuring the raw 18%-alpha rgb would report a fake pass.
      const chip = colour(`tone-${tone}-soft`, theme)
      const page = colour('surface', theme)
      const background = composite(chip, page)
      const text = composite(colour(`tone-${tone}-text`, theme), background)
      const measured = contrast(text, background)
      expect(
        Math.round(measured * 100) / 100,
        `${theme} tone-${tone}-text on tone-${tone}-soft = ${measured.toFixed(2)}:1`,
      ).toBeGreaterThanOrEqual(AA_NORMAL)
    },
  )
})

describe('guard is not vacuous', () => {
  it('measures a known failing pair as failing', () => {
    // #a9b1bd is the light disabled grey: visibly present, deliberately below AA.
    const measured = measure('text-disabled', 'surface', 'light')
    expect(measured).toBeLessThan(AA_NORMAL)
    expect(measured).toBeGreaterThan(1.5)
  })

  it('flattens translucent fills instead of trusting the raw rgb', () => {
    const solid = { r: 0, g: 0, b: 0, a: 1 }
    const veil = { r: 255, g: 255, b: 255, a: 0.18 }
    // white at 18% over black is a dark grey (~#2e2e2e), not white: naive maths would say 1:1
    expect(composite(veil, solid).r).toBeCloseTo(45.9, 1)
  })
})
