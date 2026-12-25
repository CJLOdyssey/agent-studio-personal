/**
 * Popup placement must match mainline overlay behaviour, not "just open it and hope".
 *
 * External reference points: Ant Design `autoAdjustOverflow`, Arco `autoFitPosition`,
 * Floating UI `flip`/`shift`/`size`. WCAG 2.2 SC 1.4.10 (reflow) and SC 2.5.8
 * (target size) are the accessibility reasons: a popup clipped by the viewport
 * hides controls and shrinks targets.
 *
 * These cases assert the pure maths. The rendered result is checked separately in
 * the browser with a real viewport (see docs/test_cases_floating_overlay_*.md).
 */
import { describe, expect, it } from 'vitest'
import { computeFloatingPosition, FLOATING_DEFAULT_EDGE } from './floating_layout'
import type { FloatingInput } from './floating_layout'

const viewport = { width: 1280, height: 800 }

function input(overrides: Partial<FloatingInput>): FloatingInput {
  return {
    anchor: { top: 200, left: 100, right: 300, bottom: 240, width: 200 },
    panel: { width: 200, height: 120 },
    viewport,
    placement: { side: 'bottom', align: 'start' },
    gap: 4,
    edge: FLOATING_DEFAULT_EDGE,
    matchAnchorWidth: false,
    ...overrides,
  }
}

describe('computeFloatingPosition', () => {
  it('keeps the preferred side when it fits, offset by the gap', () => {
    const out = computeFloatingPosition(input({}))
    expect(out.side).toBe('bottom')
    expect(out.flipped).toBe(false)
    expect(out.top).toBe(244)
    expect(out.left).toBe(100)
    expect(out.constrained).toBe(false)
    expect(out.maxHeight).toBeUndefined()
  })

  it('flips above the anchor when the preferred side cannot hold the panel', () => {
    const out = computeFloatingPosition(
      input({ anchor: { top: 720, left: 100, right: 300, bottom: 760, width: 200 } }),
    )
    expect(out.side).toBe('top')
    expect(out.flipped).toBe(true)
    expect(out.top).toBe(720 - 4 - 120)
  })

  it('aligns to the anchor end edge when align is end', () => {
    const out = computeFloatingPosition(input({ placement: { side: 'bottom', align: 'end' } }))
    expect(out.left).toBe(300 - 200)
  })

  it('shifts left to stay inside the viewport instead of overflowing', () => {
    const out = computeFloatingPosition(
      input({
        anchor: { top: 200, left: 1150, right: 1275, bottom: 240, width: 125 },
        panel: { width: 240, height: 120 },
        placement: { side: 'bottom', align: 'start' },
      }),
    )
    expect(out.left).toBe(1280 - 240 - FLOATING_DEFAULT_EDGE)
    expect(out.left + 240).toBeLessThanOrEqual(1280 - FLOATING_DEFAULT_EDGE)
  })

  it('shifts right to stay inside the viewport when the anchor sits at the left edge', () => {
    const out = computeFloatingPosition(
      input({
        anchor: { top: 200, left: 2, right: 42, bottom: 240, width: 40 },
        panel: { width: 160, height: 80 },
      }),
    )
    expect(out.left).toBe(FLOATING_DEFAULT_EDGE)
  })

  it('flips to the roomier side and caps the height when neither side fits', () => {
    const out = computeFloatingPosition(
      input({
        anchor: { top: 500, left: 100, right: 300, bottom: 540, width: 200 },
        panel: { width: 200, height: 600 },
        viewport: { width: 1280, height: 640 },
      }),
    )
    expect(out.side).toBe('top')
    expect(out.flipped).toBe(true)
    expect(out.constrained).toBe(true)
    expect(out.overflowY).toBe('auto')
    expect(out.maxHeight).toBe(500 - 4 - FLOATING_DEFAULT_EDGE)
    expect(out.top).toBeGreaterThanOrEqual(FLOATING_DEFAULT_EDGE)
  })

  it('keeps the preferred side and caps the height when both sides are equally tight', () => {
    const out = computeFloatingPosition(
      input({
        anchor: { top: 300, left: 100, right: 300, bottom: 340, width: 200 },
        panel: { width: 200, height: 600 },
        viewport: { width: 1280, height: 640 },
      }),
    )
    expect(out.side).toBe('bottom')
    expect(out.flipped).toBe(false)
    expect(out.constrained).toBe(true)
    expect(out.top + (out.maxHeight ?? 0)).toBeLessThanOrEqual(640 - FLOATING_DEFAULT_EDGE)
  })

  it('never leaves the viewport when the panel is taller than the viewport', () => {
    const out = computeFloatingPosition(
      input({
        anchor: { top: 100, left: 100, right: 300, bottom: 140, width: 200 },
        panel: { width: 200, height: 4000 },
        viewport: { width: 800, height: 600 },
      }),
    )
    expect(out.constrained).toBe(true)
    expect(out.top).toBeGreaterThanOrEqual(FLOATING_DEFAULT_EDGE)
    expect(out.top + (out.maxHeight ?? 0)).toBeLessThanOrEqual(600 - FLOATING_DEFAULT_EDGE)
  })

  it('matches the anchor width when asked, so a panel can line up with its trigger', () => {
    const out = computeFloatingPosition(
      input({ matchAnchorWidth: true, panel: { width: 0, height: 90 } }),
    )
    expect(out.width).toBe(200)
  })
})
