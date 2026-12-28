#!/usr/bin/env node
/**
 * 页面像素基线的指纹清单。
 *
 * 这份清单不回答「这张图还代表产品吗」（那是 95 条人工签署的职责），它回答的是
 * 「这张图还是上一张吗」：每张 golden 的 sha256、采集视口、采集方式都记在这儿，
 * 图被悄悄重截就会在 diff 里暴露。
 *
 * 两种状态，界线是「谁在断言什么」：
 *   machine            —— 从当前已验收的实现采下来的快照，只说明「当时长这样」；
 *   human              —— 字节发生变化后，有人看过差异并明确接受，才允许升到这一档。
 * 所以：**已登记且字节变化的图不能自动覆盖**。重截必须先说明理由
 * （`--accept "用户拍板的原话"`），否则拒绝写入——像素门槛的意义就在于它不能自己变绿。
 *
 * 用法：
 *   node scripts/visual_pages_manifest.mjs                     # 新增图入册；字节变化的图拒绝入册
 *   node scripts/visual_pages_manifest.mjs --accept "文案"      # 显式接受变化的图
 *   node scripts/visual_pages_manifest.mjs --check             # 只校验（CI 用），不写文件
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { decodePng, diffPixels } from './png_pixels.mjs'

import {
  PAGES_DIR,
  browserStamp,
  captureTargets,
  launchOptions,
  loadPlaywright,
  loadRegistry,
} from './visual_screens.mjs'

const args = process.argv.slice(2)
const readFlag = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const checkOnly = args.includes('--check')
const acceptedBy = readFlag('--accept')
const REPO = join(new URL('.', import.meta.url).pathname, '..')
const MANIFEST = join(PAGES_DIR, 'manifest.json')
const registry = loadRegistry()

const previous = existsSync(MANIFEST)
  ? JSON.parse(readFileSync(MANIFEST, 'utf8'))
  : { version: 1, capture: {}, entries: [] }
const previousByPath = new Map((previous.entries ?? []).map((entry) => [entry.path, entry]))

const THRESHOLD = { tolerance_per_channel: 12, ratio: 0.001 }

/**
 * 拿签过的那一版图（HEAD）来和磁盘上的新图做像素比较。
 *
 * 为什么不是比 sha256：同一版本浏览器重采同一页面，PNG 字节仍会有 ≤2/255 的抖动，
 * 按字节判就等于逼人每次重采都重新签署 30 张——签的还是一样的图。签署该判的是
 * 「画面有没有变」，像素比才对应这件事；超出阈值才要求人拍板。
 */
const headImage = (name) =>
  spawnSync('git', ['show', `HEAD:docs/visual_baselines/pages/${name}`], {
    cwd: REPO,
    maxBuffer: 64 * 1024 * 1024,
  }).stdout

const pixelDelta = (name, current) => {
  const prior = headImage(name)
  if (!prior?.length) return null
  try {
    return diffPixels(decodePng(prior), decodePng(current), THRESHOLD.tolerance_per_channel)
  } catch {
    return null
  }
}

const imgSize = (buffer) => ({
  width: buffer.readUInt32BE(16),
  height: buffer.readUInt32BE(20),
})

const captureResults = existsSync(join(PAGES_DIR, 'capture_results.json'))
  ? JSON.parse(readFileSync(join(PAGES_DIR, 'capture_results.json'), 'utf8'))
  : {}
const browserOfResults = captureResults.browser ?? previous.capture?.browser ?? null

const entries = []
const added = []
const changed = []
const missing = []
for (const target of captureTargets(registry)) {
  const name = target.file
  const file = join(PAGES_DIR, name)
  if (!existsSync(file)) {
    missing.push(name)
    continue
  }
  const buffer = readFileSync(file)
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const { width: px, height: py } = imgSize(buffer)
  const prior = previousByPath.get(name)
  const withinTolerance = prior && prior.sha256 !== sha256 ? pixelDelta(name, buffer) : null
  const samePicture = Boolean(
    withinTolerance && !withinTolerance.sizeMismatch && withinTolerance.ratio <= THRESHOLD.ratio,
  )
  const entry = {
    path: name,
    screen: target.screen,
    ...(target.kind === 'state' ? { state: target.state } : {}),
    route: target.route,
    viewport: `${target.width}x${target.height}@1x`,
    theme: target.theme,
    pixels: `${px}x${py}`,
    sha256,
    captured_by: 'scripts/visual_pages_capture.mjs',
    ...(prior
      ? {
          signature_kind:
            prior.sha256 === sha256 || samePicture ? prior.signature_kind : 'pending_acceptance',
          accepted_by: prior.sha256 === sha256 || samePicture ? prior.accepted_by : undefined,
          accepted_at: prior.sha256 === sha256 || samePicture ? prior.accepted_at : undefined,
          ...(samePicture
            ? { byte_jitter: Number(withinTolerance.ratio.toFixed(6)) }
            : prior.sha256 === sha256 && prior.byte_jitter !== undefined
              ? { byte_jitter: prior.byte_jitter }
              : {}),
        }
      : { signature_kind: 'machine' }),
  }
  if (!prior) added.push(name)
  else if (prior.sha256 !== sha256 && !samePicture) changed.push(name)
  if (acceptedBy && entry.signature_kind !== 'human') {
    entry.signature_kind = 'human'
    entry.accepted_by = acceptedBy
    entry.accepted_at = new Date().toISOString().slice(0, 10)
  }
  entries.push(entry)
}

const report = {
  version: 1,
  $description:
    '页面像素基线指纹。sha256 变化必须先 --accept 说明理由（通常是用户看过改前/改后截图并拍板），否则本清单保持 pending_acceptance，守卫会红。',
  capture: {
    script: 'scripts/visual_pages_capture.mjs',
    browser: browserOfResults,
    device_scale_factor: 1,
    animations: 'disabled',
    frozen_now: '2026-12-06T10:00:00+08:00',
    api: '页面全部 /v1/** 由 scripts/visual_screens.mjs 的桩应答，不连真后端',
    states: '关键态由 scripts/visual_states.mjs 按 screens.json 的 entry 触发',
  },
  threshold: { tolerance_per_channel: 12, ratio: 0.001 },
  entries,
}

if (checkOnly) {
  const problems = []
  const current = browserStamp(launchOptions(loadPlaywright()))
  const recorded = report.capture.browser
  // 静态检查跑在没有浏览器的环境里（例如 CI 的 quality-gate 只装依赖、不装浏览器），
  // 此时 current.version 为 null：只校验「清单记了版本」，同源的严格断言留在采集端
  // （visual_diff_changed.mjs 比到不同源直接 exit 2），否则静态检查会因为环境没浏览器而红。
  if (!recorded) problems.push('清单没有记录采集用的浏览器版本，无法判断是否同源')
  else if (
    current.version !== null &&
    (recorded.version !== current.version || recorded.channel !== current.channel)
  )
    problems.push(
      `浏览器不同源：清单记录 ${recorded.channel}@${recorded.version}，当前环境 ` +
        `${current.channel}@${current.version}——像素门禁只在同版本下成立，请先对齐再比`,
    )
  if (missing.length) problems.push(`缺图：${missing.join('、')}`)
  if (added.length) problems.push(`未入册：${added.join('、')}`)
  if (changed.length) problems.push(`字节变化未登记：${changed.join('、')}`)
  for (const entry of entries) {
    const expected = /^(\d+)x(\d+)@\d+(?:\.\d+)?x$/.exec(entry.viewport)
    if (!expected) {
      problems.push(`${entry.path} viewport 无法解析：${entry.viewport}`)
      continue
    }
    const [px, py] = entry.pixels.split('x').map(Number)
    if (px !== Number(expected[1]) || py !== Number(expected[2])) {
      problems.push(`${entry.path} 像素 ${entry.pixels} 与视口 ${entry.viewport} 不符`)
    }
    const stale =
      entry.signature_kind === 'pending_acceptance' || entry.signature_kind === undefined
    if (stale) problems.push(`${entry.path} 尚未被接受（pending_acceptance）`)
  }
  console.log(
    `页面基线清单：${entries.length} 条，未入册 ${added.length}、变化 ${changed.length}、缺失 ${missing.length}`,
  )
  if (problems.length) {
    for (const problem of problems) console.log(`  × ${problem}`)
    process.exit(1)
  }
  console.log('  ✓ 与磁盘一致，且全部已接受')
  process.exit(0)
}

if (changed.length && !acceptedBy) {
  console.log(`拒绝写入：以下 ${changed.length} 张图的字节变了，但没有说明理由`)
  for (const name of changed) console.log(`  × ${name}`)
  console.log('确认过改前/改后（并有用户拍板）后重跑：--accept "用户原话或理由"')
  process.exit(1)
}

writeFileSync(MANIFEST, `${JSON.stringify(report, null, 2)}\n`)
console.log(
  `写入 ${MANIFEST}：${entries.length} 条（新增 ${added.length}，接受变化 ${changed.length}）`,
)
if (added.length) {
  console.log('新增条目以 machine 快照入册；一旦字节变化就会退回 pending_acceptance')
}
