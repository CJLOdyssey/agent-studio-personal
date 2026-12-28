import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  CHAT_ATTACHMENT_EXTENSIONS as CHAT_ATTACHMENT_EXTENSION_LIST,
  isChatAttachmentNameAllowed,
  isTextLikeMime,
} from '@agentstudio/contracts'

export const CHAT_ATTACHMENT_MAX_BYTES = 512 * 1024
export const CHAT_ATTACHMENT_MAX_COUNT = 5
export const CHAT_ATTACHMENT_EXCERPT_CHARS = 6000

export const CHAT_ATTACHMENT_EXTENSIONS = new Set<string>(CHAT_ATTACHMENT_EXTENSION_LIST)

export const PROJECT_FILE_MAX_BYTES = 512 * 1024
export const PROJECT_FILE_MAX_COUNT = 10
export const PROJECT_FILE_EXCERPT_CHARS = 6000
/** 项目资料仍只认固定 20 项后缀，不随对话附件的 `text/*` 放宽。 */
export const PROJECT_FILE_EXTENSIONS = new Set<string>(CHAT_ATTACHMENT_EXTENSION_LIST)

const CODE_MIME_TYPES = new Set([
  'application/json',
  'application/javascript',
  'application/typescript',
  'application/x-javascript',
  'application/x-typescript',
  'application/xml',
  'application/x-yaml',
  'application/yaml',
  'application/x-sh',
  'application/sql',
  'application/toml',
  'application/octet-stream',
  '',
])

export interface AttachmentValidationError {
  code: 'UNSUPPORTED_FILE_TYPE' | 'FILE_TOO_LARGE' | 'VALIDATION_ERROR'
  message: string
}

export function sanitizeFileName(raw: string): string {
  const normalized = raw.normalize('NFC')
  const base = normalized.replace(/\\/g, '/').split('/').pop() ?? ''
  const withoutControls = Array.from(base)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0
      return code >= 0x20 && code !== 0x7f
    })
    .join('')
  const cleaned = withoutControls.replace(/["<>|:*?]/g, '_').trim()
  if (!cleaned) return 'file.txt'
  if (Buffer.byteLength(cleaned, 'utf8') <= 255) return cleaned
  const ext = path.extname(cleaned).slice(0, 16)
  const stem = cleaned.slice(0, cleaned.length - ext.length)
  let bytes = 0
  let kept = ''
  for (const char of stem) {
    const size = Buffer.byteLength(char, 'utf8')
    if (bytes + size > 255 - Buffer.byteLength(ext, 'utf8')) break
    bytes += size
    kept += char
  }
  return `${kept || 'file'}${ext}`
}

export function fileExtension(name: string): string {
  const ext = path.extname(name).slice(1).toLowerCase()
  return ext.length <= 15 ? ext : ext.slice(0, 15)
}

export function isAllowedAttachmentMime(mime: string): boolean {
  const lowered = mime.split(';')[0]?.trim().toLowerCase() ?? ''
  return isTextLikeMime(lowered) || CODE_MIME_TYPES.has(lowered)
}

export function validateChatAttachment(input: {
  name: string
  mime: string
  bytes: Uint8Array
}): AttachmentValidationError | null {
  const name = sanitizeFileName(input.name)
  if (!isChatAttachmentNameAllowed(name, input.mime)) {
    return {
      code: 'UNSUPPORTED_FILE_TYPE',
      message:
        '仅支持文本/代码附件（txt、md、json、csv、ts、tsx、py 等），不支持 PDF/Office 等二进制文件。',
    }
  }
  if (input.bytes.byteLength > CHAT_ATTACHMENT_MAX_BYTES) {
    return {
      code: 'FILE_TOO_LARGE',
      message: '单个附件不能超过 512 KB。',
    }
  }
  if (input.bytes.byteLength === 0) {
    return {
      code: 'VALIDATION_ERROR',
      message: '附件内容为空，无法上传。',
    }
  }
  if (!isAllowedAttachmentMime(input.mime)) {
    return {
      code: 'UNSUPPORTED_FILE_TYPE',
      message: '附件 MIME 类型不在文本/代码白名单内。',
    }
  }
  if (input.bytes.subarray(0, 8192).includes(0)) {
    return {
      code: 'UNSUPPORTED_FILE_TYPE',
      message: '附件看起来不是可读文本（包含二进制内容）。',
    }
  }
  return null
}

export function decodeAttachmentText(bytes: Uint8Array): {
  text: string
  excerpt: string
  chars: number
} {
  const text = Buffer.from(bytes).toString('utf8')
  return { text, excerpt: text.slice(0, CHAT_ATTACHMENT_EXCERPT_CHARS), chars: text.length }
}

export function validateProjectFileUpload(input: {
  name: string
  mime: string
  bytes: Uint8Array
}): AttachmentValidationError | null {
  const name = sanitizeFileName(input.name)
  const ext = fileExtension(name)
  if (!PROJECT_FILE_EXTENSIONS.has(ext)) {
    return {
      code: 'UNSUPPORTED_FILE_TYPE',
      message: '项目资料仅支持文本/代码后缀（txt、md、json、csv、ts、tsx、py 等）。',
    }
  }
  if (input.bytes.byteLength > PROJECT_FILE_MAX_BYTES) {
    return {
      code: 'FILE_TOO_LARGE',
      message: '单个项目资料不能超过 512 KB。',
    }
  }
  if (!isAllowedAttachmentMime(input.mime)) {
    return {
      code: 'UNSUPPORTED_FILE_TYPE',
      message: '项目资料 MIME 类型不在文本/代码白名单内。',
    }
  }
  return null
}

/**
 * Project files keep binary-disguised uploads with readable=false instead of rejecting them.
 * Valid UTF-8 decoding replaces invalid byte sequences with U+FFFD; excerpts are capped to
 * 6000 Unicode code points before storage.
 */
export function extractProjectFileText(bytes: Uint8Array): {
  readable: boolean
  excerpt: string
} {
  if (inputLooksBinary(bytes)) {
    return { readable: false, excerpt: '' }
  }
  const text = Buffer.from(bytes).toString('utf8')
  return { readable: true, excerpt: Array.from(text).slice(0, PROJECT_FILE_EXCERPT_CHARS).join('') }
}

function inputLooksBinary(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 8192)
  for (const byte of head) {
    if (byte === 0) return true
  }
  return false
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}
