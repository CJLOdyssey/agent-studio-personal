import { describe, expect, it } from 'vitest'
import { buildSearchTsv, buildSearchTsqueryText } from './kb_search.js'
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
  it('uses vector, halfvec and sparsevec HNSW expressions by dimension', () => {
    expect(embeddingIndexSpec(4)).toEqual({
      expression: '(embedding::vector(4))',
      opclass: 'vector_cosine_ops',
      queryCast: '($1::vector(4))',
    })
    expect(embeddingIndexSpec(2000).expression).toBe('(embedding::vector(2000))')
    expect(embeddingIndexSpec(2001)).toEqual({
      expression: '(embedding::halfvec(2001))',
      opclass: 'halfvec_cosine_ops',
      queryCast: '(($1::vector)::halfvec(2001))',
    })
    expect(embeddingIndexSpec(4000).expression).toBe('(embedding::halfvec(4000))')
    expect(embeddingIndexSpec(4001)).toEqual({
      expression: '(embedding::sparsevec(4001))',
      opclass: 'sparsevec_cosine_ops',
      queryCast: '(($1::vector)::sparsevec(4001))',
    })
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
