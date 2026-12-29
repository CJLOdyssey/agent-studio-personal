import type { KBFolder, KnowledgeBase } from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import { relTime } from './knowledge_utils'
import styles from './knowledge.module.css'
import { KbCheck, KbMenu, type KbMenuItem } from './kb_controls'

interface KbCardProps {
  kb: KnowledgeBase
  selecting: boolean
  selected: boolean
  menuItems: KbMenuItem[]
  onOpen: () => void
  onToggleSelect: () => void
}

/** 知识库卡片：3 列网格，右上「数据集」角标，页脚为资料数与相对时间。 */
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
      className={cn(styles.card, selected && styles.selected)}
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          if (selecting) onToggleSelect()
          else onOpen()
        }
      }}
    >
      <span className={styles.typeTag}>
        <Icon name="book-open" size={ICON_SIZE.xs} />
        <span>数据集</span>
      </span>
      <div className={styles.cardHead}>
        {selecting && (
          <KbCheck checked={selected} label={`选择知识库 ${kb.name}`} onChange={onToggleSelect} />
        )}
        <span className={styles.avatar} aria-hidden="true">
          <Icon name="book-open" size={ICON_SIZE.md} />
        </span>
        <span className={styles.kbName} title={kb.name}>
          {kb.name}
        </span>
      </div>
      <p className={styles.kbIntro}>{kb.description?.trim() || '暂无介绍'}</p>
      <div className={styles.kbFoot}>
        <div className={styles.kbFootLeft}>
          <span className={styles.miniUser} title="资料数量">
            <Icon name="file-text" size={ICON_SIZE.xs} />
            <span>{kb.document_count ?? 0} 份资料</span>
          </span>
        </div>
        <div className={styles.kbFootRight}>
          <span className={styles.kbTime} title={kb.updated_at}>
            <Icon name="clock" size={ICON_SIZE.xs} />
            <span>{relTime(kb.updated_at)}</span>
          </span>
          {!selecting && (
            <KbMenu
              label={`更多操作 ${kb.name}`}
              items={menuItems}
              className={styles.kbMore}
              stopPropagation
            />
          )}
        </div>
      </div>
    </article>
  )
}

interface FolderCardProps {
  folder: KBFolder
  kbCount: number
  menuItems: KbMenuItem[]
  selecting: boolean
  onOpen: () => void
}

export function FolderCard({ folder, kbCount, menuItems, selecting, onOpen }: FolderCardProps) {
  return (
    <article
      className={styles.card}
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onOpen()
        }
      }}
    >
      <span className={styles.typeTag}>
        <Icon name="folder" size={ICON_SIZE.xs} />
        <span>文件夹</span>
      </span>
      <div className={styles.cardHead}>
        <span className={cn(styles.avatar, styles.folder)} aria-hidden="true">
          <Icon name="folder" size={ICON_SIZE.md} />
        </span>
        <span className={styles.kbName} title={folder.name}>
          {folder.name}
        </span>
      </div>
      <p className={styles.kbIntro}>{folder.description?.trim() || '暂无介绍'}</p>
      <div className={styles.kbFoot}>
        <div className={styles.kbFootLeft}>
          <span className={styles.miniUser}>
            <Icon name="folder" size={ICON_SIZE.xs} />
            <span>{kbCount} 个知识库</span>
          </span>
        </div>
        <div className={styles.kbFootRight}>
          <span className={styles.kbTime}>
            <Icon name="clock" size={ICON_SIZE.xs} />
            <span>{relTime(folder.created_at)}</span>
          </span>
          {!selecting && (
            <KbMenu
              label={`更多操作 ${folder.name}`}
              items={menuItems}
              className={styles.kbMore}
              stopPropagation
            />
          )}
        </div>
      </div>
    </article>
  )
}
