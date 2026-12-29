import { describe, expect, it } from 'vitest'
import {
  KB_DOCUMENT_MAX_BYTES_HARD,
  KB_IMAGE_MAX_BYTES,
  isKbImageExtension,
  nextDocumentName,
  normalizeDocumentName,
  validateKbDocumentUpload,
  validateKbName,
} from './kb_validation.js'

const pdfBytes = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'latin1')
const zipHead = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00])

describe('M3-01 kb upload validation', () => {
  it('accepts supported extensions with matching MIME and magic bytes', () => {
    const cases: Array<[string, string, Buffer]> = [
      ['manual.pdf', 'application/pdf', pdfBytes],
      [
        'manual.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        zipHead,
      ],
      ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zipHead],
      [
        'slides.pptx',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        zipHead,
      ],
      ['notes.md', 'text/markdown', Buffer.from('# 标题\n正文', 'utf8')],
      ['notes.markdown', 'text/plain', Buffer.from('# 标题', 'utf8')],
      ['data.csv', 'text/csv', Buffer.from('question,answer\nq,a', 'utf8')],
      ['page.html', 'text/html', Buffer.from('<h1>hi</h1>', 'utf8')],
      ['page.htm', 'application/xhtml+xml', Buffer.from('<h1>hi</h1>', 'utf8')],
      ['plain.txt', 'text/plain', Buffer.from('plain text', 'utf8')],
    ]
    for (const [name, mime, bytes] of cases) {
      const result = validateKbDocumentUpload({
        name,
        mime,
        sizeBytes: bytes.byteLength,
        head: bytes.subarray(0, 8192),
        maxBytes: KB_DOCUMENT_MAX_BYTES_HARD,
      })
      expect(result, name).toBeNull()
    }
  })

  it('rejects unsupported extension, MIME mismatch, fake magic, empty and oversize files', () => {
    expect(
      validateKbDocumentUpload({
        name: 'payload.exe',
        mime: 'application/octet-stream',
        sizeBytes: 10,
        head: Buffer.from('MZ01234567'),
        maxBytes: KB_DOCUMENT_MAX_BYTES_HARD,
      })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')

    expect(
      validateKbDocumentUpload({
        name: 'manual.pdf',
        mime: 'text/plain',
        sizeBytes: pdfBytes.byteLength,
        head: pdfBytes,
        maxBytes: KB_DOCUMENT_MAX_BYTES_HARD,
      })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')

    expect(
      validateKbDocumentUpload({
        name: 'manual.pdf',
        mime: 'application/pdf',
        sizeBytes: 11,
        head: Buffer.from('not-a-pdf!!'),
        maxBytes: KB_DOCUMENT_MAX_BYTES_HARD,
      })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')

    expect(
      validateKbDocumentUpload({
        name: 'manual.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        sizeBytes: 11,
        head: Buffer.from('not-a-zip!!'),
        maxBytes: KB_DOCUMENT_MAX_BYTES_HARD,
      })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')

    expect(
      validateKbDocumentUpload({
        name: 'fake.md',
        mime: 'text/markdown',
        sizeBytes: pdfBytes.byteLength,
        head: pdfBytes,
        maxBytes: KB_DOCUMENT_MAX_BYTES_HARD,
      })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')

    expect(
      validateKbDocumentUpload({
        name: 'binary.txt',
        mime: 'text/plain',
        sizeBytes: 4,
        head: Buffer.from([0x61, 0x00, 0x62, 0x63]),
        maxBytes: KB_DOCUMENT_MAX_BYTES_HARD,
      })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')

    expect(
      validateKbDocumentUpload({
        name: 'empty.md',
        mime: 'text/markdown',
        sizeBytes: 0,
        head: Buffer.alloc(0),
        maxBytes: KB_DOCUMENT_MAX_BYTES_HARD,
      })?.code,
    ).toBe('VALIDATION_ERROR')

    const oversize = validateKbDocumentUpload({
      name: 'big.md',
      mime: 'text/markdown',
      sizeBytes: 2048,
      head: Buffer.from('# big'),
      maxBytes: 1024,
    })
    expect(oversize?.code).toBe('FILE_TOO_LARGE')
    expect(oversize?.message).toContain('1 MB')
  })

  it('normalizes document names, preserves extensions and auto-suffixes duplicates', () => {
    expect(normalizeDocumentName(undefined, 'a'.repeat(100) + '.pdf').name).toBe(
      `${'a'.repeat(76)}.pdf`,
    )
    expect(normalizeDocumentName('年度报告', 'report.pdf').name).toBe('年度报告.pdf')
    expect(normalizeDocumentName('custom.PDF', 'report.pdf').name).toBe('custom.PDF')
    expect(normalizeDocumentName('custom.txt', 'report.pdf').error).toContain('.pdf')
    expect(normalizeDocumentName('a'.repeat(78) + '.pdf', 'report.pdf').error).toBeTruthy()
    expect(normalizeDocumentName('bad\u0001name', 'report.pdf').error).toBeTruthy()

    const existing = new Set(['report.pdf', 'report (2).pdf'])
    expect(nextDocumentName('report.pdf', new Set())).toBe('report.pdf')
    expect(nextDocumentName('report.pdf', new Set(['report.pdf']))).toBe('report (2).pdf')
    expect(nextDocumentName('report.pdf', existing)).toBe('report (3).pdf')
    expect(nextDocumentName('REPORT.PDF', new Set(['report.pdf']))).toBe('REPORT (2).PDF')
    const longBase = `${'x'.repeat(80)}.pdf`
    const suffixed = nextDocumentName(longBase, new Set([longBase.toLowerCase()]))
    expect(Array.from(suffixed).length).toBeLessThanOrEqual(80)
    expect(suffixed.endsWith('.pdf')).toBe(true)
    expect(suffixed).toContain(' (2)')
  })

  it('accepts image files for image datasets with strict magic and 10MB cap', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
    const gif = Buffer.from('GIF89a....', 'latin1')
    const webp = Buffer.concat([
      Buffer.from('RIFF', 'latin1'),
      Buffer.from([0x10, 0x00, 0x00, 0x00]),
      Buffer.from('WEBP', 'latin1'),
    ])
    const bmp = Buffer.from('BM....', 'latin1')
    const cases: Array<[string, string, Buffer]> = [
      ['photo.png', 'image/png', png],
      ['photo.jpg', 'image/jpeg', jpeg],
      ['photo.jpeg', 'image/jpg', jpeg],
      ['anim.gif', 'image/gif', gif],
      ['pic.webp', 'image/webp', webp],
      ['old.bmp', 'image/bmp', bmp],
    ]
    for (const [name, mime, bytes] of cases) {
      expect(isKbImageExtension(name.slice(name.lastIndexOf('.'))), name).toBe(true)
      const result = validateKbDocumentUpload({
        name,
        mime,
        sizeBytes: bytes.byteLength,
        head: bytes,
        maxBytes: KB_DOCUMENT_MAX_BYTES_HARD,
      })
      expect(result, name).toBeNull()
    }

    expect(
      validateKbDocumentUpload({
        name: 'fake.png',
        mime: 'image/png',
        sizeBytes: 10,
        head: Buffer.from('not-a-png!'),
        maxBytes: KB_DOCUMENT_MAX_BYTES_HARD,
      })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')

    expect(
      validateKbDocumentUpload({
        name: 'photo.png',
        mime: 'image/jpeg',
        sizeBytes: 10,
        head: png,
        maxBytes: KB_DOCUMENT_MAX_BYTES_HARD,
      })?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')

    const oversize = validateKbDocumentUpload({
      name: 'huge.png',
      mime: 'image/png',
      sizeBytes: KB_IMAGE_MAX_BYTES + 1,
      head: png,
      maxBytes: KB_DOCUMENT_MAX_BYTES_HARD,
    })
    expect(oversize?.code).toBe('FILE_TOO_LARGE')
    expect(oversize?.message).toContain('10 MB')
  })

  it('validates knowledge base names with control-char and length rules', () => {
    expect(validateKbName('产品文档')).toBeNull()
    expect(validateKbName('   ')).toBeTruthy()
    expect(validateKbName('bad\u0007name')).toBeTruthy()
    expect(validateKbName('a'.repeat(31))).toBeTruthy()
  })
})
