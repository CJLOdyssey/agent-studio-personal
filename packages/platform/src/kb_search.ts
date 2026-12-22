import { isCjkCodePoint } from './text.js'

/**
 * D12 full-text tokenisation without external PostgreSQL extensions:
 * - CJK runs are indexed as overlapping bigrams (unigrams are recorded at the same positions
 *   so single-character queries still match).
 * - Latin/digit words are lower-cased and indexed as whole tokens.
 * - The resulting tsvector literal carries positions so phrase queries can use `<->`.
 */
interface IndexedToken {
  lexeme: string
  position: number
}

function isWordCodePoint(codePoint: number): boolean {
  if (isCjkCodePoint(codePoint)) return false
  return (
    (codePoint >= 0x30 && codePoint <= 0x39) ||
    (codePoint >= 0x61 && codePoint <= 0x7a) ||
    (codePoint >= 0x41 && codePoint <= 0x5a) ||
    codePoint === 0x5f ||
    codePoint >= 0x00c0
  )
}

function tokenizeIndex(text: string): IndexedToken[] {
  const normalized = text.normalize('NFKC').toLowerCase()
  const chars = Array.from(normalized)
  const tokens: IndexedToken[] = []
  let position = 1
  let i = 0
  while (i < chars.length) {
    const codePoint = chars[i]!.codePointAt(0) ?? 0
    if (isCjkCodePoint(codePoint)) {
      const run: string[] = []
      while (i < chars.length) {
        const cp = chars[i]!.codePointAt(0) ?? 0
        if (!isCjkCodePoint(cp)) break
        run.push(chars[i]!)
        i += 1
      }
      if (run.length === 1) {
        tokens.push({ lexeme: run[0]!, position })
        position += 1
        continue
      }
      const start = position
      for (let j = 0; j < run.length - 1; j += 1) {
        tokens.push({ lexeme: `${run[j]}${run[j + 1]}`, position: start + j })
      }
      for (let j = 0; j < run.length; j += 1) {
        tokens.push({ lexeme: run[j]!, position: start + Math.min(j, run.length - 2) })
      }
      position = start + (run.length - 1)
      continue
    }
    if (isWordCodePoint(codePoint)) {
      const word: string[] = []
      while (i < chars.length) {
        const cp = chars[i]!.codePointAt(0) ?? 0
        if (!isWordCodePoint(cp)) break
        word.push(chars[i]!)
        i += 1
      }
      tokens.push({ lexeme: word.join(''), position })
      position += 1
      continue
    }
    i += 1
  }
  return tokens
}

function escapeTsvectorLexeme(lexeme: string): string {
  return lexeme.replace(/\\/g, '\\\\').replace(/'/g, "''")
}

function escapeTsqueryLexeme(lexeme: string): string {
  return lexeme.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

export function buildSearchTsv(text: string): string {
  const tokens = tokenizeIndex(text)
  if (tokens.length === 0) return ''
  const positions = new Map<string, number[]>()
  for (const token of tokens) {
    const list = positions.get(token.lexeme)
    if (list) list.push(token.position)
    else positions.set(token.lexeme, [token.position])
  }
  const entries: string[] = []
  for (const [lexeme, list] of positions) {
    const unique = Array.from(new Set(list)).sort((a, b) => a - b)
    entries.push(`'${escapeTsvectorLexeme(lexeme)}':${unique.join(',')}`)
  }
  return entries.join(' ')
}

/**
 * Builds a `to_tsquery('simple', ...)` input string with AND across separated keyword groups and
 * phrase adjacency inside each CJK run / contiguous word phrase.
 */
export function buildSearchTsqueryText(query: string): string {
  const normalized = query.normalize('NFKC').toLowerCase()
  const chars = Array.from(normalized)
  const groups: string[] = []
  let i = 0
  while (i < chars.length) {
    const codePoint = chars[i]!.codePointAt(0) ?? 0
    if (isCjkCodePoint(codePoint)) {
      const run: string[] = []
      while (i < chars.length) {
        const cp = chars[i]!.codePointAt(0) ?? 0
        if (!isCjkCodePoint(cp)) break
        run.push(chars[i]!)
        i += 1
      }
      if (run.length === 1) {
        groups.push(`'${escapeTsqueryLexeme(run[0]!)}'`)
      } else {
        const terms: string[] = []
        for (let j = 0; j < run.length - 1; j += 1) {
          terms.push(`'${escapeTsqueryLexeme(`${run[j]}${run[j + 1]}`)}'`)
        }
        groups.push(terms.join(' <-> '))
      }
      continue
    }
    if (isWordCodePoint(codePoint)) {
      const word: string[] = []
      while (i < chars.length) {
        const cp = chars[i]!.codePointAt(0) ?? 0
        if (!isWordCodePoint(cp)) break
        word.push(chars[i]!)
        i += 1
      }
      groups.push(`'${escapeTsqueryLexeme(word.join(''))}'`)
      continue
    }
    i += 1
  }
  if (groups.length === 0) return ''
  return groups.join(' & ')
}
