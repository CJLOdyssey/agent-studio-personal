import { describe, expect, it } from 'vitest'
import { AppError } from '../errors.js'
import {
  buildAuditListSql,
  encodeAuditCursor,
  parseAuditCursor,
  parseAuditFilterInput,
  parseAuditListQuery,
} from './audit_filter.js'

const cursorId = '11111111-1111-4111-8111-111111111111'
const cursorTs = '2026-12-25T08:00:00.000Z'

function expectValidationError(run: () => unknown, field: string, reason?: string): void {
  try {
    run()
    throw new Error('expected validation failure')
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    const appError = error as AppError
    expect(appError.status).toBe(400)
    expect(appError.code).toBe('VALIDATION_ERROR')
    const details = appError.details as Array<{ field: string; reason: string }>
    expect(details.some((item) => item.field === field)).toBe(true)
    if (reason)
      expect(details.some((item) => item.field === field && item.reason === reason)).toBe(true)
  }
}

describe('audit filter parsing', () => {
  it('defaults to the last 30 days and omits empty query fields', () => {
    expect(parseAuditFilterInput({})).toEqual({ range: '30d' })
    expect(parseAuditFilterInput({ range: '', category: '', q: '   ' })).toEqual({ range: '30d' })
    expect(parseAuditFilterInput({ range: '7d', category: '安全', q: ' 登录 ' })).toEqual({
      range: '7d',
      category: '安全',
      q: '登录',
    })
  })

  it('rejects invalid enums, unknown fields, overlong queries and ranges exceeding retention', () => {
    expectValidationError(() => parseAuditFilterInput({ range: '14d' }), 'range')
    expectValidationError(() => parseAuditFilterInput({ category: '未知分类' }), 'category')
    expectValidationError(() => parseAuditFilterInput({ q: 'a'.repeat(101) }), 'q')
    expectValidationError(() => parseAuditFilterInput({ extra: true }), 'body')
    expectValidationError(
      () => parseAuditFilterInput({ range: '365d' }, 180),
      'range',
      'exceeds_retention',
    )
    expect(parseAuditFilterInput({ range: '365d' }, 365)).toEqual({ range: '365d' })
  })

  it('rejects malformed list queries and parses numeric limits from query strings', () => {
    expect(parseAuditListQuery({})).toEqual({ filter: { range: '30d' }, limit: 20 })
    expect(parseAuditListQuery({ limit: '100' }).limit).toBe(100)
    expect(parseAuditListQuery({ limit: 1 }).limit).toBe(1)
    for (const limit of ['0', '101', '1.5', 'abc', '']) {
      expectValidationError(() => parseAuditListQuery({ limit }), 'limit')
    }
    expectValidationError(() => parseAuditListQuery({ unknown: '1' }), 'body')
    expect(parseAuditListQuery({ cursor: '' })).toEqual({ filter: { range: '30d' }, limit: 20 })
  })
})

describe('audit pagination cursor', () => {
  it('round-trips timestamp and UUID through an opaque base64url token', () => {
    const encoded = encodeAuditCursor(cursorTs, cursorId)
    expect(encoded).not.toContain('+')
    expect(encoded).not.toContain('/')
    expect(encoded).not.toContain('=')
    expect(parseAuditCursor(encoded)).toEqual({ ts: cursorTs, id: cursorId })
  })

  it('rejects tampered JSON, invalid timestamps and non-UUID ids', () => {
    const encodeRaw = (value: unknown) =>
      Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
    const invalid = [
      'not-base64-json',
      encodeRaw(null),
      encodeRaw({ ts: 'not-a-date', id: cursorId }),
      encodeRaw({ ts: cursorTs, id: 'not-a-uuid' }),
      encodeRaw({ ts: cursorTs }),
      encodeRaw({ id: cursorId }),
    ]
    for (const token of invalid) {
      expectValidationError(() => parseAuditCursor(token), 'cursor', 'invalid_cursor')
    }
  })
})

describe('audit SQL builder', () => {
  it('parameterizes every user-controlled field and escapes LIKE wildcards literally', () => {
    const cursor = { ts: cursorTs, id: cursorId }
    const query = buildAuditListSql({
      userId: 'user-1',
      filter: { range: '90d', category: '安全', q: '100%_done\\now' },
      cursor,
      limit: 20,
    })
    expect(query.text).toContain('user_id = $1')
    expect(query.text).toContain("action ILIKE $4 ESCAPE '\\'")
    expect(query.text).toContain('(ts, id) < ($5::timestamptz, $6::uuid)')
    expect(query.text).toContain('LIMIT $7')
    expect(query.text).not.toContain('100%_done')
    expect(query.values).toEqual([
      'user-1',
      90,
      '安全',
      '%100\\%\\_done\\\\now%',
      cursorTs,
      cursorId,
      21,
    ])
  })

  it('never treats injection-shaped keywords as SQL syntax', () => {
    const keyword = "' OR 1=1; DROP TABLE audit_logs --"
    const query = buildAuditListSql({
      userId: 'user-2',
      filter: { range: '7d', q: keyword },
    })
    expect(query.text).not.toContain('DROP TABLE')
    expect(query.text).not.toContain('1=1')
    expect(query.values).toEqual(['user-2', 7, "%' OR 1=1; DROP TABLE audit\\_logs --%"])
    expect(query.text).not.toContain('LIMIT')
  })
})
