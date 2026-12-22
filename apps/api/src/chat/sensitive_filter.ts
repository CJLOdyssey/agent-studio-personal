import { readFileSync, statSync } from 'node:fs'
import type { Logger } from 'pino'

/**
 * Server-side "发送前隐私保护" rule engine (D21 / D03 / AC-21).
 *
 * Rules are evaluated on chat input text, readable attachment excerpts (wired with attachments)
 * and model output. Matching never returns or logs the raw matched text: callers only receive
 * hit categories, the earliest match offset (for output truncation) and the active rule version.
 *
 * The built-in rules cover phone numbers, 18-digit Chinese ID numbers, 16–19 digit bank cards,
 * `sk-` / `AKIA` / `Bearer` API key shapes and an optional JSON custom-term table. When
 * `rulesPath` is configured the JSON file is hot-reloaded by mtime, so rule updates take effect
 * without restarting the process while every audit entry records the active rule version.
 */

export type SensitiveCategory = 'phone' | 'id_card' | 'bank_card' | 'api_key' | 'custom'

export interface SensitiveDetection {
  categories: SensitiveCategory[]
  matchIndex: number
  ruleVersion: string
}

export interface SensitiveFilterLogger {
  warn: (obj: Record<string, unknown>, msg: string) => void
}

export interface SensitiveContentFilterOptions {
  /** Optional JSON rules file: `{"version": "...", "custom_terms": ["..."]}`. */
  rulesPath?: string
  logger?: Pick<Logger, 'warn'> | SensitiveFilterLogger
}

export const SENSITIVE_FILTER_RULE_VERSION = 'builtin-2026-12-22.1'
export const SENSITIVE_OUTPUT_REPLACEMENT = '〔内容因包含敏感信息已被隐藏〕'

const MAX_CUSTOM_TERMS = 200
const MIN_CUSTOM_TERM_LENGTH = 2
const MAX_CUSTOM_TERM_LENGTH = 60

const BUILTIN_RULES: ReadonlyArray<{ category: SensitiveCategory; pattern: RegExp }> = [
  {
    category: 'api_key',
    pattern: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{16,}/g,
  },
  {
    category: 'api_key',
    pattern: /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![0-9A-Z])/g,
  },
  {
    category: 'api_key',
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/g,
  },
  {
    category: 'phone',
    pattern: /(?<!\d)(?:(?:\+|00)?86[-\s]?)?1[3-9]\d(?:[-\s]?\d{4}){2}(?!\d)/g,
  },
  {
    category: 'id_card',
    pattern:
      /(?<!\d)[1-9]\d{5}[-\s]?(?:18|19|20)\d{2}[-\s]?(?:0[1-9]|1[0-2])[-\s]?(?:0[1-9]|[12]\d|3[01])[-\s]?\d{3}[\dXx](?![\dXx])/g,
  },
  {
    category: 'bank_card',
    pattern: /(?<!\d)(?:\d[-\s]?){15,18}\d(?!\d)/g,
  },
]

const CATEGORY_ORDER: SensitiveCategory[] = ['phone', 'id_card', 'bank_card', 'api_key', 'custom']

interface Span {
  category: SensitiveCategory
  start: number
  end: number
}

interface RulesSnapshot {
  version: string
  customTerms: string[]
  customPatterns: RegExp[]
  mtimeMs: number | null
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function builtinSnapshot(): RulesSnapshot {
  return {
    version: SENSITIVE_FILTER_RULE_VERSION,
    customTerms: [],
    customPatterns: [],
    mtimeMs: null,
  }
}

function compileCustomTerms(terms: string[]): { terms: string[]; patterns: RegExp[] } {
  const unique = new Set<string>()
  for (const raw of terms) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (
      trimmed.length >= MIN_CUSTOM_TERM_LENGTH &&
      trimmed.length <= MAX_CUSTOM_TERM_LENGTH &&
      unique.size < MAX_CUSTOM_TERMS
    ) {
      unique.add(trimmed)
    }
  }
  const list = [...unique]
  return {
    terms: list,
    patterns: list.map((term) => new RegExp(escapeRegExp(term), 'gi')),
  }
}

function overlaps(a: Span, b: Span): boolean {
  return a.start < b.end && b.start < a.end
}

function collectMatches(text: string, rules: RulesSnapshot): Span[] {
  const spans: Span[] = []
  for (const rule of BUILTIN_RULES) {
    const regex = new RegExp(rule.pattern.source, rule.pattern.flags)
    let found = 0
    for (let match = regex.exec(text); match !== null && found < 500; match = regex.exec(text)) {
      const start = match.index
      const end = start + match[0].length
      if (rule.category === 'bank_card') {
        const digits = match[0].replace(/[-\s]/g, '')
        if (digits.length < 16 || digits.length > 19) continue
      }
      spans.push({ category: rule.category, start, end })
      found += 1
      if (match[0].length === 0) regex.lastIndex += 1
    }
  }
  let customFound = 0
  for (const regex of rules.customPatterns) {
    const fresh = new RegExp(regex.source, regex.flags)
    for (
      let match = fresh.exec(text);
      match !== null && customFound < 500;
      match = fresh.exec(text)
    ) {
      spans.push({
        category: 'custom',
        start: match.index,
        end: match.index + match[0].length,
      })
      customFound += 1
      if (match[0].length === 0) fresh.lastIndex += 1
    }
  }

  // An 18-digit ID card can superficially satisfy the generic 16–19 digit bank-card shape.
  // Keep the more specific ID-card category only for overlapping spans. The same applies to a
  // phone number embedded inside a longer numeric span.
  const idSpans = spans.filter((span) => span.category === 'id_card')
  const bankSpans = spans.filter((span) => span.category === 'bank_card')
  const phoneSpans = spans.filter((span) => span.category === 'phone')
  const filtered = spans.filter((span) => {
    if (span.category === 'bank_card') {
      return !idSpans.some((id) => overlaps(span, id))
    }
    if (span.category === 'phone') {
      return !idSpans.some((id) => overlaps(span, id)) && !bankSpans.some((b) => overlaps(span, b))
    }
    return true
  })
  // Guard against exact duplicate spans from identical custom/builtin rules.
  const seen = new Set<string>()
  const deduped: Span[] = []
  for (const span of filtered) {
    const key = `${span.category}:${span.start}:${span.end}`
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(span)
  }
  // `phoneSpans` is only referenced to keep the filter intent explicit above.
  void phoneSpans
  return deduped
}

function computeHoldLength(text: string, rules: RulesSnapshot): number {
  if (text.length === 0) return 0
  let hold = 0

  // Numeric suffixes may still grow into a phone / ID card / bank card match.
  const numeric = text.match(/(?:(?:\+|00)?86[-\s]?)?[0-9][0-9\s-]{0,23}[0-9Xx]?$/)
  if (numeric) hold = Math.max(hold, numeric[0].length)

  // Trailing identifier-shaped token may still grow into an API key.
  const tokenMatch = text.match(/[A-Za-z0-9._~+/=_-]+$/)
  if (tokenMatch) {
    const token = tokenMatch[0]
    const tokenStart = text.length - token.length
    const lower = token.toLowerCase()
    const skIdx = lower.lastIndexOf('sk-')
    if (skIdx >= 0) {
      const before = tokenStart + skIdx > 0 ? text[tokenStart + skIdx - 1]! : ''
      const after = token.slice(skIdx + 3)
      if ((before === '' || !/[A-Za-z0-9_-]/.test(before)) && /^[A-Za-z0-9_-]*$/.test(after)) {
        hold = Math.max(hold, token.length - skIdx)
      }
    } else if (lower === 's' || lower === 'sk') {
      const before = tokenStart > 0 ? text[tokenStart - 1]! : ''
      if (before === '' || !/[A-Za-z0-9_-]/.test(before)) hold = Math.max(hold, token.length)
    }

    const akiaIdx = token.lastIndexOf('AKIA')
    if (akiaIdx >= 0) {
      const after = token.slice(akiaIdx + 4)
      if (/^[0-9A-Z]*$/.test(after) && after.length < 16) {
        hold = Math.max(hold, token.length - akiaIdx)
      }
    } else if (/^(?:A|AK|AKI)$/.test(token)) {
      const before = tokenStart > 0 ? text[tokenStart - 1]! : ''
      if (before === '' || !/[A-Za-z0-9]/.test(before)) hold = Math.max(hold, token.length)
    }
  }

  // Bearer prefix or a short token following Bearer.
  const bearer = text.match(/(?:^|[\s])(Bearer(?:\s+[A-Za-z0-9._~+/=-]*)?)$/i)
  if (bearer?.[1]) {
    hold = Math.max(hold, bearer[1].length)
  } else {
    const bearerPartial = text.match(/(?:^|[\s])(B|Be|Bea|Bear|Beare)$/i)
    if (bearerPartial?.[1]) hold = Math.max(hold, bearerPartial[1].length)
  }

  // Custom terms: hold the longest suffix that could be a prefix of a configured term.
  const lowerText = text.toLowerCase()
  for (const term of rules.customTerms) {
    const lowerTerm = term.toLowerCase()
    const maxLen = Math.min(term.length - 1, text.length)
    for (let len = maxLen; len > 0; len -= 1) {
      if (lowerText.endsWith(lowerTerm.slice(0, len))) {
        hold = Math.max(hold, len)
        break
      }
    }
  }

  return Math.min(text.length, hold)
}

export class SensitiveContentFilter {
  private readonly rulesPath?: string
  private readonly logger?: Pick<Logger, 'warn'> | SensitiveFilterLogger
  private snapshot: RulesSnapshot

  constructor(options: SensitiveContentFilterOptions = {}) {
    this.rulesPath = options.rulesPath
    this.logger = options.logger
    this.snapshot = this.loadSnapshot() ?? builtinSnapshot()
  }

  get ruleVersion(): string {
    return this.currentRules().version
  }

  /** Detects sensitive categories and the earliest match offset without exposing raw text. */
  detect(text: string): SensitiveDetection | null {
    if (text.length === 0) return null
    const rules = this.currentRules()
    const spans = collectMatches(text, rules)
    if (spans.length === 0) return null
    const earliest = Math.min(...spans.map((span) => span.start))
    const categories = CATEGORY_ORDER.filter((category) =>
      spans.some((span) => span.category === category),
    )
    return { categories, matchIndex: earliest, ruleVersion: rules.version }
  }

  /**
   * Returns the length of `text` that is safe to stream right now: everything before a trailing
   * suffix that could still grow into a sensitive match.
   */
  safeStreamLength(text: string): number {
    const rules = this.currentRules()
    const hold = computeHoldLength(text, rules)
    return Math.max(0, text.length - hold)
  }

  private currentRules(): RulesSnapshot {
    if (!this.rulesPath) return this.snapshot
    const reloaded = this.loadSnapshot()
    if (reloaded) this.snapshot = reloaded
    return this.snapshot
  }

  private loadSnapshot(): RulesSnapshot | null {
    if (!this.rulesPath) return null
    try {
      const stat = statSync(this.rulesPath)
      if (this.snapshot && this.snapshot.mtimeMs === stat.mtimeMs) return this.snapshot
      const parsed: unknown = JSON.parse(readFileSync(this.rulesPath, 'utf8'))
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('invalid rules json')
      }
      const object = parsed as { version?: unknown; custom_terms?: unknown }
      const version =
        typeof object.version === 'string' && object.version.trim().length > 0
          ? object.version.trim().slice(0, 40)
          : SENSITIVE_FILTER_RULE_VERSION
      let rawTerms: unknown[] = []
      if (object.custom_terms !== undefined) {
        if (!Array.isArray(object.custom_terms)) throw new Error('custom_terms must be an array')
        rawTerms = object.custom_terms
      }
      const custom = compileCustomTerms(
        rawTerms.filter((item): item is string => typeof item === 'string'),
      )
      return {
        version,
        customTerms: custom.terms,
        customPatterns: custom.patterns,
        mtimeMs: stat.mtimeMs,
      }
    } catch (err) {
      this.logger?.warn(
        {
          error: err instanceof Error ? err.name : 'unknown',
          rules_path: this.rulesPath,
        },
        'sensitive filter rules reload failed; keeping previous rules',
      )
      return null
    }
  }
}
