/**
 * 品牌单一源。
 *
 * 事实背景：产品曾并存三套品牌视觉（496×85 位图字标、壳层内联 SVG、favicon
 * 第三种几何），2026-12-26 统一时把位图整套删除、改为「SVG 图形 + 文本字标」。
 * 但那份位图正是产品负责人在 2026-12-24 以「logo 用这个」上传并逐轮验收
 * （黑→深海军蓝、橙→品牌蓝、字色改回深海军蓝）后的正式字标，删除属于误判。
 *
 * 因此这里的口径改为：位图字标是唯一正式品牌资产，深浅各一份（生成物不重绘、
 * 不描摹，保证与验收件逐字节一致）；`public/brand/` 是唯一存放位置，渲染只在
 * `components/ui/brand_mark.tsx` 一处，`index.html` 的标签页图标必须与它同源。
 *
 * 位图不受主题令牌控制，所以深浅两版的取值在此冻结并显式声明：深色版两项
 * 必须等于深色主题的 `--as-color-text-primary` 与 `--as-color-accent`，由
 * `brand_mark_guard.test.ts` 解析 `styles/tokens.css` 比对，不允许出现第三套手写色。
 */

/** 产品对外名称，唯一正确写法。任何界面、文档、测试期望都不得写成其它形式。 */
export const BRAND_NAME = 'AgentStudio'

/**
 * 字标尺寸档位（px，按渲染高度）。字号刻度 20/24/34 分别对应协议页、壳层
 * 侧栏与认证页三处历史高度，位图固有比例 496:85 ≈ 5.84 决定宽度。
 */
export const BRAND_MARK_SIZES = { compact: 20, base: 24, auth: 34, rail: 24, hero: 40 } as const

/** 位图固有尺寸，用于给 `<img>` 写死 width/height，避免首屏布局跳动。 */
export const BRAND_WORDMARK_INTRINSIC = { width: 496, height: 85 } as const

/**
 * 正式字标资源（浅色 / 深色）。sha256 是验收件的冻结指纹：任何重绘、压缩、
 * 换色都会改变指纹并触发守卫失败，改版必须同时改这里与资源本身。
 */
export const BRAND_WORDMARK = {
  light: {
    src: '/brand/agentstudio_wordmark.png',
    sha256: '1600d737bbbee99a3412df42291c7c88b19d969590ff69634326e140dca20e58',
  },
  dark: {
    src: '/brand/agentstudio_wordmark_dark.png',
    sha256: '0c4fa7e251b742866f636f720b70fbddaf4a28099052924eaeeb908bda986785',
  },
} as const

/**
 * 字标内部的两个色值（位图不参与令牌，故在此声明并受守卫保护）。
 * 深色版两项与深色主题令牌同值；浅色版的深海军蓝是品牌专有色，不是
 * `--as-color-text-primary`（#1f2329），不得被令牌值替换。
 */
export const BRAND_WORDMARK_COLORS = {
  light: { ink: '#1f2a44', accent: '#4d6bfe' },
  dark: { ink: '#f4f5f8', accent: '#7da4ff' },
} as const

/**
 * 折叠侧栏（64px 导轨）只放得下图形标，整条字标 140px 会被裁掉，因此这里存一份
 * 由同一字标左侧图形标裁切出的方形件（不是第二套图形，重绘仍禁止）。
 */
export const BRAND_GLYPH = {
  light: {
    src: '/brand/agentstudio_glyph.png',
    sha256: '6ab8721401e9c953a75b69397f2881f3c62e7c5e90266535bc98076fb81077aa',
  },
  dark: {
    src: '/brand/agentstudio_glyph_dark.png',
    sha256: 'cfeedaafff45773873d8a69bd6f564a41810a4e0c60e47c7508a30528bae0c18',
  },
} as const

/** 图形标固有尺寸（方形件）。 */
export const BRAND_GLYPH_INTRINSIC = 64 as const

/** 标签页图标（由字标左侧图形标裁切生成，非重绘）。 */
export const BRAND_FAVICON = {
  light: {
    src: '/brand/favicon-32.png',
    size: 32,
    sha256: '15fa591f360d4121fc7fdd4c73424f7efd8d668ccaa9243dd1a1de02f426c569',
  },
  dark: {
    src: '/brand/favicon-32-dark.png',
    size: 32,
    sha256: '267e635f67c29b6b19b286e168ad8d1aa68eb389fb1c97e91b3370f780f8c56e',
  },
  touch: {
    src: '/brand/apple-touch-icon.png',
    size: 180,
    sha256: 'dc44aa5dcc0f1eca9531515242a28424514f21161edca5ccfd34dcb138a4a28d',
  },
} as const
