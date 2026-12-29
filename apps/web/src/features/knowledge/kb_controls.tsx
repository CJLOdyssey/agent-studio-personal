import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FloatingPanel } from '../../components/ui/floating_panel'
import { Icon } from '../../components/ui/icon'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import styles from './knowledge.module.css'

export interface KbMenuItem {
  key: string
  label: string
  sub?: string
  icon?: ReactNode
  danger?: boolean
  disabled?: boolean
  onSelect: () => void
}

interface MenuProps {
  label: string
  items: KbMenuItem[]
  align?: 'start' | 'end'
  className?: string
  wide?: boolean
  stopPropagation?: boolean
  trigger?: ReactNode
  triggerClassName?: string
}

/** 菜单触发器；面板走 FloatingPanel，避免被滚动容器裁切。 */
export function KbMenu({
  label,
  items,
  align = 'end',
  className,
  wide,
  stopPropagation,
  trigger,
  triggerClassName,
}: MenuProps) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (anchorRef.current?.contains(target)) return
      if (panelRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [open])

  return (
    <span
      className={styles.menuWrap}
      onClick={stopPropagation ? (event) => event.stopPropagation() : undefined}
    >
      <button
        type="button"
        ref={anchorRef}
        className={cn(triggerClassName, className)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={trigger ? undefined : label}
        title={label}
        onClick={(event) => {
          if (stopPropagation) event.stopPropagation()
          setOpen((value) => !value)
        }}
      >
        {trigger ?? <Icon name="more" size={ICON_SIZE.md} />}
      </button>
      <FloatingPanel
        open={open}
        anchorRef={anchorRef}
        panelRef={panelRef}
        className={cn(styles.menuPanel, wide && styles.menuPanelWide)}
        align={align}
        gap={4}
        label={label}
        onClose={() => setOpen(false)}
      >
        {items.map((item) =>
          item.key.startsWith('divider') ? (
            <span key={item.key} className={styles.menuDivider} aria-hidden="true" />
          ) : (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              className={cn(styles.menuItem, item.danger && styles.danger)}
              disabled={item.disabled}
              onClick={() => {
                setOpen(false)
                item.onSelect()
              }}
            >
              <span className={styles.menuIco}>{item.icon}</span>
              <span className={styles.menuLabel}>
                {item.label}
                {item.sub ? <small>{item.sub}</small> : null}
              </span>
            </button>
          ),
        )}
      </FloatingPanel>
    </span>
  )
}

interface SwitchProps {
  checked: boolean
  disabled?: boolean
  label: string
  onChange: (next: boolean) => void
}

export function KbSwitch({ checked, disabled, label, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={cn(styles.toggle, checked && styles.on)}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation()
        onChange(!checked)
      }}
    >
      <span className="sr-only">{label}</span>
    </button>
  )
}

interface CheckProps {
  checked: boolean
  label: string
  onChange: (next: boolean) => void
}

export function KbCheck({ checked, label, onChange }: CheckProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      title={label}
      className={cn(styles.checkbox, checked && styles.on)}
      onClick={(event) => {
        event.stopPropagation()
        onChange(!checked)
      }}
    >
      {checked && <Icon name="check" size={ICON_SIZE.xs} />}
    </button>
  )
}
