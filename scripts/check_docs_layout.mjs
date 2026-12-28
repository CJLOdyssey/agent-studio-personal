#!/usr/bin/env node
// Guard the long-term maintainability of the repository layout documentation.
// Checks: root README structure table, docs index coverage both ways,
// declared doc counts, and the prototype facts quoted in docs/README.md.
// Rules: docs/README.md 第 0 节「维护规则」。
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
// 被 .gitignore 覆盖的一次性目录不随仓库检出，登记它可以，但不能要求它存在。
const NOT_SHIPPED = new Set(['tmp/'])
const problems = []
const read = (path) => readFileSync(join(ROOT, path), 'utf8')

const rootReadme = read('README.md')
const docsReadme = read('docs/README.md')
const docsEntries = readdirSync(join(ROOT, 'docs'), { withFileTypes: true })
const docsMd = docsEntries
  .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
  .map((entry) => entry.name)
  .sort()

// 1. 根 README「目录结构」表里写的每个路径都必须真实存在。
const layoutSection = rootReadme
  .split(/^## /m)
  .map((section) => `## ${section}`)
  .find((section) => section.startsWith('## 目录结构'))
if (!layoutSection) {
  problems.push('README.md 缺少「## 目录结构」章节')
} else {
  const paths = new Set()
  for (const match of layoutSection.matchAll(/`([^`]+)`/g)) {
    const value = match[1].trim()
    if (!value.includes('/') && !/\.(md|ya?ml|json)$/.test(value)) continue
    if (value.includes('*') || value.includes(' ')) continue
    paths.add(value)
  }
  for (const path of paths) {
    if (NOT_SHIPPED.has(path)) continue
    if (!existsSync(join(ROOT, path))) {
      problems.push(`README.md 目录结构登记了不存在的路径：${path}`)
    }
  }
}

// 2. docs 根下每份 Markdown 都必须在索引里被引用（README.md 自身除外）。
const indexedNames = new Set(
  [...docsReadme.matchAll(/`([A-Za-z0-9_.-]+\.md)`/g)].map((match) => match[1]),
)
for (const name of docsMd) {
  if (name === 'README.md') continue
  if (!indexedNames.has(name)) {
    problems.push(`docs/${name} 未登记到 docs/README.md 索引`)
  }
}

// 3. 索引里引用的 docs 根 Markdown 不能是死链。
for (const name of indexedNames) {
  if (!docsMd.includes(name)) {
    problems.push(`docs/README.md 索引引用了不存在的文件：docs/${name}`)
  }
}

// 4. 索引声明的根目录 Markdown 份数必须与磁盘一致。
const countMatch = docsReadme.match(/根目录共 (\d+) 份 Markdown/)
if (!countMatch) {
  problems.push('docs/README.md 未声明根目录 Markdown 份数（「根目录共 N 份 Markdown」）')
} else if (Number(countMatch[1]) !== docsMd.length) {
  problems.push(`docs/README.md 声明根目录 ${countMatch[1]} 份 Markdown，实际 ${docsMd.length} 份`)
}

// 5. 索引引用的原型事实（行数/字节/短 sha）必须与原型文件及其指纹清单一致。
const prototypePath = 'docs/prototype/prototype_baseline.html'
const prototypeSource = read(prototypePath)
const prototypeBytes = Buffer.byteLength(prototypeSource, 'utf8')
const prototypeLines = prototypeSource.split('\n').length - (prototypeSource.endsWith('\n') ? 1 : 0)
const prototypeSha = createHash('sha256').update(prototypeSource, 'utf8').digest('hex')

// 5a. 索引里出现的每一处「N 行 / M 字节」都必须是原型的真实规模（第 0 节与第 7.1 节各有一处）。
const scaleMatches = [...docsReadme.matchAll(/([\d,]+) 行 \/ ([\d,]+) 字节/g)]
if (scaleMatches.length === 0) {
  problems.push('docs/README.md 缺少原型规模声明（「N 行 / M 字节」）')
}
for (const [, lines, bytes] of scaleMatches) {
  if (Number(lines.replaceAll(',', '')) !== prototypeLines) {
    problems.push(`docs/README.md 声明原型 ${lines} 行，实际 ${prototypeLines} 行`)
  }
  if (Number(bytes.replaceAll(',', '')) !== prototypeBytes) {
    problems.push(`docs/README.md 声明原型 ${bytes} 字节，实际 ${prototypeBytes} 字节`)
  }
}

// 5b. 索引里出现的每一处 sha256 前缀都必须命中原型实况。
const shaMatches = [...docsReadme.matchAll(/sha256 前缀 `([0-9a-f]{8,})`/g)]
if (shaMatches.length === 0) {
  problems.push('docs/README.md 缺少原型 sha256 前缀声明')
}
for (const [, shortSha] of shaMatches) {
  if (!prototypeSha.startsWith(shortSha)) {
    problems.push(
      `docs/README.md 声明原型 sha256 前缀 ${shortSha}，实际 ${prototypeSha.slice(0, shortSha.length)}`,
    )
  }
}

// 6. 索引声明的 archive 构成必须与磁盘一致。
const archiveDir = 'docs/archive'
const archiveFiles = readdirSync(join(ROOT, archiveDir), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => entry.name)
const countBy = (suffix) => archiveFiles.filter((name) => name.endsWith(suffix)).length
const archiveMd = countBy('.md')
const archiveJson = countBy('.json')
const archiveOther = archiveFiles.length - archiveMd - archiveJson
const archiveMatch = docsReadme.match(
  /（(\d+) 份 Markdown \+ (\d+) 份 JSON \+ (\d+) 份截图与数据）/,
)
if (!archiveMatch) {
  problems.push(
    'docs/README.md 未声明 archive 构成（「N 份 Markdown + N 份 JSON + N 份截图与数据」）',
  )
} else {
  const [, md, json, other] = archiveMatch
  if (Number(md) !== archiveMd) {
    problems.push(`docs/README.md 声明 archive ${md} 份 Markdown，实际 ${archiveMd} 份`)
  }
  if (Number(json) !== archiveJson) {
    problems.push(`docs/README.md 声明 archive ${json} 份 JSON，实际 ${archiveJson} 份`)
  }
  if (Number(other) !== archiveOther) {
    problems.push(`docs/README.md 声明 archive ${other} 份截图与数据，实际 ${archiveOther} 份`)
  }
}

const manifest = JSON.parse(read('docs/prototype/baseline_manifest.json'))
const latest = manifest.entries.at(-1)
if (!latest) {
  problems.push('docs/prototype/baseline_manifest.json 缺少指纹条目')
} else {
  if (latest.sha256 !== prototypeSha) {
    problems.push(
      `baseline_manifest.json 最新条目 sha256 与原型不一致：清单 ${latest.sha256.slice(0, 16)} / 实际 ${prototypeSha.slice(0, 16)}`,
    )
  }
  if (latest.bytes !== prototypeBytes) {
    problems.push(
      `baseline_manifest.json 最新条目 bytes 与原型不一致：清单 ${latest.bytes} / 实际 ${prototypeBytes}`,
    )
  }
}

// 7. 原型截图不得进入视觉基线库。
//    口径：原型是单文件 HTML，像素随每次设计改动即刻变化，入库只会沉积成陈旧证据。
//    采集脚本统一写到 tmp/prototype_screens/（不入版本库），口径见 docs/visual_testing_strategy.md 第 6 节。
const baselineShots = readdirSync(join(ROOT, 'docs/visual_baselines'), {
  recursive: true,
  withFileTypes: true,
})
  .filter((entry) => entry.isFile() && /^prototype_.*\.(png|jpe?g|webp)$/i.test(entry.name))
  .map((entry) => entry.parentPath ?? entry.path)
if (baselineShots.length > 0) {
  problems.push(
    `docs/visual_baselines 下出现 ${baselineShots.length} 张原型截图（原型截图不入基线库）：${baselineShots.slice(0, 3).join('、')}`,
  )
}

if (problems.length > 0) {
  console.error(`docs 布局与索引校验失败（${problems.length} 项）：`)
  for (const problem of problems) console.error(`  - ${problem}`)
  console.error('修复后重跑：node scripts/check_docs_layout.mjs')
  process.exitCode = 1
} else {
  console.log(
    `docs 布局与索引校验通过：目录树路径全部存在，索引覆盖 ${docsMd.length} 份 Markdown，原型 ${prototypeLines} 行 / ${prototypeBytes} 字节 / ${prototypeSha.slice(0, 16)}`,
  )
}
