import type { Pool, PoolClient } from 'pg'

/**
 * 知识库内容导出（分块与原文）XLSX 生成器。
 *
 * 由 data worker 的 kb_export 任务（payload.surface = 'knowledge_base_export'）调用：
 * - 按文档游标顺序读取已索引文档，逐文档更新真实进度（onProgress）；
 * - 「分块」工作表：文档名称 / 分块序号 / 内容 / 启用；
 * - 「原文」工作表：文档名称 / 段落 / 原文 / 字数（单格 ≤30000 字符，超长原文按段落分多行，
 *   不静默截断）；
 * - 不访问任何外部服务，产物由调用方写入对象存储并登记 files(purpose=export)。
 */

export const KB_EXPORT_CONTENTS = ['chunks', 'original'] as const
export type KbExportContent = (typeof KB_EXPORT_CONTENTS)[number]

const EXCEL_CELL_MAX_CHARS = 30_000

export class KbExportInputError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'KbExportInputError'
    this.code = code
  }
}

export interface KbExportResult {
  buffer: Buffer
  kbName: string
  docCount: number
  chunkCount: number
}

async function withUserContext<T>(
  pool: Pool,
  userId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId])
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw err
  } finally {
    client.release()
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface KbExportParams {
  kbId: string
  contents: KbExportContent[]
}

export function parseKbExportPayload(payload: Record<string, unknown>): KbExportParams {
  const kbId = payload.kb_id
  if (typeof kbId !== 'string' || !UUID_RE.test(kbId)) {
    throw new KbExportInputError('KB_EXPORT_INVALID_PAYLOAD', '导出参数无效')
  }
  const rawContents = payload.contents
  if (!Array.isArray(rawContents) || rawContents.length === 0) {
    throw new KbExportInputError('KB_EXPORT_INVALID_PAYLOAD', '导出参数无效')
  }
  const wanted = new Set<string>()
  for (const item of rawContents) {
    if (item !== 'chunks' && item !== 'original') {
      throw new KbExportInputError('KB_EXPORT_INVALID_PAYLOAD', '导出参数无效')
    }
    wanted.add(item)
  }
  const contents = KB_EXPORT_CONTENTS.filter((item) => wanted.has(item))
  if (contents.length === 0) {
    throw new KbExportInputError('KB_EXPORT_INVALID_PAYLOAD', '导出参数无效')
  }
  return { kbId, contents }
}

function splitLongText(text: string): string[] {
  if (text.length <= EXCEL_CELL_MAX_CHARS) return [text]
  const out: string[] = []
  for (let index = 0; index < text.length; index += EXCEL_CELL_MAX_CHARS) {
    out.push(text.slice(index, index + EXCEL_CELL_MAX_CHARS))
  }
  return out
}

export async function buildKbExportWorkbook(input: {
  pool: Pool
  userId: string
  kbId: string
  contents: KbExportContent[]
  onProgress: (progress: number) => Promise<void>
}): Promise<KbExportResult> {
  const { pool, userId, kbId, contents, onProgress } = input
  const { default: ExcelJS } = await import('exceljs')
  const kb = await withUserContext(pool, userId, async (client) => {
    const res = await client.query<{ name: string }>(
      'SELECT name FROM knowledge_bases WHERE id = $1 AND user_id = $2',
      [kbId, userId],
    )
    return res.rows[0] ?? null
  })
  if (!kb) {
    throw new KbExportInputError('KB_EXPORT_NOT_FOUND', '知识库不存在或无权访问')
  }
  const docs = await withUserContext(pool, userId, async (client) => {
    const res = await client.query<{
      id: string
      name: string
      enabled: boolean
      generation: number
    }>(
      `SELECT id, name, enabled, generation
       FROM kb_documents
       WHERE kb_id = $1 AND user_id = $2 AND status = 'indexed'
       ORDER BY created_at ASC, id ASC`,
      [kbId, userId],
    )
    return res.rows
  })
  if (docs.length === 0) {
    throw new KbExportInputError(
      'KB_EXPORT_EMPTY',
      '知识库暂无可导出的资料，请先完成文档解析与索引',
    )
  }

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'AgentStudio'
  workbook.created = new Date(0)
  workbook.modified = new Date(0)
  const wantChunks = contents.includes('chunks')
  const wantOriginal = contents.includes('original')
  const chunkSheet = wantChunks ? workbook.addWorksheet('分块') : null
  const originalSheet = wantOriginal ? workbook.addWorksheet('原文') : null
  if (chunkSheet) {
    chunkSheet.columns = [
      { header: '文档名称', key: 'doc_name', width: 32 },
      { header: '分块序号', key: 'seq', width: 10 },
      { header: '内容', key: 'content', width: 90 },
      { header: '启用', key: 'enabled', width: 8 },
    ]
  }
  if (originalSheet) {
    originalSheet.columns = [
      { header: '文档名称', key: 'doc_name', width: 32 },
      { header: '段落', key: 'part', width: 8 },
      { header: '原文', key: 'content', width: 90 },
      { header: '字数', key: 'chars', width: 10 },
    ]
  }

  let chunkCount = 0
  for (const [index, doc] of docs.entries()) {
    if (wantChunks && chunkSheet) {
      const chunks = await withUserContext(pool, userId, async (client) => {
        const res = await client.query<{ seq: number; content: string; enabled: boolean }>(
          `SELECT seq, content, enabled
           FROM kb_chunks
           WHERE document_id = $1 AND user_id = $2
           ORDER BY seq ASC, id ASC`,
          [doc.id, userId],
        )
        return res.rows
      })
      for (const chunk of chunks) {
        chunkCount += 1
        chunkSheet.addRow({
          doc_name: doc.name,
          seq: Number(chunk.seq),
          content: chunk.content,
          enabled: chunk.enabled ? '是' : '否',
        })
      }
    }
    if (wantOriginal && originalSheet) {
      const staging = await withUserContext(pool, userId, async (client) => {
        const res = await client.query<{ extracted_text: string }>(
          `SELECT extracted_text
           FROM kb_document_staging
           WHERE document_id = $1 AND user_id = $2 AND generation = $3`,
          [doc.id, userId, doc.generation],
        )
        return res.rows[0] ?? null
      })
      const text = staging?.extracted_text ?? ''
      const parts = splitLongText(text)
      for (const [partIndex, part] of parts.entries()) {
        originalSheet.addRow({
          doc_name: doc.name,
          part: partIndex + 1,
          content: part,
          chars: Array.from(text).length,
        })
      }
    }
    const progress = Math.min(92, 10 + Math.floor((82 * (index + 1)) / docs.length))
    await onProgress(progress)
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer()
  const buffer = Buffer.from(arrayBuffer as ArrayBuffer)
  await onProgress(96)
  return { buffer, kbName: kb.name, docCount: docs.length, chunkCount }
}
