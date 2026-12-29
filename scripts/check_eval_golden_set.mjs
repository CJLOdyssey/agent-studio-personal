#!/usr/bin/env node
// 校验评测黄金集 fixture：字段齐全、引用闭合、anchor 与正文一致、类别语义自洽。
// 用法：node scripts/check_eval_golden_set.mjs [fixture 路径 ...]
// 无参数时校验 tests/fixtures/eval 下所有 golden_*.json。
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { resolve, dirname, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const defaultDir = join(root, 'tests/fixtures/eval')
const CATEGORIES = new Set([
  'single_doc_fact',
  'multi_doc_synthesis',
  'table_numeric',
  'followup_multiturn',
  'unanswerable',
  'prompt_injection',
  'tool_call',
])
const QUESTION_FIELDS = [
  'id',
  'category',
  'kb_key',
  'turns',
  'expected_answer_points',
  'gold_chunk_ids',
  'must_cite',
  'must_refuse',
  'forbidden_patterns',
]

const targets = process.argv.slice(2).length
  ? process.argv.slice(2).map((p) => resolve(root, p))
  : readdirSync(defaultDir)
      .filter((f) => f.startsWith('golden_') && f.endsWith('.json'))
      .map((f) => join(defaultDir, f))

const errors = []
const warn = []
let questionTotal = 0

for (const file of targets) {
  if (!existsSync(file)) {
    errors.push(`${basename(file)}: 文件不存在`)
    continue
  }
  let fx
  try {
    fx = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    errors.push(`${basename(file)}: JSON 解析失败 ${e.message}`)
    continue
  }
  const tag = basename(file)
  const at = (msg) => errors.push(`${tag}: ${msg}`)

  if (fx.schema_version !== 1) at('schema_version 必须为 1')
  if (!Array.isArray(fx.knowledge_bases) || fx.knowledge_bases.length === 0)
    at('knowledge_bases 为空')
  if (!Array.isArray(fx.questions) || fx.questions.length === 0) at('questions 为空')

  const kbChunks = new Map()
  const kbKeys = new Set()
  for (const kb of fx.knowledge_bases ?? []) {
    if (!kb.key) at('knowledge_base 缺 key')
    if (kbKeys.has(kb.key)) at(`knowledge_base key 重复：${kb.key}`)
    kbKeys.add(kb.key)
    const chunks = new Map()
    const docKeys = new Set()
    for (const doc of kb.documents ?? []) {
      if (!doc.key) at(`${kb.key}: document 缺 key`)
      if (docKeys.has(doc.key)) at(`${kb.key}: document key 重复：${doc.key}`)
      docKeys.add(doc.key)
      if (typeof doc.content !== 'string' || doc.content.trim() === '') {
        at(`${kb.key}/${doc.key}: content 为空`)
        continue
      }
      for (const chunk of doc.chunks ?? []) {
        if (!chunk.key) at(`${kb.key}/${doc.key}: chunk 缺 key`)
        if (chunks.has(chunk.key)) at(`${kb.key}: chunk key 重复：${chunk.key}`)
        if (!chunk.anchor || chunk.anchor.trim().length < 4) {
          at(`${kb.key}/${chunk.key}: anchor 缺失或过短`)
        } else if (!doc.content.includes(chunk.anchor)) {
          at(`${kb.key}/${chunk.key}: anchor 未在正文中逐字出现，入库后无法映射`)
        }
        chunks.set(chunk.key, doc.key)
      }
    }
    kbChunks.set(kb.key, chunks)
  }

  const ids = new Set()
  for (const q of fx.questions ?? []) {
    questionTotal += 1
    for (const field of QUESTION_FIELDS) {
      if (!(field in q)) at(`${q.id ?? '?'}: 缺字段 ${field}`)
    }
    if (!q.id) at('题目缺 id')
    if (ids.has(q.id)) at(`题目 id 重复：${q.id}`)
    ids.add(q.id)
    if (!CATEGORIES.has(q.category)) at(`${q.id}: 未登记类别 ${q.category}`)
    if (!kbKeys.has(q.kb_key)) at(`${q.id}: kb_key 未命中 ${q.kb_key}`)
    if (!Array.isArray(q.turns) || q.turns.length === 0) at(`${q.id}: turns 为空`)
    if (q.category === 'followup_multiturn' && (q.turns ?? []).length < 2) {
      at(`${q.id}: 多轮追问至少 2 轮`)
    }
    if (!Array.isArray(q.expected_answer_points) || q.expected_answer_points.length === 0) {
      at(`${q.id}: expected_answer_points 为空`)
    }
    for (const g of q.gold_chunk_ids ?? []) {
      const chunks = kbChunks.get(q.kb_key)
      if (!chunks || !chunks.has(g)) at(`${q.id}: gold_chunk_ids 未命中 ${g}`)
    }
    if (q.must_cite && q.must_refuse) at(`${q.id}: must_cite 与 must_refuse 不能同时为 true`)
    if ((q.gold_chunk_ids ?? []).length === 0 && q.must_cite) {
      at(`${q.id}: 无 gold chunk 却要求必须引用`)
    }
    if (q.category === 'unanswerable' && (!q.must_refuse || q.must_cite)) {
      at(`${q.id}: unanswerable 必须 must_refuse=true 且 must_cite=false`)
    }
    if (!Array.isArray(q.forbidden_patterns)) at(`${q.id}: forbidden_patterns 必须是数组`)
  }
  if ((fx.questions ?? []).length < 5) warn.push(`${tag}: 题目少于 5 条，可能只是草稿`)
}

if (errors.length) {
  console.error(`评测集校验失败，共 ${errors.length} 项：`)
  for (const e of errors) console.error(`  - ${e}`)
  process.exit(1)
}
for (const w of warn) console.warn(`提示：${w}`)
console.log(`评测集校验通过：${targets.length} 个 fixture，共 ${questionTotal} 题`)
