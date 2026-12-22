import { z } from 'zod'
import {
  SCHEDULE_PRESETS,
  SCHEDULE_PRESET_KEYS,
  nextScheduleOccurrence,
  nextScheduleForPreset,
  type SchedulePreset,
} from '@agentstudio/contracts'
import { AppError } from '../errors.js'
import { hasControlChar, hasSingleLineControlChar } from '../projects/projects_validation.js'

export const SCHEDULED_TASK_NAME_MAX_CHARS = 30
export const SCHEDULED_TASK_PROMPT_MAX_CHARS = 1200
export const TASK_RUN_HISTORY_DEFAULT = 10
export const TASK_RUN_HISTORY_MAX = 10

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}

function codePointLength(value: string): number {
  return Array.from(value).length
}

function normalizeName(raw: string): string {
  return raw.normalize('NFC').trim()
}

function normalizePrompt(raw: string): string {
  return raw.normalize('NFC').replace(/\r\n/g, '\n').trim()
}

const nameSchema = z
  .string()
  .superRefine((value, ctx) => {
    const normalized = normalizeName(value)
    const length = codePointLength(normalized)
    if (length < 1) {
      ctx.addIssue({ code: 'custom', message: '定时任务名称不能为空' })
      return
    }
    if (length > SCHEDULED_TASK_NAME_MAX_CHARS) {
      ctx.addIssue({
        code: 'custom',
        message: `定时任务名称不能超过 ${SCHEDULED_TASK_NAME_MAX_CHARS} 个字符`,
      })
      return
    }
    if (hasSingleLineControlChar(normalized)) {
      ctx.addIssue({ code: 'custom', message: '定时任务名称不能包含控制字符' })
    }
  })
  .transform(normalizeName)

const promptSchema = z
  .string()
  .superRefine((value, ctx) => {
    const normalized = normalizePrompt(value)
    const length = codePointLength(normalized)
    if (length < 1) {
      ctx.addIssue({ code: 'custom', message: '定时任务提示词不能为空' })
      return
    }
    if (length > SCHEDULED_TASK_PROMPT_MAX_CHARS) {
      ctx.addIssue({
        code: 'custom',
        message: `定时任务提示词不能超过 ${SCHEDULED_TASK_PROMPT_MAX_CHARS} 个字符`,
      })
      return
    }
    if (hasControlChar(normalized)) {
      ctx.addIssue({ code: 'custom', message: '定时任务提示词包含不支持的控制字符' })
    }
  })
  .transform(normalizePrompt)

const presetSchema = z.enum(SCHEDULE_PRESET_KEYS as [SchedulePreset, ...SchedulePreset[]])
const scheduleKindSchema = z.enum(['daily', 'weekdays', 'weekly', 'monthly'])
const scheduleTimeSchema = z
  .string()
  .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, '运行时间格式应为 HH:mm')
const scheduleWeekdaySchema = z.number().int().min(1).max(7)
const scheduleDaySchema = z.number().int().min(1).max(28)

export const CUSTOM_SCHEDULE_PRESET = 'custom'

interface ScheduleInputShape {
  schedule_preset?: SchedulePreset
  schedule_kind?: 'daily' | 'weekdays' | 'weekly' | 'monthly'
  schedule_time?: string
  schedule_weekday?: number | null
  schedule_day?: number | null
}

function validateScheduleShape(
  input: ScheduleInputShape,
  ctx: z.RefinementCtx,
  options: { required: boolean },
): void {
  const hasPreset = input.schedule_preset !== undefined
  const hasCustomFields =
    input.schedule_kind !== undefined ||
    input.schedule_time !== undefined ||
    input.schedule_weekday !== undefined ||
    input.schedule_day !== undefined
  if (!hasPreset && !hasCustomFields) {
    if (options.required) {
      ctx.addIssue({
        code: 'custom',
        path: ['schedule_preset'],
        message: '请选择运行时间预设或填写自定义计划',
      })
    }
    return
  }
  if (hasPreset && hasCustomFields) {
    ctx.addIssue({
      code: 'custom',
      path: ['schedule_preset'],
      message: '不能同时提供预设与自定义计划字段',
    })
    return
  }
  if (hasPreset) return
  if (!input.schedule_kind) {
    ctx.addIssue({ code: 'custom', path: ['schedule_kind'], message: '请选择计划类型' })
  }
  if (!input.schedule_time) {
    ctx.addIssue({ code: 'custom', path: ['schedule_time'], message: '请填写运行时间' })
  }
  if (!input.schedule_kind) return
  const weekday = input.schedule_weekday ?? null
  const day = input.schedule_day ?? null
  if (input.schedule_kind === 'weekly') {
    if (weekday === null) {
      ctx.addIssue({ code: 'custom', path: ['schedule_weekday'], message: '请选择每周运行日' })
    }
    if (day !== null) {
      ctx.addIssue({ code: 'custom', path: ['schedule_day'], message: '每周计划不能设置日期' })
    }
  } else if (input.schedule_kind === 'monthly') {
    if (day === null) {
      ctx.addIssue({ code: 'custom', path: ['schedule_day'], message: '请选择每月运行日期' })
    }
    if (weekday !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['schedule_weekday'],
        message: '每月计划不能设置星期',
      })
    }
  } else if (weekday !== null || day !== null) {
    ctx.addIssue({
      code: 'custom',
      path: ['schedule_kind'],
      message: '每天或工作日计划不能设置星期或日期',
    })
  }
}

const scheduleOptionalFields = {
  schedule_preset: presetSchema.optional(),
  schedule_kind: scheduleKindSchema.optional(),
  schedule_time: scheduleTimeSchema.optional(),
  schedule_weekday: scheduleWeekdaySchema.nullable().optional(),
  schedule_day: scheduleDaySchema.nullable().optional(),
}

export const scheduledTaskCreateSchema = z
  .object({
    name: nameSchema,
    project_id: z.string().uuid().nullable().optional(),
    agent_id: z.string().uuid().nullable().optional(),
    ...scheduleOptionalFields,
    prompt: promptSchema,
  })
  .strict()
  .superRefine((input, ctx) => validateScheduleShape(input, ctx, { required: true }))

export const scheduledTaskUpdateSchema = z
  .object({
    name: nameSchema.optional(),
    project_id: z.string().uuid().nullable().optional(),
    agent_id: z.string().uuid().nullable().optional(),
    ...scheduleOptionalFields,
    prompt: promptSchema.optional(),
  })
  .strict()
  .superRefine((input, ctx) => validateScheduleShape(input, ctx, { required: false }))

export const scheduledTaskRunsQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(TASK_RUN_HISTORY_MAX)
      .default(TASK_RUN_HISTORY_DEFAULT),
  })
  .strict()

export function zodErrorForScheduled(error: z.ZodError): AppError {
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

export function parseTaskIdempotencyKey(raw: string | undefined): string {
  const value = (raw ?? '').trim()
  if (value.length < 1 || value.length > 120) {
    throw validationError('Idempotency-Key', 'required', '请提供合法的 Idempotency-Key')
  }
  return value
}

export function scheduledTaskNotFoundError(): AppError {
  return new AppError(404, 'NOT_FOUND', '定时任务不存在或无权访问')
}

export function scheduledTaskRunNotFoundError(): AppError {
  return new AppError(404, 'NOT_FOUND', '运行记录不存在或无权访问')
}

export function taskPausedError(): AppError {
  return new AppError(409, 'TASK_PAUSED', '定时任务已暂停，请先启用后再运行', [
    { field: 'status', reason: 'paused' },
  ])
}

export function taskAlreadyRunningError(): AppError {
  return new AppError(409, 'TASK_ALREADY_RUNNING', '该定时任务已有进行中的运行，请稍后再试', [
    { field: 'status', reason: 'running' },
  ])
}

export function taskRunNotFailedError(): AppError {
  return new AppError(409, 'TASK_RUN_NOT_FAILED', '仅失败的运行记录可以手动重试')
}

export interface ScheduleSpec {
  kind: 'daily' | 'weekdays' | 'weekly' | 'monthly'
  time: string
  weekday: number | null
  day: number | null
  preset: string
}

export function nextRunAt(spec: ScheduleSpec, after: Date): Date {
  return nextScheduleOccurrence(spec, after)
}

export function nextRunForTaskFields(
  task: {
    schedule_preset: string
    schedule_kind: 'daily' | 'weekdays' | 'weekly' | 'monthly'
    schedule_time: string
    schedule_weekday: number | null
    schedule_day: number | null
  },
  after: Date,
): Date {
  return nextScheduleOccurrence(
    {
      kind: task.schedule_kind,
      time: task.schedule_time,
      weekday: task.schedule_weekday,
      day: task.schedule_day,
    },
    after,
  )
}

export function resolveScheduleInput(input: ScheduleInputShape): ScheduleSpec {
  if (input.schedule_preset) return presetSpec(input.schedule_preset)
  if (!input.schedule_kind || !input.schedule_time) throw new Error('incomplete custom schedule')
  return {
    kind: input.schedule_kind,
    time: input.schedule_time,
    weekday: input.schedule_kind === 'weekly' ? (input.schedule_weekday ?? null) : null,
    day: input.schedule_kind === 'monthly' ? (input.schedule_day ?? null) : null,
    preset: CUSTOM_SCHEDULE_PRESET,
  }
}

export function hasScheduleInput(input: ScheduleInputShape): boolean {
  return (
    input.schedule_preset !== undefined ||
    input.schedule_kind !== undefined ||
    input.schedule_time !== undefined ||
    input.schedule_weekday !== undefined ||
    input.schedule_day !== undefined
  )
}

export function presetSpec(preset: string): ScheduleSpec {
  if (preset in SCHEDULE_PRESETS) {
    const entry = SCHEDULE_PRESETS[preset as SchedulePreset]
    return {
      kind: entry.kind,
      time: entry.time,
      weekday: entry.weekday,
      day: entry.day,
      preset,
    }
  }
  throw new Error('unsupported schedule preset')
}

export function nextRunForPreset(preset: string, after: Date): Date {
  return nextScheduleForPreset(preset, after)
}

export function formatShanghaiDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
}
