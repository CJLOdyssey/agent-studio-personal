import path from 'node:path'
import { fileExtension, sanitizeFileName } from '../files/files_validation.js'

export const KB_DOCUMENT_MAX_BYTES_HARD = 524_288_000
export const KB_DOCUMENT_NAME_MAX_CHARS = 80

/** 图片数据集支持的单图格式与体积上限（与 docs/api_contract.md 的 POST /files 说明一致）。 */
export const KB_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'])
export const KB_IMAGE_MAX_BYTES = 10 * 1024 * 1024

export function isKbImageExtension(ext: string): boolean {
  return KB_IMAGE_EXTENSIONS.has(ext.replace(/^\./, '').toLowerCase())
}

export const KB_DOCUMENT_EXTENSIONS = new Set([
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
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
])

const OOXML_MIMES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/zip',
  'application/octet-stream',
])

const KB_DOCUMENT_MIMES: Record<string, Set<string>> = {
  pdf: new Set(['application/pdf', 'application/octet-stream']),
  docx: new Set([
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
    'application/octet-stream',
  ]),
  xlsx: new Set([
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip',
    'application/octet-stream',
  ]),
  pptx: new Set([
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip',
    'application/octet-stream',
  ]),
  csv: new Set([
    'text/csv',
    'application/csv',
    'text/plain',
    'application/vnd.ms-excel',
    'application/octet-stream',
  ]),
  html: new Set(['text/html', 'application/xhtml+xml', 'text/plain', 'application/octet-stream']),
  htm: new Set(['text/html', 'application/xhtml+xml', 'text/plain', 'application/octet-stream']),
  md: new Set(['text/markdown', 'text/x-markdown', 'text/plain', 'application/octet-stream']),
  markdown: new Set(['text/markdown', 'text/x-markdown', 'text/plain', 'application/octet-stream']),
  txt: new Set(['text/plain', 'application/octet-stream']),
  png: new Set(['image/png', 'application/octet-stream']),
  jpg: new Set(['image/jpeg', 'image/jpg', 'application/octet-stream']),
  jpeg: new Set(['image/jpeg', 'image/jpg', 'application/octet-stream']),
  webp: new Set(['image/webp', 'application/octet-stream']),
  gif: new Set(['image/gif', 'application/octet-stream']),
  bmp: new Set(['image/bmp', 'image/x-ms-bmp', 'application/octet-stream']),
}

export type KbUploadErrorCode = 'UNSUPPORTED_FILE_TYPE' | 'FILE_TOO_LARGE' | 'VALIDATION_ERROR'

export interface KbUploadValidationError {
  code: KbUploadErrorCode
  message: string
}

export function normalizeMime(raw: string): string {
  return raw.split(';')[0]?.trim().toLowerCase() || 'application/octet-stream'
}

function isPdfMagic(head: Uint8Array): boolean {
  const prefix = Buffer.from(head.subarray(0, 5)).toString('latin1')
  return prefix === '%PDF-'
}

function isZipMagic(head: Uint8Array): boolean {
  return (
    head.byteLength >= 4 &&
    head[0] === 0x50 &&
    head[1] === 0x4b &&
    head[2] === 0x03 &&
    head[3] === 0x04
  )
}

function isPngMagic(head: Uint8Array): boolean {
  return (
    head.byteLength >= 8 &&
    head[0] === 0x89 &&
    head[1] === 0x50 &&
    head[2] === 0x4e &&
    head[3] === 0x47 &&
    head[4] === 0x0d &&
    head[5] === 0x0a &&
    head[6] === 0x1a &&
    head[7] === 0x0a
  )
}

function isJpegMagic(head: Uint8Array): boolean {
  return head.byteLength >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff
}

function isGifMagic(head: Uint8Array): boolean {
  if (head.byteLength < 6) return false
  const sig = Buffer.from(head.subarray(0, 6)).toString('latin1')
  return sig === 'GIF87a' || sig === 'GIF89a'
}

function isWebpMagic(head: Uint8Array): boolean {
  return (
    head.byteLength >= 12 &&
    Buffer.from(head.subarray(0, 4)).toString('latin1') === 'RIFF' &&
    Buffer.from(head.subarray(8, 12)).toString('latin1') === 'WEBP'
  )
}

function isBmpMagic(head: Uint8Array): boolean {
  return head.byteLength >= 2 && head[0] === 0x42 && head[1] === 0x4d
}

function hasImageMagic(ext: string, head: Uint8Array): boolean {
  if (ext === 'png') return isPngMagic(head)
  if (ext === 'jpg' || ext === 'jpeg') return isJpegMagic(head)
  if (ext === 'gif') return isGifMagic(head)
  if (ext === 'webp') return isWebpMagic(head)
  if (ext === 'bmp') return isBmpMagic(head)
  return false
}

function looksLikeBinary(head: Uint8Array): boolean {
  if (head.includes(0)) return true
  if (isPdfMagic(head) || isZipMagic(head)) return true
  if (head.byteLength >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return true
  if (
    head.byteLength >= 4 &&
    head[0] === 0x89 &&
    head[1] === 0x50 &&
    head[2] === 0x4e &&
    head[3] === 0x47
  )
    return true
  if (
    head.byteLength >= 4 &&
    head[0] === 0x47 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x38
  )
    return true
  if (head.byteLength >= 2 && head[0] === 0x4d && head[1] === 0x5a) return true
  return false
}

export function validateKbDocumentUpload(input: {
  name: string
  mime: string
  sizeBytes: number
  head: Uint8Array
  maxBytes: number
}): KbUploadValidationError | null {
  const name = sanitizeFileName(input.name)
  const ext = fileExtension(name)
  if (!KB_DOCUMENT_EXTENSIONS.has(ext)) {
    return {
      code: 'UNSUPPORTED_FILE_TYPE',
      message:
        '不支持该文件类型，仅支持 txt/md/markdown/docx/csv/xlsx/pdf/html/htm/pptx 以及图片 png/jpg/jpeg/webp/gif/bmp。',
    }
  }
  const maxBytes = KB_IMAGE_EXTENSIONS.has(ext)
    ? Math.min(input.maxBytes, KB_IMAGE_MAX_BYTES)
    : input.maxBytes
  if (input.sizeBytes > maxBytes) {
    const mb = Math.max(1, Math.round(maxBytes / (1024 * 1024)))
    return {
      code: 'FILE_TOO_LARGE',
      message: KB_IMAGE_EXTENSIONS.has(ext)
        ? `单张图片不能超过 ${mb} MB。`
        : `单个知识库文档不能超过当前上限（${mb} MB）。`,
    }
  }
  if (input.sizeBytes === 0) {
    return { code: 'VALIDATION_ERROR', message: '文件内容为空，无法上传。' }
  }
  const mime = normalizeMime(input.mime)
  const allowedMimes = KB_DOCUMENT_MIMES[ext]
  if (!allowedMimes || !allowedMimes.has(mime)) {
    return {
      code: 'UNSUPPORTED_FILE_TYPE',
      message: '文件 MIME 类型与扩展名不匹配。',
    }
  }
  if (ext === 'pdf') {
    if (!isPdfMagic(input.head)) {
      return { code: 'UNSUPPORTED_FILE_TYPE', message: 'PDF 文件头校验失败。' }
    }
    return null
  }
  if (ext === 'docx' || ext === 'xlsx' || ext === 'pptx') {
    if (!isZipMagic(input.head) || !OOXML_MIMES.has(mime)) {
      return { code: 'UNSUPPORTED_FILE_TYPE', message: 'Office 文档文件头校验失败。' }
    }
    return null
  }
  if (KB_IMAGE_EXTENSIONS.has(ext)) {
    if (!hasImageMagic(ext, input.head)) {
      return { code: 'UNSUPPORTED_FILE_TYPE', message: '图片文件头校验失败。' }
    }
    return null
  }
  if (looksLikeBinary(input.head)) {
    return {
      code: 'UNSUPPORTED_FILE_TYPE',
      message: '文本文件包含二进制内容或伪造文件头，已拒绝上传。',
    }
  }
  return null
}

function hasControlChars(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.codePointAt(0) ?? 0
    return code <= 0x1f || code === 0x7f
  })
}

export function truncateDocumentName(name: string, maxChars = KB_DOCUMENT_NAME_MAX_CHARS): string {
  const chars = Array.from(name)
  if (chars.length <= maxChars) return name
  const ext = path.extname(name)
  const extChars = Array.from(ext)
  if (!ext || extChars.length >= maxChars) {
    return chars.slice(0, maxChars).join('')
  }
  const charsWithoutExt = chars.slice(0, chars.length - extChars.length)
  const keep = Math.max(1, maxChars - extChars.length)
  return `${charsWithoutExt.slice(0, keep).join('')}${ext}`
}

export interface NormalizedDocumentName {
  name?: string
  error?: string
}

/**
 * Explicit names must keep the source extension (or omit it, in which case the source extension is
 * appended); default names are truncated to 80 characters while keeping the extension.
 */
export function normalizeDocumentName(
  rawName: string | undefined,
  sourceFileName: string,
): NormalizedDocumentName {
  const source = sanitizeFileName(sourceFileName)
  const sourceExt = fileExtension(source)
  if (rawName === undefined) {
    return { name: truncateDocumentName(source) }
  }
  const trimmed = rawName.normalize('NFC').trim()
  if (!trimmed) return { error: '文档名称不能为空。' }
  if (hasControlChars(trimmed)) return { error: '文档名称不能包含控制字符。' }
  if (Array.from(trimmed).length > KB_DOCUMENT_NAME_MAX_CHARS) {
    return { error: '文档名称长度不能超过 80 个字符。' }
  }
  const cleaned = sanitizeFileName(trimmed)
  const lower = cleaned.toLowerCase()
  const suffix = `.${sourceExt}`
  let normalized: string
  if (lower.endsWith(suffix)) {
    normalized = cleaned
  } else if (path.extname(cleaned) === '') {
    normalized = `${cleaned}${suffix}`
  } else {
    return { error: `文档名称必须保留原扩展名 .${sourceExt}。` }
  }
  if (Array.from(normalized).length > KB_DOCUMENT_NAME_MAX_CHARS) {
    return { error: '文档名称长度不能超过 80 个字符。' }
  }
  return { name: normalized }
}

export function nextDocumentName(baseName: string, existingLowerNames: Set<string>): string {
  if (!existingLowerNames.has(baseName.trim().toLowerCase())) return baseName
  const ext = path.extname(baseName)
  const baseChars = Array.from(baseName)
  const extChars = Array.from(ext)
  const stemChars =
    extChars.length > 0 ? baseChars.slice(0, baseChars.length - extChars.length) : baseChars
  for (let index = 2; index < 100_000; index += 1) {
    const suffix = ` (${index})`
    const suffixChars = Array.from(suffix)
    const keep = Math.max(1, KB_DOCUMENT_NAME_MAX_CHARS - suffixChars.length - extChars.length)
    const candidate = `${stemChars.slice(0, keep).join('')}${suffix}${extChars.join('')}`
    if (!existingLowerNames.has(candidate.toLowerCase())) return candidate
  }
  throw new Error('unable to allocate unique document name')
}

export function validateKbName(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return '知识库名称不能为空。'
  if (hasControlChars(trimmed)) return '知识库名称不能包含控制字符。'
  if (Array.from(trimmed).length > 30) return '知识库名称长度不能超过 30 个字符。'
  return null
}

export function validateFolderName(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return '文件夹名称不能为空。'
  if (hasControlChars(trimmed)) return '文件夹名称不能包含控制字符。'
  if (Array.from(trimmed).length > 100) return '文件夹名称长度不能超过 100 个字符。'
  return null
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}
