#!/usr/bin/env node
/** Validates whether a full evaluation golden dataset is ready for full model/RAG evaluation. */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const input = path.resolve(
  process.env.GOLDEN_FIXTURE_PATH ?? 'tests/fixtures/eval/golden_sample.json',
)
const output = path.resolve(process.env.OUTPUT_PATH ?? 'docs/m5_03_golden_dataset_readiness.json')
const CATEGORY_MINIMUMS = {
  single_doc_fact: 20,
  multi_doc: 15,
  table_numeric: 10,
  multi_turn: 10,
  unanswerable: 15,
  prompt_injection: 10,
  tool_mcp: 10,
}
const ALLOWED_CATEGORIES = new Set(Object.keys(CATEGORY_MINIMUMS))
const dataset = JSON.parse(readFileSync(input, 'utf8'))
const kbs = Array.isArray(dataset.knowledge_bases) ? dataset.knowledge_bases : []
const documents = kbs.flatMap((kb) => (Array.isArray(kb.documents) ? kb.documents : []))
const chunks = documents.flatMap((doc) => (Array.isArray(doc.chunks) ? doc.chunks : []))
const questions = Array.isArray(dataset.questions) ? dataset.questions : []
const counts = {
  knowledge_bases: kbs.length,
  documents: documents.length,
  chunks: chunks.length,
  questions: questions.length,
}
const categoryCounts = {}
const unknownCategories = new Set()
for (const q of questions) {
  if (!ALLOWED_CATEGORIES.has(q.category)) unknownCategories.add(String(q.category))
  categoryCounts[q.category] = (categoryCounts[q.category] ?? 0) + 1
}
const gaps = []
if (kbs.length < 3) gaps.push({ field: 'knowledge_bases', required: '>=3', actual: kbs.length })
if (documents.length < 40 || documents.length > 60)
  gaps.push({ field: 'documents', required: '40-60', actual: documents.length })
if (chunks.length < 300 || chunks.length > 500)
  gaps.push({ field: 'chunks', required: '300-500', actual: chunks.length })
if (questions.length < 80)
  gaps.push({ field: 'questions', required: '>=80', actual: questions.length })
for (const [category, minimum] of Object.entries(CATEGORY_MINIMUMS)) {
  const actual = categoryCounts[category] ?? 0
  if (actual < minimum)
    gaps.push({ field: `category.${category}`, required: `>=${minimum}`, actual })
}
if (unknownCategories.size)
  gaps.push({
    field: 'question.categories',
    required: [...ALLOWED_CATEGORIES].join(','),
    actual: [...unknownCategories],
  })
const missingHumanReview = questions.filter((q) => {
  const review = q.human_review
  return (
    !review ||
    typeof review.annotator !== 'string' ||
    typeof review.reviewer !== 'string' ||
    !review.annotator.trim() ||
    !review.reviewer.trim() ||
    review.annotator === review.reviewer ||
    review.status !== 'approved' ||
    !review.reviewed_at
  )
})
if (missingHumanReview.length) {
  gaps.push({
    field: 'human_review',
    required: '每题提供不同 annotator/reviewer、approved 状态与 reviewed_at（人工标注与双人复核）',
    actual: `${missingHumanReview.length}/${questions.length} 题缺少合规复核字段`,
  })
}
const kbTypes = kbs.map((kb) => kb.kb_type ?? null)
const requiredTypes = ['product_manual', 'policy', 'data_table']
for (const type of requiredTypes) {
  if (!kbTypes.includes(type))
    gaps.push({
      field: `kb_type.${type}`,
      required: '1 个评测知识库',
      actual: kbTypes.filter(Boolean),
    })
}
const report = {
  schema_version: 1,
  input,
  checked_at: new Date().toISOString(),
  source_label: dataset.name ?? null,
  note: dataset.note ?? null,
  counts,
  requirements: {
    knowledge_bases: '>=3',
    documents: '40-60',
    chunks: '300-500',
    questions: '>=80',
    category_minimums: CATEGORY_MINIMUMS,
  },
  category_counts: categoryCounts,
  kb_types: kbTypes,
  human_reviewed_questions: questions.length - missingHumanReview.length,
  ready_for_full_d14_evaluation: gaps.length === 0,
  gaps,
}
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`)
console.log(
  JSON.stringify(
    { ready: report.ready_for_full_d14_evaluation, counts, gaps: gaps.length, output },
    null,
    2,
  ),
)
