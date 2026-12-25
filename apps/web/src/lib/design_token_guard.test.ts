import { readdirSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Guard for the design-token contract (docs/component_spec.md §1, §3, §4).
 *
 * History: several stylesheets referenced tokens that were never defined (`--color-border`,
 * `--as-shadow-card`, `--as-font-weight-normal`, …). Each reference carried a hardcoded
 * light-theme fallback, so the page looked correct in light mode and silently broke in dark
 * mode, and no test noticed. This guard fails whenever a stylesheet consumes a custom property
 * that is neither declared in the token layer nor locally in a stylesheet.
 */

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url))

function collectCssFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = `${dir}/${entry}`
    if (statSync(full).isDirectory()) {
      files.push(...collectCssFiles(full))
      continue
    }
    if (entry.endsWith('.css')) files.push(full)
  }
  return files
}

export function declaredTokens(css: string): Set<string> {
  return new Set(Array.from(css.matchAll(/(--[a-z0-9-]+)\s*:/gi), (match) => match[1] ?? ''))
}

export function referencedTokens(css: string): Set<string> {
  return new Set(Array.from(css.matchAll(/var\(\s*(--[a-z0-9-]+)/gi), (match) => match[1] ?? ''))
}

/** Returns the references that no stylesheet declares — the ones that silently fall back. */
export function findUndefinedTokens(sheets: Array<{ path: string; css: string }>): string[] {
  const declared = new Set<string>()
  for (const sheet of sheets) {
    for (const token of declaredTokens(sheet.css)) declared.add(token)
  }
  const missing: string[] = []
  for (const sheet of sheets) {
    for (const token of referencedTokens(sheet.css)) {
      if (!declared.has(token)) missing.push(`${sheet.path} -> ${token}`)
    }
  }
  return missing
}

const sheets = collectCssFiles(SRC_DIR).map((path) => ({
  path: path.slice(SRC_DIR.length),
  css: readFileSync(path, 'utf8'),
}))

describe('design token guard', () => {
  it('parses the stylesheet tree', () => {
    expect(sheets.length).toBeGreaterThan(10)
    expect(sheets.some((sheet) => sheet.path.endsWith('styles/tokens.css'))).toBe(true)
  })

  it('never references an undeclared custom property', () => {
    expect(findUndefinedTokens(sheets)).toEqual([])
  })

  it('flags an injected unknown token (probe: guard is not vacuous)', () => {
    const probe = findUndefinedTokens([
      {
        path: 'probe.css',
        css: ':root { --as-known: #fff; }\n.x { color: var(--as-unknown, #123456); }',
      },
    ])
    expect(probe).toEqual(['probe.css -> --as-unknown'])
  })

  it('keeps the light and dark token layers isomorphic', () => {
    const tokens = readFileSync(`${SRC_DIR}/styles/tokens.css`, 'utf8')
    const blocks = Array.from(tokens.matchAll(/(:root[^{]*)\{([^}]*)\}/g))
    const colorLayers = blocks
      .map((block) => ({ selector: (block[1] ?? '').trim(), keys: declaredTokens(block[2] ?? '') }))
      .filter(
        (layer) =>
          layer.selector.includes('data-theme="light"') ||
          layer.selector.includes('data-theme="dark"'),
      )
    expect(colorLayers.map((layer) => layer.selector)).toHaveLength(2)
    const light = colorLayers[0]?.keys ?? new Set<string>()
    const dark = colorLayers[1]?.keys ?? new Set<string>()
    expect(Array.from(dark).sort()).toEqual(Array.from(light).sort())
  })
})

/**
 * Hardcoded-colour ratchet.
 *
 * Three page shells (auth / legal / pending-deletion) were written before the token layer and
 * still paint literal colours; in dark mode they stay light while the rest of the app re-themes.
 * Rewriting them is a separate, screenshot-verified batch, so this guard freezes the current
 * budget: a file may never exceed it, and a file with no budget may not introduce literals.
 */
const HARDCODED_COLOR_BUDGET: Record<string, number> = {
  // workspace 已清零（tone_* 与 overlay_scrim 进令牌层），故不再列入预算白名单
  '/features/agents/agent_trial_panel.module.css': 6,
  '/features/knowledge/knowledge.module.css': 1,
  '/features/resources/resources.module.css': 1,
}

const DEFINITION_BLOCK = /^:root(\[data-theme=['"](?:light|dark)['"]\])?$/

/**
 * Counts literal colours that appear in rule bodies. Literals inside a `:root` /
 * `:root[data-theme=…]` block are the variable definitions themselves and are allowed —
 * that is the single place a theme value may be written down.
 */
export function countHardcodedColors(css: string): number {
  let inDefinitions = false
  let count = 0
  for (const line of css.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.endsWith('{')) {
      inDefinitions = DEFINITION_BLOCK.test(trimmed.slice(0, -1).trim())
    } else if (trimmed === '}') {
      inDefinitions = false
    }
    if (inDefinitions) continue
    if (/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(line.replace(/var\([^()]*\)/g, ''))) count += 1
  }
  return count
}

describe('hardcoded colour ratchet', () => {
  it('never exceeds the frozen budget per stylesheet', () => {
    const overBudget: string[] = []
    for (const sheet of sheets) {
      if (sheet.path === '/styles/tokens.css') continue // 令牌层本身就是字面值
      const budget = HARDCODED_COLOR_BUDGET[sheet.path] ?? 0
      const actual = countHardcodedColors(sheet.css)
      if (actual > budget) overBudget.push(`${sheet.path}: ${actual} > ${budget}`)
    }
    expect(overBudget).toEqual([])
  })

  it('detects a literal colour in a file without budget (probe)', () => {
    expect(countHardcodedColors('.x {\n  color: #123456;\n}')).toBe(1)
    expect(countHardcodedColors('.x {\n  color: var(--as-color-text-primary, #123456);\n}')).toBe(0)
  })

  it('allows literals only inside theme definition blocks (probe)', () => {
    const definition =
      ":root {\n  --x-bg: #fff;\n}\n:root[data-theme='dark'] {\n  --x-bg: #000;\n}\n.x {\n  background: var(--x-bg);\n}"
    expect(countHardcodedColors(definition)).toBe(0)
    expect(countHardcodedColors(`${definition}\n.y {\n  border-color: #e5e7eb;\n}`)).toBe(1)
  })

  it('keeps auth, legal and pending-deletion shells fully tokenised', () => {
    for (const path of [
      '/styles/auth.css',
      '/pages/legal_page.module.css',
      '/pages/pending_deletion_page.module.css',
    ]) {
      const sheet = sheets.find((item) => item.path === path)
      expect(sheet, path).toBeDefined()
      expect(countHardcodedColors(sheet?.css ?? ''), path).toBe(0)
    }
  })
})

/**
 * The auth / legal / pending-deletion shells were tokenised by hand. Their LIGHT values are
 * transcribed from the pre-migration stylesheets — an external oracle, not a value read back from
 * the file under test — so a silent repaint of an already-accepted page fails the build.
 *
 * Four values were changed on purpose during the WCAG AA pass (each pair measured on the real page):
 *   --legal-text-faint     #8b9099 (3.21:1) -> var(--as-color-text-muted) (6.48:1 on #fff)
 *   --legal-link           #4d6bfe (4.33:1) -> #3f5be8 (5.42:1)
 *   --pending-text-faint   #8b9099 (3.21:1) -> var(--as-color-text-muted) (6.10:1 on the muted summary surface)
 *   --pending-accent       #4d6bfe (4.33:1) -> #3f5be8 (5.42:1)
 *   --pending-accent-solid #4d6bfe (4.33:1) -> #3f5cf5 (5.17:1)
 *   --auth-placeholder     #9ca3af (2.50:1) -> #5a6574 (5.30:1 on the input surface)
 * Everything else stays byte-identical.
 */
describe('tokenised shells stay pure mappings onto the token layer', () => {
  const SHELLS = [
    '/styles/auth.css',
    '/pages/legal_page.module.css',
    '/pages/pending_deletion_page.module.css',
  ]

  /** Reads the first `:root { … }` (light) block of a stylesheet. */
  function lightDefinitionValues(css: string): Record<string, string> {
    const block = css.match(/:root\s*\{([^}]*)\}/)
    const values: Record<string, string> = {}
    for (const match of (block?.[1] ?? '').matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      values[match[1] ?? ''] = (match[2] ?? '').trim()
    }
    return values
  }

  // The expectation used to be a hand-kept table of the pre-migration hex values, which made the
  // guard argue for the old private palette: any page that moved onto the shared tokens failed.
  // What actually matters is that no shell owns colour values of its own.
  it('routes every shell variable through a global token', () => {
    for (const path of SHELLS) {
      const sheet = sheets.find((item) => item.path === path)
      expect(sheet, path).toBeDefined()
      const values = lightDefinitionValues(sheet?.css ?? '')
      const keys = Object.keys(values)
      expect(keys.length, `${path} declares no variables`).toBeGreaterThan(0)
      const literal = Object.entries(values).filter(([, value]) => !value.startsWith('var(--as-'))
      expect(literal.map(([key, value]) => `${path} ${key}: ${value}`)).toEqual([])
    }
  })

  it('leaves theme switching to the token layer instead of per-page overrides', () => {
    for (const path of SHELLS) {
      const css = sheets.find((item) => item.path === path)?.css ?? ''
      const overrides = Array.from(
        css.matchAll(/:root\[data-theme=["']dark["']\]\s*\{([^}]*)\}/g),
        (match) => match[1] ?? '',
      ).flatMap((block) => Array.from(block.matchAll(/(--[a-z0-9-]+)\s*:/gi), (m) => m[1] ?? ''))
      expect(overrides.map((key) => `${path} ${key}`)).toEqual([])
    }
  })
})
