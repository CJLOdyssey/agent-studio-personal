import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { BRAND_MARK_COLORS, BRAND_MARK_GEOMETRY, BRAND_NAME } from './brand'

/**
 * 品牌单一源守卫。
 *
 * 背景（改造前实测）：同一产品并存三套品牌视觉——登录注册页与协议页用
 * `public/agentstudio_logo.png`（496×85 位图，字标写作「Agentstudio」，
 * 深蓝硬编码，且深色主题必须再存一份 `_dark` 副本），应用壳层用内联 SVG 加
 * 文本「AgentStudio」，浏览器 favicon 又是第三种几何。位图字标把大小写、
 * 字重、颜色一起写死，主题一变就跟不上，正是这样漂移出小写 s 的旧字标。
 *
 * 口径：图形几何只有 `lib/brand.ts` 一份、渲染只有 `components/ui/
 * brand_mark.tsx` 一处且只消费令牌、favicon 必须是同一份几何与同一份静态
 * 色值、品牌名文本只有一种写法，位图字标资源不得回潮。
 */
const WEB_ROOT = resolve(__dirname, '..', '..')
const SRC_DIR = resolve(WEB_ROOT, 'src')
const PUBLIC_DIR = resolve(WEB_ROOT, 'public')
const FAVICON = resolve(PUBLIC_DIR, 'favicon.svg')

const SKIP_DIRS = new Set(['node_modules', 'dist', 'coverage'])
const SELF = 'brand_mark_guard.test.ts'

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (entry !== SELF) out.push(full)
  }
  return out
}

const SOURCE_FILES = walk(SRC_DIR).filter((file) => /\.(tsx?|css)$/.test(file))

function text(file: string): string {
  return readFileSync(file, 'utf8')
}

/** 只审代码，不审注释：注释里的历史说明必须能写出旧名，否则无法解释来由。 */
function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const RENDERER = resolve(SRC_DIR, 'components/ui/brand_mark.tsx')

describe('品牌单一源', () => {
  it('favicon 与品牌几何同源，逐项一致', () => {
    const svg = text(FAVICON)
    const G = BRAND_MARK_GEOMETRY
    expect(svg).toContain(`viewBox="${G.viewBox}"`)
    expect(svg).toContain(`width="${G.tile.width}"`)
    expect(svg).toContain(`height="${G.tile.height}"`)
    expect(svg).toContain(`rx="${G.tile.radius}"`)
    expect(svg).toContain(G.star.d)
    expect(svg).toContain(G.starSmall.d)
  })

  it('favicon 的静态色值与品牌色常量一致，且不依赖 CSS 变量', () => {
    const svg = text(FAVICON)
    // 标签页图标在应用样式之外渲染，写 var() 会直接失效成透明或黑块。
    expect(svg).not.toContain('var(')
    const fills = [...svg.matchAll(/fill="(#[0-9a-f]{6})"/gi)].map((match) =>
      (match[1] ?? '').toLowerCase(),
    )
    expect(new Set(fills)).toEqual(new Set([BRAND_MARK_COLORS.tile, BRAND_MARK_COLORS.glyph]))
  })

  it('品牌几何字面只允许出现在数据源，渲染方必须引用它', () => {
    const holders = SOURCE_FILES.filter((file) => {
      const source = code(file)
      return (
        source.includes(BRAND_MARK_GEOMETRY.star.d) ||
        source.includes(BRAND_MARK_GEOMETRY.starSmall.d)
      )
    }).map((file) => relative(SRC_DIR, file))
    // 几何只准有一份字面（lib/brand.ts）；渲染方复制字面即视为第二套标识。
    expect(holders).toEqual(['lib/brand.ts'])
    const renderer = code(RENDERER)
    expect(renderer).toMatch(/BRAND_MARK_GEOMETRY/)
    expect(renderer).toContain('G.star.d')
    expect(renderer).toContain('G.starSmall.d')
  })

  it('不再存在位图字标资源，也没有任何地方引用它', () => {
    const bitmaps = readdirSync(PUBLIC_DIR).filter((name) =>
      /logo.*\.(png|jpe?g|webp)$/i.test(name),
    )
    expect(bitmaps).toEqual([])
    const refs = SOURCE_FILES.filter((file) =>
      /agentstudio_logo|logo_light|logo_dark/i.test(code(file)),
    ).map((file) => relative(SRC_DIR, file))
    expect(refs).toEqual([])
  })

  it('品牌不靠滤镜兜底深色主题', () => {
    const filtered = SOURCE_FILES.filter((file) =>
      /filter:\s*[^;]*(invert|hue-rotate)/i.test(code(file)),
    ).map((file) => relative(SRC_DIR, file))
    // 允许图片/图标做非品牌性滤镜的前提是不含品牌类选择器；品牌类已随位图删除。
    expect(filtered.filter((file) => /brand|logo/i.test(text(file)))).toEqual([])
  })

  it('品牌名只有一种写法，界面文本不得写成 Agentstudio', () => {
    expect(BRAND_NAME).toBe('AgentStudio')
    const wrong = SOURCE_FILES.filter((file) =>
      /Agentstudio|agentStudio|AGENTSTUDIO/.test(code(file)),
    ).map((file) => relative(SRC_DIR, file))
    expect(wrong).toEqual([])
  })

  it('品牌图形不写假渐变：着色只走令牌', () => {
    const mark = text(RENDERER)
    expect(mark).not.toMatch(/linearGradient|radialGradient/)
    expect(mark).toMatch(/var\(--as-color-accent-solid\)/)
    expect(mark).toMatch(/var\(--as-color-text-on-accent\)/)
    expect(mark).not.toMatch(/#[0-9a-f]{3,8}\b/i)
  })
})
