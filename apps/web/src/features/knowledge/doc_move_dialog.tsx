import { useEffect, useMemo, useState } from 'react'
import { kbApi, type KbDocument, type KnowledgeBase } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { SkeletonList } from '../../components/ui/skeleton'
import { cn } from '../../lib/cn'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { moveDocument, type MovedDocument } from './doc_move_api'

interface Props {
  open: boolean
  document: Pick<KbDocument, 'id' | 'name' | 'kb_id' | 'source_type'> | null
  onClose: () => void
  onMoved: (doc: MovedDocument) => Promise<void> | void
}

/** 移动文件到另一个知识库：单选目标库，跨索引模型时提示将重建分段。 */
export function DocMoveDialog({ open, document, onClose, onMoved }: Props) {
  const [items, setItems] = useState<KnowledgeBase[]>([])
  const [loading, setLoading] = useState(false)
  const [target, setTarget] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setTarget('')
    setError('')
    setBusy(false)
    let cancelled = false
    setLoading(true)
    void kbApi
      .list({ limit: 100 })
      .then((response) => {
        if (!cancelled) setItems(response.items)
      })
      .catch(() => {
        if (!cancelled) setError('知识库列表加载失败，请关闭后重试')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  const sourceModel = useMemo(
    () => items.find((item) => item.id === document?.kb_id)?.embedding_model_id ?? null,
    [items, document?.kb_id],
  )

  const candidates = useMemo(
    () => items.filter((item) => item.id !== document?.kb_id && item.status === 'ready'),
    [items, document?.kb_id],
  )

  const targetItem = candidates.find((item) => item.id === target) ?? null
  const willRebuild =
    targetItem !== null && sourceModel !== null && targetItem.embedding_model_id !== sourceModel
  const reuploadRequired = willRebuild && document?.source_type !== 'upload'

  const submit = async () => {
    if (!document || !target) return
    setBusy(true)
    setError('')
    try {
      const moved = await moveDocument(document.id, { target_kb_id: target })
      await onMoved(moved)
      onClose()
    } catch (err) {
      const code = (err as { code?: string }).code
      setError(
        code === 'DOCUMENT_NAME_CONFLICT'
          ? '目标知识库已有同名文件，请先改名再移动'
          : code === 'DOCUMENT_MOVE_REQUIRES_REUPLOAD'
            ? '目标知识库索引模型不同，该文件需重新导入'
            : err instanceof Error
              ? err.message
              : '移动失败，请稍后重试',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      title="移动"
      width={560}
      dividers={false}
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
            disabled={busy || loading || !target || reuploadRequired}
            onClick={() => void submit()}
          >
            {busy ? '移动中…' : '确认'}
          </button>
        </>
      }
    >
      <div className={styles.folderPickList} role="radiogroup" aria-label="目标知识库">
        {candidates.map((item) => (
          <label
            key={item.id}
            className={cn(styles.folderPickItem, target === item.id && styles.folderPickOn)}
          >
            <input
              type="radio"
              name="doc-move-target"
              value={item.id}
              checked={target === item.id}
              onChange={() => setTarget(item.id)}
            />
            <span>{item.name}</span>
          </label>
        ))}
        {loading && <SkeletonList label="正在加载可移动的知识库" rows={2} />}
        {!loading && candidates.length === 0 && (
          <span className={styles.folderPickHint}>没有其他可用知识库，请先新建一个</span>
        )}
      </div>
      {willRebuild && (
        <p className={styles.folderPickHint}>
          {reuploadRequired
            ? '目标知识库索引模型不同，该类型文件无法自动重建，需重新导入'
            : '目标知识库索引模型不同，移动后将从原文件重建分块'}
        </p>
      )}
      {error && (
        <p className={styles.folderPickHint} role="alert">
          {error}
        </p>
      )}
    </Modal>
  )
}
