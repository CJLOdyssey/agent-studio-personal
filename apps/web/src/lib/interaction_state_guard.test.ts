// @vitest-environment node
/**
 * Interaction-state guard for icon controls.
 *
 * The expectations come from outside this project, not from the stylesheets under test:
 * - Ant Design: `colorBgContainer` 负责静态分区，`colorFill*` 只承担状态层，两者不互换。
 * - Material 3 state layer: hover 与 pressed 各占一档，选中走 accent 的浅底容器。
 * - WCAG 2.2 AA 1.4.11: 图标颜色必须与其所在表面成对，不能靠父级文字色偶然继承。
 *
 * 六态契约（ghost 变体）：
 *   静   transparent            + icon-muted
 *   悬停 surface-hover          + icon-default
 *   按下 surface-pressed        + icon-default
 *   展开 surface-hover          + icon-default   （[aria-expanded='true']）
 *   选中 accent-soft            + accent          （[aria-pressed='true']）
 *   禁用 transparent/原底       + icon-disabled   （只换色，不用 opacity 灰化）
 * outlined 变体只把「静」换成 surface-card + 1px 描边，其余五态不变。
 *
 * 注册表是棘轮：修好一个图标控件就登记一个，新加的图标控件不登记等于没有保护。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { unwrapLayer } from './css_layer_source'

const SRC_ROOT = new URL('..', import.meta.url).pathname

type Variant = 'ghost' | 'outlined' | 'tinted'

interface IconControl {
  selector: string
  file: string
  variant: Variant
}

/**
 * tinted 变体仅用于「已经躺在状态色浅底上」的图标（danger-soft 错误横幅里的关闭钮）：
 * 它的静底是父级浅底，悬停/按下用同色相 color-mix 加深，不能用中性 surface-* 覆盖。
 */
const ICON_CONTROLS: IconControl[] = [
  { selector: '.btnIcon', file: 'components/ui/ui.module.css', variant: 'ghost' },
  { selector: '.close', file: 'components/ui/toast.module.css', variant: 'ghost' },
  {
    selector: '.moreBtn',
    file: 'features/chat/sidebar_conversations.module.css',
    variant: 'ghost',
  },
  { selector: '.inlineClose', file: 'features/chat/chat_page.module.css', variant: 'ghost' },
  { selector: '.attRemove', file: 'features/chat/chat_page.module.css', variant: 'ghost' },
  { selector: '.attachTrigger', file: 'features/chat/chat_page.module.css', variant: 'outlined' },
  { selector: '.kbBack', file: 'features/chat/chat_page.module.css', variant: 'ghost' },
  { selector: '.collapseBtn', file: 'components/layout/app_shell.module.css', variant: 'ghost' },
  { selector: '.navToggle', file: 'components/layout/app_shell.module.css', variant: 'ghost' },
  { selector: '.iconBtn', file: 'features/workspace/workspace.module.css', variant: 'ghost' },
  {
    selector: '.submitError button',
    file: 'features/agents/agent_trial_panel.module.css',
    variant: 'tinted',
  },
]

interface Rule {
  selector: string
  body: string
  media: string | null
}

/** Minimal but quote/paren aware CSS walker: returns every rule with its media context. */
function parseRules(source: string): Rule[] {
  const css = unwrapLayer(source).replace(/\/\*[\s\S]*?\*\//g, '')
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

function listStylesheets(directory: string, found: string[] = []): string[] {
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry)
    if (statSync(path).isDirectory()) {
      listStylesheets(path, found)
    } else if (entry.endsWith('.module.css')) {
      found.push(path.slice(SRC_ROOT.length))
    }
  }
  return found
}

const STYLESHEETS = listStylesheets(SRC_ROOT)

function rulesOf(relativeFile: string): Rule[] {
  return parseRules(readFileSync(join(SRC_ROOT, relativeFile), 'utf8'))
}

function findBase(rules: Rule[], selector: string): Rule | undefined {
  return rules.find((rule) => rule.media === null && rule.selector === selector)
}

function findState(rules: Rule[], selector: string, state: string): Rule | undefined {
  return rules.find((rule) => rule.selector.startsWith(`${selector}${state}`))
}

const FILL_OF_STATE: Record<string, string> = {
  hover: 'var(--as-color-surface-hover)',
  active: 'var(--as-color-surface-pressed)',
}

describe('state layer only carries interaction feedback', () => {
  it('never paints hover with the pressed fill', () => {
    const offenders: string[] = []
    for (const file of STYLESHEETS) {
      for (const rule of rulesOf(file)) {
        if (!rule.selector.includes(':hover')) continue
        const background = declaration(rule.body, 'background')
        if (background?.includes('var(--as-color-surface-pressed)')) {
          offenders.push(`${file} :: ${rule.selector}`)
        }
      }
    }
    expect(offenders, 'hover 必须落在 surface-hover，surface-pressed 只留给按下').toEqual([])
  })

  it('never paints active with the hover fill', () => {
    const offenders: string[] = []
    for (const file of STYLESHEETS) {
      for (const rule of rulesOf(file)) {
        if (!rule.selector.includes(':active')) continue
        const background = declaration(rule.body, 'background')
        if (background?.includes('var(--as-color-surface-hover)')) {
          offenders.push(`${file} :: ${rule.selector}`)
        }
      }
    }
    expect(offenders, '按下必须落在 surface-pressed').toEqual([])
  })

  it('pairs a pressed toggle with its accent tint and accent icon', () => {
    const offenders: string[] = []
    for (const file of STYLESHEETS) {
      for (const rule of rulesOf(file)) {
        if (!rule.selector.includes("aria-pressed='true'")) continue
        const background = declaration(rule.body, 'background')
        const color = declaration(rule.body, 'color')
        if (
          !background?.includes('var(--as-color-accent-soft)') ||
          !color?.includes('var(--as-color-accent)')
        ) {
          offenders.push(`${file} :: ${rule.selector}`)
        }
      }
    }
    expect(offenders, 'aria-pressed 必须同时给浅底与强调图标，不能只换图标').toEqual([])
  })
})

describe('icon controls follow the six-state contract', () => {
  it.each(ICON_CONTROLS)(
    '$selector pairs its icon colour with the surface',
    ({ selector, file }) => {
      const rules = rulesOf(file)
      const base = findBase(rules, selector)
      expect(base, `${file} :: ${selector} (base rule)`).toBeDefined()
      const color = declaration(base?.body ?? '', 'color')
      expect(color, `${file} :: ${selector} must declare an explicit colour`).not.toBeNull()
      expect(color, `${file} :: ${selector} must not borrow the parent text colour`).not.toBe(
        'inherit',
      )
      expect(
        /var\(--as-color-(icon-[a-z-]+|danger-text|tone-[a-z]+-text)\)/.test(color ?? ''),
        `${file} :: ${selector} colour ${color}`,
      ).toBe(true)
    },
  )

  it.each(ICON_CONTROLS)(
    '$selector steps through hover then pressed',
    ({ selector, file, variant }) => {
      const rules = rulesOf(file)
      const hover = findState(rules, selector, ':hover')
      const active = findState(rules, selector, ':active')
      expect(hover, `${file} :: ${selector}:hover is missing`).toBeDefined()
      expect(active, `${file} :: ${selector}:active is missing`).toBeDefined()

      const hoverFill = declaration(hover?.body ?? '', 'background')
      const activeFill = declaration(active?.body ?? '', 'background')
      if (variant === 'tinted') {
        expect(hoverFill, `${file} :: ${selector}:hover must tint with color-mix`).toContain(
          'color-mix(',
        )
        expect(activeFill, `${file} :: ${selector}:active must tint with color-mix`).toContain(
          'color-mix(',
        )
        return
      }
      expect(hoverFill, `${file} :: ${selector}:hover fill`).toBe(FILL_OF_STATE.hover)
      expect(activeFill, `${file} :: ${selector}:active fill`).toBe(FILL_OF_STATE.active)

      const base = findBase(rules, selector)
      const baseFill = declaration(base?.body ?? '', 'background')
      const expectedBase = variant === 'outlined' ? 'var(--as-color-surface-card)' : 'transparent'
      expect(baseFill, `${file} :: ${selector} resting fill`).toBe(expectedBase)
      if (variant === 'outlined') {
        expect(declaration(base?.body ?? '', 'border'), `${file} :: ${selector} border`).toContain(
          '1px solid',
        )
      }
    },
  )

  it.each(ICON_CONTROLS)('$selector keeps its icon visible while hovered', ({ selector, file }) => {
    const rules = rulesOf(file)
    const hoverColor = declaration(findState(rules, selector, ':hover')?.body ?? '', 'color')
    expect(hoverColor, `${file} :: ${selector}:hover must raise the icon one step`).not.toBeNull()
    expect(
      /var\(--as-color-(icon-[a-z-]+|danger-text|tone-[a-z]+-text)\)/.test(hoverColor ?? ''),
      `${file} :: ${selector}:hover colour ${hoverColor}`,
    ).toBe(true)
  })

  it.each(ICON_CONTROLS)(
    '$selector never fades itself with opacity when disabled',
    ({ selector, file }) => {
      const disabled = findState(rulesOf(file), selector, ':disabled')
      if (!disabled) return
      expect(
        declaration(disabled.body, 'opacity'),
        `${file} :: ${selector}:disabled opacity`,
      ).toBeNull()
      const color = declaration(disabled.body, 'color')
      expect(color, `${file} :: ${selector}:disabled must swap the icon colour`).not.toBeNull()
      expect(
        /var\(--as-color-(icon-disabled|text-disabled)\)/.test(color ?? ''),
        `${file} :: ${selector}:disabled colour ${color}`,
      ).toBe(true)
    },
  )
})

describe('the shared icon button primitive carries the whole contract', () => {
  const rules = rulesOf('components/ui/ui.module.css')

  it('declares the resting state without a border or a fill', () => {
    const base = findBase(rules, '.btnIcon')
    expect(base, '.btnIcon (base rule)').toBeDefined()
    expect(declaration(base?.body ?? '', 'background')).toBe('transparent')
    expect(declaration(base?.body ?? '', 'border')).toBe('0')
    expect(declaration(base?.body ?? '', 'color')).toBe('var(--as-color-icon-muted)')
  })

  it('declares hover, pressed and the two disclosure states', () => {
    expect(declaration(findState(rules, '.btnIcon', ':hover')?.body ?? '', 'background')).toBe(
      'var(--as-color-surface-hover)',
    )
    expect(declaration(findState(rules, '.btnIcon', ':active')?.body ?? '', 'background')).toBe(
      'var(--as-color-surface-pressed)',
    )
    expect(
      declaration(findState(rules, '.btnIcon', "[aria-expanded='true']")?.body ?? '', 'background'),
    ).toBe('var(--as-color-surface-hover)')
  })

  it('declares the selected state as a tint plus an accent icon', () => {
    const pressed = findState(rules, '.btnIcon', "[aria-pressed='true']")
    expect(pressed, ".btnIcon[aria-pressed='true']").toBeDefined()
    expect(declaration(pressed?.body ?? '', 'background')).toBe('var(--as-color-accent-soft)')
    const color = declaration(pressed?.body ?? '', 'color')
    expect(color, '.btnIcon selected colour').toContain('var(--as-color-accent)')
  })

  it('declares the disabled state by colour, not by opacity', () => {
    const disabled = findState(rules, '.btnIcon', ':disabled')
    expect(disabled, '.btnIcon:disabled').toBeDefined()
    expect(declaration(disabled?.body ?? '', 'opacity')).toBeNull()
    expect(declaration(disabled?.body ?? '', 'color')).toBe('var(--as-color-icon-disabled)')
  })
})
