import {
  BRAND_GLYPH,
  BRAND_MARK_SIZES,
  BRAND_WORDMARK,
  BRAND_WORDMARK_INTRINSIC,
} from '../../lib/brand'
import styles from './brand_mark.module.css'

const INTRINSIC = BRAND_WORDMARK_INTRINSIC

/**
 * 品牌标识（正式资产的唯一渲染处）。
 *
 * - `variant="wordmark"`：完整体（图形标 + 字标），用于认证页、协议页与展开侧栏；
 * - `variant="glyph"`：折叠侧栏 64px 导轨放不下 140px 的整条字标，改用同一字标
 *   左侧图形标裁切出的方形件，不重绘、不改色。
 *
 * 深色版靠 `[data-theme='dark']` 切显隐，不做滤镜；宽高按固有比例写死，
 * 首屏不产生布局跳动。纯装饰：可访问名由外层链接 `aria-label` 或页面标题承担。
 */
export function BrandMark({
  size = BRAND_MARK_SIZES.base,
  variant = 'wordmark',
  className,
}: {
  size?: number
  variant?: 'wordmark' | 'glyph'
  className?: string
}) {
  const isGlyph = variant === 'glyph'
  const asset = isGlyph ? BRAND_GLYPH : BRAND_WORDMARK
  const dims = isGlyph
    ? { width: size, height: size }
    : { width: Math.round((size * INTRINSIC.width) / INTRINSIC.height), height: size }

  return (
    <span className={[styles.lockup, className].filter(Boolean).join(' ')} data-brand-lockup="">
      <img
        className={`${styles.asset} ${styles.light}`}
        src={asset.light.src}
        {...dims}
        alt=""
        aria-hidden="true"
        decoding="async"
        data-brand-asset="light"
        data-brand-variant={variant}
      />
      <img
        className={`${styles.asset} ${styles.dark}`}
        src={asset.dark.src}
        {...dims}
        alt=""
        aria-hidden="true"
        decoding="async"
        data-brand-asset="dark"
        data-brand-variant={variant}
      />
    </span>
  )
}

/**
 * 品牌签名位（登录注册页、协议页页头、展开侧栏共用）。
 * 字标本身已含产品名，因此不再拼接第二份文本，避免同一个名称在一行里出现两次。
 */
export function BrandLockup({
  size = BRAND_MARK_SIZES.auth,
  className,
}: {
  size?: number
  className?: string
}) {
  return <BrandMark size={size} className={className} />
}
