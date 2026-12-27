// @vitest-environment node
/**
 * 色彩空间守卫（P2）：颜色令牌必须是「sRGB 回退 + oklch 覆盖」成对出现，且两条描述同一颗色。
 *
 * 为什么需要它：双声明最危险的失效是「两条各改各的」——有人只改了 hex，浏览器支持 oklch 时
 * 仍取旧色，改了等于没改；或者只改 oklch，老浏览器拿到另一个色。这里同时校验结构与等价性，
 * 并把调色板阶梯钉在「已求解」状态（重算脚本再跑一遍必须无事可做）。
 *
 * 数据源是生成产物 tokens.css 与令牌源 design_tokens.json，两者都由生成器串起来：
 * 前者证明产物成对，后者证明源已收敛。
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { oklchToRgba } from './color_contrast'

const REPO = join(__dirname, '..', '..', '..', '..')
const CSS = readFileSync(join(REPO, 'apps/web/src/styles/tokens.css'), 'utf8')

const BLOCKS: Record<string, string> = {
  light: CSS.match(/:root(?:,\s*:root\[data-theme=["']light["']\])?\s*\{([^}]*)\}/)?.[1] ?? '',
  dark: CSS.match(/:root\[data-theme=["']dark["']\]\s*\{([^}]*)\}/)?.[1] ?? '',
}

interface Declaration {
  name: string
  value: string
}

function declarations(block: string): Declaration[] {
  return Array.from(block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)).map((match) => ({
    name: match[1] ?? '',
    value: (match[2] ?? '').trim(),
  }))
}

const isSrgb = (value: string) => /^(#[0-9a-f]{3}|#[0-9a-f]{6}|rgba?\()/i.test(value)
const isOklch = (value: string) => value.startsWith('oklch(')

function srgbChannels(value: string): number[] {
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hex) {
    const body = hex[1] ?? ''
    const full =
      body.length === 3
        ? body
            .split('')
            .map((char) => char + char)
            .join('')
        : body
    return [0, 2, 4].map((offset) => Number.parseInt(full.slice(offset, offset + 2), 16))
  }
  const rgb = value.match(/^rgba?\(([^)]+)\)$/i)
  if (rgb) {
    const parts = (rgb[1] ?? '').split(/[,/]/).map((part) => Number.parseFloat(part.trim()))
    return parts.slice(0, 3)
  }
  throw new Error(`not an sRGB colour: ${value}`)
}

function oklchChannels(value: string): { rgb: number[]; alpha: number } {
  const match = value.match(
    /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:deg)?\s*(?:\/\s*([\d.]+))?\s*\)$/i,
  )
  if (!match) throw new Error(`not an oklch colour: ${value}`)
  const [, l, c, h, alpha] = match
  const rgb = oklchToRgba(
    Number.parseFloat(l ?? '0'),
    Number.parseFloat(c ?? '0'),
    Number.parseFloat(h ?? '0'),
  )
  return { rgb: [rgb.r, rgb.g, rgb.b], alpha: alpha === undefined ? 1 : Number.parseFloat(alpha) }
}

describe.each(['light', 'dark'] as const)('%s 主题的颜色令牌成对声明', (theme) => {
  it('每个颜色令牌都有 oklch 覆盖，且紧跟在 sRGB 回退之后', () => {
    const list = declarations(BLOCKS[theme] ?? '')
    const problems: string[] = []
    for (let index = 0; index < list.length; index += 1) {
      const current = list[index] as Declaration
      if (!isSrgb(current.value)) continue
      // 下一行必须同名、且是 oklch；否则浏览器要么拿不到 oklch，要么覆盖到别的令牌。
      const next = list[index + 1]
      if (!next || next.name !== current.name || !isOklch(next.value)) {
        problems.push(`${current.name}: ${current.value} 之后没有紧跟同名 oklch 声明`)
      }
    }
    expect(problems, `${theme} 主题存在未成对的颜色声明`).toEqual([])
  })

  it('sRGB 与 oklch 描述同一颗色（通道差 ≤ 1/255）', () => {
    const list = declarations(BLOCKS[theme] ?? '')
    const problems: string[] = []
    for (let index = 0; index < list.length - 1; index += 1) {
      const current = list[index] as Declaration
      const next = list[index + 1] as Declaration
      if (!isSrgb(current.value) || next.name !== current.name || !isOklch(next.value)) continue
      const left = srgbChannels(current.value)
      const right = oklchChannels(next.value)
      const worst = Math.max(
        ...left.map((channel, channelIndex) => Math.abs(channel - (right.rgb[channelIndex] ?? 0))),
      )
      if (worst > 1) {
        problems.push(`${current.name}: ${current.value} vs ${next.value} 最大通道差 ${worst}`)
      }
      const alphaMatch = current.value.match(/rgba\([^)]*,\s*([\d.]+)\s*\)/i)
      const srgbAlpha = alphaMatch ? Number.parseFloat(alphaMatch[1] ?? '1') : 1
      if (Math.abs(srgbAlpha - right.alpha) > 0.001) {
        problems.push(`${current.name}: alpha ${srgbAlpha} vs ${right.alpha}`)
      }
    }
    expect(problems, `${theme} 主题双声明两条不等价`).toEqual([])
  })
})

describe('调色板阶梯处于已求解状态', () => {
  const report = JSON.parse(
    execFileSync(process.execPath, [join(REPO, 'scripts/oklch_palette_recompute.mjs'), '--json'], {
      cwd: REPO,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    }),
  ) as {
    summary: { changed: number; maxDelta: number; notMonotonic: string[]; falseStepsAfter: number }
  }

  it('重算脚本再跑一遍无事可做（幂等，防「改色不留痕」）', () => {
    expect(report.summary.changed).toBe(0)
  })

  it('没有假档位，且每族明度严格单调', () => {
    expect(report.summary.falseStepsAfter).toBe(0)
    expect(report.summary.notMonotonic).toEqual([])
  })

  it('单档累计改动仍在 ΔE 预算内', () => {
    expect(report.summary.maxDelta).toBeLessThanOrEqual(5)
  })
})
