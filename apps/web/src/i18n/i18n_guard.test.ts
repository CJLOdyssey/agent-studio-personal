import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { DEFAULT_LOCALE, formatLocale, messages, t } from './index'

/**
 * 国际化基础层守卫。
 *
 * 背景（改造前实测）：没有 i18n 层，`Intl` 各自硬编码 'zh-CN'（3 处），
 * 待办状态词表在 `workspace_utils` 与 `project_detail_page` 各建一份，
 * 同一枚举两套措辞随时可能分叉。
 *
 * 口径：locale 只有一个来源；跨页面状态词表只有一个来源；新增文案优先入字典。
 * 存量业务长文案的增量迁移边界写在 docs/i18n_spec.md，不在本守卫的强制范围内。
 */
describe('i18n 基础层', () => {
  it('locale 单一来源', () => {
    expect(DEFAULT_LOCALE).toBe('zh-CN')
    expect(formatLocale()).toBe(DEFAULT_LOCALE)
  })

  it('词表取值稳定，缺 key 回退为 key 而不是空串', () => {
    expect(t('todo.status.doing')).toBe('进行中')
    expect(t('run.status.succeeded')).toBe('已完成')
    expect(t('todo.priority.high')).toBe('高')
    // 故意构造不存在的 key，验证回退行为（不抛错、不返回空）。
    expect(t('missing.key' as never)).toBe('missing.key')
  })

  it('批量取词保持传入顺序', () => {
    const list = messages(['todo.status.todo', 'todo.status.done'])
    expect(list).toEqual([
      { key: 'todo.status.todo', label: '待处理' },
      { key: 'todo.status.done', label: '已完成' },
    ])
  })
})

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

function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const SOURCES = walk(SRC_DIR).filter(
  (file) => !/\.test\.tsx?$/.test(file) && !file.includes(`${join('src', 'i18n')}`),
)

describe('国际化单一源', () => {
  it("除 i18n 层外不再硬编码 'zh-CN'", () => {
    const offenders = SOURCES.filter((file) => /['"]zh-CN['"]/.test(code(file))).map((file) =>
      relative(SRC_DIR, file),
    )
    expect(offenders).toEqual([])
  })

  it('待办状态词表只有一处定义', () => {
    const offenders = SOURCES.filter((file) =>
      /todo:\s*'待处理'[\s\S]{0,80}doing:\s*'进行中'/.test(code(file)),
    ).map((file) => relative(SRC_DIR, file))
    expect(offenders).toEqual([])
  })
})
