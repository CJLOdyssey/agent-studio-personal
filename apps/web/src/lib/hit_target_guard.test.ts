// @vitest-environment node
/**
 * Touch-target guard for icon-only controls.
 *
 * The expected numbers come from the outside, not from the stylesheets under test:
 * - docs/component_spec.md §1 IconButton: hit area ≥ 36, mobile ≥ 44, visual box 28/32/36
 * - WCAG 2.5.8 Target Size (Minimum): 24×24 CSS px floor
 *
 * The registry below is a ratchet: icon controls that were fixed once must not shrink back,
 * and any newly added icon control has to be registered here to get the same protection.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC_ROOT = new URL('..', import.meta.url).pathname

/** selector -> the stylesheet that owns it; the pass marks come from the constants below. */
const ICON_CONTROLS: Array<{ selector: string; file: string }> = [
  { selector: '.close', file: 'components/ui/toast.module.css' },
  { selector: '.moreBtn', file: 'features/chat/sidebar_conversations.module.css' },
  { selector: '.inlineClose', file: 'features/chat/chat_page.module.css' },
  { selector: '.attRemove', file: 'features/chat/chat_page.module.css' },
  { selector: '.attachTrigger', file: 'features/chat/chat_page.module.css' },
  { selector: '.kbBack', file: 'features/chat/chat_page.module.css' },
  { selector: '.submitError button', file: 'features/agents/agent_trial_panel.module.css' },
  { selector: '.collapseBtn', file: 'components/layout/app_shell.module.css' },
  // 移动端主内容区顶部栏的抽屉入口；36px 视觉盒在粗指针下靠 ::after 扩到 56。
  { selector: '.navToggle', file: 'components/layout/app_shell.module.css' },
  // 共享图标按钮基元；消息动作行（复制/重新生成）与后续图标控件都走它。
  { selector: '.btnIcon', file: 'components/ui/ui.module.css' },
]

const VISUAL_MIN = 24 // WCAG 2.5.8 floor
const HIT_MIN = 36 // component_spec §1 (desktop)

interface Rule {
  selector: string
  body: string
  media: string | null
}

/** Minimal but quote/paren aware CSS walker: returns every rule with its media context. */
function parseRules(source: string): Rule[] {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: Rule[] = []
  const mediaStack: string[] = []
  let buffer = ''
  for (let index = 0; index < css.length; index += 1) {
    const char = css[index]
    if (char === '{') {
      const head = buffer.trim()
      buffer = ''
      if (head.startsWith('@media')) {
        mediaStack.push(head)
        continue
      }
      // read the body of a declaration block
      const end = css.indexOf('}', index)
      const body = css.slice(index + 1, end === -1 ? undefined : end)
      rules.push({ selector: head, body, media: mediaStack.at(-1) ?? null })
      index = end === -1 ? css.length : end
      continue
    }
    if (char === '}') {
      mediaStack.pop()
      buffer = ''
      continue
    }
    buffer += char
  }
  return rules
}

function declaration(body: string, property: string): string | null {
  const match = body.match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`))
  return match?.[1]?.trim() ?? null
}

function px(value: string | null): number | null {
  if (!value) return null
  const match = value.match(/^(-?\d+(?:\.\d+)?)px$/)
  return match ? Number(match[1]) : null
}

const TOKENS = join(SRC_ROOT, '..', '..', '..', 'docs', 'design_tokens.json')

interface OffsetTokens {
  spacing: Record<string, string>
  layout: { tap_expand?: Record<string, string> }
}

const offsetTokens = JSON.parse(readFileSync(TOKENS, 'utf8')) as OffsetTokens

/** Resolve `-6px`, `var(--as-space-8)` and `calc(-1 * var(--as-tap-expand-sm))` to a number. */
function offset(value: string | null): number | null {
  if (!value) return null
  const literal = px(value)
  if (literal !== null) return literal

  const direct = value.match(/^var\(--as-(space|tap-expand)-([a-z0-9]+)\)$/)
  if (direct) {
    const [, family, key] = direct
    const table = family === 'space' ? offsetTokens.spacing : (offsetTokens.layout.tap_expand ?? {})
    const resolved = px(table[key ?? ''] ?? '')
    return resolved
  }

  const negated = value.match(/^calc\(-1 \* var\(--as-(space|tap-expand)-([a-z0-9]+)\)\)$/)
  if (negated) {
    const [, family, key] = negated
    const table = family === 'space' ? offsetTokens.spacing : (offsetTokens.layout.tap_expand ?? {})
    const resolved = px(table[key ?? ''] ?? '')
    return resolved === null ? null : -resolved
  }

  return null
}

/** Split on top-level whitespace so `calc(a * var(--x))` stays one part. */
function splitTopLevel(value: string): string[] {
  const parts: string[] = []
  let depth = 0
  let buffer = ''
  for (const char of value.trim()) {
    if (char === '(') depth += 1
    if (char === ')') depth -= 1
    if (/\s/.test(char) && depth === 0) {
      if (buffer) parts.push(buffer)
      buffer = ''
      continue
    }
    buffer += char
  }
  if (buffer) parts.push(buffer)
  return parts
}

/** inset: `<all>` or `<v> <h>` or `<top> <right> <bottom> <left>` → the most negative value */
function minInset(inset: string | null): number | null {
  if (!inset) return null
  const parts = splitTopLevel(inset).map((part) => offset(part))
  if (parts.some((part) => part === null)) return null
  return Math.min(...(parts as number[]))
}

describe('icon controls keep an accessible hit area', () => {
  it.each(ICON_CONTROLS)('$selector keeps a >=36px hit area', ({ selector, file }) => {
    const css = readFileSync(join(SRC_ROOT, file), 'utf8')
    const rules = parseRules(css)

    const base = rules.find((rule) => rule.media === null && rule.selector === selector)
    expect(base, `${file} :: ${selector} (base rule)`).toBeDefined()

    const width = px(declaration(base?.body ?? '', 'width'))
    const height = px(declaration(base?.body ?? '', 'height'))
    expect(width, `${file} :: ${selector} width must be a px literal`).not.toBeNull()
    expect(height, `${file} :: ${selector} height must be a px literal`).not.toBeNull()
    expect(Math.min(width ?? 0, height ?? 0)).toBeGreaterThanOrEqual(VISUAL_MIN)

    const expansion = rules.find(
      (rule) => rule.media === null && rule.selector === `${selector}::after`,
    )
    expect(expansion, `${file} :: ${selector} must declare a ::after hit expansion`).toBeDefined()
    const inset = minInset(declaration(expansion?.body ?? '', 'inset'))
    expect(
      inset,
      `${file} :: ${selector} ::after inset must resolve through the token scale`,
    ).not.toBeNull()
    const hit = Math.min(width ?? 0, height ?? 0) + Math.abs(inset ?? 0) * 2
    expect(hit, `${file} :: ${selector} hit area ${hit}px`).toBeGreaterThanOrEqual(HIT_MIN)
  })

  it('expands the same controls to >=44px on coarse pointers', () => {
    for (const { selector, file } of ICON_CONTROLS) {
      const rules = parseRules(readFileSync(join(SRC_ROOT, file), 'utf8'))
      const coarse = rules.find(
        (rule) =>
          rule.selector === `${selector}::after` && (rule.media ?? '').includes('pointer: coarse'),
      )
      const base = rules.find((rule) => rule.media === null && rule.selector === selector)
      const width = px(declaration(base?.body ?? '', 'width')) ?? 0
      const height = px(declaration(base?.body ?? '', 'height')) ?? 0
      const inset = minInset(declaration(coarse?.body ?? '', 'inset'))
      const hit = Math.min(width, height) + Math.abs(inset ?? 0) * 2
      expect(hit, `${file} :: ${selector} coarse hit area ${hit}px`).toBeGreaterThanOrEqual(44)
    }
  })

  it('declares the expansion without stealing pointer events from the icon', () => {
    for (const { selector, file } of ICON_CONTROLS) {
      const rules = parseRules(readFileSync(join(SRC_ROOT, file), 'utf8'))
      const expansion = rules.find((rule) => rule.selector === `${selector}::after`)
      expect(declaration(expansion?.body ?? '', 'content')).toBe("''")
      const base = rules.find((rule) => rule.media === null && rule.selector === selector)
      expect(declaration(base?.body ?? '', 'position')).toBe('relative')
    }
  })
})
