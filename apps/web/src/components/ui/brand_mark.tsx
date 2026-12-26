import { BRAND_MARK_SIZES, BRAND_WORDMARK, BRAND_WORDMARK_INTRINSIC } from '../../lib/brand'
import styles from './brand_mark.module.css'

const INTRINSIC = BRAND_WORDMARK_INTRINSIC

/**
 * 正式品牌字标（图形标 + 字标一体，位图验收件）。
 *
 * 资源与色值取自 `lib/brand.ts`；深浅两版各自渲染并在 `[data-theme='dark']`
 * 下切换显隐，因此不需要过滤器兜底、也不会出现「深色底上深海军蓝不可读」。
 * 宽度按固有比例算出并同时写到 `width`/`height`，首屏不产生布局跳动。
 * 纯装饰：可访问名称由外层链接的 `aria-label` 或相邻文本承担，故 aria-hidden。
 */
export function BrandMark({
  size = BRAND_MARK_SIZES.base,
  className,
}: {
  size?: number
  className?: string
}) {
  const width = Math.round((size * INTRINSIC.width) / INTRINSIC.height)
  const dims = { width, height: size }
  return (
    <span className={[styles.lockup, className].filter(Boolean).join(' ')} data-brand-lockup="">
      <img
        className={`${styles.asset} ${styles.light}`}
        src={BRAND_WORDMARK.light.src}
        {...dims}
        alt=""
        aria-hidden="true"
        decoding="async"
        data-brand-asset="light"
      />
      <img
        className={`${styles.asset} ${styles.dark}`}
        src={BRAND_WORDMARK.dark.src}
        {...dims}
        alt=""
        aria-hidden="true"
        decoding="async"
        data-brand-asset="dark"
      />
    </span>
  )
}

/**
 * 品牌签名位（登录注册页、协议页页头、壳层侧栏共用）。
 * 字标本身已含产品名，因此这里不再拼接第二份文本，避免同一个名称在一行里
 * 出现两次，也避免位图写「Agentstudio」与文本写「AgentStudio」并存。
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
