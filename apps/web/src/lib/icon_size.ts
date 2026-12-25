/**
 * Icon size slots. Mirrors `icon.size` in docs/design_tokens.json and is asserted
 * by apps/web/src/lib/icon_size_guard.test.ts, so a new slot must be added to the
 * token file first.
 */
export const ICON_SIZE = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 20,
  xl: 24,
  xxl: 32,
} as const

export type IconSize = (typeof ICON_SIZE)[keyof typeof ICON_SIZE]

/** Single stroke weight for every icon, mirrors `icon.stroke_width`. */
export const ICON_STROKE = 1.8
