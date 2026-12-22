import { describe, expect, it } from 'vitest'
import {
  applyWeightedRerank,
  buildSearchTsv,
  buildSearchTsqueryText,
  fuseWeightedRrf,
  selectByTokenBudget,
} from './kb_search.js'
import { embeddingIndexName, embeddingIndexSpec } from './embedding_index.js'
import { estimateTokens, isCjkCodePoint } from './text.js'

describe('kb full-text tokenisation', () => {
  it('indexes CJK bigrams and unigrams with positions plus lowercase English words', () => {
    const tsv = buildSearchTsv('退款 Policy 2026!')
    expect(tsv).toContain("'退款':1")
    expect(tsv).toContain("'退':1")
    expect(tsv).toContain("'款':1")
    expect(tsv).toContain("'policy':2")
    expect(tsv).toContain("'2026':3")
    expect(buildSearchTsv('退款退款')).toContain("'退款':1,3")
    expect(buildSearchTsv('   ...   ')).toBe('')
  })

  it('builds phrase queries for CJK runs and AND groups for separated keywords', () => {
    expect(buildSearchTsqueryText('退款政策')).toBe("'退款' <-> '款政' <-> '政策'")
    expect(buildSearchTsqueryText('退款 Policy')).toBe("'退款' & 'policy'")
    expect(buildSearchTsqueryText('中')).toBe("'中'")
    expect(buildSearchTsqueryText('！？')).toBe('')
    expect(buildSearchTsqueryText("O'Reilly")).toBe("'o' & 'reilly'")
  })
})

describe('embedding index spec', () => {
  it('uses exact vector and halfvec HNSW expressions up to 4000 dims', () => {
    expect(embeddingIndexSpec(4)).toEqual({
      strategy: 'exact',
      expression: '(embedding::vector(4))',
      opclass: 'vector_cosine_ops',
      distanceOperator: '<=>',
      queryCast: '($1::vector(4))',
      exactExpression: null,
      exactQueryCast: null,
      candidateOversample: 1,
    })
    expect(embeddingIndexSpec(2000).expression).toBe('(embedding::vector(2000))')
    expect(embeddingIndexSpec(2001)).toEqual({
      strategy: 'exact',
      expression: '(embedding::halfvec(2001))',
      opclass: 'halfvec_cosine_ops',
      distanceOperator: '<=>',
      queryCast: '(($1::vector)::halfvec(2001))',
      exactExpression: null,
      exactQueryCast: null,
      candidateOversample: 1,
    })
    expect(embeddingIndexSpec(4000).expression).toBe('(embedding::halfvec(4000))')
  })

  it('uses binary-quantized HNSW candidates plus full-precision cosine rerank above 4000 dims', () => {
    expect(embeddingIndexSpec(4001)).toEqual({
      strategy: 'binary_quantize_rerank',
      expression: '(binary_quantize(embedding)::bit(4001))',
      opclass: 'bit_hamming_ops',
      distanceOperator: '<~>',
      queryCast: '(binary_quantize($1::vector)::bit(4001))',
      exactExpression: '(embedding::vector(4001))',
      exactQueryCast: '($1::vector(4001))',
      candidateOversample: 8,
    })
    expect(embeddingIndexSpec(4096).expression).toBe('(binary_quantize(embedding)::bit(4096))')
    expect(embeddingIndexSpec(16384).exactExpression).toBe('(embedding::vector(16384))')
    expect(embeddingIndexName(4096)).toBe('kb_chunks_embedding_hnsw_4096_idx')
    expect(() => embeddingIndexSpec(0)).toThrow()
    expect(() => embeddingIndexSpec(16385)).toThrow()
    expect(() => embeddingIndexSpec(1.5)).toThrow()
  })
})

describe('text estimation helpers', () => {
  it('counts CJK characters and non-CJK chunks separately', () => {
    expect(isCjkCodePoint('中'.codePointAt(0)!)).toBe(true)
    expect(isCjkCodePoint('a'.codePointAt(0)!)).toBe(false)
    expect(estimateTokens('退款政策')).toBe(4)
    expect(estimateTokens('hello world')).toBeGreaterThan(0)
  })
})

describe('weighted RRF fusion', () => {
  it('fuses both ranked lists with D12 weights and normalises scores', () => {
    const result = fuseWeightedRrf(
      [
        { id: 'a', score: 0.9, item: { label: 'A' } },
        { id: 'b', score: 0.8, item: { label: 'B' } },
      ],
      [
        { id: 'b', score: 0.7, item: { label: 'B' } },
        { id: 'c', score: 0.6, item: { label: 'C' } },
      ],
      0.5,
    )
    const byId = Object.fromEntries(result.map((entry) => [entry.id, entry]))
    expect(byId.b!.vectorRank).toBe(2)
    expect(byId.b!.fullTextRank).toBe(1)
    expect(byId.b!.rrf).toBeCloseTo(0.5 / 62 + 0.5 / 61, 12)
    expect(byId.a!.rrf).toBeCloseTo(0.5 / 61, 12)
    expect(byId.c!.rrf).toBeCloseTo(0.5 / 62, 12)
    expect(result.map((entry) => entry.id)).toEqual(['b', 'a', 'c'])
    expect(result[0]!.score).toBe(1)
    expect(byId.a!.score).toBeCloseTo(byId.a!.rrf / byId.b!.rrf, 12)
    expect(byId.a!.item).toEqual({ label: 'A' })
  })

  it('respects asymmetric weights, duplicate ids and missing lists', () => {
    const vectorOnly = fuseWeightedRrf([{ id: 'v' }], [{ id: 'v' }, { id: 'f' }], 0.9)
    expect(vectorOnly[0]!.id).toBe('v')
    expect(vectorOnly[0]!.vectorRank).toBe(1)
    expect(vectorOnly[0]!.fullTextRank).toBe(1)
    expect(vectorOnly[1]!.fullTextRank).toBe(2)
    const deduped = fuseWeightedRrf([{ id: 'x' }, { id: 'x' }], [], 0.7)
    expect(deduped).toHaveLength(1)
    expect(deduped[0]!.vectorRank).toBe(1)
    expect(deduped[0]!.rrf).toBeCloseTo(0.7 / 61, 12)
  })

  it('breaks ties by best single rank, then order, then id', () => {
    const tied = fuseWeightedRrf(
      [
        { id: 'z', order: 9 },
        { id: 'y', order: 2 },
      ],
      [
        { id: 'y', order: 2 },
        { id: 'z', order: 9 },
      ],
      0.5,
    )
    expect(tied[0]!.rrf).toBeCloseTo(tied[1]!.rrf, 12)
    expect(tied[0]!.id).toBe('y')
    const orderTie = fuseWeightedRrf([{ id: 'b', order: 5 }], [{ id: 'a', order: 1 }], 0.5)
    expect(orderTie[0]!.rrf).toBeCloseTo(orderTie[1]!.rrf, 12)
    expect(orderTie.map((entry) => entry.id)).toEqual(['a', 'b'])
    const idTie = fuseWeightedRrf([{ id: 'b' }], [{ id: 'a' }], 0.5)
    expect(idTie.map((entry) => entry.id)).toEqual(['a', 'b'])
  })

  it('rejects weights outside 0.1–0.9', () => {
    expect(() => fuseWeightedRrf([], [], 0)).toThrow(RangeError)
    expect(() => fuseWeightedRrf([], [], 1)).toThrow(RangeError)
    expect(() => fuseWeightedRrf([], [], Number.NaN)).toThrow(RangeError)
  })
})

describe('token budget selection', () => {
  it('selects chunks in order until the budget would be exceeded', () => {
    const items = [
      { id: 'a', token_count: 60 },
      { id: 'b', token_count: 50 },
      { id: 'c', token_count: 10 },
    ]
    expect(selectByTokenBudget(items, 100).map((item) => item.id)).toEqual(['a'])
    expect(selectByTokenBudget(items, 110).map((item) => item.id)).toEqual(['a', 'b'])
    expect(selectByTokenBudget(items, 120).map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(selectByTokenBudget(items, 500).map((item) => item.id)).toEqual(['a', 'b', 'c'])
  })

  it('always keeps the first chunk and handles empty or invalid budgets', () => {
    const items = [{ id: 'big', token_count: 900 }]
    expect(selectByTokenBudget(items, 100)).toEqual(items)
    expect(selectByTokenBudget(items, 0)).toEqual(items)
    expect(selectByTokenBudget([], 100)).toEqual([])
  })
})

describe('weighted rerank blending', () => {
  it('blends normalized rerank scores with max-normalized recall scores', () => {
    const result = applyWeightedRerank(
      [
        { id: 'a', score: 0.8, order: 1, item: 'A' },
        { id: 'b', score: 0.4, order: 2, item: 'B' },
        { id: 'c', score: 0.2, order: 3, item: 'C' },
      ],
      [
        { index: 0, score: 0.2 },
        { index: 1, score: 0.9 },
        { index: 2, score: 0.6 },
      ],
      { rerankWeight: 0.7, similarity: 0 },
    )
    expect(result.map((entry) => entry.id)).toEqual(['b', 'c', 'a'])
    const byId = Object.fromEntries(result.map((entry) => [entry.id, entry]))
    expect(byId.a!.recallNorm).toBe(1)
    expect(byId.a!.score).toBeCloseTo(0.44, 12)
    expect(byId.b!.score).toBeCloseTo(0.78, 12)
    expect(byId.c!.score).toBeCloseTo(0.495, 12)
    expect(byId.b!.item).toBe('B')
  })

  it('filters by rerank score when similarity is positive', () => {
    const result = applyWeightedRerank(
      [
        { id: 'a', score: 0.9, order: 1, item: 'A' },
        { id: 'b', score: 0.1, order: 2, item: 'B' },
      ],
      [
        { index: 0, score: 0.49 },
        { index: 1, score: 0.5 },
      ],
      { rerankWeight: 0.5, similarity: 0.5 },
    )
    expect(result.map((entry) => entry.id)).toEqual(['b'])
  })

  it('ignores missing, duplicate and out-of-range entries and breaks ties stably', () => {
    const base = [
      { id: 'b', score: 1, order: 2, item: 'B' },
      { id: 'a', score: 1, order: 1, item: 'A' },
      { id: 'c', score: 1, order: 3, item: 'C' },
    ]
    const result = applyWeightedRerank(
      base,
      [
        { index: 0, score: 0.5 },
        { index: 0, score: 1 },
        { index: -1, score: 1 },
        { index: 9, score: 1 },
        { index: 1, score: 0.5 },
        { index: 2, score: 1 },
      ],
      { rerankWeight: 1, similarity: 0 },
    )
    expect(result.map((entry) => entry.id)).toEqual(['c', 'a', 'b'])
    expect(applyWeightedRerank(base, [], { rerankWeight: 0.5, similarity: 0 })).toEqual([])
  })
})
