import type { CSSProperties } from 'react'
import { cn } from '../../lib/cn'
import styles from './skeleton.module.css'

/**
 * 骨架屏。
 *
 * 背景（改造前实测）：全项目 30 处首屏加载分支一律是「spinner + 一行文字」，
 * 内容区高度接近 0，数据到达后整页跳动；分页按钮的「加载中…」也被复用在首屏，
 * 无法区分「正在取第一屏」与「正在取下一页」。企业常规（Ant Design Skeleton、
 * Arco Skeleton、Material 的 placeholder）对首屏结构化内容用骨架占位，尺寸贴近
 * 真实行高以压住布局位移，并且骨架本身是装饰、由容器统一播报状态。
 *
 * 这里只提供三种粒度：单块、文本行、列表（行 / 表格 / 卡片网格）。
 * 状态播报由容器负责：`role="status" aria-busy` + `.sr-only` 文案。
 */

interface SkeletonProps {
  width?: number | string
  height?: number | string
  radius?: string
  className?: string
}

export function Skeleton({ width = '100%', height = 12, radius, className }: SkeletonProps) {
  const style: CSSProperties = { width, height }
  if (radius) style.borderRadius = radius
  return (
    <span
      className={cn(styles.block, className)}
      style={style}
      aria-hidden="true"
      data-skeleton=""
    />
  )
}

export function SkeletonText({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <span className={cn(styles.text, className)} aria-hidden="true">
      {Array.from({ length: Math.max(1, lines) }, (_, index) => (
        <span
          key={index}
          className={cn(styles.block, styles.line, index === lines - 1 && styles.lineShort)}
          data-skeleton=""
        />
      ))}
    </span>
  )
}

export type SkeletonVariant = 'row' | 'table' | 'grid' | 'detail'

export function SkeletonList({
  rows = 4,
  variant = 'row',
  label,
  className,
}: {
  rows?: number
  variant?: SkeletonVariant
  label: string
  className?: string
}) {
  const count = Math.max(1, rows)
  return (
    <div
      className={cn(styles.list, styles[variant], className)}
      role="status"
      aria-busy="true"
      aria-live="polite"
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className={styles.item} aria-hidden="true">
          {variant === 'table' ? (
            <>
              <span className={cn(styles.block, styles.cell, styles.cellWide)} data-skeleton="" />
              <span className={cn(styles.block, styles.cell)} data-skeleton="" />
              <span className={cn(styles.block, styles.cell)} data-skeleton="" />
              <span className={cn(styles.block, styles.cellNarrow)} />
            </>
          ) : variant === 'grid' ? (
            <>
              <span className={cn(styles.block, styles.cardTitle)} data-skeleton="" />
              <span className={cn(styles.block, styles.cardLine)} data-skeleton="" />
              <span
                className={cn(styles.block, styles.cardLine, styles.lineShort)}
                data-skeleton=""
              />
            </>
          ) : (
            <>
              <span className={cn(styles.block, styles.avatar)} data-skeleton="" />
              <span className={styles.itemBody}>
                <span className={cn(styles.block, styles.title)} data-skeleton="" />
                <span className={cn(styles.block, styles.subtitle)} data-skeleton="" />
              </span>
            </>
          )}
        </div>
      ))}
    </div>
  )
}
