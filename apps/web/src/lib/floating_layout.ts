/**
 * Popup placement maths, kept pure so it can be asserted directly.
 *
 * Behaviour matches what mainstream design systems ship by default
 * (Ant Design `autoAdjustOverflow`, Arco `autoFitPosition`,
 * Floating UI `flip` + `shift` + `size`):
 *   1. the preferred side wins when it fits;
 *   2. otherwise flip to the other side only if that side is roomier;
 *   3. then clamp inside the viewport margin on both axes;
 *   4. then cap the height so a long list scrolls instead of running off screen.
 *
 * WCAG 2.2 SC 1.4.10 (reflow) and SC 2.5.8 (target size) are the reasons this is
 * not optional: clipped popups hide controls and shrink targets.
 */
export type FloatingSide = 'top' | 'bottom'
export type FloatingAlign = 'start' | 'end'

export interface FloatingPlacement {
  side: FloatingSide
  align: FloatingAlign
}

export interface FloatingInput {
  anchor: { top: number; left: number; right: number; bottom: number; width: number }
  panel: { width: number; height: number }
  viewport: { width: number; height: number }
  placement: FloatingPlacement
  /** distance between anchor and panel */
  gap: number
  /** minimum distance kept from every viewport edge */
  edge: number
  /** make the panel as wide as its anchor */
  matchAnchorWidth: boolean
}

export interface FloatingComputed {
  top: number
  left: number
  width?: number
  maxHeight?: number
  overflowY?: 'auto'
  side: FloatingSide
  align: FloatingAlign
  flipped: boolean
  constrained: boolean
}

export const FLOATING_DEFAULT_EDGE = 8

export function computeFloatingPosition({
  anchor,
  panel,
  viewport,
  placement,
  gap,
  edge,
  matchAnchorWidth,
}: FloatingInput): FloatingComputed {
  const width = matchAnchorWidth ? anchor.width : panel.width
  const naturalHeight = panel.height

  const spaceBelow = viewport.height - anchor.bottom - gap - edge
  const spaceAbove = anchor.top - gap - edge

  let side = placement.side
  const preferredSpace = side === 'bottom' ? spaceBelow : spaceAbove
  const oppositeSpace = side === 'bottom' ? spaceAbove : spaceBelow
  let flipped = false
  if (naturalHeight > preferredSpace && oppositeSpace > preferredSpace) {
    side = side === 'bottom' ? 'top' : 'bottom'
    flipped = true
  }

  const available = Math.max(0, side === 'bottom' ? spaceBelow : spaceAbove)
  const height = Math.min(naturalHeight, available)
  const constrained = height < naturalHeight

  const rawTop = side === 'bottom' ? anchor.bottom + gap : anchor.top - gap - height
  const top = Math.min(Math.max(rawTop, edge), Math.max(edge, viewport.height - height - edge))

  const rawLeft = placement.align === 'end' ? anchor.right - width : anchor.left
  const left = Math.min(Math.max(rawLeft, edge), Math.max(edge, viewport.width - width - edge))

  return {
    top,
    left,
    ...(matchAnchorWidth ? { width } : {}),
    ...(constrained ? { maxHeight: height, overflowY: 'auto' as const } : {}),
    side,
    align: placement.align,
    flipped,
    constrained,
  }
}
