import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

/**
 * 加载态守卫。
 *
 * 背景（改造前实测）：全部首屏加载分支是「spinner + 一行文字」，内容区高度接近
 * 0，数据到达后整页跳动；而且同一个「加载中…」文案既当首屏占位又当分页按钮标签，
 * 无法区分「取第一屏」与「取下一页」。企业常规（Ant Design、Arco、Material）对
 * 首屏结构化内容用骨架占位，骨架本身只做装饰，状态由容器播报。
 *
 * 口径：
 *   1. 首屏/列表区不得再用纯文字「正在加载…」占位（分页按钮的「加载更多」例外）；
 *   2. 骨架必须带 label，容器统一 `role="status" aria-busy`，屏读有文案；
 *   3. 骨架动画必须能被 `prefers-reduced-motion` 关掉，且不得复用会被 tokens 归零的
 *      时长令牌（归零会让闪烁周期变成 0，比不降级更糟）。
 */
const WEB_ROOT = resolve(__dirname, '..', '..')
const SRC_DIR = resolve(WEB_ROOT, 'src')
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage'])

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (/\.tsx?$/.test(entry)) out.push(full)
  }
  return out
}

const TSX_FILES = walk(SRC_DIR).filter((file) => file.endsWith('.tsx'))

function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

describe('加载态', () => {
  it('首屏不再用纯文字占位', () => {
    const offenders: string[] = []
    for (const file of TSX_FILES) {
      const text = code(file)
      text.split('\n').forEach((line, index) => {
        // 只抓真正的 JSX 正文文本节点：闭合标签后直接跟中文占位文字。
        // 骨架的 label、标题/计数行里的三元字面量、分页按钮的「加载更多」都不算。
        const textNode = /<[^>]*>\s*(正在加载|加载中)[^<>{}]*([.…])/
        if (textNode.test(line) && !/label=/.test(line)) {
          offenders.push(`${relative(SRC_DIR, file)}:${index + 1}: ${line.trim()}`)
        }
      })
    }
    expect(offenders).toEqual([])
  })

  it('骨架列表必须带可播报文案且角色完整', () => {
    const offenders: string[] = []
    for (const file of TSX_FILES) {
      const text = code(file)
      const matches = text.matchAll(/<SkeletonList\b[\s\S]*?\/>/g)
      for (const match of matches) {
        if (!/label=/.test(match[0])) {
          offenders.push(`${relative(SRC_DIR, file)}: 缺少 label`)
        }
      }
    }
    expect(offenders).toEqual([])

    const skeleton = code(resolve(SRC_DIR, 'components/ui/skeleton.tsx'))
    expect(skeleton).toMatch(/role="status"/)
    expect(skeleton).toMatch(/aria-busy="true"/)
    expect(skeleton).toMatch(/sr-only/)
    expect(skeleton).toMatch(/aria-live="polite"/)
  })

  it('骨架动画可被 reduced-motion 关闭且不复用归零令牌', () => {
    const css = readFileSync(resolve(SRC_DIR, 'components/ui/skeleton.module.css'), 'utf8')
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\)/)
    expect(css).toMatch(/@keyframes skeleton-pulse/)
    // tokens.css 在 reduced-motion 下把所有 duration 令牌压到 0.01ms，
    // 若动画周期取令牌，降级后反而变成高频闪烁，因此必须是字面秒数。
    expect(css).not.toMatch(/animation:[^;]*var\(--as-duration/)
  })

  it('骨架着色只走令牌', () => {
    const css = readFileSync(resolve(SRC_DIR, 'components/ui/skeleton.module.css'), 'utf8')
    const literals = css.match(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi)
    expect(literals).toBeNull()
  })
})
