// @vitest-environment node
/**
 * 页面像素基线覆盖守卫（U-16）。
 *
 * CI 只对「改动的屏」跑像素 diff，这个策略成立的前提是三件事同时成立：
 *   1. 屏注册表与真实路由对得上——路由改名后注册表还指着老路径，diff 就永远比同一张旧页；
 *   2. 注册表里的每一屏、每一关键态、每一档都有 golden，且 sha256 与磁盘一致——
 *      否则「没变化」可能只是图丢了；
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

type RegionContract = {
  name: string
  box: number[]
  tolerance?: number
}
type Screen = {
  name: string
  route: string
  path?: string
  sources: string[]
  regions?: RegionContract[]
  ignore?: RegionContract[]
}
type ScreenState = {
  name: string
  label?: string
  screen: string
  route: string
  theme?: 'light' | 'dark'
  widths?: number[]
  entry: Record<string, unknown>
}
type Registry = {
  widths: number[]
  heights: Record<string, number>
  state_widths?: number[]
  shared_sources: string[]
  screens: Screen[]
  states?: ScreenState[]
}

const registry: Registry = JSON.parse(readFileSync(join(PAGES_DIR, 'screens.json'), 'utf8'))
const manifest = JSON.parse(readFileSync(join(PAGES_DIR, 'manifest.json'), 'utf8'))
const appSource = readFileSync(join(WEB_SRC, 'app.tsx'), 'utf8')
const states = registry.states ?? []

const stateWidths = (state: ScreenState) =>
  state.widths?.length ? state.widths : (registry.state_widths ?? [])

const targets = [
  ...registry.screens.flatMap((screen) =>
    registry.widths.map((width) => ({
      name: `${screen.name}_${width}.png`,
      screen: screen.name,
      state: null as string | null,
      route: screen.route,
      width,
      theme: 'light',
    })),
  ),
  ...states.flatMap((state) =>
    stateWidths(state).map((width) => ({
      name: `${state.name}_${width}.png`,
      screen: state.screen,
      state: state.name as string | null,
      route: state.route,
      width,
      theme: state.theme ?? 'light',
    })),
  ),
]

describe('visual pages registry', () => {
  it('每屏的 route 都真实存在于 app.tsx', () => {
    for (const screen of registry.screens) {
      expect(appSource, `${screen.name} 的 ${screen.route}`).toContain(`"${screen.route}"`)
    }
  })

  it('详情屏的 path 匹配 route 的参数形态', () => {
    for (const screen of registry.screens) {
      if (!screen.path) continue
      const pattern = new RegExp(`^${screen.route.replace(/:[^/]+/g, '[^/]+')}$`)
      expect(
        pattern.test(screen.path),
        `${screen.name} 的 path ${screen.path} 不匹配 ${screen.route}`,
      ).toBe(true)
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

  it('关键态归属已知屏、路由落在屏下、名称不冲突且档位有效', () => {
    expect(states.length, '注册表至少要有关键态').toBeGreaterThan(0)
    const screenNames = new Set(registry.screens.map((screen) => screen.name))
    const seen = new Set<string>()
    for (const state of states) {
      const screen = registry.screens.find((item) => item.name === state.screen)
      expect(Boolean(screen), `${state.name} 的归属屏 ${state.screen} 不存在`).toBe(true)
      expect(seen.has(state.name), `${state.name} 名称重复或与屏重名`).toBe(false)
      expect(screenNames.has(state.name), `${state.name} 与屏重名`).toBe(false)
      seen.add(state.name)
      const base = screen?.route ?? ''
      const concreteRoute = new RegExp(`^${base.replace(/:[^/]+/g, '[^/]+')}$`)
      const routeOk =
        state.route === base ||
        state.route.startsWith(`${base}/`) ||
        state.route.startsWith(`${base}?`) ||
        concreteRoute.test(state.route)
      expect(routeOk, `${state.name} 的 ${state.route} 不在 ${state.screen} 路由下`).toBe(true)
      for (const width of stateWidths(state)) {
        expect(registry.widths.includes(width), `${state.name} 的档位 ${width} 未登记`).toBe(true)
      }
    }
  })

  it('关键态 entry 合法且引用的夹具已定义', () => {
    const output = execFileSync(process.execPath, ['scripts/visual_states.mjs', '--validate'], {
      cwd: REPO,
      encoding: 'utf8',
    })
    const result = JSON.parse(output) as { states: number; problems: string[] }
    expect(result.states).toBe(states.length)
    expect(result.problems).toEqual([])
  })

  it('每屏每档与每个关键态每档都有 golden，且 sha256 与清单一致', () => {
    const entries = new Map<
      string,
      { sha256: string; viewport: string; theme?: string; state?: string; pixels?: string }
    >(
      (manifest.entries ?? []).map(
        (entry: {
          path: string
          sha256: string
          viewport: string
          theme?: string
          state?: string
          pixels?: string
        }) => [entry.path, entry],
      ),
    )
    for (const target of targets) {
      const file = join(PAGES_DIR, target.name)
      expect(existsSync(file), `${target.name} 缺 golden`).toBe(true)
      const entry = entries.get(target.name)
      expect(Boolean(entry), `${target.name} 未入清单`).toBe(true)
      const sha = createHash('sha256').update(readFileSync(file)).digest('hex')
      expect(sha, `${target.name} 的 sha256 与清单不一致（重截后未 --accept）`).toBe(entry?.sha256)
      expect(entry?.viewport).toBe(
        `${target.width}x${registry.heights[String(target.width)] ?? 900}@1x`,
      )
      expect(entry?.theme ?? 'light', `${target.name} 的主题与注册表不一致`).toBe(target.theme)
      if (target.state) {
        expect(entry?.state, `${target.name} 缺少 state 字段`).toBe(target.state)
      } else {
        expect(entry?.state, `${target.name} 不应带 state 字段`).toBeUndefined()
      }
    }
    expect(manifest.capture?.api ?? '', '必须声明是桩数据采集').toContain('桩')
  })

  it('清单里没有注册表之外的孤儿条目', () => {
    const allowed = new Set(targets.map((target) => target.name))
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

  it('采集链路自身的改动按全屏复验（含归属关键态）', () => {
    const map = (files: string) =>
      JSON.parse(
        execFileSync(process.execPath, ['scripts/visual_screens.mjs', '--screens-for', files], {
          cwd: REPO,
          encoding: 'utf8',
        }),
      ) as { screens: string[]; states: string[]; reason: string }
    const all = registry.screens.map((screen) => screen.name)
    const allStates = states.map((state) => state.name)
    expect(map('scripts/visual_screens.mjs').screens).toEqual(all)
    expect(map('scripts/visual_states.mjs').screens).toEqual(all)
    expect(map('scripts/visual_states.mjs').states).toEqual(allStates)
    expect(map('docs/visual_baselines/pages/screens.json').screens).toEqual(all)
    expect(map('apps/web/src/styles/base.css').screens).toEqual(all)
    expect(map('docs/ui_system_spec.md').screens).toEqual([])
    const mapped = map('apps/web/src/features/agents/agents_list_page.tsx')
    expect(mapped.screens).toEqual(['agents'])
    expect(mapped.states).toEqual(
      states.filter((state) => state.screen === 'agents').map((state) => state.name),
    )
    const detail = map('apps/web/src/features/agents/agent_detail_page.tsx')
    expect(detail.screens).toContain('agent_detail')
    expect(detail.screens).toContain('agents')
  })

  it('区域契约只登记 chat 与 usage，结构校验全绿且其它屏不出现 regions/ignore', () => {
    const output = execFileSync(process.execPath, ['scripts/visual_regions.mjs', '--validate'], {
      cwd: REPO,
      encoding: 'utf8',
    })
    const validated = JSON.parse(output) as {
      ok: boolean
      problems: string[]
      screens: Array<{ name: string; regions: string[]; ignore: string[] }>
      modes: Array<{ name: string; screen: string; kind: string; mode: string }>
    }
    expect(validated.problems).toEqual([])
    expect(validated.ok).toBe(true)
    expect(validated.screens.map((screen) => screen.name)).toEqual(['chat', 'usage'])
    for (const screen of registry.screens) {
      if (screen.name === 'chat' || screen.name === 'usage') {
        expect(screen.regions?.length ?? 0, `${screen.name} 至少登记一个区域`).toBeGreaterThan(0)
        for (const region of screen.regions ?? []) {
          expect(typeof region.name).toBe('string')
          expect(region.box).toHaveLength(4)
          expect(region.tolerance).toBeGreaterThan(0)
        }
      } else {
        expect(screen.regions, `${screen.name} 不在本批范围，不得登记 regions`).toBeUndefined()
        expect(screen.ignore, `${screen.name} 不在本批范围，不得登记 ignore`).toBeUndefined()
      }
    }
  })

  it('登记 regions 的屏（含归属关键态）全部走区域判定，未登记的走全页，禁止混用', () => {
    const validated = JSON.parse(
      execFileSync(process.execPath, ['scripts/visual_regions.mjs', '--validate'], {
        cwd: REPO,
        encoding: 'utf8',
      }),
    ) as { modes: Array<{ name: string; screen: string; kind: string; mode: string }> }
    const regionScreens = new Set(['chat', 'usage'])
    for (const mode of validated.modes) {
      expect(mode.mode, `${mode.name} 的判定模式`).toBe(
        regionScreens.has(mode.screen) ? 'regions' : 'full_page',
      )
    }
    const chatStates = validated.modes.filter(
      (item) => item.screen === 'chat' && item.kind === 'state',
    )
    const usageStates = validated.modes.filter(
      (item) => item.screen === 'usage' && item.kind === 'state',
    )
    expect(chatStates.length).toBeGreaterThan(0)
    expect(usageStates.length).toBeGreaterThan(0)
    expect(chatStates.every((item) => item.mode === 'regions')).toBe(true)
    expect(usageStates.every((item) => item.mode === 'regions')).toBe(true)
    // 关键态不允许单独声明区域契约，避免同一屏里区域/全页两套口径混用
    for (const state of states) {
      expect(Object.hasOwn(state, 'regions'), `${state.name} 不得单独声明 regions`).toBe(false)
      expect(Object.hasOwn(state, 'ignore'), `${state.name} 不得单独声明 ignore`).toBe(false)
    }
    // 差分脚本只通过统一入口判定：两条比对路径都走 evaluateImages，不直接调全页 diffPixels
    const diffSource = readFileSync(join(REPO, 'scripts/visual_diff_changed.mjs'), 'utf8')
    expect(diffSource).not.toMatch(/\bdiffPixels\b/)
    expect(diffSource).toContain('evaluateImages')
    expect(diffSource).toContain('comparisonModeForScreen')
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
    // 注册表同理：基线提交若还没有关键态登记，不拨回当前注册表就会少采关键态，比对端缺图 exit 3。
    expect(workflow, '基线段要恢复当前脚本').toMatch(/git checkout HEAD -- scripts/)
    expect(workflow, '基线段要恢复当前注册表').toMatch(
      /git checkout HEAD -- scripts \.github docs\/visual_baselines\/pages\/screens\.json/,
    )
  })
})
