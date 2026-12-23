import { z } from 'zod'
import {
  AUDIT_CATEGORIES,
  AUDIT_DEFAULT_RETENTION_DAYS,
  AUDIT_RANGES,
  AUDIT_RANGE_DAYS,
  auditRangeExceedsRetention,
  escapeLikePattern,
  type AuditCategory,
  type AuditFilter,
  type AuditRange,
} from '@agentstudio/contracts'
import { AppError } from '../errors.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const auditCategorySchema = z.enum(AUDIT_CATEGORIES)
const auditRangeSchema = z.enum(AUDIT_RANGES)

function emptyToUndefined(value: unknown): unknown {
  return value === '' || value === undefined ? undefined : value
}

const filterSchema = z
  .object({
    range: z.preprocess(emptyToUndefined, auditRangeSchema.optional()),
    category: z.preprocess(emptyToUndefined, auditCategorySchema.optional()),
    q: z.preprocess(
      (value) => {
        const normalized = emptyToUndefined(value)
        return typeof normalized === 'string' ? normalized.trim() : normalized
      },
      z.preprocess((value) => (value === '' ? undefined : value), z.string().max(100).optional()),
    ),
  })
  .strict()

const listSchema = z
  .object({
    range: z.preprocess(emptyToUndefined, auditRangeSchema.optional()),
    category: z.preprocess(emptyToUndefined, auditCategorySchema.optional()),
    q: z.preprocess(
      (value) => {
        const normalized = emptyToUndefined(value)
        return typeof normalized === 'string' ? normalized.trim() : normalized
      },
      z.preprocess((value) => (value === '' ? undefined : value), z.string().max(100).optional()),
    ),
    cursor: z.preprocess(emptyToUndefined, z.string().min(1).max(512).optional()),
    limit: z.preprocess(
      (value) => (typeof value === 'string' && value !== '' ? Number(value) : value),
      z.number().int().min(1).max(100).default(20),
    ),
  })
  .strict()

function validationError(field: string, reason: string, message = '请求参数不正确'): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [{ field, reason }])
}

function toZodError(error: z.ZodError): AppError {
  return new AppError(
    400,
    'VALIDATION_ERROR',
    '请求参数不正确',
    error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      reason: issue.code,
    })),
  )
}

function buildFilter(
  data: {
    range?: AuditRange
    category?: AuditCategory
    q?: string
  },
  retentionDays: number = AUDIT_DEFAULT_RETENTION_DAYS,
): AuditFilter {
  const range = data.range ?? '30d'
  if (auditRangeExceedsRetention(range, retentionDays)) {
    throw validationError('range', 'exceeds_retention', '筛选范围超过当前审计留存期')
  }
  return {
    range,
    ...(data.category ? { category: data.category } : {}),
    ...(data.q ? { q: data.q } : {}),
  }
}

export function parseAuditFilterInput(
  raw: unknown,
  retentionDays: number = AUDIT_DEFAULT_RETENTION_DAYS,
): AuditFilter {
  const parsed = filterSchema.safeParse(raw ?? {})
  if (!parsed.success) throw toZodError(parsed.error)
  return buildFilter(parsed.data, retentionDays)
}

export interface AuditListQuery {
  filter: AuditFilter
  cursor?: AuditCursor
  limit: number
}

export interface AuditCursor {
  ts: string
  id: string
}

export function parseAuditListQuery(
  raw: unknown,
  retentionDays: number = AUDIT_DEFAULT_RETENTION_DAYS,
): AuditListQuery {
  const parsed = listSchema.safeParse(raw ?? {})
  if (!parsed.success) throw toZodError(parsed.error)
  const filter = buildFilter(parsed.data, retentionDays)
  return {
    filter,
    ...(parsed.data.cursor ? { cursor: parseAuditCursor(parsed.data.cursor) } : {}),
    limit: parsed.data.limit,
  }
}

export function encodeAuditCursor(ts: string, id: string): string {
  return Buffer.from(JSON.stringify({ ts, id }), 'utf8').toString('base64url')
}

export function parseAuditCursor(cursor: string): AuditCursor {
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown
    if (typeof decoded !== 'object' || decoded === null) throw new Error('invalid')
    const { ts, id } = decoded as { ts?: unknown; id?: unknown }
    if (typeof ts !== 'string' || Number.isNaN(Date.parse(ts)) || typeof id !== 'string') {
      throw new Error('invalid')
    }
    if (!UUID_RE.test(id)) throw new Error('invalid')
    return { ts, id }
  } catch {
    throw validationError('cursor', 'invalid_cursor', '分页游标无效')
  }
}

export interface AuditSqlQuery {
  text: string
  values: unknown[]
}

/**
 * Shared filtered audit query used by the list endpoint and mirrored by the worker CSV export:
 * same range window (days from now), category, literal ILIKE q and keyset cursor ordering.
 */
export function buildAuditListSql(input: {
  userId: string
  filter: AuditFilter
  cursor?: AuditCursor
  limit?: number
}): AuditSqlQuery {
  const values: unknown[] = [input.userId, AUDIT_RANGE_DAYS[input.filter.range]]
  const where: string[] = ['user_id = $1', 'ts >= now() - make_interval(days => $2::int)']
  if (input.filter.category) {
    values.push(input.filter.category)
    where.push(`category = $${values.length}::text`)
  }
  if (input.filter.q) {
    values.push(`%${escapeLikePattern(input.filter.q)}%`)
    where.push(
      `(action ILIKE $${values.length} ESCAPE '\\' OR coalesce(target, '') ILIKE $${values.length} ESCAPE '\\')`,
    )
  }
  if (input.cursor) {
    values.push(input.cursor.ts)
    const tsIdx = values.length
    values.push(input.cursor.id)
    const idIdx = values.length
    where.push(`(ts, id) < ($${tsIdx}::timestamptz, $${idIdx}::uuid)`)
  }
  let limitSql = ''
  if (input.limit !== undefined) {
    values.push(input.limit + 1)
    limitSql = ` LIMIT $${values.length}`
  }
  return {
    text: `SELECT id, ts, category, action, target, result, request_id, metadata
           FROM audit_logs
           WHERE ${where.join(' AND ')}
           ORDER BY ts DESC, id DESC${limitSql}`,
    values,
  }
}
