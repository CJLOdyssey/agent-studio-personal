#!/usr/bin/env node
/**
 * 视觉基线机器复核。
 *
 * 人类签署回答的是「这张图还代表当前实现吗」，机器复核回答的是「这张图本身站得住吗」：
 * 文件在不在、指纹对不对、像素尺寸与声称的视口是否一致、有没有拿同一张图冒充两个状态。
 * 两者互相不可替代——机器看不出结构过时，人也看不出 sha256 被换。
 *
 * 本脚本只读清单与图片，产出报告；**不改签署状态**，人类签署不会被机器覆盖。
 *
 * 用法：
 *   node scripts/machine_check_visual_baselines.mjs            # 复核 + 写报告
 *   node scripts/machine_check_visual_baselines.mjs --json     # 只打印报告路径
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BASELINES = join(REPO, 'docs/visual_baselines')
const MANIFEST = join(BASELINES, 'manifest.json')
const REPORT = join(BASELINES, 'machine_check_report.json')

const args = process.argv.slice(2)
const jsonOnly = args.includes('--json')

/** PNG：签名 8 字节 + IHDR 长度/类型 8 字节后紧跟宽高（大端 uint32） */
function readPngSize(file) {
  const buffer = readFileSync(file)
  const signature = buffer.subarray(0, 8).toString('hex')
  if (signature !== '89504e470d0a1a0a') return null
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') return null
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

function expectedPixels(viewport) {
  const match = /^(\d+)x(\d+)@(\d+(?:\.\d+)?)x$/.exec(viewport ?? '')
  if (!match) return null
  const [, width, height, scale] = match
  return {
    width: Math.round(Number(width) * Number(scale)),
    height: Math.round(Number(height) * Number(scale)),
  }
}

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
const scope = new Set(manifest.scope ?? [])
const obsolete = new Set((manifest.obsolete ?? []).map((item) => item.path))
const entries = manifest.entries ?? []

const results = []
const hashGroups = new Map()
for (const entry of entries) {
  const file = join(BASELINES, entry.path)
  const problems = []
  let sha = null
  let size = null

  if (!existsSync(file)) {
    problems.push('文件不存在')
  } else {
    sha = createHash('sha256').update(readFileSync(file)).digest('hex')
    if (sha !== entry.sha256) problems.push('sha256 与清单不一致（图被替换或重采后未登记）')
    size = readPngSize(file)
    if (!size) {
      problems.push('不是可解析的 PNG（魔数或 IHDR 异常）')
    } else {
      const expected = expectedPixels(entry.viewport)
      if (!expected) {
        problems.push(`viewport 无法解析：${entry.viewport}`)
      } else if (entry.kind === 'clip') {
        // 裁剪样张不是整屏：像素必须落在视口内，且与登记的裁剪尺寸一致。
        if (size.width > expected.width || size.height > expected.height) {
          problems.push(
            `裁剪图 ${size.width}x${size.height} 超出声明视口 ${entry.viewport}（${expected.width}x${expected.height}）`,
          )
        }
        if (entry.crop && entry.crop !== `${size.width}x${size.height}`) {
          problems.push(`登记裁剪尺寸 ${entry.crop} 与实测 ${size.width}x${size.height} 不一致`)
        }
      } else if (size.width !== expected.width || size.height !== expected.height) {
        problems.push(
          `像素尺寸 ${size.width}x${size.height} 与声明视口 ${entry.viewport} 不符（应为 ${expected.width}x${expected.height}）`,
        )
      }
    }
  }

  if (!scope.has(entry.path.split('/')[0])) problems.push('目录不在清单 scope 内')
  if (obsolete.has(entry.path)) problems.push('该路径已被标记作废，不得继续当 golden')
  if (entry.theme !== 'light' && entry.theme !== 'dark') problems.push(`theme 非法：${entry.theme}`)

  const group = hashGroups.get(entry.sha256) ?? []
  group.push(entry.path)
  hashGroups.set(entry.sha256, group)

  results.push({
    path: entry.path,
    viewport: entry.viewport,
    theme: entry.theme,
    signed_by: entry.signed_by,
    signature_kind: entry.signature_kind,
    pixels: size ? `${size.width}x${size.height}` : null,
    ok: problems.length === 0,
    problems,
  })
}

for (const [hash, paths] of hashGroups) {
  if (paths.length < 2) continue
  for (const path of paths) {
    const item = results.find((entry) => entry.path === path)
    if (!item) continue
    item.ok = false
    item.problems.push(
      `同字节重复：${paths.filter((other) => other !== path).join('、')}（sha ${hash.slice(0, 12)}…）`,
    )
  }
}

const failed = results.filter((item) => !item.ok)
const byGroup = new Map()
for (const item of results) {
  const group = item.path.split('/')[0]
  const bucket = byGroup.get(group) ?? { total: 0, failed: 0 }
  bucket.total += 1
  if (!item.ok) bucket.failed += 1
  byGroup.set(group, bucket)
}

const report = {
  checked_at: new Date().toISOString(),
  checker: 'scripts/machine_check_visual_baselines.mjs',
  manifest_generated_at: manifest.generated_at ?? null,
  human_signed: results.filter((item) => item.signature_kind === 'human').length,
  total: results.length,
  passed: results.length - failed.length,
  failed: failed.length,
  criteria: [
    '文件存在且可读',
    'sha256 与清单一致',
    'PNG 魔数与 IHDR 可解析',
    '像素尺寸 = 声明视口 × 倍数（kind=clip 的样张改为：落在视口内且与登记裁剪尺寸一致）',
    '路径在清单 scope 目录内且未被标记作废',
    'theme 只能是 light/dark',
    '全部条目之间不得有同字节重复',
  ],
  groups: Object.fromEntries([...byGroup].sort()),
  results,
}
writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`)

if (jsonOnly) {
  console.log(REPORT)
  process.exit(failed.length === 0 ? 0 : 1)
}

console.log(
  `机器复核 ${report.total} 条：通过 ${report.passed}，失败 ${report.failed}（其中人类签署 ${report.human_signed} 条）`,
)
for (const [group, bucket] of [...byGroup].sort()) {
  console.log(`  ${group.padEnd(22)} ${bucket.total - bucket.failed}/${bucket.total}`)
}
if (failed.length) {
  console.log('\n失败明细：')
  for (const item of failed) console.log(`  × ${item.path}\n    ${item.problems.join('；')}`)
  process.exit(1)
}
console.log(`\n报告：${REPORT}`)
