import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icon'
import { cn } from '../../lib/cn'
import styles from './ui.module.css'
import modalStyles from './modal.module.css'
import { ICON_SIZE } from '../../lib/icon_size'

interface ModalProps {
  open: boolean
  title: string
  description?: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  size?: 'sm' | 'md' | 'lg'
  /** 精确宽度（px）。原型对同类弹窗有固定宽度时用它覆盖档位默认值。 */
  width?: number
  busy?: boolean
  /** 是否显示头/脚分隔线。原型对无分组需求的弹窗要求不画线时传 false。 */
  dividers?: boolean
  /** 窄屏形态：默认底部抽屉 sheet；需要与原型一致的居中弹窗时传 dialog。 */
  mobileStyle?: 'sheet' | 'dialog'
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function Modal({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  size = 'md',
  width,
  busy = false,
  dividers = true,
  mobileStyle = 'sheet',
}: ModalProps) {
  const titleId = useId()
  const descId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const busyRef = useRef(busy)
  onCloseRef.current = onClose
  busyRef.current = busy

  useEffect(() => {
    if (!open) return
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const focusTimer = window.setTimeout(() => {
      const root = dialogRef.current
      if (!root) return
      const preferred = root.querySelector<HTMLElement>('[data-autofocus]')
      const focusables = root.querySelectorAll<HTMLElement>(FOCUSABLE)
      ;(preferred ?? focusables[0] ?? root).focus()
    }, 0)

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!busyRef.current) {
          event.preventDefault()
          onCloseRef.current()
        }
        return
      }
      if (event.key !== 'Tab') return
      const root = dialogRef.current
      if (!root) return
      const focusable = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => !el.hasAttribute('disabled') && el.tabIndex !== -1,
      )
      if (focusable.length === 0) {
        event.preventDefault()
        root.focus()
        return
      }
      const first = focusable[0]!
      const last = focusable.at(-1)!
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.clearTimeout(focusTimer)
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
      previousFocus.current?.focus?.()
    }
  }, [open])

  if (!open) return null

  return createPortal(
    <div
      className={cn(modalStyles.overlay, mobileStyle === 'dialog' && modalStyles.overlayDialog)}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className={cn(
          modalStyles.modal,
          modalStyles[size],
          mobileStyle === 'dialog' && modalStyles.dialog,
        )}
        style={width ? { width } : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
      >
        <header
          className={cn(modalStyles.header, !dividers && modalStyles.headerNoRule)}
          data-dividers={dividers ? 'true' : 'false'}
        >
          <div className={modalStyles.heading}>
            <h2 id={titleId} className={modalStyles.title}>
              {title}
            </h2>
            {description && (
              <p id={descId} className={modalStyles.description}>
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            className={cn(styles.btn, styles.btnGhost, styles.btnSm, modalStyles.close)}
            aria-label="关闭弹窗"
            onClick={onClose}
            disabled={busy}
          >
            <Icon name="x" size={ICON_SIZE.md} />
          </button>
        </header>
        <div className={modalStyles.body}>{children}</div>
        {footer && (
          <footer className={cn(modalStyles.footer, !dividers && modalStyles.footerNoRule)}>
            {footer}
          </footer>
        )}
      </div>
    </div>,
    document.body,
  )
}
