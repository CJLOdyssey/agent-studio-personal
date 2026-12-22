import { describe, expect, it } from 'vitest'
import {
  nextRepeatDueDate,
  shanghaiTodayKey,
  todoCreateSchema,
  todoUpdateSchema,
} from './todos_validation.js'

describe('recurring todo date rules', () => {
  it('clamps monthly recurrences at month end and rolls over years', () => {
    expect(nextRepeatDueDate('2026-01-31', 'monthly')).toBe('2026-02-28')
    expect(nextRepeatDueDate('2027-01-31', 'monthly')).toBe('2027-02-28')
    expect(nextRepeatDueDate('2028-01-31', 'monthly')).toBe('2028-02-29')
    expect(nextRepeatDueDate('2027-03-31', 'monthly')).toBe('2027-04-30')
    expect(nextRepeatDueDate('2027-12-31', 'monthly')).toBe('2028-01-31')
    expect(nextRepeatDueDate('2027-01-30', 'monthly')).toBe('2027-02-28')
  })

  it('advances daily and weekly recurrences by calendar days and ignores none', () => {
    expect(nextRepeatDueDate('2027-12-31', 'daily')).toBe('2028-01-01')
    expect(nextRepeatDueDate('2028-02-28', 'daily')).toBe('2028-02-29')
    expect(nextRepeatDueDate('2026-12-31', 'weekly')).toBe('2027-01-07')
    expect(nextRepeatDueDate('2027-12-28', 'weekly')).toBe('2028-01-04')
    expect(nextRepeatDueDate('2027-01-31', 'none')).toBeNull()
    expect(nextRepeatDueDate('2027-02-30', 'daily')).toBeNull()
  })

  it('uses the Asia/Shanghai calendar date around UTC midnight', () => {
    expect(shanghaiTodayKey(new Date('2026-12-22T15:59:59Z'))).toBe('2026-12-22')
    expect(shanghaiTodayKey(new Date('2026-12-22T16:00:00Z'))).toBe('2026-12-23')
  })
})

describe('todo request validation', () => {
  it('normalizes titles and notes and applies defaults', () => {
    const parsed = todoCreateSchema.parse({
      title: '  周报  ',
      notes: '  第一行\r\n第二行  ',
      subtasks: [{ title: '  收集数据  ', done: false }],
    })
    expect(parsed).toEqual({
      title: '周报',
      notes: '第一行\n第二行',
      subtasks: [{ title: '收集数据', done: false }],
    })
  })

  it('rejects invalid dates, control characters, empty titles and unknown fields', () => {
    expect(todoCreateSchema.safeParse({ title: '   ' }).success).toBe(false)
    expect(todoCreateSchema.safeParse({ title: 'a\u0007b' }).success).toBe(false)
    expect(todoCreateSchema.safeParse({ title: 'x'.repeat(81) }).success).toBe(false)
    expect(todoCreateSchema.safeParse({ title: 'valid', due_date: '2027-02-30' }).success).toBe(
      false,
    )
    expect(todoCreateSchema.safeParse({ title: 'valid', notes: 'a\u0001b' }).success).toBe(false)
    expect(todoCreateSchema.safeParse({ title: 'x', extra: 1 }).success).toBe(false)
    expect(todoCreateSchema.safeParse({ title: 'valid', notes: 'x'.repeat(1001) }).success).toBe(
      false,
    )
    expect(
      todoCreateSchema.safeParse({
        title: 'valid',
        subtasks: Array.from({ length: 21 }, () => ({ title: '子任务', done: false })),
      }).success,
    ).toBe(false)
  })

  it('accepts null clearing on update and rejects unknown fields', () => {
    const parsed = todoUpdateSchema.parse({ due_date: null, repeat: 'none', version: 2 })
    expect(parsed).toEqual({ due_date: null, repeat: 'none', version: 2 })
    expect(todoUpdateSchema.safeParse({ status: 'doing', reminder: '09:00' }).success).toBe(false)
    expect(todoUpdateSchema.safeParse({ version: 0 }).success).toBe(false)
  })
})
