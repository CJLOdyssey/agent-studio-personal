import { describe, expect, it } from 'vitest'
import type { TodoItem } from '../../api/endpoints'
import { ApiError } from '../../auth_store'
import {
  addDays,
  buildMonthGrid,
  dayDiff,
  dueMeta,
  filteredByUnassigned,
  monthLabel,
  openTodoCount,
  shanghaiTodayKey,
  shiftMonth,
  todoFieldMessage,
} from './workspace_utils'

function todo(partial: Partial<TodoItem> = {}): TodoItem {
  return {
    id: 'todo-1',
    title: '待办',
    priority: 'medium',
    repeat: 'none',
    status: 'todo',
    version: 1,
    ...partial,
  }
}

describe('workspace date and due helpers', () => {
  it('derives today from Asia/Shanghai across UTC day boundaries', () => {
    expect(shanghaiTodayKey(new Date('2026-12-22T16:30:00Z'))).toBe('2026-12-23')
    expect(shanghaiTodayKey(new Date('2026-12-23T15:59:59Z'))).toBe('2026-12-23')
    expect(shanghaiTodayKey(new Date('2026-12-23T16:00:00Z'))).toBe('2026-12-24')
  })

  it('adds days across month and year boundaries and computes day difference', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(dayDiff('2026-12-20', '2026-12-23')).toBe(-3)
    expect(dayDiff('2026-12-23', '2026-12-23')).toBe(0)
    expect(dayDiff('bad', '2026-12-23')).toBeNull()
  })

  it('describes overdue, today, tomorrow, upcoming and completed due dates', () => {
    const today = '2026-12-23'
    expect(dueMeta(todo(), today)).toEqual({ text: '未设截止', tone: '' })
    expect(dueMeta(todo({ due_date: '2026-12-20' }), today)).toEqual({
      text: '已逾期 3 天',
      tone: 'overdue',
    })
    expect(dueMeta(todo({ due_date: '2026-12-23' }), today)).toEqual({
      text: '今天',
      tone: 'today',
    })
    expect(dueMeta(todo({ due_date: '2026-12-24' }), today)).toEqual({
      text: '明天',
      tone: 'soon',
    })
    expect(dueMeta(todo({ due_date: '2026-12-26' }), today)).toEqual({
      text: '3 天后 · 12月26日',
      tone: 'soon',
    })
    expect(dueMeta(todo({ due_date: '2027-01-02' }), today)).toEqual({
      text: '1月2日',
      tone: '',
    })
    expect(dueMeta(todo({ status: 'done', due_date: '2026-12-20' }), today)).toEqual({
      text: '12月20日',
      tone: '',
    })
  })

  it('builds Monday-first month grids and shifts months across years', () => {
    const dec = buildMonthGrid('2026-12', '2026-12-23')
    expect(dec[0]).toEqual({ dateKey: '2026-11-30', day: 30, outside: true, isToday: false })
    expect(dec.find((cell) => cell.dateKey === '2026-12-23')?.isToday).toBe(true)
    expect(dec).toHaveLength(35)
    const feb = buildMonthGrid('2027-02', '2027-02-01')
    expect(feb).toHaveLength(28)
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2027-01', -1)).toBe('2026-12')
    expect(monthLabel('2026-12')).toBe('2026年12月')
  })

  it('filters unassigned todos and counts only open items', () => {
    const items = [
      todo({ id: 'a', project_id: null, status: 'todo' }),
      todo({ id: 'b', project_id: 'p1', status: 'doing' }),
      todo({ id: 'c', status: 'done' }),
    ]
    expect(filteredByUnassigned(items, 'none').map((item) => item.id)).toEqual(['a', 'c'])
    expect(filteredByUnassigned(items, 'p1')).toHaveLength(3)
    expect(openTodoCount(items)).toBe(2)
  })

  it('maps archived project conflicts to actionable Chinese copy', () => {
    const error = new ApiError(409, 'PROJECT_ARCHIVED', '项目已归档', undefined, [
      { field: 'project_id', reason: 'archived' },
    ])
    expect(todoFieldMessage(error, 'project_id')).toBe('项目已归档，请先恢复项目后再关联待办任务')
    expect(todoFieldMessage(error, 'title')).toBeUndefined()
  })
})
