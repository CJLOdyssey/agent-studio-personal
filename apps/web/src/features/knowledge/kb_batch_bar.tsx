import { createPortal } from 'react-dom'

import { cn } from '../../lib/cn'
import { formatNumber } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { KbCheck } from './kb_controls'

interface Props {
  visibleCount: number
  selectedCount: number
  allSelected: boolean
  onToggleAll: (next: boolean) => void
  onMove: () => void
  onDelete: () => void
}

/** 批量管理底部悬浮条：全选、计数与移动/删除动作。 */
export function KbBatchBar({
  visibleCount,
  selectedCount,
  allSelected,
  onToggleAll,
  onMove,
  onDelete,
}: Props) {
  const empty = selectedCount === 0
  /* 知识库页内容区是 @container 查询容器，会成为固定定位的包含块；
     悬浮条必须挂到 body，否则会被困在内容区里。 */
  return createPortal(
    <div className={styles.batchBar} role="region" aria-label="批量管理操作栏">
      <label className={styles.batchAll}>
        <KbCheck
          checked={allSelected}
          label="全选筛选项"
          onChange={() => onToggleAll(!allSelected)}
        />
        <span>全选筛选项</span>
      </label>
      <span className={styles.batchCount}>
        已选 <b>{formatNumber(selectedCount)}</b> 项
      </span>
      <div className={styles.batchActions}>
        <button
          type="button"
          className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
          disabled={empty}
          onClick={onMove}
        >
          移动到
        </button>
        <button
          type="button"
          className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
          disabled={empty || visibleCount === 0}
          onClick={onDelete}
        >
          批量删除
        </button>
      </div>
    </div>,
    document.body,
  )
}
