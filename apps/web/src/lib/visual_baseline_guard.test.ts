import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * 视觉基线守卫。
 *
 * 背景：`m5_02/login_{1440,390}_light.png` 拍于认证页重设计之前，却被当成
 * golden 做像素差分，产出 16%–45% 的假差异。根因不是图错了，而是没有
 * 「这张图是不是当前真值」的记录。本守卫把 `docs/visual_baselines/manifest.json`
 * 变成硬约束：
 *   1. 纳入范围的目录里每张图都必须在清单里（禁止游离截图冒充基线）；
 *   2. 清单记录的 sha256 必须与磁盘一致（图被替换会被发现）；
 *   3. `status=signed` 必须有签署人与日期；`pending_signature` 不得冒充满分基线；
 *   4. 作废基线必须登记原因，且不得出现在签署范围内。
 */
const REPO = resolve(__dirname, '../../../..')
const BASELINES = join(REPO, 'docs/visual_baselines')
const MANIFEST_PATH = join(BASELINES, 'manifest.json')

interface Entry {
  path: string
  sha256: string
  viewport: string
  theme: string
  captured_at: string
  captured_by: string
  status: 'signed' | 'pending_signature'
  signed_by: string | null
  signed_at: string | null
}

interface Manifest {
  version: number
  scope: string[]
  entries: Entry[]
  obsolete: Array<{ path: string; reason: string; marked_at: string }>
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as Manifest

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function scopePngs(scope: string[]): string[] {
  const out: string[] = []
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full, `${prefix}${name}/`)
      else if (name.endsWith('.png')) out.push(`${prefix}${name}`)
    }
  }
  for (const dir of scope) walk(join(BASELINES, dir), `${dir}/`)
  return out.sort()
}

describe('视觉基线清单', () => {
  it('清单结构完整：每条都有指纹、采集元信息与状态', () => {
    expect(manifest.version).toBe(1)
    expect(manifest.scope.length).toBeGreaterThan(0)
    expect(manifest.entries.length).toBeGreaterThan(0)
    for (const entry of manifest.entries) {
      expect(entry.sha256, entry.path).toMatch(/^[0-9a-f]{64}$/)
      expect(entry.captured_at, entry.path).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(['signed', 'pending_signature']).toContain(entry.status)
      expect(entry.viewport, entry.path).not.toBe('unknown')
      expect(entry.theme, entry.path).not.toBe('unknown')
    }
  })

  it('清单里每张图都存在，且 sha256 与磁盘一致（图被替换即报红）', () => {
    const drift = manifest.entries.filter((entry) => {
      const file = join(BASELINES, entry.path)
      return !existsSync(file) || sha256(file) !== entry.sha256
    })
    expect(drift.map((entry) => entry.path)).toEqual([])
  })

  it('纳入范围的目录里没有未登记的截图（防止游离截图冒充基线）', () => {
    const registered = new Set(manifest.entries.map((entry) => entry.path))
    const missing = scopePngs(manifest.scope).filter((path) => !registered.has(path))
    expect(missing).toEqual([])
  })

  it('signed 条目必须有签署人与签署日期，pending 条目不得带签名', () => {
    const bad = manifest.entries.filter((entry) =>
      entry.status === 'signed'
        ? !entry.signed_by || !entry.signed_at
        : entry.signed_by !== null || entry.signed_at !== null,
    )
    expect(bad.map((entry) => `${entry.path}:${entry.status}`)).toEqual([])
  })

  it('作废基线必须登记原因与时间，且不能同时出现在签署范围内', () => {
    const obsoletePaths = new Set(manifest.obsolete.map((item) => item.path))
    expect(obsoletePaths.size).toBeGreaterThan(0)
    for (const item of manifest.obsolete) {
      expect(item.reason.trim().length, item.path).toBeGreaterThan(10)
      expect(item.marked_at, item.path).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(manifest.entries.some((entry) => entry.path === item.path)).toBe(false)
      expect(existsSync(join(BASELINES, item.path)), `${item.path} 已登记作废但文件不存在`).toBe(
        true,
      )
    }
    // 已知失效的两张旧登录页必须被登记，否则会再次被当 golden
    expect(obsoletePaths.has('m5_02/login_1440_light.png')).toBe(true)
    expect(obsoletePaths.has('m5_02/login_390_light.png')).toBe(true)
  })

  it('当前认证页基线（token_migration/login_*）在签署范围内且指纹可核', () => {
    const loginEntries = manifest.entries.filter((entry) =>
      entry.path.startsWith('token_migration/login_'),
    )
    expect(loginEntries).toHaveLength(4)
    for (const entry of loginEntries) {
      expect(sha256(join(BASELINES, entry.path))).toBe(entry.sha256)
    }
  })
})
