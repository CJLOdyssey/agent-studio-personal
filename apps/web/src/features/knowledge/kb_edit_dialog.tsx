import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { kbApi, type KnowledgeBase } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { Icon } from '../../components/ui/icon'
import { ICON_SIZE } from '../../lib/icon_size'
import { kbErrorText, kbFieldError } from './knowledge_utils'
import styles from './knowledge.module.css'

interface Props {
  kb: KnowledgeBase | null
  onClose: () => void
  onSaved: (kb: KnowledgeBase) => void
}

/** 编辑知识库信息：仅名称与介绍（与定稿原型一致）。 */
export function KbEditDialog({ kb, onClose, onSaved }: Props) {
  const [name, setName] = useState(kb?.name ?? '')
  const [description, setDescription] = useState(kb?.description ?? '')
  const [error, setError] = useState<string | null>(null)
  const mutation = useMutation({
    mutationFn: () => kbApi.update(kb!.id, { name: name.trim(), description: description.trim() }),
    onSuccess: (updated) => onSaved(updated as KnowledgeBase),
    onError: (err) =>
      setError(kbFieldError(err, 'name') ?? kbErrorText(err, '保存失败，请稍后重试')),
  })
  if (!kb) return null
  return (
    <Modal
      open
      title="编辑信息"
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
                setError('请输入知识库名称')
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
        <div className={styles.fieldLabel}>头像 &amp; 名称</div>
        <div className={styles.nameRow}>
          <span className={styles.avatarBtn}>
            <Icon name="book-open" size={ICON_SIZE.lg} />
          </span>
          <input
            className={styles.input}
            data-autofocus
            value={name}
            placeholder="给知识库取一个名字"
            aria-label="知识库名称"
            onChange={(event) => setName(event.target.value)}
          />
        </div>
      </div>
      <div className={styles.field}>
        <div className={styles.fieldLabel}>介绍</div>
        <textarea
          className={styles.textarea}
          value={description}
          placeholder="请输入介绍（选填）"
          aria-label="知识库介绍"
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      {error && <p className={styles.delWarn}>{error}</p>}
    </Modal>
  )
}
