// @vitest-environment node
/**
 * 原型基线守卫。
 *
 * `docs/prototype/prototype_baseline.html` 是视觉与交互的唯一判据，但它可以被直接
 * 手改。改完之后若没同步实现、文档与截图基线，三方就悄悄漂移——原型是新的、
 * 生产是旧的、文档写着第三种。本守卫把 `docs/prototype/baseline_manifest.json`
 * 变成硬约束：原型指纹必须与清单最新记录一致，且每次变更都要有回流清单。
 *
 * 判据本体只有一份：`scripts/check_prototype_baseline.mjs`（CI 的 check:conventions
 * 也跑同一个入口）。这里通过子进程调用它，并用篡改过的清单做负向探针，确认判据
 * 真的会红——不在测试里复刻第二份判据。
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const REPO = resolve(__dirname, '../../../..')
const SCRIPT = join(REPO, 'scripts/check_prototype_baseline.mjs')
const BASELINE = join(REPO, 'docs/prototype/prototype_baseline.html')
const MANIFEST = join(REPO, 'docs/prototype/baseline_manifest.json')

interface Manifest {
  version: number
  baseline: string
  entries: Array<{
    kind: 'anchor' | 'change'
    sha256: string
    bytes: number
    at: string
    summary: string
    backflow?: { pages: string[]; docs: string[]; guards: string[] }
  }>
}

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as Manifest
const currentSha = createHash('sha256').update(readFileSync(BASELINE)).digest('hex')

function runCheck(manifestPath?: string): { ok: boolean; output: string } {
  try {
    const stdout = execFileSync(
      process.execPath,
      manifestPath ? [SCRIPT, '--manifest', manifestPath] : [SCRIPT],
      { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
    return { ok: true, output: stdout }
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string }
    return { ok: false, output: `${failure.stdout ?? ''}${failure.stderr ?? ''}` }
  }
}

function writeTampered(mutate: (copy: Manifest) => void): string {
  const copy = JSON.parse(JSON.stringify(manifest)) as Manifest
  mutate(copy)
  const path = join(
    tmpdir(),
    `prototype_manifest_probe_${Math.random().toString(36).slice(2)}.json`,
  )
  writeFileSync(path, `${JSON.stringify(copy, null, 2)}\n`)
  return path
}

describe('prototype baseline stays the single source of truth', () => {
  it('清单指向的正是仓库里的原型文件', () => {
    expect(manifest.baseline).toBe('docs/prototype/prototype_baseline.html')
    expect(manifest.version).toBeGreaterThanOrEqual(1)
    expect(manifest.entries.at(-1)?.sha256).toBe(currentSha)
  })

  it('原型指纹与清单最新记录一致（改原型必须登记并完成回流）', () => {
    const result = runCheck()
    expect(result.ok, result.output).toBe(true)
  })
})

describe('the judgement itself is not a no-op', () => {
  it('原型改了却没登记会被判红', () => {
    const path = writeTampered((copy) => {
      copy.entries[copy.entries.length - 1]!.sha256 = 'f'.repeat(64)
    })
    const result = runCheck(path)
    expect(result.ok).toBe(false)
    expect(result.output).toContain('原型指纹与清单不一致')
  })

  it('没有回流清单的变更会被判红', () => {
    const path = writeTampered((copy) => {
      const last = copy.entries[copy.entries.length - 1]!
      last.kind = 'change'
      last.backflow = { pages: [], docs: ['docs/page_inventory.md'], guards: ['g'] }
    })
    const result = runCheck(path)
    expect(result.ok).toBe(false)
    expect(result.output).toContain('backflow.pages')
  })

  it('同一版原型登记两次会被判红', () => {
    const path = writeTampered((copy) => {
      copy.entries.push({ ...copy.entries[copy.entries.length - 1]! })
    })
    const result = runCheck(path)
    expect(result.ok).toBe(false)
    expect(result.output).toContain('重复')
  })

  it('空清单会被判红', () => {
    const path = writeTampered((copy) => {
      copy.entries = []
    })
    const result = runCheck(path)
    expect(result.ok).toBe(false)
    expect(result.output).toContain('anchor')
  })
})
