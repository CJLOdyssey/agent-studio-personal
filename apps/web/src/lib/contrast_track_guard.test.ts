// @vitest-environment node
/**
 * 对比度双轨判据守卫（P2）。
 *
 * 为什么要有这条守卫：WCAG 2 的对比度公式对深色界面系统性偏乐观——本轮实测 21 对
 * 「AA 全过」的配对里，深色 `danger-text on surface` 的 WCAG 是 7.23:1（看起来非常够），
 * APCA 只有 -52.2（深色红字实际偏暗、读起来吃力）。只跑 WCAG 的守卫永远发现不了这类问题。
 *
 * 判据取「一份实现」：本文件不重算对比度，而是调 `scripts/contrast_track_report.mjs`，
 * 与生成报告、CI 用的是同一段代码，避免守卫与报告各说各话。
 *
 * 三条硬判据：
 * 1. 每一个配对都要过 WCAG 2.2 AA（合规红线，任何一条不过即红）；
 * 2. APCA 未达设计线的配对必须逐条登记在 `docs/contrast_registered_exceptions.json`
 *    ——新增一条冲突即红（不允许悄悄引入难读配色），登记的一条若已修好也红（登记表要回归真实）；
 * 3. 已提交的 `docs/contrast_report.md` 必须与当前令牌一致（报告过期即红）。
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(__dirname, '..', '..', '..', '..')
const SCRIPT = join(REPO, 'scripts/contrast_track_report.mjs')
const EXCEPTIONS = join(REPO, 'docs/contrast_registered_exceptions.json')

interface Row {
  theme: string
  fg: string
  bg: string
  note: string
  wcag: number
  wcagFloor: number
  wcagPass: boolean
  apca: number
  apcaSigned: number
  apcaFloor: number
  apcaPass: boolean
}

const report = JSON.parse(
  execFileSync(process.execPath, [SCRIPT, '--json'], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  }),
) as { summary: { wcag: { failed: number }; apca: { failed: number } }; rows: Row[] }

const rows = report.rows
const key = (row: { theme: string; fg: string; bg: string }) => `${row.theme}|${row.fg}|${row.bg}`

describe('对比度双轨：WCAG 2.2 AA 是红线', () => {
  it('量到的配对数量与两主题规模吻合（防止配对表被悄悄缩短）', () => {
    expect(rows.length).toBeGreaterThanOrEqual(138)
    expect(new Set(rows.map((row) => row.theme))).toEqual(new Set(['light', 'dark']))
  })

  it('每一条配对都过 AA', () => {
    const failed = rows.filter((row) => !row.wcagPass)
    expect(
      failed.map((row) => `${row.theme} ${row.fg} on ${row.bg} = ${row.wcag}:1 < ${row.wcagFloor}`),
      '存在未达 WCAG AA 的配对',
    ).toEqual([])
  })
})

describe('对比度双轨：APCA 是取色判据', () => {
  const registered = (
    JSON.parse(readFileSync(EXCEPTIONS, 'utf8')) as {
      entries: { theme: string; fg: string; bg: string }[]
    }
  ).entries.map(key)
  const conflicts = rows.filter((row) => !row.apcaPass).map(key)

  it('未达 APCA 设计线的配对全部已登记（不允许新增难读配色）', () => {
    const unregistered = conflicts.filter((item) => !registered.includes(item))
    expect(unregistered, '出现未登记的 APCA 冲突：要么调色到达标，要么登记理由').toEqual([])
  })

  it('登记表不藏已修好的条目（登记即真实）', () => {
    const stale = registered.filter((item) => !conflicts.includes(item))
    expect(stale, '这些配对已达标，应从登记表删除').toEqual([])
  })

  it('APCA 判据不是空转：同一对深浅极性相反时结论不同', () => {
    // 深字浅底为正、浅字深底为负；符号丢失说明极性算错了。
    const light = rows.find((row) => row.theme === 'light' && row.fg === 'text-primary') as Row
    const dark = rows.find((row) => row.theme === 'dark' && row.fg === 'text-primary') as Row
    expect(light.apcaSigned).toBeGreaterThan(0)
    expect(dark.apcaSigned).toBeLessThan(0)
  })
})

describe('对比度报告与令牌同步', () => {
  it('已提交的 contrast_report.md 与当前令牌一致', () => {
    const output = execFileSync(process.execPath, [SCRIPT, '--check'], {
      cwd: REPO,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    })
    expect(output).toContain('对比度报告与现网令牌一致')
  })
})
