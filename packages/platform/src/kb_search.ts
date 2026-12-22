import { isCjkCodePoint } from './text.js'

/**
 * Full-text tokenisation without external PostgreSQL extensions:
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

export const RRF_K = 60

export interface RankedSearchCandidate<T = unknown> {
  id: string
  score?: number | null
  /** Stable input order (for example chunk seq) used only to break equal-RRF ties. */
  order?: number
  item?: T
}

export interface FusedSearchCandidate<T = unknown> {
  id: string
  /** Unnormalised weighted RRF score. */
  rrf: number
  /** RRF divided by the maximum RRF in this result set, in 0–1. */
  score: number
  vectorRank: number | null
  fullTextRank: number | null
  vectorScore: number | null
  fullTextScore: number | null
  order?: number
  item?: T
}

/**
 * Weighted reciprocal-rank fusion:
 *   rrf(i) = w / (k + rank_vec(i)) + (1 - w) / (k + rank_ft(i))
 * where ranks start at 1, k = 60, and a missing list contributes 0.
 * Ties are ordered by best single-list rank, then order, then id so results stay deterministic.
 */
export function fuseWeightedRrf<T>(
  vectorCandidates: readonly RankedSearchCandidate<T>[],
  fullTextCandidates: readonly RankedSearchCandidate<T>[],
  embeddingWeight: number,
): FusedSearchCandidate<T>[] {
  if (!Number.isFinite(embeddingWeight) || embeddingWeight < 0.1 || embeddingWeight > 0.9) {
    throw new RangeError('embeddingWeight must be between 0.1 and 0.9')
  }
  const vector = new Map<string, { rank: number; score: number | null; order?: number; item?: T }>()
  for (const candidate of vectorCandidates) {
    if (vector.has(candidate.id)) continue
    vector.set(candidate.id, {
      rank: vector.size + 1,
      score: typeof candidate.score === 'number' ? candidate.score : null,
      ...(candidate.order !== undefined ? { order: candidate.order } : {}),
      ...(candidate.item !== undefined ? { item: candidate.item } : {}),
    })
  }
  const fullText = new Map<
    string,
    { rank: number; score: number | null; order?: number; item?: T }
  >()
  for (const candidate of fullTextCandidates) {
    if (fullText.has(candidate.id)) continue
    fullText.set(candidate.id, {
      rank: fullText.size + 1,
      score: typeof candidate.score === 'number' ? candidate.score : null,
      ...(candidate.order !== undefined ? { order: candidate.order } : {}),
      ...(candidate.item !== undefined ? { item: candidate.item } : {}),
    })
  }
  const ids = new Set<string>([...vector.keys(), ...fullText.keys()])
  const fused = Array.from(ids).map((id) => {
    const vectorEntry = vector.get(id)
    const fullTextEntry = fullText.get(id)
    const rrf =
      (vectorEntry ? embeddingWeight / (RRF_K + vectorEntry.rank) : 0) +
      (fullTextEntry ? (1 - embeddingWeight) / (RRF_K + fullTextEntry.rank) : 0)
    const order = vectorEntry?.order ?? fullTextEntry?.order
    const item = vectorEntry?.item ?? fullTextEntry?.item
    return {
      id,
      rrf,
      score: 0,
      vectorRank: vectorEntry?.rank ?? null,
      fullTextRank: fullTextEntry?.rank ?? null,
      vectorScore: vectorEntry?.score ?? null,
      fullTextScore: fullTextEntry?.score ?? null,
      ...(order !== undefined ? { order } : {}),
      ...(item !== undefined ? { item } : {}),
    }
  })
  const maxRrf = fused.reduce((max, entry) => Math.max(max, entry.rrf), 0)
  for (const entry of fused) {
    entry.score = maxRrf > 0 ? entry.rrf / maxRrf : 0
  }
  const bestRank = (entry: FusedSearchCandidate<T>): number =>
    Math.min(
      entry.vectorRank ?? Number.MAX_SAFE_INTEGER,
      entry.fullTextRank ?? Number.MAX_SAFE_INTEGER,
    )
  fused.sort((a, b) => {
    const diff = b.rrf - a.rrf
    if (Math.abs(diff) > 1e-12) return diff
    const rankDiff = bestRank(a) - bestRank(b)
    if (rankDiff !== 0) return rankDiff
    const orderDiff = (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER)
    if (orderDiff !== 0) return orderDiff
    return a.id.localeCompare(b.id)
  })
  return fused
}

/**
 * Applies a token budget to ranked chunks. Once the budget is reached no further chunk is added;
 * the first chunk is always kept so a hit set is never silently emptied by a small budget.
 */
export function selectByTokenBudget<T extends { token_count: number }>(
  items: readonly T[],
  limit: number,
): T[] {
  if (items.length === 0) return []
  const budget = Number.isFinite(limit) && limit > 0 ? limit : 0
  const selected: T[] = []
  let used = 0
  for (const item of items) {
    const tokens = Number.isFinite(item.token_count) ? Math.max(0, item.token_count) : 0
    if (selected.length > 0 && used + tokens > budget) break
    selected.push(item)
    used += tokens
    if (used >= budget) break
  }
  return selected
}

export interface RerankScoreEntry {
  index: number
  score: number
}

export interface RerankedSearchCandidate<T> {
  id: string
  order: number
  score: number
  recallScore: number
  recallNorm: number
  rerankScore: number
  item: T
}

function clampUnitScore(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

/**
 * Blends normalized rerank scores with max-normalized recall scores:
 * final = rerankWeight * rerankScore + (1 - rerankWeight) * recallNorm.
 * Candidates absent from the rerank response are omitted; ties keep recall order then id.
 */
export function applyWeightedRerank<T>(
  candidates: RankedSearchCandidate<T>[],
  rerankScores: RerankScoreEntry[],
  options: { rerankWeight: number; similarity: number },
): RerankedSearchCandidate<T>[] {
  if (candidates.length === 0 || rerankScores.length === 0) return []
  const recallScoreOf = (candidate: RankedSearchCandidate<T>): number =>
    typeof candidate.score === 'number' && Number.isFinite(candidate.score) ? candidate.score : 0
  const maxRecall = Math.max(0, ...candidates.map(recallScoreOf))
  const seen = new Set<number>()
  const blended: RerankedSearchCandidate<T>[] = []
  for (const entry of rerankScores) {
    if (
      !Number.isInteger(entry.index) ||
      entry.index < 0 ||
      entry.index >= candidates.length ||
      seen.has(entry.index)
    ) {
      continue
    }
    seen.add(entry.index)
    const rerankScore = clampUnitScore(entry.score)
    if (options.similarity > 0 && rerankScore < options.similarity) continue
    const candidate = candidates[entry.index]!
    const recallScore = recallScoreOf(candidate)
    const recallNorm = maxRecall > 0 ? clampUnitScore(recallScore / maxRecall) : 0
    const score = clampUnitScore(
      options.rerankWeight * rerankScore + (1 - options.rerankWeight) * recallNorm,
    )
    blended.push({
      id: candidate.id,
      order: candidate.order ?? 0,
      score,
      recallScore,
      recallNorm,
      rerankScore,
      item: candidate.item as T,
    })
  }
  blended.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (a.order !== b.order) return a.order - b.order
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
  return blended
}
