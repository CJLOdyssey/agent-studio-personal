import { describe, expect, it } from 'vitest'
import {
  AUTO_CHUNK_TOKENS,
  MAX_CHUNK_CHARS,
  applyDocumentTitle,
  chunkCsvQaRows,
  chunkXlsxQaRows,
  chunkDocument,
} from './kb_chunker.js'

describe('chunkDocument', () => {
  it('returns no chunks for blank input', () => {
    expect(chunkDocument('   \n\t', { mode: 'auto' })).toEqual([])
  })

  it('preserves Markdown heading and page metadata in auto mode', () => {
    const firstBody = '退款'.repeat(500)
    const secondBody = '快递'.repeat(500)
    const text = `# 退款政策\n${firstBody}\n\n## 物流说明\n${secondBody}`
    const pages = [
      { page: 1, start: 0, end: text.indexOf('## 物流说明') },
      { page: 2, start: text.indexOf('## 物流说明'), end: text.length },
    ]
    const chunks = chunkDocument(text, {
      mode: 'auto',
      extension: 'pdf',
      metadata: { pages },
    })
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.map((chunk) => chunk.content).join('\n')).toContain('退款')
    expect(chunks.map((chunk) => chunk.content).join('\n')).toContain('快递')
    expect(chunks.some((chunk) => chunk.metadata.heading === '退款政策')).toBe(true)
    expect(chunks.some((chunk) => chunk.metadata.heading === '物流说明')).toBe(true)
    expect(chunks.some((chunk) => chunk.metadata.page === 1)).toBe(true)
    expect(chunks.some((chunk) => chunk.metadata.page === 2)).toBe(true)
    expect(chunks.every((chunk) => chunk.token_count >= 1)).toBe(true)
  })

  it('splits by custom character size with overlap and respects limits', () => {
    const text = '甲乙丙丁戊己庚辛壬癸'.repeat(60)
    const chunks = chunkDocument(text, { mode: 'custom', chunkSize: 200, chunkOverlap: 20 })
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every((chunk) => Array.from(chunk.content).length <= 200)).toBe(true)
    expect(chunks[0]?.content.length).toBeLessThanOrEqual(200)
    const small = chunkDocument('短文本内容', { mode: 'custom', chunkSize: 10, chunkOverlap: 500 })
    expect(small).toHaveLength(1)
    expect(Array.from(small[0]!.content).length).toBeLessThanOrEqual(200)
    const long = chunkDocument('长'.repeat(MAX_CHUNK_CHARS + 1000), {
      mode: 'custom',
      chunkSize: 4000,
    })
    expect(long.length).toBeGreaterThan(1)
    expect(long.every((chunk) => Array.from(chunk.content).length <= MAX_CHUNK_CHARS)).toBe(true)
    const auto = chunkDocument('词'.repeat(AUTO_CHUNK_TOKENS + 300), { mode: 'auto' })
    expect(auto.length).toBeGreaterThan(1)
  })

  it('parses quoted CSV QA rows with headers and falls back to auto when no QA rows exist', () => {
    const csv = [
      'question,answer,source',
      '退款规定是什么?,签收后七日内可以申请退款。,policy',
      '"快递需要多久?","三到五个工作日，\n偏远地区加一天。",logistics',
      ',空问题应被忽略,ignored',
    ].join('\n')
    const qa = chunkDocument(csv, { mode: 'qa', extension: 'csv' })
    expect(qa).toHaveLength(2)
    expect(qa[0]?.content).toContain('退款规定是什么?')
    expect(qa[0]?.content).toContain('签收后七日内可以申请退款。')
    expect(qa[0]?.metadata).toMatchObject({ row: 2, source: 'policy' })
    expect(qa[1]?.content).toContain('偏远地区加一天。')
    expect(qa[1]?.metadata).toMatchObject({ row: 3, qa_question: '快递需要多久?' })

    const noHeader = '问题,答案\n怎么退货?,在订单页申请。'
    const qaNoHeader = chunkDocument(noHeader, { mode: 'qa' })
    expect(qaNoHeader).toHaveLength(1)
    expect(qaNoHeader[0]?.content).toContain('怎么退货?')

    const fallback = chunkDocument('# 标题\n普通文本，不是问答 CSV。', { mode: 'qa' })
    expect(fallback.length).toBeGreaterThan(0)
    expect(fallback[0]?.content).toContain('普通文本')
    // QA_DOWNGRADE 探针：qa 模式遇到非问答行格式时降级为 token 切分，且不得残留 qa 元数据
    expect(fallback[0]?.metadata).not.toHaveProperty('qa_question')
  })
})

describe('chunkCsvQaRows', () => {
  it('turns each question/answer row into one chunk with source metadata', () => {
    const csv =
      'question,answer,source\n如何退款?,联系客服申请。,帮助中心\n多久到账?,"1-3 个工作日,含节假日",政策页'
    const chunks = chunkCsvQaRows(csv)
    expect(chunks).toHaveLength(2)
    expect(chunks[0]?.content).toBe('如何退款?\n联系客服申请。')
    expect(chunks[0]?.metadata).toMatchObject({
      row: 2,
      qa_question: '如何退款?',
      source: '帮助中心',
    })
    expect(chunks[1]?.content).toBe('多久到账?\n1-3 个工作日,含节假日')
    expect(chunks[1]?.metadata).toMatchObject({ row: 3, source: '政策页' })
  })

  it('skips incomplete rows and returns empty when the template is invalid', () => {
    const holes = 'question,answer\n只有问题,\n,只有答案\n有效问题,有效答案'
    const chunks = chunkCsvQaRows(holes)
    expect(chunks).toHaveLength(1)
    expect(chunks[0]?.content).toBe('有效问题\n有效答案')

    expect(chunkCsvQaRows('name,value\n苹果,3')).toEqual([])
    expect(chunkCsvQaRows('   ')).toEqual([])
  })

  it('does not fall back to plain text splitting like chunkDocument does', () => {
    const notQa = '# 标题\n普通文本，不是问答 CSV，也不是问答行。'
    expect(chunkDocument(notQa, { mode: 'qa' }).length).toBeGreaterThan(0)
    expect(chunkCsvQaRows(notQa)).toEqual([])
  })
})

describe('applyDocumentTitle', () => {
  it('prefixes only the first chunk and keeps the rest untouched', () => {
    const chunks = chunkDocument('第一段内容。\n\n第二段内容。', { mode: 'auto' })
    const titled = applyDocumentTitle(chunks, '退款政策')
    expect(titled[0]?.content.startsWith('【文档】退款政策\n')).toBe(true)
    expect(titled[0]?.metadata.title).toBe('退款政策')
    expect(titled.slice(1)).toEqual(chunks.slice(1))
  })

  it('returns the same chunks for blank titles or empty input', () => {
    const chunks = chunkDocument('只有一段。', { mode: 'auto' })
    expect(applyDocumentTitle(chunks, '   ')).toBe(chunks)
    expect(applyDocumentTitle([], '标题')).toEqual([])
  })
})

describe('chunkXlsxQaRows', () => {
  it('turns parsed xlsx rows into QA chunks using the same header rules as CSV templates', () => {
    const text = [
      '## Sheet: Sheet1',
      'row 1: 问题 | 答案 | 来源',
      'row 2: 如何退款? | 联系客服申请。 | 帮助中心',
      'row 3: 多久到账? | 1-3 个工作日 | 政策页',
      '',
    ].join('\n')
    const chunks = chunkXlsxQaRows(text)
    expect(chunks).toHaveLength(2)
    expect(chunks[0]?.content).toBe('如何退款?\n联系客服申请。')
    expect(chunks[0]?.metadata).toMatchObject({
      row: 2,
      qa_question: '如何退款?',
      source: '帮助中心',
    })
    expect(chunks[1]?.content).toBe('多久到账?\n1-3 个工作日')
  })

  it('returns empty for a missing header or incomplete rows', () => {
    expect(chunkXlsxQaRows('row 1: name | value\nrow 2: 苹果 | 3')).toEqual([])
    expect(chunkXlsxQaRows('row 1: question | answer\nrow 2: 只有问题 |')).toEqual([])
    expect(chunkXlsxQaRows('   ')).toEqual([])
  })
})
