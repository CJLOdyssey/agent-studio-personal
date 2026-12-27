#!/usr/bin/env node
/**
 * 对比度双轨报告：WCAG 2.2 AA（合规底线）＋ APCA（设计判据）。
 *
 * 为什么需要两条轨：WCAG 2 的对比度公式基于 2008 年的 sRGB 相对亮度，给深色模式、
 * 中等亮度彩色文字的系统性偏差——同一条 4.5:1 的浅字深底，在深色界面上读起来明显更吃力。
 * APCA 按显示伽马做感知估计并区分极性，能指出「合规但难读」的配对。反过来 APCA 不是规范，
 * 不能拿它替代合规判定。所以：AA 是红线，APCA 是取色判据，冲突时以 WCAG 为准并登记差异。
 *
 * 数据来源是生成产物 `apps/web/src/styles/tokens.css`（含 oklch 覆盖值），不是令牌源文件：
 * 报告要描述「浏览器实际拿到的颜色」，中间隔一层生成器就必须以产物为准。
 *
 * 用法：
 *   node scripts/contrast_track_report.mjs            # 打印并写报告
 *   node scripts/contrast_track_report.mjs --check     # 只校验已提交报告是否过期
 *   node scripts/contrast_track_report.mjs --json      # 机器可读
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apcaLc, oklchToHex, wcagRatio } from './oklch_color.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
const CSS_PATH = join(REPO, 'apps/web/src/styles/tokens.css')
const REPORT_MD = join(REPO, 'docs/contrast_report.md')
const REPORT_JSON = join(REPO, 'docs/contrast_report.json')
const CHECK = process.argv.includes('--check')
const JSON_OUT = process.argv.includes('--json')

const AA_NORMAL = 4.5
const AA_LARGE = 3

/** APCA 判据分档：正文舒适线 75、次级/大字 60、非文本与大号 45。 */
const APCA_BODY = 75
const APCA_SECONDARY = 60
const APCA_LARGE = 45

/* ---------- 颜色解析 ---------- */

function parseColor(value) {
  const trimmed = value.trim()
  const hex = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hex) {
    const body = hex[1] ?? ''
    const full =
      body.length === 3
        ? body
            .split('')
            .map((char) => char + char)
            .join('')
        : body
    return {
      r: Number.parseInt(full.slice(0, 2), 16),
      g: Number.parseInt(full.slice(2, 4), 16),
      b: Number.parseInt(full.slice(4, 6), 16),
      a: 1,
    }
  }
  const rgb = trimmed.match(/^rgba?\(([^)]+)\)$/i)
  if (rgb) {
    const parts = (rgb[1] ?? '').split(/[,/]/).map((part) => part.trim())
    const [r, g, b, a] = parts
    if (!r || !g || !b) return null
    return {
      r: Number.parseFloat(r),
      g: Number.parseFloat(g),
      b: Number.parseFloat(b),
      a: a === undefined ? 1 : Number.parseFloat(a),
    }
  }
  // oklch(L C H / a)：L 可为百分比
  const oklch = trimmed.match(
    /^oklch\(\s*([\d.]+%?)\s+([\d.]+%?)\s+([\d.]+)(?:deg)?\s*(?:\/\s*([\d.]+%?))?\s*\)$/i,
  )
  if (oklch) {
    const [, lRaw, cRaw, hRaw, aRaw] = oklch
    const L = (lRaw ?? '').endsWith('%')
      ? Number.parseFloat(lRaw) / 100
      : Number.parseFloat(lRaw ?? '0')
    const C = (cRaw ?? '').endsWith('%')
      ? (Number.parseFloat(cRaw) / 100) * 0.4
      : Number.parseFloat(cRaw ?? '0')
    const H = Number.parseFloat(hRaw ?? '0')
    const alpha =
      aRaw === undefined
        ? 1
        : aRaw.endsWith('%')
          ? Number.parseFloat(aRaw) / 100
          : Number.parseFloat(aRaw)
    const hexValue = oklchToHex(L, C, H)
    const body = hexValue.slice(1)
    return {
      r: Number.parseInt(body.slice(0, 2), 16),
      g: Number.parseInt(body.slice(2, 4), 16),
      b: Number.parseInt(body.slice(4, 6), 16),
      a: alpha,
    }
  }
  return null
}

function parseDeclarations(block) {
  const map = new Map()
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    // 同一变量声明两次（hex 回退 + oklch 覆盖）时，后者才是浏览器实际采用的值。
    map.set(match[1] ?? '', (match[2] ?? '').trim())
  }
  return Object.fromEntries(map)
}

const CSS = readFileSync(CSS_PATH, 'utf8')
const lightBlock =
  CSS.match(/:root(?:,\s*:root\[data-theme=["']light["']\])?\s*\{([^}]*)\}/)?.[1] ?? ''
const darkBlock = CSS.match(/:root\[data-theme=["']dark["']\]\s*\{([^}]*)\}/)?.[1] ?? ''
const THEMES = { light: parseDeclarations(lightBlock), dark: parseDeclarations(darkBlock) }

function resolveTheme(name, theme) {
  return THEMES[theme][`--as-color-${name}`] ?? THEMES[theme][`--as-${name}`]
}

function colour(name, theme, seen = 0) {
  const raw = resolveTheme(name, theme)
  if (!raw) throw new Error(`missing token ${name} in ${theme}`)
  const variable = raw.match(/^var\(\s*(--[a-z0-9-]+)/i)
  if (variable) {
    if (seen > 5) throw new Error(`var chain too deep at ${name}`)
    const next = THEMES[theme][variable[1] ?? '']
    if (!next) throw new Error(`unresolved token ${variable[1]}`)
    return colour(variable[1].replace(/^--as-color-/, ''), theme, seen + 1)
  }
  const parsed = parseColor(raw)
  if (!parsed) throw new Error(`cannot parse colour: ${raw} (${name} in ${theme})`)
  return parsed
}

const composite = (front, back) => ({
  r: front.r * front.a + back.r * (1 - front.a),
  g: front.g * front.a + back.g * (1 - front.a),
  b: front.b * front.a + back.b * (1 - front.a),
  a: 1,
})

/* ---------- 配对清单 ---------- */

const SURFACES = [
  'surface',
  'surface-sidebar',
  'surface-raised',
  'surface-elevated',
  'surface-card',
  'surface-hover',
  'surface-pressed',
]
const STATUS_SURFACES = [
  'surface',
  'surface-card',
  'surface-raised',
  'surface-hover',
  'surface-pressed',
]

/** 每条：前景令牌、背景令牌、用途、WCAG 门槛、APCA 门槛（|Lc|）。 */
const PAIRS = [
  // 主文字按正文线（75），次文字按次级线（60）：text-secondary 是「同一句里的次级信息」，
  // 拿正文线卡它就等于要求次级文字和正文一样醒目，分级自相矛盾。以前这里两档共用正文线，
  // 深色主题 5 对、浅色主题 1 对因此被判「未达设计线」，属于分级错误而非配色错误。
  ...SURFACES.map((bg) => ['text-primary', bg, '正文', AA_NORMAL, APCA_BODY]),
  ...SURFACES.map((bg) => ['text-secondary', bg, '次级正文', AA_NORMAL, APCA_SECONDARY]),
  ...SURFACES.map((bg) => ['text-muted', bg, '辅助文字', AA_NORMAL, APCA_SECONDARY]),
  ...SURFACES.map((bg) => ['text-placeholder', bg, '占位符', AA_NORMAL, APCA_LARGE]),
  ...[
    ['text-on-accent', 'accent-solid', '主按钮标签'],
    ['text-on-accent', 'accent-solid-hover', '主按钮标签（悬停）'],
    ['text-on-accent', 'accent-solid-pressed', '主按钮标签（按下）'],
    ['text-on-accent', 'danger-solid', '危险按钮标签'],
    ['text-on-accent', 'danger-solid-hover', '危险按钮标签（悬停）'],
  ].map(([fg, bg, note]) => [fg, bg, note, AA_NORMAL, APCA_SECONDARY]),
  ...['success-text', 'danger-text', 'warning-text'].flatMap((fg) =>
    STATUS_SURFACES.map((bg) => [fg, bg, '状态文字', AA_NORMAL, APCA_SECONDARY]),
  ),
  ...['success', 'danger', 'warning'].map((tone) => [
    `${tone}-text`,
    `${tone}-soft`,
    '着色横幅',
    AA_NORMAL,
    APCA_SECONDARY,
  ]),
  ...['blue', 'green', 'amber', 'purple'].map((tone) => [
    `tone-${tone}-text`,
    `tone-${tone}-soft`,
    '着色标签',
    AA_NORMAL,
    APCA_SECONDARY,
  ]),
  ...SURFACES.flatMap((bg) => [
    ['icon-default', bg, '图标', AA_LARGE, APCA_LARGE],
    ['icon-muted', bg, '次级图标', AA_LARGE, APCA_LARGE],
  ]),
]

function measure(fg, bg, theme) {
  const page = colour('surface', theme)
  const background = composite(colour(bg, theme), page)
  const foreground = composite(colour(fg, theme), background)
  return { wcag: wcagRatio(foreground, background), apca: apcaLc(foreground, background) }
}

const rows = []
for (const theme of ['light', 'dark']) {
  for (const [fg, bg, note, wcagFloor, apcaFloor] of PAIRS) {
    const { wcag, apca } = measure(fg, bg, theme)
    rows.push({
      theme,
      fg,
      bg,
      note,
      wcag: Number(wcag.toFixed(2)),
      wcagFloor,
      wcagPass: wcag >= wcagFloor,
      apca: Number(Math.abs(apca).toFixed(1)),
      apcaSigned: Number(apca.toFixed(1)),
      apcaFloor,
      apcaPass: Math.abs(apca) >= apcaFloor,
    })
  }
}

const wcagFails = rows.filter((row) => !row.wcagPass)
const apcaFails = rows.filter((row) => !row.apcaPass)
const conflicts = rows.filter((row) => row.wcagPass && !row.apcaPass)

const summary = {
  generated_by: 'scripts/contrast_track_report.mjs',
  pairs: rows.length,
  wcag: {
    floor: `AA ${AA_NORMAL}:1 / 大字与非文本 ${AA_LARGE}:1`,
    passed: rows.length - wcagFails.length,
    failed: wcagFails.length,
  },
  apca: {
    floors: { body: APCA_BODY, secondary: APCA_SECONDARY, large: APCA_LARGE },
    passed: rows.length - apcaFails.length,
    failed: apcaFails.length,
  },
  conflicts: conflicts.map((row) => ({
    theme: row.theme,
    fg: row.fg,
    bg: row.bg,
    wcag: row.wcag,
    apca: row.apcaSigned,
  })),
  tokenVersion: CSS.match(/--as-token-version:\s*([^;]+);/)?.[1]?.trim() ?? null,
}

if (JSON_OUT) {
  console.log(JSON.stringify({ summary, rows }, null, 2))
  process.exit(0)
}

const md = []
md.push('# 对比度双轨报告')
md.push('')
md.push('> 生成物，勿手改。`node scripts/contrast_track_report.mjs` 重算并写回；`--check` 判过期。')
md.push('> 数据源是 `apps/web/src/styles/tokens.css`（浏览器实际拿到的值，含 oklch 覆盖）。')
md.push('')
md.push('**两条轨的分工**：WCAG 2.2 AA 是合规红线（4.5:1 正文 / 3:1 大字与非文本），不达标即失败；')
md.push('APCA 是取色判据（正文 75 / 次级 60 / 大字与非文本 45），指出「合规但难读」的配对。')
md.push('两者冲突时以 WCAG 为准，差异逐条登记。')
md.push('')
md.push('## 结论')
md.push('')
md.push('| 轨 | 判据 | 通过 | 失败 |')
md.push('|---|---|---|---|')
md.push(
  `| WCAG 2.2 AA | ${summary.wcag.floor} | ${summary.wcag.passed}/${rows.length} | ${summary.wcag.failed} |`,
)
md.push(
  `| APCA | 正文 ${APCA_BODY} / 次级 ${APCA_SECONDARY} / 大字与非文本 ${APCA_LARGE} | ${summary.apca.passed}/${rows.length} | ${summary.apca.failed} |`,
)
md.push('')
if (conflicts.length > 0) {
  md.push('### 两轨冲突（合规但 APCA 未达设计线）')
  md.push('')
  md.push('| 主题 | 前景 | 背景 | WCAG | APCA |')
  md.push('|---|---|---|---|---|')
  for (const row of conflicts) {
    md.push(`| ${row.theme} | \`${row.fg}\` | \`${row.bg}\` | ${row.wcag}:1 | ${row.apcaSigned} |`)
  }
  md.push('')
}
if (wcagFails.length > 0 || apcaFails.length > 0) {
  md.push('### 未达标明细')
  md.push('')
  md.push('| 主题 | 前景 | 背景 | 用途 | WCAG | APCA |')
  md.push('|---|---|---|---|---|---|')
  for (const row of [...wcagFails, ...apcaFails.filter((item) => !wcagFails.includes(item))]) {
    md.push(
      `| ${row.theme} | \`${row.fg}\` | \`${row.bg}\` | ${row.note} | ${row.wcag}:1${row.wcagPass ? '' : ' ✗'} | ${row.apcaSigned}${row.apcaPass ? '' : ' ✗'} |`,
    )
  }
  md.push('')
}
md.push('## 逐条明细')
md.push('')
md.push('| 主题 | 前景 | 背景 | 用途 | WCAG | AA | APCA | APCA 线 |')
md.push('|---|---|---|---|---|---|---|---|')
for (const row of rows) {
  md.push(
    `| ${row.theme} | \`${row.fg}\` | \`${row.bg}\` | ${row.note} | ${row.wcag}:1 | ${row.wcagPass ? '✓' : '✗'} | ${row.apcaSigned} | ${row.apcaFloor} |`,
  )
}
md.push('')
const markdown = `${md.join('\n')}\n`

if (CHECK) {
  const current = (() => {
    try {
      return readFileSync(REPORT_MD, 'utf8')
    } catch {
      return ''
    }
  })()
  if (current !== markdown) {
    console.error('对比度报告已过期：请运行 node scripts/contrast_track_report.mjs 重算并提交')
    process.exitCode = 1
  } else {
    console.log(
      `对比度报告与现网令牌一致：${rows.length} 对，AA 失败 ${wcagFails.length}，APCA 失败 ${apcaFails.length}`,
    )
  }
} else {
  writeFileSync(REPORT_MD, markdown)
  writeFileSync(REPORT_JSON, `${JSON.stringify({ summary, rows }, null, 2)}\n`)
  console.log(
    `对比度双轨：${rows.length} 对（亮/暗各 ${rows.length / 2}）\n` +
      `  WCAG AA  通过 ${summary.wcag.passed}，失败 ${summary.wcag.failed}\n` +
      `  APCA     通过 ${summary.apca.passed}，失败 ${summary.apca.failed}\n` +
      `  两轨冲突 ${conflicts.length} 条（合规但未达 APCA 设计线）\n` +
      `报告：${REPORT_MD}`,
  )
  for (const row of conflicts) {
    console.log(
      `  ↳ ${row.theme} ${row.fg} on ${row.bg}: WCAG ${row.wcag}:1 / APCA ${row.apcaSigned}`,
    )
  }
}

if (wcagFails.length > 0) process.exitCode = 1
