import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * 视觉基线守卫。
 *
 * 背景：旧登录页基线拍于认证页重设计之前，却被当成 golden 做像素差分，产出
 * 16%–45% 的假差异。根因不是图错了，而是没有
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
  /** automated = 机器按清单复核（当前版本回归可用）；human = 人类签署（发布前必需） */
  signature_kind: 'automated' | 'human' | null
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
      if (entry.status === 'signed') {
        expect(['automated', 'human'], entry.path).toContain(entry.signature_kind)
      }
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
    // 已登记作废的图仍在磁盘上（保留历史），它们的合法性由 obsolete 清单承担
    const obsolete = new Set(manifest.obsolete.map((item) => item.path))
    const missing = scopePngs(manifest.scope).filter(
      (path) => !registered.has(path) && !obsolete.has(path),
    )
    expect(missing).toEqual([])
  })

  it('signed 条目必须有签署人与签署日期，pending 条目不得带签名', () => {
    const bad = manifest.entries.filter((entry) =>
      entry.status === 'signed'
        ? !entry.signed_by || !entry.signed_at || !entry.signature_kind
        : entry.signed_by !== null || entry.signed_at !== null || entry.signature_kind !== null,
    )
    expect(bad.map((entry) => `${entry.path}:${entry.status}`)).toEqual([])
  })

  it('作废基线必须登记原因与时间，且不能同时出现在签署范围内', () => {
    const scopeDirs = new Set(manifest.scope)
    for (const item of manifest.obsolete) {
      expect(item.reason.trim().length, item.path).toBeGreaterThan(10)
      expect(item.marked_at, item.path).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(manifest.entries.some((entry) => entry.path === item.path)).toBe(false)
      expect(
        scopeDirs.has(item.path.split('/')[0] ?? ''),
        `${item.path} 不在签署范围 scope 内：作废登记只约束 scope 内的现行目录`,
      ).toBe(true)
      expect(existsSync(join(BASELINES, item.path)), `${item.path} 已登记作废但文件不存在`).toBe(
        true,
      )
    }
  })

  it('未作废的截图不得有两张字节相同（同图异名等于伪造第二份证据）', () => {
    const obsolete = new Set(manifest.obsolete.map((item) => item.path))
    // 只扫描受守卫约束的目录：清单 scope 内的组件层与自有清单的页面锚层
    const governed = [...manifest.scope, 'pages'].filter(
      (name) => existsSync(join(BASELINES, name)) && statSync(join(BASELINES, name)).isDirectory(),
    )
    const groups = new Map<string, string[]>()
    for (const path of scopePngs(governed)) {
      if (obsolete.has(path)) continue
      const hash = sha256(join(BASELINES, path))
      groups.set(hash, [...(groups.get(hash) ?? []), path])
    }
    const duplicated = [...groups.values()].filter((paths) => paths.length > 1)
    expect(duplicated).toEqual([])
  })

  it('人类签署缺失时，已签署条目只能是机器复核（发布前仍需人类签署）', () => {
    const human = manifest.entries.filter((entry) => entry.signature_kind === 'human')
    const automated = manifest.entries.filter((entry) => entry.signature_kind === 'automated')
    // 两种状态都允许存在；这里固定住事实，避免把机器复核说成人类签署
    expect(automated.length + human.length).toBe(
      manifest.entries.filter((entry) => entry.status === 'signed').length,
    )
    if (human.length === 0) {
      expect(automated.every((entry) => entry.signed_by === 'agent visual review')).toBe(true)
    }
  })

  it('认证页基线由页面锚层清单覆盖三档，且指纹可核', () => {
    // 历史横切组已归档：认证页基线只认页面锚层自有清单，不绑定已退场目录
    const pages = JSON.parse(readFileSync(join(BASELINES, 'pages/manifest.json'), 'utf8')) as {
      entries: Array<{ path: string; sha256: string }>
    }
    const loginEntries = pages.entries.filter((entry) => entry.path.startsWith('login_'))
    const widths = new Set(
      loginEntries.map((entry) => entry.path.match(/_(1440|1024|390)\.png$/)?.[1]),
    )
    for (const need of ['1440', '1024', '390']) {
      expect(widths.has(need), `缺少认证页基线：${need}`).toBe(true)
    }
    for (const entry of loginEntries) {
      expect(sha256(join(BASELINES, 'pages', entry.path)), entry.path).toBe(entry.sha256)
    }
  })

  it('历史批次只保留在归档里：工作树顶层与签署清单不得回潮', () => {
    const topDirs = readdirSync(BASELINES)
      .filter((name) => statSync(join(BASELINES, name)).isDirectory())
      .sort()
    expect(topDirs).toEqual(['archive', 'components', 'pages'])
    expect(manifest.scope).toEqual(['components'])
    for (const entry of manifest.entries) {
      expect(entry.path.startsWith('components/'), `${entry.path} 不在在用基准目录`).toBe(true)
    }
    const archived = readdirSync(join(BASELINES, 'archive')).sort()
    expect(archived).toEqual(['index.json'])
    const archivedIndex = JSON.parse(
      readFileSync(join(BASELINES, 'archive', 'index.json'), 'utf8'),
    ) as {
      packs: { file: string; sha256: string }[]
      off_repo_dir: string
    }
    expect(archivedIndex.packs.length).toBeGreaterThan(0)
    expect(archivedIndex.off_repo_dir.length).toBeGreaterThan(0)
    for (const pack of archivedIndex.packs) {
      expect(pack.file.endsWith('.tar.zst'), `${pack.file} 不是归档包`).toBe(true)
      expect(pack.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(
        existsSync(join(BASELINES, 'archive', pack.file)),
        `${pack.file} 已出库，不得回库`,
      ).toBe(false)
    }
  })

  it('确认清单由 manifest 生成，手改或重采后忘记重生成即判红', () => {
    // 判据只有一份：子进程调生成器的 --check，不在测试里复刻表结构
    const result = spawnSync('node', ['scripts/generate_signoff_sheet.mjs', '--check'], {
      cwd: REPO,
      encoding: 'utf8',
    })
    expect(result.status, result.stderr || result.stdout).toBe(0)
  })
})
