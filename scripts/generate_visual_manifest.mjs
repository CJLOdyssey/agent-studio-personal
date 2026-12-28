#!/usr/bin/env node
/**
 * 视觉基线清单生成器。
 *
 * 为什么需要它：截图长期被当作「回归真值」，但没有任何地方记录某张图
 * 是什么时候、在哪个视口、由谁签发的。结果出现过「拿重设计之前的旧图
 * 做像素差分」，差异 16%–45% 全是假的。清单把三件事固定下来：
 *   1. 文件内容指纹（sha256）——图被替换/重截就能看出来；
 *   2. 采集元信息（视口、主题、时间、采集者）；
 *   3. 签署状态——只有 signed 的条目才能当 golden 用。
 *
 * 用法：
 *   node scripts/generate_visual_manifest.mjs          # 新增/更新未签署条目，保留已签署条目的签名
 *   node scripts/sign_visual_baseline.mjs --as "张三"  # 人工签署（见该脚本）
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const MANIFEST = join(REPO, 'docs/visual_baselines/manifest.json')

/** 纳入签署范围的目录：只收当前仍在使用的基线集合（历史批次与横切组已按批次归档到 archive/） */
const SCOPE = ['components']

/** 已作废、不得再当 golden 的基线；只登记清单 scope 内的条目（归档包内的历史作废登记随包封存） */
const OBSOLETE = []

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function pngs(relDir) {
  const dir = join(REPO, 'docs/visual_baselines', relDir)
  const out = []
  const walk = (current, prefix) => {
    for (const entry of readdirSync(current).sort()) {
      const full = join(current, entry)
      if (statSync(full).isDirectory()) walk(full, `${prefix}${entry}/`)
      else if (entry.endsWith('.png')) out.push(`${prefix}${entry}`)
    }
  }
  walk(dir, `${relDir}/`)
  return out
}

const metaCache = new Map()

/** 目录内 meta.json 可显式声明 viewport/theme，优先于文件名推断 */
function readDirMeta(relPath) {
  const dir = relPath.slice(0, relPath.lastIndexOf('/'))
  if (!dir) return null
  if (!metaCache.has(dir)) {
    const file = resolve(REPO, 'docs/visual_baselines', dir, 'meta.json')
    metaCache.set(dir, existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null)
  }
  return metaCache.get(dir)
}

/** 从文件名推断采集元信息：*_1440_*.png / *_390_*.png / *_desktop_*.png / *_mobile_*.png */
function infer(relPath) {
  const name = relPath.split('/').at(-1) ?? ''
  const declared = readDirMeta(relPath)?.[name]
  if (declared?.viewport && declared?.theme) {
    // meta.json 是采集脚本的真实参数来源，优先于文件名推断；clip 产物额外记录裁剪尺寸。
    return {
      viewport: declared.viewport,
      theme: declared.theme,
      ...(declared.kind === 'clip' ? { kind: 'clip', crop: declared.crop ?? null } : {}),
    }
  }
  const viewport = name.includes('1440')
    ? '1440x900@2x'
    : name.includes('390')
      ? '390x844@2x'
      : name.includes('desktop')
        ? '1440x900@2x'
        : name.includes('mobile')
          ? '390x844@2x'
          : 'unknown'
  const theme = name.includes('dark') ? 'dark' : name.includes('light') ? 'light' : 'unknown'
  return { viewport, theme }
}

const existing = new Map()
let previousManifest = null
try {
  previousManifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
  for (const entry of previousManifest.entries ?? []) existing.set(entry.path, entry)
} catch {
  // 首次生成
}

const today = new Date().toISOString().slice(0, 10)
const obsoletePaths = new Set(OBSOLETE.map((item) => item.path))
const entries = SCOPE.flatMap(pngs)
  .filter((relPath) => !obsoletePaths.has(relPath))
  .map((relPath) => {
    const hash = sha256(join(REPO, 'docs/visual_baselines', relPath))
    const previous = existing.get(relPath)
    // 内容未变则保留签署结果；内容变了必须重新签署，这是清单的意义
    const keepSignature = previous && previous.sha256 === hash && previous.status === 'signed'
    return {
      path: relPath,
      sha256: hash,
      ...infer(relPath),
      captured_at: previous?.sha256 === hash ? previous.captured_at : today,
      captured_by: previous?.sha256 === hash ? previous.captured_by : 'agent',
      status: keepSignature ? 'signed' : 'pending_signature',
      // automated = 机器按清单复核过（可用于当前版本回归）；human = 人类签署（发布前必需）
      signature_kind: keepSignature ? (previous.signature_kind ?? 'human') : null,
      signed_by: keepSignature ? previous.signed_by : null,
      signed_at: keepSignature ? previous.signed_at : null,
    }
  })

const manifest = {
  version: 1,
  policy:
    'status=signed 且 signature_kind=automated 的条目可用于当前版本的机器回归；对外发布前必须由人类签署为 signature_kind=human。pending_signature 只能用于人工审阅。图内容变化（sha256 不同）会自动退回 pending_signature，必须重新签署。scope 之外的目录不纳入本清单；页面锚层由 pages 目录下的独立清单管理。',
  scope: SCOPE,
  generated_at: new Date().toISOString(),
  entries,
  obsolete: OBSOLETE,
  // 顶层签署人代表「本清单最近一次人工确认」，重算清单不得冲掉它。
  ...(previousManifest?.signed_at ? { signed_at: previousManifest.signed_at } : {}),
  ...(previousManifest?.signed_by ? { signed_by: previousManifest.signed_by } : {}),
}

writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`)
const signed = entries.filter((entry) => entry.status === 'signed').length
console.log(
  `manifest 写入 ${entries.length} 条（已签署 ${signed} / 待签署 ${entries.length - signed}），作废 ${OBSOLETE.length} 条`,
)
