#!/usr/bin/env node
/**
 * 视觉基线一条命令实时同步。
 *
 * 解决的问题：golden（docs/visual_baselines/pages）此前靠人记得重采，容易滞后于实现，
 * 变成「拿旧图当回归真值」。这条命令把「构建 → 起站 → 全屏重采 → 差异摘要 → 登记」
 * 串成一步，任何前端渲染改动同批跑一次，golden 就始终等于当前 HEAD 的渲染结果。
 *
 * 用法：
 *   pnpm run visual:sync              # 构建 + 重采 + 登记
 *   VISUAL_SYNC_SKIP_BUILD=1 pnpm run visual:sync   # dist 已是当前代码时跳过构建
 *
 * 差异图与摘要落 tmp/visual_sync/（不入版本库）。
 */
import { execFileSync, spawn } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'

import { decodePng, diffPixels, encodePng } from './png_pixels.mjs'
import { BASE_URL, loadRegistry } from './visual_screens.mjs'

const REPO = resolve(import.meta.dirname, '..')
const PAGES = join(REPO, 'docs/visual_baselines/pages')
const WORK = join(REPO, 'tmp/visual_sync')
const BEFORE = join(WORK, 'before')
const DIFF = join(WORK, 'diff')

function run(cmd, args, options = {}) {
  console.log(`$ ${cmd} ${args.join(' ')}`)
  execFileSync(cmd, args, { stdio: 'inherit', cwd: REPO, ...options })
}

async function waitFor(url, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`等待 ${url} 超时`)
}

// 1. 构建
if (!process.env.VISUAL_SYNC_SKIP_BUILD) {
  run('pnpm', [
    '--filter',
    '@agentstudio/contracts',
    '--filter',
    '@agentstudio/platform',
    'run',
    'build',
  ])
  run('pnpm', ['--filter', '@agentstudio/web', 'run', 'build'])
}

// 2. 备份旧 golden，用于出差异摘要
mkdirSync(BEFORE, { recursive: true })
mkdirSync(DIFF, { recursive: true })
for (const file of readdirSync(PAGES).filter((f) => f.endsWith('.png'))) {
  copyFileSync(join(PAGES, file), join(BEFORE, file))
}

// 3. 起 preview
const base = BASE_URL()
const port = new URL(base).port || '5299'
const preview = spawn(
  '../../node_modules/.bin/vite',
  ['preview', '--host', '127.0.0.1', '--port', port, '--strictPort'],
  {
    cwd: join(REPO, 'apps/web'),
    env: { ...process.env, VITE_API_PROXY_TARGET: 'http://127.0.0.1:1' },
    stdio: 'ignore',
  },
)

let failed = 0
try {
  await waitFor(base)

  // 4. 全屏重采
  run('node', ['scripts/visual_pages_capture.mjs', '--out', PAGES])
} finally {
  preview.kill('SIGTERM')
}

// 5. 差异摘要
const registry = loadRegistry()
const manifest = JSON.parse(readFileSync(join(PAGES, 'manifest.json'), 'utf8'))
const tolerance = manifest.threshold?.tolerance_per_channel ?? 12
const threshold = manifest.threshold?.ratio ?? 0.001
const rows = []
for (const screen of registry.screens) {
  for (const width of registry.widths) {
    const name = `${screen.name}_${width}.png`
    const before = join(BEFORE, name)
    const after = join(PAGES, name)
    if (!existsSync(before) || !existsSync(after)) {
      rows.push(`${name.padEnd(24)} 新图或缺图`)
      continue
    }
    const diff = diffPixels(decodePng(readFileSync(before)), decodePng(readFileSync(after)), {
      tolerance,
      diffImage: true,
    })
    rows.push(
      `${name.padEnd(24)} ratio=${(diff.ratio * 100).toFixed(3)}% ` +
        `${diff.ratio > threshold ? '已变' : '未变'}`,
    )
    if (diff.ratio > threshold && diff.image) {
      writeFileSync(join(DIFF, name), encodePng(diff.image))
    }
  }
}
console.log(`\n与同步前 golden 的差异（阈值 ${(threshold * 100).toFixed(2)}%）：`)
for (const row of rows) console.log(`  ${row}`)

// 6. 登记
run('node', [
  'scripts/visual_pages_manifest.mjs',
  '--accept',
  '随实现同步：pnpm run visual:sync 重采 HEAD 渲染并登记',
])

console.log(
  `\n完成。差异图 tmp/visual_sync/diff/，同步前图 tmp/visual_sync/before/。` +
    `\n提交前请把改前/改后图给用户过目（视觉变化需拍板），与实现改动同批提交。`,
)
if (failed) process.exitCode = failed
