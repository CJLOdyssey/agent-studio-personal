// @vitest-environment node
/**
 * Container query guard (U-15).
 *
 * 内容区自适应只有一种写法：`@container page (...)` 按「页面内容区实际可用宽度」判定。
 * 窗口宽度媒体查询是内容区之外的东西（主壳自身、认证页、视口级浮层）才允许的写法，
 * 且必须逐条登记理由——否则谁会以“临时起来”为名把窗口查询塞回页面里。
 *
 * P3 采用**试点清单**：只有登记在 `CONTAINER_PILOT` 里的页面容器化，其余页面继续按窗口三档、
 * 视觉零变化（用户逐屏拍板的结果，见 `docs/ui_system_spec.md` 5.4）。因此本守卫两侧都管：
 * 清单内不得再出现窗口宽度查询，清单外不得出现 `@container`——否则双轨会变成随便写。
 *
 * 期望值取自 `docs/design_tokens.json` 的 `layout.container`，不取自被测 CSS；
 * 新增档位先改令牌再改样式。`min-width` 用档位 + 1（与 `max-width` 精确互补，不留重叠或缝隙）。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { loadFlatTokens } from './token_source'

const SRC_ROOT = new URL('..', import.meta.url).pathname

const tokens = loadFlatTokens()
const TIERS = Object.values(tokens.layout.container)
  .map((value) => Number.parseInt(value, 10))
  .sort((a, b) => a - b)

const CONTAINER_NAME = 'page'
const DEFINITION_FILE = 'components/layout/app_shell.module.css'

/**
 * 容器化试点清单：与 `components/layout/app_shell.tsx` 的 `PAGE_CONTAINER_ROUTES` 一一对应。
 * 进清单 = 该页按内容区可用宽度换档（会动视觉，必须逐屏截图拍板）。
 */
const CONTAINER_PILOT: Record<string, string> = {
  'features/knowledge/knowledge.module.css': '知识库列表与详情（试点第一屏，2026-12-27 拍板）',
  'features/usage/usage_page.module.css': '用量统计（试点第二屏，2026-12-27 拍板）',
}

/**
 * 页面级档位只剩两种合法归属：进试点清单按内容区换档，或永久按窗口三档。
 * 下面 9 个文件属于后者——它们的证据不是「先这样」，而是内容区宽度非单调这条几何事实
 * （1024 视口内容 696px，768 视口内容 728px），任何容器阈值都会翻转其中一侧。
 */
const PAGE_TIER_FILES = [
  'features/agents/agents.module.css',
  'features/models/models_page.module.css',
  'features/notifications/notifications_page.module.css',
  'features/resources/resources.module.css',
  'features/workspace/workspace.module.css',
  'pages/audit_page.module.css',
  'pages/legal_page.module.css',
  'pages/pending_deletion_page.module.css',
  'pages/settings_page.module.css',
]

/** 与 `app_shell.tsx` 的 `PAGE_CONTAINER_ROUTES` 同源的前缀，供一致性断言使用。 */
const PILOT_ROUTE_PREFIXES = ['/knowledge', '/usage']

/**
 * 允许保留窗口宽度媒体查询的文件。每条都要写清“为什么内容区容器判定不了它”，
 * 空理由会被断言拦住——豁免不是免死金牌，是登记在案的例外。
 */
const WINDOW_QUERY_EXEMPTIONS: Record<string, string> = {
  'components/layout/app_shell.module.css':
    '主壳自身：侧栏与内容区内距就定义在内容区外层，只能按窗口判定',
  'styles/auth.css': '认证页在主壳之外，页面几何直接等于视口',
  'components/ui/modal.module.css': '全屏弹窗已 portal 到 body，几何按视口而非内容区',
  'components/ui/toast.module.css': '吐司容器已 portal 到 body，几何按视口',
  'components/ui/ui.module.css': '按指针/触控设备判定控件尺寸，不随容器宽度',
  'features/agents/agent_trial_panel.module.css': '试运行浮层按视口定位，页面未容器化',
  'features/chat/chat_page.module.css': '对话页内容区无内距且 max-width:none，容器宽恒等于视口宽',
  'features/agents/agents.module.css':
    '永久窗口三档：内容区宽度对窗口宽度非单调（1024 视口内容仅 696px，768 视口反而 728px），任何容器阈值都会让 1024 或 768 之一翻转，无法像素等价',
  'features/models/models_page.module.css':
    '永久窗口三档：内容区宽度对窗口宽度非单调（1024 视口内容仅 696px，768 视口反而 728px），任何容器阈值都会让 1024 或 768 之一翻转，无法像素等价',
  'features/notifications/notifications_page.module.css':
    '永久窗口三档：内容区宽度对窗口宽度非单调（1024 视口内容仅 696px，768 视口反而 728px），任何容器阈值都会让 1024 或 768 之一翻转，无法像素等价',
  'features/resources/resources.module.css':
    '永久窗口三档：内容区宽度对窗口宽度非单调（1024 视口内容仅 696px，768 视口反而 728px），任何容器阈值都会让 1024 或 768 之一翻转，无法像素等价',
  'features/workspace/workspace.module.css':
    '永久窗口三档：内容区宽度对窗口宽度非单调（1024 视口内容仅 696px，768 视口反而 728px），任何容器阈值都会让 1024 或 768 之一翻转，无法像素等价',
  'pages/audit_page.module.css':
    '永久窗口三档：内容区宽度对窗口宽度非单调（1024 视口内容仅 696px，768 视口反而 728px），任何容器阈值都会让 1024 或 768 之一翻转，无法像素等价',
  'pages/legal_page.module.css':
    '永久窗口三档：内容区宽度对窗口宽度非单调（1024 视口内容仅 696px，768 视口反而 728px），任何容器阈值都会让 1024 或 768 之一翻转，无法像素等价',
  'pages/pending_deletion_page.module.css':
    '永久窗口三档：内容区宽度对窗口宽度非单调（1024 视口内容仅 696px，768 视口反而 728px），任何容器阈值都会让 1024 或 768 之一翻转，无法像素等价',
  'pages/settings_page.module.css':
    '永久窗口三档：内容区宽度对窗口宽度非单调（1024 视口内容仅 696px，768 视口反而 728px），任何容器阈值都会让 1024 或 768 之一翻转，无法像素等价',
}

export interface CssFile {
  file: string
  css: string
}

export type ViolationKind =
  | 'window-query'
  | 'container-outside-pilot'
  | 'unknown-container'
  | 'bad-tier'
  | 'missing-container-name'
  | 'missing-container-type'

export interface Violation {
  file: string
  kind: ViolationKind
  detail: string
}

const MEDIA_WIDTH = /@media\s*\(\s*(?:max|min)-width:\s*\d+px\s*\)/g
const CONTAINER_QUERY = /@container\s+([\w-]+)?\s*\(\s*(max|min)-width:\s*(\d+)px\s*\)/g
const CONTAINER_NAME_DECL = /container-name:\s*([\w-]+)/g
const CONTAINER_TYPE_DECL = /container-type:\s*([\w-]+)/g

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

export function auditContainerQueries(
  files: CssFile[],
  options: {
    exemptions?: Record<string, string>
    pilot?: Record<string, string>
    containerName?: string
    definitionFile?: string
    tiers?: number[]
  } = {},
): Violation[] {
  const exemptions = options.exemptions ?? WINDOW_QUERY_EXEMPTIONS
  const pilot = options.pilot ?? CONTAINER_PILOT
  const containerName = options.containerName ?? CONTAINER_NAME
  const definitionFile = options.definitionFile ?? DEFINITION_FILE
  const tiers = options.tiers ?? TIERS
  const maxAllowed = new Set(tiers)
  const minAllowed = new Set(tiers.map((tier) => tier + 1))

  const violations: Violation[] = []
  const declaredNames = new Set<string>()
  let declaresInlineSize = false

  for (const { file, css } of files) {
    const text = stripComments(css)

    for (const match of text.matchAll(MEDIA_WIDTH)) {
      if (!exemptions[file]) {
        violations.push({
          file,
          kind: 'window-query',
          detail: `${match[0]} —— 试点内页面请用 @container ${containerName} (...)；试点外或容器判定不了的场景请在白名单登记理由`,
        })
      }
    }

    for (const match of text.matchAll(CONTAINER_QUERY)) {
      const [, name, direction, rawValue] = match
      if (!pilot[file]) {
        violations.push({
          file,
          kind: 'container-outside-pilot',
          detail: `${match[0]} —— 该文件不在容器化试点清单里；容器化会改变 1024–1155 档的版面，必须逐屏拍板后登记`,
        })
      }
      if (name !== containerName) {
        violations.push({
          file,
          kind: 'unknown-container',
          detail: `${match[0]} —— 容器名必须是 ${containerName}`,
        })
      }
      const value = Number.parseInt(rawValue ?? '', 10)
      const allowed = direction === 'min' ? minAllowed : maxAllowed
      if (!allowed.has(value)) {
        violations.push({
          file,
          kind: 'bad-tier',
          detail: `${match[0]} —— ${direction}-width 只允许 ${[...allowed].sort((a, b) => a - b).join('/')}px（来自 layout.container 令牌）`,
        })
      }
    }

    for (const match of text.matchAll(CONTAINER_NAME_DECL)) declaredNames.add(match[1] ?? '')
    if (file === definitionFile) {
      for (const match of text.matchAll(CONTAINER_TYPE_DECL)) {
        if (match[1] === 'inline-size') declaresInlineSize = true
      }
      if (!declaresInlineSize) {
        violations.push({
          file,
          kind: 'missing-container-type',
          detail: `${file} 必须声明 container-type: inline-size，否则 @container 宽度查询静默失效`,
        })
      }
    }
  }

  if (!declaredNames.has(containerName)) {
    violations.push({
      file: definitionFile,
      kind: 'missing-container-name',
      detail: `全仓没有 container-name: ${containerName} —— @container 查询会静默不命中`,
    })
  }

  return violations
}

function cssFiles(root: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const full = join(root, entry.name)
    if (entry.isDirectory()) out.push(...cssFiles(full))
    else if (entry.name.endsWith('.css')) out.push(full)
  }
  return out
}

function realFiles(): CssFile[] {
  return cssFiles(SRC_ROOT).map((absolute) => ({
    file: absolute.slice(SRC_ROOT.length),
    css: readFileSync(absolute, 'utf8'),
  }))
}

describe('container query guard', () => {
  it('全仓容器查询与窗口查询都在登记的轨道上', () => {
    const violations = auditContainerQueries(realFiles())
    expect(violations).toEqual([])
  })

  it('试点清单里的页面确实在用容器查询（防止守卫空转）', () => {
    const files = realFiles()
    for (const file of Object.keys(CONTAINER_PILOT)) {
      const entry = files.find((item) => item.file === file)
      expect(entry, `试点文件不存在：${file}`).toBeTruthy()
      expect(
        /@container\s+page\s*\(/.test(stripComments(entry?.css ?? '')),
        `${file} 未使用容器查询`,
      ).toBe(true)
    }
  })

  it('试点清单与路由开关同源', () => {
    const shell = readFileSync(join(SRC_ROOT, 'components/layout/app_shell.tsx'), 'utf8')
    const routes = [...shell.matchAll(/'(\/[a-z-]+)'/g)].map((m) => m[1])
    for (const prefix of PILOT_ROUTE_PREFIXES) {
      expect(routes, `app_shell 的 PAGE_CONTAINER_ROUTES 缺少 ${prefix}`).toContain(prefix)
    }
    expect(Object.keys(CONTAINER_PILOT)).toHaveLength(PILOT_ROUTE_PREFIXES.length)
  })

  it('白名单与试点清单的文件存在且理由非空', () => {
    const files = new Set(realFiles().map(({ file }) => file))
    for (const [file, reason] of Object.entries({
      ...WINDOW_QUERY_EXEMPTIONS,
      ...CONTAINER_PILOT,
    })) {
      expect(files.has(file), `清单路径写错会让判据失效：${file}`).toBe(true)
      expect(reason.length, `清单必须写理由：${file}`).toBeGreaterThan(10)
    }
  })

  it('窗口三档是定论，不是待办：理由必须量化且不得出现可撤销措辞', () => {
    // 「暂不/暂时/待定」这类措辞会让逻辑双轨永远悬着——两年后没人知道还算不算数。
    // 要么容器化（进试点清单并逐屏拍板），要么给出数学依据写成永久口径。
    const hedge = /暂不|暂时|待定|以后再说|条件成熟/
    for (const [file, reason] of Object.entries(WINDOW_QUERY_EXEMPTIONS)) {
      expect(hedge.test(reason), `${file} 的理由含可撤销措辞`).toBe(false)
    }
    for (const file of PAGE_TIER_FILES) {
      const reason = WINDOW_QUERY_EXEMPTIONS[file]
      expect(reason, `${file} 没有登记窗口三档定论`).toBeTruthy()
      expect(reason, `${file} 未给出非单调的量化依据`).toContain('非单调')
      expect(reason, `${file} 未给出具体像素值`).toMatch(/696|728/)
    }
  })

  it('负向探针：未登记的窗口查询会被拦下', () => {
    const violations = auditContainerQueries(
      [
        {
          file: 'features/demo/demo.module.css',
          css: '@media (max-width: 1023px) { .a { color: red } }',
        },
      ],
      { exemptions: {} },
    )
    expect(violations.map((v) => v.kind)).toContain('window-query')
  })

  it('负向探针：登记过的窗口查询放行', () => {
    const violations = auditContainerQueries(
      [
        {
          file: 'features/demo/demo.module.css',
          css: '@media (max-width: 767px) { .a { color: red } }',
        },
      ],
      { exemptions: { 'features/demo/demo.module.css': '演示用例外，理由是这条豁免只对探针生效' } },
    )
    expect(violations.filter((v) => v.kind === 'window-query')).toEqual([])
  })

  it('负向探针：试点外的文件偷用容器查询会被拦下', () => {
    const violations = auditContainerQueries([
      {
        file: 'features/demo/demo.module.css',
        css: '@container page (max-width: 727px) { .a { color: red } }',
      },
    ])
    expect(violations.map((v) => v.kind)).toContain('container-outside-pilot')
  })

  it('负向探针：非令牌档位会被拦下', () => {
    const violations = auditContainerQueries([
      {
        file: 'features/demo/demo.module.css',
        css: '@container page (max-width: 768px) { .a { color: red } }',
      },
    ])
    expect(violations.map((v) => v.kind)).toContain('bad-tier')
  })

  it('负向探针：容器名写错会被拦下', () => {
    const violations = auditContainerQueries([
      {
        file: 'features/demo/demo.module.css',
        css: '@container body (max-width: 727px) { .a { color: red } }',
      },
    ])
    expect(violations.map((v) => v.kind)).toContain('unknown-container')
  })

  it('负向探针：容器定义缺 container-type 时按静默失效拦下', () => {
    const violations = auditContainerQueries(
      [
        {
          file: 'components/layout/app_shell.module.css',
          css: '.content { container-name: page; }',
        },
        {
          file: 'features/demo/demo.module.css',
          css: '@container page (max-width: 727px) { .a { color: red } }',
        },
      ],
      { definitionFile: 'components/layout/app_shell.module.css' },
    )
    expect(violations.map((v) => v.kind)).toContain('missing-container-type')
  })
})
