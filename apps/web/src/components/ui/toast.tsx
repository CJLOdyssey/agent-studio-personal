import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './icon'
import styles from './toast.module.css'
import { ICON_SIZE } from '../../lib/icon_size'

type ToastTone = 'success' | 'error' | 'info'

interface ToastItem {
  id: number
  message: string
  tone: ToastTone
}

interface ToastContextValue {
  toast: (message: string, tone?: ToastTone) => void
}

/** Per-tone dwell times from docs/component_spec.md: success/info 2.5s, error 5s. */
export const TOAST_DURATION_MS: Record<ToastTone, number> = {
  success: 2500,
  info: 2500,
  error: 5000,
}

/** At most three toasts stay on screen; the oldest is dropped first. */
export const TOAST_LIMIT = 3

const ToastContext = createContext<ToastContextValue | null>(null)

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast must be used inside ToastProvider')
  return ctx
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const nextId = useRef(1)

  const dismiss = useCallback((id: number) => {
    setItems((current) => current.filter((item) => item.id !== id))
  }, [])

  const toast = useCallback(
    (message: string, tone: ToastTone = 'success') => {
      const id = nextId.current++
      setItems((current) => [...current, { id, message, tone }].slice(-TOAST_LIMIT))
      window.setTimeout(() => dismiss(id), TOAST_DURATION_MS[tone])
    },
    [dismiss],
  )

  // Esc dismisses the newest toast, matching dialogs that already close on Esc.
  useEffect(() => {
    if (items.length === 0) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const newest = items[items.length - 1]
      if (newest) dismiss(newest.id)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dismiss, items])

  const value = useMemo(() => ({ toast }), [toast])

  return (
    <ToastContext.Provider value={value}>
      {children}
      {typeof document !== 'undefined' &&
        createPortal(
          <div className={styles.viewport} role="region" aria-label="通知提示">
            {items.map((item) => (
              <div
                key={item.id}
                className={`${styles.toast} ${styles[item.tone]}`}
                role={item.tone === 'error' ? 'alert' : 'status'}
              >
                <Icon
                  name={
                    item.tone === 'success' ? 'check' : item.tone === 'error' ? 'alert' : 'info'
                  }
                  size={ICON_SIZE.md}
                />
                <span className={styles.message}>{item.message}</span>
                <button
                  type="button"
                  className={styles.close}
                  aria-label="关闭提示"
                  onClick={() => dismiss(item.id)}
                >
                  <Icon name="x" size={ICON_SIZE.sm} />
                </button>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </ToastContext.Provider>
  )
}
