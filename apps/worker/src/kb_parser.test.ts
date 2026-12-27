import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  KB_PARSE_ERROR_MESSAGES,
  KbParseError,
  cleanExtractedText,
  extensionFromFileName,
  isSupportedKbExtension,
  parseDocumentFile,
  renderPdfPageImages,
} from './kb_parser.js'

function buildPdf(pages: string[]): Buffer {
  const objects: string[] = []
  objects.push('<< /Type /Catalog /Pages 2 0 R >>')
  const pageNumbers = pages.map((_page, index) => 4 + index * 2)
  objects.push(
    `<< /Type /Pages /Kids [${pageNumbers.map((n) => `${n} 0 R`).join(' ')}] /Count ${pages.length} >>`,
  )
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  pages.forEach((text, index) => {
    const pageId = 4 + index * 2
    const contentId = pageId + 1
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
    )
    const lines = text ? text.split('\n') : []
    const ops = lines
      .map((line, lineIndex) => {
        const escaped = line.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
        return `${lineIndex === 0 ? '' : '0 -16 Td '}(${escaped}) Tj`
      })
      .join(' ')
    const stream = ops ? `BT /F1 12 Tf 72 720 Td ${ops} ET` : ''
    objects.push(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    )
  })
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'))
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xrefOffset = Buffer.byteLength(pdf, 'latin1')
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}

function docxXml(paragraphs: string[]): string {
  const body = paragraphs
    .map((text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`)
    .join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${body}</w:body>
</w:document>`
}

async function buildDocx(paragraphs: string[]): Promise<Buffer> {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  )
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  )
  zip.file('word/document.xml', docxXml(paragraphs))
  return zip.generateAsync({ type: 'nodebuffer' })
}

async function buildPptx(slides: string[][]): Promise<Buffer> {
  const zip = new JSZip()
  slides.forEach((paragraphs, index) => {
    const content = paragraphs
      .map((text) => `<p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`)
      .join('')
    zip.file(
      `ppt/slides/slide${index + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>${content}</p:spTree></p:cSld>
</p:sld>`,
    )
  })
  return zip.generateAsync({ type: 'nodebuffer' })
}

async function buildXlsx(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('预算')
  sheet.addRow(['项目', '金额'])
  sheet.addRow(['服务器', 1200])
  sheet.getCell('A4').value = '合计'
  sheet.getCell('B4').value = { formula: 'SUM(B2:B3)', result: 1200 }
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function expectParseError(file: string, ext: string, code: string): Promise<void> {
  await expect(parseDocumentFile(file, ext)).rejects.toMatchObject({
    name: 'KbParseError',
    code,
    message: KB_PARSE_ERROR_MESSAGES[code],
  })
}

describe('kb_parser', () => {
  let dir = ''
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'kb-parser-test-'))
  })
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  it('parses PDF pages with page ranges and strips repeated headers', async () => {
    const file = path.join(dir, 'sample.pdf')
    await writeFile(
      file,
      buildPdf(['Confidential Header\nFirst page body', 'Confidential Header\nSecond page body']),
    )
    const parsed = await parseDocumentFile(file, 'pdf')
    expect(parsed.text).toContain('First page body')
    expect(parsed.text).toContain('Second page body')
    expect(parsed.text).not.toContain('Confidential Header')
    expect(parsed.metadata.page_count).toBe(2)
    const pages = parsed.metadata.pages as Array<{ page: number; start: number; end: number }>
    expect(pages.map((page) => page.page)).toEqual([1, 2])
    const second = pages[1]!
    expect(parsed.text.slice(second.start, second.end)).toBe('Second page body')
  })

  it('rejects scanned PDFs without a text layer as PARSE_EMPTY_TEXT', async () => {
    const file = path.join(dir, 'scan.pdf')
    await writeFile(file, buildPdf(['']))
    await expectParseError(file, 'pdf', 'PARSE_EMPTY_TEXT')
    const err = await parseDocumentFile(file, 'pdf').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(KbParseError)
  })

  it('rejects corrupted PDFs as PARSE_CORRUPTED', async () => {
    const file = path.join(dir, 'broken.pdf')
    await writeFile(file, Buffer.from('%PDF-1.4\nnot a real pdf body\n%%EOF\n'))
    await expectParseError(file, 'pdf', 'PARSE_CORRUPTED')
  })

  it('parses DOCX raw text', async () => {
    const file = path.join(dir, 'sample.docx')
    await writeFile(file, await buildDocx(['知识库测试标题', '第二段正文']))
    const parsed = await parseDocumentFile(file, 'docx')
    expect(parsed.text).toContain('知识库测试标题')
    expect(parsed.text).toContain('第二段正文')
    expect(parsed.metadata.image_count).toBe(0)
  })

  it('parses PPTX slide XML and notes', async () => {
    const file = path.join(dir, 'sample.pptx')
    const buffer = await buildPptx([['第一页标题', '第一页要点'], ['第二页内容']])
    const zip = await JSZip.loadAsync(buffer)
    zip.file(
      'ppt/notesSlides/notesSlide1.xml',
      '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>备注文本 &amp; 第二行</a:t></a:r></a:p></p:notes>',
    )
    await writeFile(file, await zip.generateAsync({ type: 'nodebuffer' }))
    const parsed = await parseDocumentFile(file, 'pptx')
    expect(parsed.text).toContain('第一页标题')
    expect(parsed.text).toContain('第一页要点')
    expect(parsed.text).toContain('第二页内容')
    expect(parsed.text).toContain('备注文本 & 第二行')
  })

  it('parses XLSX sheets and formula result', async () => {
    const file = path.join(dir, 'sample.xlsx')
    await writeFile(file, await buildXlsx())
    const parsed = await parseDocumentFile(file, 'xlsx')
    expect(parsed.text).toContain('## Sheet: 预算')
    expect(parsed.text).toContain('服务器 | 1200')
    expect(parsed.text).toContain('合计 | 1200')
    expect(parsed.metadata.sheet_count).toBe(1)
  }, 30_000)

  it('rejects XLSX workbooks with more than 50 sheets as PARSE_LIMIT_EXCEEDED', async () => {
    const workbook = new ExcelJS.Workbook()
    for (let index = 0; index < 51; index += 1) {
      const sheet = workbook.addWorksheet(`S${index + 1}`)
      sheet.getCell('A1').value = `sheet-${index + 1}`
    }
    const file = path.join(dir, 'too-many-sheets.xlsx')
    await writeFile(file, Buffer.from(await workbook.xlsx.writeBuffer()))
    await expectParseError(file, 'xlsx', 'PARSE_LIMIT_EXCEEDED')
  }, 30_000)

  it('cleans HTML scripts/styles and strips tags', async () => {
    const file = path.join(dir, 'sample.html')
    await writeFile(
      file,
      '<html><head><title>说明</title><style>.x{color:red}</style><script>alert(1)</script></head><body><h1>标题</h1><p>正文 &amp; 内容</p><iframe src="https://example.com"></iframe></body></html>',
    )
    const parsed = await parseDocumentFile(file, 'html')
    expect(parsed.text).toContain('标题')
    expect(parsed.text).toContain('正文 & 内容')
    expect(parsed.text).not.toContain('alert')
    expect(parsed.text).not.toContain('color:red')
    expect(parsed.metadata.title).toBe('说明')
  })

  it('parses CSV, Markdown and TXT with cleaning', async () => {
    const csv = path.join(dir, 'data.csv')
    await writeFile(csv, '名称,数量\r\n苹果,3\r\n\r\n\r\n\r\n梨,5\r\n')
    const parsedCsv = await parseDocumentFile(csv, 'csv')
    expect(parsedCsv.text).toBe('名称,数量\n苹果,3\n\n梨,5')
    expect(parsedCsv.metadata.row_count).toBe(3)

    const atLimit = path.join(dir, 'at_limit.csv')
    await writeFile(
      atLimit,
      ['问题,答案', ...Array.from({ length: 10_000 }, (_, i) => `问${i},答${i}`)].join('\n'),
    )
    const parsedLimitCsv = await parseDocumentFile(atLimit, 'csv')
    expect(parsedLimitCsv.metadata.row_count).toBe(10_001)

    const overLimit = path.join(dir, 'over_limit.csv')
    await writeFile(
      overLimit,
      ['问题,答案', ...Array.from({ length: 10_001 }, (_, i) => `问${i},答${i}`)].join('\n'),
    )
    await expectParseError(overLimit, 'csv', 'PARSE_LIMIT_EXCEEDED')

    const md = path.join(dir, 'doc.md')
    await writeFile(md, '# 标题\n\n\n\n\n正文\u0000内容')
    const parsedMd = await parseDocumentFile(md, 'md')
    expect(parsedMd.text).toBe('# 标题\n\n正文内容')

    const empty = path.join(dir, 'empty.txt')
    await writeFile(empty, ' \n\n ')
    await expectParseError(empty, 'txt', 'PARSE_EMPTY_TEXT')
  })

  it('rejects unsupported extensions and validates helpers', async () => {
    expect(isSupportedKbExtension('PDF')).toBe(true)
    expect(isSupportedKbExtension('exe')).toBe(false)
    expect(extensionFromFileName('报告.Final.PDF')).toBe('pdf')
    expect(extensionFromFileName('noext')).toBe('')
    await expectParseError(path.join(dir, 'x.bin'), 'exe', 'UNSUPPORTED_FILE_TYPE')
  })

  it('cleanExtractedText removes repeated short headers for multi-page input', () => {
    const cleaned = cleanExtractedText([
      '页眉\n第一页正文内容',
      '页眉\n第二页正文内容',
      '页眉\n第三页正文内容',
    ])
    expect(cleaned.page_count).toBe(3)
    expect(cleaned.text).not.toContain('页眉')
    expect(cleaned.text).toContain('第一页正文内容')
    expect(cleaned.text).toContain('第三页正文内容')
  })
})

describe('PDF 页图渲染与扫描页判定', () => {
  it('marks text-less pages as vision pages and renders them to PNG', async () => {
    const pdf = buildPdf(['x']) // 文本层几乎为空的一页 ≈ 扫描页
    const dir = await mkdtemp(path.join(tmpdir(), 'kb-vision-'))
    const file = path.join(dir, 'scan.pdf')
    await writeFile(file, pdf)
    const parsed = await parseDocumentFile(file, 'pdf')
    const visionPages = (parsed?.metadata as { vision_pages?: number[] } | undefined)?.vision_pages
    expect(visionPages).toEqual([1])

    const shots = await renderPdfPageImages(pdf, visionPages ?? [1], { scale: 1 })
    expect(shots).toHaveLength(1)
    expect(shots[0]?.page).toBe(1)
    expect(shots[0]?.png.subarray(0, 4).toString('hex')).toBe('89504e47')
    await rm(dir, { recursive: true, force: true })
  }, 30_000)
})
