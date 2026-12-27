#!/usr/bin/env node
// Validates the HEAD commit message (or COMMIT_MESSAGE env) against docs/git_conventions.md.
import { execFileSync } from 'node:child_process'

const TYPES = 'feat|fix|docs|test|refactor|perf|style|chore|build|ci|revert'
const SUBJECT_PATTERN = new RegExp(`^(${TYPES})(\\([a-z0-9][a-z0-9._-]*\\))?!?: .+$`)
const BANNED_PATTERNS = [
  ['milestone/task id', /\bM[0-5]-\d{1,2}\b/g],
  ['acceptance id', /\bAC-\d{2}\b/g],
  ['design/decision doc id', /\bD(?:0[1-9]|1[0-9]|2[0-4])\b/g],
  ['visual gate id', /\bV-01\b/g],
  ['execution doc id', /\bE0[1-3]\b/g],
  ['governance doc id', /\bG0[0-2]\b/g],
  ['project doc id', /\bN0[1-3]\b/g],
  ['decision record id', /\bTD-\d{8}(?:-\d{2})?\b/g],
  [
    'process wording',
    /本轮|上一轮|下一任务|当前里程碑|后续里程碑|下一里程碑|执行账本|定时心跳|执行\s*AI|验收轮次/g,
  ],
]

let message = process.env.COMMIT_MESSAGE
if (!message) {
  try {
    message = execFileSync('git', ['log', '-1', '--pretty=%B'], { encoding: 'utf8' })
  } catch {
    console.error('无法读取 HEAD 提交信息；请在 Git 仓库内运行或通过 COMMIT_MESSAGE 传入。')
    process.exit(1)
  }
}
message = message.trim()
if (!message) {
  console.error('提交信息为空。')
  process.exit(1)
}

const lines = message.split(/\r?\n/)
const subject = lines[0] ?? ''

// GitHub-generated merge commits are exempt from Conventional Commits parsing.
if (/^Merge /.test(subject)) {
  console.log('提交信息检查跳过：GitHub 合并提交。')
  process.exit(0)
}

const errors = []
if (!SUBJECT_PATTERN.test(subject)) {
  errors.push(
    `标题不符合 "<type>(<scope>): <subject>"（type 仅支持 ${TYPES}；scope 仅小写字母/数字/._-）。`,
  )
}
if ([...subject].length > 72) {
  errors.push(`标题长度 ${[...subject].length} 超过 72 字符上限。`)
}
if (/[。.；;，,]$/.test(subject)) {
  errors.push('标题末尾不得带标点。')
}

for (const [label, regex] of BANNED_PATTERNS) {
  regex.lastIndex = 0
  let match
  while ((match = regex.exec(message)) !== null) {
    errors.push(`提交信息含禁止的过程引用 [${label}]：${match[0]}（位置 ${match.index + 1}）`)
  }
}

if (errors.length > 0) {
  console.error(`提交信息检查失败：${subject}`)
  for (const error of errors) console.error(`  - ${error}`)
  console.error('请按 docs/git_conventions.md 修改提交信息；任务追溯由 E02 记录提交 SHA。')
  process.exit(1)
}

console.log(`提交信息检查通过：${subject}`)
