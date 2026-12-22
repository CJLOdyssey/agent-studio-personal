import { describe, expect, it } from 'vitest'
import { mapBudgetSnapshot, quotaExceededError } from './budget.js'

describe('monthly token budget thresholds', () => {
  it('treats a zero budget as unlimited (no hard limit, no remaining cap)', () => {
    expect(mapBudgetSnapshot(0, 123, true)).toEqual({
      monthly_token_budget: 0,
      used_tokens: 123,
      hard_limit: false,
      ratio: 0,
      status: 'normal',
      remaining_tokens: null,
    })
  })

  it('keeps normal below 80% and enters warning exactly at 80%', () => {
    expect(mapBudgetSnapshot(1000, 0, true)).toMatchObject({
      ratio: 0,
      status: 'normal',
      remaining_tokens: 1000,
    })
    expect(mapBudgetSnapshot(1000, 799, true)).toMatchObject({
      ratio: 0.799,
      status: 'normal',
      remaining_tokens: 201,
    })
    expect(mapBudgetSnapshot(1000, 800, true)).toMatchObject({
      ratio: 0.8,
      status: 'warning',
      remaining_tokens: 200,
    })
    expect(mapBudgetSnapshot(1000, 999, true)).toMatchObject({
      ratio: 0.999,
      status: 'warning',
      remaining_tokens: 1,
    })
  })

  it('switches at exactly 100% based on the hard-limit flag and never returns negative remaining tokens', () => {
    expect(mapBudgetSnapshot(1000, 1000, true)).toMatchObject({
      ratio: 1,
      status: 'exceeded_hard',
      remaining_tokens: 0,
    })
    expect(mapBudgetSnapshot(1000, 1000, false)).toMatchObject({
      ratio: 1,
      status: 'exceeded_soft',
      remaining_tokens: 0,
    })
    expect(mapBudgetSnapshot(1000, 2500, true)).toMatchObject({
      ratio: 2.5,
      status: 'exceeded_hard',
      remaining_tokens: 0,
    })
    expect(mapBudgetSnapshot(1000, 2500, false)).toMatchObject({
      ratio: 2.5,
      status: 'exceeded_soft',
      remaining_tokens: 0,
    })
  })

  it('normalizes fractional and negative counter inputs and rounds ratios to six decimals', () => {
    expect(mapBudgetSnapshot(3, 2, false)).toMatchObject({ ratio: 0.666667, status: 'normal' })
    expect(mapBudgetSnapshot(-100, -5, false)).toMatchObject({
      monthly_token_budget: 0,
      used_tokens: 0,
      hard_limit: false,
      ratio: 0,
      status: 'normal',
      remaining_tokens: null,
    })
    expect(mapBudgetSnapshot(100.9, 80.9, false)).toMatchObject({
      monthly_token_budget: 100,
      used_tokens: 80,
      status: 'warning',
    })
  })
})

describe('quotaExceededError', () => {
  it('builds a 429 QUOTA_EXCEEDED error with budget details and recovery actions', () => {
    const budget = mapBudgetSnapshot(1000, 1000, true)
    const err = quotaExceededError(budget)
    expect(err).toMatchObject({
      status: 429,
      code: 'QUOTA_EXCEEDED',
      message: '本月 Token 预算已用完，新的模型调用已暂停。可提高预算、关闭预算硬限制或更换模型。',
      details: { budget, reason: 'budget_exhausted' },
    })
    expect(err.retryAfterSeconds).toBeUndefined()
  })

  it('carries the reserved-budget reason when no slice is available', () => {
    const budget = mapBudgetSnapshot(1000, 900, true)
    expect(quotaExceededError(budget, 'budget_reserved').details).toEqual({
      budget,
      reason: 'budget_reserved',
    })
  })
})
