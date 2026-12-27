// @vitest-environment node
/**
 * 样式层叠分层守卫：`@layer` 覆盖全部样式表、层顺序唯一且靠前、全仓零 `!important`。
 *
 * 判据来自层叠本身的机制，不取自本项目样式表：
 * - CSS Cascading 5：未分层样式优先于所有分层样式；分层内部按层顺序比较，与源序无关；
 * - 因此「层顺序声明」必须是文档里第一个出现的 layer 语句，否则层序由首次出现顺序决定；
 * - `!important` 会反转层顺序并压过一切正常声明，是层叠体系失效的直接信号。
 *
 * 打包后 CSS 分块顺序由构建器决定（实测 `components` 块会排在 `base` 块之前），
 * 所以层顺序声明写在 `index.html` 的内联 `<style>` 里，并在此守卫中断言它存在且顺序正确。
 */
import { describe, expect, it } from 'vitest'
import { globSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const WEB_ROOT = join(ROOT, '..')
const LAYER_ORDER = '@layer base, components, utilities;'

const cssFiles: string[] = globSync('**/*.css', { cwd: ROOT }).filter(
  (file) => !file.endsWith('tokens.css'),
)
const rel = (file: string) => relative(WEB_ROOT, join(ROOT, file))

const read = (file: string) => readFileSync(join(ROOT, file), 'utf8')

const readIndexHtml = () => readFileSync(join(WEB_ROOT, 'index.html'), 'utf8')

/** 判定函数与解析函数分开，方便用字符串做负向探针，确认守卫不是空跑。 */
const countImportant = (css: string) => css.split('!important').length - 1

const layerStatement = (css: string) => {
  const match = css.match(/^@layer\s+([a-z0-9\s,]+);/m)
  return match ? `@layer ${match[1]!.replace(/\s+/g, ' ').trim()};` : null
}

describe('cascade layer guard', () => {
  it('collects every stylesheet except the generated token file', () => {
    expect(cssFiles.length).toBeGreaterThan(20)
    expect(cssFiles.filter((file) => file.endsWith('tokens.css'))).toEqual([])
    expect(read('styles/tokens.css').length).toBeGreaterThan(0)
  })

  it('wraps every stylesheet in a layer', () => {
    const outside = cssFiles.filter((file) => {
      const css = read(file)
        .trimStart()
        .replace(/^@layer\s+[a-z0-9\s,]+;\s*/, '')
      return !/^@layer\s+(base|components)\s*\{/.test(css)
    })
    expect(outside.map(rel)).toEqual([])
  })

  it('keeps a single fixed layer order, declared before any stylesheet', () => {
    const baseCss = read('styles/base.css')
    expect(layerStatement(baseCss)).toBe(LAYER_ORDER)

    const html = readIndexHtml()
    const inline = html.indexOf(LAYER_ORDER)
    expect(inline).toBeGreaterThan(-1)
    // 图标 link 可以更早；样式表必须在层顺序声明之后才会被同一个层序约束。
    const styleSheetLinks = [...html.matchAll(/<link[^>]*rel="stylesheet"[^>]*>/g)].map(
      (match) => match.index ?? -1,
    )
    expect(styleSheetLinks.every((index) => index > inline)).toBe(true)

    const declared = cssFiles
      .map((file) => layerStatement(read(file)))
      .filter((statement) => statement !== null)
    expect(new Set(declared)).toEqual(new Set([LAYER_ORDER]))
  })

  it('has no !important anywhere (negative probe keeps the check honest)', () => {
    expect(countImportant('color: red !important;')).toBe(1)
    expect(countImportant('color: red;')).toBe(0)

    const offenders = cssFiles
      .map((file) => ({ file: rel(file), count: countImportant(read(file)) }))
      .filter((entry) => entry.count > 0)
    expect(offenders).toEqual([])
  })

  it('keeps the rules that used to rely on !important with structural specificity', () => {
    const models = read('features/models/models_page.module.css')
    expect(models).toContain('.defaultInfo .inlineError {')
    expect(models).toContain('.providerMeta dd.providerErrorCode {')

    const usage = read('features/usage/usage_page.module.css')
    expect(usage).toContain('.table td.emptyCell {')

    const workspace = read('features/workspace/workspace.module.css')
    expect(workspace).toContain('.dueMeta.due_overdue,')
    expect(workspace).toContain('.cardDue.due_overdue {')
  })
})
