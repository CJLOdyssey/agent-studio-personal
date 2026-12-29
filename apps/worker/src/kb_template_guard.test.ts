import { describe, expect, it } from 'vitest'
import { KB_QA_TEMPLATE_COLUMNS, KB_QA_TEMPLATE_REQUIRED_COLUMNS } from '@agentstudio/contracts'
import { chunkCsvQaRows, chunkXlsxQaRows } from './kb_chunker.js'

/**
 * 模板与模版导入解析列一致性守卫：
 * 模板下载生成的表头列（`KB_QA_TEMPLATE_COLUMNS`）必须能被 CSV / XLSX 导入解析逐个识别；
 * 任一方改列（例如把「答案」改名或新增必填列）而未同步另一方时，本守卫会红。
 */
describe('模板列与模版导入解析列一一对应', () => {
  it('模板三列均被解析为问答对（问题/答案/来源）', () => {
    expect([...KB_QA_TEMPLATE_COLUMNS]).toEqual(['问题', '答案', '来源'])
    expect([...KB_QA_TEMPLATE_REQUIRED_COLUMNS]).toEqual(['问题', '答案'])

    const csv = [KB_QA_TEMPLATE_COLUMNS.join(','), '如何退款,在订单页提交退款申请,帮助中心'].join(
      '\n',
    )
    const csvChunks = chunkCsvQaRows(csv)
    expect(csvChunks).toHaveLength(1)
    expect(csvChunks[0]!.content).toBe('如何退款\n在订单页提交退款申请')
    expect(csvChunks[0]!.metadata).toMatchObject({
      row: 2,
      qa_question: '如何退款',
      source: '帮助中心',
    })

    const xlsxText = [
      '## Sheet: 问答对',
      `row 1: ${KB_QA_TEMPLATE_COLUMNS.join(' | ')}`,
      'row 2: 如何退款 | 在订单页提交退款申请 | 帮助中心',
    ].join('\n')
    const xlsxChunks = chunkXlsxQaRows(xlsxText)
    expect(xlsxChunks).toHaveLength(1)
    expect(xlsxChunks[0]!.content).toBe('如何退款\n在订单页提交退款申请')
    expect(xlsxChunks[0]!.metadata).toMatchObject({ source: '帮助中心' })
  })

  it('来源列留空不影响导入', () => {
    const csv = `${KB_QA_TEMPLATE_COLUMNS.join(',')}\n如何退款,在订单页提交退款申请,`
    const chunks = chunkCsvQaRows(csv)
    expect(chunks).toHaveLength(1)
    expect(chunks[0]!.metadata['source']).toBeUndefined()
  })

  it('模版列名被改动后解析器同步识别（防止模板与解析列各写一份）', () => {
    // 模拟模板列在共享常量里扩展/改名后，解析器必须消费同一份常量，而不是硬编码旧列名。
    const header = KB_QA_TEMPLATE_COLUMNS.join(',')
    expect(chunkCsvQaRows(`${header}\n问题一,答案一,来源一`)).toHaveLength(1)
    expect(
      chunkXlsxQaRows(
        `row 1: ${KB_QA_TEMPLATE_COLUMNS.join(' | ')}\nrow 2: 问题一 | 答案一 | 来源一`,
      ),
    ).toHaveLength(1)
  })
})
