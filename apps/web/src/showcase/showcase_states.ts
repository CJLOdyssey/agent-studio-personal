import { cdp } from 'vitest/browser'

export type ForcedPseudoState = 'hover' | 'active' | 'focus-visible' | 'focus'

interface DomTreeNode {
  nodeId: number
  nodeName?: string
  contentDocument?: DomTreeNode
  children?: DomTreeNode[]
}

/** vitest 暴露的 CDP 会话类型是空壳声明，这里按实际用到的 send 方法收窄。 */
interface CdpSender {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>
}

let cachedClient: CdpSender | undefined

async function client(): Promise<CdpSender> {
  if (!cachedClient) {
    const session = cdp() as unknown as CdpSender
    await session.send('DOM.enable')
    await session.send('CSS.enable')
    cachedClient = session
  }
  return cachedClient
}

/** 浏览器模式的测试跑在 tester 页的 iframe 里，CDP 需要定位到 iframe 自己的文档节点。 */
function findIframeDocument(node: DomTreeNode): number | undefined {
  if (node.nodeName === 'IFRAME' && node.contentDocument) return node.contentDocument.nodeId
  for (const child of node.children ?? []) {
    const hit = findIframeDocument(child)
    if (hit !== undefined) return hit
  }
  return undefined
}

/**
 * 给若干元素同时强加伪类态。
 *
 * 一图排多态时，悬停 / 按下 / 聚焦必须与其他态并排出现在同一张图里；真实指针只能悬停一个元素，
 * 所以借用 Chromium 的 CSS.forcePseudoState 让多个元素同时处于指定伪类态，截图看到的就是
 * 生产样式表对 `:hover` / `:active` / `:focus-visible` 的真实渲染，不在展示层复写任何样式。
 */
export async function forcePseudoStates(
  entries: Array<{ selector: string; states: ForcedPseudoState[] }>,
): Promise<void> {
  const session = await client()
  const { root } = (await session.send('DOM.getDocument', { depth: -1, pierce: true })) as {
    root: DomTreeNode
  }
  const documentNodeId = findIframeDocument(root)
  if (documentNodeId === undefined) throw new Error('未找到测试页 iframe 文档')
  for (const { selector, states } of entries) {
    const { nodeId } = (await session.send('DOM.querySelector', {
      nodeId: documentNodeId,
      selector,
    })) as { nodeId: number }
    if (!nodeId) throw new Error(`未找到展示元素：${selector}`)
    await session.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: states })
  }
}

/** 当前测试文档里某个选择器的计算样式。 */
export function computedStyle(selector: string): CSSStyleDeclaration {
  const element = document.querySelector<HTMLElement>(selector)
  if (!element) throw new Error(`未找到展示元素：${selector}`)
  return getComputedStyle(element)
}

/** 把任意 CSS 颜色表达式（含 color-mix）解析成浏览器实际计算出的颜色字符串。 */
export function resolveCssColor(expression: string): string {
  const probe = document.createElement('span')
  probe.style.backgroundColor = expression
  probe.style.display = 'none'
  document.body.appendChild(probe)
  const value = getComputedStyle(probe).backgroundColor
  probe.remove()
  return value
}

/** 把令牌解析成浏览器实际计算出的颜色字符串，用来断言组件在某个态下取到的正是该令牌。 */
export function resolveTokenColor(token: string): string {
  return resolveCssColor(`var(${token})`)
}
