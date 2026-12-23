import { z } from 'zod'
import { AppError } from '../errors.js'

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,64}$/

function uuidField() {
  return z.string().regex(UUID_RE, 'invalid uuid')
}

export const chatStreamBodySchema = z
  .object({
    conversation_id: uuidField().optional(),
    project_id: uuidField().nullable().optional(),
    agent_id: uuidField().optional(),
    kb_ids: z.array(uuidField()).max(10).optional(),
    model_id: uuidField().optional(),
    content: z
      .string()
      .min(1)
      .max(20_000)
      .refine((value) => value.trim().length > 0, 'content must not be blank'),
    attachment_file_ids: z.array(uuidField()).max(5).optional(),
  })
  .strict()

export type ChatStreamInput = z.infer<typeof chatStreamBodySchema>

export const agentTrialBodySchema = z
  .object({
    message: z
      .string()
      .max(20_000)
      .transform((value) => value.trim())
      .refine((value) => value.length >= 1, 'message must not be blank'),
  })
  .strict()

export type AgentTrialInput = z.infer<typeof agentTrialBodySchema>

export const conversationPatchSchema = z
  .object({
    title: z
      .string()
      .max(240)
      .transform((value) => value.trim())
      .refine((value) => value.length >= 1 && value.length <= 60, 'title length must be 1-60'),
  })
  .strict()

export const stopConversationSchema = z
  .object({
    message_id: uuidField(),
  })
  .strict()

const limitSchema = z.coerce.number().int().min(1).max(100).default(20)

export const conversationListQuerySchema = z
  .object({
    project_id: uuidField().optional(),
    q: z.string().max(200).optional(),
    scope: z.enum(['all', 'project']).optional(),
    cursor: z.string().max(512).optional(),
    limit: limitSchema,
  })
  .strict()

export type ConversationListQuery = z.infer<typeof conversationListQuerySchema>

export const messageListQuerySchema = z
  .object({
    cursor: z.string().max(512).optional(),
    limit: limitSchema,
  })
  .strict()

export type MessageListQuery = z.infer<typeof messageListQuerySchema>

export function parseWith<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value ?? {})
  if (!parsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      '请求参数不正确',
      parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        reason: issue.code,
      })),
    )
  }
  return parsed.data
}

export function requireUuidParam(value: string, field: string): string {
  if (!UUID_RE.test(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
      { field, reason: 'invalid_uuid' },
    ])
  }
  return value
}

export function parseIdempotencyKey(raw: string | undefined): string {
  if (!raw || !IDEMPOTENCY_KEY_RE.test(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
      { field: 'Idempotency-Key', reason: raw ? 'invalid' : 'required' },
    ])
  }
  return raw
}

export interface ChatCursor {
  ts: string
  id: string
}

export function encodeChatCursor(ts: string, id: string): string {
  return Buffer.from(JSON.stringify({ ts, id }), 'utf8').toString('base64url')
}

export function decodeChatCursor(cursor: string | undefined): ChatCursor | null {
  if (!cursor) return null
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown
    if (typeof decoded !== 'object' || decoded === null) throw new Error('invalid')
    const { ts, id } = decoded as { ts?: unknown; id?: unknown }
    if (typeof ts !== 'string' || Number.isNaN(Date.parse(ts))) throw new Error('invalid')
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw new Error('invalid')
    return { ts, id }
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
      { field: 'cursor', reason: 'invalid_cursor' },
    ])
  }
}

export function defaultConversationTitle(content: string): string {
  const normalized = content.replace(/\s+/g, ' ').trim()
  const chars = Array.from(normalized)
  const title = chars.slice(0, 30).join('').trim()
  return title.length > 0 ? title : '新对话'
}

export const toolCallConfirmBodySchema = z
  .object({
    decision: z.enum(['approve', 'deny']),
  })
  .strict()
