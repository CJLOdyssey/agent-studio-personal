import { inflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  KB_QA_TEMPLATE_COLUMNS,
  KB_QA_TEMPLATE_FILENAME,
  KB_QA_TEMPLATE_MIME,
  KB_QA_TEMPLATE_SHEET_NAME,
} from '@agentstudio/contracts'
import { buildKbQaTemplateXlsx, crc32 } from './kb_qa_template.js'

function unzip(buffer: Buffer): Map<string, string> {
  const files = new Map<string, string>()
  let offset = 0
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8)
    const crc = buffer.readUInt32LE(offset + 14)
    const compressedSize = buffer.readUInt32LE(offset + 18)
    const nameLength = buffer.readUInt16LE(offset + 26)
    const extraLength = buffer.readUInt16LE(offset + 28)
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8')
    const dataStart = offset + 30 + nameLength + extraLength
    const raw = buffer.subarray(dataStart, dataStart + compressedSize)
    const data = method === 8 ? inflateRawSync(raw) : raw
    expect(crc32(data)).toBe(crc)
    files.set(name, data.toString('utf8'))
    offset = dataStart + compressedSize
  }
  return files
}

describe('kb qa template xlsx', () => {
  it('常量与下载文件名/类型保持一致', () => {
    expect(KB_QA_TEMPLATE_COLUMNS).toEqual(['问题', '答案', '来源'])
    expect(KB_QA_TEMPLATE_FILENAME).toBe('问答对导入模板.xlsx')
    expect(KB_QA_TEMPLATE_MIME).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
  })

  it('生成合法 XLSX 且表头列与唯一真源逐列一致、无示例数据行', () => {
    const buffer = buildKbQaTemplateXlsx()
    const files = unzip(buffer)
    expect([...files.keys()].sort()).toEqual(
      [
        '[Content_Types].xml',
        '_rels/.rels',
        'xl/_rels/workbook.xml.rels',
        'xl/styles.xml',
        'xl/workbook.xml',
        'xl/worksheets/sheet1.xml',
      ].sort(),
    )
    expect(files.get('xl/workbook.xml')).toContain(`name="${KB_QA_TEMPLATE_SHEET_NAME}"`)
    const sheet = files.get('xl/worksheets/sheet1.xml')!
    const headerCells = [
      ...sheet.matchAll(/<c r="([A-Z]+)1"[^>]*><is><t>([^<]*)<\/t><\/is><\/c>/g),
    ].map((match) => ({ ref: match[1], value: match[2] }))
    expect(headerCells.map((cell) => cell.value)).toEqual([...KB_QA_TEMPLATE_COLUMNS])
    expect(headerCells.map((cell) => cell.ref)).toEqual(['A', 'B', 'C'])
    // 模版只带表头，不含示例数据行，用户直接导入空模版不会产生脏数据。
    expect(sheet).not.toContain('<row r="2"')
  })

  it('两次生成字节完全一致（下载内容确定）', () => {
    expect(buildKbQaTemplateXlsx().equals(buildKbQaTemplateXlsx())).toBe(true)
  })
})
