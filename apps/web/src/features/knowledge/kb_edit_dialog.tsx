import { useEffect, useState } from 'react'
import { kbApi, type KnowledgeBase } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { kbErrorText } from './knowledge_utils'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'

function initialOf(value: string): string {
  const trimmed = value.trim()
  return trimmed ? Array.from(trimmed)[0]! : '知'
}

interface Props {
  open: boolean
  kb: Pick<KnowledgeBase, 'id' | 'name' | 'description'> | null
  onClose: () => void
  onSaved?: () => void
}

/** 编辑知识库信息：头像与名称、介绍；对齐基线原型 openEditKbInfoModal。 */
export function KbEditDialog({ open, kb, onClose, onSaved }: Props) {
  const { toast } = useToast()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setName(kb?.name ?? '')
    setDescription(kb?.description ?? '')
    setError(null)
    setBusy(false)
  }, [open, kb])

  const save = async () => {
    if (!kb) return
    setBusy(true)
    setError(null)
    try {
      await kbApi.update(kb.id, { name: name.trim(), description: description.trim() })
      toast('知识库信息已更新', 'success')
      onSaved?.()
      onClose()
    } catch (err) {
      setError(kbErrorText(err, '保存失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      title="编辑信息"
      busy={busy}
      onClose={busy ? () => undefined : onClose}
      size="sm"
      width={400}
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
            disabled={busy || name.trim() === ''}
            onClick={() => void save()}
          >
            {busy ? '保存中…' : '确认'}
          </button>
        </>
      }
    >
      <div className={styles.editField}>
        <label className={styles.editLabel} htmlFor="kb-edit-name">
          头像 &amp; 名称
        </label>
        <div className={styles.editNameRow}>
          <span className={styles.editAvatar} aria-hidden="true">
            {initialOf(name)}
          </span>
          <input
            id="kb-edit-name"
            className={ui.input}
            value={name}
            maxLength={30}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
      </div>
      <div className={styles.editField}>
        <label className={styles.editLabel} htmlFor="kb-edit-desc">
          介绍
        </label>
        <textarea
          id="kb-edit-desc"
          className={cn(ui.textarea, styles.editDesc)}
          value={description}
          maxLength={200}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      {error && (
        <p className={styles.fieldError} role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}
