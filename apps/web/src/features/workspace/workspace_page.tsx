import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  artifactsApi,
  projectsApi,
  todosApi,
  type Project,
  type TodoItem,
  type TodoScope,
  type TodoSort,
} from '../../api/endpoints'
import { ShellPlaceholder } from '../../components/layout/app_shell'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { FloatingPanel } from '../../components/ui/floating_panel'
import { Icon } from '../../components/ui/icon'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { formatDateTime } from '../../lib/format'
import { isApiError } from '../../lib/errors'
import ui from '../../components/ui/ui.module.css'
import { TodoDrawer } from './todo_drawer'
import { TodoModal, type TodoModalState } from './todo_modal'
import { ScheduledTab } from './scheduled_tab'
import { ArtifactsTab } from './artifacts_tab'
import styles from './workspace.module.css'
import {
  TODO_PRIORITY_LABEL,
  TODO_REPEAT_LABEL,
  TODO_SCOPE_LABEL,
  TODO_STATUSES,
  TODO_STATUS_LABEL,
  buildMonthGrid,
  dueMeta,
  filteredByUnassigned,
  monthLabel,
  newIdempotencyKey,
  openTodoCount,
  shanghaiTodayKey,
  shiftMonth,
  shortDateLabel,
  todoErrorText,
} from './workspace_utils'
import { ICON_SIZE } from '../../lib/icon_size'

type WorkspaceTab = 'tasks' | 'projects' | 'scheduled' | 'artifacts'
type TodoView = 'list' | 'board' | 'calendar'

const TAB_DESCRIPTIONS: Record<WorkspaceTab, string> = {
  tasks: '集中管理手动待办任务与优先级、截止时间，在列表、看板或日历中推进，并可关联项目。',
  projects: '按项目沉淀上下文；待办任务的未完成数量会随状态变化实时同步。',
  scheduled: '按预设时间自动运行任务，查看下次运行时间与最近运行历史。',
  artifacts:
    '统一管理 Markdown 成果，支持在线编辑、版本历史、恢复旧版本与下载；来源对象删除后不会连带删除成果。',
}

const SCOPE_OPTIONS: Array<{ value: TodoScope; label: string }> = [
  { value: 'all', label: TODO_SCOPE_LABEL.all },
  { value: 'today', label: TODO_SCOPE_LABEL.today },
  { value: '7d', label: TODO_SCOPE_LABEL['7d'] },
  { value: 'done', label: TODO_SCOPE_LABEL.done },
]

const ALL_TODOS_QUERY = { scope: 'all' as const, sort: 'smart' as TodoSort }

function tabFromParam(value: string | null): WorkspaceTab {
  if (value === 'projects' || value === 'scheduled' || value === 'artifacts') return value
  return 'tasks'
}

function allOpenStats(items: TodoItem[], today: string) {
  const open = items.filter((todo) => todo.status !== 'done')
  const doing = open.filter((todo) => todo.status === 'doing').length
  const pending = open.filter((todo) => todo.status === 'todo').length
  const dueToday = open.filter((todo) => todo.due_date && todo.due_date <= today).length
  const overdue = open.filter((todo) => todo.due_date && todo.due_date < today).length
  const exactToday = open.filter((todo) => todo.due_date === today).length
  return { open: open.length, doing, pending, dueToday, overdue, exactToday }
}

function MoveMenu({
  todo,
  disabled,
  onMove,
}: {
  todo: TodoItem
  disabled: boolean
  onMove: (todo: TodoItem, target: TodoItem['status']) => void
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (rootRef.current?.contains(target)) return
      if (popoverRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [open])

  return (
    <div className={styles.moveMenu} ref={rootRef}>
      <button
        type="button"
        ref={triggerRef}
        className={styles.moveTrigger}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="sr-only">移动待办任务 {todo.title} </span>
        移动到…
      </button>
      <FloatingPanel
        open={open}
        anchorRef={triggerRef}
        panelRef={popoverRef}
        className={styles.movePopover}
        side="top"
        align="start"
        gap={4}
        label={`将「${todo.title}」移动到`}
        onClose={() => setOpen(false)}
      >
        {TODO_STATUSES.filter((status) => status !== todo.status).map((status) => (
          <button
            key={status}
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false)
              onMove(todo, status)
            }}
          >
            移到{TODO_STATUS_LABEL[status]}
          </button>
        ))}
      </FloatingPanel>
    </div>
  )
}

export function WorkspacePage() {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = tabFromParam(searchParams.get('tab'))
  const today = shanghaiTodayKey()

  const [scope, setScope] = useState<TodoScope>('all')
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [projectFilter, setProjectFilter] = useState('all')
  const [view, setView] = useState<TodoView>('list')
  const [calendarMonth, setCalendarMonth] = useState(today.slice(0, 7))
  const [quickTitle, setQuickTitle] = useState('')
  const [quickProject, setQuickProject] = useState('')
  const [quickDue, setQuickDue] = useState(today)
  const [quickBusy, setQuickBusy] = useState(false)
  const [drawerId, setDrawerId] = useState<string | null>(null)
  const [scheduledCreateSignal, setScheduledCreateSignal] = useState(0)
  const [scheduledCreateProjectId, setScheduledCreateProjectId] = useState<string | null>(null)
  const [artifactCreateSignal, setArtifactCreateSignal] = useState(0)
  const [modalState, setModalState] = useState<TodoModalState | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<TodoItem | null>(null)
  const [busyTodoId, setBusyTodoId] = useState<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverColumn, setDragOverColumn] = useState<TodoItem['status'] | null>(null)
  const [projectSearch, setProjectSearch] = useState('')
  const [projectStatus, setProjectStatus] = useState<'all' | 'active' | 'archived'>('all')
  const modalSequence = useRef(0)
  const suppressOpenRef = useRef(0)
  const quickInputRef = useRef<HTMLInputElement>(null)
  const [quickError, setQuickError] = useState<string | null>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 220)
    return () => window.clearTimeout(timer)
  }, [search])

  const allTodosQuery = useQuery({
    queryKey: ['todos', 'list', ALL_TODOS_QUERY],
    queryFn: () => todosApi.list(ALL_TODOS_QUERY),
  })
  const projectsQuery = useQuery({
    queryKey: ['projects', 'list'],
    queryFn: () => projectsApi.list({ limit: 100 }),
  })
  const artifactCountQuery = useQuery({
    queryKey: ['artifacts', 'list', { project: 'all', q: '', limit: 100 }],
    queryFn: () => artifactsApi.list({ limit: 100 }),
  })

  const trimmedSearch = debouncedSearch.trim()
  const usesAllQuery = scope === 'all' && !trimmedSearch && projectFilter === 'all'
  const listParams = useMemo(
    () => ({
      scope,
      sort: 'smart' as TodoSort,
      ...(trimmedSearch ? { q: trimmedSearch } : {}),
      ...(projectFilter !== 'all' && projectFilter !== 'none' ? { project_id: projectFilter } : {}),
    }),
    [scope, trimmedSearch, projectFilter],
  )
  const filteredQuery = useQuery({
    queryKey: ['todos', 'list', listParams],
    queryFn: () => todosApi.list(listParams),
    enabled: activeTab === 'tasks' && !usesAllQuery,
  })

  const allTodos = useMemo(() => allTodosQuery.data?.items ?? [], [allTodosQuery.data?.items])
  const projects = useMemo(() => projectsQuery.data?.items ?? [], [projectsQuery.data?.items])
  const activeProjects = useMemo(
    () => projects.filter((project) => project.status === 'active'),
    [projects],
  )
  const visibleTodos = useMemo(() => {
    if (usesAllQuery) return filteredByUnassigned(allTodos, projectFilter)
    return filteredByUnassigned(filteredQuery.data?.items ?? [], projectFilter)
  }, [allTodos, filteredQuery.data?.items, projectFilter, usesAllQuery])
  const stats = useMemo(() => allOpenStats(allTodos, today), [allTodos, today])
  const todoById = useMemo(() => new Map(allTodos.map((todo) => [todo.id, todo])), [allTodos])
  const projectById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  )

  useEffect(() => {
    if (drawerId && allTodosQuery.isSuccess && !todoById.has(drawerId)) setDrawerId(null)
  }, [allTodosQuery.isSuccess, drawerId, todoById])

  const refreshData = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['todos'] }),
      queryClient.invalidateQueries({ queryKey: ['projects'] }),
    ])
  }

  const switchTab = (tab: WorkspaceTab) => {
    if (tab === activeTab) return
    const next = new URLSearchParams(searchParams)
    if (tab === 'tasks') next.delete('tab')
    else next.set('tab', tab)
    setSearchParams(next, { replace: true })
  }

  const openCreateModal = (
    options: {
      status?: TodoItem['status']
      dueDate?: string
      projectId?: string
    } = {},
  ) => {
    modalSequence.current += 1
    setModalState({
      key: modalSequence.current,
      mode: 'create',
      todo: null,
      presetStatus: options.status,
      presetDueDate: options.dueDate,
      presetProjectId: options.projectId,
    })
  }

  const createHandledRef = useRef<string | null>(null)

  useEffect(() => {
    const projectParam = searchParams.get('project')
    const createParam = searchParams.get('create')
    if (projectParam) setProjectFilter(projectParam)
    if (!createParam || !projectsQuery.isSuccess) return
    const key = `${activeTab}:${createParam}:${projectParam ?? ''}`
    if (createHandledRef.current === key) return
    if (createParam === 'todo' && projectParam) {
      createHandledRef.current = key
      openCreateModal({ projectId: projectParam })
      const next = new URLSearchParams(searchParams)
      next.delete('create')
      setSearchParams(next, { replace: true })
    }
    if (createParam === 'scheduled' && projectParam) {
      createHandledRef.current = key
      setScheduledCreateProjectId(projectParam)
      setScheduledCreateSignal((value) => value + 1)
      const next = new URLSearchParams(searchParams)
      next.delete('create')
      setSearchParams(next, { replace: true })
    }
  }, [activeTab, openCreateModal, projectsQuery.isSuccess, searchParams, setSearchParams])

  const openEditModal = (todo: TodoItem) => {
    modalSequence.current += 1
    setModalState({
      key: modalSequence.current,
      mode: 'edit',
      todo,
      presetStatus: todo.status,
      presetDueDate: todo.due_date ?? undefined,
      presetProjectId: todo.project_id ?? undefined,
    })
  }

  const handleSaved = async (saved: TodoItem, mode: 'create' | 'edit') => {
    setModalState(null)
    await refreshData()
    toast(
      mode === 'create'
        ? saved.status === 'done'
          ? '待办任务已创建并标记完成'
          : '待办任务已创建'
        : saved.status === 'done'
          ? '待办任务已保存；如设置了重复与截止日期，已同步生成下一次待办'
          : '待办任务已保存',
      'success',
    )
  }

  const changeStatus = async (todo: TodoItem, target: TodoItem['status']) => {
    if (target === todo.status || busyTodoId) return
    setBusyTodoId(todo.id)
    try {
      if (target === 'done') {
        const result = await todosApi.complete(todo.id, newIdempotencyKey())
        await refreshData()
        toast(
          result.next_todo
            ? `待办任务已完成，已生成下一次待办（${result.next_todo.due_date ? shortDateLabel(result.next_todo.due_date) : '未设截止'}）`
            : '待办任务已完成',
          'success',
        )
      } else {
        await todosApi.update(todo.id, { status: target }, todo.version)
        await refreshData()
        toast(
          todo.status === 'done' && target === 'todo'
            ? '已恢复为待处理'
            : `待办任务已移动到「${TODO_STATUS_LABEL[target]}」`,
          'success',
        )
      }
    } catch (error) {
      if (isApiError(error) && error.status === 409) await refreshData()
      toast(todoErrorText(error, '更新待办任务状态失败，请稍后重试'), 'error')
    } finally {
      setBusyTodoId(null)
    }
  }

  const toggleDone = async (todo: TodoItem) => {
    if (todo.status !== 'done') {
      await changeStatus(todo, 'done')
      return
    }
    if (busyTodoId) return
    setBusyTodoId(todo.id)
    try {
      await todosApi.reopen(todo.id)
      await refreshData()
      toast('待办任务已恢复为待处理', 'success')
    } catch (error) {
      toast(todoErrorText(error, '恢复待办任务失败，请稍后重试'), 'error')
    } finally {
      setBusyTodoId(null)
    }
  }

  const toggleSubtask = async (todo: TodoItem, index: number, done: boolean): Promise<boolean> => {
    if (busyTodoId) return false
    const nextSubtasks = (todo.subtasks ?? []).map((item, itemIndex) =>
      itemIndex === index ? { title: item.title, done } : { title: item.title, done: item.done },
    )
    setBusyTodoId(todo.id)
    try {
      await todosApi.update(todo.id, { subtasks: nextSubtasks }, todo.version)
      await refreshData()
      return true
    } catch (error) {
      if (isApiError(error) && error.status === 409) await refreshData()
      toast(todoErrorText(error, '更新子任务失败，请稍后重试'), 'error')
      return false
    } finally {
      setBusyTodoId(null)
    }
  }

  const deleteTodo = async () => {
    if (!deleteTarget) return
    await todosApi.remove(deleteTarget.id)
    if (drawerId === deleteTarget.id) setDrawerId(null)
    setDeleteTarget(null)
    await refreshData()
    toast('待办任务已删除', 'success')
  }

  const quickAdd = async () => {
    if (quickBusy) return
    const title = quickTitle.trim()
    // Field validation stays inline under the quick-add row; it is not a transient
    // action result, so a toast would be the wrong carrier.
    if (!title) {
      setQuickError('请输入待办任务标题')
      quickInputRef.current?.focus()
      return
    }
    if (Array.from(title).length > 80) {
      setQuickError('标题不能超过 80 个字符')
      quickInputRef.current?.focus()
      return
    }
    setQuickError(null)
    setQuickBusy(true)
    try {
      await todosApi.create(
        {
          title,
          project_id: quickProject || null,
          due_date: quickDue || null,
          status: 'todo',
          priority: 'medium',
          repeat: 'none',
          subtasks: [],
        },
        newIdempotencyKey(),
      )
      setQuickTitle('')
      setSearch('')
      setDebouncedSearch('')
      setScope('all')
      setProjectFilter('all')
      await refreshData()
      toast('待办任务已添加到「待处理」', 'success')
      quickInputRef.current?.focus()
    } catch (error) {
      setQuickError(todoErrorText(error, '快速添加失败，请稍后重试'))
      quickInputRef.current?.focus()
    } finally {
      setQuickBusy(false)
    }
  }

  const clearFilters = () => {
    setScope('all')
    setSearch('')
    setDebouncedSearch('')
    setProjectFilter('all')
  }

  const handleDrop = (event: DragEvent<HTMLElement>, target: TodoItem['status']) => {
    event.preventDefault()
    const droppedId = event.dataTransfer?.getData('text/plain') || draggingId
    setDragOverColumn(null)
    setDraggingId(null)
    suppressOpenRef.current = Date.now() + 220
    if (!droppedId) return
    const todo = todoById.get(droppedId)
    if (todo && todo.status !== target) void changeStatus(todo, target)
  }

  const filteredProjects = useMemo(() => {
    const query = projectSearch.trim().toLowerCase()
    return projects.filter((project) => {
      if (projectStatus !== 'all' && project.status !== projectStatus) return false
      if (!query) return true
      return [project.name, project.description ?? '', project.instructions ?? '']
        .join(' ')
        .toLowerCase()
        .includes(query)
    })
  }, [projectSearch, projectStatus, projects])

  const projectCounts = (project: Project) => {
    if (project.counts) {
      return {
        open: (project.counts.todo ?? 0) + (project.counts.doing ?? 0),
        total: project.counts.total_todos ?? 0,
      }
    }
    const related = allTodos.filter((todo) => todo.project_id === project.id)
    return { open: openTodoCount(related), total: related.length }
  }

  const tasksInitialLoading = allTodosQuery.isLoading
  const tasksFilteredLoading = !usesAllQuery && filteredQuery.isLoading
  const tasksError = allTodosQuery.isError || (!usesAllQuery && filteredQuery.isError)
  const tasksErrorDetail = allTodosQuery.error ?? (!usesAllQuery ? filteredQuery.error : null)

  const headerActions =
    activeTab === 'tasks' ? (
      <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={() => openCreateModal()}>
        <Icon name="plus" size={ICON_SIZE.md} />
        <span>新建待办任务</span>
      </button>
    ) : activeTab === 'scheduled' ? (
      <button
        type="button"
        className={cn(ui.btn, ui.btnPrimary)}
        onClick={() => setScheduledCreateSignal((value) => value + 1)}
      >
        <Icon name="plus" size={ICON_SIZE.md} />
        <span>新建定时任务</span>
      </button>
    ) : (
      <>
        <button type="button" className={cn(ui.btn)} onClick={() => navigate('/chat')}>
          去对话生成
        </button>
        <button
          type="button"
          className={cn(ui.btn, ui.btnPrimary)}
          onClick={() => setArtifactCreateSignal((value) => value + 1)}
        >
          <Icon name="plus" size={ICON_SIZE.md} />
          <span>新建成果</span>
        </button>
      </>
    )

  const todosWithDue = visibleTodos.filter((todo) => todo.due_date)
  const undatedCount = visibleTodos.length - todosWithDue.length
  const calendarCells = buildMonthGrid(calendarMonth, today)
  const calendarByDate = new Map<string, TodoItem[]>()
  for (const todo of todosWithDue) {
    const key = todo.due_date!
    const bucket = calendarByDate.get(key) ?? []
    bucket.push(todo)
    calendarByDate.set(key, bucket)
  }
  const drawerTodo = drawerId ? todoById.get(drawerId) : undefined
  const focusTodoId = searchParams.get('todo')

  useEffect(() => {
    if (!focusTodoId || activeTab !== 'tasks') return
    if (allTodosQuery.isSuccess && todoById.has(focusTodoId)) setDrawerId(focusTodoId)
  }, [activeTab, allTodosQuery.isSuccess, focusTodoId, todoById])

  return (
    <div className={styles.page}>
      <ShellPlaceholder
        title="我的工作"
        description={TAB_DESCRIPTIONS[activeTab]}
        actions={headerActions}
      >
        <div className={styles.tabs} role="tablist" aria-label="我的工作视图">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'tasks'}
            className={cn(styles.tab, activeTab === 'tasks' && styles.tabActive)}
            onClick={() => switchTab('tasks')}
            title={`未完成 ${stats.open} 项 · 共 ${allTodos.length} 项`}
          >
            待办任务
            <span className={styles.tabCount}>{stats.open}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'projects'}
            className={cn(styles.tab, activeTab === 'projects' && styles.tabActive)}
            onClick={() => switchTab('projects')}
            title={`共 ${projects.length} 个项目`}
          >
            项目
            <span className={styles.tabCount}>{projects.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'scheduled'}
            className={cn(styles.tab, activeTab === 'scheduled' && styles.tabActive)}
            onClick={() => switchTab('scheduled')}
          >
            定时任务
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'artifacts'}
            className={cn(styles.tab, activeTab === 'artifacts' && styles.tabActive)}
            title={
              artifactCountQuery.data?.next_cursor
                ? '最近更新的 100 份成果，共 100+ 份成果'
                : `共 ${artifactCountQuery.data?.items.length ?? 0} 份成果`
            }
            onClick={() => switchTab('artifacts')}
          >
            成果
            <span className={styles.tabCount}>
              {artifactCountQuery.data?.next_cursor
                ? '100+'
                : (artifactCountQuery.data?.items.length ?? 0)}
            </span>
          </button>
        </div>

        {activeTab === 'tasks' && (
          <>
            <div className={styles.summaryGrid}>
              <section className={styles.summaryCard} aria-label="未完成待办任务摘要">
                <div className={styles.summaryLabel}>
                  <Icon name="list" size={ICON_SIZE.sm} />
                  未完成待办任务
                </div>
                <div className={styles.summaryValue}>
                  {stats.open}
                  <small>项</small>
                </div>
                <div className={styles.summaryHint}>
                  进行中 {stats.doing} 项 · 待处理 {stats.pending} 项
                </div>
              </section>
              <section className={styles.summaryCard} aria-label="今天需要关注摘要">
                <div className={styles.summaryLabel}>
                  <Icon name="clock" size={ICON_SIZE.sm} />
                  今天需要关注
                </div>
                <div className={styles.summaryValue}>
                  {stats.dueToday}
                  <small>项</small>
                </div>
                <div className={styles.summaryHint}>
                  {stats.overdue > 0
                    ? `含已逾期 ${stats.overdue} 项，建议优先处理`
                    : stats.exactToday > 0
                      ? `今天到期 ${stats.exactToday} 项`
                      : '暂无今天到期或逾期的未完成任务'}
                </div>
              </section>
            </div>

            <div className={styles.quickAddWrap}>
              <div className={styles.quickAdd}>
                <span className={styles.quickPlus} aria-hidden="true">
                  +
                </span>
                <input
                  ref={quickInputRef}
                  className={styles.quickTitle}
                  type="text"
                  maxLength={80}
                  placeholder="快速添加待办任务，按 Enter 保存"
                  aria-label="快速添加待办任务"
                  aria-invalid={Boolean(quickError)}
                  aria-describedby={quickError ? 'quick-add-error' : undefined}
                  value={quickTitle}
                  onChange={(event) => {
                    setQuickTitle(event.target.value)
                    if (quickError) setQuickError(null)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      void quickAdd()
                    }
                  }}
                />
                <select
                  className={cn(styles.select, styles.quickProject)}
                  aria-label="快速添加待办任务的项目"
                  value={quickProject}
                  onChange={(event) => setQuickProject(event.target.value)}
                >
                  <option value="">不归属项目</option>
                  {activeProjects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
                <input
                  className={styles.quickDue}
                  type="date"
                  aria-label="快速添加待办任务的截止日期"
                  value={quickDue}
                  onChange={(event) => setQuickDue(event.target.value)}
                />
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnSm, ui.btnPrimary)}
                  disabled={quickBusy}
                  onClick={() => void quickAdd()}
                >
                  {quickBusy ? '添加中…' : '添加待办任务'}
                </button>
              </div>
              {quickError && (
                <span id="quick-add-error" className={ui.error} role="alert">
                  {quickError}
                </span>
              )}
            </div>

            <div className={styles.toolbar}>
              <div className={styles.seg} role="group" aria-label="待办任务范围">
                {SCOPE_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={cn(styles.segBtn, scope === option.value && styles.segBtnActive)}
                    aria-pressed={scope === option.value}
                    onClick={() => setScope(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <span className={styles.toolbarSpacer} />
              <label className={styles.search}>
                <Icon name="search" size={ICON_SIZE.sm} />
                <input
                  type="search"
                  value={search}
                  placeholder="搜索待办任务标题、备注或子任务"
                  aria-label="搜索待办任务"
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
              <select
                className={styles.select}
                aria-label="按项目筛选待办任务"
                value={projectFilter}
                onChange={(event) => setProjectFilter(event.target.value)}
              >
                <option value="all">全部项目</option>
                <option value="none">未归属项目</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                    {project.status === 'archived' ? '（已归档）' : ''}
                  </option>
                ))}
              </select>
              <div className={styles.seg} role="group" aria-label="待办任务视图">
                {(['list', 'board', 'calendar'] as TodoView[]).map((item) => (
                  <button
                    key={item}
                    type="button"
                    className={cn(styles.segBtn, view === item && styles.segBtnActive)}
                    aria-pressed={view === item}
                    onClick={() => setView(item)}
                  >
                    {item === 'list' ? '列表' : item === 'board' ? '看板' : '日历'}
                  </button>
                ))}
              </div>
              {view !== 'list' && (
                <span className={styles.viewHint}>
                  {view === 'board'
                    ? '拖动卡片可切换状态，移动端可使用「移动到…」菜单'
                    : '点击日期可新建待办任务 · 点击待办任务查看详情'}
                </span>
              )}
            </div>

            {tasksInitialLoading || tasksFilteredLoading ? (
              <div className={styles.loadingCard} role="status">
                待办任务加载中…
              </div>
            ) : tasksError ? (
              <div className={styles.errorCard} role="alert">
                <Icon name="alert" size={ICON_SIZE.md} />
                <span>{todoErrorText(tasksErrorDetail, '待办任务加载失败，请稍后重试')}</span>
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnSm)}
                  onClick={() => void refreshData()}
                >
                  重试
                </button>
              </div>
            ) : allTodos.length === 0 ? (
              <div className={styles.emptyState}>
                <b>还没有待办任务</b>
                <span>
                  用上方输入框快速记录待办，或点击「新建待办任务」补充截止时间、子任务和关联项目。
                </span>
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnPrimary)}
                  onClick={() => openCreateModal()}
                >
                  新建待办任务
                </button>
              </div>
            ) : visibleTodos.length === 0 ? (
              <div className={styles.emptyState}>
                <b>没有符合条件的任务</b>
                <span>调整范围、项目筛选或搜索关键词后再试。</span>
                <button type="button" className={cn(ui.btn)} onClick={clearFilters}>
                  清除筛选
                </button>
              </div>
            ) : view === 'list' ? (
              <div className={styles.list} aria-label="待办任务列表">
                {visibleTodos.map((todo) => {
                  const project = todo.project_id ? projectById.get(todo.project_id) : undefined
                  const due = dueMeta(todo, today)
                  const subtasks = todo.subtasks ?? []
                  const doneSubs = subtasks.filter((item) => item.done).length
                  const done = todo.status === 'done'
                  const busy = busyTodoId === todo.id
                  return (
                    <div key={todo.id} className={cn(styles.row, done && styles.rowDone)}>
                      <button
                        type="button"
                        className={cn(
                          styles.checkBtn,
                          done && styles.checkDone,
                          todo.status === 'doing' && styles.checkDoing,
                        )}
                        aria-label={done ? `恢复 ${todo.title} 为待处理` : `完成 ${todo.title}`}
                        title={done ? '恢复为待处理' : '标记为已完成'}
                        disabled={busy}
                        onClick={() => void toggleDone(todo)}
                      >
                        {done && <Icon name="check" size={ICON_SIZE.xs} />}
                      </button>
                      <button
                        type="button"
                        className={styles.rowMain}
                        onClick={() => {
                          if (Date.now() < suppressOpenRef.current) return
                          setDrawerId(todo.id)
                        }}
                      >
                        <span className="sr-only">查看待办任务详情 </span>
                        <span className={styles.titleLine}>
                          <span className={styles.todoTitle}>{todo.title}</span>
                          <span className={cn(styles.priority, styles[`prio_${todo.priority}`])}>
                            {TODO_PRIORITY_LABEL[todo.priority]}
                          </span>
                        </span>
                        <span className={styles.metaRow}>
                          <span className={cn(styles.statusPill, styles[`status_${todo.status}`])}>
                            {TODO_STATUS_LABEL[todo.status]}
                          </span>
                          <span
                            className={cn(
                              styles.metaChip,
                              styles.dueMeta,
                              due.tone && styles[`due_${due.tone}`],
                            )}
                          >
                            <Icon name="calendar" size={ICON_SIZE.xs} />
                            <span>{due.text}</span>
                          </span>
                          {project && (
                            <span className={styles.metaChip}>
                              <Icon name="folder" size={ICON_SIZE.xs} />
                              <span>{project.name}</span>
                            </span>
                          )}
                          {subtasks.length > 0 && (
                            <span className={styles.metaChip}>
                              <Icon name="list" size={ICON_SIZE.xs} />
                              <span>
                                子任务 {doneSubs}/{subtasks.length}
                              </span>
                            </span>
                          )}
                          {todo.repeat !== 'none' && (
                            <span className={cn(styles.metaChip, styles.repeatChip)}>
                              ↻ {TODO_REPEAT_LABEL[todo.repeat]}
                            </span>
                          )}
                        </span>
                      </button>
                      <div className={styles.rowActions}>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          aria-label={`编辑待办任务 ${todo.title}`}
                          title="编辑待办任务"
                          disabled={busy}
                          onClick={() => openEditModal(todo)}
                        >
                          <Icon name="edit" size={ICON_SIZE.md} />
                        </button>
                        <button
                          type="button"
                          className={cn(styles.iconBtn, styles.iconDanger)}
                          aria-label={`删除待办任务 ${todo.title}`}
                          title="删除待办任务"
                          disabled={busy}
                          onClick={() => setDeleteTarget(todo)}
                        >
                          <Icon name="trash" size={ICON_SIZE.md} />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : view === 'board' ? (
              <div className={styles.boardWrap}>
                <div className={styles.board} aria-label="待办任务看板">
                  {TODO_STATUSES.map((status) => {
                    const items = visibleTodos.filter((todo) => todo.status === status)
                    return (
                      <section
                        key={status}
                        className={cn(
                          styles.boardCol,
                          dragOverColumn === status && styles.boardColDragOver,
                        )}
                        data-col={status}
                        aria-label={TODO_STATUS_LABEL[status]}
                        onDragOver={(event) => {
                          if (!draggingId) return
                          event.preventDefault()
                          if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
                          setDragOverColumn(status)
                        }}
                        onDragLeave={(event) => {
                          if (!event.currentTarget.contains(event.relatedTarget as Node)) {
                            setDragOverColumn((current) => (current === status ? null : current))
                          }
                        }}
                        onDrop={(event) => handleDrop(event, status)}
                      >
                        <div className={styles.boardColHead}>
                          <span className={styles.colDot} aria-hidden="true" />
                          <b>{TODO_STATUS_LABEL[status]}</b>
                          <span className={styles.colCount}>{items.length}</span>
                          <button
                            type="button"
                            className={styles.colAdd}
                            aria-label={`在${TODO_STATUS_LABEL[status]}中新建待办任务`}
                            title={`在「${TODO_STATUS_LABEL[status]}」中新建待办任务`}
                            onClick={() => openCreateModal({ status, dueDate: today })}
                          >
                            +
                          </button>
                        </div>
                        <div className={styles.boardColBody}>
                          {items.length === 0 && <div className={styles.colEmpty}>暂无任务</div>}
                          {items.map((todo) => {
                            const project = todo.project_id
                              ? projectById.get(todo.project_id)
                              : undefined
                            const due = dueMeta(todo, today)
                            const subtasks = todo.subtasks ?? []
                            const doneSubs = subtasks.filter((item) => item.done).length
                            const done = todo.status === 'done'
                            const busy = busyTodoId === todo.id
                            const advanceLabel =
                              todo.status === 'todo'
                                ? '开始'
                                : todo.status === 'doing'
                                  ? '完成'
                                  : '重开'
                            const advanceTarget: TodoItem['status'] =
                              todo.status === 'todo'
                                ? 'doing'
                                : todo.status === 'doing'
                                  ? 'done'
                                  : 'todo'
                            return (
                              <article
                                key={todo.id}
                                className={cn(
                                  styles.card,
                                  done && styles.cardDone,
                                  draggingId === todo.id && styles.cardDragging,
                                )}
                                draggable
                                onDragStart={(event) => {
                                  event.dataTransfer?.setData('text/plain', todo.id)
                                  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
                                  setDraggingId(todo.id)
                                }}
                                onDragEnd={() => {
                                  setDraggingId(null)
                                  setDragOverColumn(null)
                                  suppressOpenRef.current = Date.now() + 220
                                }}
                              >
                                <button
                                  type="button"
                                  className={styles.cardMain}
                                  onClick={() => {
                                    if (Date.now() < suppressOpenRef.current) return
                                    setDrawerId(todo.id)
                                  }}
                                >
                                  <span className="sr-only">查看待办任务详情 </span>
                                  <span className={styles.cardTop}>
                                    <span
                                      className={cn(
                                        styles.priority,
                                        styles[`prio_${todo.priority}`],
                                      )}
                                    >
                                      {TODO_PRIORITY_LABEL[todo.priority]}
                                    </span>
                                    <span
                                      className={cn(
                                        styles.cardDue,
                                        due.tone && styles[`due_${due.tone}`],
                                      )}
                                    >
                                      {due.text}
                                    </span>
                                  </span>
                                  <span className={styles.cardTitle}>{todo.title}</span>
                                  <span className={styles.cardMeta}>
                                    {project && <span>{project.name}</span>}
                                    {subtasks.length > 0 && (
                                      <span>
                                        子任务 {doneSubs}/{subtasks.length}
                                      </span>
                                    )}
                                    {todo.repeat !== 'none' && (
                                      <span>↻ {TODO_REPEAT_LABEL[todo.repeat]}</span>
                                    )}
                                  </span>
                                </button>
                                <div className={styles.cardFoot}>
                                  <MoveMenu
                                    todo={todo}
                                    disabled={busy}
                                    onMove={(item, target) => void changeStatus(item, target)}
                                  />
                                  <button
                                    type="button"
                                    className={styles.cardAdvance}
                                    aria-label={`推进待办任务 ${todo.title}：${advanceLabel}`}
                                    disabled={busy}
                                    onClick={() => void changeStatus(todo, advanceTarget)}
                                  >
                                    {advanceLabel}
                                  </button>
                                </div>
                              </article>
                            )
                          })}
                        </div>
                      </section>
                    )
                  })}
                </div>
                <div className={styles.boardFoot}>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm)}
                    onClick={() => openCreateModal({ dueDate: today })}
                  >
                    <Icon name="plus" size={ICON_SIZE.sm} />
                    <span>新建待办任务</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className={styles.calendarWrap}>
                <div className={styles.calendarHead}>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm)}
                    aria-label="上个月"
                    onClick={() => setCalendarMonth((current) => shiftMonth(current, -1))}
                  >
                    ‹
                  </button>
                  <div className={styles.calendarTitle}>{monthLabel(calendarMonth)}</div>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm)}
                    aria-label="下个月"
                    onClick={() => setCalendarMonth((current) => shiftMonth(current, 1))}
                  >
                    ›
                  </button>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm)}
                    onClick={() => setCalendarMonth(today.slice(0, 7))}
                  >
                    今天
                  </button>
                  <div className={styles.calendarLegend} aria-label="日历状态图例">
                    <span>
                      <i className={styles.legendTodo} />
                      待处理
                    </span>
                    <span>
                      <i className={styles.legendDoing} />
                      进行中
                    </span>
                    <span>
                      <i className={styles.legendDone} />
                      已完成
                    </span>
                    <span>
                      <i className={styles.legendOverdue} />
                      已逾期
                    </span>
                  </div>
                </div>
                <div className={styles.calendarSwipeHint}>左右滑动查看完整一周</div>
                <div className={styles.calendarScroll}>
                  <div className={styles.calendarGrid} role="grid" aria-label="待办任务日历">
                    <div className={styles.calRow} role="row">
                      {['一', '二', '三', '四', '五', '六', '日'].map((weekday) => (
                        <div key={weekday} className={styles.calWeekday} role="columnheader">
                          周{weekday}
                        </div>
                      ))}
                    </div>
                    {Array.from({ length: Math.ceil(calendarCells.length / 7) }, (_, weekIndex) => {
                      const week = calendarCells.slice(weekIndex * 7, weekIndex * 7 + 7)
                      return (
                        <div
                          key={week[0]?.dateKey ?? `week-${weekIndex}`}
                          className={styles.calRow}
                          role="row"
                        >
                          {week.map((cell) => {
                            const items = calendarByDate.get(cell.dateKey) ?? []
                            const shown = items.slice(0, 3)
                            return (
                              <div
                                key={cell.dateKey}
                                role="gridcell"
                                className={cn(
                                  styles.calCell,
                                  cell.outside && styles.calCellOutside,
                                  cell.isToday && styles.calCellToday,
                                )}
                                data-date={cell.dateKey}
                              >
                                <div className={styles.calDayHead}>
                                  <span className={styles.calDayNum}>{cell.day}</span>
                                  <button
                                    type="button"
                                    className={styles.calPlus}
                                    aria-label={`在 ${cell.dateKey} 新建待办任务`}
                                    title={`在 ${cell.dateKey} 新建待办任务`}
                                    onClick={() =>
                                      openCreateModal({ status: 'todo', dueDate: cell.dateKey })
                                    }
                                  >
                                    +
                                  </button>
                                </div>
                                {shown.map((todo) => {
                                  const overdue =
                                    todo.status !== 'done' &&
                                    Boolean(todo.due_date && todo.due_date < today)
                                  const tone =
                                    todo.status === 'done'
                                      ? 'done'
                                      : todo.status === 'doing'
                                        ? 'doing'
                                        : overdue
                                          ? 'overdue'
                                          : 'todo'
                                  return (
                                    <button
                                      key={todo.id}
                                      type="button"
                                      className={cn(styles.calTask, styles[`calTask_${tone}`])}
                                      title={todo.title}
                                      aria-label={`查看待办任务详情 ${todo.title}`}
                                      onClick={() => setDrawerId(todo.id)}
                                    >
                                      {todo.title}
                                    </button>
                                  )
                                })}
                                {items.length > 3 && (
                                  <span className={styles.calMore}>还有 {items.length - 3} 项</span>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )
                    })}
                  </div>
                </div>
                {undatedCount > 0 && (
                  <p className={styles.calendarNote}>
                    另有 {undatedCount} 项未设置截止日期的任务，可切换到列表或看板查看。
                  </p>
                )}
              </div>
            )}
          </>
        )}

        {activeTab === 'projects' && (
          <>
            <div className={styles.toolbar}>
              <label className={styles.search}>
                <Icon name="search" size={ICON_SIZE.sm} />
                <input
                  type="search"
                  value={projectSearch}
                  placeholder="搜索项目名称、说明或指令"
                  aria-label="搜索项目"
                  onChange={(event) => setProjectSearch(event.target.value)}
                />
              </label>
              <div className={styles.seg} role="group" aria-label="项目状态筛选">
                {(
                  [
                    ['all', `全部 ${projects.length}`],
                    [
                      'active',
                      `进行中 ${projects.filter((project) => project.status === 'active').length}`,
                    ],
                    [
                      'archived',
                      `已归档 ${projects.filter((project) => project.status === 'archived').length}`,
                    ],
                  ] as Array<[typeof projectStatus, string]>
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={cn(styles.segBtn, projectStatus === value && styles.segBtnActive)}
                    aria-pressed={projectStatus === value}
                    onClick={() => setProjectStatus(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {projectsQuery.isLoading ? (
              <div className={styles.loadingCard} role="status">
                项目加载中…
              </div>
            ) : projectsQuery.isError ? (
              <div className={styles.errorCard} role="alert">
                <Icon name="alert" size={ICON_SIZE.md} />
                <span>{todoErrorText(projectsQuery.error, '项目加载失败，请稍后重试')}</span>
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnSm)}
                  onClick={() => void projectsQuery.refetch()}
                >
                  重试
                </button>
              </div>
            ) : filteredProjects.length === 0 ? (
              <div className={styles.emptyState}>
                <b>{projects.length === 0 ? '还没有项目' : '没有匹配的项目'}</b>
                <span>
                  {projects.length === 0
                    ? '当前账号暂无项目；项目创建与管理入口将在后续工作台迭代接入。'
                    : '调整搜索关键词或筛选条件后再试。'}
                </span>
              </div>
            ) : (
              <div className={styles.projectGrid}>
                {filteredProjects.map((project, index) => {
                  const counts = projectCounts(project)
                  const archived = project.status === 'archived'
                  const tones = ['blue', 'green', 'amber', 'purple'] as const
                  const tone = project.tone ?? tones[index % tones.length]!
                  return (
                    <article
                      key={project.id}
                      className={cn(styles.projectCard, archived && styles.projectArchived)}
                    >
                      <div className={styles.projectTop}>
                        <span className={cn(styles.projectIcon, styles[`tone_${tone}`])}>
                          {Array.from(project.name.trim())[0] ?? '项'}
                        </span>
                        <div className={styles.projectHeading}>
                          <h2>{project.name}</h2>
                          <p>更新于 {formatDateTime(project.updated_at ?? project.created_at)}</p>
                        </div>
                        {archived && <span className={styles.archivedPill}>已归档</span>}
                      </div>
                      <p className={styles.projectDesc}>{project.description || '暂无项目说明'}</p>
                      <div className={styles.projectInstruction}>
                        <b>项目指令：</b>
                        {project.instructions?.trim() || '未设置项目指令'}
                      </div>
                      <div className={styles.projectPills}>
                        <span className={styles.projectPillAccent}>
                          未完成待办 {counts.open} 项
                        </span>
                        <span className={styles.projectPill}>待办共 {counts.total} 项</span>
                        {typeof project.counts?.files === 'number' && (
                          <span className={styles.projectPill}>资料 {project.counts.files}</span>
                        )}
                        {typeof project.counts?.artifacts === 'number' && (
                          <span className={styles.projectPill}>
                            成果 {project.counts.artifacts}
                          </span>
                        )}
                      </div>
                      <div className={styles.projectFoot}>
                        <button
                          type="button"
                          className={styles.projectOpenBtn}
                          onClick={() =>
                            navigate(`/workspace/projects/${encodeURIComponent(project.id)}`)
                          }
                        >
                          项目详情 →
                        </button>
                        <button
                          type="button"
                          className={styles.projectOpenBtn}
                          onClick={() => {
                            setProjectFilter(project.id)
                            clearProjectTab()
                          }}
                        >
                          查看项目待办 →
                        </button>
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </>
        )}

        {activeTab === 'scheduled' && (
          <ScheduledTab
            projects={projects}
            createSignal={scheduledCreateSignal}
            createProjectId={scheduledCreateProjectId}
            focusTaskId={searchParams.get('task')}
          />
        )}

        {activeTab === 'artifacts' && (
          <ArtifactsTab
            projects={projects}
            createSignal={artifactCreateSignal}
            focusArtifactId={searchParams.get('artifact')}
            focusProjectId={searchParams.get('project')}
          />
        )}
      </ShellPlaceholder>

      {modalState && (
        <TodoModal
          key={modalState.key}
          state={modalState}
          projects={projects}
          onClose={() => setModalState(null)}
          onSaved={(saved, mode) => void handleSaved(saved, mode)}
        />
      )}

      {drawerTodo && (
        <TodoDrawer
          todo={drawerTodo}
          project={drawerTodo.project_id ? projectById.get(drawerTodo.project_id) : undefined}
          today={today}
          busy={busyTodoId === drawerTodo.id}
          onClose={() => setDrawerId(null)}
          onEdit={() => openEditModal(drawerTodo)}
          onDelete={() => setDeleteTarget(drawerTodo)}
          onComplete={() => void changeStatus(drawerTodo, 'done')}
          onReopen={() => void toggleDone(drawerTodo)}
          onSetDoing={() => void changeStatus(drawerTodo, 'doing')}
          onToggleSubtask={(index, done) => toggleSubtask(drawerTodo, index, done)}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={deleteTarget ? `删除待办任务「${deleteTarget.title}」？` : '删除待办任务？'}
        confirmLabel="删除待办任务"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={deleteTodo}
      >
        仅删除这条待办任务及其子任务，不会删除关联项目、对话或成果；关联对话的来源待办标记会自动置空。
      </ConfirmDialog>
    </div>
  )

  function clearProjectTab() {
    const next = new URLSearchParams(searchParams)
    next.delete('tab')
    setSearchParams(next, { replace: true })
  }
}
