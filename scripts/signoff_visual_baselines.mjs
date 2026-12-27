#!/usr/bin/env node
/**
 * 把视觉基线标记为人类签署。
 *
 * 基线清单里 95 条目前都是 `signature_kind: automated`——机器按清单复核，能证明
 * 「图没被替换」，但不能证明「这张图仍然代表当前实现」。后者只能靠人看一眼。
 *
 * 本脚本按组写入人类签署记录（`status: signed`、`signature_kind: human`、
 * `signed_by`、`signed_at`），签署范围以组为单位，避免逐条点 95 次。
 *
 * 用法：
 *   node scripts/signoff_visual_baselines.mjs --by "张三" --scopes typography,feedback_ui
 *   node scripts/signoff_visual_baselines.mjs --by "张三" --all
 *   node scripts/signoff_visual_baselines.mjs --by "张三" --all --dry-run
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MANIFEST = join(REPO, 'docs/visual_baselines/manifest.json')

const argv = process.argv.slice(2)
const read = (flag) => {
  const index = argv.indexOf(flag)
  return index === -1 ? '' : (argv[index + 1] ?? '')
}
const by = read('--by').trim()
const all = argv.includes('--all')
const dryRun = argv.includes('--dry-run')
const scopes = read('--scopes')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean)

if (!by) {
  console.error('缺少 --by <签署人>：人类签署必须记录签署人。')
  process.exit(1)
}
if (!all && scopes.length === 0) {
  console.error('缺少签署范围：用 --scopes a,b 指定组，或 --all 表示全部。')
  process.exit(1)
}

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
const available = [...new Set(manifest.entries.map((entry) => entry.path.split('/')[0]))]
const unknown = scopes.filter((scope) => !available.includes(scope))
if (unknown.length) {
  console.error(`未知的组：${unknown.join('、')}\n可选：${available.join('、')}`)
  process.exit(1)
}

const today = new Date().toISOString().slice(0, 10)
const target = new Set(all ? available : scopes)
const touched = []
for (const entry of manifest.entries) {
  const scope = entry.path.split('/')[0]
  if (!target.has(scope)) continue
  entry.status = 'signed'
  entry.signature_kind = 'human'
  entry.signed_by = by
  entry.signed_at = today
  touched.push(entry.path)
}

if (touched.length === 0) {
  console.error('没有命中任何条目，清单未改动。')
  process.exit(1)
}

if (dryRun) {
  console.log(`[dry-run] 将签署 ${touched.length} 条（组：${[...target].join('、')}）`)
} else {
  writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`)
  console.log(`已签署 ${touched.length} 条（组：${[...target].join('、')}，签署人：${by}）`)
}
