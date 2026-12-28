import { describe, expect, it } from 'vitest'
import {
  parseIfMatchVersion,
  settingsPatchSchema,
  usageEventsQuerySchema,
  usageExportBodySchema,
  usageSummaryQuerySchema,
} from './settings_validation.js'

const uuid = '11111111-1111-4111-8111-111111111111'

describe('settings patch validation', () => {
  it('accepts supported settings and strict field types at the boundaries', () => {
    expect(
      settingsPatchSchema.parse({
        theme: 'dark',
        default_model_id: uuid,
        global_instructions: '',
        memory_enabled: true,
        sensitive_filter_enabled: false,
        auto_cleanup_enabled: true,
        auto_cleanup_days: 180,
        monthly_token_budget: 0,
        budget_hard_limit: true,
        audit_retention_days: 365,
        confirm: false,
      }),
    ).toMatchObject({ monthly_token_budget: 0, audit_retention_days: 365 })
    expect(settingsPatchSchema.safeParse({ monthly_token_budget: 100_000_000_000 }).success).toBe(
      true,
    )
    expect(settingsPatchSchema.safeParse({}).success).toBe(true)
  })

  it('rejects unknown fields, invalid enum values and out-of-range budgets', () => {
    expect(settingsPatchSchema.safeParse({ unknown: true }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ theme: 'blue' }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ default_model_id: 'bad-uuid' }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ auto_cleanup_days: 30 }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ audit_retention_days: 90 }).success).toBe(true)
    expect(settingsPatchSchema.safeParse({ audit_retention_days: 100 }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ monthly_token_budget: -1 }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ monthly_token_budget: 1.5 }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ monthly_token_budget: 100_000_000_001 }).success).toBe(
      false,
    )
    expect(settingsPatchSchema.safeParse({ memory_enabled: 'true' }).success).toBe(false)
    expect(settingsPatchSchema.safeParse({ global_instructions: 'a'.repeat(2001) }).success).toBe(
      false,
    )
  })
})

describe('If-Match version parsing', () => {
  it('accepts weak and quoted positive integer ETags', () => {
    expect(parseIfMatchVersion(undefined)).toBeNull()
    expect(parseIfMatchVersion('1')).toBe(1)
    expect(parseIfMatchVersion('  "42" ')).toBe(42)
    expect(parseIfMatchVersion('W/"7"')).toBe(7)
    expect(parseIfMatchVersion('W/9')).toBe(9)
  })

  it('marks malformed or unsafe versions as NaN for the caller to reject', () => {
    for (const raw of ['', '0', '-1', '01', '1.5', 'abc', '"1', '"1"x', 'W/', '  ']) {
      expect(parseIfMatchVersion(raw), raw).toBeNaN()
    }
    expect(parseIfMatchVersion('9007199254740992')).toBeNaN()
  })
})

describe('usage query and export validation', () => {
  it('applies defaults and accepts all documented sources', () => {
    expect(usageSummaryQuerySchema.parse({})).toEqual({ range: 'month' })
    expect(usageExportBodySchema.parse({})).toEqual({ range: 'month' })
    expect(
      usageSummaryQuerySchema.parse({
        range: '30d',
        model: 'deepseek-flash',
        source: 'kb_query_optimize',
      }),
    ).toEqual({ range: '30d', model: 'deepseek-flash', source: 'kb_query_optimize' })
    expect(usageSummaryQuerySchema.safeParse({ source: 'unknown' }).success).toBe(false)
    expect(usageSummaryQuerySchema.safeParse({ model: 'x'.repeat(101) }).success).toBe(false)
    expect(usageSummaryQuerySchema.safeParse({ extra: 1 }).success).toBe(false)
    expect(usageExportBodySchema.safeParse({ extra: 1 }).success).toBe(false)
  })

  it('coerces event limits and enforces pagination bounds and cursor length', () => {
    expect(usageEventsQuerySchema.parse({})).toMatchObject({ range: 'month', limit: 20 })
    expect(usageEventsQuerySchema.parse({ limit: '1' }).limit).toBe(1)
    expect(usageEventsQuerySchema.parse({ limit: 100 }).limit).toBe(100)
    for (const limit of [0, 101, 1.5, 'abc', '']) {
      expect(usageEventsQuerySchema.safeParse({ limit }).success, String(limit)).toBe(false)
    }
    expect(usageEventsQuerySchema.safeParse({ cursor: '' }).success).toBe(false)
    expect(usageEventsQuerySchema.safeParse({ cursor: 'a'.repeat(513) }).success).toBe(false)
    expect(usageEventsQuerySchema.safeParse({ cursor: 'a'.repeat(512) }).success).toBe(true)
    expect(usageEventsQuerySchema.safeParse({ extra: true }).success).toBe(false)
  })
})
