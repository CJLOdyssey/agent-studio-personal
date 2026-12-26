import { useEffect, useRef } from 'react'
import type { CSSProperties, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  useFloatingPosition,
  type FloatingAlign,
  type FloatingSide,
} from '../../lib/use_floating_position'

interface Props {
  open: boolean
  anchorRef: RefObject<HTMLElement | null>
  /** supply one when the caller needs the panel node (outside-click checks) */
  panelRef?: RefObject<HTMLDivElement | null>
  /** class list from the owning stylesheet; the panel keeps its own visual language */
  className?: string
  side?: FloatingSide
  align?: FloatingAlign
  /** distance to the anchor in px, pass a spacing token value */
  gap?: number
  matchAnchorWidth?: boolean
  role?: string
  label?: string
  id?: string
  onClose?: () => void
  children: ReactNode
}

/**
 * Popup shell shared by menus and pickers.
 *
 * Rendered into `document.body` and positioned with `position: fixed`, so an
 * ancestor with `overflow: hidden`/`transform` cannot clip it and the viewport
 * clamp in `useFloatingPosition` always refers to the real viewport.
 */
export function FloatingPanel({
  open,
  anchorRef,
  panelRef: externalRef,
  className,
  side = 'bottom',
  align = 'start',
  gap = 4,
  matchAnchorWidth = false,
  role = 'menu',
  label,
  id,
  onClose,
  children,
}: Props) {
  const localRef = useRef<HTMLDivElement>(null)
  const panelRef = externalRef ?? localRef
  const { style } = useFloatingPosition({
    open,
    anchorRef,
    panelRef,
    placement: { side, align },
    gap,
    matchAnchorWidth,
  })

  useEffect(() => {
    if (!open || !onClose) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose()
        anchorRef.current?.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose, anchorRef])

  if (!open) return null

  return createPortal(
    <div
      ref={panelRef}
      id={id}
      role={role}
      aria-label={label}
      className={className}
      style={style as CSSProperties}
    >
      {children}
    </div>,
    document.body,
  )
}
