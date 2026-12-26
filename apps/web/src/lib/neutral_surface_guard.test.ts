// @vitest-environment node
/**
 * 中性灰只做「状态与层级」，不做实体填充。
 *
 * 判据来自外部通用体系，不取自本项目样式表：
 * - Ant Design / Arco Design：`colorBgContainer` 为白（暗色为抬升面），灰阶只用于
 *   hover / active / disabled / 分隔线 / 轨道；
 * - Material 3：`surface` 与 `surfaceContainer` 只差一级明度，交互反馈才用 state layer；
 * - WCAG 2.2 AA 1.4.3：正文对比度按真实表面计算，浅灰大块底色会把文字压到临界值。
 *
 * 因此规则是：**没有状态伪类的规则不得用 `surface-hover` / `surface-pressed` 当背景**，
 * 静态分区一律用 `surface-raised`（近白）或 `surface-card`（白）+ 描边；
 * 灰面只允许出现在 `:hover` / `:active` / `:focus` / `:disabled` / `[aria-…]` 等状态上。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { globSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const STATE = /:(hover|active|focus|focus-visible|disabled|checked|target)\b|\[aria-|::|:not\(/
const GRAY_FILLS = ['--as-color-surface-hover', '--as-color-surface-pressed']

const files = globSync('**/*.css', { cwd: ROOT }).filter((file) => !file.includes('tokens.css'))

interface Rule {
  selector: string
  body: string
  file: string
}

function rulesOf(file: string): Rule[] {
  const css = readFileSync(join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const found: Rule[] = []
  for (let index = 0; index < css.length; index += 1) {
    if (css[index] !== '{') continue
    const start = css.lastIndexOf('}', index) + 1
    const selector = css.slice(start, index).trim().split('\n').pop()?.trim() ?? ''
    const end = css.indexOf('}', index)
    found.push({ selector, body: css.slice(index + 1, end === -1 ? undefined : end), file })
    index = end === -1 ? css.length : end
  }
  return found
}

describe('neutral surfaces stay out of static fills', () => {
  it('no rule without a state selector paints a gray surface', () => {
    const offenders: string[] = []
    for (const file of files) {
      for (const rule of rulesOf(file)) {
        if (STATE.test(rule.selector)) continue
        for (const token of GRAY_FILLS) {
          if (new RegExp(`background(-color)?:[^;]*var\\(${token}\\)`).test(rule.body)) {
            offenders.push(`${relative(ROOT, join(ROOT, file))} :: ${rule.selector} -> ${token}`)
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('keeps hover and pressed tokens available for real states', () => {
    const tokens = readFileSync(join(ROOT, 'styles/tokens.css'), 'utf8')
    expect(tokens).toContain('--as-color-surface-hover')
    expect(tokens).toContain('--as-color-surface-pressed')
    // 静态分区令牌必须存在且与灰面区分开，否则「近白」这一级会失效。
    expect(tokens).toContain('--as-color-surface-raised')
  })

  it('keeps the sidebar on the same surface as the content, split by a border', () => {
    const tokens = readFileSync(join(ROOT, 'styles/tokens.css'), 'utf8')
    const pick = (name: string, scope: string) => {
      const block = scope === 'dark' ? tokens.slice(tokens.indexOf("[data-theme='dark']")) : tokens
      const match = block.match(new RegExp(`${name}:\\s*([^;]+);`))
      return match?.[1]?.trim()
    }
    // 侧栏不再是一块灰底：与主内容同表面，层级交给 1px 分隔线。
    expect(pick('--as-color-surface-sidebar', 'light')).toBe(pick('--as-color-surface', 'light'))
    expect(pick('--as-color-surface-sidebar', 'dark')).toBe(pick('--as-color-surface', 'dark'))

    const shell = readFileSync(join(ROOT, 'components/layout/app_shell.module.css'), 'utf8')
    const sidebarRule = rulesOf('components/layout/app_shell.module.css').find(
      (entry) => entry.selector === '.sidebar',
    )
    expect(sidebarRule?.body).toMatch(/background:\s*var\(--as-color-surface-sidebar\)/)
    expect(sidebarRule?.body).toMatch(/border-right:\s*1px solid var\(--as-color-border/)
    expect(shell).toContain('.sidebar')
  })

  it('disables the send button to a white surface with a border, not a gray block', () => {
    const css = readFileSync(join(ROOT, 'features/chat/chat_page.module.css'), 'utf8')
    const rule = rulesOf('features/chat/chat_page.module.css').find(
      (entry) => entry.selector === '.sendBtn:disabled',
    )
    expect(rule, 'chat_page.module.css :: .sendBtn:disabled').toBeDefined()
    expect(rule?.body).toMatch(/background:\s*var\(--as-color-surface-card\)/)
    expect(rule?.body).toMatch(/border:\s*1px solid var\(--as-color-border\)/)
    expect(css).toContain('.sendBtn:disabled')
  })

  it('keeps the attach trigger on a white surface with a border', () => {
    const rule = rulesOf('features/chat/chat_page.module.css').find(
      (entry) => entry.selector === '.attachTrigger',
    )
    expect(rule, 'chat_page.module.css :: .attachTrigger').toBeDefined()
    expect(rule?.body).toMatch(/background:\s*var\(--as-color-surface-card\)/)
    expect(rule?.body).toMatch(/border:\s*1px solid var\(--as-color-border\)/)
  })

  it('keeps the model trigger an inline text control: no fill, no box', () => {
    const rules = rulesOf('features/chat/chat_page.module.css')
    const base = rules.find((entry) => entry.selector === '.pickerTrigger')
    expect(base, 'chat_page.module.css :: .pickerTrigger').toBeDefined()
    // 行内文案控件不该自己造一块底色或方框，否则又回到「一排按钮」的观感。
    expect(base?.body).toMatch(/background:\s*transparent/)
    expect(base?.body).toMatch(/border:\s*0/)
    // 悬停/展开才允许极浅底，且只能用状态档。
    const hover = rules.find((entry) => entry.selector === '.pickerTrigger:hover:not(:disabled)')
    expect(hover?.body).toMatch(/background:\s*var\(--as-color-surface-hover\)/)
  })
})
