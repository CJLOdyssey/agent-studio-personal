import { describe, expect, it } from 'vitest'
import { AppError } from '../errors.js'
import {
  normalizeResourceDescription,
  parseResourceListQuery,
  parseResourceVersionHeader,
  resourceBulkSchema,
  resourceCreateSchema,
  resourceUpdateSchema,
  validateResourceContent,
  validateResourceName,
} from './resources_validation.js'

function issueOf(
  result: ReturnType<typeof validateResourceName> | ReturnType<typeof validateResourceContent>,
) {
  if (result.ok) throw new Error('expected validation failure')
  return result.issue
}

describe('resource field validation', () => {
  it('trims and length-checks resource names', () => {
    expect(validateResourceName('  需求拆解  ')).toEqual({ ok: true, value: '需求拆解' })
    expect(issueOf(validateResourceName('   '))).toMatchObject({
      field: 'name',
      reason: 'required',
    })
    expect(validateResourceName('名'.repeat(30)).ok).toBe(true)
    expect(issueOf(validateResourceName('名'.repeat(31)))).toMatchObject({
      field: 'name',
      reason: 'too_long',
    })
    expect(issueOf(validateResourceName('名称\u0007控制'))).toMatchObject({
      field: 'name',
      reason: 'invalid_chars',
    })
  })

  it('normalizes optional descriptions and enforces the length limit', () => {
    expect(normalizeResourceDescription(null)).toEqual({ ok: true, value: null })
    expect(normalizeResourceDescription('   ')).toEqual({ ok: true, value: null })
    expect(normalizeResourceDescription('  说明  ')).toEqual({ ok: true, value: '说明' })
    expect(normalizeResourceDescription('说'.repeat(200)).ok).toBe(true)
    const tooLong = normalizeResourceDescription('说'.repeat(201))
    expect(tooLong.ok).toBe(false)
    if (!tooLong.ok) {
      expect(tooLong.issue).toMatchObject({ field: 'description', reason: 'too_long' })
    }
  })

  it('enforces per-type content limits and validates prompt placeholders', () => {
    expect(validateResourceContent('skill', '步骤一\n步骤二')).toEqual({
      ok: true,
      value: '步骤一\n步骤二',
    })
    expect(issueOf(validateResourceContent('skill', '   '))).toMatchObject({
      field: 'content',
      reason: 'required',
    })
    expect(validateResourceContent('skill', '技'.repeat(20000)).ok).toBe(true)
    expect(issueOf(validateResourceContent('skill', '技'.repeat(20001)))).toMatchObject({
      field: 'content',
      reason: 'too_long',
    })
    expect(validateResourceContent('prompt', '请分析 {{topic}} 与 {{ topic }}').ok).toBe(true)
    expect(validateResourceContent('prompt', '提'.repeat(8000)).ok).toBe(true)
    expect(issueOf(validateResourceContent('prompt', '提'.repeat(8001)))).toMatchObject({
      field: 'content',
      reason: 'too_long',
    })

    const invalidCases = [
      ['请分析 {{ bad-name }}', 'invalid_variable_name', 5],
      ['请分析 {{}}', 'empty_variable', 5],
      ['请分析 {{topic', 'unclosed_variable', 5],
      ['请分析 topic }}', 'unmatched_closing_braces', 11],
    ] as const
    for (const [content, reason, position] of invalidCases) {
      const issue = issueOf(validateResourceContent('prompt', content))
      expect(issue).toMatchObject({ field: 'content', reason, position })
      expect(issue.message).toContain(`第 ${position} 个字符`)
    }

    const many = Array.from({ length: 21 }, () => '{{topic}}').join(' ')
    const tooMany = issueOf(validateResourceContent('prompt', many))
    expect(tooMany).toMatchObject({
      field: 'content',
      reason: 'too_many_occurrences',
      variable: 'topic',
    })
  })
})

describe('resource request parsing', () => {
  it('parses list filters and rejects unsupported resource types', () => {
    expect(parseResourceListQuery({})).toEqual({ type: null, status: null, q: null })
    expect(parseResourceListQuery({ type: 'prompt', status: 'disabled', q: ' 周报 ' })).toEqual({
      type: 'prompt',
      status: 'disabled',
      q: '周报',
    })
    for (const type of ['tool', 'mcp'] as const) {
      expect(parseResourceListQuery({ type })).toEqual({ type, status: null, q: null })
    }
    expect(() => parseResourceListQuery({ type: 'unknown' })).toThrowError(
      expect.objectContaining<Partial<AppError>>({ code: 'VALIDATION_ERROR' }),
    )
    expect(() => parseResourceListQuery({ status: 'paused' })).toThrowError(
      expect.objectContaining<Partial<AppError>>({ code: 'VALIDATION_ERROR' }),
    )
    expect(() => parseResourceListQuery({ q: '字'.repeat(201) })).toThrowError(
      expect.objectContaining<Partial<AppError>>({ code: 'VALIDATION_ERROR' }),
    )
  })

  it('parses version headers and rejects malformed values', () => {
    expect(parseResourceVersionHeader(undefined)).toBeNull()
    expect(parseResourceVersionHeader('3')).toBe(3)
    expect(parseResourceVersionHeader('"3"')).toBe(3)
    expect(parseResourceVersionHeader('W/"3"')).toBe(3)
    for (const raw of ['', '0', '-1', '"3', 'abc']) {
      expect(() => parseResourceVersionHeader(raw)).toThrowError(
        expect.objectContaining<Partial<AppError>>({
          status: 400,
          code: 'VALIDATION_ERROR',
          details: [expect.objectContaining({ field: 'If-Match', reason: 'invalid' })],
        }),
      )
    }
  })

  it('rejects unknown create/update fields and empty bulk selections', () => {
    expect(
      resourceCreateSchema.safeParse({
        type: 'skill',
        name: '技能',
        content: '内容',
        extra: true,
      }).success,
    ).toBe(false)
    expect(resourceUpdateSchema.safeParse({ name: '新名' }).success).toBe(true)
    expect(resourceUpdateSchema.safeParse({ content: '新内容', expected_version: 2 }).success).toBe(
      true,
    )
    expect(resourceUpdateSchema.safeParse({ content: '新内容', expected_version: 0 }).success).toBe(
      false,
    )
    expect(
      resourceUpdateSchema.safeParse({ content: '新内容', expected_version: 1.5 }).success,
    ).toBe(false)
    expect(resourceBulkSchema.safeParse({ action: 'enable', ids: [] }).success).toBe(false)
    expect(resourceBulkSchema.safeParse({ action: 'enable', ids: ['not-a-uuid'] }).success).toBe(
      false,
    )
  })
})
