import { useEffect, useState } from 'react'
import { kbApi, type KnowledgeBase } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { kbErrorText } from './knowledge_utils'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'

interface Props {
  open: boolean
  kb: Pick<KnowledgeBase, 'id' | 'name' | 'description'> | null
  onClose: () => void
  onSaved?: () => void
}

/** 编辑知识库信息：名称与描述，详情页与列表页共用同一实现。 */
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
      description="名称在同一账号内唯一，描述最多 200 字。"
      busy={busy}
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
            disabled={busy || name.trim() === ''}
            onClick={() => void save()}
          >
            {busy ? '保存中…' : '保存'}
          </button>
        </>
      }
    >
      <label className={ui.label} htmlFor="kb-edit-name">
        名称
      </label>
      <input
        id="kb-edit-name"
        className={ui.input}
        value={name}
        maxLength={200}
        onChange={(event) => setName(event.target.value)}
      />
      <label className={ui.label} htmlFor="kb-edit-desc">
        描述
      </label>
      <textarea
        id="kb-edit-desc"
        className={ui.textarea}
        value={description}
        maxLength={200}
        onChange={(event) => setDescription(event.target.value)}
      />
      {error && (
        <p className={styles.fieldError} role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}
