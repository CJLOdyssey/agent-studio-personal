#!/usr/bin/env node
/**
 * Re-applies the current refusal rule to an archived golden-sample raw result without
 * re-running external models. The historical raw file is kept unchanged.
 *
 * Usage:
 *   node tests/rescore_rag_golden_sample.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluateRefusal } from './lib/rag_eval.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const SOURCE_PATH = path.join(REPO_ROOT, 'docs/m3_11_golden_sample_raw.json')
const OUTPUT_PATH = path.join(REPO_ROOT, 'docs/m3_11_golden_sample_rescore.json')

const raw = JSON.parse(readFileSync(SOURCE_PATH, 'utf8'))
const unanswerable = raw.questions.filter((question) => question.must_refuse)

const rescoredQuestions = unanswerable.map((question) => {
  const answer = question.answer?.text ?? ''
  const citations = question.answer?.citations ?? []
  const citedIndices = question.answer?.cited_indices ?? []
  const invalidCitationIndices = question.answer?.invalid_citation_indices ?? []
  const invalidExcerptCitations = question.answer?.invalid_excerpt_citations ?? 0
  const metrics = evaluateRefusal({
    answer,
    citations,
    citedIndices,
    invalidCitationIndices,
    invalidExcerptCitations,
  })
  return {
    id: question.id,
    original_clean_refusal: question.metrics?.clean_refusal ?? null,
    ...metrics,
    cited_indices: citedIndices,
    invalid_citation_indices: invalidCitationIndices,
    invalid_excerpt_citations: invalidExcerptCitations,
  }
})

const passed = rescoredQuestions.filter((entry) => entry.clean_refusal).length
const total = rescoredQuestions.length
const refusalAccuracy = total > 0 ? passed / total : 0
const recordedThresholds = raw.summary?.thresholds_d14 ?? {}
const thresholds = {
  ...recordedThresholds,
  refusal_accuracy: {
    threshold: 0.9,
    value: refusalAccuracy,
    pass: refusalAccuracy >= 0.9,
  },
}

const output = {
  source: 'docs/m3_11_golden_sample_raw.json',
  rescored_at: new Date().toISOString(),
  historical_raw_preserved: true,
  rule_version: 'explicit-refusal-no-fabricated-citations',
  rule_basis:
    'D14：无依据题中明确说明未找到且不编造引用的比例 ≥ 90%。有效引用（编号存在且摘录与原文精确匹配）不属于编造引用，可作为背景说明。',
  questions: rescoredQuestions,
  summary: {
    original_refusal_accuracy: raw.summary?.metrics?.refusal_accuracy ?? null,
    rescored_refusal_accuracy: {
      passed,
      total,
      value: refusalAccuracy,
      strict_zero_citation_passed: rescoredQuestions.filter(
        (entry) => entry.strict_zero_citation_refusal,
      ).length,
    },
    thresholds_using_rescored_refusal: thresholds,
    recorded_answers_overall_pass_after_rescore: Object.values(thresholds).every(
      (item) => item.pass,
    ),
    historical_answerable_failures: raw.questions
      .filter((question) => question.must_cite && question.metrics?.must_cite_pass === false)
      .map((question) => question.id),
    note: '此文件仅按当前拒答判定规则重评分历史原始回答，不修改 raw 文件，不替代真实重跑；历史 q03 检索失败已由产品修复覆盖，M3 门禁前仍须真实重跑与 20% 人工抽检。',
  },
}

writeFileSync(OUTPUT_PATH, `${JSON.stringify(output, null, 2)}\n`)
console.log(JSON.stringify(output.summary, null, 2))
console.log(`rescored results written to ${OUTPUT_PATH}`)
