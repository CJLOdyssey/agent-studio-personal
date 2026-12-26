import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import {
  SCHEDULE_PRESETS,
  SCHEDULE_PRESET_KEYS,
  type ScheduleKind,
  type SchedulePreset,
} from '@agentstudio/contracts'
import {
  agentsApi,
  scheduledTasksApi,
  type Agent,
  type Project,
  type ScheduledTaskCreateBody,
  type ScheduledTaskItem,
  type ScheduledTaskRun,
  type ScheduledTaskUpdateBody,
} from '../../api/endpoints'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { Icon } from '../../components/ui/icon'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { isApiError } from '../../lib/errors'
import { revealFormFeedbackOnNextFrame } from '../../lib/form_feedback'
import { formatDateTime } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import styles from './workspace.module.css'
import { newIdempotencyKey } from './workspace_utils'
import { ICON_SIZE } from '../../lib/icon_size'
import { SkeletonList } from '../../components/ui/skeleton'
import { t } from '../../i18n'

interface ScheduledTabProps {
  projects: Project[]
  createSignal: number
  createProjectId?: string | null
  focusTaskId?: string | null
}

interface EditorState {
  key: number
  mode: 'create' | 'edit'
  task: ScheduledTaskItem | null
  projectId?: string | null
}

const RUN_STATUS_LABEL: Record<ScheduledTaskRun['status'], string> = {
  queued: t('run.status.queued'),
  running: t('run.status.running'),
  succeeded: t('run.status.succeeded'),
  failed: t('run.status.failed'),
  canceled: t('run.status.canceled'),
}

const RUN_TRIGGER_LABEL: Record<ScheduledTaskRun['trigger'], string> = {
  schedule: '定时触发',
  manual: '手动运行',
  retry: '自动重试',
}

const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const
const CUSTOM_SCHEDULE_VALUE = 'custom'
const SCHEDULE_TIME_RE = /^([01][0-9]|2[0-3]):[0-5][0-9]$/

function customScheduleLabel(input: {
  schedule_kind: ScheduleKind
  schedule_time: string
  schedule_weekday: number | null
  schedule_day: number | null
}): string {
  if (input.schedule_kind === 'daily') return `每天 ${input.schedule_time}`
  if (input.schedule_kind === 'weekdays') return `工作日 ${input.schedule_time}`
  if (input.schedule_kind === 'weekly') {
    return `每${WEEKDAY_LABELS[(input.schedule_weekday ?? 1) - 1]} ${input.schedule_time}`
  }
  return `每月 ${input.schedule_day ?? 1} 日 ${input.schedule_time}`
}

function scheduleLabel(task: ScheduledTaskItem): string {
  if (task.schedule_preset in SCHEDULE_PRESETS) {
    return SCHEDULE_PRESETS[task.schedule_preset as SchedulePreset].label
  }
  return customScheduleLabel({
    schedule_kind: task.schedule_kind as ScheduleKind,
    schedule_time: task.schedule_time,
    schedule_weekday: task.schedule_weekday ?? null,
    schedule_day: task.schedule_day ?? null,
  })
}

function errorText(error: unknown, fallback: string): string {
  return isApiError(error) ? error.message : fallback
}

function durationLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—'
  if (ms < 1000) return `${ms} ms`
  return `${(ms / 1000).toFixed(1)} 秒`
}

export function ScheduledTab({
  projects,
  createSignal,
  createProjectId,
  focusTaskId,
}: ScheduledTabProps) {
  const { toast } = useToast()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [editor, setEditor] = useState<EditorState | null>(null)
  const [historyTaskId, setHistoryTaskId] = useState<string | null>(null)
  const [highlightTaskId, setHighlightTaskId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ScheduledTaskItem | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [busyRunId, setBusyRunId] = useState<string | null>(null)
  const lastSignal = useRef(createSignal)

  useEffect(() => {
    if (!focusTaskId) return
    setHistoryTaskId(focusTaskId)
    setHighlightTaskId(focusTaskId)
  }, [focusTaskId])

  const tasksQuery = useQuery({
    queryKey: ['scheduled-tasks'],
    queryFn: () => scheduledTasksApi.list(),
  })
  const agentsQuery = useQuery({
    queryKey: ['agents', 'scheduled-options'],
    queryFn: () => agentsApi.list(),
  })
  const tasks = useMemo(() => tasksQuery.data?.items ?? [], [tasksQuery.data?.items])
  const agents: Agent[] = agentsQuery.data?.items ?? []
  const projectById = useMemo(() => new Map(projects.map((item) => [item.id, item])), [projects])
  const agentById = useMemo(() => new Map(agents.map((item) => [item.id, item])), [agents])
  const historyTask = tasks.find((item) => item.id === historyTaskId) ?? null

  useEffect(() => {
    if (!highlightTaskId) return
    const timer = window.setTimeout(() => {
      const card = document.querySelector<HTMLElement>(
        `[data-task-id="${CSS.escape(highlightTaskId)}"]`,
      )
      card?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 60)
    return () => window.clearTimeout(timer)
  }, [highlightTaskId, tasks.length])

  const runsQuery = useQuery({
    queryKey: ['scheduled-runs', historyTaskId],
    queryFn: () => scheduledTasksApi.runs(historyTaskId ?? ''),
    enabled: Boolean(historyTaskId),
    refetchInterval: (query) => {
      const data = query.state.data as { items?: ScheduledTaskRun[] } | undefined
      return data?.items?.some((item) => item.status === 'queued' || item.status === 'running')
        ? 2000
        : false
    },
  })
  const runs = runsQuery.data?.items ?? []
  const hadActiveRun = useRef(false)

  // Refresh task cards once a polled run reaches a terminal state so 上次运行 stays in sync.
  useEffect(() => {
    const active = runs.some((item) => item.status === 'queued' || item.status === 'running')
    if (active) {
      hadActiveRun.current = true
      return
    }
    if (hadActiveRun.current && historyTaskId) {
      hadActiveRun.current = false
      void queryClient.invalidateQueries({ queryKey: ['scheduled-tasks'] })
    }
  }, [runs, historyTaskId, queryClient])

  useEffect(() => {
    if (createSignal === lastSignal.current) return
    lastSignal.current = createSignal
    setEditor({ key: Date.now(), mode: 'create', task: null, projectId: createProjectId ?? null })
  }, [createProjectId, createSignal])

  useEffect(() => {
    if (historyTaskId && tasksQuery.isSuccess && !tasks.some((item) => item.id === historyTaskId)) {
      setHistoryTaskId(null)
    }
  }, [historyTaskId, tasks, tasksQuery.isSuccess])

  const refreshTasks = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['scheduled-tasks'] }),
      queryClient.invalidateQueries({ queryKey: ['scheduled-runs'] }),
      queryClient.invalidateQueries({ queryKey: ['projects'] }),
    ])
  }

  const refreshRuns = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['scheduled-runs', historyTaskId] }),
      queryClient.invalidateQueries({ queryKey: ['scheduled-tasks'] }),
    ])
  }

  const runNow = async (task: ScheduledTaskItem) => {
    if (busyId) return
    setBusyId(task.id)
    try {
      await scheduledTasksApi.runNow(task.id, newIdempotencyKey())
      setHistoryTaskId(task.id)
      await refreshTasks()
      toast('已加入运行队列，可在运行历史中查看进度', 'success')
    } catch (error) {
      toast(errorText(error, '启动运行失败，请稍后重试'), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const togglePause = async (task: ScheduledTaskItem) => {
    if (busyId) return
    setBusyId(task.id)
    try {
      if (task.status === 'active') {
        await scheduledTasksApi.pause(task.id)
        toast('定时任务已暂停', 'success')
      } else {
        await scheduledTasksApi.resume(task.id)
        toast('定时任务已启用，已重新计算下次运行时间', 'success')
      }
      await refreshTasks()
    } catch (error) {
      toast(errorText(error, task.status === 'active' ? '暂停失败' : '启用失败'), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget || busyId) return
    setBusyId(deleteTarget.id)
    try {
      await scheduledTasksApi.remove(deleteTarget.id)
      setDeleteTarget(null)
      await refreshTasks()
      toast('定时任务已删除，运行历史已停止展示', 'success')
    } catch (error) {
      toast(errorText(error, '删除失败，请稍后重试'), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const retryRun = async (run: ScheduledTaskRun) => {
    if (busyRunId) return
    setBusyRunId(run.id)
    try {
      await scheduledTasksApi.retryRun(run.id, newIdempotencyKey())
      await refreshRuns()
      toast('已创建新的手动重试记录', 'success')
    } catch (error) {
      toast(errorText(error, '重试失败，请稍后重试'), 'error')
    } finally {
      setBusyRunId(null)
    }
  }

  const openCreate = () => {
    setEditor({ key: Date.now(), mode: 'create', task: null })
  }

  return (
    <>
      {tasksQuery.isLoading ? (
        <SkeletonList rows={4} label="定时任务加载中…" />
      ) : tasksQuery.isError ? (
        <div className={styles.errorCard} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <span>{errorText(tasksQuery.error, '定时任务加载失败，请稍后重试')}</span>
          <button
            type="button"
            className={cn(ui.btn, ui.btnSm)}
            onClick={() => void tasksQuery.refetch()}
          >
            重试
          </button>
        </div>
      ) : tasks.length === 0 ? (
        <div className={styles.emptyState}>
          <b>还没有定时任务</b>
          <span>创建定时任务后，系统会按预设时间自动运行并生成对话与成果。</span>
          <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={openCreate}>
            <Icon name="plus" size={ICON_SIZE.md} />
            新建定时任务
          </button>
        </div>
      ) : (
        <div className={styles.scheduleGrid} aria-label="定时任务列表">
          {tasks.map((task) => {
            const project = task.project_id ? projectById.get(task.project_id) : undefined
            const agent = task.agent_id ? agentById.get(task.agent_id) : undefined
            const archivedPause = task.paused_by_project_archive
            const busy = busyId === task.id
            return (
              <article
                key={task.id}
                className={cn(
                  styles.scheduleCard,
                  highlightTaskId === task.id && styles.scheduleCardFocus,
                )}
                data-task-id={task.id}
                data-focused={highlightTaskId === task.id ? 'true' : undefined}
              >
                <div className={styles.scheduleHead}>
                  <div className={styles.scheduleTitleWrap}>
                    <span className={styles.scheduleIcon}>
                      <Icon name="clock" size={ICON_SIZE.md} />
                    </span>
                    <div>
                      <h2>{task.name}</h2>
                      <p>{scheduleLabel(task)}</p>
                    </div>
                  </div>
                  <span
                    className={cn(
                      styles.scheduleStatus,
                      task.status === 'active' && styles.scheduleStatusActive,
                      archivedPause && styles.scheduleStatusArchive,
                    )}
                  >
                    {task.status === 'active'
                      ? '启用中'
                      : archivedPause
                        ? '项目归档已暂停'
                        : '已暂停'}
                  </span>
                </div>
                <p className={styles.schedulePrompt}>{task.prompt}</p>
                <div className={styles.scheduleMeta}>
                  <span>
                    <b>下次运行：</b>
                    {task.status === 'active' && task.next_run_at
                      ? formatDateTime(task.next_run_at)
                      : '已暂停，不自动调度'}
                  </span>
                  <span>
                    <b>上次运行：</b>
                    {task.last_run_at ? formatDateTime(task.last_run_at) : '尚未运行'}
                    {task.last_run_status === 'succeeded' && ' · 成功'}
                    {task.last_run_status === 'failed' && ' · 失败'}
                  </span>
                </div>
                <div className={styles.schedulePills}>
                  <span className={styles.projectPill}>
                    {project
                      ? `项目：${project.name}${project.status === 'archived' ? '（已归档）' : ''}`
                      : '未关联项目'}
                  </span>
                  <span className={styles.projectPill}>
                    {agent ? `智能体：${agent.name}` : '默认助手'}
                  </span>
                </div>
                <div className={styles.scheduleActions}>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnPrimary, ui.btnSm)}
                    disabled={busy || task.status !== 'active'}
                    onClick={() => void runNow(task)}
                  >
                    {busy ? '处理中…' : '立即运行'}
                  </button>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm)}
                    disabled={busy}
                    onClick={() => void togglePause(task)}
                  >
                    {task.status === 'active' ? '暂停' : '启用'}
                  </button>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm)}
                    onClick={() => setHistoryTaskId(task.id)}
                  >
                    运行历史
                  </button>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm)}
                    onClick={() => setEditor({ key: Date.now(), mode: 'edit', task })}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnGhost, ui.btnSm, styles.scheduleDelete)}
                    disabled={busy}
                    onClick={() => setDeleteTarget(task)}
                  >
                    删除
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {editor && (
        <ScheduledTaskModal
          key={editor.key}
          state={editor}
          projects={projects}
          agents={agents}
          onClose={() => setEditor(null)}
          onSaved={async (saved, mode) => {
            setEditor(null)
            await refreshTasks()
            toast(mode === 'create' ? '定时任务已创建' : '定时任务已保存', 'success')
            if (mode === 'create' && saved.next_run_at) {
              toast(`下次运行：${formatDateTime(saved.next_run_at)}`, 'info')
            }
          }}
        />
      )}

      {historyTask && (
        <Modal
          open
          title={`运行历史 · ${historyTask.name}`}
          description="展示最近 10 条运行记录；失败记录可手动重试并生成新的运行记录。"
          size="lg"
          onClose={() => setHistoryTaskId(null)}
          footer={
            <button
              type="button"
              className={cn(ui.btn, ui.btnGhost)}
              onClick={() => setHistoryTaskId(null)}
            >
              关闭
            </button>
          }
        >
          {runsQuery.isLoading ? (
            <SkeletonList rows={3} variant="table" label="运行历史加载中…" />
          ) : runsQuery.isError ? (
            <div className={styles.errorCard} role="alert">
              <Icon name="alert" size={ICON_SIZE.md} />
              <span>{errorText(runsQuery.error, '运行历史加载失败')}</span>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm)}
                onClick={() => void runsQuery.refetch()}
              >
                重试
              </button>
            </div>
          ) : runs.length === 0 ? (
            <div className={styles.emptyState}>
              <b>还没有运行记录</b>
              <span>点击「立即运行」或等待下次调度时间到达后，这里会显示真实运行结果。</span>
            </div>
          ) : (
            <div className={styles.runList}>
              {runs.map((run) => (
                <article key={run.id} className={styles.runRow} data-run-id={run.id}>
                  <div className={styles.runTop}>
                    <div className={styles.runTags}>
                      <span
                        className={cn(
                          styles.runStatus,
                          run.status === 'succeeded' && styles.runStatusSuccess,
                          run.status === 'failed' && styles.runStatusFailed,
                          (run.status === 'queued' || run.status === 'running') &&
                            styles.runStatusActive,
                        )}
                      >
                        {RUN_STATUS_LABEL[run.status]}
                      </span>
                      <span>{RUN_TRIGGER_LABEL[run.trigger]}</span>
                      <span>第 {run.attempt} 次尝试</span>
                    </div>
                    <time>{formatDateTime(run.created_at)}</time>
                  </div>
                  <div className={styles.runMeta}>
                    <span>排队：{formatDateTime(run.queued_at)}</span>
                    {run.started_at && <span>开始：{formatDateTime(run.started_at)}</span>}
                    {run.finished_at && <span>结束：{formatDateTime(run.finished_at)}</span>}
                    <span>耗时：{durationLabel(run.duration_ms)}</span>
                  </div>
                  {run.status === 'succeeded' && (
                    <>
                      <p className={styles.runSummary}>
                        {run.summary || '运行完成，已生成对话与成果。'}
                        {run.conversation_id && ' 已生成对话'}
                        {run.artifact_id && ' 与成果文件'}。
                      </p>
                      {run.conversation_id && (
                        <div className={styles.runLinkRow}>
                          <button
                            type="button"
                            className={styles.panelLink}
                            onClick={() => {
                              setHistoryTaskId(null)
                              navigate(`/chat/${encodeURIComponent(run.conversation_id!)}`)
                            }}
                          >
                            查看对话 →
                          </button>
                        </div>
                      )}
                    </>
                  )}
                  {run.status === 'failed' && (
                    <div className={styles.runFailure}>
                      <p>
                        <b>{run.error_code || 'RUN_FAILED'}：</b>
                        {run.error_message || '运行失败'}
                      </p>
                      <button
                        type="button"
                        className={cn(ui.btn, ui.btnSm)}
                        disabled={
                          busyRunId === run.id ||
                          historyTask.status !== 'active' ||
                          projectById.get(historyTask.project_id ?? '')?.status === 'archived'
                        }
                        onClick={() => void retryRun(run)}
                      >
                        {busyRunId === run.id ? '重试中…' : '手动重试'}
                      </button>
                    </div>
                  )}
                  {(run.status === 'queued' || run.status === 'running') && (
                    <p className={styles.runSummary}>
                      任务正在由后台 Worker 执行，页面会自动刷新。
                    </p>
                  )}
                </article>
              ))}
            </div>
          )}
        </Modal>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={deleteTarget ? `删除定时任务「${deleteTarget.name}」？` : '删除定时任务？'}
        confirmLabel="删除定时任务"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      >
        删除后将停止后续调度并移除运行历史；已生成的对话与成果会保留。
      </ConfirmDialog>
    </>
  )
}

function ScheduledTaskModal({
  state,
  projects,
  agents,
  onClose,
  onSaved,
}: {
  state: EditorState
  projects: Project[]
  agents: Agent[]
  onClose: () => void
  onSaved: (task: ScheduledTaskItem, mode: 'create' | 'edit') => Promise<void>
}) {
  const formId = useId()
  const task = state.task
  const [name, setName] = useState(task?.name ?? '')
  const [preset, setPreset] = useState<SchedulePreset | typeof CUSTOM_SCHEDULE_VALUE>(
    task && task.schedule_preset === CUSTOM_SCHEDULE_VALUE
      ? CUSTOM_SCHEDULE_VALUE
      : task && task.schedule_preset in SCHEDULE_PRESETS
        ? (task.schedule_preset as SchedulePreset)
        : 'daily_0830',
  )
  const [customKind, setCustomKind] = useState<ScheduleKind>(
    task?.schedule_preset !== undefined && !(task.schedule_preset in SCHEDULE_PRESETS)
      ? (task.schedule_kind as ScheduleKind)
      : 'daily',
  )
  const [customTime, setCustomTime] = useState(
    task && !(task.schedule_preset in SCHEDULE_PRESETS) ? task.schedule_time : '09:00',
  )
  const [customWeekday, setCustomWeekday] = useState(
    task?.schedule_weekday && task.schedule_weekday >= 1 && task.schedule_weekday <= 7
      ? task.schedule_weekday
      : 1,
  )
  const [customDay, setCustomDay] = useState(
    task?.schedule_day && task.schedule_day >= 1 && task.schedule_day <= 28 ? task.schedule_day : 1,
  )
  const isCustom = preset === CUSTOM_SCHEDULE_VALUE
  const [projectId, setProjectId] = useState(state.projectId ?? task?.project_id ?? '')
  const [agentId, setAgentId] = useState(task?.agent_id ?? '')
  const [prompt, setPrompt] = useState(task?.prompt ?? '')
  const [formError, setFormError] = useState<string | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const formErrorRef = useRef<HTMLParagraphElement | null>(null)

  const selectableProjects = projects.filter(
    (project) => project.status === 'active' || project.id === task?.project_id,
  )

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const nextErrors: Record<string, string> = {}
    const trimmedName = name.trim()
    const trimmedPrompt = prompt.trim()
    if (!trimmedName) nextErrors.name = '请输入定时任务名称'
    else if (Array.from(trimmedName).length > 30) nextErrors.name = '名称不能超过 30 个字符'
    if (!trimmedPrompt) nextErrors.prompt = '请输入定时任务提示词'
    else if (Array.from(trimmedPrompt).length > 1200)
      nextErrors.prompt = '提示词不能超过 1200 个字符'
    if (isCustom) {
      if (!SCHEDULE_TIME_RE.test(customTime)) nextErrors.custom_time = '请填写合法的运行时间'
      if (customKind === 'weekly' && (customWeekday < 1 || customWeekday > 7))
        nextErrors.custom_weekday = '请选择每周运行日'
      if (
        customKind === 'monthly' &&
        (!Number.isInteger(customDay) || customDay < 1 || customDay > 28)
      )
        nextErrors.custom_day = '每月运行日期需为 1–28 的整数'
    }
    setErrors(nextErrors)
    setFormError(null)
    if (Object.keys(nextErrors).length > 0) {
      revealFormFeedbackOnNextFrame(formId)
      return
    }
    setBusy(true)
    try {
      const scheduleFields = isCustom
        ? {
            schedule_kind: customKind,
            schedule_time: customTime,
            schedule_weekday: customKind === 'weekly' ? customWeekday : null,
            schedule_day: customKind === 'monthly' ? customDay : null,
          }
        : { schedule_preset: preset as SchedulePreset }
      let saved: ScheduledTaskItem
      if (task) {
        const body: ScheduledTaskUpdateBody = {
          name: trimmedName,
          ...scheduleFields,
          project_id: projectId || null,
          agent_id: agentId || null,
          prompt: trimmedPrompt,
        }
        saved = await scheduledTasksApi.update(task.id, body)
      } else {
        const body: ScheduledTaskCreateBody = {
          name: trimmedName,
          ...scheduleFields,
          project_id: projectId || null,
          agent_id: agentId || null,
          prompt: trimmedPrompt,
        }
        saved = await scheduledTasksApi.create(body)
      }
      await onSaved(saved, task ? 'edit' : 'create')
    } catch (error) {
      // One persistent carrier per failure: field errors stay inline, everything else
      // lands in the form-level alert. No duplicate toast for the same message.
      const message = errorText(error, task ? '保存失败，请稍后重试' : '创建失败，请稍后重试')
      if (isApiError(error) && error.code === 'PROJECT_ARCHIVED') {
        setErrors((current) => ({ ...current, project_id: message }))
        setFormError(null)
      } else if (isApiError(error) && error.code === 'CONFLICT') {
        setErrors((current) => ({ ...current, name: message }))
        setFormError(null)
      } else {
        setErrors({})
        setFormError(message)
      }
      revealFormFeedbackOnNextFrame(formId, () => formErrorRef.current)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      title={task ? '编辑定时任务' : '新建定时任务'}
      description="选择运行时间预设或自定义计划并填写任务提示词；任务会按北京时间自动运行。"
      size="lg"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className={cn(ui.btn, ui.btnGhost)}
            onClick={onClose}
            disabled={busy}
          >
            取消
          </button>
          <button type="submit" form={formId} className={cn(ui.btn, ui.btnPrimary)} disabled={busy}>
            {busy ? '保存中…' : task ? '保存修改' : '创建定时任务'}
          </button>
        </>
      }
    >
      <form id={formId} className={styles.form} onSubmit={(event) => void submit(event)} noValidate>
        {formError && (
          <p
            ref={formErrorRef}
            id={`${formId}-form-error`}
            className={styles.formError}
            role="alert"
            tabIndex={-1}
          >
            {formError}
          </p>
        )}
        <label className={ui.field} htmlFor={`${formId}-name`}>
          <span className={ui.label}>任务名称</span>
          <input
            id={`${formId}-name`}
            className={cn(ui.input, errors.name && ui.inputError)}
            value={name}
            maxLength={30}
            data-autofocus
            placeholder="例如：每日待办简报"
            onChange={(event) => setName(event.target.value)}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={errors.name ? `${formId}-name-error` : undefined}
          />
          {errors.name && (
            <span id={`${formId}-name-error`} className={ui.error} role="alert">
              {errors.name}
            </span>
          )}
        </label>

        <div className={styles.formGrid}>
          <label className={ui.field} htmlFor={`${formId}-preset`}>
            <span className={ui.label}>运行时间</span>
            <select
              id={`${formId}-preset`}
              aria-label="运行时间"
              className={ui.select}
              value={preset}
              onChange={(event) =>
                setPreset(event.target.value as SchedulePreset | typeof CUSTOM_SCHEDULE_VALUE)
              }
            >
              {SCHEDULE_PRESET_KEYS.map((key) => (
                <option key={key} value={key}>
                  {SCHEDULE_PRESETS[key].label}
                </option>
              ))}
              <option value={CUSTOM_SCHEDULE_VALUE}>自定义计划</option>
            </select>
            <span className={ui.hint}>时区固定为 Asia/Shanghai（北京时间）。</span>
          </label>
          <label className={ui.field} htmlFor={`${formId}-project`}>
            <span className={ui.label}>关联项目</span>
            <select
              id={`${formId}-project`}
              aria-label="关联项目"
              className={cn(ui.select, errors.project_id && ui.inputError)}
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              aria-invalid={Boolean(errors.project_id)}
              aria-describedby={
                errors.project_id ? `${formId}-project-error` : `${formId}-project-hint`
              }
            >
              <option value="">不归属项目</option>
              {selectableProjects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                  {project.status === 'archived' ? '（已归档）' : ''}
                </option>
              ))}
            </select>
            {errors.project_id ? (
              <span id={`${formId}-project-error`} className={ui.error} role="alert">
                {errors.project_id}
              </span>
            ) : (
              <span id={`${formId}-project-hint`} className={ui.hint}>
                仅可选择启用中的项目；项目归档时关联任务会自动暂停。
              </span>
            )}
          </label>
        </div>

        {isCustom && (
          <div className={styles.formGrid}>
            <label className={ui.field} htmlFor={`${formId}-custom-kind`}>
              <span className={ui.label}>计划类型</span>
              <select
                id={`${formId}-custom-kind`}
                aria-label="计划类型"
                className={ui.select}
                value={customKind}
                onChange={(event) => setCustomKind(event.target.value as ScheduleKind)}
              >
                <option value="daily">每天</option>
                <option value="weekdays">工作日（周一至周五）</option>
                <option value="weekly">每周</option>
                <option value="monthly">每月</option>
              </select>
            </label>
            <label className={ui.field} htmlFor={`${formId}-custom-time`}>
              <span className={ui.label}>运行时间（北京时间）</span>
              <input
                id={`${formId}-custom-time`}
                type="time"
                aria-label="自定义运行时间"
                className={cn(ui.input, errors.custom_time && ui.inputError)}
                value={customTime}
                onChange={(event) => setCustomTime(event.target.value)}
                aria-invalid={Boolean(errors.custom_time)}
                aria-describedby={errors.custom_time ? `${formId}-custom-time-error` : undefined}
              />
              {errors.custom_time && (
                <span id={`${formId}-custom-time-error`} className={ui.error} role="alert">
                  {errors.custom_time}
                </span>
              )}
            </label>
            {customKind === 'weekly' && (
              <label className={ui.field} htmlFor={`${formId}-custom-weekday`}>
                <span className={ui.label}>每周运行日</span>
                <select
                  id={`${formId}-custom-weekday`}
                  aria-label="每周运行日"
                  className={ui.select}
                  value={customWeekday}
                  onChange={(event) => setCustomWeekday(Number(event.target.value))}
                >
                  {WEEKDAY_LABELS.map((label, index) => (
                    <option key={label} value={index + 1}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {customKind === 'monthly' && (
              <label className={ui.field} htmlFor={`${formId}-custom-day`}>
                <span className={ui.label}>每月运行日期（1–28）</span>
                <input
                  id={`${formId}-custom-day`}
                  type="number"
                  min={1}
                  max={28}
                  step={1}
                  aria-label="每月运行日期"
                  className={cn(ui.input, errors.custom_day && ui.inputError)}
                  value={customDay}
                  onChange={(event) => setCustomDay(Number(event.target.value))}
                  aria-invalid={Boolean(errors.custom_day)}
                  aria-describedby={errors.custom_day ? `${formId}-custom-day-error` : undefined}
                />
                {errors.custom_day && (
                  <span id={`${formId}-custom-day-error`} className={ui.error} role="alert">
                    {errors.custom_day}
                  </span>
                )}
              </label>
            )}
          </div>
        )}

        <label className={ui.field} htmlFor={`${formId}-agent`}>
          <span className={ui.label}>关联智能体</span>
          <select
            id={`${formId}-agent`}
            aria-label="关联智能体"
            className={ui.select}
            value={agentId}
            onChange={(event) => setAgentId(event.target.value)}
          >
            <option value="">使用默认助手</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
          <span className={ui.hint}>智能体的系统提示词、模型参数与知识库会随任务一起装配。</span>
        </label>

        <label className={ui.field} htmlFor={`${formId}-prompt`}>
          <span className={ui.label}>任务提示词</span>
          <textarea
            id={`${formId}-prompt`}
            aria-label="任务提示词"
            className={cn(ui.textarea, errors.prompt && ui.inputError)}
            value={prompt}
            maxLength={1200}
            rows={5}
            placeholder="例如：汇总今天的待办任务和项目进展，输出一份可直接执行的简报。"
            onChange={(event) => setPrompt(event.target.value)}
            aria-invalid={Boolean(errors.prompt)}
            aria-describedby={errors.prompt ? `${formId}-prompt-error` : `${formId}-prompt-hint`}
          />
          {errors.prompt ? (
            <span id={`${formId}-prompt-error`} className={ui.error} role="alert">
              {errors.prompt}
            </span>
          ) : (
            <span id={`${formId}-prompt-hint`} className={ui.hint}>
              {Array.from(prompt.trim()).length} / 1200 字符
            </span>
          )}
        </label>
      </form>
    </Modal>
  )
}
