/**
 * 品牌单一源。
 *
 * 事实背景：改造前同一产品存在两套互不相干的品牌标识——登录/注册页用
 * `public/agentstudio_logo.png`（496×85 位图，字标写作「Agentstudio」，深蓝
 * 硬编码色），应用内壳层用内联 SVG 加文本「AgentStudio」；两者图形不同、
 * 大小写不同、着色体系不同（位图不受主题令牌控制）。浏览器标签页 favicon
 * 又是第三种几何。企业常规做法是单一品牌源：名称、几何、着色各只有一处
 * 定义，其余位置引用它。
 *
 * 这里只放与渲染无关的事实（名称、几何数据、尺寸档位、独立 SVG 需要的静态
 * 色值）；应用内着色走设计令牌，由 BrandMark 组件消费。`apps/web/public/
 * favicon.svg` 必须是同一份几何与同一份静态色值，由 `brand_mark_guard.test.ts`
 * 逐条比对。
 *
 * 图形口径（当前版本）：实心品牌蓝圆角方块 + 主副四角星。斜轨道环在 16～32px
 * 尺寸下会糊成一条灰线，实底 + 单色星在 favicon、侧栏、认证页三处都能保住轮廓。
 */

/** 产品对外名称，唯一正确写法。任何界面、文档、测试期望都不得写成其它形式。 */
export const BRAND_NAME = 'AgentStudio'

/** 字标尺寸档位（px），与 layout 刻度一致：32 是壳层默认，34 是认证页，20 是紧凑位。 */
export const BRAND_MARK_SIZES = { compact: 20, base: 32, auth: 34 } as const

/**
 * 品牌几何（viewBox 0 0 32 32）：圆角实底方块，主星偏左上、副星在右上角，
 * 两星同形不同尺寸，形成「主体 + 点缀」的单色构成。
 */
export const BRAND_MARK_GEOMETRY = {
  viewBox: '0 0 32 32',
  tile: { width: 32, height: 32, radius: 9 },
  /** 主星：中心 (15.2, 17)，四向半展 7.4 */
  star: {
    d: 'M15.2 9.6C16.1 13.6 18.9 16 22.6 17C18.9 18 16.1 20.4 15.2 24.4C14.3 20.4 11.5 18 7.8 17C11.5 16 14.3 13.6 15.2 9.6Z',
  },
  /** 副星：中心 (24.6, 8.4)，四向半展 2.6 */
  starSmall: {
    d: 'M24.6 5.8C24.9 7.2 25.8 8.1 27.2 8.4C25.8 8.7 24.9 9.6 24.6 11C24.3 9.6 23.4 8.7 22 8.4C23.4 8.1 24.3 7.2 24.6 5.8Z',
  },
} as const

/**
 * 独立 SVG（favicon、社交预览等脱离应用样式的位面）只能写静态色值。
 * 这两项是应用内令牌的冻结副本：`--as-color-accent-solid` 与
 * `--as-color-text-on-accent` 的浅色取值，白色图形在品牌蓝上的对比度是 5.9:1。
 * 令牌层不参与 favicon，因此由守卫断言两者数值一致，改一处必须改两处。
 */
export const BRAND_MARK_COLORS = { tile: '#2156d0', glyph: '#ffffff' } as const
