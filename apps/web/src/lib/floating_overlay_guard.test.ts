/**
 * Overlay structure guard.
 *
 * A menu that is positioned with `position: absolute` inside its trigger is
 * clipped by any ancestor that has `overflow: hidden` (the shell and sidebar do),
 * cannot see the real viewport, and therefore cannot flip or clamp — every
 * mainstream design system renders popups into the body for exactly this reason
 * (Ant Design/Arco/Floating UI all portal by default).
 *
 * This guard fails when:
 *   - a component opens a `role="menu"` / `role="listbox"` surface without going
 *     through `FloatingPanel`;
 *   - a trigger that advertises `aria-haspopup="menu"` lives in a file that does
 *     not use `FloatingPanel`;
 *   - a popover layer (`z-index: var(--as-z-popover)`) still positions itself
 *     absolutely with literal top/right/bottom/left offsets;
 *   - the popover layer falls below the modal layer, so a menu opened inside a
 *     dialog would be painted underneath it.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const SRC_ROOT = new URL('..', import.meta.url).pathname
const PANEL_MODULE = 'components/ui/floating_panel.tsx'

function walk(dir: string, prefix = ''): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(abs, rel))
    else if (/\.(tsx|css)$/.test(entry.name))
      out.push({ file: rel, text: readFileSync(abs, 'utf8') })
  }
  return out
}

const FILES = walk(SRC_ROOT)

function blockOf(css: string, selector: string): string | null {
  const index = css.indexOf(selector)
  if (index < 0) return null
  const open = css.indexOf('{', index)
  const close = css.indexOf('}', open)
  if (open < 0 || close < 0) return null
  return css.slice(open + 1, close)
}

describe('floating overlay structure', () => {
  it('opens menu-like surfaces only through FloatingPanel', () => {
    const offenders: string[] = []
    for (const { file, text } of FILES) {
      if (!file.endsWith('.tsx') || file === PANEL_MODULE) continue
      if (/role="(menu|listbox)"/.test(text)) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })

  it('uses FloatingPanel wherever a trigger advertises a menu popup', () => {
    const offenders: string[] = []
    for (const { file, text } of FILES) {
      if (!file.endsWith('.tsx')) continue
      if (!text.includes('aria-haspopup="menu"')) continue
      if (!text.includes('FloatingPanel')) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })

  it('does not absolutely position dropdown layers with literal offsets', () => {
    const offenders: string[] = []
    for (const { file, text } of FILES) {
      if (!file.endsWith('.css')) continue
      const selectors = [...text.matchAll(/^\.([a-zA-Z0-9_-]+)\s*\{/gm)].map((m) => `.${m[1]}`)
      for (const selector of selectors) {
        const body = blockOf(text, `${selector} {`) ?? blockOf(text, selector)
        if (!body) continue
        if (!/z-index:\s*var\(--as-z-popover\)/.test(body)) continue
        if (/position:\s*absolute/.test(body) || /^\s*(top|right|bottom|left)\s*:/m.test(body)) {
          offenders.push(`${file} ${selector}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('keeps the popover layer above modal and below toast', () => {
    const css = readFileSync(join(SRC_ROOT, 'styles/tokens.css'), 'utf8')
    const value = (name: string) => {
      const match = css.match(new RegExp(`--as-z-${name}:\\s*(\\d+);`))
      return match ? Number(match[1]) : Number.NaN
    }
    expect(value('popover')).toBeGreaterThan(value('modal'))
    expect(value('popover')).toBeLessThan(value('toast'))
  })

  it('renders the panel into the body with viewport coordinates', () => {
    const panel = readFileSync(join(SRC_ROOT, PANEL_MODULE), 'utf8')
    expect(panel).toContain('createPortal')
    expect(panel).toContain('document.body')
    expect(readFileSync(join(SRC_ROOT, 'lib/use_floating_position.ts'), 'utf8')).toContain(
      "position: 'fixed'",
    )
  })
})
