#!/usr/bin/env node
// Generates apps/web/src/styles/tokens.css from docs/design_tokens.json (DTCG format),
// plus a TypeScript view (apps/web/src/styles/tokens.gen.ts) and a readable table
// (docs/design_tokens_table.md). Components consume --as-* variables instead of raw
// colours, radii or breakpoints.
//
// The token file follows the DTCG exchange format: leaves carry `$value`/`$type`, groups may
// declare `$type` once, palette references are written as `{palette.family.step}` and alpha is
// carried in `$extensions.agentstudio.alpha`. Dimensions and durations are `{ value, unit }`
// objects, easings are cubic-bezier number arrays.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatOklch, hexToOklch } from './oklch_color.mjs'

const root = resolvePath(dirname(fileURLToPath(import.meta.url)), '..')
const tokensPath = resolvePath(root, 'docs/design_tokens.json')
const cssPath = resolvePath(root, 'apps/web/src/styles/tokens.css')
const tsPath = resolvePath(root, 'apps/web/src/styles/tokens.gen.ts')
const tablePath = resolvePath(root, 'docs/design_tokens_table.md')

const tokens = JSON.parse(readFileSync(tokensPath, 'utf8'))
const META = tokens.$extensions?.agentstudio ?? {}

const REFERENCE = /^\{([a-zA-Z0-9_.-]+)\}$/

function getNode(path) {
  return path.split('.').reduce((node, key) => (node == null ? undefined : node[key]), tokens)
}

function isLeaf(node) {
  return Boolean(node) && typeof node === 'object' && Object.hasOwn(node, '$value')
}

function typeOf(node, path) {
  if (node?.$type) return node.$type
  // Walk up the path until a group declares $type.
  const parts = path.split('.')
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const parent = getNode(parts.slice(0, i).join('.'))
    if (parent?.$type) return parent.$type
  }
  return 'string'
}

function hexToRgb(hex) {
  const value = hex.replace('#', '')
  return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16))
}

function withAlpha(colour, alpha) {
  if (!colour.startsWith('#')) return colour
  const [r, g, b] = hexToRgb(colour)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** Resolves a DTCG leaf to the CSS value that lands in tokens.css. */
function resolve(path) {
  const node = getNode(path)
  if (!isLeaf(node)) throw new Error(`token ${path} is missing or not a leaf`)
  const type = typeOf(node, path)
  let value = node.$value
  const alpha = node.$extensions?.agentstudio?.alpha

  if (typeof value === 'string') {
    const reference = REFERENCE.exec(value)
    if (reference) {
      const target = reference[1]
      if (target.startsWith('palette.') && !getNode(target)) {
        throw new Error(`token ${path} references unknown palette "${target}"`)
      }
      value = resolve(target)
      if (alpha !== undefined) value = withAlpha(value, alpha)
    } else if (alpha !== undefined) {
      value = withAlpha(value, alpha)
    }
    return value
  }

  if (Array.isArray(value)) {
    if (type === 'cubicBezier') return `cubic-bezier(${value.join(', ')})`
    throw new Error(`token ${path} has an unsupported array value`)
  }

  if (typeof value === 'object' && value !== null) {
    if (typeof value.value !== 'undefined' && value.unit) {
      const numeric = `${value.value}${value.unit}`
      return alpha !== undefined ? withAlpha(numeric, alpha) : numeric
    }
    throw new Error(`token ${path} has an unsupported object value`)
  }

  return String(value)
}

function leafKeys(groupPath) {
  const group = getNode(groupPath)
  if (!group) throw new Error(`token group ${groupPath} is missing`)
  return Object.keys(group).filter((key) => !key.startsWith('$'))
}

function entries(groupPath) {
  return leafKeys(groupPath).map((key) => [key, resolve(`${groupPath}.${key}`)])
}

function collectLeafPaths(path) {
  const node = getNode(path)
  if (!node || typeof node !== 'object') return []
  if (isLeaf(node)) return [path]
  return Object.keys(node)
    .filter((key) => !key.startsWith('$'))
    .flatMap((key) => collectLeafPaths(`${path}.${key}`))
}

function colorBlock(theme) {
  const lines = entries(`color.${theme}`).flatMap(([key, value]) =>
    colorDeclarations(`--as-color-${key.replaceAll('_', '-')}`, value),
  )
  // dark_lg / dark_sheet 是对 lg / sheet 的覆盖值，不是独立令牌：此前先输出 lg 再追加一次，
  // 导致深色块里 --as-shadow-lg 声明两次（后者生效），既难排查也会让「键集同构」的直觉失效。
  const shadowKeys = leafKeys('shadow').filter((key) => key !== 'dark_lg' && key !== 'dark_sheet')
  const shadowEntries = shadowKeys.map((key) => {
    if (theme !== 'dark') return [key, resolve(`shadow.${key}`)]
    if (key === 'lg') return [key, resolve('shadow.dark_lg')]
    if (key === 'sheet') return [key, resolve('shadow.dark_sheet')]
    return [key, resolve(`shadow.${key}`)]
  })
  lines.push(...shadowEntries.map(([key, value]) => `  --as-shadow-${key}: ${value};`))
  lines.push(`  color-scheme: ${theme};`)
  lines.push(`  --as-focus-ring: ${resolve(theme === 'dark' ? 'focus.ring_dark' : 'focus.ring')};`)
  // 内嵌 outline 用纯色：滚动容器的外扩 box-shadow 会被祖先 overflow:hidden 裁掉
  lines.push(
    ...colorDeclarations(
      '--as-focus-color',
      resolve(theme === 'dark' ? 'focus.color_dark' : 'focus.color'),
    ),
  )
  return lines
}

const spacing = entries('spacing').map(([key, value]) => `  --as-space-${key}: ${value};`)
const fontSize = entries('typography.font_size').map(
  ([key, value]) => `  --as-font-size-${key}: ${value};`,
)
const lineHeight = entries('typography.line_height').map(
  ([key, value]) => `  --as-line-height-${key}: ${value};`,
)
const fontWeight = entries('typography.font_weight').map(
  ([key, value]) => `  --as-font-weight-${key}: ${value};`,
)
const letterSpacing = entries('typography.letter_spacing').map(
  ([key, value]) => `  --as-letter-spacing-${key}: ${value};`,
)
const radius = entries('radius').map(([key, value]) => `  --as-radius-${key}: ${value};`)
const duration = entries('motion.duration').map(
  ([key, value]) => `  --as-duration-${key}: ${value};`,
)
const easing = entries('motion.easing').map(([key, value]) => `  --as-ease-${key}: ${value};`)
const controlHeight = entries('layout.control_height').map(
  ([key, value]) => `  --as-control-height-${key}: ${value};`,
)
const zIndex = entries('layout.z_index').map(
  ([key, value]) => `  --as-z-${key.replaceAll('_', '-')}: ${value};`,
)
const breakpoints = entries('layout.breakpoints').map(
  ([key, value]) => `  --as-breakpoint-${key}: ${value};`,
)
// 容器断点：页面内容区（container-type: inline-size 的具名容器 page）可用宽度档位。
// 与窗口断点分开，因为内容区 = 视口 - 侧栏 - 内容内距，两者不是同一个量。
const containerBreakpoints = entries('layout.container').map(
  ([key, value]) => `  --as-container-${key}: ${value};`,
)
const iconSize = entries('icon.size').map(([key, value]) => `  --as-icon-${key}: ${value};`)

/**
 * 颜色令牌双声明：先写 sRGB（hex 或 rgba），再写同色 OKLCH。
 *
 * 为什么两条：OKLCH 的 L/C/H 是感知量，调色、算对比度、套 APCA 判据用的是同一种语言；
 * 但老浏览器不认 oklch()，后一条会被整条丢弃并回落到前一条 sRGB。两条描述的是同一颗色，
 * 差别只有 sRGB 量化误差（< 1/255），不是两个设计值——所以不该各自维护，只能由生成器一起产出。
 */
function colorDeclarations(cssVar, value) {
  const lines = [`  ${cssVar}: ${value};`]
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hex) {
    lines.push(`  ${cssVar}: ${formatOklch(hexToOklch(value))};`)
    return lines
  }
  const rgba = value.match(/^rgba\(([^)]+)\)$/i)
  if (rgba) {
    const [r, g, b, alpha] = (rgba[1] ?? '')
      .split(',')
      .map((part) => Number.parseFloat(part.trim()))
    const toHex = (channel) =>
      Math.max(0, Math.min(255, Math.round(channel ?? 0)))
        .toString(16)
        .padStart(2, '0')
    const { L, C, H } = hexToOklch(`#${toHex(r)}${toHex(g)}${toHex(b)}`)
    const round = (num, digits) => Number(num.toFixed(digits))
    lines.push(`  ${cssVar}: oklch(${round(L, 4)} ${round(C, 4)} ${round(H, 1)} / ${alpha});`)
  }
  return lines
}

function block(selector, lines) {
  return `${selector} {\n${lines.join('\n')}\n}`
}

// The primitive scales are theme-independent, so they are emitted once. They exist for the
// palette swatch page and for anyone debugging which step a semantic colour came from; product
// CSS keeps consuming the --as-color-* aliases.
const paletteLines = leafKeys('palette').flatMap((hue) =>
  leafKeys(`palette.${hue}`).flatMap((step) =>
    colorDeclarations(`--as-palette-${hue}-${step}`, resolve(`palette.${hue}.${step}`)),
  ),
)

const output = `/* AUTO-GENERATED by scripts/generate_tokens.mjs from docs/design_tokens.json. */
/* Do not edit by hand. Run \`pnpm run tokens:build\`. */

${block(':root, :root[data-theme="light"]', colorBlock('light'))}

${block(':root[data-theme="dark"]', colorBlock('dark'))}

:root {
${[
  ...spacing,
  ...fontSize,
  ...lineHeight,
  ...fontWeight,
  ...letterSpacing,
  ...radius,
  ...duration,
  ...easing,
  ...controlHeight,
  ...zIndex,
  ...breakpoints,
  ...containerBreakpoints,
  ...iconSize,
  `  --as-icon-stroke: ${resolve('icon.stroke_width')};`,
  `  --as-font-sans: ${resolve('typography.font_family_sans')};`,
  `  --as-font-mono: ${resolve('typography.font_family_mono')};`,
  `  --as-sidebar-width: ${resolve('layout.sidebar_width')};`,
  `  --as-sidebar-width-collapsed: ${resolve('layout.sidebar_width_collapsed')};`,
  `  --as-topbar-height: ${resolve('layout.topbar_height')};`,
  `  --as-content-max-width: ${resolve('layout.content_max_width')};`,
  `  --as-reading-max-width: ${resolve('layout.reading_max_width')};`,
  `  --as-input-radius: ${resolve('layout.input_radius')};`,
  ...entries('layout.fluid').map(
    ([key, value]) => `  --as-fluid-${key.replaceAll('_', '-')}: ${value};`,
  ),
  ...entries('layout.tap_expand').map(([key, value]) => `  --as-tap-expand-${key}: ${value};`),
  `  --as-focus-offset: ${resolve('focus.offset')};`,
].join('\n')}
}

@media (prefers-reduced-motion: reduce) {
  :root {
    --as-duration-fast: 0.01ms;
    --as-duration-base: 0.01ms;
    --as-duration-slow: 0.01ms;
  }
}

/* Primitive scales: theme-independent, emitted last so the alias blocks stay the first
   :root blocks in the file (guards read them positionally). */
${block(':root', paletteLines)}
`

// ---------------------------------------------------------------------------
// TypeScript view: one flat map of CSS variable -> value, plus the token version.
// Consumers that need a token in JS import from here instead of re-typing a colour.
// ---------------------------------------------------------------------------
const cssVars = {}
for (const [key, value] of entries('spacing')) cssVars[`--as-space-${key}`] = value
for (const [key, value] of entries('typography.font_size')) cssVars[`--as-font-size-${key}`] = value
for (const [key, value] of entries('typography.line_height')) {
  cssVars[`--as-line-height-${key}`] = value
}
for (const [key, value] of entries('typography.font_weight')) {
  cssVars[`--as-font-weight-${key}`] = value
}
for (const [key, value] of entries('radius')) cssVars[`--as-radius-${key}`] = value
for (const [key, value] of entries('motion.duration')) cssVars[`--as-duration-${key}`] = value
for (const [key, value] of entries('layout.z_index')) {
  cssVars[`--as-z-${key.replaceAll('_', '-')}`] = value
}
for (const [key, value] of entries('layout.breakpoints')) cssVars[`--as-breakpoint-${key}`] = value
for (const [key, value] of entries('layout.container')) cssVars[`--as-container-${key}`] = value
for (const [key, value] of entries('icon.size')) cssVars[`--as-icon-${key}`] = value
for (const [key, value] of entries('color.light')) {
  cssVars[`--as-color-${key.replaceAll('_', '-')}`] = value
}

const literal = (value) => {
  const text = String(value)
  // 输出与仓库 prettier 配置同风格（单引号、无分号），使生成物通过 `format:check`
  return text.includes("'") ? JSON.stringify(text) : `'${text}'`
}
const tsLines = Object.entries(cssVars).map(
  ([name, value]) => `  ${literal(name)}: ${literal(value)},`,
)
const tsOutput = `/* AUTO-GENERATED by scripts/generate_tokens.mjs from docs/design_tokens.json. */
/* Do not edit by hand. Run \`pnpm run tokens:build\`. */

/** CSS custom properties emitted by the token build, with their light-theme values. */
export const TOKEN_CSS_VARS = {
${tsLines.join('\n')}
} as const

export type TokenCssVar = keyof typeof TOKEN_CSS_VARS

/** Token file version this view was generated from. */
export const TOKEN_VERSION = ${literal(META.version ?? 'unknown')}
`

const tableGroups = [
  ['palette', '调色板（primitive）'],
  ['color.light', '语义色 · 亮色'],
  ['color.dark', '语义色 · 暗色'],
  ['typography', '排版'],
  ['spacing', '间距'],
  ['icon', '图标'],
  ['radius', '圆角'],
  ['shadow', '阴影'],
  ['motion', '动效'],
  ['layout', '布局'],
  ['focus', '焦点'],
]
const tableRows = tableGroups.flatMap(([group, label]) => {
  const paths = collectLeafPaths(group)
  if (paths.length === 0) return []
  return [
    `### ${label}`,
    '',
    '| 令牌 | 类型 | 值 |',
    '| --- | --- | --- |',
    ...paths.map((path) => {
      const node = getNode(path)
      return `| \`${path}\` | ${typeOf(node, path)} | \`${resolve(path)}\` |`
    }),
    '',
  ]
})

const tableOutput = `# 设计令牌表（自动生成）

> 由 \`scripts/generate_tokens.mjs\` 从 \`docs/design_tokens.json\` 生成，请勿手改。版本：${META.version ?? 'unknown'}
> 消费方式：组件样式只用 \`--as-*\` 变量，JS 侧用 \`apps/web/src/styles/tokens.gen.ts\` 的 \`TOKEN_CSS_VARS\`。

${tableRows.join('\n')}`

if (process.argv.includes('--check')) {
  const problems = []
  const check = (target, expected, label) => {
    const current = existsSync(target) ? readFileSync(target, 'utf8') : ''
    if (current !== expected) problems.push(label)
  }
  check(cssPath, output, 'tokens.css')
  check(tsPath, tsOutput, 'tokens.gen.ts')
  check(tablePath, tableOutput, 'design_tokens_table.md')
  if (problems.length > 0) {
    console.error(`Design token artifacts are out of date: ${problems.join(', ')}`)
    console.error('Run `pnpm run tokens:build`.')
    process.exit(1)
  }
  console.log('Design token artifacts match docs/design_tokens.json')
} else {
  writeFileSync(cssPath, output)
  writeFileSync(tsPath, tsOutput)
  writeFileSync(tablePath, tableOutput)
  console.log(`Generated ${cssPath}`)
  console.log(`Generated ${tsPath}`)
  console.log(`Generated ${tablePath}`)
}
