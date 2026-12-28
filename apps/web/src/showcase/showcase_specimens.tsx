import type { ReactNode } from 'react'
import { Icon, type IconName } from '../components/ui/icon'
import { ICON_SIZE } from '../lib/icon_size'
import { cn } from '../lib/cn'
import ui from '../components/ui/ui.module.css'
import modalStyles from '../components/ui/modal.module.css'
import notifyStyles from '../features/notifications/notifications_page.module.css'
import kbStyles from '../features/knowledge/knowledge.module.css'
import { KbCheck, KbMenu, KbSwitch } from '../features/knowledge/kb_controls'
import showcaseStyles from './showcase.module.css'

/* ------------------------------------------------------------------ */
/* 弹窗外壳：与 components/ui/modal.tsx 同结构、同 class 组合，不套 portal      */
/* ------------------------------------------------------------------ */

interface ModalShellProps {
  id?: string
  title: string
  description?: string
  size?: 'sm' | 'md' | 'lg'
  dividers?: boolean
  busy?: boolean
  footer?: ReactNode
  children?: ReactNode
}

export function ModalShell({
  id,
  title,
  description,
  size = 'md',
  dividers = true,
  busy = false,
  footer,
  children,
}: ModalShellProps) {
  return (
    <div
      id={id}
      className={cn(modalStyles.modal, size !== 'md' && modalStyles[size])}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <header className={cn(modalStyles.header, !dividers && modalStyles.headerNoRule)}>
        <div className={modalStyles.heading}>
          <h2 className={modalStyles.title}>{title}</h2>
          {description ? <p className={modalStyles.description}>{description}</p> : null}
        </div>
        <button
          type="button"
          className={cn(ui.btn, ui.btnGhost, ui.btnSm, modalStyles.close)}
          aria-label="关闭弹窗"
          disabled={busy}
        >
          <Icon name="x" size={ICON_SIZE.md} />
        </button>
      </header>
      <div className={modalStyles.body}>{children}</div>
      {footer ? (
        <footer className={cn(modalStyles.footer, !dividers && modalStyles.footerNoRule)}>
          {footer}
        </footer>
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 列表项：与 features/notifications/notifications_page.tsx 的条目同结构        */
/* ------------------------------------------------------------------ */

type NotifyTone = 'success' | 'info' | 'warning' | 'danger'

const NOTIFY_META: Record<NotifyTone, { label: string; icon: IconName; className?: string }> = {
  success: { label: '成功', icon: 'check', className: notifyStyles.toneSuccess },
  info: { label: '信息', icon: 'info', className: notifyStyles.toneInfo },
  warning: { label: '提醒', icon: 'alert', className: notifyStyles.toneWarning },
  danger: { label: '危险', icon: 'alert', className: notifyStyles.toneDanger },
}

interface NotificationRowProps {
  id: string
  tone?: NotifyTone
  title: string
  body: string
  time: string
  unread?: boolean
  deleted?: boolean
  disabled?: boolean
  pending?: boolean
}

export function NotificationRow({
  id,
  tone = 'info',
  title,
  body,
  time,
  unread = false,
  deleted = false,
  disabled = false,
  pending = false,
}: NotificationRowProps) {
  const meta = NOTIFY_META[tone]
  return (
    <ul className={showcaseStyles.list}>
      <li>
        <button
          type="button"
          id={id}
          className={cn(
            notifyStyles.item,
            unread && notifyStyles.itemUnread,
            deleted && notifyStyles.itemDeleted,
          )}
          disabled={disabled}
        >
          <span className={cn(notifyStyles.typeIcon, meta.className)} aria-hidden="true">
            <Icon name={meta.icon} size={ICON_SIZE.md} />
          </span>
          <span className={notifyStyles.itemMain}>
            <span className={notifyStyles.itemHead}>
              <span className={notifyStyles.itemTitle}>{title}</span>
              {unread ? <span className={notifyStyles.unreadDot} aria-hidden="true" /> : null}
              <span className={notifyStyles.typeLabel}>{meta.label}</span>
            </span>
            <span className={notifyStyles.itemBody}>{body}</span>
            <span className={notifyStyles.itemMeta}>
              <time>{time}</time>
              {deleted ? <span className={notifyStyles.deletedChip}>目标已删除</span> : null}
              {unread && pending ? <span>处理中…</span> : null}
            </span>
          </span>
          <span className={notifyStyles.chevron} aria-hidden="true" />
        </button>
      </li>
    </ul>
  )
}

/* ------------------------------------------------------------------ */
/* 表格行：与 knowledge/kb_documents_tab.tsx 的文件行同结构                    */
/* ------------------------------------------------------------------ */

type DocStatus = 'indexed' | 'pending' | 'failed' | 'disabled'

const DOC_STATUS_META: Record<DocStatus, { label: string; className?: string }> = {
  indexed: { label: '已索引', className: kbStyles.statusBadgeReady },
  pending: { label: '处理中', className: kbStyles.statusBadgePending },
  failed: { label: '解析失败', className: kbStyles.statusBadgeFailed },
  disabled: { label: '已停用', className: kbStyles.statusBadgeReady },
}

export interface DocRowSpec {
  id: string
  name: string
  mode: '分块存储' | '问答对提取'
  chunks: string
  created: string
  updated: string
  status: DocStatus
  enabled?: boolean
  checked?: boolean
  reindexing?: boolean
}

export function DocTableRow({
  doc,
  stateLabel,
  stateNote,
}: {
  doc: DocRowSpec
  stateLabel: string
  stateNote: string
}) {
  const status = DOC_STATUS_META[doc.status]
  const ready = doc.status === 'indexed'
  return (
    <tr id={doc.id} data-selected={doc.checked ? 'true' : undefined}>
      <td className={showcaseStyles.stateCol}>
        <span className={showcaseStyles.rowState}>
          {stateLabel}
          <span className={showcaseStyles.rowStateNote}>{stateNote}</span>
        </span>
      </td>
      <td className={kbStyles.docCheck}>
        <KbCheck
          checked={Boolean(doc.checked)}
          label={`选择文件 ${doc.name}`}
          onChange={() => undefined}
        />
      </td>
      <td>
        <div className={kbStyles.docNameCell}>
          <span className={kbStyles.docIcon} aria-hidden="true">
            <Icon name="file" size={ICON_SIZE.md} />
          </span>
          <button type="button" className={kbStyles.docNameBtn} title={doc.name}>
            {doc.name}
          </button>
        </div>
      </td>
      <td>{doc.mode}</td>
      <td>{doc.chunks}</td>
      <td>
        <div className={kbStyles.docTime}>
          <span>{doc.created}</span>
          <span>{doc.updated}</span>
        </div>
      </td>
      <td>
        <span className={cn(kbStyles.statusBadge, status.className)}>
          <i className={kbStyles.statusBadgeDot} aria-hidden="true" />
          {status.label}
        </span>
      </td>
      <td>
        <KbSwitch
          checked={doc.enabled !== false}
          label={`${doc.enabled === false ? '启用' : '停用'}文件 ${doc.name}`}
          disabled={!ready || Boolean(doc.reindexing)}
          onChange={() => undefined}
        />
      </td>
      <td className={kbStyles.docMore}>
        <KbMenu
          label={`文件操作 ${doc.name}`}
          items={[
            { key: 'rename', label: '重命名', onSelect: () => undefined },
            { key: 'export', label: '导出分块', onSelect: () => undefined },
          ]}
          stopPropagation
        />
      </td>
    </tr>
  )
}
