import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * Test-side view over `docs/design_tokens.json`.
 *
 * The token file is stored in the DTCG exchange format (`$value` / `$type`, palette references as
 * `{palette.family.step}`, dimensions as `{ value, unit }`). Guards were written against a flat
 * shape with `@family.step` references, so this module derives that flat shape once and every
 * guard reads it from here. There is still a single source of truth: the DTCG file. Nothing here
 * caches values that could drift from it.
 */
const TOKENS_JSON = fileURLToPath(new URL('../../../../docs/design_tokens.json', import.meta.url))

type Node = Record<string, unknown>

export interface FlatTokens {
  meta: { version: string }
  palette: Record<string, Record<string, string>>
  color: { light: Record<string, string>; dark: Record<string, string> }
  typography: {
    font_family_sans: string
    font_family_mono: string
    font_size: Record<string, string>
    line_height: Record<string, string>
    font_weight: Record<string, string>
    letter_spacing: Record<string, string>
  }
  spacing: Record<string, string>
  icon: { size: Record<string, number>; stroke_width: number }
  radius: Record<string, string>
  shadow: Record<string, string>
  motion: {
    duration: Record<string, string>
    easing: Record<string, string>
    reduced_motion: string
  }
  layout: {
    sidebar_width: string
    sidebar_width_collapsed: string
    topbar_height: string
    content_max_width: string
    reading_max_width: string
    input_radius: string
    fluid: Record<string, string>
    tap_expand: Record<string, string>
    control_height: Record<string, string>
    breakpoints: Record<string, string>
    container: Record<string, string>
    z_index: Record<string, number>
  }
  focus: Record<string, string>
}

function getNode(root: Node, path: string): unknown {
  return path.split('.').reduce<unknown>((node, key) => {
    if (node == null || typeof node !== 'object') return undefined
    return (node as Node)[key]
  }, root)
}

function isLeaf(node: unknown): node is Node {
  return Boolean(node) && typeof node === 'object' && Object.hasOwn(node as Node, '$value')
}

const REFERENCE = /^\{palette\.([a-z]+)\.(\d+)\}$/

/** Renders a leaf as the CSS value it produces, in the shape the guards already parse. */
function render(node: Node): string {
  const value = node.$value
  const alpha = (node.$extensions as Node | undefined)?.agentstudio as Node | undefined
  const alphaValue = alpha?.alpha as string | number | undefined

  if (typeof value === 'string') {
    const reference = REFERENCE.exec(value)
    if (reference) {
      const base = `@${reference[1]}.${reference[2]}`
      return alphaValue === undefined ? base : `${base}@${alphaValue}`
    }
    return value
  }
  if (Array.isArray(value)) return `cubic-bezier(${value.join(', ')})`
  if (value && typeof value === 'object') {
    const dim = value as { value?: number; unit?: string }
    if (typeof dim.value !== 'undefined' && dim.unit) return `${dim.value}${dim.unit}`
    throw new Error(`unsupported token object: ${JSON.stringify(value)}`)
  }
  return String(value)
}

function group(root: Node, path: string): Record<string, Node> {
  const node = getNode(root, path)
  if (!node || typeof node !== 'object') throw new Error(`token group ${path} is missing`)
  const out: Record<string, Node> = {}
  for (const [key, child] of Object.entries(node as Node)) {
    if (key.startsWith('$')) continue
    if (!isLeaf(child)) throw new Error(`token ${path}.${key} is not a leaf`)
    out[key] = child
  }
  return out
}

function renderGroup(root: Node, path: string): Record<string, string> {
  const entries = group(root, path)
  return Object.fromEntries(Object.entries(entries).map(([key, leaf]) => [key, render(leaf)]))
}

function numberGroup(root: Node, path: string): Record<string, number> {
  const entries = group(root, path)
  return Object.fromEntries(
    Object.entries(entries).map(([key, leaf]) => {
      const value = leaf.$value
      if (typeof value === 'number') return [key, value]
      if (value && typeof value === 'object') {
        const dim = value as { value?: number; unit?: string }
        if (dim.unit === 'px' && typeof dim.value !== 'undefined') return [key, dim.value]
      }
      throw new Error(`token ${path}.${key} is not a number`)
    }),
  )
}

function leafAt(root: Node, path: string): Node {
  const leaf = getNode(root, path)
  if (!isLeaf(leaf)) throw new Error(`token ${path} is not a leaf`)
  return leaf
}

let cached: FlatTokens | null = null

export function loadFlatTokens(): FlatTokens {
  if (cached) return cached
  const root = JSON.parse(readFileSync(TOKENS_JSON, 'utf8')) as Node
  const meta = (getNode(root, '$extensions.agentstudio') ?? {}) as { version?: string }

  const flat: FlatTokens = {
    meta: { version: meta.version ?? 'unknown' },
    palette: Object.fromEntries(
      Object.keys(getNode(root, 'palette') as Node)
        .filter((hue) => !hue.startsWith('$'))
        .map((hue) => [hue, renderGroup(root, `palette.${hue}`)]),
    ),
    color: {
      light: renderGroup(root, 'color.light'),
      dark: renderGroup(root, 'color.dark'),
    },
    typography: {
      font_family_sans: render(leafAt(root, 'typography.font_family_sans')),
      font_family_mono: render(leafAt(root, 'typography.font_family_mono')),
      font_size: renderGroup(root, 'typography.font_size'),
      line_height: renderGroup(root, 'typography.line_height'),
      font_weight: renderGroup(root, 'typography.font_weight'),
      letter_spacing: renderGroup(root, 'typography.letter_spacing'),
    },
    spacing: renderGroup(root, 'spacing'),
    icon: {
      size: numberGroup(root, 'icon.size'),
      stroke_width: Number(leafAt(root, 'icon.stroke_width').$value),
    },
    radius: renderGroup(root, 'radius'),
    shadow: renderGroup(root, 'shadow'),
    motion: {
      duration: renderGroup(root, 'motion.duration'),
      easing: renderGroup(root, 'motion.easing'),
      reduced_motion: render(leafAt(root, 'motion.reduced_motion')),
    },
    layout: {
      sidebar_width: render(leafAt(root, 'layout.sidebar_width')),
      sidebar_width_collapsed: render(leafAt(root, 'layout.sidebar_width_collapsed')),
      topbar_height: render(leafAt(root, 'layout.topbar_height')),
      content_max_width: render(leafAt(root, 'layout.content_max_width')),
      reading_max_width: render(leafAt(root, 'layout.reading_max_width')),
      input_radius: render(leafAt(root, 'layout.input_radius')),
      fluid: renderGroup(root, 'layout.fluid'),
      tap_expand: renderGroup(root, 'layout.tap_expand'),
      control_height: renderGroup(root, 'layout.control_height'),
      breakpoints: renderGroup(root, 'layout.breakpoints'),
      container: renderGroup(root, 'layout.container'),
      z_index: numberGroup(root, 'layout.z_index'),
    },
    focus: Object.fromEntries(
      Object.entries(group(root, 'focus')).map(([key, leaf]) => {
        const value = leaf.$value
        // focus.color / color_dark 是调色板引用，其余是组合字符串
        if (typeof value === 'string' && REFERENCE.test(value)) {
          const alpha = (leaf.$extensions as Node | undefined)?.agentstudio as Node | undefined
          const ref = REFERENCE.exec(value) as RegExpExecArray
          const base = `@${ref[1]}.${ref[2]}`
          return [key, alpha?.alpha === undefined ? base : `${base}@${alpha.alpha}`]
        }
        return [key, render(leaf)]
      }),
    ),
  }
  cached = flat
  return flat
}
