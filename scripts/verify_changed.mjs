#!/usr/bin/env node
/**
 * 按改动范围跑最小验证集。
 *
 * 背景：把「改一行样式也跑全量 test + typecheck + build」当成纪律，实际结果是小改动
 * 要等五六分钟，人反而更愿意跳过验证。真正的纪律是**按改动类型跑对应的检查**，
 * 把全量留给 CI。
 *
 * 本脚本从 `git diff` 拿到改动文件，按桶决定动作：
 *   - 任何 TS/TSX/MJS 改动：prettier --check + oxlint + 对应项目 tsc（增量）
 *   - CSS 改动：跑 `apps/web/src/lib` 的守卫全集（守卫几乎都在扫 CSS）
 *   - 改动的 ts/tsx 有同名 `.test.*`：跑该测试文件
 *   - openapi / design_tokens 改动：跑契约与令牌一致性检查
 *   - `--build` 显式要求时才构建（构建属于发布级验证，不进默认路径）
 *
 * 用法：
 *   node scripts/verify_changed.mjs              # 工作区 + 未推送提交
 *   node scripts/verify_changed.mjs --base HEAD~1
 *   node scripts/verify_changed.mjs --build      # 额外构建前端
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const argv = process.argv.slice(2)
const baseIndex = argv.indexOf('--base')
const BASE = baseIndex === -1 ? 'origin/develop' : (argv[baseIndex + 1] ?? 'origin/develop')
const WITH_BUILD = argv.includes('--build')

function sh(command, args, { allowFailure = false, cwd = REPO } = {}) {
  const started = Date.now()
  try {
    const output = execFileSync(command, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, FORCE_COLOR: '0' },
    })
    return { ok: true, output, ms: Date.now() - started }
  } catch (error) {
    const failure = error
    const output = `${failure.stdout ?? ''}${failure.stderr ?? ''}`
    if (allowFailure) return { ok: false, output, ms: Date.now() - started }
    return { ok: false, output, ms: Date.now() - started, fatal: true }
  }
}

function changedFiles() {
  const tracked = sh('git', ['diff', '--name-only', '--diff-filter=ACMR', `${BASE}...HEAD`], {
    allowFailure: true,
  })
  const working = sh('git', ['diff', '--name-only', '--diff-filter=ACMR', 'HEAD'], {
    allowFailure: true,
  })
  const untracked = sh('git', ['ls-files', '--others', '--exclude-standard'], {
    allowFailure: true,
  })
  const files = new Set()
  for (const block of [tracked, working, untracked]) {
    for (const line of block.output.split('\n')) {
      const file = line.trim()
      if (file) files.add(file)
    }
  }
  return [...files].sort()
}

const files = changedFiles()
if (files.length === 0) {
  console.log(`相对 ${BASE} 没有改动，跳过验证。`)
  process.exit(0)
}

const isWebTs = (f) => /^apps\/web\/src\/.*\.(ts|tsx)$/.test(f)
const isWebCss = (f) => /^apps\/web\/src\/.*\.css$/.test(f)
const isApiTs = (f) => /^apps\/api\/src\/.*\.ts$/.test(f)
const isWorkerTs = (f) => /^apps\/worker\/src\/.*\.ts$/.test(f)
const isScript = (f) => /^scripts\/.*\.mjs$/.test(f)

const lintable = files.filter((f) => /\.(ts|tsx|mjs)$/.test(f))
// 与仓库 format:check 口径一致：docs 下的 Markdown 不参与 prettier 校验；docs 下的原型 HTML 与
// 基线清单本就是非 prettier 原始格式（format:check 也不包含 docs/**），纳入会让任何原型改动必红。
const prettierable = files.filter(
  (f) => !f.startsWith('docs/') && /\.(ts|tsx|mjs|json|css|html|yaml|yml)$/.test(f),
)
const webTs = files.filter(isWebTs)
const webCss = files.filter(isWebCss)
const apiTs = files.filter(isApiTs)
const workerTs = files.filter(isWorkerTs)
const scripts = files.filter(isScript)

const steps = []

if (prettierable.length) {
  steps.push({
    label: `prettier（${prettierable.length} 个改动文件）`,
    run: () => sh('npx', ['prettier', '--check', ...prettierable]),
  })
}
if (lintable.length) {
  steps.push({
    label: `oxlint（${lintable.length} 个改动文件）`,
    run: () => sh('npx', ['oxlint', ...lintable]),
  })
}
if (webTs.length || webCss.length) {
  steps.push({
    label: 'tsc apps/web（incremental）',
    run: () => sh('npx', ['tsc', '-p', 'apps/web', '--noEmit', '--incremental']),
  })
}
if (apiTs.length) {
  steps.push({
    label: 'tsc apps/api',
    run: () => sh('npx', ['tsc', '-p', 'apps/api', '--noEmit', '--incremental']),
  })
}
if (workerTs.length) {
  steps.push({
    label: 'tsc apps/worker',
    run: () => sh('npx', ['tsc', '-p', 'apps/worker', '--noEmit', '--incremental']),
  })
}

// 改动的源码若带同名测试，只跑那一个；CSS 改动则跑守卫全集（守卫主要扫样式）。
const relatedTests = []
for (const file of [...webTs, ...apiTs, ...workerTs]) {
  if (/\.test\.(ts|tsx)$/.test(file)) {
    relatedTests.push(file)
    continue
  }
  for (const ext of ['ts', 'tsx']) {
    const candidate = file.replace(/\.(ts|tsx)$/, `.test.${ext}`)
    if (existsSync(resolve(REPO, candidate))) relatedTests.push(candidate)
  }
}
if (webCss.length) {
  // 只跑「真的在读 CSS」的守卫：读文件内容判定，避免手工维护名单与全量空跑。
  const guardDir = resolve(REPO, 'apps/web/src/lib')
  const cssGuards = readdirSync(guardDir)
    .filter((name) => /\.test\.(ts|tsx)$/.test(name))
    .filter((name) => /\.css/.test(readFileSync(resolve(guardDir, name), 'utf8')))
    .map((name) => `apps/web/src/lib/${name}`)
  steps.push({
    label: cssGuards.length
      ? `样式守卫（${cssGuards.length} 个读 CSS 的守卫）`
      : 'web 样式守卫全集（src/lib）',
    run: () =>
      cssGuards.length
        ? sh('node', ['./node_modules/vitest/vitest.mjs', 'run', ...cssGuards, '--isolate=false'])
        : sh('node', [
            './node_modules/vitest/vitest.mjs',
            'run',
            'apps/web/src/lib',
            '--isolate=false',
          ]),
  })
} else if (relatedTests.length) {
  steps.push({
    label: `定向测试（${relatedTests.length} 个）`,
    run: () => sh('node', ['./node_modules/vitest/vitest.mjs', 'run', ...relatedTests]),
  })
}

if (files.some((f) => f === 'docs/openapi.yaml')) {
  steps.push({ label: 'api:types:check', run: () => sh('pnpm', ['run', 'api:types:check']) })
}
if (files.some((f) => f === 'docs/design_tokens.json')) {
  steps.push({ label: 'tokens:check', run: () => sh('pnpm', ['run', 'tokens:check']) })
}
if (scripts.length) {
  steps.push({
    label: `node --check（${scripts.length} 个脚本）`,
    run: () => {
      for (const file of scripts) {
        const result = sh('node', ['--check', file])
        if (!result.ok) return result
      }
      return { ok: true, output: '', ms: 0 }
    },
  })
}
if (WITH_BUILD) {
  steps.push({
    label: 'vite build（apps/web）',
    run: () => sh('npx', ['vite', 'build'], { cwd: resolve(REPO, 'apps/web') }),
  })
}

console.log(`改动 ${files.length} 个文件，相对 ${BASE}；执行 ${steps.length} 步\n`)
let failed = null
const totalStart = Date.now()
for (const step of steps) {
  const result = step.run()
  const seconds = (result.ms / 1000).toFixed(1)
  if (result.ok) {
    console.log(`  ✓ ${step.label}  ${seconds}s`)
  } else {
    console.log(`  × ${step.label}  ${seconds}s`)
    failed = { step, result }
    break
  }
}
const totalSeconds = ((Date.now() - totalStart) / 1000).toFixed(1)

if (failed) {
  console.error(`\n失败步骤：${failed.step.label}\n`)
  console.error(failed.result.output.trim().slice(0, 6000))
  console.error(`\n总耗时 ${totalSeconds}s（停在第一个失败步骤）`)
  process.exit(1)
}
console.log(`\n全部通过，总耗时 ${totalSeconds}s`)
