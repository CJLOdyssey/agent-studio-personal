import { useMemo, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { kbApi, type KBFolder, type KnowledgeBase } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { Icon } from '../../components/ui/icon'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import { kbErrorText } from './knowledge_utils'
import styles from './knowledge.module.css'

interface Props {
  targets: KnowledgeBase[]
  folders: KBFolder[]
  onClose: () => void
  onMoved: () => void
}

/** 移动知识库 / 批量移动知识库。 */
export function KbMoveDialog({ targets, folders, onClose, onMoved }: Props) {
  const single = targets.length === 1 ? targets[0] : null
  const [sel, setSel] = useState<string>(single?.folder_id ?? '')
  const [error, setError] = useState<string | null>(null)
  const title = useMemo(
    () => (targets.length > 1 ? `移动知识库（${targets.length}）` : '移动知识库'),
    [targets.length],
  )
  const mutation = useMutation({
    mutationFn: async (folderId: string) => {
      for (const kb of targets) await kbApi.update(kb.id, { folder_id: folderId || null })
    },
    onSuccess: () => onMoved(),
    onError: (err) => setError(kbErrorText(err, '移动失败，请稍后重试')),
  })
  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      width={460}
      dividers={false}
      busy={mutation.isPending}
      footer={
        <>
          <button
            type="button"
            className={styles.btnDefault}
            disabled={mutation.isPending}
            onClick={() => mutation.mutate('')}
          >
            移动到根目录
          </button>
          <span style={{ flex: 1 }} />
          <button type="button" className={styles.btnDefault} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            disabled={mutation.isPending}
            onClick={() => mutation.mutate(sel)}
          >
            确认
          </button>
        </>
      }
    >
      <div>
        <div className={styles.moveHint}>移动后，所选知识库将继承新文件夹的权限设置。</div>
        <div className={styles.moveTree}>
          <button
            type="button"
            className={cn(styles.moveRow, sel === '' && styles.sel)}
            onClick={() => setSel('')}
          >
            <span className={styles.moveMain}>
              <Icon name="folder" size={ICON_SIZE.md} />
              <span>根目录</span>
            </span>
          </button>
          {folders.map((folder) => (
            <button
              key={folder.id}
              type="button"
              className={cn(styles.moveRow, sel === folder.id && styles.sel)}
              onClick={() => setSel(folder.id)}
            >
              <span className={styles.moveMain}>
                <Icon name="folder" size={ICON_SIZE.md} />
                <span>{folder.name}</span>
              </span>
            </button>
          ))}
        </div>
        {error && <p className={styles.delWarn}>{error}</p>}
      </div>
    </Modal>
  )
}
