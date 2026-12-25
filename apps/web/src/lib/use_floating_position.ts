import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'
import { computeFloatingPosition, FLOATING_DEFAULT_EDGE } from './floating_layout'
import type { FloatingAlign, FloatingPlacement, FloatingSide } from './floating_layout'

export type { FloatingAlign, FloatingPlacement, FloatingSide } from './floating_layout'
export { computeFloatingPosition, FLOATING_DEFAULT_EDGE } from './floating_layout'

interface Options {
  open: boolean
  anchorRef: RefObject<HTMLElement | null>
  panelRef: RefObject<HTMLElement | null>
  placement: FloatingPlacement
  /** distance between anchor and panel, in px (pass a token value) */
  gap: number
  /** minimum distance to the viewport edge, in px (pass a token value) */
  edge?: number
  /** match the anchor width, used by panels that align with their trigger */
  matchAnchorWidth?: boolean
}

export interface FloatingResult {
  style: CSSProperties
  side: FloatingSide
  align: FloatingAlign
  flipped: boolean
  constrained: boolean
}

/**
 * Before the first measurement the panel must not paint: sizing a `position:
 * static` div inside the body makes it stretch to the body width, and a width
 * measured that way pushes the panel to the wrong edge. Hidden + fixed keeps it
 * out of the flow and lets the browser shrink it to its content first.
 */
const PENDING_STYLE: CSSProperties = {
  position: 'fixed',
  top: 0,
  left: 0,
  visibility: 'hidden',
}

const IDLE = (side: FloatingSide, align: FloatingAlign): FloatingResult => ({
  style: PENDING_STYLE,
  side,
  align,
  flipped: false,
  constrained: false,
})

/**
 * Measures the anchor/panel pair and returns a viewport-clamped `position: fixed`
 * style. The maths lives in `floating_layout` so it is asserted on its own.
 */
export function useFloatingPosition({
  open,
  anchorRef,
  panelRef,
  placement,
  gap,
  edge = FLOATING_DEFAULT_EDGE,
  matchAnchorWidth = false,
}: Options): FloatingResult {
  // Depend on primitive values, never on the placement object identity: callers
  // pass an object literal, and an object dep would re-run the measure effect on
  // every commit and loop through setState.
  const { side: preferredSide, align: preferredAlign } = placement
  const [result, setResult] = useState<FloatingResult>(() => IDLE(preferredSide, preferredAlign))
  const [measured, setMeasured] = useState(false)
  const frame = useRef<number | null>(null)
  const lastKey = useRef<string>('')

  /** Returns a key for the current geometry so callers can detect settling. */
  const measure = useCallback((): string | null => {
    const anchor = anchorRef.current
    const panel = panelRef.current
    if (!anchor || !panel) return null
    const rect = anchor.getBoundingClientRect()
    const computed = computeFloatingPosition({
      anchor: {
        top: rect.top,
        left: rect.left,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
      },
      panel: { width: panel.offsetWidth, height: panel.scrollHeight },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      placement: { side: preferredSide, align: preferredAlign },
      gap,
      edge,
      matchAnchorWidth,
    })
    const key = `${computed.top}|${computed.left}|${computed.width ?? ''}|${computed.maxHeight ?? ''}`
    if (key === lastKey.current) return key
    lastKey.current = key
    setMeasured(true)
    setResult({
      style: {
        position: 'fixed',
        visibility: 'visible',
        top: computed.top,
        left: computed.left,
        ...(computed.width !== undefined ? { width: computed.width } : {}),
        ...(computed.maxHeight !== undefined ? { maxHeight: computed.maxHeight } : {}),
        ...(computed.overflowY ? { overflowY: computed.overflowY } : {}),
      },
      side: computed.side,
      align: computed.align,
      flipped: computed.flipped,
      constrained: computed.constrained,
    })
    return key
  }, [anchorRef, panelRef, preferredSide, preferredAlign, gap, edge, matchAnchorWidth])

  useLayoutEffect(() => {
    if (!open) {
      setMeasured(false)
      setResult(IDLE(preferredSide, preferredAlign))
      return
    }
    lastKey.current = ''
    const onReflow = () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      frame.current = requestAnimationFrame(() => {
        measure()
      })
    }
    measure()
    window.addEventListener('resize', onReflow)
    window.addEventListener('scroll', onReflow, true)

    // Follow the anchor while it settles. A dialog that enters with a transform
    // animation reports a different rect on the first frame, and neither resize
    // nor scroll fires for that; measure until the geometry holds still.
    let stable = 0
    let frames = 0
    let previous = lastKey.current
    const settle = () => {
      frames += 1
      const key = measure() ?? ''
      stable = key && key === previous ? stable + 1 : 0
      previous = key
      if (stable < 3 && frames < 90) frame.current = requestAnimationFrame(settle)
    }
    frame.current = requestAnimationFrame(settle)

    // Content can change after the first paint (async items, wrapping labels).
    const observers: ResizeObserver[] = []
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(onReflow)
      observers.push(observer)
      if (panelRef.current) observer.observe(panelRef.current)
      if (anchorRef.current) observer.observe(anchorRef.current)
    }
    return () => {
      window.removeEventListener('resize', onReflow)
      window.removeEventListener('scroll', onReflow, true)
      for (const observer of observers) observer.disconnect()
      if (frame.current !== null) cancelAnimationFrame(frame.current)
    }
  }, [open, measure, preferredSide, preferredAlign, panelRef])

  return measured ? result : { ...result, style: PENDING_STYLE }
}
