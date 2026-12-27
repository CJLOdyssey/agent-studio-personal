import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import {
  cn,
  formatBytes,
  formatCurrency,
  formatDate,
  formatDateTime,
  formatDuration,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  formatShortDateTime,
  formatTokenCount,
} from './format'

describe('number formatting helpers', () => {
  it('formats token counts with K/M suffixes and em dash for invalid input', () => {
    expect(formatTokenCount(null)).toBe('—')
    expect(formatTokenCount(undefined)).toBe('—')
    expect(formatTokenCount(Number.NaN)).toBe('—')
    expect(formatTokenCount(0)).toBe('0')
    expect(formatTokenCount(999.4)).toBe('999')
    expect(formatTokenCount(1000)).toBe('1K')
    expect(formatTokenCount(1500)).toBe('1.5K')
    expect(formatTokenCount(1_000_000)).toBe('1M')
    expect(formatTokenCount(1_500_000)).toBe('1.5M')
  })

  it('formats integers for zh-CN and degrades invalid values safely', () => {
    expect(formatNumber(null)).toBe('—')
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe('—')
    expect(formatNumber(1234.6)).toBe('1,235')
    expect(formatNumber(0)).toBe('0')
  })

  it('formats percentages and invalid ratios predictably', () => {
    expect(formatPercent(null)).toBe('0%')
    expect(formatPercent(undefined)).toBe('0%')
    expect(formatPercent(Number.NaN)).toBe('0%')
    expect(formatPercent(0)).toBe('0%')
    expect(formatPercent(0.804)).toBe('80%')
    expect(formatPercent(0.805)).toBe('81%')
    expect(formatPercent(1)).toBe('100%')
  })

  it('formats valid dates and returns an em dash for empty or invalid timestamps', () => {
    expect(formatDateTime(null)).toBe('—')
    expect(formatDateTime('')).toBe('—')
    expect(formatDateTime('not-a-date')).toBe('—')
    const formatted = formatDateTime('2026-12-25T12:00:00.000Z')
    expect(formatted).toContain('2026')
    expect(formatted).not.toBe('—')
  })

  it('formats table timestamps without the year and keeps the em dash for invalid input', () => {
    expect(formatShortDateTime(null)).toBe('—')
    expect(formatShortDateTime('')).toBe('—')
    expect(formatShortDateTime('not-a-date')).toBe('—')
    expect(formatShortDateTime('2026-12-25T12:00:00.000Z')).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/)
  })

  it('formats a plain date and keeps the em dash for invalid input', () => {
    expect(formatDate(null)).toBe('—')
    expect(formatDate(undefined)).toBe('—')
    expect(formatDate('not-a-date')).toBe('—')
    expect(formatDate('2026-12-17T02:00:00.000Z')).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('joins truthy class names and drops empty entries', () => {
    expect(cn('a', false, null, undefined, 'b')).toBe('a b')
    expect(cn()).toBe('')
  })
})

/**
 * 数据展示格式：新增语义的边界值用例。
 *
 * 背景（改造前实测）：同一语义散落多份私有实现——`formatBytes` 三份且行为互不
 * 相同（0 字节在知识库显示成「1 B」，聊天附件对 <10 KB 与 ≥10 KB 用不同精度），
 * 相对时间写在组件内部且空值返回空串，金额格式写在用量页内部，
 * `toLocaleString('zh-CN')` 在组件里裸调四处。企业常规是「格式化只有一处实现、
 * 边界值有唯一答案」。
 */
describe('formatBytes', () => {
  it('按 1024 进位并去掉尾随零', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024)).toBe('1 KB')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(1024 * 1024)).toBe('1 MB')
    expect(formatBytes(5.5 * 1024 * 1024)).toBe('5.5 MB')
    expect(formatBytes(1024 * 1024 * 1024)).toBe('1 GB')
  })

  it('非法输入统一为破折号，不显示 1 B 或 NaN', () => {
    expect(formatBytes(null)).toBe('—')
    expect(formatBytes(undefined)).toBe('—')
    expect(formatBytes(Number.NaN)).toBe('—')
    expect(formatBytes(-1)).toBe('—')
  })
})

describe('formatRelativeTime', () => {
  const now = Date.parse('2026-12-26T12:00:00+08:00')
  const at = (iso: string) => formatRelativeTime(iso, now)

  it('按分钟/小时/天分档', () => {
    expect(at('2026-12-26T11:59:30+08:00')).toBe('刚刚')
    expect(at('2026-12-26T11:30:00+08:00')).toBe('30 分钟前')
    expect(at('2026-12-26T09:00:00+08:00')).toBe('3 小时前')
    expect(at('2026-12-24T12:00:00+08:00')).toBe('2 天前')
  })

  it('超过 7 天回落日期，跨年带年份', () => {
    expect(at('2026-12-01T12:00:00+08:00')).toBe('12月1日')
    expect(at('2025-12-01T12:00:00+08:00')).toBe('2025年12月1日')
  })

  it('空值与非法值统一破折号', () => {
    expect(formatRelativeTime(null, now)).toBe('—')
    expect(formatRelativeTime('not-a-date', now)).toBe('—')
  })
})

describe('金额与时长', () => {
  it('小额保留 4 位，避免被抹成 0.00', () => {
    expect(formatCurrency(0.0031)).toBe('¥0.0031')
    expect(formatCurrency(1.5)).toBe('¥1.50')
    expect(formatCurrency(null)).toBe('¥0.00')
  })

  it('时长按毫秒/秒分档', () => {
    expect(formatDuration(850)).toBe('850 ms')
    expect(formatDuration(1250)).toBe('1.3 秒')
    expect(formatDuration(null)).toBe('—')
  })
})

const WEB_ROOT = resolve(__dirname, '..', '..')
const SRC_DIR = resolve(WEB_ROOT, 'src')
const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage'])

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (/\.tsx?$/.test(entry)) out.push(full)
  }
  return out
}

function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const SOURCES = walk(SRC_DIR).filter(
  (file) => !/\.test\.tsx?$/.test(file) && !file.endsWith('lib/format.ts'),
)

describe('格式化单一源', () => {
  it('文件大小、相对时间、金额只有 lib/format 一处实现', () => {
    const offenders = SOURCES.filter((file) =>
      /function formatBytes\(|function relativeTime\(|function formatCost\(/.test(code(file)),
    ).map((file) => relative(SRC_DIR, file))
    expect(offenders).toEqual([])
  })

  it('组件不再裸调 toLocaleString 做展示', () => {
    const offenders = SOURCES.filter((file) =>
      /\.toLocale(String|DateString|TimeString)\(/.test(code(file)),
    ).map((file) => relative(SRC_DIR, file))
    expect(offenders).toEqual([])
  })
})
