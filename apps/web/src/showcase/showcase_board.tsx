import type { ReactNode } from 'react'
import { cn } from '../lib/cn'
import styles from './showcase.module.css'

export const SHOWCASE_TOTAL = 10

interface ShowcaseBoardProps {
  index: number
  title: string
  subtitle: string
  theme?: 'light' | 'dark'
  layout?: 'grid' | 'gridTwo' | 'gridTwoAuto' | 'gridAuto' | 'stack' | 'stackCenter'
  children: ReactNode
}

/** 一张 Showcase = 一块 1440×900 的固定展示板：头部标题 + 若干「态」格子。 */
export function ShowcaseBoard({
  index,
  title,
  subtitle,
  theme = 'light',
  layout = 'grid',
  children,
}: ShowcaseBoardProps) {
  const gridClass =
    layout === 'stack'
      ? styles.stack
      : layout === 'stackCenter'
        ? cn(styles.stack, styles.stackCenter)
        : layout === 'gridTwo'
          ? cn(styles.grid, styles.gridTwo)
          : layout === 'gridTwoAuto'
            ? cn(styles.grid, styles.gridTwo, styles.gridAuto)
            : layout === 'gridAuto'
              ? cn(styles.grid, styles.gridAuto)
              : styles.grid
  return (
    <article className={styles.board} data-testid="showcase-board" data-showcase-index={index}>
      <header className={styles.head}>
        <div>
          <p className={styles.eyebrow}>
            组件层 Showcase · {String(index).padStart(2, '0')} / {SHOWCASE_TOTAL}
          </p>
          <h1 className={styles.title}>{title}</h1>
          <p className={styles.subtitle}>{subtitle}</p>
        </div>
        <p className={styles.meta}>{theme === 'dark' ? '暗色主题' : '浅色主题'} · 1440×900@2x</p>
      </header>
      <div className={gridClass}>{children}</div>
    </article>
  )
}

interface ShowcaseCellProps {
  label: string
  hint?: string
  column?: boolean
  wrap?: boolean
  start?: boolean
  wide?: boolean
  compact?: boolean
  className?: string
  stageClassName?: string
  children: ReactNode
}

/** 单个「态」：态名在左上，令牌提示在右上，组件实例居中。 */
export function ShowcaseCell({
  label,
  hint,
  column,
  wrap,
  start,
  wide,
  compact,
  className,
  stageClassName,
  children,
}: ShowcaseCellProps) {
  return (
    <section
      className={cn(styles.cell, wide && styles.wide, compact && styles.cellCompact, className)}
      data-showcase-cell={label}
    >
      <header className={styles.cellHead}>
        <span className={styles.cellLabel}>{label}</span>
        {hint ? <span className={styles.cellHint}>{hint}</span> : null}
      </header>
      <div
        className={cn(
          styles.stage,
          column && styles.stageColumn,
          wrap && styles.stageWrap,
          start && styles.stageStart,
          stageClassName,
        )}
      >
        {children}
      </div>
    </section>
  )
}
