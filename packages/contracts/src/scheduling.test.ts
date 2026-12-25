import { describe, expect, it } from 'vitest'
import {
  nextScheduleForPreset,
  nextScheduleOccurrence,
  SCHEDULE_PRESET_KEYS,
  type ScheduleRule,
} from './scheduling.js'

const daily: ScheduleRule = { kind: 'daily', time: '08:30', weekday: null, day: null }
const weekdays: ScheduleRule = { kind: 'weekdays', time: '09:00', weekday: null, day: null }
const weeklyMonday: ScheduleRule = {
  kind: 'weekly',
  time: '09:00',
  weekday: 1,
  day: null,
}
const monthlyFirst: ScheduleRule = {
  kind: 'monthly',
  time: '09:00',
  weekday: null,
  day: 1,
}

describe('nextScheduleOccurrence', () => {
  it('uses Asia/Shanghai wall-clock time and is strictly after the reference instant', () => {
    expect(nextScheduleOccurrence(daily, new Date('2026-12-25T00:29:59.000Z'))).toEqual(
      new Date('2026-12-25T00:30:00.000Z'),
    )
    expect(nextScheduleOccurrence(daily, new Date('2026-12-25T00:30:00.000Z'))).toEqual(
      new Date('2026-12-26T00:30:00.000Z'),
    )
    // 2026-12-26 01:00 in Shanghai is still 2026-12-25 in UTC; the next 08:30 is the same Shanghai day.
    expect(nextScheduleOccurrence(daily, new Date('2026-12-25T17:00:00.000Z'))).toEqual(
      new Date('2026-12-26T00:30:00.000Z'),
    )
  })

  it('returns the same weekday before the run time and skips the weekend after it', () => {
    expect(nextScheduleOccurrence(weekdays, new Date('2026-12-25T00:59:59.000Z'))).toEqual(
      new Date('2026-12-25T01:00:00.000Z'),
    )
    expect(nextScheduleOccurrence(weekdays, new Date('2026-12-25T01:30:00.000Z'))).toEqual(
      new Date('2026-12-28T01:00:00.000Z'),
    )
  })

  it('computes weekly and monthly schedules across month and year boundaries', () => {
    expect(nextScheduleOccurrence(weeklyMonday, new Date('2026-12-25T02:00:00.000Z'))).toEqual(
      new Date('2026-12-28T01:00:00.000Z'),
    )
    expect(nextScheduleOccurrence(monthlyFirst, new Date('2026-12-01T01:00:00.000Z'))).toEqual(
      new Date('2027-01-01T01:00:00.000Z'),
    )
    expect(nextScheduleOccurrence(monthlyFirst, new Date('2027-01-01T01:00:00.000Z'))).toEqual(
      new Date('2027-02-01T01:00:00.000Z'),
    )
  })

  it('rejects malformed times and rules that can never match', () => {
    expect(() =>
      nextScheduleOccurrence({ ...daily, time: '24:00' }, new Date('2026-12-25T00:00:00.000Z')),
    ).toThrow('invalid schedule time')
    expect(() =>
      nextScheduleOccurrence({ ...daily, time: '8:30' }, new Date('2026-12-25T00:00:00.000Z')),
    ).toThrow('invalid schedule time')
    expect(() =>
      nextScheduleOccurrence({ ...weeklyMonday, weekday: 8 }, new Date('2026-12-25T00:00:00.000Z')),
    ).toThrow('unable to compute next schedule occurrence')
    expect(() =>
      nextScheduleOccurrence({ ...monthlyFirst, day: 32 }, new Date('2026-12-25T00:00:00.000Z')),
    ).toThrow('unable to compute next schedule occurrence')
  })
})

describe('nextScheduleForPreset', () => {
  it('exposes all presets as valid inputs and rejects unknown keys', () => {
    expect(SCHEDULE_PRESET_KEYS).toEqual([
      'daily_0830',
      'weekdays_0900',
      'weekly_mon_0900',
      'weekly_fri_1700',
      'monthly_1_0900',
    ])
    expect(nextScheduleForPreset('weekly_fri_1700', new Date('2026-12-25T09:00:00.000Z'))).toEqual(
      new Date('2027-01-01T09:00:00.000Z'),
    )
    expect(() =>
      nextScheduleForPreset('weekly_fri_1800', new Date('2026-12-25T00:00:00.000Z')),
    ).toThrow('unsupported schedule preset')
  })
})
