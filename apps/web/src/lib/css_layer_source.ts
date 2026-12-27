/**
 * 分层样式的裸内容视图：去掉层顺序声明与最外层 `@layer base|components { … }`。
 *
 * 守卫里有多处「按 `{}` 扫描规则」的轻量解析器，它们不认识 `@layer` 分组，
 * 直接在包裹后的文本上扫会把第一层分组头当成选择器、并把首条规则的内容截断，
 * 于是判据静默失效（找不到规则就等于没违规）。这里只做去壳，不放宽任何断言。
 */
export function unwrapLayer(css: string): string {
  const withoutOrder = css.replace(/^\s*@layer\s+[a-z0-9\s,]+;\s*/, '')
  const wrapped = withoutOrder.match(/^@layer\s+(?:base|components|utilities)\s*\{([\s\S]*)\}\s*$/)
  return wrapped ? wrapped[1]! : withoutOrder
}
