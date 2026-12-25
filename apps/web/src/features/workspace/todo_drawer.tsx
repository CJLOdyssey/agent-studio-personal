import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import type { Project, TodoItem } from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { cn } from '../../lib/cn'
import { formatDateTime } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import styles from './workspace.module.css'
import {
  TODO_PRIORITY_LABEL,
  TODO_REPEAT_LABEL,
  TODO_STATUS_LABEL,
  dueMeta,
  shortDateLabel,
} from './workspace_utils'
import { ICON_SIZE } from '../../lib/icon_size'

interface TodoDrawerProps {
  todo: TodoItem
  project: Project | undefined
  today: string
  busy: boolean
  onClose: () => void
  onEdit: () => void
  onDelete: () => void
  onComplete: () => void
  onReopen: () => void
  onSetDoing: () => void
  onToggleSubtask: (index: number, done: boolean) => Promise<boolean>
}

export function TodoDrawer({
  todo,
  project,
  today,
  busy,
  onClose,
  onEdit,
  onDelete,
  onComplete,
  onReopen,
  onSetDoing,
  onToggleSubtask,
}: TodoDrawerProps) {
  const titleId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const busyRef = useRef(busy)
  busyRef.current = busy
  const [localSubtasks, setLocalSubtasks] = useState(() => todo.subtasks ?? [])

  useEffect(() => {
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const timer = window.setTimeout(() => rootRef.current?.focus(), 0)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!busyRef.current) {
          event.preventDefault()
          onCloseRef.current()
        }
        return
      }
      if (event.key !== 'Tab') return
      const root = rootRef.current
      if (!root) return
      const focusable = Array.from(
        root.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      )
      if (focusable.length === 0) {
        event.preventDefault()
        root.focus()
        return
      }
      const first = focusable[0]!
      const last = focusable.at(-1)!
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
      previousFocus.current?.focus?.()
    }
  }, [])

  useEffect(() => {
    setLocalSubtasks(todo.subtasks ?? [])
  }, [todo.id, todo.version, todo.subtasks])

  const due = dueMeta(todo, today)
  const subtasks = localSubtasks
  const completedSubs = subtasks.filter((item) => item.done).length

  return createPortal(
    <div
      className={styles.drawerOverlay}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <aside
        ref={rootRef}
        className={styles.drawer}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className={styles.drawerHead}>
          <div className={styles.drawerHeadMain}>
            <div className={styles.drawerKicker}>
              待办任务详情 · {TODO_STATUS_LABEL[todo.status]}
            </div>
            <h2 id={titleId} className={styles.drawerTitle}>
              {todo.title}
            </h2>
          </div>
          <button
            type="button"
            className={cn(ui.btn, ui.btnGhost, ui.btnSm)}
            aria-label="关闭待办任务详情"
            onClick={onClose}
            disabled={busy}
          >
            <Icon name="x" size={ICON_SIZE.md} />
          </button>
        </header>
        <div className={styles.drawerBody}>
          <div className={styles.drawerMetaGrid}>
            <div className={styles.drawerMeta}>
              <span>状态</span>
              <b>{TODO_STATUS_LABEL[todo.status]}</b>
            </div>
            <div className={styles.drawerMeta}>
              <span>优先级</span>
              <b>{TODO_PRIORITY_LABEL[todo.priority]}</b>
            </div>
            <div className={styles.drawerMeta}>
              <span>截止日期</span>
              <b className={due.tone ? styles[`due_${due.tone}`] : undefined}>
                {todo.due_date ? `${shortDateLabel(todo.due_date)} · ${due.text}` : '未设置'}
              </b>
            </div>
            <div className={styles.drawerMeta}>
              <span>所属项目</span>
              <b>{project ? project.name : '未归属项目'}</b>
            </div>
            <div className={styles.drawerMeta}>
              <span>重复规则</span>
              <b>{TODO_REPEAT_LABEL[todo.repeat]}</b>
            </div>
            <div className={styles.drawerMeta}>
              <span>创建于</span>
              <b>{formatDateTime(todo.created_at)}</b>
            </div>
          </div>

          <section className={styles.drawerBlock}>
            <h3>备注</h3>
            <p className={styles.drawerNote}>{todo.notes || '暂无备注'}</p>
          </section>

          <section className={styles.drawerBlock}>
            <h3>
              子任务 · {completedSubs} / {subtasks.length}
            </h3>
            {subtasks.length === 0 ? (
              <p className={styles.drawerEmpty}>还没有子任务，可在编辑待办任务中添加。</p>
            ) : (
              subtasks.map((item, index) => (
                <label
                  key={item.id ?? `${index}-${item.title}`}
                  className={cn(styles.drawerSubtask, item.done && styles.drawerSubtaskDone)}
                >
                  <input
                    type="checkbox"
                    checked={item.done}
                    disabled={busy}
                    onChange={(event) => {
                      const checked = event.target.checked
                      setLocalSubtasks((current) =>
                        current.map((entry, entryIndex) =>
                          entryIndex === index ? { ...entry, done: checked } : entry,
                        ),
                      )
                      void onToggleSubtask(index, checked).then((ok) => {
                        if (!ok) setLocalSubtasks(todo.subtasks ?? [])
                      })
                    }}
                  />
                  <span>{item.title}</span>
                </label>
              ))
            )}
          </section>

          <section className={styles.drawerBlock}>
            <h3>关联内容</h3>
            {todo.linked_conversation_id ? (
              <Link
                to={`/chat/${encodeURIComponent(todo.linked_conversation_id)}`}
                className={styles.drawerLink}
                onClick={onClose}
              >
                <span>关联对话</span>
                <span>打开 →</span>
              </Link>
            ) : (
              <p className={styles.drawerEmpty}>还没有关联对话。</p>
            )}
            {todo.repeat !== 'none' && (
              <p className={styles.drawerHint}>
                完成重复待办任务后，会自动生成下一次待办（需先设置截止日期）。
              </p>
            )}
          </section>
        </div>
        <footer className={styles.drawerFoot}>
          <button
            type="button"
            className={cn(ui.btn, ui.btnGhost, ui.btnSm, styles.dangerBtn)}
            onClick={onDelete}
            disabled={busy}
          >
            删除待办任务
          </button>
          <button type="button" className={cn(ui.btn, ui.btnSm)} onClick={onEdit} disabled={busy}>
            编辑待办任务
          </button>
          {todo.status === 'todo' && (
            <button
              type="button"
              className={cn(ui.btn, ui.btnSm)}
              onClick={onSetDoing}
              disabled={busy}
            >
              开始处理
            </button>
          )}
          {todo.status === 'done' ? (
            <button
              type="button"
              className={cn(ui.btn, ui.btnSm, ui.btnPrimary)}
              onClick={onReopen}
              disabled={busy}
            >
              恢复为待处理
            </button>
          ) : (
            <button
              type="button"
              className={cn(ui.btn, ui.btnSm, ui.btnPrimary)}
              onClick={onComplete}
              disabled={busy}
            >
              标记完成
            </button>
          )}
        </footer>
      </aside>
    </div>,
    document.body,
  )
}
