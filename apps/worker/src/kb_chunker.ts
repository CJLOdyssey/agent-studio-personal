import { KB_QA_TEMPLATE_COLUMNS } from '@agentstudio/contracts'
import { estimateTokens, isCjkCodePoint } from '@agentstudio/platform'

export type KbChunkMode = 'auto' | 'custom' | 'qa'

export interface PageRange {
  page: number
  start: number
  end: number
}

export interface KbChunkDraft {
  content: string
  token_count: number
  metadata: Record<string, unknown>
}

/**
 * 把文档名作为标题并入首块内容（对应 FastGPT collection 的「将标题加入索引」）。
 * 只改首块，其余块保持原样；名称空白或无分块时原样返回。
 */
export function applyDocumentTitle(chunks: KbChunkDraft[], title: string): KbChunkDraft[] {
  const name = title.trim()
  if (!name || chunks.length === 0) return chunks
  const first = chunks[0]
  if (!first) return chunks
  const content = `【文档】${name}\n${first.content}`
  return [
    {
      ...first,
      content,
      token_count: estimateTokens(content),
      metadata: { ...first.metadata, title: name },
    },
    ...chunks.slice(1),
  ]
}

export interface ChunkDocumentOptions {
  mode: KbChunkMode
  chunkSize?: number | null
  chunkOverlap?: number | null
  extension?: string
  metadata?: Record<string, unknown>
}

/** 对齐 FastGPT `chunkAutoChunkSize`（training/utils.ts，1000 tokens）。 */
export const AUTO_CHUNK_TOKENS = 1000
export const AUTO_CHUNK_OVERLAP_TOKENS = 120
export const MAX_CHUNK_CHARS = 16000

const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/
const SENTENCE_END_RE = /[。！？!?；;]/

interface Block {
  text: string
  start: number
  end: number
  heading: string | null
}

interface Piece {
  text: string
  start: number
  page: number | undefined
  heading: string | null
}

function normalizeInput(text: string): string {
  return text.replace(/\r\n?/g, '\n').replaceAll('\u0000', '')
}

function cleanPiece(text: string): string {
  return text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function extractBlocks(text: string): Block[] {
  const blocks: Block[] = []
  const lines = text.split('\n')
  let offset = 0
  let blockLines: string[] = []
  let blockStart = 0
  let blockEnd = 0
  let currentHeading: string | null = null

  const flush = (): void => {
    if (blockLines.length === 0) return
    const blockText = blockLines.join('\n')
    if (blockText.trim()) {
      blocks.push({ text: blockText, start: blockStart, end: blockEnd, heading: currentHeading })
    }
    blockLines = []
  }

  for (const line of lines) {
    const lineStart = offset
    const lineEnd = offset + line.length
    offset = lineEnd + 1
    if (line.trim() === '') {
      flush()
      continue
    }
    const headingMatch = HEADING_RE.exec(line)
    if (headingMatch) {
      currentHeading = headingMatch[2]!.trim()
    }
    if (blockLines.length === 0) {
      blockStart = lineStart
      blockEnd = lineEnd
    } else {
      blockEnd = lineEnd
    }
    blockLines.push(line)
  }
  flush()
  return blocks
}

function pageAtOffset(pages: PageRange[] | undefined, offset: number): number | undefined {
  if (!pages || pages.length === 0) return undefined
  for (const range of pages) {
    if (offset >= range.start && offset <= range.end) return range.page
  }
  return pages[0]!.page
}

function measure(text: string, byTokens: boolean): number {
  return byTokens ? estimateTokens(text) : Array.from(text).length
}

function takeTail(text: string, maxSize: number, byTokens: boolean): string {
  if (maxSize <= 0) return ''
  const chars = Array.from(text)
  let result = ''
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const candidate = chars[i]! + result
    if (measure(candidate, byTokens) > maxSize) break
    result = candidate
  }
  const trimmed = result.trimStart()
  if (!trimmed) return ''
  const boundary = trimmed.search(/[\s\n。！？!?；;]/)
  if (boundary >= 0 && boundary < trimmed.length - 1) {
    return trimmed.slice(boundary + 1).trimStart()
  }
  return trimmed
}

function sliceByMeasure(text: string, maxSize: number, byTokens: boolean): string[] {
  const chars = Array.from(text)
  const parts: string[] = []
  let current = ''
  for (const char of chars) {
    if (current && measure(current + char, byTokens) > maxSize) {
      parts.push(current)
      current = char
    } else {
      current += char
    }
  }
  if (current) parts.push(current)
  return parts
}

function splitTableRow(line: string, maxSize: number, byTokens: boolean): string[] {
  const cells = line.split(/\s*\|\s*/)
  if (cells.length <= 1) return sliceByMeasure(line, maxSize, byTokens)
  const rows: string[] = []
  let current = ''
  for (const cell of cells) {
    const candidate = current ? `${current} | ${cell}` : cell
    if (current && measure(candidate, byTokens) > maxSize) {
      rows.push(current)
      current = sliceByMeasure(cell, maxSize, byTokens).join(' | ')
    } else if (measure(candidate, byTokens) > maxSize) {
      const parts = sliceByMeasure(candidate, maxSize, byTokens)
      rows.push(...parts.slice(0, -1))
      current = parts[parts.length - 1] ?? ''
    } else {
      current = candidate
    }
  }
  if (current) rows.push(current)
  return rows
}

function splitLineBySentences(line: string, maxSize: number, byTokens: boolean): string[] {
  const pieces: string[] = []
  let current = ''
  const chars = Array.from(line)
  let buffer = ''
  for (const char of chars) {
    buffer += char
    const isSentenceEnd = SENTENCE_END_RE.test(char) || char === '\n'
    if (isSentenceEnd || buffer.length > 200) {
      current += buffer
      buffer = ''
      if (measure(current, byTokens) >= maxSize * 0.85) {
        pieces.push(current)
        current = ''
      }
    }
  }
  current += buffer
  if (current) pieces.push(current)
  const result: string[] = []
  for (const piece of pieces) {
    if (measure(piece, byTokens) <= maxSize) {
      if (piece.trim()) result.push(piece)
    } else {
      result.push(...sliceByMeasure(piece, maxSize, byTokens))
    }
  }
  return result
}

function splitOversizedBlock(
  text: string,
  maxSize: number,
  byTokens: boolean,
): Array<{ text: string; start: number; end: number }> {
  const pieces: Array<{ text: string; start: number; end: number }> = []
  let offset = 0
  for (const line of text.split('\n')) {
    const lineStart = offset
    offset += line.length + 1
    if (!line.trim()) continue
    if (measure(line, byTokens) <= maxSize) {
      pieces.push({ text: line, start: lineStart, end: lineStart + line.length })
      continue
    }
    const parts = /\s\|\s|^row\s+\d+:/i.test(line)
      ? splitTableRow(line, maxSize, byTokens)
      : splitLineBySentences(line, maxSize, byTokens)
    let cursor = 0
    for (const part of parts) {
      const found = line.indexOf(part, cursor)
      const start = found >= 0 ? lineStart + found : lineStart + cursor
      cursor = found >= 0 ? found + part.length : cursor + part.length
      if (part.trim()) pieces.push({ text: part, start, end: start + part.length })
    }
  }
  return pieces
}

function buildPieces(
  blocks: Block[],
  pages: PageRange[] | undefined,
  maxSize: number,
  byTokens: boolean,
): Piece[] {
  const result: Piece[] = []
  for (const block of blocks) {
    const page = pageAtOffset(pages, block.start)
    if (measure(block.text, byTokens) <= maxSize) {
      result.push({ text: block.text, start: block.start, page, heading: block.heading })
      continue
    }
    const parts = splitOversizedBlock(block.text, maxSize, byTokens)
    for (const part of parts) {
      result.push({
        text: part.text,
        start: block.start + part.start,
        page: pageAtOffset(pages, block.start + part.start) ?? page,
        heading: block.heading,
      })
    }
  }
  return result
}

function packPieces(
  pieces: Piece[],
  maxSize: number,
  overlap: number,
  byTokens: boolean,
): Array<{ content: string; page: number | undefined; heading: string | null }> {
  const chunks: Array<{ content: string; page: number | undefined; heading: string | null }> = []
  let current = ''
  let currentPage: number | undefined
  let currentHeading: string | null = null

  const pushCurrent = (): void => {
    const cleaned = cleanPiece(current)
    if (cleaned) {
      const clipped = Array.from(cleaned).slice(0, MAX_CHUNK_CHARS).join('')
      chunks.push({
        content: clipped,
        page: currentPage,
        heading: currentHeading,
      })
    }
  }

  for (const piece of pieces) {
    const cleanedPiece = cleanPiece(piece.text)
    if (!cleanedPiece) continue
    const candidate = current ? `${current}\n${cleanedPiece}` : cleanedPiece
    if (measure(candidate, byTokens) <= maxSize) {
      if (!current) {
        currentPage = piece.page
        currentHeading = piece.heading
      }
      current = candidate
      continue
    }
    if (current) {
      pushCurrent()
      const pieceSize = measure(cleanedPiece, byTokens)
      const allowedTail = Math.max(0, maxSize - pieceSize - 1)
      const tail =
        overlap > 0 && allowedTail > 0
          ? takeTail(current, Math.min(overlap, allowedTail), byTokens)
          : ''
      current = tail ? `${tail}\n${cleanedPiece}` : cleanedPiece
    } else {
      current = cleanedPiece
    }
    currentPage = piece.page
    currentHeading = piece.heading
  }
  if (current) pushCurrent()
  return chunks
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  const source = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i]!
    if (inQuotes) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += char
      }
      continue
    }
    if (char === '"' && field.length === 0) {
      inQuotes = true
      continue
    }
    if (char === ',') {
      row.push(field.trim())
      field = ''
      continue
    }
    if (char === '\n') {
      row.push(field.trim())
      field = ''
      if (row.some((cell) => cell.length > 0)) rows.push(row)
      row = []
      continue
    }
    field += char
  }
  row.push(field.trim())
  if (row.some((cell) => cell.length > 0)) rows.push(row)
  return rows
}

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '_')
}

const [TEMPLATE_QUESTION_HEADER, TEMPLATE_ANSWER_HEADER, TEMPLATE_SOURCE_HEADER] =
  KB_QA_TEMPLATE_COLUMNS
// 模版列名（唯一真源 `KB_QA_TEMPLATE_COLUMNS`）排在首位，其余为历史兼容别名。
const CSV_QUESTION_HEADERS = [TEMPLATE_QUESTION_HEADER, 'question', 'q', 'question_']
const CSV_ANSWER_HEADERS = [TEMPLATE_ANSWER_HEADER, 'answer', 'a']
const CSV_SOURCE_HEADERS = [TEMPLATE_SOURCE_HEADER, 'source']

function matchHeader(header: string[], candidates: string[]): number {
  return header.findIndex(
    (cell) => candidates.includes(cell) || candidates.some((name) => cell.includes(name)),
  )
}

function qaRowsToDrafts(
  dataRows: string[][],
  qIndex: number,
  aIndex: number,
  sIndex: number,
  firstDataRowNumber: number,
): KbChunkDraft[] {
  const drafts: KbChunkDraft[] = []
  dataRows.forEach((row, index) => {
    const question = (row[qIndex] ?? '').trim()
    const answer = (row[aIndex] ?? '').trim()
    if (!question || !answer) return
    const source = sIndex >= 0 ? (row[sIndex] ?? '').trim() : ''
    const baseMetadata: Record<string, unknown> = {
      row: firstDataRowNumber + index,
      qa_question: question,
    }
    if (source) baseMetadata.source = source
    const content = `${question}\n${answer}`
    const chars = Array.from(content)
    if (chars.length <= MAX_CHUNK_CHARS) {
      drafts.push({
        content,
        token_count: estimateTokens(content),
        metadata: baseMetadata,
      })
      return
    }
    const parts = sliceByMeasure(content, MAX_CHUNK_CHARS, false)
    parts.forEach((part, partIndex) => {
      drafts.push({
        content: part,
        token_count: estimateTokens(part),
        metadata: { ...baseMetadata, part: partIndex + 1 },
      })
    })
  })
  return drafts
}

function chunkQaRows(text: string): KbChunkDraft[] {
  const rows = parseCsvRows(text)
  if (rows.length === 0) return []
  const header = rows[0]!.map(normalizeHeader)
  const questionIndex = matchHeader(header, CSV_QUESTION_HEADERS)
  const answerIndex = matchHeader(header, CSV_ANSWER_HEADERS)
  const sourceIndex = header.findIndex((cell) => CSV_SOURCE_HEADERS.includes(cell))
  const hasHeader = questionIndex >= 0 && answerIndex >= 0
  return hasHeader
    ? qaRowsToDrafts(rows.slice(1), questionIndex, answerIndex, sourceIndex, 2)
    : qaRowsToDrafts(rows, 0, 1, 2, 1)
}

/**
 * 模板 CSV 导入专用切分：表头必须含 question/answer（可含 source），每行一个分段；
 * 表头缺列或没有有效问答行时返回空数组（由调用方判失败），不回退成按字符硬切。
 */
export function chunkCsvQaRows(text: string): KbChunkDraft[] {
  const normalized = normalizeInput(text).trim()
  if (!normalized) return []
  const rows = parseCsvRows(normalized)
  if (rows.length < 2) return []
  const header = rows[0]!.map(normalizeHeader)
  const questionIndex = matchHeader(header, CSV_QUESTION_HEADERS)
  const answerIndex = matchHeader(header, CSV_ANSWER_HEADERS)
  if (questionIndex < 0 || answerIndex < 0) return []
  const sourceIndex = header.findIndex((cell) => CSV_SOURCE_HEADERS.includes(cell))
  return qaRowsToDrafts(rows.slice(1), questionIndex, answerIndex, sourceIndex, 2)
}

/**
 * 模版 XLSX 导入专用切分：复用 xlsx 解析产物（`row N: 问题 | 答案 | 来源`）的行格式，
 * 表头需含 question/answer（可含 source），与 CSV 模板同语义，缺列/无有效行返回空数组。
 */
export function chunkXlsxQaRows(text: string): KbChunkDraft[] {
  const normalized = normalizeInput(text)
  let questionIndex = -1
  let answerIndex = -1
  let sourceIndex = -1
  let headerFound = false
  const dataRows: string[][] = []
  for (const rawLine of normalized.split('\n')) {
    const match = /^row\s+\d+:\s*(.*)$/i.exec(rawLine.trim())
    if (!match) continue
    const cells = match[1]!.split(' | ').map((cell) => cell.trim())
    if (!headerFound) {
      const header = cells.map(normalizeHeader)
      const q = matchHeader(header, CSV_QUESTION_HEADERS)
      const a = matchHeader(header, CSV_ANSWER_HEADERS)
      if (q >= 0 && a >= 0) {
        questionIndex = q
        answerIndex = a
        sourceIndex = header.findIndex((cell) => CSV_SOURCE_HEADERS.includes(cell))
        headerFound = true
      }
      continue
    }
    dataRows.push(cells)
  }
  if (!headerFound || dataRows.length === 0) return []
  return qaRowsToDrafts(dataRows, questionIndex, answerIndex, sourceIndex, 2)
}

export function chunkDocument(text: string, options: ChunkDocumentOptions): KbChunkDraft[] {
  const normalized = normalizeInput(text).trim()
  if (!normalized) return []
  if (options.mode === 'qa') {
    const qaDrafts = chunkQaRows(normalized)
    if (qaDrafts.length > 0) return qaDrafts
  }
  const byTokens = options.mode !== 'custom'
  const maxSize =
    options.mode === 'custom'
      ? Math.min(MAX_CHUNK_CHARS, Math.max(200, Math.floor(options.chunkSize ?? 800)))
      : AUTO_CHUNK_TOKENS
  const overlap =
    options.mode === 'custom'
      ? Math.min(500, Math.floor(maxSize / 2), Math.max(0, Math.floor(options.chunkOverlap ?? 0)))
      : AUTO_CHUNK_OVERLAP_TOKENS
  const metadata = options.metadata && typeof options.metadata === 'object' ? options.metadata : {}
  const pages = Array.isArray(metadata['pages'])
    ? (metadata['pages'] as unknown[]).filter((item): item is PageRange =>
        Boolean(
          item &&
          typeof item === 'object' &&
          typeof (item as PageRange).page === 'number' &&
          typeof (item as PageRange).start === 'number' &&
          typeof (item as PageRange).end === 'number',
        ),
      )
    : undefined
  const blocks = extractBlocks(normalized)
  const pieces = buildPieces(blocks, pages, maxSize, byTokens)
  const packed = packPieces(pieces, maxSize, overlap, byTokens)
  return packed
    .map((chunk) => {
      const chunkMetadata: Record<string, unknown> = {}
      if (chunk.page !== undefined) chunkMetadata.page = chunk.page
      if (chunk.heading) chunkMetadata.heading = chunk.heading.slice(0, 200)
      return {
        content: chunk.content,
        token_count: estimateTokens(chunk.content),
        metadata: chunkMetadata,
      }
    })
    .filter((chunk) => chunk.content.trim().length > 0)
}

export function isCjkText(char: string): boolean {
  return isCjkCodePoint(char.codePointAt(0) ?? 0)
}
