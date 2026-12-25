import { useId, useRef, useState, type FormEvent } from 'react'
import {
  todosApi,
  type Project,
  type TodoCreateBody,
  type TodoItem,
  type TodoUpdateBody,
} from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { cn } from '../../lib/cn'
import { revealFormFeedbackOnNextFrame } from '../../lib/form_feedback'
import ui from '../../components/ui/ui.module.css'
import styles from './workspace.module.css'
import {
  TODO_PRIORITIES,
  TODO_PRIORITY_LABEL,
  TODO_REPEATS,
  TODO_REPEAT_LABEL,
  TODO_STATUSES,
  TODO_STATUS_LABEL,
  isValidDateKey,
  newIdempotencyKey,
  shanghaiTodayKey,
  todoErrorText,
  todoFieldMessage,
} from './workspace_utils'

export interface TodoModalState {
  key: number
  mode: 'create' | 'edit'
  todo: TodoItem | null
  presetStatus?: TodoItem['status']
  presetDueDate?: string
  presetProjectId?: string
}

interface TodoModalProps {
  state: TodoModalState
  projects: Project[]
  onClose: () => void
  onSaved: (todo: TodoItem, mode: 'create' | 'edit') => void
}

interface SubtaskDraft {
  title: string
  done: boolean
}

export function TodoModal({ state, projects, onClose, onSaved }: TodoModalProps) {
  const titleId = useId()
  const todo = state.todo
  const [title, setTitle] = useState(todo?.title ?? '')
  const [status, setStatus] = useState<TodoItem['status']>(
    todo?.status ?? state.presetStatus ?? 'todo',
  )
  const [priority, setPriority] = useState<TodoItem['priority']>(todo?.priority ?? 'medium')
  const [dueDate, setDueDate] = useState(
    todo ? (todo.due_date ?? '') : (state.presetDueDate ?? shanghaiTodayKey()),
  )
  const [projectId, setProjectId] = useState(todo?.project_id ?? state.presetProjectId ?? '')
  const [repeat, setRepeat] = useState<TodoItem['repeat']>(todo?.repeat ?? 'none')
  const [notes, setNotes] = useState(todo?.notes ?? '')
  const [subtasks, setSubtasks] = useState<SubtaskDraft[]>(
    (todo?.subtasks ?? []).map((item) => ({ title: item.title, done: item.done })),
  )
  const [subtaskDraft, setSubtaskDraft] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const formErrorRef = useRef<HTMLParagraphElement | null>(null)

  const selectableProjects = projects.filter(
    (project) => project.status === 'active' || project.id === todo?.project_id,
  )

  const addSubtask = () => {
    const nextTitle = subtaskDraft.trim()
    if (!nextTitle) return
    if (nextTitle.length > 80) {
      setErrors((current) => ({ ...current, subtasks: '子任务不能超过 80 个字符' }))
      return
    }
    if (subtasks.length >= 20) {
      setErrors((current) => ({ ...current, subtasks: '每条待办任务最多 20 条子任务' }))
      return
    }
    setSubtasks((current) => [...current, { title: nextTitle, done: false }])
    setSubtaskDraft('')
    setErrors((current) => ({ ...current, subtasks: '' }))
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const nextErrors: Record<string, string> = {}
    const trimmedTitle = title.trim()
    const trimmedNotes = notes.trim()
    if (!trimmedTitle) nextErrors.title = '请输入待办任务标题'
    else if (Array.from(trimmedTitle).length > 80) nextErrors.title = '标题不能超过 80 个字符'
    if (trimmedNotes.length > 1000) nextErrors.notes = '备注不能超过 1000 个字符'
    if (dueDate && !isValidDateKey(dueDate)) nextErrors.due_date = '截止日期格式不正确'
    if (subtasks.some((item) => !item.title.trim() || item.title.trim().length > 80)) {
      nextErrors.subtasks = '子任务内容需为 1 到 80 个字符'
    }
    setErrors(nextErrors)
    setFormError(null)
    if (Object.keys(nextErrors).length > 0) {
      revealFormFeedbackOnNextFrame(titleId)
      return
    }

    const subtaskPayload = subtasks.map((item) => ({
      title: item.title.trim(),
      done: item.done,
    }))
    setBusy(true)
    try {
      let saved: TodoItem
      if (todo) {
        const body: TodoUpdateBody = {
          title: trimmedTitle,
          notes: trimmedNotes || null,
          project_id: projectId || null,
          status,
          priority,
          due_date: dueDate || null,
          repeat,
          subtasks: subtaskPayload,
        }
        saved = await todosApi.update(todo.id, body, todo.version)
      } else {
        const body: TodoCreateBody = {
          title: trimmedTitle,
          notes: trimmedNotes || null,
          project_id: projectId || null,
          status,
          priority,
          due_date: dueDate || null,
          repeat,
          subtasks: subtaskPayload,
        }
        saved = await todosApi.create(body, newIdempotencyKey())
      }
      onSaved(saved, todo ? 'edit' : 'create')
    } catch (error) {
      const nextFieldErrors: Record<string, string> = {}
      for (const field of ['title', 'notes', 'project_id', 'due_date', 'subtasks', 'status']) {
        const message = todoFieldMessage(error, field)
        if (message) nextFieldErrors[field] = message
      }
      const message = todoErrorText(error, todo ? '保存失败，请稍后重试' : '创建失败，请稍后重试')
      // Single carrier: field-level messages stay inline, otherwise the form alert carries
      // the failure. The same text must not be announced twice via a toast.
      if (Object.keys(nextFieldErrors).length === 0) {
        setErrors({})
        setFormError(message)
      } else {
        setErrors(nextFieldErrors)
        setFormError(null)
      }
      revealFormFeedbackOnNextFrame(titleId, () => formErrorRef.current)
    } finally {
      setBusy(false)
    }
  }

  const createdNextHint = status === 'done' && repeat !== 'none' && !dueDate
  const nextSpawnHint = createdNextHint ? '未设置截止日期，完成后不会生成下一次待办。' : ''

  return (
    <Modal
      open
      title={todo ? '编辑待办任务' : '新建待办任务'}
      description={
        todo
          ? '调整状态、优先级、截止时间、重复规则与子任务，保存后立即生效。'
          : '把待办任务拆成明确步骤，可关联到项目并设置重复规则。'
      }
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
          <button
            type="submit"
            form={titleId}
            className={cn(ui.btn, ui.btnPrimary)}
            disabled={busy}
          >
            {busy ? '保存中…' : todo ? '保存修改' : '创建待办任务'}
          </button>
        </>
      }
    >
      <form
        id={titleId}
        className={styles.form}
        onSubmit={(event) => void submit(event)}
        noValidate
      >
        {formError && (
          <p
            ref={formErrorRef}
            id={`${titleId}-form-error`}
            className={styles.formError}
            role="alert"
            tabIndex={-1}
          >
            {formError}
          </p>
        )}
        <label className={ui.field} htmlFor={`${titleId}-title`}>
          <span className={ui.label}>待办任务标题</span>
          <input
            id={`${titleId}-title`}
            className={cn(ui.input, errors.title && ui.inputError)}
            value={title}
            maxLength={80}
            data-autofocus
            placeholder="例如：确认会员积分兑换范围"
            onChange={(event) => setTitle(event.target.value)}
            aria-invalid={Boolean(errors.title)}
            aria-describedby={errors.title ? `${titleId}-title-error` : undefined}
          />
          {errors.title && (
            <span id={`${titleId}-title-error`} className={ui.error} role="alert">
              {errors.title}
            </span>
          )}
        </label>

        <div className={styles.formGrid}>
          <label className={ui.field} htmlFor={`${titleId}-status`}>
            <span className={ui.label}>状态</span>
            <select
              id={`${titleId}-status`}
              aria-label="状态"
              className={ui.select}
              value={status}
              onChange={(event) => setStatus(event.target.value as TodoItem['status'])}
            >
              {TODO_STATUSES.map((value) => (
                <option key={value} value={value}>
                  {TODO_STATUS_LABEL[value]}
                </option>
              ))}
            </select>
          </label>
          <label className={ui.field} htmlFor={`${titleId}-priority`}>
            <span className={ui.label}>优先级</span>
            <select
              id={`${titleId}-priority`}
              aria-label="优先级"
              className={ui.select}
              value={priority}
              onChange={(event) => setPriority(event.target.value as TodoItem['priority'])}
            >
              {TODO_PRIORITIES.map((value) => (
                <option key={value} value={value}>
                  {TODO_PRIORITY_LABEL[value]}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className={styles.formGrid}>
          <label className={ui.field} htmlFor={`${titleId}-due`}>
            <span className={ui.label}>截止日期</span>
            <input
              id={`${titleId}-due`}
              aria-label="截止日期"
              className={cn(ui.input, errors.due_date && ui.inputError)}
              type="date"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              aria-invalid={Boolean(errors.due_date)}
              aria-describedby={errors.due_date ? `${titleId}-due-error` : `${titleId}-due-hint`}
            />
            <span id={`${titleId}-due-hint`} className={ui.hint}>
              可留空；逾期未完成的任务会在列表和日历中标红。
            </span>
            {errors.due_date && (
              <span id={`${titleId}-due-error`} className={ui.error} role="alert">
                {errors.due_date}
              </span>
            )}
          </label>
          <label className={ui.field} htmlFor={`${titleId}-project`}>
            <span className={ui.label}>关联项目</span>
            <select
              id={`${titleId}-project`}
              aria-label="关联项目"
              className={cn(ui.select, errors.project_id && ui.inputError)}
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              aria-invalid={Boolean(errors.project_id)}
              aria-describedby={
                errors.project_id ? `${titleId}-project-error` : `${titleId}-project-hint`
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
              <span id={`${titleId}-project-error`} className={ui.error} role="alert">
                {errors.project_id}
              </span>
            ) : (
              <span id={`${titleId}-project-hint`} className={ui.hint}>
                关联后可在项目未完成计数中同步反映。
              </span>
            )}
          </label>
        </div>

        <label className={ui.field} htmlFor={`${titleId}-repeat`}>
          <span className={ui.label}>重复</span>
          <select
            id={`${titleId}-repeat`}
            aria-label="重复"
            className={ui.select}
            value={repeat}
            onChange={(event) => setRepeat(event.target.value as TodoItem['repeat'])}
          >
            {TODO_REPEATS.map((value) => (
              <option key={value} value={value}>
                {TODO_REPEAT_LABEL[value]}
              </option>
            ))}
          </select>
          <span className={ui.hint}>
            完成后按规则自动生成下一次待办（需要设置截止日期）；每月重复遇到月末会自动取当月最后一天。
          </span>
          {nextSpawnHint && <span className={ui.hint}>{nextSpawnHint}</span>}
        </label>

        <label className={ui.field} htmlFor={`${titleId}-notes`}>
          <span className={ui.label}>备注</span>
          <textarea
            id={`${titleId}-notes`}
            aria-label="备注"
            className={cn(ui.textarea, errors.notes && ui.inputError)}
            value={notes}
            maxLength={1000}
            placeholder="补充背景、完成标准或待确认信息。"
            onChange={(event) => setNotes(event.target.value)}
            aria-invalid={Boolean(errors.notes)}
            aria-describedby={errors.notes ? `${titleId}-notes-error` : undefined}
          />
          {errors.notes && (
            <span id={`${titleId}-notes-error`} className={ui.error} role="alert">
              {errors.notes}
            </span>
          )}
        </label>

        <div className={ui.field}>
          <span className={ui.label}>子任务</span>
          <div className={styles.subtaskEditList}>
            {subtasks.length === 0 && (
              <div className={styles.subtaskEmpty}>还没有子任务，可在下方添加。</div>
            )}
            {subtasks.map((item, index) => (
              <div key={`${index}-${item.title}`} className={styles.subtaskEditRow}>
                <label>
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={(event) => {
                      const checked = event.target.checked
                      setSubtasks((current) =>
                        current.map((entry, entryIndex) =>
                          entryIndex === index ? { ...entry, done: checked } : entry,
                        ),
                      )
                    }}
                  />
                  <span>{item.title}</span>
                </label>
                <button
                  type="button"
                  aria-label={`删除子任务 ${item.title}`}
                  title="删除子任务"
                  onClick={() =>
                    setSubtasks((current) =>
                      current.filter((_, entryIndex) => entryIndex !== index),
                    )
                  }
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <div className={styles.subtaskAddRow}>
            <input
              className={ui.input}
              value={subtaskDraft}
              maxLength={80}
              placeholder="添加子任务，按 Enter 保存"
              aria-label="添加子任务"
              aria-invalid={Boolean(errors.subtasks)}
              aria-describedby={errors.subtasks ? `${titleId}-subtasks-error` : undefined}
              onChange={(event) => setSubtaskDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  addSubtask()
                }
              }}
            />
            <button type="button" className={cn(ui.btn, ui.btnSm)} onClick={addSubtask}>
              添加
            </button>
          </div>
          {errors.subtasks ? (
            <span id={`${titleId}-subtasks-error`} className={ui.error} role="alert">
              {errors.subtasks}
            </span>
          ) : (
            <span className={ui.hint}>
              最多 20 条子任务，列表与看板会显示完成进度（
              {subtasks.filter((item) => item.done).length}/{subtasks.length}）。
            </span>
          )}
        </div>
      </form>
    </Modal>
  )
}
