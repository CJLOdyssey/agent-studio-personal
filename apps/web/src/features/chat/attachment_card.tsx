import { Icon } from '../../components/ui/icon'
import { ICON_SIZE } from '../../lib/icon_size'
import { formatBytes } from '../../lib/format'
import { cn } from '../../lib/cn'
import type { AttachmentItem } from './attachments'
import { fileBadgeLabel, fileCategory } from './composer_utils'
import styles from './chat_page.module.css'

interface AttachmentCardProps {
  item: AttachmentItem
  onRetry: (localId: string) => void
  onRemove: (localId: string) => void
  /** 流式输出期间禁止移除，避免改变正在生成的消息附件集合。 */
  disabled?: boolean
}

/**
 * 附件轨道中的单张卡片。
 * 上传进度没有后端回调，因此只展示不确定进度条与「上传中」，不伪造百分比。
 */
export function AttachmentCard({ item, onRetry, onRemove, disabled }: AttachmentCardProps) {
  const isError = item.status === 'error'
  const isUploading = item.status === 'uploading'
  const badge = fileBadgeLabel(item.name)
  const category = fileCategory(item.name)

  return (
    <li
      className={cn(styles.attCard, isError && styles.attCardError)}
      data-status={item.status}
      aria-label={`附件 ${item.name}`}
    >
      <span className={cn(styles.attBadge, styles[`attBadge_${category}`])} aria-hidden="true">
        {badge}
      </span>

      <span className={styles.attBody}>
        <span className={styles.attName} title={item.name}>
          {item.name}
        </span>

        {isError ? (
          <button
            type="button"
            className={styles.attRetry}
            title={item.error ? `上传失败：${item.error}，点击重试` : '点击重试上传'}
            onClick={() => onRetry(item.localId)}
          >
            上传失败 · 点此重试
          </button>
        ) : isUploading ? (
          <span className={styles.attSub}>上传中 · {formatBytes(item.size)}</span>
        ) : (
          <span className={styles.attSub}>
            {badge} · {formatBytes(item.size)} · 已上传
          </span>
        )}
      </span>

      <button
        type="button"
        className={styles.attRemove}
        aria-label={`移除附件 ${item.name}`}
        title="移除附件"
        onClick={() => onRemove(item.localId)}
        disabled={disabled}
      >
        <Icon name="x" size={ICON_SIZE.sm} />
      </button>

      {isUploading && (
        <span className={styles.attProgress} aria-hidden="true">
          <span className={styles.attProgressBar} />
        </span>
      )}
    </li>
  )
}
