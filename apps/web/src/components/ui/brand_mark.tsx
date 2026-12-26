import { BRAND_MARK_GEOMETRY, BRAND_NAME, BRAND_MARK_SIZES } from '../../lib/brand'

const G = BRAND_MARK_GEOMETRY

/**
 * 品牌图形。几何取自 `lib/brand.ts`（与 `public/favicon.svg` 同一份数据），
 * 着色全部走设计令牌，因此深色主题自动继承，不需要第二份位图资源。
 * 纯装饰：可见名称由 `BrandLockup` 或调用方的文本承担，这里固定 aria-hidden。
 */
export function BrandMark({ size = BRAND_MARK_SIZES.base }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={G.viewBox}
      aria-hidden="true"
      focusable="false"
      data-brand-mark=""
    >
      <rect
        width={G.backdrop.width}
        height={G.backdrop.height}
        rx={G.backdrop.radius}
        fill="var(--as-color-accent-soft)"
      />
      <ellipse
        cx={G.orbit.cx}
        cy={G.orbit.cy}
        rx={G.orbit.rx}
        ry={G.orbit.ry}
        fill="none"
        stroke="var(--as-color-accent)"
        strokeOpacity={G.orbit.strokeOpacity}
        strokeWidth={G.orbit.strokeWidth}
        transform={`rotate(${G.orbit.rotate} ${G.orbit.cx} ${G.orbit.cy})`}
      />
      <circle cx={G.node.cx} cy={G.node.cy} r={G.node.r} fill="var(--as-color-accent)" />
      <path d={G.star.d} fill="var(--as-color-accent)" />
    </svg>
  )
}

/**
 * 图形 + 字标组合，用于登录注册页与任何需要完整品牌签名的位置。
 * 字标是文本而不是位图：位图字标会把大小写、字重与颜色三件事一起写死，
 * 主题或字体调整时无法跟随，历史上正是这样漂移出「Agentstudio」。
 */
export function BrandLockup({
  size = BRAND_MARK_SIZES.auth,
  className,
}: {
  size?: number
  className?: string
}) {
  return (
    <span className={className} data-brand-lockup="">
      <BrandMark size={size} />
      <span data-brand-wordmark="">{BRAND_NAME}</span>
    </span>
  )
}
