import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { availableParallelism, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Queue, Worker } from 'bullmq'
import { Redis } from 'ioredis'
import type { Pool, PoolClient } from 'pg'
import {
  KB_DOCUMENT_ERROR_CODES,
  KB_INGEST_QUEUE_NAME,
  KB_INGEST_RETRY_BACKOFF_SECONDS,
  kbDocumentErrorRetryable,
  kbIngestQueueJobId,
} from '@agentstudio/contracts'
import {
  buildSearchTsv,
  estimateTokens,
  type EmbeddingTransport,
  type ObjectStorage,
} from '@agentstudio/platform'
import {
  KB_PARSE_ERROR_MESSAGES,
  KbParseError,
  extensionFromFileName,
  isSupportedKbExtension,
} from './kb_parser.js'
import {
  KbEmbeddingError,
  createEmbeddingClient,
  embedTextsWithUsage,
  embeddingIndexErrorFields,
  ensureKbChunkEmbeddingIndex,
  loadEmbeddingModelConnection,
  readMaxTokens,
  resolveKmsConfig,
  type EmbedTextsFn,
  type KmsConfig,
} from './kb_embedding.js'
import {
  MAX_CHUNK_CHARS,
  applyDocumentTitle,
  chunkCsvQaRows,
  chunkDocument,
  chunkXlsxQaRows,
  type KbChunkDraft,
  type KbChunkMode,
} from './kb_chunker.js'
import {
  QA_SLICE_CHARS,
  extractQaChunks,
  loadChatModelConnection,
  recordQaExtractionUsage,
  summarizeChunks,
} from './kb_qa_extract.js'
import {
  VISION_IMAGE_PROMPT,
  VisionCaptionError,
  captionDocumentPages,
  captionPageImage,
  loadVisionModelConnection,
} from './kb_vision_caption.js'
import { connectionFromUrl } from './worker.js'

const DEFAULT_PARSE_TIMEOUT_MS = 30 * 60 * 1000
const DEFAULT_PARSE_MEMORY_MB = 2048
const DEFAULT_STALE_RUNNING_SECONDS = 36 * 60
const DOCUMENT_LOCK_TTL_MS = 35 * 60 * 1000
const DOCUMENT_LOCK_RENEW_MS = 60 * 1000
const PER_USER_CONCURRENCY = 2

export interface KbIngestLogger {
  info: (obj: Record<string, unknown>, msg: string) => void
  warn: (obj: Record<string, unknown>, msg: string) => void
  error: (obj: Record<string, unknown>, msg: string) => void
}

export interface KbIngestQueueData {
  jobId: string
  userId: string
  documentId: string
  attempt: number
}

export type KbIngestProcessResult =
  | { processed: true; jobId: string; documentId: string; status: 'indexed' }
  | {
      processed: false
      jobId: string
      documentId?: string
      reason: KbIngestSkipReason
      errorCode?: string
    }

type KbIngestSkipReason =
  'not_due_or_claimed' | 'skipped_lock' | 'canceled' | 'retry_scheduled' | 'failed'

interface ClaimedJobRow {
  id: string
  payload: Record<string, unknown>
  attempt: number
  max_attempts: number
}

interface DocumentRow {
  id: string
  kb_id: string
  user_id: string
  file_id: string | null
  name: string
  status: string
  source_type: string
  generation: number
}

interface FileRow {
  id: string
  object_key: string
  original_name: string
  ext: string
  size_bytes: string | number
  status: string
  purpose: string
}

interface ChildPayload {
  ok: boolean
  text?: string
  metadata?: Record<string, unknown>
  pages?: Array<{ page: number; file: string }>
  code?: string
  message?: string
}

class IngestFailure extends Error {
  constructor(
    readonly code: string,
    message?: string,
    readonly permanent = false,
  ) {
    super(message ?? KB_PARSE_ERROR_MESSAGES[code] ?? '文档处理失败')
    this.name = 'IngestFailure'
  }
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'unknown'
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  )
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

function normalizeErrorCode(code: string | undefined): string {
  if (code && (KB_DOCUMENT_ERROR_CODES as readonly string[]).includes(code)) return code
  return 'PARSE_CORRUPTED'
}

function failureMessage(code: string): string {
  return KB_PARSE_ERROR_MESSAGES[code] ?? '文件已损坏或受密码保护，无法解析'
}

export function kbRetryDelaySeconds(
  attempt: number,
  backoff: readonly number[] = KB_INGEST_RETRY_BACKOFF_SECONDS,
): number {
  if (backoff.length === 0) return 0
  const index = Math.max(0, Math.min(backoff.length - 1, attempt - 1))
  return backoff[index] ?? 0
}

async function updateProgress(input: {
  pool: Pool
  userId: string
  jobId: string
  documentId: string
  progress: number
}): Promise<void> {
  await withUserContext(input.pool, input.userId, async (client) => {
    await client.query(
      `UPDATE async_jobs SET progress = $3, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND type = 'kb_ingest' AND status = 'running'`,
      [input.jobId, input.userId, input.progress],
    )
    await client.query(
      `UPDATE kb_documents SET updated_at = now()
       WHERE id = $1 AND user_id = $2`,
      [input.documentId, input.userId],
    )
  })
}

interface DocumentLock {
  release: () => Promise<void>
}

async function acquireDocumentLock(
  redis: Redis,
  documentId: string,
  ttlMs = DOCUMENT_LOCK_TTL_MS,
): Promise<DocumentLock | null> {
  const key = `doc:${documentId}:ingest`
  const token = randomUUID()
  const acquired = await redis.set(key, token, 'PX', ttlMs, 'NX')
  if (acquired !== 'OK') return null
  const timer = setInterval(() => {
    void redis
      .eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end",
        1,
        key,
        token,
        String(ttlMs),
      )
      .catch(() => undefined)
  }, DOCUMENT_LOCK_RENEW_MS)
  timer.unref()
  return {
    release: async () => {
      clearInterval(timer)
      await redis
        .eval(
          "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
          1,
          key,
          token,
        )
        .catch(() => undefined)
    },
  }
}

async function findQueuedDocumentId(input: {
  pool: Pool
  jobId: string
  userId: string
}): Promise<{ queued: boolean; documentId?: string }> {
  if (!isUuid(input.jobId) || !isUuid(input.userId)) return { queued: false }
  return withUserContext(input.pool, input.userId, async (client) => {
    const res = await client.query<{ payload: Record<string, unknown> }>(
      `SELECT payload FROM async_jobs
       WHERE id = $1 AND user_id = $2 AND type = 'kb_ingest' AND status = 'queued'`,
      [input.jobId, input.userId],
    )
    const row = res.rows[0]
    if (!row) return { queued: false }
    const documentId = row.payload.document_id
    return { queued: true, ...(isUuid(documentId) ? { documentId } : {}) }
  })
}

async function claimKbJob(input: {
  pool: Pool
  jobId: string
  userId: string
}): Promise<{ job: ClaimedJobRow; doc: DocumentRow | null } | null> {
  return withUserContext(input.pool, input.userId, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `kb-ingest-user:${input.userId}`,
    ])
    const running = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total
       FROM async_jobs
       WHERE user_id = $1 AND type = 'kb_ingest' AND status = 'running'`,
      [input.userId],
    )
    if ((running.rows[0]?.total ?? 0) >= PER_USER_CONCURRENCY) return null
    const jobRes = await client.query<ClaimedJobRow>(
      `UPDATE async_jobs
       SET status = 'running', attempt = attempt + 1, started_at = now(), progress = 5,
           error_code = NULL, error_message = NULL, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND type = 'kb_ingest'
         AND status = 'queued' AND run_after <= now() AND attempt < max_attempts
       RETURNING id, payload, attempt, max_attempts`,
      [input.jobId, input.userId],
    )
    const job = jobRes.rows[0]
    if (!job) return null
    const documentId = job.payload.document_id
    if (!isUuid(documentId)) return { job, doc: null }
    const docRes = await client.query<DocumentRow>(
      `SELECT id, kb_id, user_id, file_id, name, status, source_type::text AS source_type, generation
       FROM kb_documents
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [documentId, input.userId],
    )
    const doc = docRes.rows[0] ?? null
    if (doc && ['pending', 'processing'].includes(doc.status)) {
      await client.query(
        `UPDATE kb_documents
         SET status = 'processing', error_code = NULL, error_message = NULL, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [doc.id, input.userId],
      )
      await client.query(
        `UPDATE async_jobs SET progress = 5, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [job.id, input.userId],
      )
    }
    return { job, doc }
  })
}

async function markJobCanceled(input: {
  pool: Pool
  userId: string
  jobId: string
  documentId?: string
}): Promise<void> {
  await withUserContext(input.pool, input.userId, async (client) => {
    await client.query(
      `UPDATE async_jobs
       SET status = 'canceled', error_code = 'CANCELED', error_message = $3,
           finished_at = now(), updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'running'`,
      [input.jobId, input.userId, failureMessage('CANCELED')],
    )
  })
}

interface ParsedOutput {
  text: string
  metadata: Record<string, unknown>
  pages?: Array<{ page: number; file: string }>
}

/** 图片数据集支持的单图扩展名 → VLM 请求的 data URL MIME。 */
const KB_IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
}

export function isImageKbExtension(ext: string): boolean {
  return Object.hasOwn(KB_IMAGE_MIME, ext.replace(/^\./, '').toLowerCase())
}

/**
 * 图片数据集解析：读取知识库既有 vlm_model_id 绑定（不新建第二套模型配置），
 * 调用图片理解模型转写/描述后产出文本，交由后续分块与向量化链路。
 * 未配置模型 → VLM_NOT_CONFIGURED；模型不可用或调用失败 → VLM_FAILED（均终态失败，可由用户手动重试）。
 */
async function captionImageDocument(input: {
  pool: Pool
  userId: string
  kbId: string
  documentId: string
  jobId: string
  inputPath: string
  extension: string
  kmsConfig?: KmsConfig
  logger?: KbIngestLogger
}): Promise<ParsedOutput> {
  const { pool, userId, kbId, documentId, jobId, inputPath, extension, logger } = input
  const vlmModelId = await withUserContext(pool, userId, async (client) => {
    const res = await client.query<{ vlm_model_id: string | null }>(
      'SELECT vlm_model_id FROM knowledge_bases WHERE id = $1 AND user_id = $2',
      [kbId, userId],
    )
    return res.rows[0]?.vlm_model_id ?? null
  })
  if (!vlmModelId) {
    throw new IngestFailure('VLM_NOT_CONFIGURED', '请先在知识库设置中配置图片理解模型后重试', true)
  }
  let connection: Awaited<ReturnType<typeof loadVisionModelConnection>>
  try {
    connection = await loadVisionModelConnection({
      pool,
      userId,
      modelId: vlmModelId,
      kmsConfig: resolveKmsConfig(input.kmsConfig),
    })
  } catch (err) {
    logger?.warn(
      { job_id: jobId, document_id: documentId, error: errorName(err) },
      'vision model unavailable for image dataset',
    )
    throw new IngestFailure(
      'VLM_FAILED',
      err instanceof VisionCaptionError
        ? err.message
        : '图片理解模型当前不可用，请检查模型配置后重试',
      true,
    )
  }
  const buffer = await readFile(inputPath).catch(() => null)
  if (!buffer || buffer.length === 0) {
    throw new IngestFailure('STORAGE_ERROR', '图片读取失败，请稍后重试', false)
  }
  let caption: Awaited<ReturnType<typeof captionPageImage>>
  try {
    caption = await captionPageImage({
      connection,
      pngBase64: buffer.toString('base64'),
      mime: KB_IMAGE_MIME[extension] ?? 'image/png',
      prompt: VISION_IMAGE_PROMPT,
    })
  } catch (err) {
    logger?.warn(
      { job_id: jobId, document_id: documentId, error: errorName(err) },
      'image caption failed',
    )
    throw new IngestFailure(
      'VLM_FAILED',
      err instanceof VisionCaptionError ? err.message : '图片理解失败，请稍后重试',
      true,
    )
  }
  await recordQaExtractionUsage({
    pool,
    userId,
    connection,
    requestId: jobId,
    inputTokens: caption.inputTokens,
    outputTokens: caption.outputTokens,
    usageEstimated: caption.usageEstimated,
  }).catch(() => undefined)
  await updateProgress({ pool, userId, jobId, documentId, progress: 35 })
  return {
    text: caption.text,
    metadata: { parser: 'image-vlm', parser_version: '1.0.0', image_ext: extension },
  }
}

function runParseChild(input: {
  childPath: string
  inputPath: string
  outputPath: string
  extension: string
  workDir: string
  timeoutMs: number
  memoryMb: number
}): Promise<ParsedOutput> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        `--max-old-space-size=${input.memoryMb}`,
        input.childPath,
        input.inputPath,
        input.outputPath,
        input.extension,
      ],
      {
        cwd: input.workDir,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: input.workDir,
          TMPDIR: input.workDir,
          NODE_ENV: 'production',
        },
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    )
    let stderr = ''
    let timedOut = false
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8').slice(0, 4096 - stderr.length)
    })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, input.timeoutMs)
    child.once('error', (err) => {
      clearTimeout(timer)
      reject(new IngestFailure('PARSE_CORRUPTED', `解析子进程启动失败: ${errorName(err)}`))
    })
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      if (timedOut) {
        reject(new IngestFailure('INGEST_TIMEOUT', undefined, false))
        return
      }
      void (async () => {
        try {
          const raw = await readFile(input.outputPath, 'utf8')
          const parsed = JSON.parse(raw) as ChildPayload
          if (!parsed.ok) {
            const errorCode = normalizeErrorCode(parsed.code)
            const permanent = !kbDocumentErrorRetryable(errorCode)
            reject(
              new IngestFailure(errorCode, parsed.message ?? failureMessage(errorCode), permanent),
            )
            return
          }
          if (typeof parsed.text !== 'string' || parsed.text.trim().length === 0) {
            reject(new IngestFailure('PARSE_EMPTY_TEXT'))
            return
          }
          resolve({
            text: parsed.text,
            metadata: parsed.metadata && typeof parsed.metadata === 'object' ? parsed.metadata : {},
            ...(Array.isArray(parsed.pages) && parsed.pages.length > 0
              ? { pages: parsed.pages }
              : {}),
          })
        } catch {
          const detail = code === null ? `signal:${signal ?? 'unknown'}` : `exit:${code}`
          reject(new IngestFailure('PARSE_CORRUPTED', `解析子进程异常结束（${detail}）`))
        }
      })()
    })
  })
}

function vectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`
}

export async function insertChunkRows(input: {
  client: PoolClient
  userId: string
  kbId: string
  documentId: string
  generation: number
  chunks: Array<{ content: string; token_count: number; metadata: Record<string, unknown> }>
  embeddings: number[][]
  embeddingModelId: string
  embeddingDim: number
}): Promise<void> {
  const batchSize = 100
  for (let offset = 0; offset < input.chunks.length; offset += batchSize) {
    const batch = input.chunks.slice(offset, offset + batchSize)
    const values: unknown[] = []
    const rows: string[] = []
    batch.forEach((chunk, index) => {
      const base = index * 12
      const placeholders = [
        `$${base + 1}`,
        `$${base + 2}`,
        `$${base + 3}`,
        `$${base + 4}`,
        `$${base + 5}`,
        `$${base + 6}`,
        `$${base + 7}`,
        `$${base + 8}`,
        `$${base + 9}`,
        `$${base + 10}::vector`,
        `$${base + 11}::jsonb`,
        `$12::text`,
      ]
      const tsvPlaceholder = `$${base + 12}`
      placeholders[11] = `CASE WHEN ${tsvPlaceholder} = '' THEN to_tsvector('simple', '') ELSE ${tsvPlaceholder}::tsvector END`
      rows.push(`(${placeholders.join(', ')})`)
      values.push(
        input.userId,
        input.kbId,
        input.documentId,
        input.generation,
        offset + index + 1,
        chunk.content,
        chunk.token_count,
        input.embeddingModelId,
        input.embeddingDim,
        vectorLiteral(input.embeddings[offset + index]!),
        JSON.stringify(chunk.metadata),
        buildSearchTsv(chunk.content),
      )
    })
    await input.client.query(
      `INSERT INTO kb_chunks
         (user_id, kb_id, document_id, generation, seq, content, token_count,
          embedding_model_id, embedding_dim, embedding, metadata, search_tsv)
       VALUES ${rows.join(', ')}`,
      values,
    )
  }
}

async function finalizeIndexed(input: {
  pool: Pool
  userId: string
  documentId: string
  kbId: string
  jobId: string
  generation: number
  parsed: ParsedOutput
  chunks: Array<{ content: string; token_count: number; metadata: Record<string, unknown> }>
  embeddings: number[][]
  embeddingModelId: string
  embeddingDim: number
  charCount: number
  pdfParseMode: 'text' | 'vlm'
  titleInIndex: boolean
  parser: string
  parserVersion: string
  logger?: KbIngestLogger
}): Promise<'indexed' | 'canceled'> {
  return withUserContext(input.pool, input.userId, async (client) => {
    const kbRes = await client.query<{ id: string; status: string; embedding_model_id: string }>(
      `SELECT id, status, embedding_model_id
       FROM knowledge_bases
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.kbId, input.userId],
    )
    const kb = kbRes.rows[0]
    const docRes = await client.query<{
      id: string
      kb_id: string
      name: string
      status: string
      generation: number
    }>(
      `SELECT id, kb_id, name, status, generation
       FROM kb_documents
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.documentId, input.userId],
    )
    const doc = docRes.rows[0]
    if (
      !kb ||
      !doc ||
      doc.status !== 'processing' ||
      doc.generation !== input.generation ||
      doc.kb_id !== input.kbId
    ) {
      await client.query(
        `UPDATE async_jobs
         SET status = 'canceled', error_code = 'CANCELED', error_message = $3,
             finished_at = now(), updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'running'`,
        [input.jobId, input.userId, failureMessage('CANCELED')],
      )
      return 'canceled'
    }
    if (kb.embedding_model_id !== input.embeddingModelId) {
      throw new KbEmbeddingError(
        'EMBEDDING_MODEL_UNAVAILABLE',
        '知识库嵌入模型已变更，文档将按新模型重新处理',
      )
    }
    await client.query(
      `INSERT INTO kb_document_staging
         (document_id, user_id, kb_id, generation, extracted_text, char_count, metadata, parser, parser_version)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)
       ON CONFLICT (document_id) DO UPDATE SET
         kb_id = EXCLUDED.kb_id,
         generation = EXCLUDED.generation,
         extracted_text = EXCLUDED.extracted_text,
         char_count = EXCLUDED.char_count,
         metadata = EXCLUDED.metadata,
         parser = EXCLUDED.parser,
         parser_version = EXCLUDED.parser_version,
         updated_at = now()`,
      [
        input.documentId,
        input.userId,
        input.kbId,
        input.generation,
        input.parsed.text,
        input.charCount,
        JSON.stringify(input.parsed.metadata),
        input.parser,
        input.parserVersion,
      ],
    )
    await client.query('DELETE FROM kb_chunks WHERE document_id = $1 AND user_id = $2', [
      input.documentId,
      input.userId,
    ])
    await insertChunkRows({
      client,
      userId: input.userId,
      kbId: input.kbId,
      documentId: input.documentId,
      generation: input.generation,
      chunks: input.chunks,
      embeddings: input.embeddings,
      embeddingModelId: input.embeddingModelId,
      embeddingDim: input.embeddingDim,
    })
    await client.query(
      `UPDATE kb_documents
       SET status = 'indexed', char_count = $3, chunk_count = $4,
           pdf_parse_mode = $6, title_in_index = $7,
           error_code = NULL, error_message = NULL, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND generation = $5`,
      [
        input.documentId,
        input.userId,
        input.charCount,
        input.chunks.length,
        input.generation,
        input.pdfParseMode,
        input.titleInIndex,
      ],
    )
    await client.query(
      `UPDATE async_jobs
       SET status = 'succeeded', progress = 100, result = $3::jsonb,
           error_code = NULL, error_message = NULL, finished_at = now(), updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'running'`,
      [
        input.jobId,
        input.userId,
        JSON.stringify({
          document_id: input.documentId,
          kb_id: input.kbId,
          status: 'indexed',
          char_count: input.charCount,
          chunk_count: input.chunks.length,
          embedding_model_id: input.embeddingModelId,
          embedding_dim: input.embeddingDim,
          generation: input.generation,
          parser: input.parser,
          parser_version: input.parserVersion,
        }),
      ],
    )
    await client.query(
      `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
       VALUES ($1, '知识库与资源', 'kb.document.indexed', $2, 'success', $3, $4::jsonb)`,
      [
        input.userId,
        doc.name,
        `job:${input.jobId}`.slice(0, 64),
        JSON.stringify({
          kb_id: doc.kb_id,
          document_id: input.documentId,
          generation: input.generation,
          char_count: input.charCount,
          chunk_count: input.chunks.length,
          embedding_model_id: input.embeddingModelId,
          embedding_dim: input.embeddingDim,
        }),
      ],
    )
    return 'indexed'
  })
}

async function recordIngestFailure(input: {
  pool: Pool
  job: ClaimedJobRow
  userId: string
  documentId: string
  generation?: number
  documentName?: string
  kbId?: string
  code: string
  message: string
  permanent: boolean
  backoffSeconds?: readonly number[]
  logger?: KbIngestLogger
}): Promise<'retry_scheduled' | 'failed' | 'canceled'> {
  const { pool, job, userId, documentId, code, message, permanent } = input
  return withUserContext(pool, userId, async (client) => {
    const docRes = await client.query<{
      id: string
      name: string
      kb_id: string
      status: string
      generation: number
    }>(
      `SELECT id, name, kb_id, status, generation
       FROM kb_documents
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [documentId, userId],
    )
    const doc = docRes.rows[0]
    if (
      !doc ||
      doc.status !== 'processing' ||
      (input.generation !== undefined && doc.generation !== input.generation)
    ) {
      await client.query(
        `UPDATE async_jobs
         SET status = 'canceled', error_code = 'CANCELED', error_message = $3,
             finished_at = now(), updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'running'`,
        [job.id, userId, failureMessage('CANCELED')],
      )
      return 'canceled'
    }
    const exhausted = permanent || job.attempt >= job.max_attempts
    const safeCode = code.slice(0, 40)
    const safeMessage = message.slice(0, 300)
    if (!exhausted) {
      const delay = kbRetryDelaySeconds(job.attempt, input.backoffSeconds)
      await client.query(
        `UPDATE async_jobs
         SET status = 'queued', progress = 5,
             run_after = now() + make_interval(secs => $3),
             error_code = $4, error_message = $5, updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'running'`,
        [job.id, userId, delay, safeCode, safeMessage],
      )
      await client.query(
        `UPDATE kb_documents SET updated_at = now() WHERE id = $1 AND user_id = $2`,
        [doc.id, userId],
      )
      input.logger?.warn(
        {
          job_id: job.id,
          document_id: doc.id,
          attempt: job.attempt,
          retry_in_seconds: delay,
          error_code: safeCode,
        },
        'kb ingest failed; retry scheduled',
      )
      return 'retry_scheduled'
    }
    await client.query(
      `UPDATE async_jobs
       SET status = 'failed', error_code = $3, error_message = $4,
           finished_at = now(), updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'running'`,
      [job.id, userId, safeCode, safeMessage],
    )
    await client.query(
      `UPDATE kb_documents
       SET status = 'failed', error_code = $3, error_message = $4,
           chunk_count = 0, updated_at = now()
       WHERE id = $1 AND user_id = $2`,
      [doc.id, userId, safeCode, safeMessage],
    )
    await client.query('DELETE FROM kb_document_staging WHERE document_id = $1 AND user_id = $2', [
      doc.id,
      userId,
    ])
    await client.query('DELETE FROM kb_chunks WHERE document_id = $1 AND user_id = $2', [
      doc.id,
      userId,
    ])
    await client.query(
      `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
       VALUES ($1, '知识库与资源', 'kb.document.ingest_failed', $2, 'failed', $3, $4::jsonb)`,
      [
        userId,
        doc.name,
        `job:${job.id}`.slice(0, 64),
        JSON.stringify({
          kb_id: doc.kb_id,
          document_id: doc.id,
          error_code: safeCode,
          attempt: job.attempt,
          generation: doc.generation,
        }),
      ],
    )
    return 'failed'
  })
}

export async function processKbIngestJob(input: {
  pool: Pool
  sweepPool?: Pool
  ddlPool?: Pool
  storage: ObjectStorage
  redis: Redis
  jobId: string
  userId: string
  logger?: KbIngestLogger
  timeoutMs?: number
  memoryMb?: number
  retryBackoffSeconds?: readonly number[]
  childPath?: string
  kmsConfig?: KmsConfig
  embedTexts?: EmbedTextsFn
  embedBatchSize?: number
  embedTimeoutMs?: number
  embedRetryDelaysMs?: readonly number[]
}): Promise<KbIngestProcessResult> {
  const { pool, storage, redis, jobId, userId, logger } = input
  const timeoutMs = input.timeoutMs ?? DEFAULT_PARSE_TIMEOUT_MS
  const memoryMb = input.memoryMb ?? DEFAULT_PARSE_MEMORY_MB
  const queued = await findQueuedDocumentId({ pool, jobId, userId })
  if (!queued.queued) return { processed: false, jobId, reason: 'not_due_or_claimed' }
  const lock = queued.documentId
    ? await acquireDocumentLock(redis, queued.documentId)
    : { release: async () => undefined }
  if (!lock) return { processed: false, jobId, reason: 'skipped_lock' }
  let tempDir: string | undefined
  let claimed: { job: ClaimedJobRow; doc: DocumentRow | null } | null = null
  try {
    claimed = await claimKbJob({ pool, jobId, userId })
    if (!claimed) return { processed: false, jobId, reason: 'not_due_or_claimed' }
    const { job, doc } = claimed
    const documentId = job.payload.document_id
    if (!doc || !isUuid(documentId)) {
      await markJobCanceled({ pool, userId, jobId: job.id })
      return { processed: false, jobId, reason: 'canceled', errorCode: 'CANCELED' }
    }
    if (!['pending', 'processing'].includes(doc.status)) {
      await markJobCanceled({ pool, userId, jobId: job.id, documentId: doc.id })
      return {
        processed: false,
        jobId,
        documentId: doc.id,
        reason: 'canceled',
        errorCode: 'CANCELED',
      }
    }
    const kbId = typeof job.payload.kb_id === 'string' ? job.payload.kb_id : doc.kb_id
    let extension: string
    let parsed: ParsedOutput
    if (!doc.file_id && (doc.source_type === 'blank' || doc.source_type === 'website')) {
      const staged = await withUserContext(pool, userId, async (client) => {
        const res = await client.query<{ extracted_text: string }>(
          `SELECT extracted_text FROM kb_document_staging
           WHERE document_id = $1 AND user_id = $2 AND generation = $3`,
          [doc.id, userId, doc.generation],
        )
        return res.rows[0] ?? null
      })
      if (!staged || staged.extracted_text.trim().length === 0) {
        throw new IngestFailure(
          'PARSE_EMPTY_TEXT',
          doc.source_type === 'website' ? '网站正文内容为空' : '空白文档内容为空',
          true,
        )
      }
      extension = 'txt'
      parsed = {
        text: staged.extracted_text,
        metadata: {
          parser: doc.source_type === 'website' ? 'website' : 'blank',
          parser_version: '1.0.0',
        },
      }
      await updateProgress({ pool, userId, jobId: job.id, documentId: doc.id, progress: 30 })
    } else {
      if (!doc.file_id) {
        throw new IngestFailure('STORAGE_ERROR', '文档缺少原始文件，无法解析', true)
      }
      const file = await withUserContext(pool, userId, async (client) => {
        const res = await client.query<FileRow>(
          `SELECT id, object_key, original_name, ext, size_bytes, status, purpose
           FROM files
           WHERE id = $1 AND user_id = $2`,
          [doc.file_id, userId],
        )
        return res.rows[0] ?? null
      })
      if (!file || file.status !== 'ready' || file.purpose !== 'kb_document') {
        throw new IngestFailure('STORAGE_ERROR', '原始文件不存在或已失效', true)
      }
      extension = (file.ext || extensionFromFileName(file.original_name))
        .replace(/^\./, '')
        .toLowerCase()
      if (!isSupportedKbExtension(extension) && !isImageKbExtension(extension)) {
        throw new IngestFailure('UNSUPPORTED_FILE_TYPE', undefined, true)
      }
      tempDir = await mkdtemp(path.join(tmpdir(), 'agentstudio-kb-parse-'))
      const inputPath = path.join(tempDir, `source.${extension}`)
      const outputPath = path.join(tempDir, 'parsed.json')
      try {
        await storage.downloadToFile(file.object_key, inputPath)
      } catch {
        throw new IngestFailure('STORAGE_ERROR', '文件读取失败，请稍后重试', false)
      }
      await updateProgress({ pool, userId, jobId: job.id, documentId: doc.id, progress: 20 })
      if (isImageKbExtension(extension)) {
        parsed = await captionImageDocument({
          pool,
          userId,
          kbId,
          documentId: doc.id,
          jobId: job.id,
          inputPath,
          extension,
          kmsConfig: input.kmsConfig,
          logger,
        })
      } else {
        const childPath =
          input.childPath ?? fileURLToPath(new URL('./kb_parse_child.js', import.meta.url))
        parsed = await runParseChild({
          childPath,
          inputPath,
          outputPath,
          extension,
          workDir: tempDir,
          timeoutMs,
          memoryMb,
        })
        await updateProgress({ pool, userId, jobId: job.id, documentId: doc.id, progress: 30 })
      }
    }
    const charCount = parsed.text.length
    const parserName =
      typeof parsed.metadata.parser === 'string' ? parsed.metadata.parser : 'agentstudio-kb-parser'
    const parserVersion =
      typeof parsed.metadata.parser_version === 'string' ? parsed.metadata.parser_version : '1.0.0'
    const indexConfig = await withUserContext(pool, userId, async (client) => {
      const res = await client.query<{
        embedding_model_id: string
        agent_model_id: string | null
        vlm_model_id: string | null
        chunk_mode: KbChunkMode
        chunk_size: number | null
        chunk_overlap: number | null
        source_type: string
      }>(
        `SELECT kb.embedding_model_id, kb.agent_model_id, kb.vlm_model_id,
                d.chunk_mode::text AS chunk_mode,
                d.chunk_size, d.chunk_overlap, d.source_type::text AS source_type
         FROM kb_documents d
         JOIN knowledge_bases kb ON kb.id = d.kb_id AND kb.user_id = d.user_id
         WHERE d.id = $1 AND d.user_id = $2 AND d.generation = $3`,
        [doc.id, userId, doc.generation],
      )
      return res.rows[0] ?? null
    })
    if (!indexConfig) {
      await markJobCanceled({ pool, userId, jobId: job.id, documentId: doc.id })
      return {
        processed: false,
        jobId: job.id,
        documentId: doc.id,
        reason: 'canceled',
        errorCode: 'CANCELED',
      }
    }
    // qa 模式降级到普通分块时，把生效模式写回文档元数据（FastGPT 用 chunkMode 记录实际模式）。
    let qaDegradeReason: string | null = null
    let chunks: KbChunkDraft[] = await (async (): Promise<KbChunkDraft[]> => {
      if (indexConfig.source_type === 'csv_import') {
        return extension === 'xlsx' ? chunkXlsxQaRows(parsed.text) : chunkCsvQaRows(parsed.text)
      }
      if (indexConfig.chunk_mode !== 'qa') {
        return chunkDocument(parsed.text, {
          mode: indexConfig.chunk_mode,
          chunkSize: indexConfig.chunk_size,
          chunkOverlap: indexConfig.chunk_overlap,
          extension,
          metadata: parsed.metadata,
        })
      }
      // qa mode outside CSV templates: split into model-sized slices, then let the file-processing
      // model extract question/answer pairs per slice. Slice size follows FastGPT
      // `getLLMMaxChunkSize` = max(model context window, 4000). Each slice degrades on its own
      // (FastGPT generateDatasetQa behaviour), so one bad slice never fails the document.
      const autoChunks = (): KbChunkDraft[] =>
        chunkDocument(parsed.text, {
          mode: 'auto',
          extension,
          metadata: parsed.metadata,
        })
      const degraded = (reason: string): KbChunkDraft[] => {
        qaDegradeReason = reason
        return autoChunks().map((chunk) => ({
          content: chunk.content,
          token_count: chunk.token_count,
          metadata: { ...chunk.metadata, qa_degraded: true, qa_degrade_reason: reason },
        }))
      }
      if (!indexConfig.agent_model_id) return degraded('QA_MODEL_NOT_CONFIGURED')
      let connection: Awaited<ReturnType<typeof loadChatModelConnection>>
      try {
        connection = await loadChatModelConnection({
          pool,
          userId,
          modelId: indexConfig.agent_model_id,
          kmsConfig: resolveKmsConfig(input.kmsConfig),
        })
      } catch (err) {
        logger?.warn(
          { job_id: job.id, document_id: doc.id, error: errorName(err) },
          'qa model unavailable, degraded to plain chunks',
        )
        return degraded('QA_MODEL_UNAVAILABLE')
      }
      // 索引尺寸还受嵌入模型单条上限约束（FastGPT qa 模式 indexSize 取嵌入 maxToken）。
      // `estimateTokens` 里 CJK 按 1 字符≈1 token，故这里直接把 maxTokens 当字符预算，绝不超限。
      const embeddingMaxTokens = await withUserContext(pool, userId, async (client) => {
        const res = await client.query<{ capabilities: unknown }>(
          `SELECT capabilities FROM models WHERE id = $1 AND user_id = $2`,
          [indexConfig.embedding_model_id, userId],
        )
        return res.rows[0] ? readMaxTokens(res.rows[0].capabilities) : null
      }).catch(() => null)
      const charBudget = embeddingMaxTokens ?? Number.POSITIVE_INFINITY
      const sliceChars = Math.max(
        200,
        Math.min(
          MAX_CHUNK_CHARS,
          Math.max(connection.contextWindowTokens ?? 0, QA_SLICE_CHARS),
          charBudget,
        ),
      )
      const sliceChunks = chunkDocument(parsed.text, {
        mode: 'custom',
        chunkSize: sliceChars,
        chunkOverlap: 0,
        extension,
        metadata: parsed.metadata,
      })
      const slices = (sliceChunks.length > 0 ? sliceChunks : autoChunks()).map(
        (chunk) => chunk.content,
      )
      if (slices.length === 0) return []
      try {
        const extracted = await extractQaChunks({
          connection,
          slices,
        })
        await recordQaExtractionUsage({
          pool,
          userId,
          connection,
          requestId: job.id,
          inputTokens: extracted.inputTokens,
          outputTokens: extracted.outputTokens,
          usageEstimated: extracted.usageEstimated,
        }).catch(() => undefined)
        if (extracted.chunks.length > 0) return extracted.chunks
      } catch (err) {
        logger?.warn(
          { job_id: job.id, document_id: doc.id, error: errorName(err) },
          'qa extraction unavailable, degraded to plain chunks',
        )
      }
      return degraded('QA_MODEL_UNAVAILABLE')
    })()
    if (chunks.length === 0) {
      if (indexConfig.source_type === 'csv_import') {
        throw new IngestFailure('CSV_TEMPLATE_INVALID', undefined, true)
      }
      throw new IngestFailure('PARSE_EMPTY_TEXT', undefined, true)
    }
    await updateProgress({ pool, userId, jobId: job.id, documentId: doc.id, progress: 40 })
    // 「增强索引」：auto 模式用文本理解模型给每块生成一行摘要，摘要并入检索文本；失败只丢摘要。
    if (
      indexConfig.chunk_mode === 'auto' &&
      indexConfig.source_type !== 'csv_import' &&
      indexConfig.agent_model_id &&
      chunks.length > 0
    ) {
      try {
        const summaryConnection = await loadChatModelConnection({
          pool,
          userId,
          modelId: indexConfig.agent_model_id,
          kmsConfig: resolveKmsConfig(input.kmsConfig),
        })
        const summarized = await summarizeChunks({
          connection: summaryConnection,
          texts: chunks.map((chunk) => chunk.content),
        })
        if (summarized.summaries.some((summary) => summary)) {
          chunks = chunks.map((chunk, index) => {
            const summary = summarized.summaries[index]
            if (!summary) return chunk
            const content = `${chunk.content}\n\n【摘要】${summary}`
            return {
              content,
              token_count: estimateTokens(content),
              metadata: { ...chunk.metadata, summary },
            }
          })
        }
        await recordQaExtractionUsage({
          pool,
          userId,
          connection: summaryConnection,
          requestId: job.id,
          inputTokens: summarized.inputTokens,
          outputTokens: summarized.outputTokens,
          usageEstimated: summarized.usageEstimated,
        }).catch(() => undefined)
      } catch (err) {
        logger?.warn(
          { job_id: job.id, document_id: doc.id, error: errorName(err) },
          'chunk summary unavailable, indexing without summaries',
        )
      }
    }

    // 「将标题加入索引」：文档名并入首块内容，检索可命中标题；CSV 导入沿用表头语义不并入。
    const titleInIndex = indexConfig.source_type !== 'csv_import'
    if (titleInIndex) {
      chunks = applyDocumentTitle(chunks, doc.name)
    }
    // 「PDF增强解析」：有文本层的页走文本层；文本层几乎为空的扫描页交给图片理解模型转写，
    // 转写块标 source='vlm_caption' 入索引，此时解析方式记为 vlm。
    let pdfParseMode: 'text' | 'vlm' = 'text'
    if (indexConfig.vlm_model_id && parsed.pages && parsed.pages.length > 0) {
      try {
        const visionConnection = await loadVisionModelConnection({
          pool,
          userId,
          modelId: indexConfig.vlm_model_id,
          kmsConfig: resolveKmsConfig(input.kmsConfig),
        })
        const pageImages: Array<{ page: number; png: Buffer }> = []
        for (const page of parsed.pages) {
          const png = await readFile(page.file).catch(() => null)
          if (png) pageImages.push({ page: page.page, png })
        }
        const captioned = await captionDocumentPages({
          connection: visionConnection,
          pages: pageImages,
        })
        await recordQaExtractionUsage({
          pool,
          userId,
          connection: visionConnection,
          requestId: job.id,
          inputTokens: captioned.inputTokens,
          outputTokens: captioned.outputTokens,
          usageEstimated: captioned.usageEstimated,
        }).catch(() => undefined)
        if (captioned.captions.length > 0) {
          chunks = [
            ...chunks,
            ...captioned.captions.map((caption) => {
              const content = `【第 ${caption.page} 页图片】\n${caption.text}`
              return {
                content,
                token_count: estimateTokens(content),
                metadata: { source: 'vlm_caption', page: caption.page },
              }
            }),
          ]
          pdfParseMode = 'vlm'
        }
        if (captioned.failedPages.length > 0) {
          logger?.warn(
            {
              job_id: job.id,
              document_id: doc.id,
              pages: captioned.failedPages,
              code: captioned.errorCode,
            },
            'vision caption partially failed',
          )
        }
      } catch (err) {
        logger?.warn(
          { job_id: job.id, document_id: doc.id, error: errorName(err) },
          'vision caption unavailable, kept text layer only',
        )
      }
    }
    const kmsConfig = resolveKmsConfig(input.kmsConfig)
    const connection = await loadEmbeddingModelConnection({
      pool,
      userId,
      modelId: indexConfig.embedding_model_id,
      kmsConfig,
    })
    const embeddings = await embedTextsWithUsage({
      pool,
      userId,
      connection,
      texts: chunks.map((chunk) => chunk.content),
      source: 'kb_ingest_embedding',
      requestId: job.id,
      ...(input.embedBatchSize !== undefined ? { batchSize: input.embedBatchSize } : {}),
      maxBatchSize: connection.maxBatchSize,
      maxBatchTokens: connection.maxBatchTokens,
      ...(input.embedTimeoutMs !== undefined ? { timeoutMs: input.embedTimeoutMs } : {}),
      ...(input.embedTexts ? { embedTexts: input.embedTexts } : {}),
      ...(input.embedRetryDelaysMs !== undefined
        ? { retryDelaysMs: input.embedRetryDelaysMs }
        : {}),
      ...(logger ? { logger } : {}),
      onBatchComplete: async (completed, total) => {
        const progress = 40 + Math.floor((45 * completed) / Math.max(1, total))
        await updateProgress({
          pool,
          userId,
          jobId: job.id,
          documentId: doc.id,
          progress: Math.min(85, progress),
        })
      },
    })
    await updateProgress({ pool, userId, jobId: job.id, documentId: doc.id, progress: 90 })
    const parsedMeta = qaDegradeReason
      ? {
          ...parsed.metadata,
          chunk_mode_effective: 'auto',
          qa_degrade_reason: qaDegradeReason,
        }
      : parsed.metadata
    const outcome = await finalizeIndexed({
      pool,
      userId,
      documentId: doc.id,
      kbId,
      jobId: job.id,
      generation: doc.generation,
      parsed: { ...parsed, metadata: parsedMeta },
      chunks,
      embeddings,
      embeddingModelId: connection.modelId,
      embeddingDim: connection.embeddingDim,
      charCount,
      pdfParseMode,
      titleInIndex,
      parser: parserName,
      parserVersion,
      logger,
    })
    if (outcome === 'canceled') {
      return {
        processed: false,
        jobId: job.id,
        documentId: doc.id,
        reason: 'canceled',
        errorCode: 'CANCELED',
      }
    }
    await ensureKbChunkEmbeddingIndex(
      input.ddlPool ?? input.sweepPool ?? pool,
      connection.embeddingDim,
    ).catch((err: unknown) => {
      logger?.warn(
        {
          job_id: job.id,
          embedding_dim: connection.embeddingDim,
          ...embeddingIndexErrorFields(err),
        },
        'failed to ensure kb chunk vector index',
      )
    })
    logger?.info(
      {
        job_id: job.id,
        document_id: doc.id,
        char_count: charCount,
        chunk_count: chunks.length,
        embedding_model_id: connection.modelId,
        embedding_dim: connection.embeddingDim,
        attempt: job.attempt,
      },
      'kb ingest completed',
    )
    return { processed: true, jobId: job.id, documentId: doc.id, status: 'indexed' }
  } catch (err) {
    let code = 'STORAGE_ERROR'
    let message = failureMessage('STORAGE_ERROR')
    let permanent = false
    if (err instanceof IngestFailure) {
      code = normalizeErrorCode(err.code)
      message = err.message || failureMessage(code)
      permanent = err.permanent || !kbDocumentErrorRetryable(code)
    } else if (err instanceof KbEmbeddingError) {
      code = normalizeErrorCode(err.code)
      message = err.message || failureMessage(code)
      permanent = err.options.permanent ?? false
    } else if (err instanceof KbParseError) {
      code = normalizeErrorCode(err.code)
      message = err.message || failureMessage(code)
      permanent = !kbDocumentErrorRetryable(code)
    } else {
      logger?.error({ job_id: jobId, error: errorName(err) }, 'unexpected kb ingest error')
    }
    if (!claimed) return { processed: false, jobId, reason: 'failed', errorCode: code }
    const { job, doc } = claimed
    const documentId =
      doc?.id ?? (isUuid(job.payload.document_id) ? job.payload.document_id : undefined)
    if (!documentId) {
      await markJobCanceled({ pool, userId, jobId: job.id })
      return { processed: false, jobId: job.id, reason: 'canceled', errorCode: 'CANCELED' }
    }
    const outcome = await recordIngestFailure({
      pool,
      job,
      userId,
      documentId,
      generation: doc?.generation,
      documentName: doc?.name,
      kbId: doc?.kb_id,
      code,
      message,
      permanent,
      backoffSeconds: input.retryBackoffSeconds,
      logger,
    }).catch((failureErr: unknown) => {
      logger?.error(
        { job_id: job.id, document_id: documentId, error: errorName(failureErr) },
        'failed to record kb ingest failure',
      )
      return 'failed' as const
    })
    return {
      processed: false,
      jobId: job.id,
      documentId,
      reason: outcome,
      ...(outcome === 'canceled' ? {} : { errorCode: code }),
    }
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    await lock.release()
  }
}

export async function runKbIngestSweep(input: {
  sweepPool: Pool
  queue: Queue<KbIngestQueueData>
  logger?: KbIngestLogger
  staleRunningSeconds?: number
}): Promise<{ recovered: number; published: number; enqueued: number }> {
  const staleSeconds = input.staleRunningSeconds ?? DEFAULT_STALE_RUNNING_SECONDS
  const stale = await input.sweepPool.query<{
    id: string
    user_id: string
    payload: Record<string, unknown>
    attempt: number
    max_attempts: number
  }>(
    `SELECT id, user_id, payload, attempt, max_attempts
     FROM async_jobs
     WHERE type = 'kb_ingest' AND status = 'running'
       AND started_at < now() - make_interval(secs => $1)
     ORDER BY started_at ASC
     LIMIT 50`,
    [staleSeconds],
  )
  let recovered = 0
  for (const job of stale.rows) {
    const documentId = isUuid(job.payload.document_id) ? job.payload.document_id : null
    if (job.attempt >= job.max_attempts) {
      await input.sweepPool.query(
        `UPDATE async_jobs
         SET status = 'failed', error_code = 'INGEST_TIMEOUT', error_message = $3,
             finished_at = now(), updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'running'`,
        [job.id, job.user_id, failureMessage('INGEST_TIMEOUT')],
      )
      if (documentId) {
        await input.sweepPool.query(
          `UPDATE kb_documents
           SET status = 'failed', error_code = 'INGEST_TIMEOUT', error_message = $3,
               chunk_count = 0, updated_at = now()
           WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'processing')`,
          [documentId, job.user_id, failureMessage('INGEST_TIMEOUT')],
        )
        await input.sweepPool.query(
          'DELETE FROM kb_document_staging WHERE document_id = $1 AND user_id = $2',
          [documentId, job.user_id],
        )
        await input.sweepPool.query(
          'DELETE FROM kb_chunks WHERE document_id = $1 AND user_id = $2',
          [documentId, job.user_id],
        )
      }
    } else {
      await input.sweepPool.query(
        `UPDATE async_jobs
         SET status = 'queued', progress = 5, run_after = now(),
             error_code = 'INGEST_TIMEOUT', error_message = $3, updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'running'`,
        [job.id, job.user_id, failureMessage('INGEST_TIMEOUT')],
      )
    }
    recovered += 1
    input.logger?.warn({ job_id: job.id, attempt: job.attempt }, 'recovered stale kb ingest job')
  }

  let published = 0
  let enqueued = 0
  const enqueuedJobIds = new Set<string>()
  const outboxRows = await input.sweepPool.query<{
    id: string
    job_id: string | null
    user_id: string | null
    job_status: string | null
    payload: Record<string, unknown>
    attempt: number | null
    outbox_attempt: number
  }>(
    `SELECT o.id, o.payload, o.attempt AS outbox_attempt,
            j.id AS job_id, j.user_id, j.status AS job_status, j.attempt
     FROM outbox o
     LEFT JOIN async_jobs j ON j.id::text = o.payload->>'job_id'
     WHERE o.event_type = 'kb.document.ingest'
       AND o.status = 'pending' AND o.available_at <= now()
     ORDER BY o.id ASC
     LIMIT 100`,
  )
  for (const event of outboxRows.rows) {
    try {
      if (event.job_id && event.user_id && event.job_status === 'queued' && isUuid(event.job_id)) {
        const documentId = isUuid(event.payload.document_id) ? event.payload.document_id : ''
        await input.queue.add(
          'kb_ingest',
          {
            jobId: event.job_id,
            userId: event.user_id,
            documentId,
            attempt: event.attempt ?? 0,
          },
          {
            jobId: kbIngestQueueJobId(event.job_id, event.attempt ?? 0),
            removeOnComplete: true,
            removeOnFail: 100,
          },
        )
        enqueuedJobIds.add(event.job_id)
        enqueued += 1
      }
      await input.sweepPool.query(
        `UPDATE outbox SET status = 'published', published_at = now(), last_error = NULL
         WHERE id = $1 AND status = 'pending'`,
        [event.id],
      )
      published += 1
    } catch (err) {
      const nextAttempt = event.outbox_attempt + 1
      const terminal = nextAttempt >= 5
      await input.sweepPool
        .query(
          `UPDATE outbox
           SET status = $2, attempt = $3,
               available_at = now() + make_interval(secs => $4),
               last_error = $5
           WHERE id = $1 AND status = 'pending'`,
          [
            event.id,
            terminal ? 'failed' : 'pending',
            nextAttempt,
            Math.min(60, 5 * nextAttempt),
            errorName(err),
          ],
        )
        .catch(() => undefined)
    }
  }

  const due = await input.sweepPool.query<{
    id: string
    user_id: string
    document_id: string | null
    attempt: number
  }>(
    `SELECT id, user_id, payload->>'document_id' AS document_id, attempt
     FROM async_jobs
     WHERE type = 'kb_ingest' AND status = 'queued' AND run_after <= now()
     ORDER BY run_after ASC, id ASC
     LIMIT 100`,
  )
  for (const job of due.rows) {
    if (enqueuedJobIds.has(job.id)) continue
    await input.queue.add(
      'kb_ingest',
      {
        jobId: job.id,
        userId: job.user_id,
        documentId: job.document_id ?? '',
        attempt: job.attempt,
      },
      {
        jobId: kbIngestQueueJobId(job.id, job.attempt),
        removeOnComplete: true,
        removeOnFail: 100,
      },
    )
    enqueued += 1
  }
  if (recovered > 0 || published > 0 || enqueued > 0) {
    input.logger?.info({ recovered, published, enqueued }, 'kb ingest sweep completed')
  }
  return { recovered, published, enqueued }
}

export function createKbIngestRunner(input: {
  pool: Pool
  sweepPool: Pool
  storage: ObjectStorage
  redisUrl: string
  logger?: KbIngestLogger
  timeoutMs?: number
  memoryMb?: number
  concurrency?: number
  retryBackoffSeconds?: readonly number[]
  childPath?: string
  kmsConfig?: KmsConfig
  embedTexts?: EmbedTextsFn
  embeddingTransport?: EmbeddingTransport
  embedBatchSize?: number
  embedTimeoutMs?: number
}) {
  const embedTexts =
    input.embedTexts ??
    createEmbeddingClient({
      ...(input.embeddingTransport ? { transport: input.embeddingTransport } : {}),
      ...(input.embedTimeoutMs !== undefined ? { timeoutMs: input.embedTimeoutMs } : {}),
    })
  const connection = connectionFromUrl(input.redisUrl)
  const queue = new Queue<KbIngestQueueData>(KB_INGEST_QUEUE_NAME, { connection })
  const lockRedis = new Redis(input.redisUrl, {
    maxRetriesPerRequest: 1,
    retryStrategy: (times: number) => Math.min(times * 200, 2000),
  })
  lockRedis.on('error', (err: Error) => {
    input.logger?.warn({ error: err.name }, 'kb ingest lock redis error')
  })
  const concurrency = input.concurrency ?? Math.max(2, Math.min(16, availableParallelism() * 2))
  const worker = new Worker<KbIngestQueueData>(
    KB_INGEST_QUEUE_NAME,
    async (job) => {
      const data = job.data
      if (
        job.name !== 'kb_ingest' ||
        !data ||
        typeof data.jobId !== 'string' ||
        typeof data.userId !== 'string'
      ) {
        throw new Error('invalid kb ingest payload')
      }
      const result = await processKbIngestJob({
        pool: input.pool,
        storage: input.storage,
        redis: lockRedis,
        jobId: data.jobId,
        userId: data.userId,
        logger: input.logger,
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        ...(input.memoryMb !== undefined ? { memoryMb: input.memoryMb } : {}),
        ...(input.retryBackoffSeconds !== undefined
          ? { retryBackoffSeconds: input.retryBackoffSeconds }
          : {}),
        ...(input.childPath !== undefined ? { childPath: input.childPath } : {}),
        ...(input.kmsConfig !== undefined ? { kmsConfig: input.kmsConfig } : {}),
        embedTexts,
        ...(input.embedBatchSize !== undefined ? { embedBatchSize: input.embedBatchSize } : {}),
        ...(input.embedTimeoutMs !== undefined ? { embedTimeoutMs: input.embedTimeoutMs } : {}),
        ddlPool: input.sweepPool,
      })
      if (!result.processed) {
        input.logger?.info(
          {
            job_id: data.jobId,
            reason: result.reason,
            ...(result.errorCode ? { error_code: result.errorCode } : {}),
          },
          'kb ingest job finished without indexing',
        )
      }
      return result
    },
    { connection, concurrency },
  )
  worker.on('error', (err) => {
    input.logger?.error({ error: errorName(err) }, 'kb ingest worker error')
  })
  queue.on('error', (err) => {
    input.logger?.error({ error: errorName(err) }, 'kb ingest queue error')
  })
  return {
    queue,
    worker,
    redis: lockRedis,
    sweep: () =>
      runKbIngestSweep({
        sweepPool: input.sweepPool,
        queue,
        ...(input.logger ? { logger: input.logger } : {}),
      }),
    processJob: (jobId: string, userId: string) =>
      processKbIngestJob({
        pool: input.pool,
        storage: input.storage,
        redis: lockRedis,
        jobId,
        userId,
        ...(input.logger ? { logger: input.logger } : {}),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        ...(input.memoryMb !== undefined ? { memoryMb: input.memoryMb } : {}),
        ...(input.retryBackoffSeconds !== undefined
          ? { retryBackoffSeconds: input.retryBackoffSeconds }
          : {}),
        ...(input.childPath !== undefined ? { childPath: input.childPath } : {}),
        ...(input.kmsConfig !== undefined ? { kmsConfig: input.kmsConfig } : {}),
        embedTexts,
        ...(input.embedBatchSize !== undefined ? { embedBatchSize: input.embedBatchSize } : {}),
        ...(input.embedTimeoutMs !== undefined ? { embedTimeoutMs: input.embedTimeoutMs } : {}),
        ddlPool: input.sweepPool,
      }),
    close: async () => {
      await worker.close().catch(() => undefined)
      await queue.close().catch(() => undefined)
      await lockRedis.quit().catch(() => undefined)
    },
  }
}
