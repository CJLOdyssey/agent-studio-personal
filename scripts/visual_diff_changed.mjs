#!/usr/bin/env node
/**
 * 只对「改动的屏」跑像素 diff。
 *
 * 判定链：git 变更文件 → 屏注册表归属 → 只采这些屏 → 与 docs/visual_baselines/pages 下的
 * golden 逐像素比 → 超阈值失败并落差异图。
 *
 * 为什么不做全站：全站 30 张要 60+ 秒采集，而一次改动通常只碰一屏；全站跑会让每个 PR
 * 都付出同样的时间，最后大家就会想办法绕开它。全站留给发布前的显式重采（--all）。
 *
 * 用法：
 *   node scripts/visual_diff_changed.mjs --check           # 只打印受影响屏（CI 用它决定要不要装浏览器）
 *   node scripts/visual_diff_changed.mjs                   # 检测 + 采集 + 比对
 *   node scripts/visual_diff_changed.mjs --base origin/main # 指定基线引用
 *   node scripts/visual_diff_changed.mjs --all             # 忽略变更检测，全屏比对
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { decodePng, diffPixels, encodePng } from './png_pixels.mjs'
import { PAGES_DIR, REPO, loadRegistry, screensForFiles } from './visual_screens.mjs'

const args = process.argv.slice(2)
const readFlag = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const checkOnly = args.includes('--check')
const all = args.includes('--all')
const tolerance = Number(readFlag('--tolerance', '12'))
// 0.1% 是量出来的：同机连采两次的最大噪声是 0.003%（容差 12/255 下），而 P3 里最小的一次
// 真实视觉变化（知识库 1100 档 0.14%）必须能被抓到，所以阈值取两者之间。
const threshold = Number(readFlag('--threshold', '0.001'))
const outDir = join(REPO, readFlag('--out', 'tmp/visual_diff'))

const git = (...argv) => execFileSync('git', argv, { cwd: REPO, encoding: 'utf8' }).trim()

function resolveBase() {
  const explicit = readFlag('--base', process.env.VISUAL_DIFF_BASE)
  if (explicit) return explicit
  try {
    return git('merge-base', 'origin/develop', 'HEAD')
  } catch {
    return 'HEAD~1'
  }
}

const registry = loadRegistry()
let changedFiles = []
let base = null
if (all) {
  changedFiles = []
} else {
  base = resolveBase()
  // 与工作区比，而不是与 HEAD 比：本地改完还没提交时也要能先自证一遍，
  // CI 上是干净树，两者等价。
  changedFiles = [
    ...git('diff', '--name-only', `${base}`).split('\n'),
    ...git('ls-files', '--others', '--exclude-standard').split('\n'),
  ]
    .map((line) => line.trim())
    .filter(Boolean)
}

const affected = all
  ? { screens: registry.screens.map((screen) => screen.name), reason: '--all 指定全屏' }
  : screensForFiles(changedFiles, registry)

if (checkOnly) {
  console.log(
    JSON.stringify(
      {
        base,
        changed_files: changedFiles.length,
        screens: affected.screens,
        reason: affected.reason,
        unmapped: affected.unmapped,
      },
      null,
      2,
    ),
  )
  process.exit(0)
}

if (!affected.screens.length) {
  console.log(`基线 ${base} 起没有命中任何屏的 web 改动，跳过像素 diff。`)
  process.exit(0)
}

console.log(
  `基线 ${base ?? '(--all)'}，改动文件 ${changedFiles.length} 个 → 受影响屏 ` +
    `${affected.screens.join('、')}（${affected.reason}）`,
)

mkdirSync(outDir, { recursive: true })
const actualDir = join(outDir, 'actual')
const diffDir = join(outDir, 'diff')
mkdirSync(actualDir, { recursive: true })

const { BASE_URL, browserStamp, captureScreen, launchOptions, loadPlaywright } =
  await import('./visual_screens.mjs')
const chromium = loadPlaywright()
const launch = launchOptions(chromium)
console.log(`browser: ${launch.executablePath ?? 'playwright-default'}`)
const manifest = JSON.parse(readFileSync(join(PAGES_DIR, 'manifest.json'), 'utf8'))
const recorded = manifest.capture?.browser
const current = browserStamp(launch)
if (recorded && (recorded.version !== current.version || recorded.channel !== current.channel)) {
  console.error(
    `浏览器不同源：golden 由 ${recorded.channel}@${recorded.version} 采集，当前 ${current.channel}@${current.version}。` +
      '跨版本比较只会得到假阳性，先对齐浏览器版本再跑（清单见 docs/visual_baselines/pages/manifest.json）。',
  )
  process.exit(2)
}
const browser = await chromium.launch(launch)
const results = []
try {
  for (const name of affected.screens) {
    const screen = registry.screens.find((item) => item.name === name)
    for (const width of registry.widths) {
      const height = registry.heights[String(width)] ?? 900
      const file = join(actualDir, `${name}_${width}.png`)
      const { layout, errors } = await captureScreen(browser, screen, width, height, file)
      const golden = join(PAGES_DIR, `${name}_${width}.png`)
      const result = {
        screen: name,
        width,
        golden: `docs/visual_baselines/pages/${name}_${width}.png`,
        actual: `tmp/visual_diff/actual/${name}_${width}.png`,
        horizontal_overflow: layout.scrollWidth > layout.innerWidth + 1,
        errors,
      }
      if (!existsSync(golden)) {
        result.status = 'missing-golden'
        result.ratio = null
        results.push(result)
        console.log(`  ${`${name}_${width}`.padEnd(20)} 缺 golden，按失败处理`)
        continue
      }
      const diff = diffPixels(decodePng(readFileSync(golden)), decodePng(readFileSync(file)), {
        tolerance,
        diffImage: true,
      })
      result.ratio = Number(diff.ratio.toFixed(6))
      result.changed_pixels = diff.changed
      result.total_pixels = diff.total
      result.max_delta = diff.maxDelta
      result.bbox = diff.bbox
      result.size_mismatch = diff.sizeMismatch
      result.status = diff.ratio > threshold ? 'changed' : 'same'
      if (diff.image) {
        mkdirSync(diffDir, { recursive: true })
        writeFileSync(join(diffDir, `${name}_${width}.png`), encodePng(diff.image))
      }
      console.log(
        `  ${`${name}_${width}`.padEnd(20)} ratio=${(diff.ratio * 100).toFixed(3)}% ` +
          `changed=${diff.changed} maxΔ=${diff.maxDelta} → ${result.status}`,
      )
      results.push(result)
    }
  }
} finally {
  await browser.close()
}

const baseUrl = BASE_URL()
const failed = results.filter(
  (item) => item.status === 'changed' || item.status === 'missing-golden' || item.errors.length,
)
const report = {
  generated_at: new Date().toISOString(),
  base,
  server: baseUrl,
  changed_files: changedFiles,
  reason: affected.reason,
  screens: affected.screens,
  tolerance,
  threshold,
  total: results.length,
  changed: results.filter((item) => item.status === 'changed').length,
  failed: failed.length,
  results,
}
writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)

console.log(
  `\n比对 ${results.length} 张：变化 ${report.changed} 张，失败 ${report.failed} 张` +
    `（阈值 ${(threshold * 100).toFixed(2)}%，容差 ${tolerance}/255）`,
)
if (failed.length) {
  console.log('差异图：tmp/visual_diff/diff/')
  process.exitCode = 1
}
