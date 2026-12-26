import type { KnowledgeBase } from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import { formatDateTime, formatRelativeTime } from '../../lib/format'
import styles from './knowledge.module.css'
import { KbCheck, KbMenu, type KbMenuItem } from './kb_controls'

export function initialOf(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? '知'
}

interface KbCardProps {
  kb: KnowledgeBase
  selecting: boolean
  selected: boolean
  menuItems: KbMenuItem[]
  onOpen: () => void
  onToggleSelect: () => void
}

/** 知识库卡片：整卡是打开入口；选中态右上角是勾选框，常态「更多」在页脚时间之后。 */
export function KbCard({
  kb,
  selecting,
  selected,
  menuItems,
  onOpen,
  onToggleSelect,
}: KbCardProps) {
  return (
    <article
      className={cn(
        styles.kbCardProto,
        selecting && styles.kbCardSelecting,
        selected && styles.kbCardSelected,
      )}
    >
      <button
        type="button"
        className={styles.kbCardHit}
        aria-label={selecting ? `选择知识库 ${kb.name}` : `打开知识库 ${kb.name}`}
        aria-pressed={selecting ? selected : undefined}
        onClick={selecting ? onToggleSelect : onOpen}
      />
      <div className={styles.kbCardBody}>
        <div className={styles.kbCardTop}>
          <span className={styles.kbCardAvatar} aria-hidden="true">
            {initialOf(kb.name)}
          </span>
          <span className={styles.kbCardName} title={kb.name}>
            {kb.name}
          </span>
          {selecting && (
            <span className={styles.kbCardTopRight}>
              <KbCheck
                checked={selected}
                label={`选择知识库 ${kb.name}`}
                onChange={onToggleSelect}
              />
            </span>
          )}
        </div>
        <p className={styles.kbCardIntro}>{kb.description?.trim() || '暂无描述'}</p>
        <div className={styles.kbCardFoot}>
          <span className={styles.kbCardApps} title="引用该知识库的智能体数量">
            <Icon name="agents" size={ICON_SIZE.sm} />
            应用 {kb.agent_count ?? 0}
          </span>
          <span className={styles.kbCardFootRight}>
            <span className={styles.kbCardTime} title={formatDateTime(kb.updated_at)}>
              <Icon name="clock" size={ICON_SIZE.sm} />
              {formatRelativeTime(kb.updated_at)}
            </span>
            {!selecting && (
              <KbMenu
                label={`更多操作 ${kb.name}`}
                items={menuItems}
                className={styles.kbCardMore}
                stopPropagation
              />
            )}
          </span>
        </div>
      </div>
    </article>
  )
}

interface FolderCardProps {
  name: string
  description: string | null | undefined
  updatedAt: string | null | undefined
  kbCount: number
  menuItems: KbMenuItem[]
  selecting: boolean
  onOpen: () => void
}

/** 文件夹卡片：与知识库卡片同栅格同结构，点开后右侧出现文件夹信息面板。 */
export function FolderCard({
  name,
  description,
  updatedAt,
  kbCount,
  menuItems,
  selecting,
  onOpen,
}: FolderCardProps) {
  return (
    <article
      className={cn(styles.kbCardProto, styles.folderCard, selecting && styles.kbCardSelecting)}
    >
      <button
        type="button"
        className={styles.kbCardHit}
        aria-label={`打开文件夹 ${name}`}
        onClick={onOpen}
      />
      <div className={styles.kbCardBody}>
        <div className={styles.kbCardTop}>
          <span className={styles.kbCardAvatar} aria-hidden="true">
            {initialOf(name)}
          </span>
          <span className={styles.kbCardName} title={name}>
            {name}
          </span>
        </div>
        <p className={styles.kbCardIntro}>{description?.trim() || '这是一个目录'}</p>
        <div className={styles.kbCardFoot}>
          <span className={styles.kbCardApps} title="文件夹内知识库数量">
            <Icon name="knowledge" size={ICON_SIZE.sm} />
            {kbCount} 个
          </span>
          <span className={styles.kbCardFootRight}>
            <span className={styles.kbCardTime} title={formatDateTime(updatedAt)}>
              <Icon name="clock" size={ICON_SIZE.sm} />
              {formatRelativeTime(updatedAt)}
            </span>
            {!selecting && (
              <KbMenu
                label={`更多操作 ${name}`}
                items={menuItems}
                className={styles.kbCardMore}
                stopPropagation
              />
            )}
          </span>
        </div>
      </div>
    </article>
  )
}
