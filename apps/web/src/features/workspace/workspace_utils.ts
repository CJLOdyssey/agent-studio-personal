import type { TodoItem, TodoScope } from '../../api/endpoints'
import { fieldIssues } from '../../lib/errors'
import { t } from '../../i18n'

export const TODO_STATUSES = ['todo', 'doing', 'done'] as const
export const TODO_PRIORITIES = ['high', 'medium', 'low'] as const
export const TODO_REPEATS = ['none', 'daily', 'weekly', 'monthly'] as const

export const TODO_STATUS_LABEL: Record<TodoItem['status'], string> = {
  todo: t('todo.status.todo'),
  doing: t('todo.status.doing'),
  done: t('todo.status.done'),
}

export const TODO_PRIORITY_LABEL: Record<TodoItem['priority'], string> = {
  high: t('todo.priority.high'),
  medium: t('todo.priority.medium'),
  low: t('todo.priority.low'),
}

export const TODO_REPEAT_LABEL: Record<TodoItem['repeat'], string> = {
  none: '不重复',
  daily: '每天',
  weekly: '每周',
  monthly: '每月',
}

export const TODO_SCOPE_LABEL: Record<TodoScope, string> = {
  all: '全部',
  today: '今天与逾期',
  '7d': '未来 7 天',
  overdue: '已逾期',
  done: '已完成',
}

export type DueTone = '' | 'overdue' | 'today' | 'soon'

export interface DueMeta {
  text: string
  tone: DueTone
}

export function shanghaiTodayKey(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? ''
  return `${pick('year')}-${pick('month')}-${pick('day')}`
}

export function isValidDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  if (!year || !month || !day) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  )
}

export function addDays(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split('-').map(Number)
  const date = new Date(Date.UTC(year!, month! - 1, day! + days))
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

export function dayDiff(dueDate: string, today: string): number | null {
  if (!isValidDateKey(dueDate) || !isValidDateKey(today)) return null
  const [dy, dm, dd] = dueDate.split('-').map(Number)
  const [ty, tm, td] = today.split('-').map(Number)
  const due = Date.UTC(dy!, dm! - 1, dd!)
  const base = Date.UTC(ty!, tm! - 1, td!)
  return Math.round((due - base) / 86_400_000)
}

export function shortDateLabel(dateKey: string): string {
  const [, month, day] = dateKey.split('-').map(Number)
  if (!month || !day) return dateKey
  return `${month}月${day}日`
}

export function dueMeta(todo: TodoItem, today: string = shanghaiTodayKey()): DueMeta {
  if (!todo.due_date) return { text: '未设截止', tone: '' }
  const short = shortDateLabel(todo.due_date)
  if (todo.status === 'done') return { text: short, tone: '' }
  const diff = dayDiff(todo.due_date, today)
  if (diff == null) return { text: short, tone: '' }
  if (diff < 0) return { text: `已逾期 ${Math.abs(diff)} 天`, tone: 'overdue' }
  if (diff === 0) return { text: '今天', tone: 'today' }
  if (diff === 1) return { text: '明天', tone: 'soon' }
  if (diff <= 7) return { text: `${diff} 天后 · ${short}`, tone: 'soon' }
  return { text: short, tone: '' }
}

export interface CalendarCell {
  dateKey: string
  day: number
  outside: boolean
  isToday: boolean
}

export function buildMonthGrid(
  monthKey: string,
  today: string = shanghaiTodayKey(),
): CalendarCell[] {
  const [year, month] = monthKey.split('-').map(Number)
  if (!year || !month) return []
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  const mondayOffset = (firstWeekday + 6) % 7
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const totalCells = Math.ceil((mondayOffset + daysInMonth) / 7) * 7
  const cells: CalendarCell[] = []
  const pad = (value: number) => String(value).padStart(2, '0')
  for (let index = 0; index < totalCells; index += 1) {
    const date = new Date(Date.UTC(year, month - 1, 1 - mondayOffset + index))
    const key = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
    cells.push({
      dateKey: key,
      day: date.getUTCDate(),
      outside: date.getUTCMonth() !== month - 1,
      isToday: key === today,
    })
  }
  return cells
}

export function shiftMonth(monthKey: string, delta: number): string {
  const [year, month] = monthKey.split('-').map(Number)
  if (!year || !month) return shanghaiTodayKey().slice(0, 7)
  const date = new Date(Date.UTC(year, month - 1 + delta, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

export function monthLabel(monthKey: string): string {
  const [year, month] = monthKey.split('-').map(Number)
  if (!year || !month) return monthKey
  return `${year}年${month}月`
}

export function filteredByUnassigned(items: TodoItem[], projectFilter: string): TodoItem[] {
  if (projectFilter !== 'none') return items
  return items.filter((todo) => !todo.project_id)
}

export function openTodoCount(items: TodoItem[]): number {
  return items.filter((todo) => todo.status !== 'done').length
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `todo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

export function todoFieldMessage(error: unknown, field: string): string | undefined {
  const issue = fieldIssues(error).find((item) => item.field === field)
  if (!issue) return undefined
  if (field === 'project_id' && issue.reason === 'archived') {
    return '项目已归档，请先恢复项目后再关联待办任务'
  }
  if (field === 'project_id' && issue.reason === 'not_found') {
    return '所选项目不存在或无权访问'
  }
  if (field === 'due_date') return '截止日期格式不正确'
  if (field === 'title' && issue.reason === 'required') return '请输入待办任务标题'
  if (field === 'title' && issue.reason === 'too_long') return '标题不能超过 80 个字符'
  if (field === 'notes' && issue.reason === 'too_long') return '备注不能超过 1000 个字符'
  if (field === 'subtasks') return '子任务内容不合法，请检查后重试'
  return issue.message
}

export function todoErrorText(error: unknown, fallback = '操作失败，请稍后重试'): string {
  const projectMessage = todoFieldMessage(error, 'project_id')
  if (projectMessage) return projectMessage
  const dueMessage = todoFieldMessage(error, 'due_date')
  if (dueMessage) return dueMessage
  if (error instanceof Error && error.message) return error.message
  return fallback
}
