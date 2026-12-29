export const KB_INGEST_QUEUE_NAME = 'agentstudio-kb-ingest' as const
export const KB_REINDEX_QUEUE_NAME = 'agentstudio-kb-reindex' as const
export const KB_INGEST_MAX_ATTEMPTS = 3 as const
export const KB_INGEST_RETRY_BACKOFF_SECONDS = [5, 30, 120] as const

export function kbIngestQueueJobId(jobId: string, attempt: number): string {
  return `kb_ingest_${jobId}_${attempt}`
}

export function kbReindexQueueJobId(jobId: string, attempt: number): string {
  return `kb_reindex_${jobId}_${attempt}`
}

export const KB_DOCUMENT_ERROR_CODES = [
  'PARSE_EMPTY_TEXT',
  'PARSE_CORRUPTED',
  'UNSUPPORTED_FILE_TYPE',
  'PARSE_LIMIT_EXCEEDED',
  'INGEST_TIMEOUT',
  'STORAGE_ERROR',
  'EMBEDDING_MODEL_UNAVAILABLE',
  'EMBEDDING_FAILED',
  'VLM_FAILED',
  'VLM_NOT_CONFIGURED',
  'MALWARE_DETECTED',
  'CANCELED',
] as const

export type KbDocumentErrorCode = (typeof KB_DOCUMENT_ERROR_CODES)[number]

export function kbDocumentErrorRetryable(code: string): boolean {
  return (
    code === 'INGEST_TIMEOUT' ||
    code === 'STORAGE_ERROR' ||
    code === 'EMBEDDING_MODEL_UNAVAILABLE' ||
    code === 'EMBEDDING_FAILED'
  )
}

/**
 * 问答对模版（模版导入 / 模板下载）列定义的唯一真源。
 *
 * - 下载路由生成的 XLSX 模板表头直接使用本数组；
 * - worker 的 CSV / XLSX 问答对切分使用同一组列名（另兼容 question/answer/source 等别名）；
 * - 守卫 `kb_template_guard.test.ts` 会解析模板文件表头与本数组逐列比对，并断言每个列都能被导入解析识别，
 *   因此只改导入列或只改模板都会红。
 */
export const KB_QA_TEMPLATE_COLUMNS = ['问题', '答案', '来源'] as const
/** 模板必填列（来源可留空）。 */
export const KB_QA_TEMPLATE_REQUIRED_COLUMNS = ['问题', '答案'] as const
export const KB_QA_TEMPLATE_FILENAME = '问答对导入模板.xlsx'
export const KB_QA_TEMPLATE_SHEET_NAME = '问答对'
export const KB_QA_TEMPLATE_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
