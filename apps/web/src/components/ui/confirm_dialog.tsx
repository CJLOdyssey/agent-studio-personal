import { useState, type ReactNode } from 'react'
import { errorMessage } from '../../lib/errors'
import { Modal } from './modal'
import { cn } from '../../lib/cn'
import styles from './ui.module.css'

interface ConfirmDialogProps {
  open: boolean
  title: string
  children: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  onConfirm: () => Promise<void> | void
  onClose: () => void
}

export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleClose = () => {
    if (busy) return
    setError(null)
    onClose()
  }

  const handleConfirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
      setBusy(false)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      title={title}
      onClose={handleClose}
      size="sm"
      busy={busy}
      footer={
        <>
          <button
            type="button"
            className={cn(styles.btn, styles.btnGhost)}
            onClick={handleClose}
            disabled={busy}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={cn(styles.btn, danger ? styles.btnDanger : styles.btnPrimary)}
            onClick={() => void handleConfirm()}
            disabled={busy}
          >
            {busy && <span className={styles.spinner} aria-hidden="true" />}
            {busy ? '处理中…' : confirmLabel}
          </button>
        </>
      }
    >
      <div className="confirm-content">
        <div>{children}</div>
        {error && (
          <p className={styles.formError} role="alert" style={{ marginTop: 'var(--as-space-12)' }}>
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
