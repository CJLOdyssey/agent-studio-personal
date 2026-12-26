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
 * 这里只放与渲染无关的事实（名称、几何数据、尺寸档位）；着色走设计令牌，
 * 由 BrandMark 组件消费。`apps/web/public/favicon.svg` 必须是同一份几何，
 * 由 `brand_mark_guard.test.ts` 逐条比对。
 */

/** 产品对外名称，唯一正确写法。任何界面、文档、测试期望都不得写成其它形式。 */
export const BRAND_NAME = 'AgentStudio'

/** 字标尺寸档位（px），与 layout 刻度一致：32 是壳层默认，34 是认证页，20 是紧凑位。 */
export const BRAND_MARK_SIZES = { compact: 20, base: 32, auth: 34 } as const

/**
 * 品牌几何（viewBox 0 0 32 32）。与 favicon 完全一致：
 * 圆角方底 + 倾斜轨道环 + 轨道上的节点 + 四角星。
 */
export const BRAND_MARK_GEOMETRY = {
  viewBox: '0 0 32 32',
  backdrop: { width: 32, height: 32, radius: 9 },
  orbit: { cx: 16, cy: 16.5, rx: 12, ry: 4.8, rotate: -28, strokeWidth: 1.1, strokeOpacity: 0.28 },
  node: { cx: 25.5, cy: 9.5, r: 2 },
  star: {
    d: 'M14.5 12.2 15.6 15l2.8 1.1-2.8 1.1-1.1 2.8-1.1-2.8-2.8-1.1 2.8-1.1 1.1-2.8Z',
  },
} as const
