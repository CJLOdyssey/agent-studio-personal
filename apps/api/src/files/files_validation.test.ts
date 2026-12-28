import { describe, expect, it } from 'vitest'
import {
  CHAT_ATTACHMENT_EXCERPT_CHARS,
  CHAT_ATTACHMENT_MAX_BYTES,
  PROJECT_FILE_MAX_BYTES,
  decodeAttachmentText,
  extractProjectFileText,
  fileExtension,
  isAllowedAttachmentMime,
  sanitizeFileName,
  sha256Hex,
  validateChatAttachment,
  validateProjectFileUpload,
} from './files_validation.js'

const bytes = (text: string) => Buffer.from(text, 'utf8')

describe('file name and extension normalization', () => {
  it('strips directory traversal, control characters and reserved filename characters', () => {
    expect(sanitizeFileName('..\\..\\C:\\fakepath\\年度报告.MD')).toBe('年度报告.MD')
    expect(sanitizeFileName('  ../dir/bad\u0000\u0007name.txt  ')).toBe('badname.txt')
    expect(sanitizeFileName('a<b>c:d"e|f?g*h.md')).toBe('a_b_c_d_e_f_g_h.md')
    expect(sanitizeFileName('\u0001\u0002')).toBe('file.txt')
    expect(sanitizeFileName('')).toBe('file.txt')
  })

  it('keeps the extension while truncating multibyte names to 255 UTF-8 bytes', () => {
    const longAscii = sanitizeFileName(`${'a'.repeat(300)}.txt`)
    expect(Buffer.byteLength(longAscii, 'utf8')).toBeLessThanOrEqual(255)
    expect(longAscii.endsWith('.txt')).toBe(true)
    expect(longAscii.length).toBe(255)

    const longChinese = sanitizeFileName(`${'中'.repeat(120)}.pdf`)
    expect(Buffer.byteLength(longChinese, 'utf8')).toBeLessThanOrEqual(255)
    expect(longChinese.endsWith('.pdf')).toBe(true)
    expect(longChinese.startsWith('中')).toBe(true)
  })

  it('normalizes extension case and bounds extension length', () => {
    expect(fileExtension('REPORT.PDF')).toBe('pdf')
    expect(fileExtension('archive.tar.gz')).toBe('gz')
    expect(fileExtension('README')).toBe('')
    expect(fileExtension(`a.${'x'.repeat(20)}`)).toBe('x'.repeat(15))
  })

  it('allows text and code MIME types with parameters while rejecting images and binaries', () => {
    expect(isAllowedAttachmentMime('text/plain; charset=utf-8')).toBe(true)
    expect(isAllowedAttachmentMime('application/json')).toBe(true)
    expect(isAllowedAttachmentMime('application/octet-stream')).toBe(true)
    expect(isAllowedAttachmentMime('')).toBe(true)
    expect(isAllowedAttachmentMime('image/png')).toBe(false)
    expect(isAllowedAttachmentMime('application/pdf')).toBe(false)
  })
})

describe('chat attachment validation', () => {
  const valid = { name: 'notes.md', mime: 'text/markdown; charset=utf-8', bytes: bytes('# 标题') }

  it('accepts allowed text/code attachments, including at the exact size ceiling', () => {
    expect(validateChatAttachment(valid)).toBeNull()
    expect(
      validateChatAttachment({
        ...valid,
        bytes: new Uint8Array(CHAT_ATTACHMENT_MAX_BYTES).fill(0x61),
      }),
    ).toBeNull()
  })

  it('rejects unsupported suffix, oversize, empty, disallowed MIME and binary content', () => {
    expect(validateChatAttachment({ ...valid, name: 'manual.pdf' })?.code).toBe(
      'UNSUPPORTED_FILE_TYPE',
    )
    expect(
      validateChatAttachment({
        ...valid,
        bytes: new Uint8Array(CHAT_ATTACHMENT_MAX_BYTES + 1).fill(0x61),
      })?.code,
    ).toBe('FILE_TOO_LARGE')
    expect(validateChatAttachment({ ...valid, bytes: new Uint8Array() })?.code).toBe(
      'VALIDATION_ERROR',
    )
    expect(validateChatAttachment({ ...valid, mime: 'image/png' })?.code).toBe(
      'UNSUPPORTED_FILE_TYPE',
    )
    expect(
      validateChatAttachment({ ...valid, bytes: new Uint8Array([0x61, 0x00, 0x62]) })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')
  })

  it('decodes text and caps the model excerpt to 6000 characters', () => {
    const decoded = decodeAttachmentText(bytes('中'.repeat(CHAT_ATTACHMENT_EXCERPT_CHARS + 5)))
    expect(decoded.chars).toBe(CHAT_ATTACHMENT_EXCERPT_CHARS + 5)
    expect(Array.from(decoded.excerpt)).toHaveLength(CHAT_ATTACHMENT_EXCERPT_CHARS)
    expect(decoded.excerpt).not.toContain('\uFFFD')
  })

  it('accepts plain-text scripts and configs beyond the fixed twenty suffixes', () => {
    const cases = [
      { name: 'deploy.sh', mime: 'text/x-shellscript' },
      { name: 'init.sql', mime: 'application/sql' },
      { name: 'pyproject.toml', mime: 'application/toml' },
      { name: 'service.ini', mime: 'text/plain' },
      { name: 'nginx.conf', mime: 'application/octet-stream' },
      { name: 'run.bat', mime: 'text/plain' },
      { name: 'run.BAT', mime: 'application/octet-stream' },
      { name: 'custom.rules', mime: 'text/x-custom; charset=utf-8' },
    ]
    for (const item of cases) {
      expect(validateChatAttachment({ ...item, bytes: bytes('echo ok') })).toBeNull()
    }
  })

  it('still rejects binary-disguised files and oversize text attachments', () => {
    expect(
      validateChatAttachment({ name: 'manual.pdf', mime: 'text/plain', bytes: bytes('%PDF-1.7') })
        ?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')
    expect(
      validateChatAttachment({
        name: 'fake.sh',
        mime: 'text/x-shellscript',
        bytes: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]),
      })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')
    expect(
      validateChatAttachment({
        name: 'big.sql',
        mime: 'application/sql',
        bytes: new Uint8Array(CHAT_ATTACHMENT_MAX_BYTES + 1).fill(0x61),
      })?.code,
    ).toBe('FILE_TOO_LARGE')
  })
})

describe('project file validation and extraction', () => {
  it('accepts readable code files and rejects unsupported suffix, MIME and oversize files', () => {
    expect(
      validateProjectFileUpload({ name: 'brief.ts', mime: 'text/typescript', bytes: bytes('x') }),
    ).toBeNull()
    // 项目资料不随对话附件吃下 text/*：固定 20 项之外的后缀仍拒绝。
    expect(
      validateProjectFileUpload({
        name: 'deploy.sh',
        mime: 'text/x-shellscript',
        bytes: bytes('x'),
      })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')
    expect(
      validateProjectFileUpload({ name: 'brief.pdf', mime: 'application/pdf', bytes: bytes('x') })
        ?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')
    expect(
      validateProjectFileUpload({ name: 'brief.md', mime: 'image/png', bytes: bytes('x') })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')
    expect(
      validateProjectFileUpload({
        name: 'brief.md',
        mime: 'text/markdown',
        bytes: new Uint8Array(PROJECT_FILE_MAX_BYTES + 1).fill(0x61),
      })?.code,
    ).toBe('FILE_TOO_LARGE')
  })

  it('keeps binary-disguised project files with readable=false and replaces invalid UTF-8', () => {
    expect(extractProjectFileText(new Uint8Array([0x61, 0x00, 0x62]))).toEqual({
      readable: false,
      excerpt: '',
    })
    const invalidUtf8 = extractProjectFileText(new Uint8Array([0xff, 0xfe, 0x61]))
    expect(invalidUtf8.readable).toBe(true)
    expect(invalidUtf8.excerpt).toContain('\uFFFD')
  })

  it('caps excerpts by Unicode code points, including surrogate pairs', () => {
    const text = '😀'.repeat(6001)
    const extracted = extractProjectFileText(bytes(text))
    expect(extracted.readable).toBe(true)
    expect(Array.from(extracted.excerpt)).toHaveLength(6000)
    expect(extracted.excerpt).toBe('😀'.repeat(6000))
  })

  it('hashes exact uploaded bytes with SHA-256', () => {
    expect(sha256Hex(bytes('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })
})
