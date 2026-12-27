// @vitest-environment node
/**
 * 图标色必须与其所在表面成对绑定。
 *
 * 图标的颜色全靠 `Icon` 的 `currentColor` 从父级继承，所以「图标是白的还是深的」由父级
 * 那一层的 `color` 决定。外部通用体系都是这个分工：Material 3 有 `on-surface` / `on-primary`
 * 对，Ant Design 把图标色拆成 `colorIcon` 与 `colorTextLightSolid`，WCAG 2.2 AA 1.4.11 还要求
 * 非文本对比度 ≥3:1。因此：
 * - 白底/近白底上的图标只能用 `icon-default` / `icon-muted`；
 * - 实底（accent/danger/success/warning solid、surface-inverse）上的图标只能用 `icon-on-accent`
 *   （或等值的 `text-on-accent`），否则深色图标压在深底上直接看不见；
 * - 图标按钮不再借 `text-*` 令牌表达颜色，避免「文字改色把图标一起带偏」。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, globSync } from 'node:fs'
import { join } from 'node:path'
import { unwrapLayer } from './css_layer_source'

const ROOT = new URL('..', import.meta.url).pathname
const SOLID = [
  '--as-color-accent-solid',
  '--as-color-danger-solid',
  '--as-color-success-solid',
  '--as-color-warning-solid',
  '--as-color-surface-inverse',
]
// 纯形状：点、条、遮罩、轨道、进度、装饰线、悬停态，不承载图标。
const SHAPE =
  /(Dot|Fill|Track|Bar|scrim|overlay|Cursor|cursor|::after|::before|legend|switchInput|tabActive|dangerZone|primaryLink:hover|dangerBlock)/

const files = globSync('**/*.css', { cwd: ROOT }).filter((file) => !file.includes('tokens.css'))

function rulesOf(file: string) {
  const css = unwrapLayer(readFileSync(join(ROOT, file), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  const out: { selector: string; body: string; file: string }[] = []
  for (let index = 0; index < css.length; index += 1) {
    if (css[index] !== '{') continue
    const start = css.lastIndexOf('}', index) + 1
    const selector = css.slice(start, index).trim().split('\n').pop()?.trim() ?? ''
    const end = css.indexOf('}', index)
    out.push({ selector, body: css.slice(index + 1, end === -1 ? undefined : end), file })
    index = end === -1 ? css.length : end
  }
  return out
}

const rules = files.flatMap((file) => rulesOf(file))

describe('icon colors pair with their surface', () => {
  it('exposes the icon layer in both themes and keeps on-accent pure white', () => {
    const tokens = readFileSync(join(ROOT, 'styles/tokens.css'), 'utf8')
    // 颜色令牌是双声明：每个主题先写 sRGB 回退、再写 oklch 覆盖。两个主题 × 两条声明 = 4。
    for (const name of ['icon-default', 'icon-muted', 'icon-on-accent', 'icon-disabled']) {
      const hits = tokens.match(new RegExp(`--as-color-${name}:`, 'g')) ?? []
      expect(hits.length, `--as-color-${name} 必须浅色与深色各声明一次`).toBe(4)
    }
    // 实底上的图标色仍是纯白：只取 sRGB 那一档，oklch 是同一颗色的感知写法。
    const onAccent = (tokens.match(/--as-color-icon-on-accent:\s*([^;]+);/g) ?? [])
      .map((line) => line.split(':')[1]?.trim().replace(';', '') ?? '')
      .filter((value) => !value.startsWith('oklch('))
    expect(onAccent).toEqual(['#ffffff', '#ffffff'])
  })

  it('every solid surface declares its own text/icon color', () => {
    const offenders = rules
      .filter((rule) => !SHAPE.test(rule.selector))
      .filter((rule) => SOLID.some((token) => rule.body.includes(`background: var(${token})`)))
      .filter((rule) => !/(^|\s)color:/.test(rule.body))
      .map((rule) => `${rule.file} :: ${rule.selector}`)
    expect(offenders).toEqual([])
  })

  it('white icons only appear on solid surfaces', () => {
    const offenders = rules
      .filter((rule) => /var\(--as-color-icon-on-accent\)/.test(rule.body))
      .filter((rule) => !SOLID.some((token) => rule.body.includes(`background: var(${token})`)))
      .map((rule) => `${rule.file} :: ${rule.selector}`)
    expect(offenders).toEqual([])
  })

  it('icon-only controls read the icon layer, not the text layer', () => {
    const registry: [string, string][] = [
      ['components/layout/app_shell.module.css', '.collapseBtn'],
      ['components/layout/app_shell.module.css', '.navToggle'],
      ['components/ui/toast.module.css', '.close'],
      ['features/chat/chat_page.module.css', '.attachTrigger'],
      ['features/chat/chat_page.module.css', '.attRemove'],
      ['features/chat/chat_page.module.css', '.kbBack'],
      ['features/chat/sidebar_conversations.module.css', '.moreBtn'],
      ['features/chat/sidebar_conversations.module.css', '.searchIcon'],
    ]
    const offenders: string[] = []
    for (const [file, selector] of registry) {
      const rule = rules.find((entry) => entry.file === file && entry.selector === selector)
      expect(rule, `${file} :: ${selector}`).toBeDefined()
      const color = rule?.body.match(/(^|\s)color:\s*([^;]+);/)?.[2]?.trim() ?? ''
      if (!color.includes('--as-color-icon-')) offenders.push(`${file} :: ${selector} -> ${color}`)
    }
    expect(offenders).toEqual([])
  })

  it('does not hardcode white with color literals', () => {
    const offenders = rules
      .filter((rule) => /(^|\s)color:\s*(#fff|#ffffff|white)\b/i.test(rule.body))
      .map((rule) => `${rule.file} :: ${rule.selector}`)
    expect(offenders).toEqual([])
  })
})
