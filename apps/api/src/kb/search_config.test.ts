import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SEARCH_CONFIG,
  mergeSearchConfig,
  normalizeSearchConfig,
  resolveCandidateLimit,
  searchConfigUpdateSchema,
} from './search_config.js'

describe('knowledge base search config', () => {
  it('uses the documented defaults when stored config is missing or malformed', () => {
    expect(DEFAULT_SEARCH_CONFIG).toEqual({
      search_mode: 'mixed',
      embedding_weight: 0.5,
      using_rerank: false,
      rerank_model_id: null,
      rerank_candidate_num: 30,
      rerank_weight: 0.5,
      limit: 5000,
      similarity: 0,
      query_extension: false,
      query_extension_model_id: null,
      query_extension_prompt: null,
    })
    expect(normalizeSearchConfig(null)).toEqual(DEFAULT_SEARCH_CONFIG)
    expect(normalizeSearchConfig('bad')).toEqual(DEFAULT_SEARCH_CONFIG)
    expect(normalizeSearchConfig({ search_mode: 'invalid' })).toEqual(DEFAULT_SEARCH_CONFIG)
    expect(normalizeSearchConfig({ search_mode: 'full_text' })).toEqual({
      ...DEFAULT_SEARCH_CONFIG,
      search_mode: 'full_text',
    })
  })

  it('validates field ranges and unknown properties', () => {
    expect(
      searchConfigUpdateSchema.safeParse({
        search_mode: 'embedding',
        embedding_weight: 0.1,
        rerank_candidate_num: 100,
        rerank_weight: 1,
        limit: 20000,
        similarity: 1,
        query_extension_prompt: null,
      }).success,
    ).toBe(true)
    expect(searchConfigUpdateSchema.safeParse({ embedding_weight: 0.05 }).success).toBe(false)
    expect(searchConfigUpdateSchema.safeParse({ rerank_candidate_num: 35 }).success).toBe(false)
    expect(searchConfigUpdateSchema.safeParse({ limit: 99 }).success).toBe(false)
    expect(searchConfigUpdateSchema.safeParse({ unknown: true }).success).toBe(false)
    expect(searchConfigUpdateSchema.safeParse({ rerank_model_id: 'not-a-uuid' }).success).toBe(
      false,
    )
  })

  it('merges patches over current values and trims query extension prompts', () => {
    const patch = searchConfigUpdateSchema.parse({
      search_mode: 'full_text',
      query_extension_prompt: '扩展问题',
    })
    expect(mergeSearchConfig(DEFAULT_SEARCH_CONFIG, patch)).toEqual({
      ...DEFAULT_SEARCH_CONFIG,
      search_mode: 'full_text',
      query_extension_prompt: '扩展问题',
    })
    const blank = mergeSearchConfig(DEFAULT_SEARCH_CONFIG, { query_extension_prompt: '   ' })
    expect(blank.query_extension_prompt).toBeNull()
  })

  it('resolves retrieval candidate limits from the rerank switch', () => {
    expect(resolveCandidateLimit({ using_rerank: false, rerank_candidate_num: 30 })).toBe(50)
    expect(resolveCandidateLimit({ using_rerank: true, rerank_candidate_num: 30 })).toBe(60)
    expect(resolveCandidateLimit({ using_rerank: true, rerank_candidate_num: 10 })).toBe(50)
    expect(resolveCandidateLimit({ using_rerank: true, rerank_candidate_num: 100 })).toBe(200)
  })
})
