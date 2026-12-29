import { describe, expect, it } from 'vitest'
import type { Pool, PoolClient, QueryResult } from 'pg'
import {
  KbExportInputError,
  buildKbExportWorkbook,
  parseKbExportPayload,
} from './kb_export_file.js'

const KB_ID = '0193c2f0-1111-7000-8000-111111111111'

function fakePool(): Pool {
  const client = {
    async query(sql: string): Promise<QueryResult> {
      const text = sql.trim()
      if (
        text === 'BEGIN' ||
        text === 'COMMIT' ||
        text === 'ROLLBACK' ||
        text.startsWith('SELECT set_config')
      ) {
        return { rows: [], rowCount: 0, command: '', oid: 0, fields: [] }
      }
      if (text.startsWith('SELECT name FROM knowledge_bases')) {
        return { rows: [{ name: '产品手册' }], rowCount: 1, command: 'SELECT', oid: 0, fields: [] }
      }
      if (text.startsWith('SELECT id, name, enabled, generation')) {
        return {
          rows: [
            { id: 'doc-1', name: '门店陈列.png', enabled: true, generation: 1 },
            { id: 'doc-2', name: '导购话术.pdf', enabled: true, generation: 1 },
          ],
          rowCount: 2,
          command: 'SELECT',
          oid: 0,
          fields: [],
        }
      }
      if (text.startsWith('SELECT seq, content, enabled')) {
        return {
          rows: [
            { seq: 1, content: '门店入口陈列主推新品', enabled: true },
            { seq: 2, content: '导购开场问候语', enabled: false },
          ],
          rowCount: 2,
          command: 'SELECT',
          oid: 0,
          fields: [],
        }
      }
      if (text.startsWith('SELECT extracted_text')) {
        return {
          rows: [{ extracted_text: '门店陈列图原文内容' }],
          rowCount: 1,
          command: 'SELECT',
          oid: 0,
          fields: [],
        }
      }
      throw new Error(`unexpected query: ${text.slice(0, 80)}`)
    },
    release() {},
  } as unknown as PoolClient
  return { connect: async () => client } as unknown as Pool
}

describe('kb export payload validation', () => {
  it('parses valid payloads and normalizes sheet order', () => {
    expect(parseKbExportPayload({ kb_id: KB_ID, contents: ['original', 'chunks'] })).toEqual({
      kbId: KB_ID,
      contents: ['chunks', 'original'],
    })
    expect(parseKbExportPayload({ kb_id: KB_ID, contents: ['chunks'] }).contents).toEqual([
      'chunks',
    ])
  })

  it('rejects invalid payloads with a stable code', () => {
    for (const payload of [
      { kb_id: 'not-a-uuid', contents: ['chunks'] },
      { kb_id: KB_ID, contents: [] },
      { kb_id: KB_ID, contents: ['raw'] },
      { kb_id: KB_ID },
    ]) {
      try {
        parseKbExportPayload(payload as Record<string, unknown>)
        throw new Error('expected failure')
      } catch (err) {
        expect(err).toBeInstanceOf(KbExportInputError)
        expect((err as KbExportInputError).code).toBe('KB_EXPORT_INVALID_PAYLOAD')
      }
    }
  })
})

describe('kb export workbook', () => {
  it('builds chunks and original sheets and reports real progress', async () => {
    const progress: number[] = []
    const result = await buildKbExportWorkbook({
      pool: fakePool(),
      userId: 'user-1',
      kbId: KB_ID,
      contents: ['chunks', 'original'],
      onProgress: async (value) => {
        progress.push(value)
      },
    })
    expect(result.kbName).toBe('产品手册')
    expect(result.docCount).toBe(2)
    expect(result.chunkCount).toBe(4)
    expect(progress[progress.length - 1]).toBe(96)
    expect(progress.every((value, index) => index === 0 || value >= progress[index - 1]!)).toBe(
      true,
    )

    const ExcelJS = (await import('exceljs')).default
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(result.buffer as unknown as ArrayBuffer)
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(['分块', '原文'])
    const chunkSheet = workbook.getWorksheet('分块')!
    expect(chunkSheet.getRow(1).values).toEqual([undefined, '文档名称', '分块序号', '内容', '启用'])
    expect(chunkSheet.rowCount).toBe(5)
    const originalSheet = workbook.getWorksheet('原文')!
    expect(originalSheet.getRow(1).values).toEqual([undefined, '文档名称', '段落', '原文', '字数'])
    expect(originalSheet.rowCount).toBe(3)
  }, 15_000)
})
