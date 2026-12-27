// @vitest-environment node
/**
 * 页面像素基线覆盖守卫（U-16）。
 *
 * CI 只对「改动的屏」跑像素 diff，这个策略成立的前提是三件事同时成立：
 *   1. 屏注册表与真实路由对得上——路由改名后注册表还指着老路径，diff 就永远比同一张旧页；
 *   2. 注册表里的每一屏、每一档都有 golden，且 sha256 与磁盘一致——否则「没变化」可能只是图丢了；
 *   3. web 源码里没有归属不了的目录——不可归属的改动会被一律按全屏处理，但那只兜底，
 *      不该成为常态。
 *
 * 期望值全部取自注册表与磁盘的真实状态，不从被测代码反推。
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const REPO = new URL('../../../../', import.meta.url).pathname
const WEB_SRC = join(REPO, 'apps/web/src')
const PAGES_DIR = join(REPO, 'docs/visual_baselines/pages')

type Screen = { name: string; route: string; sources: string[] }
type Registry = {
  widths: number[]
  heights: Record<string, number>
  shared_sources: string[]
  screens: Screen[]
}

const registry: Registry = JSON.parse(readFileSync(join(PAGES_DIR, 'screens.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(join(PAGES_DIR, 'manifest.json'), 'utf8'))
const appSource = readFileSync(join(WEB_SRC, 'app.tsx'), 'utf8')

describe('visual pages registry', () => {
  it('每屏的 route 都真实存在于 app.tsx', () => {
    for (const screen of registry.screens) {
      expect(appSource, `${screen.name} 的 ${screen.route}`).toContain(`"${screen.route}"`)
    }
  })

  it('features 下每个模块都有归属屏', () => {
    for (const dir of readdirSync(join(WEB_SRC, 'features'))) {
      if (!statSync(join(WEB_SRC, 'features', dir)).isDirectory()) continue
      const owner = registry.screens.find((screen) =>
        screen.sources.some((prefix) => prefix.startsWith(`features/${dir}/`)),
      )
      expect(Boolean(owner), `features/${dir} 没有归属屏`).toBe(true)
    }
  })

  it('共享层前缀都真的存在于 apps/web/src 下', () => {
    for (const prefix of registry.shared_sources) {
      expect(existsSync(join(WEB_SRC, prefix)), `共享层 ${prefix} 不存在`).toBe(true)
    }
  })

  it('每屏每档都有 golden，且 sha256 与清单一致', () => {
    const entries = new Map<string, { sha256: string; viewport: string; pixels?: string }>(
      (manifest.entries ?? []).map(
        (entry: { path: string; sha256: string; viewport: string; pixels?: string }) => [
          entry.path,
          entry,
        ],
      ),
    )
    for (const screen of registry.screens) {
      for (const width of registry.widths) {
        const name = `${screen.name}_${width}.png`
        const file = join(PAGES_DIR, name)
        expect(existsSync(file), `${name} 缺 golden`).toBe(true)
        const entry = entries.get(name)
        expect(Boolean(entry), `${name} 未入清单`).toBe(true)
        const sha = createHash('sha256').update(readFileSync(file)).digest('hex')
        expect(sha, `${name} 的 sha256 与清单不一致（重截后未 --accept）`).toBe(entry?.sha256)
        expect(entry?.viewport).toBe(`${width}x${registry.heights[String(width)] ?? 900}@1x`)
        expect(manifest.capture?.api ?? '', '必须声明是桩数据采集').toContain('桩')
      }
    }
  })

  it('清单里没有注册表之外的孤儿条目', () => {
    const allowed = new Set(
      registry.screens.flatMap((screen) =>
        registry.widths.map((width) => `${screen.name}_${width}.png`),
      ),
    )
    for (const entry of manifest.entries ?? []) {
      expect(allowed.has(entry.path), `${entry.path} 不在注册表覆盖范围内`).toBe(true)
    }
  })

  it('没有被搁置在 pending_acceptance 的条目', () => {
    const pending = (manifest.entries ?? []).filter(
      (entry: { signature_kind?: string }) =>
        entry.signature_kind !== 'machine' && entry.signature_kind !== 'human',
    )
    expect(pending.map((entry: { path: string }) => entry.path)).toEqual([])
  })

  it('像素阈值与容差与文档口径一致（0.1% / 12 每通道）', () => {
    expect(manifest.threshold).toEqual({ tolerance_per_channel: 12, ratio: 0.001 })
  })

  it('采集链路自身的改动按全屏复验', () => {
    const map = (files: string) =>
      JSON.parse(
        execFileSync(process.execPath, ['scripts/visual_screens.mjs', '--screens-for', files], {
          cwd: REPO,
          encoding: 'utf8',
        }),
      ) as { screens: string[]; reason: string }
    const all = registry.screens.map((screen) => screen.name)
    expect(map('scripts/visual_screens.mjs').screens).toEqual(all)
    expect(map('apps/web/src/styles/base.css').screens).toEqual(all)
    expect(map('docs/ui_system_spec.md').screens).toEqual([])
  })

  it('浏览器二进制按版本推导，不写死缓存绝对路径', () => {
    const source = readFileSync(join(REPO, 'scripts/visual_screens.mjs'), 'utf8')
    expect(source, '不得写死某个机器上的浏览器绝对路径').not.toContain(
      '/home/user/.cache/ms-playwright',
    )
    expect(source, '必须锚定 headless shell 同源二进制').toContain('chromium_headless_shell-')
  })

  it('浏览器版本对不上时不许拿「已装的最高版本」顶替', () => {
    // 负向探针：曾经这里留了「找不到同版本就取最高版本」的兜底，本地 1260 顶替了锁文件的
    // 1259，golden 盖上 1260 的戳，CI 用 1259 采出来整屏 1%~5% 假阳性。兜底会把环境不一致
    // 伪装成视觉回归，所以这条兜底必须消失，让上层报「不同源」。
    const source = readFileSync(join(REPO, 'scripts/visual_screens.mjs'), 'utf8')
    expect(source, '不得按高版本兜底').not.toMatch(/sort\(\(a, b\) => b\.version - a\.version\)/)
  })

  it('CI 的像素门禁两端同机采集，不拿 golden 当基准', () => {
    // golden 是云主机画的；runner 的字体与她不同，拿 golden 进 CI 只会得到整屏假阳性。
    // 门禁的正确形状：基线提交采一遍、当前提交采一遍，同一台机器上再比。
    const workflow = readFileSync(join(REPO, '.github/workflows/ci.yml'), 'utf8')
    expect(workflow, '必须采基线提交的截图').toContain('--capture-only --out tmp/visual_diff/base')
    expect(workflow, '必须采当前提交的截图').toContain('--capture-only --out tmp/visual_diff/head')
    expect(workflow, '必须两端对比').toContain('--compare-only')
    expect(workflow, 'CI 里不得直接比 golden').not.toMatch(
      /node scripts\/visual_diff_changed\.mjs\s*$/m,
    )
  })

  it('两段采集都显式传屏名，缺图按失败处理', () => {
    // 负向探针：基线提交那一段工作区是干净的，而采集端默认按「工作区相对基线改了哪些文件」
    // 反推屏名 —— 反推结果为空，脚本 exit 0 一张不采，比对端只看到「30 张全缺」，
    // 再被「本次提交改了 golden」的豁免吞掉，整条门禁形同没跑。所以屏名必须由上层显式传入。
    // 换行续行符先抹平，否则断言只是在测 yaml 的缩进。
    const workflow = readFileSync(join(REPO, '.github/workflows/ci.yml'), 'utf8')
      .replace(/\\\n\s*/g, ' ')
      .replace(/\s+/g, ' ')
    for (const side of ['head', 'base']) {
      expect(workflow, `${side} 采集必须显式传屏名`).toMatch(
        new RegExp(
          `--capture-only --out tmp/visual_diff/${side} --screens "\\$\\{\\{ steps\\.affected\\.outputs\\.screens \\}\\}"`,
        ),
      )
    }
    // 缺图是采集坏掉，不是视觉回归：必须走独立退出码，不能被 golden 豁免吃掉。
    expect(workflow, '缺图要单独失败').toMatch(/-eq 3/)
    // 负向探针：基线段先把工作区拨回基线，`git checkout $base -- .` 会把 scripts/ 也拨回去，
    // 于是基线段跑的是老采集脚本（不认识 --screens），又退化成「反推 0 屏、一张不采」。脚手架必须拨回当前版本。
    expect(workflow, '基线段要恢复当前脚本').toMatch(/git checkout HEAD -- scripts/)
  })
})
