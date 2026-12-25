import { describe, expect, it } from 'vitest'
import { cn, formatDateTime, formatNumber, formatPercent, formatTokenCount } from './format'

describe('number formatting helpers', () => {
  it('formats token counts with K/M suffixes and em dash for invalid input', () => {
    expect(formatTokenCount(null)).toBe('—')
    expect(formatTokenCount(undefined)).toBe('—')
    expect(formatTokenCount(Number.NaN)).toBe('—')
    expect(formatTokenCount(0)).toBe('0')
    expect(formatTokenCount(999.4)).toBe('999')
    expect(formatTokenCount(1000)).toBe('1K')
    expect(formatTokenCount(1500)).toBe('1.5K')
    expect(formatTokenCount(1_000_000)).toBe('1M')
    expect(formatTokenCount(1_500_000)).toBe('1.5M')
  })

  it('formats integers for zh-CN and degrades invalid values safely', () => {
    expect(formatNumber(null)).toBe('—')
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe('—')
    expect(formatNumber(1234.6)).toBe('1,235')
    expect(formatNumber(0)).toBe('0')
  })

  it('formats percentages and invalid ratios predictably', () => {
    expect(formatPercent(null)).toBe('0%')
    expect(formatPercent(undefined)).toBe('0%')
    expect(formatPercent(Number.NaN)).toBe('0%')
    expect(formatPercent(0)).toBe('0%')
    expect(formatPercent(0.804)).toBe('80%')
    expect(formatPercent(0.805)).toBe('81%')
    expect(formatPercent(1)).toBe('100%')
  })

  it('formats valid dates and returns an em dash for empty or invalid timestamps', () => {
    expect(formatDateTime(null)).toBe('—')
    expect(formatDateTime('')).toBe('—')
    expect(formatDateTime('not-a-date')).toBe('—')
    const formatted = formatDateTime('2026-12-25T12:00:00.000Z')
    expect(formatted).toContain('2026')
    expect(formatted).not.toBe('—')
  })

  it('joins truthy class names and drops empty entries', () => {
    expect(cn('a', false, null, undefined, 'b')).toBe('a b')
    expect(cn()).toBe('')
  })
})
