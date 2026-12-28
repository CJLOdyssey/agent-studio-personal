#!/usr/bin/env node
// Guard against NEW duplicate inline module mocks across test files.
//
// 关闭隔离（vitest `--isolate=false`）时同一模块图被复用：若两个测试文件各自对同一模块
// 注册 `vi.mock` 内联 factory，第二次注册会生成新的替身实例，而已加载的组件仍持有旧实例，
// 测试里 `mockResolvedValue` 全部写进组件不读的那份替身，表现为后执行文件整体失败
// （任务 138 即此故障）。正确做法是把替身收敛到一个模块（单例 vi.fn），
// 各测试文件用异步 factory `await import(...)` 引入。
//
// 规则：同一模块被多文件内联 mock 视为问题，但仅对“新增”报红——
// 存量重复记录在 scripts/duplicate_module_mocks_baseline.json，新增文件加入同一模块即失败。
// 收敛某处后可用 `--write-baseline` 重写基线（只会收窄债务清单）。
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

const ROOT = process.cwd()
const SCAN_ROOTS = ['apps/web/src', 'apps/api/src', 'apps/worker/src']
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage', '.turbo', 'test-results'])
const TEST_FILE = /\.(test|spec|integration\.test)\.[cm]?[jt]sx?$/
const BASELINE_PATH = join(ROOT, 'scripts/duplicate_module_mocks_baseline.json')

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

const baseline = (() => {
  try {
    return JSON.parse(readFileSync(BASELINE_PATH, 'utf8'))
  } catch {
    return { modules: {} }
  }
})()

if (process.argv.includes('--write-baseline')) {
  const modules = {}
  for (const [target, files] of inlineMocks) modules[target] = files
  mkdirSync(dirname(BASELINE_PATH), { recursive: true })
  writeFileSync(
    BASELINE_PATH,
    `${JSON.stringify(
      {
        note: '关闭隔离时同一模块被多文件内联 mock 会实例错配；下列为存量债务，新增即失败。收敛一处后可用 --write-baseline 收窄。',
        modules,
      },
      null,
      2,
    )}\n`,
  )
  const count = [...inlineMocks.values()].reduce((sum, files) => sum + files.length, 0)
  console.log(`基线已写入：${Object.keys(modules).length} 个模块 / ${count} 处存量内联`)
  process.exit(0)
}

const problems = []
const stale = []
for (const [target, files] of inlineMocks) {
  const allowed = new Set(baseline.modules?.[target] ?? [])
  const added = files.filter((file) => !allowed.has(file))
  if (added.length > 0) {
    problems.push(`${target} 新增内联 mock：${added.join('、')}（现有 ${files.length} 个文件）`)
  }
}
for (const target of Object.keys(baseline.modules ?? {})) {
  if (!inlineMocks.has(target)) stale.push(`${target}（已全部收敛，可从基线移除）`)
}

if (problems.length > 0) {
  console.error('重复内联模块替身检查失败（关闭隔离时会实例错配）：')
  for (const problem of problems) console.error(`  - ${problem}`)
  console.error(
    '修复：把替身收敛到单一模块（导出单例 vi.fn），测试用 vi.mock(spec, async () => { ... await import(...) })；' +
      '若确属存量债务，需要显式登记理由后运行 --write-baseline。',
  )
  process.exitCode = 1
} else {
  console.log(
    `模块替身注册检查通过：${inlineMocks.size} 个模块存在存量重复内联，无新增；` +
      `共 ${[...inlineMocks.values()].reduce((sum, files) => sum + files.length, 0)} 处待收敛`,
  )
  for (const item of stale) console.log(`提示：${item}`)
}
