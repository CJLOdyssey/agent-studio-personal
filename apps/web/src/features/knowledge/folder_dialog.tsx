import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { kbApi, type KBFolder } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { kbErrorText } from './knowledge_utils'
import styles from './knowledge.module.css'

interface Props {
  folder: KBFolder | null
  open: boolean
  onClose: () => void
  onSaved: () => void
}

/** 知识库文件夹：新建/编辑（名称 + 介绍）。 */
export function FolderDialog({ folder, open, onClose, onSaved }: Props) {
  const [name, setName] = useState(folder?.name ?? '')
  const [intro, setIntro] = useState(folder?.description ?? '')
  const [error, setError] = useState<string | null>(null)
  const mutation = useMutation({
    mutationFn: () =>
      folder
        ? kbApi.updateFolder(folder.id, { name: name.trim(), description: intro.trim() || null })
        : kbApi.createFolder({ name: name.trim(), description: intro.trim() || null }),
    onSuccess: () => onSaved(),
    onError: (err) => setError(kbErrorText(err, '保存失败，请稍后重试')),
  })
  if (!open) return null
  return (
    <Modal
      open
      title={folder ? '编辑文件夹' : '创建文件夹'}
      onClose={onClose}
      width={460}
      dividers={false}
      busy={mutation.isPending}
      footer={
        <>
          <button type="button" className={styles.btnDefault} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            disabled={mutation.isPending}
            onClick={() => {
              if (!name.trim()) {
                setError('请输入文件夹名称')
                return
              }
              setError(null)
              mutation.mutate()
            }}
          >
            确认
          </button>
        </>
      }
    >
      <div className={styles.field}>
        <input
          className={styles.input}
          data-autofocus
          value={name}
          placeholder="输入文件夹名称"
          aria-label="文件夹名称"
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      {folder && (
        <div className={styles.field}>
          <div className={styles.fieldLabel}>介绍</div>
          <textarea
            className={styles.textarea}
            value={intro}
            placeholder="请输入介绍（选填）"
            aria-label="文件夹介绍"
            onChange={(event) => setIntro(event.target.value)}
          />
        </div>
      )}
      {error && <p className={styles.delWarn}>{error}</p>}
    </Modal>
  )
}
