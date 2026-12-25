#!/usr/bin/env node
/**
 * 视觉基线人工签署。
 *
 * 清单里的条目默认 pending_signature —— 机器采集的图不能被机器自己认定为
 * 「回归真值」，否则又回到「断言自证」。签署由人执行：
 *
 *   node scripts/sign_visual_baseline.mjs --as "张三"                 # 签署全部待签署条目
 *   node scripts/sign_visual_baseline.mjs --as "张三" token_migration/login_desktop_light.png
 *
 * 签署只对当前 sha256 生效；图被重截后哈希变化，脚本会在下次
 * `generate_visual_manifest.mjs` 时把状态退回 pending_signature。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const MANIFEST = join(REPO, 'docs/visual_baselines/manifest.json')

const args = process.argv.slice(2)
const asIndex = args.indexOf('--as')
const signer = asIndex >= 0 ? args[asIndex + 1] : undefined
const only = args.filter((arg, index) => !arg.startsWith('--') && index !== asIndex + 1)

if (!signer) {
  console.error('缺少签署人：node scripts/sign_visual_baseline.mjs --as "姓名" [文件...]')
  process.exit(1)
}

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
const today = new Date().toISOString().slice(0, 10)
let signed = 0

for (const entry of manifest.entries) {
  if (only.length > 0 && !only.includes(entry.path)) continue
  if (entry.status === 'signed' && entry.signed_by === signer) continue
  entry.status = 'signed'
  entry.signed_by = signer
  entry.signed_at = today
  signed += 1
}

manifest.signed_at = today
manifest.signed_by = signer
writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`已由「${signer}」签署 ${signed} 条`)
