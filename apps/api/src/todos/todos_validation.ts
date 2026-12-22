import { z } from 'zod'
import { AppError } from '../errors.js'
import { hasSingleLineControlChar } from '../projects/projects_validation.js'

export const TODO_TITLE_MAX_CHARS = 80
export const TODO_NOTES_MAX_CHARS = 1000
export const TODO_SUBTASK_MAX_COUNT = 20
export const TODO_STATUSES = ['todo', 'doing', 'done'] as const
export const TODO_PRIORITIES = ['high', 'medium', 'low'] as const
export const TODO_REPEATS = ['none', 'daily', 'weekly', 'monthly'] as const
export const TODO_SCOPES = ['all', 'today', '7d', 'overdue', 'done'] as const
export const TODO_SORTS = [
  'smart',
  'due_date:asc',
  'due_date:desc',
  'priority:desc',
  'priority:asc',
  'created_at:desc',
  'created_at:asc',
  'updated_at:desc',
  'updated_at:asc',
] as const

export type TodoStatus = (typeof TODO_STATUSES)[number]
export type TodoPriority = (typeof TODO_PRIORITIES)[number]
export type TodoRepeat = (typeof TODO_REPEATS)[number]
export type TodoScope = (typeof TODO_SCOPES)[number]
export type TodoSort = (typeof TODO_SORTS)[number]

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}

export function hasTodoControlChar(value: string): boolean {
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

function codePointLength(value: string): number {
  return Array.from(value).length
}

export function normalizeTodoTitle(raw: string): string {
  return raw.normalize('NFC').trim()
}

export function normalizeTodoNotes(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  const normalized = raw.normalize('NFC').replace(/\r\n/g, '\n').trim()
  return normalized.length === 0 ? null : normalized
}

export function isValidDateKey(value: string): boolean {
  const match = DATE_RE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  )
}

function formatDateKey(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, '0')
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function parseDateKey(value: string): [number, number, number] {
  const match = DATE_RE.exec(value)
  if (!match || !isValidDateKey(value)) throw new Error('invalid due date')
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function addDays(dateKey: string, days: number): string {
  const [year, month, day] = parseDateKey(dateKey)
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return formatDateKey(date)
}

export function addMonthsClamped(dateKey: string, months: number): string {
  const [year, month, day] = parseDateKey(dateKey)
  const targetMonthIndex = month - 1 + months
  const targetYear = year + Math.floor(targetMonthIndex / 12)
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  const clampedDay = Math.min(day, lastDay)
  return formatDateKey(new Date(Date.UTC(targetYear, targetMonth, clampedDay)))
}

export function nextRepeatDueDate(dueDate: string, repeat: TodoRepeat): string | null {
  if (!isValidDateKey(dueDate) || repeat === 'none') return null
  if (repeat === 'daily') return addDays(dueDate, 1)
  if (repeat === 'weekly') return addDays(dueDate, 7)
  return addMonthsClamped(dueDate, 1)
}

/** Current calendar date in Asia/Shanghai, independent of host timezone. */
export function shanghaiTodayKey(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

const titleSchema = z
  .string()
  .superRefine((value, ctx) => {
    const normalized = normalizeTodoTitle(value)
    const length = codePointLength(normalized)
    if (length < 1) {
      ctx.addIssue({ code: 'custom', message: '待办标题不能为空' })
      return
    }
    if (length > TODO_TITLE_MAX_CHARS) {
      ctx.addIssue({ code: 'custom', message: `待办标题不能超过 ${TODO_TITLE_MAX_CHARS} 个字符` })
      return
    }
    if (hasSingleLineControlChar(normalized)) {
      ctx.addIssue({ code: 'custom', message: '待办标题不能包含控制字符' })
    }
  })
  .transform(normalizeTodoTitle)

const notesSchema = z
  .string()
  .nullable()
  .superRefine((value, ctx) => {
    const normalized = normalizeTodoNotes(value) ?? ''
    if (codePointLength(normalized) > TODO_NOTES_MAX_CHARS) {
      ctx.addIssue({ code: 'custom', message: `备注不能超过 ${TODO_NOTES_MAX_CHARS} 个字符` })
      return
    }
    if (hasTodoControlChar(normalized)) {
      ctx.addIssue({ code: 'custom', message: '备注包含不支持的控制字符' })
    }
  })
  .transform((value) => normalizeTodoNotes(value) ?? null)

const dueDateSchema = z
  .string()
  .nullable()
  .superRefine((value, ctx) => {
    if (value !== null && !isValidDateKey(value)) {
      ctx.addIssue({ code: 'custom', message: '截止日期格式应为 YYYY-MM-DD' })
    }
  })

const subtaskSchema = z
  .object({
    title: titleSchema,
    done: z.boolean(),
  })
  .strict()

const subtasksSchema = z.array(subtaskSchema).max(TODO_SUBTASK_MAX_COUNT).optional()

const uuidSchema = z.string().regex(UUID_RE, 'invalid uuid')

export const todoCreateSchema = z
  .object({
    title: titleSchema,
    notes: notesSchema.optional(),
    project_id: uuidSchema.nullable().optional(),
    status: z.enum(TODO_STATUSES).optional(),
    priority: z.enum(TODO_PRIORITIES).optional(),
    due_date: dueDateSchema.optional(),
    repeat: z.enum(TODO_REPEATS).optional(),
    linked_conversation_id: uuidSchema.nullable().optional(),
    subtasks: subtasksSchema,
  })
  .strict()

export const todoUpdateSchema = z
  .object({
    title: titleSchema.optional(),
    notes: notesSchema.optional(),
    project_id: uuidSchema.nullable().optional(),
    status: z.enum(TODO_STATUSES).optional(),
    priority: z.enum(TODO_PRIORITIES).optional(),
    due_date: dueDateSchema.optional(),
    repeat: z.enum(TODO_REPEATS).optional(),
    linked_conversation_id: uuidSchema.nullable().optional(),
    subtasks: subtasksSchema,
    version: z.number().int().min(1).max(2_147_483_647).optional(),
  })
  .strict()

export interface TodoListQuery {
  scope: TodoScope
  project_id?: string
  q?: string
  sort: TodoSort
}

export function parseTodoListQuery(raw: Record<string, unknown>): TodoListQuery {
  const scope = raw.scope === undefined ? 'all' : String(raw.scope)
  if (!(TODO_SCOPES as readonly string[]).includes(scope)) {
    throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
      { field: 'scope', reason: 'invalid_enum' },
    ])
  }
  const sort = raw.sort === undefined || raw.sort === '' ? 'smart' : String(raw.sort)
  if (!(TODO_SORTS as readonly string[]).includes(sort)) {
    throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
      { field: 'sort', reason: 'invalid_enum' },
    ])
  }
  const query: TodoListQuery = {
    scope: scope as TodoScope,
    sort: sort as TodoSort,
  }
  if (raw.project_id !== undefined && raw.project_id !== '') {
    const projectId = String(raw.project_id)
    if (!isUuid(projectId)) {
      throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
        { field: 'project_id', reason: 'invalid_uuid' },
      ])
    }
    query.project_id = projectId
  }
  if (raw.q !== undefined) {
    const q = String(raw.q).normalize('NFC').trim()
    if (codePointLength(q) > 200) {
      throw new AppError(400, 'VALIDATION_ERROR', '搜索关键词不能超过 200 个字符', [
        { field: 'q', reason: 'too_long' },
      ])
    }
    if (q) query.q = q
  }
  return query
}

export function parseTodoIdempotencyKey(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const key = raw.trim()
  if (!key || key.length > 120 || hasTodoControlChar(key)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key 不正确', [
      { field: 'Idempotency-Key', reason: 'invalid' },
    ])
  }
  return key
}

export function todoValidationError(field: string, reason: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [{ field, reason }])
}

export function zodErrorForTodos(error: z.ZodError): AppError {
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
