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
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { PAGES_DIR, loadRegistry } from './visual_screens.mjs'

const args = process.argv.slice(2)
const readFlag = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const checkOnly = args.includes('--check')
const acceptedBy = readFlag('--accept')
const MANIFEST = join(PAGES_DIR, 'manifest.json')
const registry = loadRegistry()

const previous = existsSync(MANIFEST)
  ? JSON.parse(readFileSync(MANIFEST, 'utf8'))
  : { version: 1, capture: {}, entries: [] }
const previousByPath = new Map((previous.entries ?? []).map((entry) => [entry.path, entry]))

const imgSize = (buffer) => ({
  width: buffer.readUInt32BE(16),
  height: buffer.readUInt32BE(20),
})

const entries = []
const added = []
const changed = []
const missing = []
for (const screen of registry.screens) {
  for (const width of registry.widths) {
    const name = `${screen.name}_${width}.png`
    const file = join(PAGES_DIR, name)
    if (!existsSync(file)) {
      missing.push(name)
      continue
    }
    const buffer = readFileSync(file)
    const sha256 = createHash('sha256').update(buffer).digest('hex')
    const { width: px, height: py } = imgSize(buffer)
    const prior = previousByPath.get(name)
    const entry = {
      path: name,
      screen: screen.name,
      route: screen.route,
      viewport: `${width}x${registry.heights[String(width)] ?? 900}@1x`,
      theme: 'light',
      pixels: `${px}x${py}`,
      sha256,
      captured_by: 'scripts/visual_pages_capture.mjs',
      ...(prior
        ? {
            signature_kind: prior.sha256 === sha256 ? prior.signature_kind : 'pending_acceptance',
            accepted_by: prior.sha256 === sha256 ? prior.accepted_by : undefined,
            accepted_at: prior.sha256 === sha256 ? prior.accepted_at : undefined,
          }
        : { signature_kind: 'machine' }),
    }
    if (!prior) added.push(name)
    else if (prior.sha256 !== sha256) changed.push(name)
    if (acceptedBy && entry.signature_kind !== 'human') {
      entry.signature_kind = 'human'
      entry.accepted_by = acceptedBy
      entry.accepted_at = new Date().toISOString().slice(0, 10)
    }
    entries.push(entry)
  }
}

const report = {
  version: 1,
  $description:
    '页面像素基线指纹。sha256 变化必须先 --accept 说明理由（通常是用户看过改前/改后截图并拍板），否则本清单保持 pending_acceptance，守卫会红。',
  capture: {
    script: 'scripts/visual_pages_capture.mjs',
    device_scale_factor: 1,
    animations: 'disabled',
    frozen_now: '2026-12-06T10:00:00+08:00',
    api: '页面全部 /v1/** 由 scripts/visual_screens.mjs 的桩应答，不连真后端',
  },
  threshold: { tolerance_per_channel: 12, ratio: 0.001 },
  entries,
}

if (checkOnly) {
  const problems = []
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
