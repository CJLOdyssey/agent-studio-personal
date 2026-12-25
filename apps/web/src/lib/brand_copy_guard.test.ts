import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

/**
 * 品牌名守卫。
 *
 * 背景：曾经出现过「测试把错误品牌名当期望值」——页面文案写着 FastGPT，
 * 断言也写着 FastGPT，于是测试全绿但产品对外名称是错的。上一轮只修了
 * 那几个期望值，没有拦住「源码/静态资源里再次写进旧品牌名」这个入口，
 * 所以本条守卫直接扫源码与 index.html。
 *
 * 口径：`apps/web/src` 与 `apps/web/index.html` 中不得出现 fastgpt / ragbase
 * （大小写不敏感）。历史渊源写进 docs/ 不受本守卫约束。
 */
const REPO_WEB = resolve(__dirname, '..', '..')
const SRC_DIR = resolve(REPO_WEB, 'src')
const INDEX_HTML = resolve(REPO_WEB, 'index.html')

const FORBIDDEN = /\b(fastgpt|ragbase)\b/i
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage'])
/** 守卫自身要写出被禁词才能定义规则，因此只豁免这一个文件 */
const SELF = 'brand_copy_guard.test.ts'

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue
    const full = join(dir, entry)
    const info = statSync(full)
    if (info.isDirectory()) out.push(...walk(full))
    else if (entry !== SELF && /\.(tsx?|jsx?|css|json|html)$/.test(entry)) out.push(full)
  }
  return out
}

function hits(file: string): string[] {
  const text = readFileSync(file, 'utf8')
  return text
    .split('\n')
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => FORBIDDEN.test(line))
    .map(({ line, index }) => `${relative(REPO_WEB, file)}:${index + 1}: ${line.trim()}`)
}

describe('品牌名守卫', () => {
  it('源码与 index.html 中不存在 fastgpt / ragbase 旧品牌名', () => {
    const files = [...walk(SRC_DIR), INDEX_HTML]
    const offenders = files.flatMap(hits)
    expect(offenders, `发现旧品牌名：\n${offenders.join('\n')}`).toEqual([])
  })

  it('守卫本身能命中注入的旧品牌名（自检，避免正则写空）', () => {
    expect(FORBIDDEN.test('这是 FastGPT 的文案')).toBe(true)
    expect(FORBIDDEN.test('RagBase 个人版')).toBe(true)
    expect(FORBIDDEN.test('AgentStudio 个人版')).toBe(false)
  })
})
