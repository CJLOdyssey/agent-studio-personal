import { describe, expect, it } from 'vitest'
import { AppError } from '../errors.js'
import {
  isUuid,
  scheduledTaskCreateSchema,
  scheduledTaskRunsQuerySchema,
  scheduledTaskUpdateSchema,
  zodErrorForScheduled,
} from './scheduled_validation.js'

const uuid = '11111111-1111-4111-8111-111111111111'
const validCreate = {
  name: '客户周报',
  prompt: '汇总本周客户进展',
  schedule_preset: 'daily_0830',
}

describe('scheduled task create schema', () => {
  it('normalizes name and prompt and accepts all preset and custom schedule shapes', () => {
    const parsed = scheduledTaskCreateSchema.parse({
      ...validCreate,
      name: ' 客户周报 ',
      prompt: '第一行\r\n第二行  ',
      project_id: uuid,
      agent_id: null,
    })
    expect(parsed).toMatchObject({
      name: '客户周报',
      prompt: '第一行\n第二行',
      schedule_preset: 'daily_0830',
      project_id: uuid,
      agent_id: null,
    })
    for (const schedule of [
      { schedule_kind: 'daily', schedule_time: '00:00' },
      { schedule_kind: 'weekdays', schedule_time: '23:59' },
      { schedule_kind: 'weekly', schedule_time: '09:00', schedule_weekday: 1, schedule_day: null },
      {
        schedule_kind: 'monthly',
        schedule_time: '09:00',
        schedule_weekday: null,
        schedule_day: 28,
      },
    ]) {
      expect(
        scheduledTaskCreateSchema.safeParse({
          ...validCreate,
          schedule_preset: undefined,
          ...schedule,
        }).success,
        JSON.stringify(schedule),
      ).toBe(true)
    }
  })

  it('counts Unicode code points and rejects control characters and out-of-range lengths', () => {
    expect(
      scheduledTaskCreateSchema.safeParse({ ...validCreate, name: '😀'.repeat(30) }).success,
    ).toBe(true)
    expect(
      scheduledTaskCreateSchema.safeParse({ ...validCreate, name: '😀'.repeat(31) }).success,
    ).toBe(false)
    expect(scheduledTaskCreateSchema.safeParse({ ...validCreate, name: ' ' }).success).toBe(false)
    expect(scheduledTaskCreateSchema.safeParse({ ...validCreate, name: 'bad\nname' }).success).toBe(
      false,
    )
    expect(
      scheduledTaskCreateSchema.safeParse({ ...validCreate, name: 'bad\u007fname' }).success,
    ).toBe(false)
    expect(
      scheduledTaskCreateSchema.safeParse({ ...validCreate, prompt: 'a'.repeat(1201) }).success,
    ).toBe(false)
    expect(
      scheduledTaskCreateSchema.safeParse({ ...validCreate, prompt: 'line1\nline2\tok' }).success,
    ).toBe(true)
    expect(
      scheduledTaskCreateSchema.safeParse({ ...validCreate, prompt: 'bad\u0001prompt' }).success,
    ).toBe(false)
  })

  it('rejects unknown fields and invalid identifiers', () => {
    expect(scheduledTaskCreateSchema.safeParse({ ...validCreate, extra: true }).success).toBe(false)
    expect(
      scheduledTaskCreateSchema.safeParse({ ...validCreate, project_id: 'bad-uuid' }).success,
    ).toBe(false)
    expect(
      scheduledTaskCreateSchema.safeParse({ ...validCreate, agent_id: 'bad-uuid' }).success,
    ).toBe(false)
    expect(scheduledTaskCreateSchema.safeParse({ name: 'only-name', prompt: 'p' }).success).toBe(
      false,
    )
  })

  it('requires exactly one schedule shape and validates custom fields', () => {
    const invalidCases: Array<Record<string, unknown>> = [
      { ...validCreate, schedule_kind: 'daily', schedule_time: '09:00' },
      { ...validCreate, schedule_preset: undefined },
      { ...validCreate, schedule_preset: undefined, schedule_time: '09:00' },
      { ...validCreate, schedule_preset: undefined, schedule_kind: 'daily' },
      {
        ...validCreate,
        schedule_preset: undefined,
        schedule_kind: 'weekly',
        schedule_time: '09:00',
      },
      {
        ...validCreate,
        schedule_preset: undefined,
        schedule_kind: 'weekly',
        schedule_time: '09:00',
        schedule_weekday: 1,
        schedule_day: 2,
      },
      {
        ...validCreate,
        schedule_preset: undefined,
        schedule_kind: 'monthly',
        schedule_time: '09:00',
      },
      {
        ...validCreate,
        schedule_preset: undefined,
        schedule_kind: 'monthly',
        schedule_time: '09:00',
        schedule_day: 1,
        schedule_weekday: 1,
      },
      {
        ...validCreate,
        schedule_preset: undefined,
        schedule_kind: 'daily',
        schedule_time: '09:00',
        schedule_day: 1,
      },
      {
        ...validCreate,
        schedule_preset: undefined,
        schedule_kind: 'daily',
        schedule_time: '24:00',
      },
      { ...validCreate, schedule_preset: undefined, schedule_kind: 'daily', schedule_time: '9:00' },
      {
        ...validCreate,
        schedule_preset: undefined,
        schedule_kind: 'weekly',
        schedule_time: '09:00',
        schedule_weekday: 0,
      },
      {
        ...validCreate,
        schedule_preset: undefined,
        schedule_kind: 'weekly',
        schedule_time: '09:00',
        schedule_weekday: 8,
      },
      {
        ...validCreate,
        schedule_preset: undefined,
        schedule_kind: 'monthly',
        schedule_time: '09:00',
        schedule_day: 29,
      },
      {
        ...validCreate,
        schedule_preset: undefined,
        schedule_kind: 'monthly',
        schedule_time: '09:00',
        schedule_day: 1.5,
      },
      { ...validCreate, schedule_preset: 'unknown' },
    ]
    for (const input of invalidCases) {
      expect(scheduledTaskCreateSchema.safeParse(input).success, JSON.stringify(input)).toBe(false)
    }
  })
})

describe('scheduled task update and history schemas', () => {
  it('allows an empty partial update and validates each supplied schedule fragment', () => {
    expect(scheduledTaskUpdateSchema.safeParse({}).success).toBe(true)
    expect(scheduledTaskUpdateSchema.safeParse({ name: '改名' }).success).toBe(true)
    expect(
      scheduledTaskUpdateSchema.safeParse({ schedule_preset: 'weekly_mon_0900' }).success,
    ).toBe(true)
    expect(
      scheduledTaskUpdateSchema.safeParse({ schedule_kind: 'daily', schedule_time: '09:00' })
        .success,
    ).toBe(true)
    expect(
      scheduledTaskUpdateSchema.safeParse({
        schedule_kind: 'daily',
        schedule_time: '09:00',
        schedule_day: 1,
      }).success,
    ).toBe(false)
    expect(scheduledTaskUpdateSchema.safeParse({ unknown: true }).success).toBe(false)
  })

  it('keeps run history pagination within the fixed 1-10 window', () => {
    expect(scheduledTaskRunsQuerySchema.parse({})).toEqual({ limit: 10 })
    expect(scheduledTaskRunsQuerySchema.parse({ limit: '5' })).toEqual({ limit: 5 })
    expect(scheduledTaskRunsQuerySchema.parse({ limit: 1 })).toEqual({ limit: 1 })
    for (const limit of [0, 11, 1.5, 'abc']) {
      expect(scheduledTaskRunsQuerySchema.safeParse({ limit }).success, String(limit)).toBe(false)
    }
    expect(scheduledTaskRunsQuerySchema.safeParse({ extra: 1 }).success).toBe(false)
  })

  it('maps Zod issues to a structured 400 AppError and recognizes UUIDs', () => {
    expect(isUuid(uuid)).toBe(true)
    expect(isUuid('11111111-1111-4111-8111-11111111111g')).toBe(false)
    expect(isUuid(uuid.toUpperCase())).toBe(true)

    const parsed = scheduledTaskCreateSchema.safeParse({ name: '', prompt: 'ok' })
    expect(parsed.success).toBe(false)
    if (parsed.success) return
    const mapped = zodErrorForScheduled(parsed.error)
    expect(mapped).toBeInstanceOf(AppError)
    expect(mapped).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })
    expect(mapped.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'name', reason: expect.any(String) }),
      ]),
    )
  })
})
