import { useEffect, useState } from 'react'
import type { KBFolder, KnowledgeBase } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { SkeletonList } from '../../components/ui/skeleton'
import { cn } from '../../lib/cn'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'

interface Props {
  open: boolean
  kb: Pick<KnowledgeBase, 'id' | 'name' | 'folder_id'> | null
  folders: KBFolder[]
  foldersLoading: boolean
  onClose: () => void
  onSubmit: (folderId: string | null) => Promise<void> | void
}

/** 移动知识库到文件夹：根目录与自定义文件夹单选。 */
export function KbMoveDialog({ open, kb, folders, foldersLoading, onClose, onSubmit }: Props) {
  const [target, setTarget] = useState<string>('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setTarget(kb?.folder_id ?? '')
    setBusy(false)
  }, [open, kb])

  const submit = async () => {
    setBusy(true)
    try {
      await onSubmit(target === '' ? null : target)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      title="移动"
      width={560}
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button
            type="button"
            className={cn(ui.btn, ui.btnOutline)}
            disabled={busy}
            onClick={onClose}
          >
            取消
          </button>
          <button
            type="button"
            className={cn(ui.btn, ui.btnPrimary)}
            disabled={busy || foldersLoading}
            onClick={() => void submit()}
          >
            {busy ? '移动中…' : '确认'}
          </button>
        </>
      }
    >
      <div className={styles.folderPickList} role="radiogroup" aria-label="目标文件夹">
        <label className={cn(styles.folderPickItem, target === '' && styles.folderPickOn)}>
          <input
            type="radio"
            name="kb-move-target"
            value=""
            checked={target === ''}
            onChange={() => setTarget('')}
          />
          <span>根目录</span>
        </label>
        {folders.map((folder) => (
          <label
            key={folder.id}
            className={cn(styles.folderPickItem, target === folder.id && styles.folderPickOn)}
          >
            <input
              type="radio"
              name="kb-move-target"
              value={folder.id}
              checked={target === folder.id}
              onChange={() => setTarget(folder.id)}
            />
            <span>{folder.name}</span>
          </label>
        ))}
        {foldersLoading && <SkeletonList label="正在加载可移动的文件夹" rows={2} />}
        {!foldersLoading && folders.length === 0 && (
          <span className={styles.folderPickHint}>
            还没有可移动的文件夹，知识库暂时只能放在根目录
          </span>
        )}
      </div>
    </Modal>
  )
}
