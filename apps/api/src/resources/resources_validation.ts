import { z } from 'zod'
import {
  analyzePromptTemplate,
  PROMPT_CONTENT_MAX_CHARS,
  PROMPT_VARIABLE_MAX_OCCURRENCES,
  RESOURCE_DESCRIPTION_MAX_CHARS,
  RESOURCE_NAME_MAX_CHARS,
  SKILL_CONTENT_MAX_CHARS,
} from '@agentstudio/contracts'
import { AppError } from '../errors.js'

export { PROMPT_VARIABLE_MAX_OCCURRENCES }

export type ContentResourceType = 'skill' | 'prompt'
export type SupportedResourceType = ContentResourceType | 'tool' | 'mcp'
export type ResourceStatus = 'enabled' | 'disabled'

export interface ResourceValidationIssue {
  field: string
  reason: string
  message?: string
  position?: number
  variable?: string
}

export type ResourceFieldResult =
  { ok: true; value: string } | { ok: false; issue: ResourceValidationIssue }

export type ResourceDescriptionResult =
  { ok: true; value: string | null } | { ok: false; issue: ResourceValidationIssue }

const RESOURCE_TYPES = ['skill', 'prompt', 'tool', 'mcp'] as const

function charLength(value: string): number {
  return Array.from(value).length
}

function hasControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function validateResourceName(raw: string): ResourceFieldResult {
  const value = raw.normalize('NFC').trim()
  if (value.length === 0) {
    return {
      ok: false,
      issue: { field: 'name', reason: 'required', message: '请输入资源名称' },
    }
  }
  if (charLength(value) > RESOURCE_NAME_MAX_CHARS) {
    return {
      ok: false,
      issue: {
        field: 'name',
        reason: 'too_long',
        message: `名称不能超过 ${RESOURCE_NAME_MAX_CHARS} 个字符`,
      },
    }
  }
  if (hasControlChar(value)) {
    return {
      ok: false,
      issue: { field: 'name', reason: 'invalid_chars', message: '名称不能包含控制字符' },
    }
  }
  return { ok: true, value }
}

export function normalizeResourceDescription(
  raw: string | null | undefined,
): ResourceDescriptionResult {
  if (raw === null || raw === undefined) return { ok: true, value: null }
  const value = raw.trim()
  if (value.length === 0) return { ok: true, value: null }
  if (charLength(value) > RESOURCE_DESCRIPTION_MAX_CHARS) {
    return {
      ok: false,
      issue: {
        field: 'description',
        reason: 'too_long',
        message: `说明不能超过 ${RESOURCE_DESCRIPTION_MAX_CHARS} 个字符`,
      },
    }
  }
  return { ok: true, value }
}

export function validateResourceContent(
  type: ContentResourceType,
  raw: string,
): ResourceFieldResult {
  const label = type === 'skill' ? '技能内容' : '提示词内容'
  if (raw.trim().length === 0) {
    return {
      ok: false,
      issue: { field: 'content', reason: 'required', message: `请输入${label}` },
    }
  }
  const max = type === 'skill' ? SKILL_CONTENT_MAX_CHARS : PROMPT_CONTENT_MAX_CHARS
  if (charLength(raw) > max) {
    return {
      ok: false,
      issue: {
        field: 'content',
        reason: 'too_long',
        message: `${label}不能超过 ${max} 个字符`,
      },
    }
  }
  if (type === 'prompt') {
    const analysis = analyzePromptTemplate(raw)
    if (!analysis.ok) {
      return {
        ok: false,
        issue: {
          field: 'content',
          reason: analysis.issue.reason,
          message: analysis.issue.message,
          position: analysis.issue.position,
          ...(analysis.issue.variable ? { variable: analysis.issue.variable } : {}),
        },
      }
    }
  }
  return { ok: true, value: raw }
}

export function validationError(
  field: string,
  reason: string,
  message: string,
  extra: Record<string, unknown> = {},
): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [{ field, reason, message, ...extra }])
}

export function issueError(issue: ResourceValidationIssue): AppError {
  return new AppError(400, 'VALIDATION_ERROR', issue.message ?? '请求参数不正确', [issue])
}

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

export function ensureSupportedResourceType(type: string): SupportedResourceType {
  if (type === 'skill' || type === 'prompt' || type === 'tool' || type === 'mcp') return type
  throw validationError('type', 'invalid_value', '资源类型不正确')
}

export function assertRawResourceTypeSupported(rawBody: unknown): void {
  if (typeof rawBody !== 'object' || rawBody === null) return
  const type = (rawBody as { type?: unknown }).type
  if (typeof type === 'string') ensureSupportedResourceType(type)
}

const resourceNameSchema = z.string().max(RESOURCE_NAME_MAX_CHARS * 4)
const resourceDescriptionSchema = z.string().max(RESOURCE_DESCRIPTION_MAX_CHARS * 4)
const resourceContentSchema = z.string().max(SKILL_CONTENT_MAX_CHARS * 4)

export const resourceCreateSchema = z
  .object({
    type: z.enum(['skill', 'prompt']),
    name: resourceNameSchema,
    description: resourceDescriptionSchema.nullable().optional(),
    content: resourceContentSchema,
    status: z.enum(['enabled', 'disabled']).optional(),
  })
  .strict()

export const resourceUpdateSchema = z
  .object({
    type: z.unknown().optional(),
    name: resourceNameSchema.optional(),
    description: resourceDescriptionSchema.nullable().optional(),
    content: resourceContentSchema.optional(),
    status: z.enum(['enabled', 'disabled']).optional(),
    version: z.number().int().min(1).optional(),
    expected_version: z.number().int().min(1).optional(),
    tool: z.unknown().optional(),
    mcp: z.unknown().optional(),
  })
  .strict()

export const resourceBulkSchema = z
  .object({
    action: z.enum(['enable', 'disable', 'delete']),
    ids: z.array(z.string().uuid()).min(1).max(100),
  })
  .strict()

export interface ResourceListQuery {
  type: SupportedResourceType | null
  status: ResourceStatus | null
  q: string | null
}

export function parseResourceListQuery(query: {
  type?: unknown
  status?: unknown
  q?: unknown
}): ResourceListQuery {
  let type: SupportedResourceType | null = null
  if (query.type !== undefined && query.type !== '') {
    if (typeof query.type !== 'string' || !RESOURCE_TYPES.includes(query.type as never)) {
      throw validationError('type', 'invalid_value', '资源类型不正确')
    }
    type = ensureSupportedResourceType(query.type)
  }

  let status: ResourceStatus | null = null
  if (query.status !== undefined && query.status !== '') {
    if (query.status !== 'enabled' && query.status !== 'disabled') {
      throw validationError('status', 'invalid_value', '资源状态不正确')
    }
    status = query.status
  }

  let q: string | null = null
  if (query.q !== undefined) {
    if (typeof query.q !== 'string') {
      throw validationError('q', 'invalid_type', '搜索关键词不正确')
    }
    const trimmed = query.q.trim()
    if (trimmed.length > 200) {
      throw validationError('q', 'too_long', '搜索关键词不能超过 200 个字符')
    }
    q = trimmed.length > 0 ? trimmed : null
  }

  return { type, status, q }
}

export function parseResourceVersionHeader(raw: string | undefined): number | null {
  if (raw === undefined) return null
  let normalized = raw.trim().replace(/^W\//, '')
  if (normalized.length >= 2 && normalized.startsWith('"') && normalized.endsWith('"')) {
    normalized = normalized.slice(1, -1)
  }
  if (!/^\d+$/.test(normalized)) {
    throw validationError('If-Match', 'invalid', '版本参数格式不正确')
  }
  const value = Number(normalized)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw validationError('If-Match', 'invalid', '版本参数格式不正确')
  }
  return value
}
