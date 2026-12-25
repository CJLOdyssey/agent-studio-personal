// @vitest-environment node
/**
 * Table semantics and scroll-container keyboard access guard.
 *
 * Expectations come from outside the implementation:
 * - WCAG 2.1.1 Keyboard: a region that scrolls must be reachable and operable by keyboard.
 * - WCAG 1.3.1 Info and Relationships: data tables declare header cells (`scope`) and a name.
 * - WAI-ARIA Authoring Practices: scrollable table wrappers are exposed as a named `region`.
 *
 * The registry is a ratchet: the wrappers fixed once must not lose `tabIndex={0}` / `role` /
 * `aria-label`, and any newly added table has to satisfy the same rules to be added here.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC_ROOT = new URL('..', import.meta.url).pathname

/** Scrollable wrappers that hold a wide data table: file that renders it + wrapper class. */
const SCROLL_WRAPPERS: Array<{ file: string; className: string; label: string }> = [
  {
    file: 'features/knowledge/knowledge_detail_page.tsx',
    className: 'styles.tableScroll',
    label: '知识库文件列表，可横向滚动',
  },
  {
    file: 'pages/audit_page.tsx',
    className: 'styles.tableScroll',
    label: '操作记录，可横向滚动',
  },
  {
    file: 'features/models/models_page.tsx',
    className: 'styles.tableWrap',
    label: '模型列表，可横向滚动',
  },
]

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules') continue
      walk(full, out)
    } else if (full.endsWith('.tsx') && !full.endsWith('.test.tsx')) {
      out.push(full)
    }
  }
  return out
}

const TSX_FILES = walk(SRC_ROOT)

function tagsInFile(source: string, tag: string): string[] {
  const pattern = new RegExp(`<${tag}\\b[\\s\\S]*?>`, 'g')
  return source.match(pattern) ?? []
}

/** Header cells rendered without an explicit `scope` — the shape WCAG 1.3.1 forbids. */
function unscopedHeaders(source: string): string[] {
  return tagsInFile(source, 'th').filter((tag) => !/\bscope=/.test(tag))
}

/** Data tables rendered without `aria-label` / `aria-labelledby`. */
function unnamedTables(source: string): string[] {
  return tagsInFile(source, 'table').filter((tag) => !/\baria-label(ledby)?=/.test(tag))
}

describe('detector discriminates', () => {
  it('flags a header cell without scope and accepts one with scope', () => {
    expect(unscopedHeaders('<tr><th>文档</th></tr>')).toHaveLength(1)
    expect(unscopedHeaders('<tr><th scope="col">文档</th></tr>')).toHaveLength(0)
    expect(unscopedHeaders('<thead><tr><th scope="row">分组</th></tr></thead>')).toHaveLength(0)
  })

  it('flags an unnamed table and accepts either naming form', () => {
    expect(unnamedTables('<table className={styles.table}>')).toHaveLength(1)
    expect(unnamedTables('<table aria-label="操作记录">')).toHaveLength(0)
    expect(unnamedTables('<table aria-labelledby="usage-table-title">')).toHaveLength(0)
  })
})

describe('table semantics', () => {
  it('gives every header cell an explicit scope', () => {
    const missing: string[] = []
    let headers = 0
    for (const file of TSX_FILES) {
      const source = readFileSync(file, 'utf8')
      headers += tagsInFile(source, 'th').length
      missing.push(...unscopedHeaders(source).map((tag) => `${file}: ${tag.slice(0, 40)}`))
    }
    // 27 header cells across the five data tables; the ratchet forbids losing any of them.
    expect(headers).toBeGreaterThanOrEqual(27)
    expect(missing).toEqual([])
  })

  it('gives every data table an accessible name', () => {
    const unnamed: string[] = []
    let tables = 0
    for (const file of TSX_FILES) {
      const source = readFileSync(file, 'utf8')
      tables += tagsInFile(source, 'table').length
      unnamed.push(...unnamedTables(source).map((tag) => `${file}: ${tag.slice(0, 60)}`))
    }
    expect(tables).toBeGreaterThanOrEqual(5)
    expect(unnamed).toEqual([])
  })
})

describe('scrollable table wrappers stay keyboard reachable', () => {
  for (const wrapper of SCROLL_WRAPPERS) {
    it(`exposes ${wrapper.className} in ${wrapper.file} as a focusable named region`, () => {
      const source = readFileSync(join(SRC_ROOT, wrapper.file), 'utf8')
      const index = source.indexOf(wrapper.className)
      expect(index, `${wrapper.file} no longer renders ${wrapper.className}`).toBeGreaterThan(-1)
      const openTag = source.slice(
        source.lastIndexOf('<div', index),
        source.indexOf('>', index) + 1,
      )
      expect(openTag).toContain('tabIndex={0}')
      expect(openTag).toContain('role="region"')
      expect(openTag).toContain(`aria-label="${wrapper.label}"`)
    })
  }

  it('never marks a scroll container aria-hidden while keeping it focusable', () => {
    const offenders: string[] = []
    for (const file of TSX_FILES) {
      const source = readFileSync(file, 'utf8')
      for (const tag of tagsInFile(source, 'div')) {
        if (/tabIndex=\{0\}/.test(tag) && /aria-hidden="true"/.test(tag)) offenders.push(file)
      }
    }
    expect(offenders).toEqual([])
  })
})
