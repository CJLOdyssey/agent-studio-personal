#!/usr/bin/env node
// Generates deterministic knowledge-base fixture files used by the end-to-end ingest pipeline tests.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'apps/api/src/kb/fixtures/pipeline')
const requireWorker = createRequire(path.join(ROOT, 'apps/worker/package.json'))
const JSZip = requireWorker('jszip')
const ExcelJS = requireWorker('exceljs')

function buildPdf(pages) {
  const objects = []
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
  const offsets = []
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

async function buildDocx(paragraphs) {
  const zip = new JSZip()
  const body = paragraphs
    .map((text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`)
    .join('')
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
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${body}</w:body>
</w:document>`,
  )
  return zip.generateAsync({ type: 'nodebuffer' })
}

async function buildPptx(slides) {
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

async function buildXlsx() {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'agentstudio'
  workbook.created = new Date('2026-01-01T00:00:00.000Z')
  workbook.modified = new Date('2026-01-01T00:00:00.000Z')
  const sheet = workbook.addWorksheet('报价单')
  sheet.addRow(['编号', '名称', '价格'])
  sheet.addRow(['SKU-ALPHA', '标准版', 199])
  sheet.addRow(['SKU-BETA', '专业版', 399])
  sheet.getCell('A5').value = '合计'
  sheet.getCell('C5').value = { formula: 'SUM(C2:C3)', result: 598 }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

mkdirSync(OUT, { recursive: true })
writeFileSync(
  path.join(OUT, 'warranty.pdf'),
  buildPdf([
    'ACME WARRANTY TERMS\nWarranty covers manufacturing defects for 24 months.',
    'ACME WARRANTY TERMS\nClaims require order reference and proof of purchase.',
  ]),
)
writeFileSync(
  path.join(OUT, 'shipping_guide.docx'),
  await buildDocx([
    '配送说明',
    '标准快递在三至五个工作日送达，偏远地区额外增加一至两天。',
    'SHIPPING-GUIDE-2026',
  ]),
)
writeFileSync(path.join(OUT, 'pricing_sheet.xlsx'), await buildXlsx())
writeFileSync(
  path.join(OUT, 'onboarding_deck.pptx'),
  await buildPptx([
    ['新员工入职培训', 'ONBOARD-DECK-01'],
    ['第一周安排', '完成账号与权限配置'],
  ]),
)
writeFileSync(
  path.join(OUT, 'faq.html'),
  `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>FAQ</title>
    <style>
      .noise {
        color: red;
      }
    </style>
    <script>
      window.__noise = 'SCRIPT-NOISE'
    </script>
  </head>
  <body>
    <h1>常见问题</h1>
    <p>SHIPPING FAQ 支持七天无理由换货。</p>
    <iframe src="https://example.test/embed">IFRAME-NOISE</iframe>
  </body>
</html>
`,
)
writeFileSync(
  path.join(OUT, 'orders.csv'),
  'order_id,customer,amount\nORDER-7788,张三,128\nORDER-9900,李四,256\n',
)
writeFileSync(
  path.join(OUT, 'return_policy.md'),
  '# 退款与退货政策\n\n退款申请需在签收后七日内提交。\n\n退款审核通过后金额原路退回支付账户。\n',
)
writeFileSync(
  path.join(OUT, 'notes.txt'),
  'STORAGE-NOTE 库存盘点说明：每周五下午盘点货架，盘点结果由仓库主管复核。\n',
)
writeFileSync(
  path.join(OUT, 'corrupt.pdf'),
  Buffer.from('%PDF-1.4\nthis is a corrupted fixture body without valid xref\n%%EOF\n', 'latin1'),
)
writeFileSync(path.join(OUT, 'scanned_blank.pdf'), buildPdf(['']))
console.log(`kb fixtures written to ${path.relative(ROOT, OUT)}`)
