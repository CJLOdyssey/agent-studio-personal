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
 * 两种比对目标，用途不同：
 *  - **对 golden**（默认）：`docs/visual_baselines/pages` 是人工签署过的像素基线，只在
 *    与采集机同源的环境里有意义（本机/云主机）。
 *  - **对基线版本的截图**（`--against`）：把同一份 CI 环境里「基线提交」与「当前提交」各采一遍
 *    再比。这条路不吃字体/浏览器/Freetype 的环境差异——两端由同一台机器画出来，字形噪声互相
 *    抵消；CI 用它，才不会被「CI 装 Noto CJK、采集机装文泉驿」这类基建差异刷成一片假阳性。
 *
 * 用法：
 *   node scripts/visual_diff_changed.mjs --check            # 只打印受影响屏（CI 用它决定要不要装浏览器）
 *   node scripts/visual_diff_changed.mjs                    # 检测 + 采集 + 与 golden 比对
 *   node scripts/visual_diff_changed.mjs --base origin/main # 指定基线引用
 *   node scripts/visual_diff_changed.mjs --all              # 忽略变更检测，全屏比对
 *   node scripts/visual_diff_changed.mjs --capture-only --out tmp/visual_diff/head
 *   node scripts/visual_diff_changed.mjs --against tmp/visual_diff/base --out tmp/visual_diff/head
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { decodePng, diffPixels, encodePng } from './png_pixels.mjs'
import {
  PAGES_DIR,
  REPO,
  loadRegistry,
  screensForFiles,
  targetsForScreens,
} from './visual_screens.mjs'

const args = process.argv.slice(2)
const readFlag = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const checkOnly = args.includes('--check')
const all = args.includes('--all')
const captureOnly = args.includes('--capture-only')
const allowNewStates =
  args.includes('--allow-new-states') || process.env.VISUAL_DIFF_ALLOW_NEW_STATES === '1'
const compareOnly = args.includes('--compare-only')
const againstDir = readFlag('--against', null)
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
const baseStateNames = (() => {
  if (!allowNewStates) return new Set()
  try {
    const raw = git('show', `${resolveBase()}:docs/visual_baselines/pages/screens.json`)
    return new Set((JSON.parse(raw).states ?? []).map((state) => state.name))
  } catch {
    return new Set()
  }
})()
const explicitScreens = (readFlag('--screens', '') ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean)

/**
 * 只比对两份已经采好的截图（两个目录），采集端由 CI 分两次跑。
 * 这条路是给「基线提交 vs 当前提交」用的：两端由同一台机器、同一份字体画出来，
 * 字体/Freetype 的环境差异互相抵消，噪声floor 是 0（实测 30 张 maxΔ=0）。
 */
if (compareOnly) {
  const left = readFlag('--against', null)
  const right = readFlag('--out', null)
  if (!left || !right) {
    console.error('--compare-only 需要 --against <基线截图目录> 与 --out <当前截图目录>')
    process.exit(64)
  }
  const names = explicitScreens.length
    ? explicitScreens
    : registry.screens.map((screen) => screen.name)
  const diffDir = join(right, 'diff')
  const rows = []
  for (const target of targetsForScreens(names, registry)) {
    const expected = join(left, target.file)
    const actual = join(right, target.file)
    const row = {
      screen: target.screen,
      ...(target.state ? { state: target.state } : {}),
      width: target.width,
      expected,
      actual,
      ratio: null,
    }
    if (!existsSync(expected) || !existsSync(actual)) {
      row.status = 'missing'
      rows.push(row)
      console.log(
        `  ${target.name.padEnd(32)} 缺图（基线 ${existsSync(expected)}／当前 ${existsSync(actual)}），按失败处理`,
      )
      continue
    }
    const diff = diffPixels(decodePng(readFileSync(expected)), decodePng(readFileSync(actual)), {
      tolerance,
      diffImage: true,
    })
    row.ratio = Number(diff.ratio.toFixed(6))
    row.changed_pixels = diff.changed
    row.total_pixels = diff.total
    row.max_delta = diff.maxDelta
    row.bbox = diff.bbox
    row.size_mismatch = diff.sizeMismatch
    row.status = diff.ratio > threshold ? 'changed' : 'same'
    if (diff.image) {
      mkdirSync(diffDir, { recursive: true })
      writeFileSync(join(diffDir, target.file), encodePng(diff.image))
    }
    console.log(
      `  ${target.name.padEnd(32)} ratio=${(diff.ratio * 100).toFixed(3)}% ` +
        `changed=${diff.changed} maxΔ=${diff.maxDelta} → ${row.status}`,
    )
    rows.push(row)
  }
  const bad = rows.filter((row) => row.status !== 'same')
  writeFileSync(
    join(right, 'compare_report.json'),
    `${JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        mode: 'against-base-commit',
        baseline_shots: left,
        current_shots: right,
        tolerance,
        threshold,
        total: rows.length,
        changed: rows.filter((row) => row.status === 'changed').length,
        failed: bad.length,
        results: rows,
      },
      null,
      2,
    )}\n`,
  )
  console.log(
    `\n比对 ${rows.length} 张（基线与当前两版截图，同机同字体）：` +
      `变化 ${rows.filter((row) => row.status === 'changed').length} 张，失败 ${bad.length} 张` +
      `（阈值 ${(threshold * 100).toFixed(2)}%，容差 ${tolerance}/255）`,
  )
  const missing = rows.filter((row) => row.status === 'missing')
  if (missing.length) {
    // 缺图说明采集那一段没跑成功（目录空、屏幕名打错、构建失败）。
    // 这不是视觉回归，必须用独立退出码报出来，否则会被「本次改了 golden」的豁免吞掉。
    console.error(`缺 ${missing.length} 张截图，比对不成立——先修采集，再看视觉。`)
    process.exit(3)
  }
  if (bad.length) {
    console.log(`差异图：${diffDir}/`)
    process.exit(1)
  }
  process.exit(0)
}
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

const affected = explicitScreens.length
  ? { screens: explicitScreens, reason: '--screens 显式指定' }
  : all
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
// --capture-only / --against 下 outDir 就是截图目录本身（两端各自一个目录）；
// 对 golden 的路径保持 tmp/visual_diff/actual，历史证据目录不变。
const flat = captureOnly || Boolean(againstDir)
const actualDir = flat ? outDir : join(outDir, 'actual')
const diffDir = join(outDir, 'diff')
mkdirSync(actualDir, { recursive: true })

// --actual <dir>：不采集，直接拿一份已有截图（CI 上一段采好的 head）与 golden 比对。
// 用途：校验 golden 是否与 HEAD 渲染同步，而不重复采一遍。
const actualOverride = readFlag('--actual', '')

const { BASE_URL, browserStamp, captureScreen, launchOptions, loadPlaywright } =
  await import('./visual_screens.mjs')
const { captureState } = await import('./visual_states.mjs')
const stateByName = new Map((registry.states ?? []).map((state) => [state.name, state]))
const chromium = loadPlaywright()
const launch = launchOptions(chromium)
console.log(`browser: ${launch.executablePath ?? 'playwright-default'}`)
const manifest = JSON.parse(readFileSync(join(PAGES_DIR, 'manifest.json'), 'utf8'))
const recorded = manifest.capture?.browser
const current = browserStamp(launch)
// 对 golden 才要求浏览器同源：golden 是别的环境画的。两端都在本机现采时（--against），
// 版本一致由构造保证，不需要也不应该再拿清单里的戳去卡。
if (
  !flat &&
  !actualOverride &&
  recorded &&
  (recorded.version !== current.version || recorded.channel !== current.channel)
) {
  console.error(
    `浏览器不同源：golden 由 ${recorded.channel}@${recorded.version} 采集，当前 ${current.channel}@${current.version}。` +
      '跨版本比较只会得到假阳性，先对齐浏览器版本再跑（清单见 docs/visual_baselines/pages/manifest.json）。',
  )
  process.exit(2)
}
const browser = actualOverride ? null : await chromium.launch(launch)
const results = []
try {
  for (const target of targetsForScreens(affected.screens, registry)) {
    const file = actualOverride ? join(actualOverride, target.file) : join(actualDir, target.file)
    if (actualOverride && !existsSync(file)) {
      results.push({
        screen: target.screen,
        ...(target.state ? { state: target.state } : {}),
        width: target.width,
        actual: file,
        status: 'missing-actual',
        ratio: null,
      })
      console.log(`  ${target.name.padEnd(32)} 缺已有截图 ${file}，按失败处理`)
      continue
    }
    let { layout, errors } = actualOverride
      ? { layout: { scrollWidth: 0, innerWidth: 0 }, errors: [] }
      : target.kind === 'state'
        ? await captureState(
            browser,
            stateByName.get(target.state),
            target.width,
            target.height,
            file,
          )
        : await captureScreen(browser, target, target.width, target.height, file)
    // 基线段采集时，本次新增的关键态在旧实现里还没有对应元素，目标态必然等待超时。
    // 这类错误由“当前提交已登记 golden”承担签署，不让基线旧页面把它刷成假红。
    if (
      captureOnly &&
      allowNewStates &&
      target.kind === 'state' &&
      !baseStateNames.has(target.state) &&
      errors.length
    ) {
      console.log(
        `    基线段未注册 ${target.state}，忽略旧实现缺少目标元素的错误：${errors.join('；')}`,
      )
      errors = []
    }
    if (captureOnly) {
      const overflow = layout.scrollWidth > layout.innerWidth + 1
      results.push({
        screen: target.screen,
        ...(target.state ? { state: target.state } : {}),
        width: target.width,
        actual: file,
        horizontal_overflow: overflow,
        errors,
      })
      console.log(
        `  ${target.name.padEnd(32)} 已采 → ${file} scroll=${layout.scrollWidth}` +
          ` overflow=${overflow} errors=${errors.length}`,
      )
      continue
    }
    const golden = join(againstDir ?? PAGES_DIR, target.file)
    const result = {
      screen: target.screen,
      ...(target.state ? { state: target.state } : {}),
      width: target.width,
      golden: againstDir
        ? `${againstDir}/${target.file}`
        : `docs/visual_baselines/pages/${target.file}`,
      actual: `${actualDir}/${target.file}`,
      horizontal_overflow: layout.scrollWidth > layout.innerWidth + 1,
      errors,
    }
    if (!existsSync(golden)) {
      result.status = 'missing-golden'
      result.ratio = null
      results.push(result)
      console.log(`  ${target.name.padEnd(32)} 缺 golden，按失败处理`)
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
      writeFileSync(join(diffDir, target.file), encodePng(diff.image))
    }
    console.log(
      `  ${target.name.padEnd(32)} ratio=${(diff.ratio * 100).toFixed(3)}% ` +
        `changed=${diff.changed} maxΔ=${diff.maxDelta} → ${result.status}`,
    )
    results.push(result)
  }
} finally {
  if (browser) await browser.close()
}

if (captureOnly) {
  const over = results.filter((item) => item.horizontal_overflow)
  const errs = results.filter((item) => item.errors.length)
  console.log(
    `\n采集 ${results.length} 张 → ${actualDir}（横向溢出 ${over.length} 张，控制台错误 ${errs.length} 张）`,
  )
  // 关键态没触发成功时画面会停在默认态，两端同机比对反而会互相抵消成“未变”，
  // 所以采集阶段就把 errors 判红，别让它流到比对阶段。
  process.exit(errs.length ? 1 : 0)
}

const baseUrl = BASE_URL()
const failed = results.filter(
  (item) =>
    item.status === 'changed' ||
    item.status === 'missing-golden' ||
    item.status === 'missing-actual' ||
    item.errors.length,
)
const report = {
  generated_at: new Date().toISOString(),
  base,
  server: baseUrl,
  changed_files: changedFiles,
  reason: affected.reason,
  screens: affected.screens,
  states: affected.states ?? [],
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
