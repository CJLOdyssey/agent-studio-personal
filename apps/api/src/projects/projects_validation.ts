import { z } from 'zod'
import { AppError } from '../errors.js'

export const PROJECT_NAME_MAX_CHARS = 30
export const PROJECT_DESCRIPTION_MAX_CHARS = 80
export const PROJECT_INSTRUCTIONS_MAX_CHARS = 1000
export const PROJECT_FILE_MAX_COUNT = 10
export const PROJECT_FILE_NAME_MAX_CHARS = 255
export const PROJECT_MEMORY_MIN_CHARS = 3
export const PROJECT_MEMORY_MAX_CHARS = 160
export const PROJECT_MEMORY_MAX_COUNT = 20
export const PROJECT_KB_MAX_COUNT = 10
export const PROJECT_TONES = ['blue', 'green', 'amber', 'purple'] as const
export type ProjectTone = (typeof PROJECT_TONES)[number]

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function hasSingleLineControlChar(value: string): boolean {
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0
    if (codePoint <= 0x1f || codePoint === 0x7f) return true
  }
  return false
}

export function hasControlChar(value: string): boolean {
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0
    if (
      codePoint <= 0x08 ||
      codePoint === 0x0b ||
      codePoint === 0x0c ||
      (codePoint >= 0x0e && codePoint <= 0x1f) ||
      codePoint === 0x7f
    ) {
      return true
    }
  }
  return false
}

function codePointLength(value: string): number {
  return Array.from(value).length
}

function normalizeSingleLine(value: string): string {
  return value.normalize('NFC').trim()
}

function normalizeProjectName(raw: string): string {
  return normalizeSingleLine(raw)
}

function normalizeDescription(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  const normalized = normalizeSingleLine(raw)
  return normalized.length === 0 ? null : normalized
}

function normalizeInstructions(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  const normalized = raw.normalize('NFC').replace(/\r\n/g, '\n').trim()
  return normalized.length === 0 ? null : normalized
}

export function normalizeMemoryContent(raw: string): string {
  return raw.normalize('NFC').trim()
}

export function memoryComparable(content: string): string {
  return normalizeMemoryContent(content).replace(/\s+/gu, '')
}

const projectNameSchema = z
  .string()
  .superRefine((value, ctx) => {
    const normalized = normalizeProjectName(value)
    const length = codePointLength(normalized)
    if (length < 1) {
      ctx.addIssue({ code: 'custom', message: '项目名称不能为空' })
      return
    }
    if (length > PROJECT_NAME_MAX_CHARS) {
      ctx.addIssue({ code: 'custom', message: `项目名称不能超过 ${PROJECT_NAME_MAX_CHARS} 个字符` })
      return
    }
    if (hasSingleLineControlChar(normalized)) {
      ctx.addIssue({ code: 'custom', message: '项目名称不能包含控制字符' })
    }
  })
  .transform(normalizeProjectName)

const descriptionSchema = z
  .string()
  .nullable()
  .superRefine((value, ctx) => {
    if (value === null) return
    const normalized = normalizeDescription(value) ?? ''
    if (codePointLength(normalized) > PROJECT_DESCRIPTION_MAX_CHARS) {
      ctx.addIssue({
        code: 'custom',
        message: `项目说明不能超过 ${PROJECT_DESCRIPTION_MAX_CHARS} 个字符`,
      })
      return
    }
    if (hasSingleLineControlChar(normalized)) {
      ctx.addIssue({ code: 'custom', message: '项目说明不能包含控制字符' })
    }
  })
  .transform((value) => normalizeDescription(value) ?? null)

const instructionsSchema = z
  .string()
  .nullable()
  .superRefine((value, ctx) => {
    if (value === null) return
    const normalized = normalizeInstructions(value) ?? ''
    if (codePointLength(normalized) > PROJECT_INSTRUCTIONS_MAX_CHARS) {
      ctx.addIssue({
        code: 'custom',
        message: `项目指令不能超过 ${PROJECT_INSTRUCTIONS_MAX_CHARS} 个字符`,
      })
      return
    }
    if (hasControlChar(normalized)) {
      ctx.addIssue({ code: 'custom', message: '项目指令包含不允许的控制字符' })
    }
  })
  .transform((value) => normalizeInstructions(value) ?? null)

export const projectCreateSchema = z
  .object({
    name: projectNameSchema,
    description: descriptionSchema.optional(),
    instructions: instructionsSchema.optional(),
  })
  .strict()

export const projectUpdateSchema = z
  .object({
    name: projectNameSchema.optional(),
    description: descriptionSchema.optional(),
    instructions: instructionsSchema.optional(),
  })
  .strict()

export const projectListQuerySchema = z
  .object({
    status: z.enum(['active', 'archived']).optional(),
    q: z.string().max(100).optional(),
    sort: z
      .enum(['updated_at:desc', 'updated_at:asc', 'created_at:desc'])
      .default('updated_at:desc'),
    cursor: z.string().max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export const projectConversationsQuerySchema = z
  .object({
    cursor: z.string().max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export const projectFileAddSchema = z
  .object({
    file_id: z.string().regex(UUID_RE, 'invalid uuid'),
    name: z.string().max(PROJECT_FILE_NAME_MAX_CHARS).optional(),
  })
  .strict()

export const projectMemoryCreateSchema = z
  .object({
    content: z
      .string()
      .superRefine((value, ctx) => {
        const normalized = normalizeMemoryContent(value)
        const length = codePointLength(normalized)
        if (length < PROJECT_MEMORY_MIN_CHARS) {
          ctx.addIssue({
            code: 'custom',
            message: `项目记忆至少 ${PROJECT_MEMORY_MIN_CHARS} 个字`,
          })
          return
        }
        if (length > PROJECT_MEMORY_MAX_CHARS) {
          ctx.addIssue({
            code: 'custom',
            message: `项目记忆不能超过 ${PROJECT_MEMORY_MAX_CHARS} 个字`,
          })
          return
        }
        if (hasSingleLineControlChar(normalized)) {
          ctx.addIssue({ code: 'custom', message: '项目记忆不能包含控制字符' })
        }
      })
      .transform(normalizeMemoryContent),
  })
  .strict()

export const projectKbSetSchema = z
  .object({
    kb_ids: z
      .array(z.string().regex(UUID_RE, 'invalid uuid'))
      .max(PROJECT_KB_MAX_COUNT)
      .superRefine((values, ctx) => {
        if (new Set(values).size !== values.length) {
          ctx.addIssue({ code: 'custom', message: '知识库关联不能重复' })
        }
      }),
  })
  .strict()

export function zodError(error: z.ZodError): AppError {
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

export function validationError(field: string, reason: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [{ field, reason }])
}

export function projectArchivedError(): AppError {
  return new AppError(409, 'PROJECT_ARCHIVED', '项目已归档，请先恢复项目后再操作', [
    { field: 'project_id', reason: 'archived' },
  ])
}

export function projectNotFoundError(): AppError {
  return new AppError(404, 'NOT_FOUND', '项目不存在或无权访问')
}

export function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}

export function iconForProjectName(name: string): string {
  const first = Array.from(name.normalize('NFC'))[0]
  return first ?? '项'
}

export function toneForProjectCount(count: number): ProjectTone {
  const index = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0
  return PROJECT_TONES[index % PROJECT_TONES.length]!
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`)
}

export interface ProjectCursor {
  sort: 'updated_at:desc' | 'updated_at:asc' | 'created_at:desc'
  ts: string
  id: string
}

export function encodeProjectCursor(cursor: ProjectCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')
}

export function decodeProjectCursor(
  raw: string | undefined,
  expectedSort: ProjectCursor['sort'],
): ProjectCursor | null {
  if (!raw) return null
  try {
    const decoded = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown
    if (typeof decoded !== 'object' || decoded === null) throw new Error('invalid')
    const { sort, ts, id } = decoded as { sort?: unknown; ts?: unknown; id?: unknown }
    if (sort !== expectedSort) throw new Error('sort mismatch')
    if (typeof ts !== 'string' || Number.isNaN(Date.parse(ts))) throw new Error('invalid ts')
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw new Error('invalid id')
    return { sort: expectedSort, ts, id }
  } catch {
    throw validationError('cursor', 'invalid_cursor', '分页游标无效')
  }
}
