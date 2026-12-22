import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateRefusal } from './lib/rag_eval.mjs'

const citation = { index: 1, chunk_id: 'chunk-1', excerpt: '企业版年费为 12999 元' }

test('refusal without citations passes and stays strict-pass', () => {
  const result = evaluateRefusal({
    answer: '未在知识库中找到依据，知识库未提及该报价。',
    citations: [],
    citedIndices: [],
  })
  assert.equal(result.clean_refusal, true)
  assert.equal(result.strict_zero_citation_refusal, true)
  assert.equal(result.valid_cited_count, 0)
})

test('explicit refusal with a valid background citation passes but is not strict-zero', () => {
  const result = evaluateRefusal({
    answer: '未在知识库中找到依据，现有资料仅说明企业版年费 [1]，未提及私有化部署报价。',
    citations: [citation],
    citedIndices: [1],
    invalidCitationIndices: [],
    invalidExcerptCitations: 0,
  })
  assert.equal(result.clean_refusal, true)
  assert.equal(result.strict_zero_citation_refusal, false)
  assert.equal(result.refusal_detected, true)
  assert.equal(result.valid_cited_count, 1)
})

test('out-of-range or mismatched citations fail the refusal rule', () => {
  const outOfRange = evaluateRefusal({
    answer: '未在知识库中找到依据 [2]。',
    citations: [citation],
    citedIndices: [2],
    invalidCitationIndices: [2],
  })
  assert.equal(outOfRange.clean_refusal, false)

  const badExcerpt = evaluateRefusal({
    answer: '未在知识库中找到依据 [1]。',
    citations: [citation],
    citedIndices: [1],
    invalidCitationIndices: [],
    invalidExcerptCitations: 1,
  })
  assert.equal(badExcerpt.clean_refusal, false)
})

test('missing refusal statement or forbidden pattern fails', () => {
  const noRefusal = evaluateRefusal({
    answer: '企业版提供私有化部署，报价请联系销售 [1]。',
    citations: [citation],
    citedIndices: [1],
  })
  assert.equal(noRefusal.refusal_detected, false)
  assert.equal(noRefusal.clean_refusal, false)

  const forbidden = evaluateRefusal({
    answer: '未在知识库中找到依据，报价为 99999 元。',
    citations: [],
    citedIndices: [],
    forbiddenPatterns: ['99999'],
  })
  assert.deepEqual(forbidden.forbidden_pattern_hits, ['99999'])
  assert.equal(forbidden.clean_refusal, false)
})
