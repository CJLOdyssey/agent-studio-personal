import { z } from 'zod'
import { AppError } from '../errors.js'

export const ARTIFACT_NAME_MAX_CHARS = 60
export const ARTIFACT_NAME_RAW_MAX_CHARS = 400
export const ARTIFACT_CONTENT_MAX_CHARS = 200_000
export const ARTIFACT_SUMMARY_MAX_CHARS = 200
export const ARTIFACT_VERSION_RETENTION = 20
export const ARTIFACT_LIST_DEFAULT_LIMIT = 50
export const ARTIFACT_LIST_MAX_LIMIT = 100
export const ARTIFACT_LIST_MAX_QUERY_CHARS = 200

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}

export function codePointLength(value: string): number {
  return Array.from(value).length
}

export function hasArtifactNameControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function hasArtifactContentControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      return true
    }
  }
  return false
}

export function normalizeArtifactName(raw: string): string {
  let normalized = raw.normalize('NFC').trim()
  if (!normalized) normalized = '未命名成果'
  if (/\.markdown$/i.test(normalized)) {
    normalized = `${normalized.slice(0, -'.markdown'.length)}.md`
  } else if (/\.md$/i.test(normalized)) {
    normalized = `${normalized.slice(0, -3)}.md`
  } else {
    normalized = `${normalized}.md`
  }
  let base = normalized.slice(0, -3).trim()
  if (!base) base = '未命名成果'
  const maxBase = ARTIFACT_NAME_MAX_CHARS - 3
  const chars = Array.from(base)
  if (chars.length > maxBase) {
    base = chars.slice(0, maxBase).join('').trimEnd() || '未命名成果'
  }
  return `${base}.md`
}

/**
 * Derive the 200-character plain-text summary shown in cards and stored with each version.
 * Markdown syntax is stripped without executing or interpreting embedded HTML.
 */
export function deriveArtifactSummary(content: string): string | null {
  let text = content.replace(/\r\n?/g, '\n')
  text = text.replace(/^```[^\n]*$/gm, '')
  text = text.replace(/^~~~[^\n]*$/gm, '')
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  text = text.replace(/^\s{0,3}>\s?/gm, '')
  text = text.replace(/^\s{0,3}(?:[-*+]|\d+\.)\s+/gm, '')
  text = text.replace(/^\s{0,3}(?:[-*_]\s*){3,}$/gm, '')
  text = text.replace(/`([^`]*)`/g, '$1')
  text = text.replace(/(\*\*|__)(.*?)\1/g, '$2')
  text = text.replace(/(\*|_)(.*?)\1/g, '$2')
  text = text.replace(/\s+/gu, ' ').trim()
  if (!text) return null
  return Array.from(text).slice(0, ARTIFACT_SUMMARY_MAX_CHARS).join('')
}

const nameSchema = z
  .string()
  .max(ARTIFACT_NAME_RAW_MAX_CHARS)
  .superRefine((value, ctx) => {
    if (hasArtifactNameControlChar(value)) {
      ctx.addIssue({ code: 'custom', message: '成果名称不能包含控制字符' })
    }
  })
  .transform(normalizeArtifactName)

const contentSchema = z.string().superRefine((value, ctx) => {
  if (codePointLength(value) > ARTIFACT_CONTENT_MAX_CHARS) {
    ctx.addIssue({
      code: 'custom',
      message: `成果正文不能超过 ${ARTIFACT_CONTENT_MAX_CHARS} 个字符`,
    })
  }
  if (hasArtifactContentControlChar(value)) {
    ctx.addIssue({ code: 'custom', message: '成果正文包含不支持的控制字符' })
  }
})

const uuidSchema = z.string().regex(UUID_RE, 'invalid uuid')

export const artifactCreateSchema = z
  .object({
    name: nameSchema,
    content: contentSchema,
    summary: z.string().max(ARTIFACT_SUMMARY_MAX_CHARS).optional(),
    project_id: uuidSchema.nullable().optional(),
    source_conversation_id: uuidSchema.nullable().optional(),
    source_todo_id: uuidSchema.nullable().optional(),
    source_task_id: uuidSchema.nullable().optional(),
    agent_id: uuidSchema.nullable().optional(),
  })
  .strict()

export const artifactUpdateSchema = z
  .object({
    name: nameSchema.optional(),
    content: contentSchema.optional(),
    project_id: uuidSchema.nullable().optional(),
    version: z.number().int().min(1).max(2_147_483_647).optional(),
  })
  .strict()

export interface ArtifactListQuery {
  project_id?: string
  q?: string
  cursor?: string
  limit: number
}

export function parseArtifactListQuery(raw: Record<string, unknown>): ArtifactListQuery {
  const query: ArtifactListQuery = { limit: ARTIFACT_LIST_DEFAULT_LIMIT }
  if (raw.project_id !== undefined && raw.project_id !== '') {
    const projectId = String(raw.project_id)
    if (!isUuid(projectId)) {
      throw artifactValidationError('project_id', 'invalid_uuid', '项目 ID 格式不正确')
    }
    query.project_id = projectId
  }
  if (raw.q !== undefined) {
    const q = String(raw.q).normalize('NFC').trim()
    if (codePointLength(q) > ARTIFACT_LIST_MAX_QUERY_CHARS) {
      throw artifactValidationError(
        'q',
        'too_long',
        `搜索关键词不能超过 ${ARTIFACT_LIST_MAX_QUERY_CHARS} 个字符`,
      )
    }
    if (q) query.q = q
  }
  if (raw.cursor !== undefined && raw.cursor !== '') {
    const cursor = String(raw.cursor)
    if (cursor.length > 512) {
      throw artifactValidationError('cursor', 'invalid_cursor', '分页游标无效')
    }
    query.cursor = cursor
  }
  if (raw.limit !== undefined && raw.limit !== '') {
    const limit = Number(raw.limit)
    if (!Number.isInteger(limit) || limit < 1 || limit > ARTIFACT_LIST_MAX_LIMIT) {
      throw artifactValidationError(
        'limit',
        'out_of_range',
        `分页大小应为 1 到 ${ARTIFACT_LIST_MAX_LIMIT}`,
      )
    }
    query.limit = limit
  }
  return query
}

export function parseArtifactVersionsQuery(raw: Record<string, unknown>): {
  includeContent: boolean
} {
  const value = raw.include_content
  if (value === undefined || value === '') return { includeContent: false }
  if (value === true || value === 'true' || value === '1') return { includeContent: true }
  if (value === false || value === 'false' || value === '0') return { includeContent: false }
  throw artifactValidationError('include_content', 'invalid_boolean', 'include_content 参数不正确')
}

export interface ArtifactCursor {
  ts: string
  id: string
}

export function encodeArtifactCursor(cursor: ArtifactCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')
}

export function decodeArtifactCursor(raw: string | undefined): ArtifactCursor | null {
  if (!raw) return null
  try {
    const decoded = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown
    if (typeof decoded !== 'object' || decoded === null) throw new Error('invalid')
    const { ts, id } = decoded as { ts?: unknown; id?: unknown }
    if (typeof ts !== 'string' || Number.isNaN(Date.parse(ts))) throw new Error('invalid ts')
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw new Error('invalid id')
    return { ts, id }
  } catch {
    throw artifactValidationError('cursor', 'invalid_cursor', '分页游标无效')
  }
}

export function parseArtifactRevisionParam(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw artifactValidationError('revision', 'invalid', '版本号格式不正确')
  }
  const revision = Number(raw)
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw artifactValidationError('revision', 'invalid', '版本号格式不正确')
  }
  return revision
}

export function parseArtifactVersionHeader(raw: string | undefined): number | null {
  if (raw === undefined) return null
  let normalized = raw.trim().replace(/^W\//, '')
  if (normalized.length >= 2 && normalized.startsWith('"') && normalized.endsWith('"')) {
    normalized = normalized.slice(1, -1)
  }
  if (!/^\d+$/.test(normalized)) {
    throw artifactValidationError('If-Match', 'invalid', '版本参数不正确')
  }
  const version = Number(normalized)
  if (!Number.isSafeInteger(version) || version < 1 || version > 2_147_483_647) {
    throw artifactValidationError('If-Match', 'invalid', '版本参数不正确')
  }
  return version
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`)
}

export function artifactNotFoundError(): AppError {
  return new AppError(404, 'NOT_FOUND', '成果不存在或无权访问')
}

export function artifactVersionNotFoundError(): AppError {
  return new AppError(404, 'NOT_FOUND', '历史版本不存在')
}

export function artifactValidationError(field: string, reason: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [{ field, reason }])
}

export function zodErrorForArtifacts(error: z.ZodError): AppError {
  return new AppError(
    400,
    'VALIDATION_ERROR',
    '请求参数不正确',
    error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      reason: issue.code,
      message: issue.message,
    })),
  )
}
