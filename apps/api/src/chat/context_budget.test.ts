import { describe, expect, it } from 'vitest'
import {
  CONTEXT_SAFETY_TOKENS,
  DEFAULT_OUTPUT_RESERVE,
  chatContextBudgetFromCapabilities,
  trimHistoryForContext,
} from './context_budget.js'

function historyOf(
  count: number,
  size = 10,
): Array<{ role: 'user' | 'assistant'; content: string }> {
  return Array.from({ length: count }, (_, index) => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    content: 'x'.repeat(size),
  }))
}

describe('chatContextBudgetFromCapabilities', () => {
  it('读取窗口与输出预留，缺失时窗口为 null、预留回落默认', () => {
    expect(
      chatContextBudgetFromCapabilities({ context_window: 8000, max_output_tokens: 2000 }),
    ).toEqual({ contextWindow: 8000, outputReserveTokens: 2000 })
    expect(chatContextBudgetFromCapabilities({})).toEqual({
      contextWindow: null,
      outputReserveTokens: DEFAULT_OUTPUT_RESERVE,
    })
    expect(chatContextBudgetFromCapabilities(null)).toEqual({
      contextWindow: null,
      outputReserveTokens: DEFAULT_OUTPUT_RESERVE,
    })
    expect(chatContextBudgetFromCapabilities({ context_window: 0, max_output_tokens: -1 })).toEqual(
      {
        contextWindow: null,
        outputReserveTokens: DEFAULT_OUTPUT_RESERVE,
      },
    )
  })
})

describe('trimHistoryForContext', () => {
  it('未声明窗口时不裁剪', () => {
    const history = historyOf(6)
    const result = trimHistoryForContext(history, {
      contextWindow: null,
      outputReserveTokens: 1024,
      usedTokens: 100,
    })
    expect(result.kept).toHaveLength(6)
    expect(result.trimmed).toBe(0)
  })

  it('超预算时从最旧开始丢弃并保留时间顺序', () => {
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [
      { role: 'user', content: 'old question' },
      { role: 'assistant', content: 'old answer' },
      { role: 'user', content: 'recent question' },
      { role: 'assistant', content: 'recent answer' },
    ]
    // 每条 4 tokens（13 个 ASCII 字符 ceil(13/4)=4）；预算 = 1024 - 1024 - 0 - 256 < 0 时会全裁，
    // 这里给足窗口：1024 + 256 + 8 = 1288，能装下最近两条（8 tokens）。
    const result = trimHistoryForContext(history, {
      contextWindow: 1288,
      outputReserveTokens: 1024,
      usedTokens: 0,
    })
    expect(result.kept.map((item) => item.content)).toEqual(['recent question', 'recent answer'])
    expect(result.trimmed).toBe(2)
  })

  it('裁剪后不以 assistant 开头，悬空助手消息一并丢弃', () => {
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [
      { role: 'user', content: 'x'.repeat(40) },
      { role: 'assistant', content: 'x'.repeat(40) },
      { role: 'user', content: 'x'.repeat(40) },
      { role: 'assistant', content: 'x'.repeat(4) },
    ]
    // 预算只够最后一条 assistant（1 token），user 被裁后它的助手消息也不能留。
    const result = trimHistoryForContext(history, {
      contextWindow: 1024 + 256 + 2,
      outputReserveTokens: 1024,
      usedTokens: 0,
    })
    expect(result.kept).toEqual([])
    expect(result.trimmed).toBe(4)
  })

  it('预算为负时全部裁剪', () => {
    const result = trimHistoryForContext(historyOf(4), {
      contextWindow: 1000,
      outputReserveTokens: 1000,
      usedTokens: 0,
    })
    expect(result.kept).toEqual([])
    expect(result.trimmed).toBe(4)
  })

  it('安全余量计入预算', () => {
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [
      { role: 'user', content: 'xxxx' },
      { role: 'assistant', content: 'xxxx' },
      { role: 'user', content: 'xxxx' },
      { role: 'assistant', content: 'xxxx' },
      { role: 'user', content: 'xxxx' },
    ]
    // 每条 1 token：预算 1 只留最后一条 user；预算 3 恰好留完整一轮半。
    const tight = trimHistoryForContext(history, {
      contextWindow: 1024 + 1 + CONTEXT_SAFETY_TOKENS,
      outputReserveTokens: 1024,
      usedTokens: 0,
    })
    expect(tight.kept).toHaveLength(1)
    expect(tight.kept[0]?.role).toBe('user')
    const loose = trimHistoryForContext(history, {
      contextWindow: 1024 + 3 + CONTEXT_SAFETY_TOKENS,
      outputReserveTokens: 1024,
      usedTokens: 0,
    })
    expect(loose.kept).toHaveLength(3)
    expect(loose.kept[0]?.role).toBe('user')
  })
})
