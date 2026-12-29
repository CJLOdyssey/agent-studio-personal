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
