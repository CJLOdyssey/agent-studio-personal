export const SCHEDULE_PRESETS = {
  daily_0830: {
    label: '每天 08:30',
    kind: 'daily',
    time: '08:30',
    weekday: null,
    day: null,
  },
  weekdays_0900: {
    label: '工作日 09:00',
    kind: 'weekdays',
    time: '09:00',
    weekday: null,
    day: null,
  },
  weekly_mon_0900: {
    label: '每周一 09:00',
    kind: 'weekly',
    time: '09:00',
    weekday: 1,
    day: null,
  },
  weekly_fri_1700: {
    label: '每周五 17:00',
    kind: 'weekly',
    time: '17:00',
    weekday: 5,
    day: null,
  },
  monthly_1_0900: {
    label: '每月 1 日 09:00',
    kind: 'monthly',
    time: '09:00',
    weekday: null,
    day: 1,
  },
} as const

export type SchedulePreset = keyof typeof SCHEDULE_PRESETS
export type ScheduleKind = (typeof SCHEDULE_PRESETS)[SchedulePreset]['kind']

export const SCHEDULE_PRESET_KEYS = Object.keys(SCHEDULE_PRESETS) as SchedulePreset[]

export const SCHEDULED_TASK_RUNS_QUEUE_NAME = 'agentstudio-scheduled-task-runs'
export const SCHEDULED_TASK_RUN_JOB_NAME = 'scheduled-task-run'

export interface ScheduleRule {
  kind: 'daily' | 'weekdays' | 'weekly' | 'monthly'
  time: string
  weekday: number | null
  day: number | null
}

interface ShanghaiDateParts {
  year: number
  month: number
  day: number
}

function shanghaiDateParts(date: Date): ShanghaiDateParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const get = (type: string): number =>
    Number(parts.find((part) => part.type === type)?.value ?? '0')
  return { year: get('year'), month: get('month'), day: get('day') }
}

function parseScheduleTime(time: string): { hour: number; minute: number } {
  const match = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(time)
  if (!match) throw new Error('invalid schedule time')
  return { hour: Number(match[1]), minute: Number(match[2]) }
}

/**
 * Next occurrence strictly after `after` in Asia/Shanghai (fixed UTC+8, no DST).
 * Monthly rules are constrained to day 1-28 so every month has the configured date.
 */
export function nextScheduleOccurrence(rule: ScheduleRule, after: Date): Date {
  const { hour, minute } = parseScheduleTime(rule.time)
  const base = shanghaiDateParts(after)
  for (let offset = 0; offset <= 370; offset += 1) {
    const dayUtc = new Date(Date.UTC(base.year, base.month - 1, base.day + offset))
    const year = dayUtc.getUTCFullYear()
    const month = dayUtc.getUTCMonth() + 1
    const day = dayUtc.getUTCDate()
    const weekday = ((dayUtc.getUTCDay() + 6) % 7) + 1
    const matches =
      rule.kind === 'daily' ||
      (rule.kind === 'weekdays' && weekday <= 5) ||
      (rule.kind === 'weekly' && weekday === rule.weekday) ||
      (rule.kind === 'monthly' && day === rule.day)
    if (!matches) continue
    const candidate = new Date(Date.UTC(year, month - 1, day, hour - 8, minute, 0, 0))
    if (candidate.getTime() > after.getTime()) return candidate
  }
  throw new Error('unable to compute next schedule occurrence')
}

export function nextScheduleForPreset(preset: string, after: Date): Date {
  if (!(preset in SCHEDULE_PRESETS)) throw new Error('unsupported schedule preset')
  const entry = SCHEDULE_PRESETS[preset as SchedulePreset]
  return nextScheduleOccurrence(entry, after)
}
