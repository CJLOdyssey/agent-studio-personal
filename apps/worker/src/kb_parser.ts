import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type ExcelJS from 'exceljs'
import type JSZip from 'jszip'

export const KB_PARSER_NAME = 'agentstudio-kb-parser'
export const KB_PARSER_VERSION = '1.0.0'

export const SUPPORTED_KB_EXTENSIONS = [
  'txt',
  'md',
  'markdown',
  'docx',
  'csv',
  'xlsx',
  'pdf',
  'html',
  'htm',
  'pptx',
] as const

export type SupportedKbExtension = (typeof SUPPORTED_KB_EXTENSIONS)[number]

/** 模板 CSV 导入的数据行上限（不含表头），与 openapi 契约一致。 */
const CSV_MAX_ROWS = 10_000

export const KB_PARSE_ERROR_MESSAGES: Record<string, string> = {
  PARSE_EMPTY_TEXT: '未读取到可用文本（可能是扫描件，当前版本不支持 OCR）',
  PARSE_CORRUPTED: '文件已损坏或受密码保护，无法解析',
  UNSUPPORTED_FILE_TYPE: '不支持的文件类型',
  PARSE_LIMIT_EXCEEDED:
    '文件内容超过解析限制（最多 50 个工作表、单表 100 万单元格，CSV 最多 10000 行）',
  CSV_TEMPLATE_INVALID: 'CSV 模板需含 question/answer 列且至少一行有效问答',
  INGEST_TIMEOUT: '文档处理超时，请重试或拆分文件',
  STORAGE_ERROR: '文件读取失败，请稍后重试',
  EMBEDDING_MODEL_UNAVAILABLE: '嵌入模型当前不可用，请稍后重试或在知识库设置中更换模型',
  EMBEDDING_FAILED: '文本向量化失败，请稍后重试',
  VLM_FAILED: '图片理解失败，请稍后重试',
  VLM_NOT_CONFIGURED: '请先在知识库设置中配置图片理解模型后重试',
  MALWARE_DETECTED: '文件未通过安全检测，已拒绝处理',
  CANCELED: '已取消',
}

export class KbParseError extends Error {
  constructor(
    readonly code: string,
    message: string = KB_PARSE_ERROR_MESSAGES[code] ?? '文件解析失败',
  ) {
    super(message)
    this.name = 'KbParseError'
  }
}

export interface ParsedDocument {
  text: string
  metadata: Record<string, unknown>
}

interface PageRange {
  page: number
  start: number
  end: number
}

export function isSupportedKbExtension(ext: string): ext is SupportedKbExtension {
  return (SUPPORTED_KB_EXTENSIONS as readonly string[]).includes(ext.toLowerCase())
}

function errorCodeOf(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

function cleanLines(lines: string[], repeatedLines: Set<string>): string[] {
  const output: string[] = []
  for (const rawLine of lines) {
    const line = rawLine.replace(/[\t ]+$/g, '')
    if (line.trim() === '') {
      if (output.length > 0 && output[output.length - 1] !== '') output.push('')
      continue
    }
    if (repeatedLines.has(line.trim())) continue
    output.push(line)
  }
  while (output.length > 0 && output[output.length - 1] === '') output.pop()
  return output
}

/**
 * Extracted text cleaning: normalize newlines, collapse 3+ blank lines to one blank line,
 * trim trailing whitespace and optionally remove short repeated page headers/footers.
 */
export function cleanExtractedText(pages: string[]): {
  text: string
  pages: PageRange[]
  page_count: number
} {
  const normalizedPages = pages.map((page) => page.replace(/\r\n?/g, '\n').replaceAll('\u0000', ''))
  const repeatedLines = new Set<string>()
  if (normalizedPages.length >= 2) {
    const counts = new Map<string, number>()
    for (const page of normalizedPages) {
      const seen = new Set<string>()
      for (const rawLine of page.split('\n')) {
        const trimmed = rawLine.trim()
        if (!trimmed || trimmed.length > 80) continue
        if (seen.has(trimmed)) continue
        seen.add(trimmed)
        counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1)
      }
    }
    const threshold = Math.ceil(normalizedPages.length * 0.5)
    for (const [line, count] of counts) {
      if (count >= threshold && count >= 2) repeatedLines.add(line)
    }
  }
  const cleanedPages = normalizedPages.map((page) => cleanLines(page.split('\n'), repeatedLines))
  let text = ''
  const ranges: PageRange[] = []
  cleanedPages.forEach((lines, index) => {
    const content = lines.join('\n').trim()
    if (!content) return
    if (text) text += '\n\n'
    const start = text.length
    text += content
    ranges.push({ page: index + 1, start, end: text.length })
  })
  return { text, pages: ranges, page_count: normalizedPages.length }
}

/** 单文档送图片理解模型的最大页数，超出部分只保留文本层。 */
export const PDF_VISION_MAX_PAGES = 20
/** 文本层字符数低于该值的页视为「扫描页」，值得交给图片理解模型。 */
const PDF_VISION_MIN_CHARS = 20

function pickVisionPages(pageTexts: string[]): number[] {
  const pages: number[] = []
  for (let index = 0; index < pageTexts.length; index += 1) {
    if (pages.length >= PDF_VISION_MAX_PAGES) break
    if ((pageTexts[index] ?? '').trim().length < PDF_VISION_MIN_CHARS) pages.push(index + 1)
  }
  return pages
}

/** 把指定 PDF 页渲染成 PNG，供图片理解模型生成描述。 */
export async function renderPdfPageImages(
  buffer: Buffer,
  pages: number[],
  options: { scale?: number } = {},
): Promise<Array<{ page: number; png: Buffer }>> {
  if (pages.length === 0) return []
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const { createCanvas } = await import('@napi-rs/canvas')
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useWorkerFetch: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  })
  const pdf = await loadingTask.promise
  const scale = options.scale ?? 1.5
  const rendered: Array<{ page: number; png: Buffer }> = []
  try {
    for (const pageNumber of pages) {
      if (pageNumber < 1 || pageNumber > pdf.numPages) continue
      const page = await pdf.getPage(pageNumber)
      const viewport = page.getViewport({ scale })
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
      const context = canvas.getContext('2d')
      // pdfjs 的类型声明面向 DOM，这里传的是 @napi-rs/canvas 的等价实现。
      const task = page.render({
        canvasContext: context as never,
        viewport,
        canvas: canvas as never,
      } as never)
      await task.promise
      rendered.push({ page: pageNumber, png: canvas.toBuffer('image/png') })
      page.cleanup()
    }
  } finally {
    await loadingTask.destroy().catch(() => undefined)
  }
  return rendered
}

async function parsePdf(buffer: Buffer): Promise<ParsedDocument> {
  let loadingTask:
    ReturnType<(typeof import('pdfjs-dist/legacy/build/pdf.mjs'))['getDocument']> | undefined
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useWorkerFetch: false,
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    })
    const pdf = await loadingTask.promise
    const pageTexts: string[] = []
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const content = await page.getTextContent()
      const parts: string[] = []
      for (const item of content.items) {
        if (!('str' in item)) continue
        parts.push(item.str)
        if (item.hasEOL) parts.push('\n')
        else parts.push(' ')
      }
      pageTexts.push(parts.join('').replace(/[ \t]+\n/g, '\n'))
      page.cleanup()
    }
    const cleaned = cleanExtractedText(pageTexts)
    if (!cleaned.text) {
      throw new KbParseError('PARSE_EMPTY_TEXT')
    }
    return {
      text: cleaned.text,
      metadata: {
        page_count: cleaned.page_count,
        pages: cleaned.pages,
        text_page_count: cleaned.pages.length,
        vision_pages: pickVisionPages(pageTexts),
      },
    }
  } catch (err) {
    if (err instanceof KbParseError) throw err
    const name = err instanceof Error ? err.name : ''
    const message = err instanceof Error ? err.message : ''
    if (/password/i.test(name) || /password|encrypted/i.test(message)) {
      throw new KbParseError('PARSE_CORRUPTED')
    }
    throw new KbParseError('PARSE_CORRUPTED')
  } finally {
    if (loadingTask) await loadingTask.destroy().catch(() => undefined)
  }
}

async function countZipEntries(buffer: Buffer, prefix: string): Promise<number> {
  try {
    const { default: JSZip } = await import('jszip')
    const zip = await JSZip.loadAsync(buffer)
    return Object.keys(zip.files).filter((name) => name.startsWith(prefix) && !zip.files[name]?.dir)
      .length
  } catch {
    return 0
  }
}

async function parseDocx(buffer: Buffer): Promise<ParsedDocument> {
  let rawText: string
  try {
    const { default: mammoth } = await import('mammoth')
    const result = await mammoth.extractRawText({ buffer })
    rawText = result.value
  } catch {
    throw new KbParseError('PARSE_CORRUPTED')
  }
  const imageCount = await countZipEntries(buffer, 'word/media/')
  const cleaned = cleanExtractedText([rawText])
  if (!cleaned.text) throw new KbParseError('PARSE_EMPTY_TEXT')
  return {
    text: cleaned.text,
    metadata: { image_count: imageCount, warning_count: 0 },
  }
}

type ParsedNode = {
  nodeName?: string
  tagName?: string
  value?: string
  childNodes?: ParsedNode[]
}

const HTML_SKIP_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'svg',
])

const HTML_BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'dd',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'td',
  'th',
  'tr',
  'ul',
])

function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase()
    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    const codePoint = lower.startsWith('#x')
      ? Number.parseInt(lower.slice(2), 16)
      : Number.parseInt(lower.slice(1), 10)
    if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return match
    try {
      return String.fromCodePoint(codePoint)
    } catch {
      return match
    }
  })
}

function extractPptParagraphs(xml: string): string[] {
  const paragraphs: string[] = []
  const paragraphPattern =
    /<(?:[A-Za-z0-9_]+:)?p(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?p\s*>/gi
  const textPattern = /<(?:[A-Za-z0-9_]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?t\s*>/gi
  for (const paragraphMatch of xml.matchAll(paragraphPattern)) {
    const runs: string[] = []
    const body = paragraphMatch[1] ?? ''
    for (const textMatch of body.matchAll(textPattern)) {
      const value = decodeXmlEntities(textMatch[1] ?? '')
      if (value) runs.push(value)
    }
    const line = runs.join('').trim()
    if (line) paragraphs.push(line)
  }
  return paragraphs
}

function collectHtmlText(node: ParsedNode, parts: string[]): void {
  if (node.tagName && HTML_SKIP_TAGS.has(node.tagName.toLowerCase())) return
  if (node.nodeName === '#text') {
    if (node.value) parts.push(node.value)
    return
  }
  for (const child of node.childNodes ?? []) collectHtmlText(child, parts)
  if (node.tagName && HTML_BLOCK_TAGS.has(node.tagName.toLowerCase())) parts.push('\n')
}

function findHtmlElement(node: ParsedNode, tagName: string): ParsedNode | null {
  if (node.tagName?.toLowerCase() === tagName) return node
  for (const child of node.childNodes ?? []) {
    const found = findHtmlElement(child, tagName)
    if (found) return found
  }
  return null
}

async function parsePptx(buffer: Buffer): Promise<ParsedDocument> {
  const { default: JSZip } = await import('jszip')
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buffer)
  } catch {
    throw new KbParseError('PARSE_CORRUPTED')
  }
  const slideNames = Object.keys(zip.files)
    .map((name) => {
      const match = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name)
      return match ? { name, number: Number(match[1]) } : null
    })
    .filter((item): item is { name: string; number: number } => item !== null)
    .sort((a, b) => a.number - b.number)
  if (slideNames.length === 0) throw new KbParseError('PARSE_CORRUPTED')
  const slideTexts: string[] = []
  for (const slide of slideNames) {
    const slideEntry = zip.file(slide.name)
    if (!slideEntry) continue
    const slideXml = await slideEntry.async('string')
    const paragraphs = extractPptParagraphs(slideXml)
    const notesEntry = zip.file(`ppt/notesSlides/notesSlide${slide.number}.xml`)
    if (notesEntry) {
      const notes = extractPptParagraphs(await notesEntry.async('string')).filter(
        (line) => !/^\d+$/.test(line),
      )
      if (notes.length > 0) paragraphs.push(`备注：${notes.join(' ')}`)
    }
    if (paragraphs.length > 0) {
      slideTexts.push(`第 ${slide.number} 页\n${paragraphs.join('\n')}`)
    }
  }
  const imageCount = Object.keys(zip.files).filter(
    (name) => name.startsWith('ppt/media/') && !zip.files[name]?.dir,
  ).length
  const text = slideTexts.join('\n\n').trim()
  if (!text) throw new KbParseError('PARSE_EMPTY_TEXT')
  return {
    text,
    metadata: {
      slide_count: slideNames.length,
      text_slide_count: slideTexts.length,
      image_count: imageCount,
    },
  }
}

function excelCellToText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean' || value instanceof Date) {
    return String(value)
  }
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText
        .map((part) => part.text)
        .join('')
        .trim()
    }
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
    if ('result' in value && value.result !== undefined)
      return excelCellToText(value.result as ExcelJS.CellValue)
    if ('formula' in value) return ''
  }
  return ''
}

async function parseXlsx(buffer: Buffer): Promise<ParsedDocument> {
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer)
  } catch {
    throw new KbParseError('PARSE_CORRUPTED')
  }
  if (workbook.worksheets.length > 50) throw new KbParseError('PARSE_LIMIT_EXCEEDED')
  const sheetTexts: string[] = []
  const sheetStats: Array<{ name: string; rows: number; cells: number }> = []
  for (const sheet of workbook.worksheets) {
    const lines: string[] = []
    let populatedCells = 0
    let populatedRows = 0
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const cells: string[] = []
      row.eachCell({ includeEmpty: false }, (cell) => {
        const text = excelCellToText(cell.value)
        if (text) {
          populatedCells += 1
          if (populatedCells > 1_000_000) throw new KbParseError('PARSE_LIMIT_EXCEEDED')
          cells.push(text.replace(/\s+/g, ' '))
        }
      })
      if (cells.length > 0) {
        populatedRows += 1
        lines.push(`row ${rowNumber}: ${cells.join(' | ')}`)
      }
    })
    if (lines.length > 0) {
      sheetTexts.push(`## Sheet: ${sheet.name}\n${lines.join('\n')}`)
      sheetStats.push({ name: sheet.name, rows: populatedRows, cells: populatedCells })
    }
  }
  const text = sheetTexts.join('\n\n').trim()
  if (!text) throw new KbParseError('PARSE_EMPTY_TEXT')
  return {
    text,
    metadata: {
      sheet_count: workbook.worksheets.length,
      non_empty_sheet_count: sheetStats.length,
      sheets: sheetStats,
    },
  }
}

async function parseHtml(raw: string): Promise<ParsedDocument> {
  try {
    const { parse } = await import('parse5')
    const document = parse(raw) as unknown as ParsedNode
    const titleNode = findHtmlElement(document, 'title')
    const titleParts: string[] = []
    if (titleNode) collectHtmlText(titleNode, titleParts)
    const title = titleParts.join('').trim()
    const bodyNode = findHtmlElement(document, 'body') ?? document
    const bodyParts: string[] = []
    collectHtmlText(bodyNode, bodyParts)
    const lines = bodyParts
      .join('')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .filter((line) => line.length > 0)
    const cleaned = cleanExtractedText([lines.join('\n')])
    if (!cleaned.text) throw new KbParseError('PARSE_EMPTY_TEXT')
    return { text: cleaned.text, metadata: title ? { title } : {} }
  } catch (err) {
    if (err instanceof KbParseError) throw err
    throw new KbParseError('PARSE_CORRUPTED')
  }
}

function parsePlainText(raw: string, ext: string): ParsedDocument {
  const text = raw.replace(/\r\n?/g, '\n').replaceAll('\u0000', '')
  const cleaned = cleanExtractedText([text])
  if (!cleaned.text) throw new KbParseError('PARSE_EMPTY_TEXT')
  const metadata: Record<string, unknown> = {}
  if (ext === 'csv') {
    const rowCount = cleaned.text.split('\n').filter((line) => line.trim().length > 0).length
    // 契约：模板导入数据行上限 10000（含表头行），超限按 PARSE_LIMIT_EXCEEDED 失败。
    if (rowCount > CSV_MAX_ROWS + 1) throw new KbParseError('PARSE_LIMIT_EXCEEDED')
    metadata.row_count = rowCount
  }
  return { text: cleaned.text, metadata }
}

export async function parseDocumentFile(
  inputPath: string,
  extension: string,
): Promise<ParsedDocument> {
  const ext = extension.replace(/^\./, '').toLowerCase()
  if (!isSupportedKbExtension(ext)) throw new KbParseError('UNSUPPORTED_FILE_TYPE')
  let buffer: Buffer
  try {
    buffer = await readFile(inputPath)
  } catch (err) {
    throw new KbParseError(
      'STORAGE_ERROR',
      `临时文件读取失败: ${errorCodeOf(err) ?? 'read_failed'}`,
    )
  }
  if (ext === 'pdf') return parsePdf(buffer)
  if (ext === 'docx') return parseDocx(buffer)
  if (ext === 'pptx') return parsePptx(buffer)
  if (ext === 'xlsx') return parseXlsx(buffer)
  if (ext === 'html' || ext === 'htm') return parseHtml(buffer.toString('utf8'))
  return parsePlainText(buffer.toString('utf8'), ext)
}

export function extensionFromFileName(fileName: string): string {
  return path.extname(fileName).replace(/^\./, '').toLowerCase()
}
