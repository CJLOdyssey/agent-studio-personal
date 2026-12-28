// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ToastProvider } from '../../components/ui/toast'
import type { Project, TodoItem } from '../../api/endpoints'
import { WorkspacePage } from './workspace_page'
import { addDays, shanghaiTodayKey } from './workspace_utils'
import { endpointsMock } from '../../test/endpoints_double'
import { resetEndpointsMock } from '../../test/endpoints_double'
import { resetAuthDouble } from '../../test/auth_context_double'

vi.mock('../../api/endpoints', async () => {
  const { endpointsMock } = await import('../../test/endpoints_double')
  return endpointsMock
})

const today = shanghaiTodayKey()

let todos: TodoItem[]
let projects: Project[]

function makeTodo(partial: Partial<TodoItem> & { id: string; title: string }): TodoItem {
  return {
    priority: 'medium',
    repeat: 'none',
    status: 'todo',
    version: 1,
    subtasks: [],
    created_at: '2026-12-20T08:00:00.000Z',
    updated_at: '2026-12-20T08:00:00.000Z',
    ...partial,
  }
}

function makeProject(partial: Partial<Project> & { id: string; name: string }): Project {
  return {
    tone: 'blue',
    status: 'active',
    version: 1,
    counts: { total_todos: 0, todo: 0, doing: 0, done: 0, files: 0, artifacts: 0 },
    created_at: '2026-12-20T08:00:00.000Z',
    updated_at: '2026-12-20T08:00:00.000Z',
    ...partial,
  }
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={['/workspace']}>
          <WorkspacePage />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  resetAuthDouble()
  resetEndpointsMock()
  vi.clearAllMocks()
  projects = [
    makeProject({
      id: 'p1',
      name: '个人知识库',
      description: '整理知识库资料',
      instructions: '回答保持简洁',
      counts: { total_todos: 2, todo: 1, doing: 1, done: 0, files: 2, artifacts: 0 },
    }),
    makeProject({
      id: 'p2',
      name: '旧项目',
      status: 'archived',
      tone: 'green',
      counts: { total_todos: 1, todo: 0, doing: 0, done: 1, files: 0, artifacts: 0 },
    }),
  ]
  todos = [
    makeTodo({
      id: 't1',
      title: '整理项目资料',
      status: 'doing',
      due_date: today,
      project_id: 'p1',
      priority: 'high',
      subtasks: [
        { id: 's1', title: '收集素材', done: false },
        { id: 's2', title: '写提纲', done: true },
      ],
    }),
    makeTodo({
      id: 't2',
      title: '补交周报',
      status: 'todo',
      due_date: addDays(today, -2),
      priority: 'medium',
    }),
    makeTodo({
      id: 't3',
      title: '已完成事项',
      status: 'done',
      due_date: today,
      project_id: 'p2',
      completed_at: '2026-12-22T08:00:00.000Z',
    }),
  ]
  endpointsMock.todosApi.list.mockImplementation(
    async (query: { scope?: string; project_id?: string; q?: string } = {}) => {
      let items = todos
      if (query.scope === 'done') items = items.filter((t) => t.status === 'done')
      if (query.scope === 'today') {
        items = items.filter((t) => t.status !== 'done' && t.due_date && t.due_date <= today)
      }
      if (query.project_id) items = items.filter((t) => t.project_id === query.project_id)
      if (query.q) {
        const needle = query.q.toLowerCase()
        items = items.filter((t) =>
          [t.title, t.notes ?? '', ...(t.subtasks ?? []).map((s) => s.title)]
            .join(' ')
            .toLowerCase()
            .includes(needle),
        )
      }
      return { items, next_cursor: null }
    },
  )
  endpointsMock.projectsApi.list.mockResolvedValue({ items: projects, next_cursor: null })
  endpointsMock.todosApi.update.mockImplementation(
    async (id: string, body: Partial<TodoItem>, version?: number) => {
      const index = todos.findIndex((item) => item.id === id)
      const current = todos[index]!
      expect(version).toBe(current.version)
      const updated: TodoItem = {
        ...current,
        ...body,
        subtasks:
          body.subtasks?.map((subtask, subtaskIndex) => ({
            id: `s-${subtaskIndex}`,
            title: subtask.title,
            done: subtask.done,
          })) ?? current.subtasks,
        version: current.version + 1,
      }
      todos[index] = updated
      projects = projects.map((project) =>
        project.id === updated.project_id && project.counts
          ? {
              ...project,
              counts: {
                ...project.counts,
                todo: todos.filter((t) => t.project_id === project.id && t.status === 'todo')
                  .length,
                doing: todos.filter((t) => t.project_id === project.id && t.status === 'doing')
                  .length,
                done: todos.filter((t) => t.project_id === project.id && t.status === 'done')
                  .length,
              },
            }
          : project,
      )
      endpointsMock.projectsApi.list.mockResolvedValue({ items: projects, next_cursor: null })
      return updated
    },
  )
  endpointsMock.todosApi.reopen.mockImplementation(async (id: string) => {
    const index = todos.findIndex((item) => item.id === id)
    const updated = {
      ...todos[index]!,
      status: 'todo' as const,
      completed_at: null,
      version: todos[index]!.version + 1,
    }
    todos[index] = updated
    return updated
  })
})

afterEach(() => {
  cleanup()
})

describe('WorkspacePage todos', () => {
  it('shows unified counts, switches views with the same data and opens a create modal without reminder fields', async () => {
    const user = userEvent.setup()
    renderPage()

    expect(await screen.findByText('整理项目资料')).toBeInTheDocument()
    const summary = screen.getByRole('region', { name: '未完成待办任务摘要' })
    expect(within(summary).getByText('2')).toBeInTheDocument()
    expect(within(summary).getByText('进行中 1 项 · 待处理 1 项')).toBeInTheDocument()
    const todaySummary = screen.getByRole('region', { name: '今天需要关注摘要' })
    expect(within(todaySummary).getByText('2')).toBeInTheDocument()
    expect(within(todaySummary).getByText('含已逾期 1 项，建议优先处理')).toBeInTheDocument()
    const taskTab = screen.getByRole('tab', { name: /待办任务/ })
    expect(taskTab).toHaveTextContent('2')

    await user.click(screen.getByRole('button', { name: '看板' }))
    const board = screen.getByLabelText('待办任务看板')
    expect(within(board).getByLabelText('待处理')).toHaveTextContent('补交周报')
    expect(within(board).getByLabelText('进行中')).toHaveTextContent('整理项目资料')
    expect(within(board).getByLabelText('已完成')).toHaveTextContent('已完成事项')
    const boardWrap = board.parentElement!
    const boardFootButton = within(boardWrap).getByRole('button', { name: '新建待办任务' })
    expect(boardFootButton.parentElement).toHaveClass(/boardFoot/)

    await user.click(screen.getByRole('button', { name: '日历' }))
    expect(screen.getByRole('grid', { name: '待办任务日历' })).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: '查看待办任务详情 整理项目资料' }),
    ).toBeInTheDocument()
    expect(
      screen.getAllByRole('button', { name: '查看待办任务详情 已完成事项' }).length,
    ).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: '新建待办任务' }))
    const dialog = screen.getByRole('dialog', { name: '新建待办任务' })
    expect(within(dialog).getByLabelText('待办任务标题')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('截止日期')).toHaveValue(today)
    expect(within(dialog).getByLabelText('重复')).toBeInTheDocument()
    expect(within(dialog).getByText('子任务')).toBeInTheDocument()
    expect(within(dialog).queryByLabelText(/提醒/)).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText('关联项目')).toHaveValue('')
    const projectOptions = within(within(dialog).getByLabelText('关联项目')).getAllByRole('option')
    expect(projectOptions.map((option) => option.textContent)).toEqual(['不归属项目', '个人知识库'])
  })

  it('quick adds a real todo with idempotency key and refreshes summary counts', async () => {
    const user = userEvent.setup()
    endpointsMock.todosApi.create.mockImplementation(async (body: Record<string, unknown>) => {
      const created = makeTodo({
        id: 't4',
        title: String(body.title),
        project_id: (body.project_id as string | null) ?? null,
        due_date: (body.due_date as string | null) ?? null,
        priority: 'medium',
        repeat: 'none',
        status: 'todo',
      })
      todos = [...todos, created]
      return created
    })
    renderPage()
    await screen.findByText('整理项目资料')

    await user.type(screen.getByLabelText('快速添加待办任务'), '复盘本周数据{Enter}')
    await waitFor(() => expect(endpointsMock.todosApi.create).toHaveBeenCalledTimes(1))
    expect(endpointsMock.todosApi.create).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '复盘本周数据',
        project_id: null,
        due_date: today,
        status: 'todo',
        priority: 'medium',
        repeat: 'none',
      }),
      expect.any(String),
    )
    expect(await screen.findByText('复盘本周数据')).toBeInTheDocument()
    expect(
      within(screen.getByRole('region', { name: '未完成待办任务摘要' })).getByText('3'),
    ).toBeInTheDocument()
    expect(await screen.findByText('待办任务已添加到「待处理」')).toBeInTheDocument()
  })

  it('reports quick-add validation inline without a duplicate toast', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('整理项目资料')

    const input = screen.getByLabelText('快速添加待办任务')
    await user.click(screen.getByRole('button', { name: '添加待办任务' }))

    const inlineError = await screen.findByText('请输入待办任务标题')
    expect(inlineError).toHaveAttribute('id', 'quick-add-error')
    expect(inlineError).toHaveAttribute('role', 'alert')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAttribute('aria-describedby', 'quick-add-error')
    expect(document.activeElement).toBe(input)
    expect(endpointsMock.todosApi.create).not.toHaveBeenCalled()
    expect(document.querySelectorAll('[aria-label="通知提示"] > *')).toHaveLength(0)
  })

  it('moves a card through drag and drop and completes recurring todos through the idempotent complete endpoint', async () => {
    const user = userEvent.setup()
    const recurring = makeTodo({
      id: 't5',
      title: '每日站会记录',
      due_date: today,
      repeat: 'daily',
      project_id: 'p1',
    })
    todos = [...todos, recurring]
    endpointsMock.todosApi.complete.mockImplementation(async (id: string) => {
      const index = todos.findIndex((item) => item.id === id)
      const current = todos[index]!
      const completed = {
        ...current,
        status: 'done' as const,
        completed_at: new Date().toISOString(),
      }
      const next = makeTodo({
        id: 't5-next',
        title: current.title,
        due_date: addDays(current.due_date!, 1),
        repeat: current.repeat,
        project_id: current.project_id ?? null,
      })
      todos = [...todos.slice(0, index), completed, ...todos.slice(index + 1), next]
      return { todo: completed, next_todo: next, next_todo_created: true }
    })
    renderPage()
    await screen.findByText('每日站会记录')
    await user.click(screen.getByRole('button', { name: '看板' }))
    const board = screen.getByLabelText('待办任务看板')
    const todoCard = within(board).getByLabelText('待处理')
    const doingCol = within(board).getByLabelText('进行中')
    const dataTransfer = {
      getData: (type: string) => (type === 'text/plain' ? 't2' : ''),
      setData: vi.fn(),
      effectAllowed: '',
      dropEffect: '',
    }
    const card = within(todoCard).getByText('补交周报').closest('article')!
    fireEvent.dragStart(card, { dataTransfer })
    fireEvent.dragOver(doingCol, { dataTransfer })
    fireEvent.drop(doingCol, { dataTransfer })
    await waitFor(() =>
      expect(endpointsMock.todosApi.update).toHaveBeenCalledWith('t2', { status: 'doing' }, 1),
    )

    await user.click(within(board).getByRole('button', { name: /移动待办任务 每日站会记录/ }))
    await user.click(screen.getByRole('menuitem', { name: '移到已完成' }))
    await waitFor(() =>
      expect(endpointsMock.todosApi.complete).toHaveBeenCalledWith('t5', expect.any(String)),
    )
    expect(await screen.findByText(/已生成下一次待办/)).toBeInTheDocument()
    await waitFor(() => {
      const openSummary = screen.getByRole('region', { name: '未完成待办任务摘要' })
      expect(within(openSummary).getByText('3')).toBeInTheDocument()
    })
  })

  it('edits fields, toggles subtasks in the drawer, shows project counts and deletes a todo with confirmation', async () => {
    const user = userEvent.setup()
    endpointsMock.todosApi.remove.mockResolvedValue(undefined)
    renderPage()
    await screen.findByText('整理项目资料')

    const projectTab = screen.getByRole('tab', { name: /项目/ })
    await user.click(projectTab)
    expect(await screen.findByText('个人知识库')).toBeInTheDocument()
    expect(screen.getByText('未完成待办 2 项')).toBeInTheDocument()
    const p1Card = screen.getByText('个人知识库').closest('article')!
    await user.click(within(p1Card).getByRole('button', { name: /查看项目待办/ }))
    expect(screen.getByRole('tab', { name: /待办任务/ })).toHaveAttribute('aria-selected', 'true')
    expect(await screen.findByText('整理项目资料')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('补交周报')).not.toBeInTheDocument())
    await user.selectOptions(screen.getByLabelText('按项目筛选待办任务'), 'all')
    expect(await screen.findByText('补交周报')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /查看待办任务详情.*整理项目资料/ }))
    const drawer = screen.getByRole('dialog', { name: '整理项目资料' })
    expect(within(drawer).queryByText('项目指令')).not.toBeInTheDocument()
    expect(within(drawer).getByText('个人知识库')).toBeInTheDocument()
    expect(within(drawer).getByText('子任务 · 1 / 2')).toBeInTheDocument()
    await user.click(within(drawer).getByLabelText('收集素材'))
    await waitFor(() =>
      expect(endpointsMock.todosApi.update).toHaveBeenCalledWith(
        't1',
        {
          subtasks: [
            { title: '收集素材', done: true },
            { title: '写提纲', done: true },
          ],
        },
        1,
      ),
    )
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '整理项目资料' })).not.toBeInTheDocument(),
    )

    await user.click(screen.getByRole('button', { name: '编辑待办任务 整理项目资料' }))
    const modal = screen.getByRole('dialog', { name: '编辑待办任务' })
    const titleInput = within(modal).getByLabelText('待办任务标题')
    await user.clear(titleInput)
    await user.type(titleInput, '整理项目资料（修订）')
    await user.type(within(modal).getByLabelText('添加子任务'), '核对数据{Enter}')
    await user.click(within(modal).getByRole('button', { name: '保存修改' }))
    await waitFor(() =>
      expect(endpointsMock.todosApi.update).toHaveBeenCalledWith(
        't1',
        expect.objectContaining({
          title: '整理项目资料（修订）',
          subtasks: [
            { title: '收集素材', done: true },
            { title: '写提纲', done: true },
            { title: '核对数据', done: false },
          ],
        }),
        2,
      ),
    )
    expect(await screen.findByText('整理项目资料（修订）')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '删除待办任务 补交周报' }))
    const confirm = screen.getByRole('dialog', { name: '删除待办任务「补交周报」？' })
    await user.click(within(confirm).getByRole('button', { name: '删除待办任务' }))
    await waitFor(() => expect(endpointsMock.todosApi.remove).toHaveBeenCalledWith('t2'))
    expect(await screen.findByText('待办任务已删除')).toBeInTheDocument()
  })
})
