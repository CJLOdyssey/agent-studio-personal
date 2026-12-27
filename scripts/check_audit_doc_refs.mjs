#!/usr/bin/env node
/**
 * 校验 docs/audit_phantom_config/*.md 里的 `path:line` / `path:line-line` 引用是否真实存在。
 * 用法: node scripts/check_audit_doc_refs.mjs [--fix-hint]
 * 退出码 0 = 全部命中；1 = 有悬空引用。
 */
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { join, posix } from 'node:path'

const ROOT = process.cwd()
const DOC_DIR = join(ROOT, 'docs', 'audit_phantom_config')

// `apps/api/src/chat/chat.service.ts:233` / `apps/api/src/chat/chat.service.ts:1584-1620`
const REF_RE = /((?:apps|packages|scripts|docs)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|mjs|js|json|sql|md)):(\d+)(?:-(\d+))?/g
// 纯文件名引用（无目录）视为不合格，避免读者找不到文件
const BARE_RE = /(?<![A-Za-z0-9_./-])((?:[a-z0-9_]+_){1,}[a-z0-9_]+\.tsx?):(\d+)(?:-(\d+))?/g

function lineCount(file) {
  return readFileSync(file, 'utf8').split('\n').length
}

/** 行号引用是否落在真实且非空的代码行上 */
function inspect(file, start, end) {
  const problems = []
  if (!existsSync(file)) return [`文件不存在: ${posix.relative(ROOT, file)}`]
  if (statSync(file).isDirectory()) return [`是目录不是文件: ${posix.relative(ROOT, file)}`]
  const lines = readFileSync(file, 'utf8').split('\n')
  const rel = posix.relative(ROOT, file)
  for (const n of end ? [start, end] : [start]) {
    if (n < 1 || n > lines.length) problems.push(`${rel}:${n} 超出文件行数 ${lines.length}`)
    else if (lines[n - 1].trim() === '') problems.push(`${rel}:${n} 指向空行`)
  }
  return problems
}

let failures = 0
let refs = 0
for (const name of readdirSync(DOC_DIR).filter((f) => f.endsWith('.md')).sort()) {
  const doc = join(DOC_DIR, name)
  const text = readFileSync(doc, 'utf8')
  const problems = []
  for (const m of text.matchAll(REF_RE)) {
    refs += 1
    const [, rel, s, e] = m
    problems.push(...inspect(join(ROOT, rel), Number(s), e ? Number(e) : 0))
  }
  for (const m of text.matchAll(BARE_RE)) {
    if (/^apps\//.test(m[0])) continue
    refs += 1
    problems.push(`${name}: 裸文件名引用 ${m[1]}:${m[2]}（请补全目录）`)
  }
  if (problems.length > 0) {
    failures += problems.length
    console.log(`\n[FAIL] ${name}`)
    for (const p of problems) console.log(`  - ${p}`)
  }
}

console.log(`\n检查 ${refs} 条引用，问题 ${failures} 条`)
process.exit(failures === 0 ? 0 : 1)
