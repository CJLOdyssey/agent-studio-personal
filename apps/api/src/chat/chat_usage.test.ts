import { describe, expect, it } from 'vitest'
import { estimateTokens } from './token_estimate.js'
import { resolveChatUsage } from './chat_usage.js'

describe('chat usage resolution', () => {
  it('uses provider-reported usage as exact (not estimated), including exact zeros', () => {
    expect(
      resolveChatUsage({ input_tokens: 321, output_tokens: 45 }, '忽略的提示', '忽略的输出'),
    ).toEqual({
      input_tokens: 321,
      output_tokens: 45,
      usage_estimated: false,
    })
    expect(resolveChatUsage({ input_tokens: 0, output_tokens: 0 }, '你好世界', 'abcdef')).toEqual({
      input_tokens: 0,
      output_tokens: 0,
      usage_estimated: false,
    })
  })

  it('falls back to prompt/output token estimates and marks usage_estimated when provider usage is absent', () => {
    const prompt = '你好abcd\n第二行'
    const output = '输出内容 efgh'
    const usage = resolveChatUsage(null, prompt, output)
    expect(usage).toEqual({
      input_tokens: estimateTokens(prompt),
      output_tokens: estimateTokens(output),
      usage_estimated: true,
    })
    expect(usage.usage_estimated).toBe(true)
  })

  it('returns a minimum estimate of 1 token per missing side for empty prompt or output', () => {
    expect(resolveChatUsage(null, '', '')).toEqual({
      input_tokens: 1,
      output_tokens: 1,
      usage_estimated: true,
    })
  })
})
