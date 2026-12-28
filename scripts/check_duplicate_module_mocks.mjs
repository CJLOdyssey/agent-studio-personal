#!/usr/bin/env node
// Guard against NEW duplicate inline module mocks across test files.
//
// 关闭隔离（vitest `--isolate=false`）时同一模块图被复用：若两个测试文件各自对同一模块
// 注册 `vi.mock` 内联 factory，第二次注册会生成新的替身实例，而已加载的组件仍持有旧实例，
// 测试里 `mockResolvedValue` 全部写进组件不读的那份替身，表现为后执行文件整体失败
// （任务 138 即此故障）。正确做法是把替身收敛到一个模块（单例 vi.fn），
// 各测试文件用异步 factory `await import(...)` 引入。
//
// 规则：同一模块最多只能有一个测试文件用内联 factory mock；需要多处使用同一替身时，
// 必须走 `await import('...')` 形式的共享替身模块（apps/web/src/test/*_double.ts）。
// 没有豁免名单：全仓不得再有重复内联注册。
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

const ROOT = process.cwd()
const SCAN_ROOTS = ['apps/web/src', 'apps/api/src', 'apps/worker/src']
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.turbo', 'test-results'])
const TEST_FILE = /\.(test|spec|integration\.test)\.[cm]?[jt]sx?$/

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) walk(full, out)
    else if (TEST_FILE.test(name)) out.push(full)
  }
  return out
}

// 把 mock 的模块标识归一成可比较的绝对路径（忽略 .ts/.tsx/.js 与 /index 的写法差异）。
function normalizeModuleId(file, spec) {
  if (!spec.startsWith('.')) return spec
  let target = resolve(dirname(file), spec)
  target = target.replace(/\.(m|c)?[jt]sx?$/, '').replace(/\/index$/, '')
  return relative(ROOT, target).split(sep).join('/')
}

// 取一次 `vi.mock(` 调用从起始到配对右括号之间的文本。
function readCallBody(source, startIndex) {
  const open = source.indexOf('(', startIndex)
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    const char = source[i]
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return source.slice(startIndex, i + 1)
    }
  }
  return source.slice(startIndex)
}

const occurrences = new Map()
for (const root of SCAN_ROOTS) {
  let files
  try {
    files = walk(join(ROOT, root))
  } catch {
    continue
  }
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/vi\.mock\s*\(/g)) {
      const body = readCallBody(source, match.index)
      const spec = body.match(/vi\.mock\s*\(\s*['"]([^'"]+)['"]/)?.[1]
      if (!spec) continue
      const target = normalizeModuleId(file, spec)
      // 异步 factory 引入共享替身属于正确写法，不计入内联。
      if (/await\s+import\s*\(/.test(body)) continue
      const entry = occurrences.get(target) ?? new Set()
      entry.add(relative(ROOT, file).split(sep).join('/'))
      occurrences.set(target, entry)
    }
  }
}

const inlineMocks = new Map()
for (const [target, files] of [...occurrences.entries()].sort()) {
  if (files.size > 1) inlineMocks.set(target, [...files].sort())
}

const problems = []
for (const [target, files] of inlineMocks) {
  problems.push(`${target} 被 ${files.length} 个测试文件各自内联 mock：${files.join('、')}`)
}

if (problems.length > 0) {
  console.error('重复内联模块替身检查失败（关闭隔离时会实例错配）：')
  for (const problem of problems) console.error(`  - ${problem}`)
  console.error(
    '修复：把替身收敛到 apps/web/src/test/*_double.ts（单例 vi.fn），测试改用 ' +
      "vi.mock(spec, async () => { const { endpointsMock } = await import('.../test/endpoints_double'); return endpointsMock })。",
  )
  process.exitCode = 1
} else {
  const total = [...occurrences.values()].reduce((sum, files) => sum + files.size, 0)
  console.log(`模块替身注册检查通过：${total} 处内联 vi.mock，无跨文件重复注册`)
}
