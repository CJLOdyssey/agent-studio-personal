import { useEffect, useRef, useState } from 'react'
import { FloatingPanel } from '../../components/ui/floating_panel'
import { Icon } from '../../components/ui/icon'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import styles from './knowledge.module.css'

export interface KbMenuItem {
  key: string
  label: string
  danger?: boolean
  disabled?: boolean
  disabledReason?: string
  onSelect: () => void
}

interface MenuProps {
  label: string
  items: KbMenuItem[]
  align?: 'start' | 'end'
  className?: string
  /** 卡片/行本身可点击时阻止冒泡 */
  stopPropagation?: boolean
}

/** 行内「…」菜单：触发器与面板分离渲染，面板走 FloatingPanel 以免被滚动容器裁切。 */
export function KbMenu({ label, items, align = 'end', className, stopPropagation }: MenuProps) {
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
        className={cn(styles.iconButton, className)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={(event) => {
          if (stopPropagation) event.stopPropagation()
          setOpen((value) => !value)
        }}
      >
        <Icon name="more" size={ICON_SIZE.md} />
      </button>
      <FloatingPanel
        open={open}
        anchorRef={anchorRef}
        panelRef={panelRef}
        className={styles.menuPanel}
        align={align}
        gap={4}
        label={label}
        onClose={() => setOpen(false)}
      >
        {items.map((item) => (
          <button
            key={item.key}
            type="button"
            role="menuitem"
            className={cn(styles.menuItem, item.danger && styles.menuItemDanger)}
            disabled={item.disabled}
            title={item.disabled ? item.disabledReason : undefined}
            onClick={() => {
              setOpen(false)
              item.onSelect()
            }}
          >
            {item.label}
          </button>
        ))}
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

/** 启用开关：开启走强调色，关闭仅描边，不用灰色实心块。 */
export function KbSwitch({ checked, disabled, label, onChange }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={cn(styles.toggle, checked && styles.toggleOn)}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className={styles.toggleThumb} aria-hidden="true" />
    </button>
  )
}

interface CheckProps {
  checked: boolean
  /** 部分选中：表头全选勾选框用 */
  indeterminate?: boolean
  label: string
  onChange: (next: boolean) => void
}

/** 行/卡片勾选框，用于批量管理。 */
export function KbCheck({ checked, indeterminate, label, onChange }: CheckProps) {
  const mixed = !checked && Boolean(indeterminate)
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={mixed ? 'mixed' : checked}
      aria-label={label}
      className={cn(styles.check, checked && styles.checkOn, mixed && styles.checkMixed)}
      onClick={(event) => {
        event.stopPropagation()
        onChange(!checked)
      }}
    >
      {checked && <Icon name="check" size={ICON_SIZE.xs} />}
      {mixed && <span className={styles.checkDash} aria-hidden="true" />}
    </button>
  )
}
