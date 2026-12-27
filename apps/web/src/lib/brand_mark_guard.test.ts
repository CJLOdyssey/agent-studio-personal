import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import {
  BRAND_FAVICON,
  BRAND_GLYPH,
  BRAND_GLYPH_INTRINSIC,
  BRAND_MARK_SIZES,
  BRAND_NAME,
  BRAND_WORDMARK,
  BRAND_WORDMARK_COLORS,
  BRAND_WORDMARK_INTRINSIC,
} from './brand'

/**
 * 品牌单一源守卫。
 *
 * 背景（真实经过）：产品负责人 2026-12-24 上传的正式字标是 496×85 位图
 * （深海军蓝 + 品牌蓝双色，字标写作「Agentstudio」）。2026-12-26 统一品牌时
 * 把这份位图当历史包袱整套删除、换成自绘 SVG 图形 + 文本字标，随后又改成
 * 实底四角星，三次都与验收件不同。结论：位图字标是唯一正式资产，改版只能换
 * 文件本身，不能让代码里长出第二、第三套图形。
 *
 * 口径：
 * 1. 字标资源只在 `public/brand/`，内容用 sha256 冻结（=验收件指纹）；
 * 2. 尺寸、色值、路径只在 `lib/brand.ts` 声明，渲染只在 `brand_mark.tsx` 一处；
 * 3. 深色版色值必须等于深色主题令牌（不允许手写第三套色）；
 * 4. 标签页图标由字标图形标裁切产生，`index.html` 必须引用同一批路径；
 * 5. 品牌名文本只有 `AgentStudio` 一种写法，位图不得再被文本拼接重复。
 */
const WEB_ROOT = resolve(__dirname, '..', '..')
const SRC_DIR = resolve(WEB_ROOT, 'src')
const PUBLIC_DIR = resolve(WEB_ROOT, 'public')
const BRAND_DIR = resolve(PUBLIC_DIR, 'brand')
const INDEX_HTML = resolve(WEB_ROOT, 'index.html')
const TOKENS = resolve(SRC_DIR, 'styles/tokens.css')
const RENDERER = resolve(SRC_DIR, 'components/ui/brand_mark.tsx')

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

/** 只审代码，不审注释：注释必须能写出历史来由与旧写法。 */
function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/** PNG 固有尺寸直接读 IHDR，不引入解码依赖。 */
function pngSize(file: string): { width: number; height: number } {
  const buffer = readFileSync(file)
  expect(buffer.subarray(1, 4).toString('ascii')).toBe('PNG')
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

function tokenBlock(selector: string): Record<string, string> {
  const css = text(TOKENS)
  const start = css.indexOf(selector)
  expect(start).toBeGreaterThan(-1)
  const open = css.indexOf('{', start)
  const end = css.indexOf('}', open)
  const body = css.slice(open + 1, end)
  // 颜色令牌现在是双声明（sRGB 回退 + oklch 覆盖）。品牌色是十六进制常量，这里比的是
  // sRGB 身份，所以只收 hex/rgba 那一档，跳过 oklch 覆盖值。
  const out: Record<string, string> = {}
  for (const match of body.matchAll(/(--as-[a-z-]+):\s*([^;]+);/g)) {
    const value = (match[2] ?? '').trim()
    if (value.startsWith('oklch(')) continue
    out[match[1] ?? ''] = value
  }
  return out
}

describe('品牌单一源（位图字标）', () => {
  it('字标两版存在于 public/brand 且指纹与声明一致', () => {
    for (const variant of [BRAND_WORDMARK.light, BRAND_WORDMARK.dark]) {
      const file = resolve(PUBLIC_DIR, variant.src.replace(/^\//, ''))
      expect(sha256(file)).toBe(variant.sha256)
    }
  })

  it('字标两版固有尺寸相同且等于声明值', () => {
    for (const variant of [BRAND_WORDMARK.light, BRAND_WORDMARK.dark]) {
      const file = resolve(PUBLIC_DIR, variant.src.replace(/^\//, ''))
      expect(pngSize(file)).toEqual({
        width: BRAND_WORDMARK_INTRINSIC.width,
        height: BRAND_WORDMARK_INTRINSIC.height,
      })
    }
  })

  it('深色版字标色值与深色主题令牌一致，不另立第三套色', () => {
    const dark = tokenBlock(':root[data-theme="dark"] {')
    expect(BRAND_WORDMARK_COLORS.dark.ink).toBe(dark['--as-color-text-primary'])
    expect(BRAND_WORDMARK_COLORS.dark.accent).toBe(dark['--as-color-accent'])
  })

  it('浅色版深海军蓝是品牌专有色，不得被正文色令牌顶替', () => {
    const light = tokenBlock(':root, :root[data-theme="light"] {')
    expect(BRAND_WORDMARK_COLORS.light.ink).not.toBe(light['--as-color-text-primary'])
  })

  it('标签页图标与字标同源：文件在、尺寸一致、index.html 三条引用齐全', () => {
    for (const icon of [BRAND_FAVICON.light, BRAND_FAVICON.dark, BRAND_FAVICON.touch]) {
      const file = resolve(PUBLIC_DIR, icon.src.replace(/^\//, ''))
      expect(sha256(file)).toBe(icon.sha256)
      expect(pngSize(file)).toEqual({ width: icon.size, height: icon.size })
    }
    const html = text(INDEX_HTML)
    for (const icon of [BRAND_FAVICON.light, BRAND_FAVICON.dark, BRAND_FAVICON.touch]) {
      expect(html).toContain(`href="${icon.src}"`)
    }
    // 深浅两版必须按系统主题分流，否则深色浏览器栏上的海军蓝图形不可见。
    expect(html).toContain('media="(prefers-color-scheme: dark)"')
    expect(html).toContain('media="(prefers-color-scheme: light)"')
  })

  it('品牌位图只允许出现在 public/brand，别处不得再存第二套', () => {
    const stray: string[] = []
    const scan = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry)
        if (full === BRAND_DIR) continue
        if (statSync(full).isDirectory()) scan(full)
        else if (/\.(png|jpe?g|webp|gif|svg)$/i.test(entry) && /brand|logo|favicon/i.test(entry)) {
          stray.push(relative(PUBLIC_DIR, full))
        }
      }
    }
    scan(PUBLIC_DIR)
    expect(stray).toEqual([])
  })

  it('资源路径只在数据源出现一次，渲染方必须引用常量', () => {
    for (const src of [
      BRAND_WORDMARK.light.src,
      BRAND_WORDMARK.dark.src,
      BRAND_GLYPH.light.src,
      BRAND_GLYPH.dark.src,
    ]) {
      const holders = SOURCE_FILES.filter((file) => code(file).includes(src)).map((file) =>
        relative(SRC_DIR, file),
      )
      expect(holders).toEqual(['lib/brand.ts'])
    }
    const renderer = code(RENDERER)
    expect(renderer).toMatch(/BRAND_WORDMARK/)
    expect(renderer).toMatch(/BRAND_GLYPH/)
    expect(renderer).toMatch(/asset\.light\.src/)
    expect(renderer).toMatch(/asset\.dark\.src/)
  })

  it('折叠导轨的方形件是同一图形标裁切物，指纹与尺寸受冻结', () => {
    for (const variant of [BRAND_GLYPH.light, BRAND_GLYPH.dark]) {
      const file = resolve(PUBLIC_DIR, variant.src.replace(/^\//, ''))
      expect(sha256(file)).toBe(variant.sha256)
      expect(pngSize(file)).toEqual({
        width: BRAND_GLYPH_INTRINSIC,
        height: BRAND_GLYPH_INTRINSIC,
      })
    }
    // 导轨 `--as-sidebar-width-collapsed` 为 64px：方形件两侧必须留得下边距。
    expect(BRAND_MARK_SIZES.rail * 2).toBeLessThan(64)
    const renderer = code(RENDERER)
    expect(renderer).toMatch(/variant === 'glyph'/)
    expect(renderer).toMatch(/data-brand-variant=/)
  })

  it('对话空态用品牌图形标，不再出现与品牌无关的星形替代物', () => {
    const chatPage = text(resolve(SRC_DIR, 'features/chat/chat_page.tsx'))
    expect(chatPage).toMatch(/BrandMark variant="glyph"/)
    expect(chatPage).not.toMatch(/name="spark"/)
    // 空态图形标尺寸只能取档位常量，避免在页面里又写死一个像素值。
    expect(chatPage).toMatch(/size=\{BRAND_MARK_SIZES\.hero\}/)
    expect(BRAND_MARK_SIZES.hero).toBe(40)
  })

  it('渲染方不写死色值、不靠滤镜兜底深色主题', () => {
    const renderer = text(RENDERER)
    expect(renderer).not.toMatch(/#[0-9a-f]{3,8}\b/i)
    expect(renderer).not.toMatch(/filter:\s*[^;]*(invert|hue-rotate)/i)
    expect(renderer).toMatch(/data-brand-asset="light"/)
    expect(renderer).toMatch(/data-brand-asset="dark"/)
  })

  it('字标尺寸只走档位常量，且宽度按固有比例推导', () => {
    expect(Object.values(BRAND_MARK_SIZES).every((value) => value > 0)).toBe(true)
    expect(code(RENDERER)).toMatch(/BRAND_WORDMARK_INTRINSIC/)
  })

  it('品牌名只有一种写法，位图字标不再被文本重复拼接', () => {
    expect(BRAND_NAME).toBe('AgentStudio')
    const wrong = SOURCE_FILES.filter((file) =>
      /Agentstudio|agentStudio|AGENTSTUDIO/.test(code(file)),
    ).map((file) => relative(SRC_DIR, file))
    expect(wrong).toEqual([])
    // 位图已含产品名：渲染方若再拼一段文本，一行里会出现两次名称。
    expect(code(RENDERER)).not.toContain('data-brand-wordmark')
  })
})
