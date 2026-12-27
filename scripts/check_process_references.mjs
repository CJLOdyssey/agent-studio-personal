#!/usr/bin/env node
// Guard against non-essential development-process references in runtime source and scripts.
// Rules: docs/code_comment_conventions.md and docs/git_conventions.md.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const ROOT = process.cwd()
const SCAN_DIRS = ['apps', 'packages', 'scripts']
const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.css',
  '.html',
  '.svg',
])
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'coverage',
  '.turbo',
  'test-results',
  'playwright-report',
])
const TEST_FILE_PATTERN = /(?:\.test|\.spec|\.integration\.test)\.[cm]?[jt]sx?$/

// Existing historical scripts keep their names and outputs as archived evidence. New scripts are
// scanned, and any substantial rewrite should move them to semantic names.
const LEGACY_ALLOWLIST = new Set([
  'scripts/m2_10_browser_regression.mjs',
  'scripts/m3_04_browser_e2e.mjs',
  'scripts/m3_04_visual_capture.mjs',
  'scripts/check_process_references.mjs',
  'scripts/check_commit_message.mjs',
])

const PATTERNS = [
  ['milestone/task id', /\bM[0-5]-\d{1,2}\b/g],
  ['acceptance id', /\bAC-\d{2}\b/g],
  ['design/decision doc id', /\bD(?:0[1-9]|1[0-9]|2[0-4])\b/g],
  ['visual gate id', /\bV-01\b/g],
  ['execution doc id', /\bE0[1-3]\b/g],
  ['governance doc id', /\bG0[0-2]\b/g],
  ['project doc id', /\bN0[1-3]\b/g],
  ['decision record id', /\bTD-\d{8}(?:-\d{2})?\b/g],
  ['lower-case process check id', /\bac\d{2}_[a-z0-9_]*/gi],
  [
    'process wording',
    /本轮|上一轮|下一任务|当前里程碑|后续里程碑|下一里程碑|执行账本|定时心跳|执行\s*AI|验收轮次/g,
  ],
]

function normalize(path) {
  return path.split(sep).join('/')
}

function collectFiles(dir, files = []) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return files
  }
  for (const name of entries) {
    const full = join(dir, name)
    const info = statSync(full)
    if (info.isDirectory()) {
      if (!SKIP_DIRS.has(name)) collectFiles(full, files)
      continue
    }
    const rel = normalize(relative(ROOT, full))
    if (!SOURCE_EXTENSIONS.has(rel.slice(rel.lastIndexOf('.')))) continue
    if (TEST_FILE_PATTERN.test(rel)) continue
    if (LEGACY_ALLOWLIST.has(rel)) continue
    // Only runtime source trees and scripts are scanned; docs are governed separately.
    if (!SCAN_DIRS.some((base) => rel === base || rel.startsWith(`${base}/`))) continue
    files.push(full)
  }
  return files
}

const files = SCAN_DIRS.flatMap((dir) => collectFiles(join(ROOT, dir)))
const violations = []

for (const file of files) {
  const rel = normalize(relative(ROOT, file))
  const lines = readFileSync(file, 'utf8').split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    for (const [label, regex] of PATTERNS) {
      regex.lastIndex = 0
      let match
      while ((match = regex.exec(line)) !== null) {
        violations.push({
          file: rel,
          line: index + 1,
          column: match.index + 1,
          label,
          text: match[0],
        })
      }
    }
  }
}

if (violations.length > 0) {
  console.error(`开发过程引用检查失败：发现 ${violations.length} 处非必要引用。`)
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}:${v.column} [${v.label}] ${v.text}`)
  }
  console.error(
    '请按 docs/code_comment_conventions.md 改为自包含描述；治理文档必要引用不在扫描范围内。',
  )
  process.exit(1)
}

console.log(`开发过程引用检查通过（扫描 ${files.length} 个运行时源文件/脚本）。`)
