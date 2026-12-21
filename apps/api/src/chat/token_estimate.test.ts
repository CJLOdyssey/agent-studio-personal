import { describe, expect, it } from 'vitest'
import { estimateTokens } from './token_estimate.js'

describe('D11 token estimate fallback', () => {
  it('counts each CJK character as one token and non-CJK as ceil(4 chars per token)', () => {
    expect(estimateTokens('你好世界')).toBe(4)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcde')).toBe(2)
    expect(estimateTokens('你好abcd')).toBe(3)
    expect(estimateTokens('你好，世界')).toBe(5)
  })

  it('returns at least 1 for empty or whitespace-only text', () => {
    expect(estimateTokens('')).toBe(1)
    expect(estimateTokens('   ')).toBe(1)
  })
})
