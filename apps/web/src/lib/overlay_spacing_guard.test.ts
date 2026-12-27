import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Guard for overlay spacing: one gap per seam, no padding used as a filler.
 *
 * History: the knowledge search-config dialog showed a 28px seam above the panel (the tab strip
 * carried `margin-bottom: 16` while its flex parent also contributed `gap: 12`) and a 28.5px slab
 * of empty space at the bottom (`.configPanel { min-height: 280px }` held the panel taller than
 * its content). Both defects are invisible in code review and obvious on screen, so they need a
 * test rather than a habit. This guard fails when:
 *   - a dialog/panel/sheet class declares a `min-height` other than `0`/`auto`/`100%`;
 *   - a tab strip declares its own margin (the spacing must come from the parent's `gap` alone);
 *   - the search-config seam regresses to the stacked value.
 */

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url))

interface Rule {
  selector: string
  body: string
  file: string
}

function collectSheets(dir: string): Array<{ path: string; css: string }> {
  const out: Array<{ path: string; css: string }> = []
  for (const entry of readdirSync(dir)) {
    const full = `${dir}/${entry}`
    if (statSync(full).isDirectory()) {
      out.push(...collectSheets(full))
      continue
    }
    if (entry.endsWith('.css') && entry !== 'tokens.css') {
      out.push({ path: full.slice(SRC_DIR.length), css: readFileSync(full, 'utf8') })
    }
  }
  return out
}

/** Splits a stylesheet into flat rules; at-rule wrappers are flattened on purpose. */
function parseRules(sheets: Array<{ path: string; css: string }>): Rule[] {
  const rules: Rule[] = []
  for (const sheet of sheets) {
    const withoutComments = sheet.css.replace(/\/\*[\s\S]*?\*\//g, '')
    for (const match of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = (match[1] ?? '').trim()
      const body = match[2] ?? ''
      if (!selector || selector.startsWith('@')) continue
      rules.push({ selector, body, file: sheet.path })
    }
  }
  return rules
}

/** Splits `configTabs` / `.tab-bar` style names into words so `table` never reads as `tab`. */
export function classWords(selector: string): string[] {
  return [...selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)]
    .flatMap((match) =>
      (match[1] ?? '')
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toLowerCase()
        .split(/[_-]/),
    )
    .filter(Boolean)
}

const PANEL_WORDS = new Set(['panel', 'dialog', 'modal', 'sheet', 'popover', 'drawer'])
const SAFE_MIN_HEIGHT = /^\s*(0|auto|100%|100vh|100dvh)\s*$/

/** A panel may not be propped open to a fixed height; height follows content. */
export function auditPanelMinHeight(rules: Rule[]): string[] {
  const problems: string[] = []
  for (const rule of rules) {
    const lastWord = classWords(rule.selector).at(-1) ?? ''
    if (!PANEL_WORDS.has(lastWord)) continue
    const declared = /(?:^|;)\s*min-height\s*:\s*([^;]+)/.exec(rule.body)
    if (!declared) continue
    const value = (declared[1] ?? '').trim()
    if (!SAFE_MIN_HEIGHT.test(value))
      problems.push(`${rule.file}: ${rule.selector.trim()} min-height: ${value}`)
  }
  return problems
}

/**
 * A tab strip inside a dialog shares one seam with the panel below it, and that seam is owned by
 * the parent's `gap`. A blanket "tabs carry no margin" rule would be wrong: a 1px negative margin
 * is how a selected tab covers the strip's bottom border, and a page-level tab bar legitimately
 * spaces itself from the page body. So the rule is registry-based: only strips that sit above a
 * panel in the same dialog are constrained.
 */
export interface TabSeam {
  file: string
  tabs: string
  parent: string
}

export const TAB_SEAMS: TabSeam[] = [
  {
    file: 'features/knowledge/knowledge.module.css',
    tabs: '.configTabs',
    parent: '.configForm',
  },
]

export function auditTabSeams(rules: Rule[], seams: TabSeam[] = TAB_SEAMS): string[] {
  const problems: string[] = []
  for (const seam of seams) {
    const file = rules.filter((rule) => rule.file.endsWith(seam.file))
    const tabs = file.find((rule) => rule.selector.trim() === seam.tabs)
    const parent = file.find((rule) => rule.selector.trim() === seam.parent)
    if (!tabs) {
      problems.push(`${seam.file}: ${seam.tabs} is missing`)
      continue
    }
    if (!parent) {
      problems.push(`${seam.file}: ${seam.parent} is missing`)
      continue
    }
    const margin = /(?:^|;)\s*margin\s*:\s*([^;]+)/.exec(tabs.body)
    if (
      margin &&
      !(margin[1] ?? '')
        .trim()
        .split(/\s+/)
        .every((part) => part === '0')
    )
      problems.push(`${seam.file}: ${seam.tabs} carries its own margin (${margin[1]})`)
    if (/(?:^|;)\s*margin-(?:block-end|bottom)\s*:/.test(tabs.body))
      problems.push(`${seam.file}: ${seam.tabs} declares a bottom margin`)
    if (!/(?:^|;)\s*gap\s*:/.test(parent.body))
      problems.push(`${seam.file}: ${seam.parent} has no gap to own the seam`)
  }
  return problems
}

const sheets = collectSheets(SRC_DIR)
const rules = parseRules(sheets)
const read = (suffix: string) => sheets.find((sheet) => sheet.path.endsWith(suffix))

describe('overlay spacing guard', () => {
  it('opens no panel to a fixed minimum height', () => {
    expect(rules.length).toBeGreaterThan(500)
    expect(auditPanelMinHeight(rules)).toEqual([])
  })

  it('keeps every registered tab seam owned by one gap', () => {
    expect(TAB_SEAMS.length).toBeGreaterThan(0)
    expect(auditTabSeams(rules)).toEqual([])
  })

  it('derives the search-config seam from a single gap', () => {
    const sheet = read('features/knowledge/knowledge.module.css')
    expect(sheet).toBeTruthy()
    const knowledgeRules = parseRules([sheet as { path: string; css: string }])
    const form = knowledgeRules.find((rule) => /^\.configForm$/.test(rule.selector.trim()))
    const tabs = knowledgeRules.find((rule) => /^\.configTabs$/.test(rule.selector.trim()))
    const panel = knowledgeRules.find((rule) => /^\.configPanel$/.test(rule.selector.trim()))
    expect(form?.body).toMatch(/gap:/)
    expect(tabs?.body).toMatch(/margin:\s*0/)
    expect(panel?.body).toMatch(/min-height:\s*0/)
  })

  describe('discriminating power', () => {
    it('rejects a panel propped to a fixed height', () => {
      const probe: Rule[] = [
        { selector: '.configPanel', body: 'min-height: 280px;', file: 'probe.css' },
      ]
      expect(auditPanelMinHeight(probe)).toHaveLength(1)
    })

    it('rejects a tab strip that stacks its own margin on the parent gap', () => {
      const probe: Rule[] = [
        { selector: '.configTabs', body: 'margin: 0 0 var(--as-space-16);', file: 'probe.css' },
        { selector: '.configForm', body: 'gap: var(--as-space-12);', file: 'probe.css' },
      ]
      const seams = [{ file: 'probe.css', tabs: '.configTabs', parent: '.configForm' }]
      expect(auditTabSeams(probe, seams)).toHaveLength(1)
    })

    it('rejects a seam whose parent gives no gap at all', () => {
      const probe: Rule[] = [
        { selector: '.configTabs', body: 'margin: 0;', file: 'probe.css' },
        { selector: '.configForm', body: 'display: flex;', file: 'probe.css' },
      ]
      const seams = [{ file: 'probe.css', tabs: '.configTabs', parent: '.configForm' }]
      expect(auditTabSeams(probe, seams)).toHaveLength(1)
    })

    it('accepts a panel with content-driven height and a zeroed tab strip', () => {
      const probe: Rule[] = [
        { selector: '.configPanel', body: 'min-height: 0;', file: 'probe.css' },
        { selector: '.configTabs', body: 'margin: 0;', file: 'probe.css' },
        { selector: '.configForm', body: 'gap: var(--as-space-16);', file: 'probe.css' },
      ]
      const seams = [{ file: 'probe.css', tabs: '.configTabs', parent: '.configForm' }]
      expect(auditPanelMinHeight(probe)).toEqual([])
      expect(auditTabSeams(probe, seams)).toEqual([])
    })

    it('does not read a button inside a modal footer as a panel', () => {
      const probe: Rule[] = [
        { selector: '.modalActions .btn', body: 'min-height: 44px;', file: 'probe.css' },
      ]
      expect(auditPanelMinHeight(probe)).toEqual([])
    })
  })
})
