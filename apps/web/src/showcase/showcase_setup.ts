/**
 * 组件层 Showcase 的公共挂载件：层序声明 + 截图期间的过渡/动画止血。
 *
 * 应用入口的 `@layer base, components, utilities` 声明写在 index.html 的内联 style 里
 * （打包器会丢掉 CSS 里的层顺序声明）；浏览器模式的 tester 页不是应用 index.html，
 * 所以这里在测试文件引入任何样式表之前补上同一条声明，层叠语义才与生产一致。
 *
 * 截图要求「态切换即最终值」：过渡进行到一半计算样式仍是旧值，稳定截图检测也会被
 * 过渡拖成抖动。测试文档里统一把过渡与动画时长归零，不改动生产样式表。
 */
const layerOrder = document.createElement('style')
layerOrder.dataset.showcaseLayers = ''
layerOrder.textContent = '@layer base, components, utilities;'
document.head.prepend(layerOrder)

const freezeMotion = document.createElement('style')
freezeMotion.dataset.showcaseFreezeMotion = ''
freezeMotion.textContent = `*, *::before, *::after {
  transition-duration: 0s !important;
  transition-delay: 0s !important;
  animation-duration: 0s !important;
  animation-delay: 0s !important;
}`
document.head.appendChild(freezeMotion)
