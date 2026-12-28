import { Queue, Worker } from 'bullmq'
import type { Pool, PoolClient } from 'pg'
import { KB_REINDEX_QUEUE_NAME, kbReindexQueueJobId } from '@agentstudio/contracts'
import type { EmbeddingTransport } from '@agentstudio/platform'
import {
  KbEmbeddingError,
  createEmbeddingClient,
  embedTextsWithUsage,
  embeddingIndexErrorFields,
  ensureKbChunkEmbeddingIndex,
  loadEmbeddingModelConnection,
  resolveKmsConfig,
  type EmbedTextsFn,
  type KmsConfig,
} from './kb_embedding.js'
import { chunkDocument, type KbChunkMode } from './kb_chunker.js'
import { insertChunkRows, kbRetryDelaySeconds } from './kb_ingest.js'
import type { KbIngestLogger } from './kb_ingest.js'
import { connectionFromUrl } from './worker.js'

const DEFAULT_STALE_RUNNING_SECONDS = 36 * 60

export interface KbReindexQueueData {
  jobId: string
  userId: string
  kbId: string
  attempt: number
}

export type KbReindexSkipReason = 'not_due_or_claimed' | 'canceled' | 'retry_scheduled' | 'failed'

export type KbReindexProcessResult =
  | { processed: true; jobId: string; kbId: string; documents: number }
  | {
      processed: false
      jobId: string
      kbId?: string
      reason: KbReindexSkipReason
      errorCode?: string
    }

interface ReindexJobRow {
  id: string
  payload: Record<string, unknown>
  attempt: number
  max_attempts: number
}

interface ReindexKbRow {
  id: string
  name: string
  embedding_model_id: string
  status: string
  reindex_job_id: string | null
  reindex_from_model_id: string | null
}

interface CandidateDocumentRow {
  id: string
  name: string
  generation: number
  chunk_mode: KbChunkMode
  chunk_size: number | null
  chunk_overlap: number | null
  chunk_count: number
  extracted_text: string | null
  metadata: Record<string, unknown> | null
  char_count: number | null
}

class ReindexFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly permanent = false,
  ) {
    super(message)
    this.name = 'ReindexFailure'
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

async function claimReindexJob(input: {
  pool: Pool
  jobId: string
  userId: string
}): Promise<
  | { state: 'not_due' }
  | { state: 'canceled'; job: ReindexJobRow; kbId?: string }
  | { state: 'claimed'; job: ReindexJobRow; kb: ReindexKbRow }
> {
  return withUserContext(input.pool, input.userId, async (client) => {
    const claimed = await client.query<ReindexJobRow>(
      `UPDATE async_jobs
       SET status = 'running', attempt = attempt + 1, started_at = now(), progress = 5,
           error_code = NULL, error_message = NULL, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND type = 'kb_reindex'
         AND status = 'queued' AND run_after <= now() AND attempt < max_attempts
       RETURNING id, payload, attempt, max_attempts`,
      [input.jobId, input.userId],
    )
    const job = claimed.rows[0]
    if (!job) return { state: 'not_due' }
    const kbId = job.payload.kb_id
    const modelId = job.payload.embedding_model_id
    if (!isUuid(kbId) || !isUuid(modelId)) {
      await client.query(
        `UPDATE async_jobs
         SET status = 'canceled', error_code = 'CANCELED', error_message = '已取消',
             finished_at = now(), updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'running'`,
        [job.id, input.userId],
      )
      return { state: 'canceled', job }
    }
    const kbRes = await client.query<ReindexKbRow>(
      `SELECT id, name, embedding_model_id, status::text AS status, reindex_job_id,
              reindex_from_model_id
       FROM knowledge_bases
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [kbId, input.userId],
    )
    const kb = kbRes.rows[0]
    if (
      !kb ||
      kb.status !== 'reindexing' ||
      kb.reindex_job_id !== job.id ||
      kb.embedding_model_id !== modelId
    ) {
      await client.query(
        `UPDATE async_jobs
         SET status = 'canceled', error_code = 'CANCELED', error_message = '已取消',
             finished_at = now(), updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'running'`,
        [job.id, input.userId],
      )
      return { state: 'canceled', job, kbId }
    }
    return { state: 'claimed', job, kb }
  })
}

async function isReindexStillActive(input: {
  pool: Pool
  userId: string
  jobId: string
  kbId: string
  modelId: string
}): Promise<boolean> {
  return withUserContext(input.pool, input.userId, async (client) => {
    const res = await client.query<{ job_status: string | null; kb_status: string | null }>(
      `SELECT j.status::text AS job_status, kb.status::text AS kb_status
       FROM async_jobs j
       LEFT JOIN knowledge_bases kb ON kb.id = $3 AND kb.user_id = $2
       WHERE j.id = $1 AND j.user_id = $2`,
      [input.jobId, input.userId, input.kbId],
    )
    const row = res.rows[0]
    if (!row || row.job_status !== 'running' || row.kb_status !== 'reindexing') return false
    const model = await client.query<{ embedding_model_id: string }>(
      `SELECT embedding_model_id FROM knowledge_bases WHERE id = $1 AND user_id = $2`,
      [input.kbId, input.userId],
    )
    return model.rows[0]?.embedding_model_id === input.modelId
  })
}

async function listCandidateDocuments(input: {
  pool: Pool
  userId: string
  kbId: string
  modelId: string
}): Promise<CandidateDocumentRow[]> {
  return withUserContext(input.pool, input.userId, async (client) => {
    const res = await client.query<CandidateDocumentRow>(
      `SELECT d.id, d.name, d.generation, d.chunk_mode::text AS chunk_mode,
              d.chunk_size, d.chunk_overlap, d.chunk_count,
              s.extracted_text, s.metadata, s.char_count
       FROM kb_documents d
       LEFT JOIN kb_document_staging s
         ON s.document_id = d.id AND s.user_id = d.user_id
       WHERE d.kb_id = $1 AND d.user_id = $2 AND d.status = 'indexed'
         AND (
           d.chunk_count = 0
           OR (
             SELECT count(*)
             FROM kb_chunks c
             WHERE c.document_id = d.id AND c.user_id = d.user_id
               AND c.generation = d.generation AND c.embedding_model_id = $3
           ) < d.chunk_count
         )
       ORDER BY d.created_at ASC, d.id ASC`,
      [input.kbId, input.userId, input.modelId],
    )
    return res.rows
  })
}

async function finalizeReindexedDocument(input: {
  pool: Pool
  userId: string
  kbId: string
  jobId: string
  documentId: string
  expectedGeneration: number
  modelId: string
  modelName: string
  embeddingDim: number
  chunks: Array<{ content: string; token_count: number; metadata: Record<string, unknown> }>
  embeddings: number[][]
  parsedText: string
  metadata: Record<string, unknown>
}): Promise<'indexed' | 'canceled' | 'skipped'> {
  return withUserContext(input.pool, input.userId, async (client) => {
    const jobRes = await client.query<{ status: string }>(
      `SELECT status::text AS status FROM async_jobs
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.jobId, input.userId],
    )
    if (jobRes.rows[0]?.status !== 'running') return 'canceled'
    const kbRes = await client.query<{
      id: string
      status: string
      embedding_model_id: string
    }>(
      `SELECT id, status::text AS status, embedding_model_id
       FROM knowledge_bases
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.kbId, input.userId],
    )
    const kb = kbRes.rows[0]
    if (!kb || kb.status !== 'reindexing' || kb.embedding_model_id !== input.modelId) {
      await client.query(
        `UPDATE async_jobs
         SET status = 'canceled', error_code = 'CANCELED', error_message = '已取消',
             finished_at = now(), updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'running'`,
        [input.jobId, input.userId],
      )
      return 'canceled'
    }
    const docRes = await client.query<{
      id: string
      name: string
      status: string
      generation: number
    }>(
      `SELECT id, name, status::text AS status, generation
       FROM kb_documents
       WHERE id = $1 AND user_id = $2 AND kb_id = $3
       FOR UPDATE`,
      [input.documentId, input.userId, input.kbId],
    )
    const doc = docRes.rows[0]
    if (!doc || doc.status !== 'indexed' || doc.generation !== input.expectedGeneration) {
      return 'skipped'
    }
    const oldModel = await client.query<{ embedding_model_id: string | null }>(
      `SELECT embedding_model_id FROM kb_chunks
       WHERE document_id = $1 AND user_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [doc.id, input.userId],
    )
    const newGeneration = doc.generation + 1
    await client.query('DELETE FROM kb_chunks WHERE document_id = $1 AND user_id = $2', [
      doc.id,
      input.userId,
    ])
    await insertChunkRows({
      client,
      userId: input.userId,
      kbId: input.kbId,
      documentId: doc.id,
      generation: newGeneration,
      chunks: input.chunks,
      embeddings: input.embeddings,
      embeddingModelId: input.modelId,
      embeddingDim: input.embeddingDim,
    })
    await client.query(
      `UPDATE kb_documents
       SET generation = $3, chunk_count = $4, char_count = $5,
           error_code = NULL, error_message = NULL, updated_at = now()
       WHERE id = $1 AND user_id = $2`,
      [doc.id, input.userId, newGeneration, input.chunks.length, input.parsedText.length],
    )
    await client.query(
      `UPDATE kb_document_staging
       SET generation = $3, char_count = $4, updated_at = now()
       WHERE document_id = $1 AND user_id = $2`,
      [doc.id, input.userId, newGeneration, input.parsedText.length],
    )
    await client.query(
      `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
       VALUES ($1, '知识库与资源', 'kb.document.reindexed', $2, 'success', $3, $4::jsonb)`,
      [
        input.userId,
        doc.name,
        `job:${input.jobId}`.slice(0, 64),
        JSON.stringify({
          kb_id: input.kbId,
          document_id: doc.id,
          old_model_id: oldModel.rows[0]?.embedding_model_id ?? null,
          new_model_id: input.modelId,
          old_generation: doc.generation,
          new_generation: newGeneration,
          chunk_count: input.chunks.length,
          embedding_dim: input.embeddingDim,
        }),
      ],
    )
    return 'indexed'
  })
}

async function countPendingDocuments(input: {
  pool: Pool
  userId: string
  kbId: string
  modelId: string
}): Promise<number> {
  return withUserContext(input.pool, input.userId, async (client) => {
    const res = await client.query<{ pending: number }>(
      `SELECT count(*)::int AS pending
       FROM kb_documents d
       WHERE d.kb_id = $1 AND d.user_id = $2 AND d.status = 'indexed'
         AND (
           d.chunk_count = 0
           OR (
             SELECT count(*)
             FROM kb_chunks c
             WHERE c.document_id = d.id AND c.user_id = d.user_id
               AND c.generation = d.generation AND c.embedding_model_id = $3
           ) < d.chunk_count
         )`,
      [input.kbId, input.userId, input.modelId],
    )
    return res.rows[0]?.pending ?? 0
  })
}

async function finalizeReindex(input: {
  pool: Pool
  userId: string
  jobId: string
  kbId: string
  modelId: string
  embeddingDim: number
  documentsReindexed: number
}): Promise<'ready' | 'canceled'> {
  return withUserContext(input.pool, input.userId, async (client) => {
    const jobRes = await client.query<{ status: string }>(
      `SELECT status::text AS status FROM async_jobs
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.jobId, input.userId],
    )
    if (jobRes.rows[0]?.status !== 'running') return 'canceled'
    const kbRes = await client.query<ReindexKbRow>(
      `SELECT id, name, embedding_model_id, status::text AS status, reindex_job_id,
              reindex_from_model_id
       FROM knowledge_bases
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [input.kbId, input.userId],
    )
    const kb = kbRes.rows[0]
    if (
      !kb ||
      kb.status !== 'reindexing' ||
      kb.embedding_model_id !== input.modelId ||
      kb.reindex_job_id !== input.jobId
    ) {
      await client.query(
        `UPDATE async_jobs
         SET status = 'canceled', error_code = 'CANCELED', error_message = '已取消',
             finished_at = now(), updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'running'`,
        [input.jobId, input.userId],
      )
      return 'canceled'
    }
    await client.query(
      `UPDATE knowledge_bases
       SET status = 'ready', reindex_from_model_id = NULL, reindex_job_id = NULL, updated_at = now()
       WHERE id = $1 AND user_id = $2`,
      [input.kbId, input.userId],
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
          kb_id: input.kbId,
          embedding_model_id: input.modelId,
          embedding_dim: input.embeddingDim,
          documents_reindexed: input.documentsReindexed,
        }),
      ],
    )
    await client.query(
      `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
       VALUES ($1, '知识库与资源', 'kb.reindex', $2, 'success', $3, $4::jsonb)`,
      [
        input.userId,
        kb.name,
        `job:${input.jobId}`.slice(0, 64),
        JSON.stringify({
          kb_id: input.kbId,
          old_model_id: kb.reindex_from_model_id,
          new_model_id: input.modelId,
          documents_reindexed: input.documentsReindexed,
          embedding_dim: input.embeddingDim,
        }),
      ],
    )
    return 'ready'
  })
}

async function recordReindexFailure(input: {
  pool: Pool
  userId: string
  job: ReindexJobRow
  kbId: string
  code: string
  message: string
  permanent: boolean
  backoffSeconds?: readonly number[]
  logger?: KbIngestLogger
}): Promise<'retry_scheduled' | 'failed' | 'canceled'> {
  const { pool, userId, job, kbId } = input
  return withUserContext(pool, userId, async (client) => {
    const jobRes = await client.query<{ status: string }>(
      `SELECT status::text AS status FROM async_jobs
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [job.id, userId],
    )
    if (!jobRes.rows[0]) return 'canceled'
    if (jobRes.rows[0].status !== 'running') return 'canceled'
    const kbRes = await client.query<{ name: string }>(
      `SELECT name FROM knowledge_bases WHERE id = $1 AND user_id = $2`,
      [kbId, userId],
    )
    const kb = kbRes.rows[0]
    if (!kb) {
      await client.query(
        `UPDATE async_jobs
         SET status = 'canceled', error_code = 'CANCELED', error_message = '已取消',
             finished_at = now(), updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [job.id, userId],
      )
      return 'canceled'
    }
    const exhausted = input.permanent || job.attempt >= job.max_attempts
    const safeCode = input.code.slice(0, 40)
    const safeMessage = input.message.slice(0, 300)
    if (!exhausted) {
      const delay = kbRetryDelaySeconds(job.attempt, input.backoffSeconds)
      await client.query(
        `UPDATE async_jobs
         SET status = 'queued', run_after = now() + make_interval(secs => $3),
             error_code = $4, error_message = $5, updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'running'`,
        [job.id, userId, delay, safeCode, safeMessage],
      )
      await client.query(
        `UPDATE knowledge_bases SET updated_at = now() WHERE id = $1 AND user_id = $2`,
        [kbId, userId],
      )
      input.logger?.warn(
        {
          job_id: job.id,
          kb_id: kbId,
          attempt: job.attempt,
          retry_in_seconds: delay,
          error_code: safeCode,
        },
        'kb reindex failed; retry scheduled',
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
      `UPDATE knowledge_bases SET updated_at = now() WHERE id = $1 AND user_id = $2`,
      [kbId, userId],
    )
    await client.query(
      `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
       VALUES ($1, '知识库与资源', 'kb.reindex.failed', $2, 'failed', $3, $4::jsonb)`,
      [
        userId,
        kb.name,
        `job:${job.id}`.slice(0, 64),
        JSON.stringify({
          kb_id: kbId,
          error_code: safeCode,
          attempt: job.attempt,
        }),
      ],
    )
    return 'failed'
  })
}

export async function processKbReindexJob(input: {
  pool: Pool
  ddlPool?: Pool
  jobId: string
  userId: string
  logger?: KbIngestLogger
  kmsConfig?: KmsConfig
  embedTexts?: EmbedTextsFn
  embedBatchSize?: number
  embedTimeoutMs?: number
  embedRetryDelaysMs?: readonly number[]
  retryBackoffSeconds?: readonly number[]
}): Promise<KbReindexProcessResult> {
  const { pool, jobId, userId, logger } = input
  const claim = await claimReindexJob({ pool, jobId, userId })
  if (claim.state === 'not_due') return { processed: false, jobId, reason: 'not_due_or_claimed' }
  if (claim.state === 'canceled') {
    return {
      processed: false,
      jobId,
      ...(claim.kbId ? { kbId: claim.kbId } : {}),
      reason: 'canceled',
      errorCode: 'CANCELED',
    }
  }
  const { job, kb } = claim
  try {
    const kmsConfig = resolveKmsConfig(input.kmsConfig)
    const connection = await loadEmbeddingModelConnection({
      pool,
      userId,
      modelId: kb.embedding_model_id,
      kmsConfig,
    })
    const candidates = await listCandidateDocuments({
      pool,
      userId,
      kbId: kb.id,
      modelId: connection.modelId,
    })
    let documentsReindexed = 0
    for (let index = 0; index < candidates.length; index += 1) {
      const doc = candidates[index]!
      if (
        !(await isReindexStillActive({
          pool,
          userId,
          jobId: job.id,
          kbId: kb.id,
          modelId: connection.modelId,
        }))
      ) {
        return {
          processed: false,
          jobId: job.id,
          kbId: kb.id,
          reason: 'canceled',
          errorCode: 'CANCELED',
        }
      }
      if (doc.extracted_text === null || doc.extracted_text.trim().length === 0) {
        throw new ReindexFailure('STORAGE_ERROR', '缺少解析暂存文本，无法重建索引', true)
      }
      const chunks = chunkDocument(doc.extracted_text, {
        mode: doc.chunk_mode,
        chunkSize: doc.chunk_size,
        chunkOverlap: doc.chunk_overlap,
        metadata: doc.metadata ?? {},
      })
      if (chunks.length === 0) {
        throw new ReindexFailure('PARSE_EMPTY_TEXT', '未读取到可用文本，无法重建索引', true)
      }
      const embeddings = await embedTextsWithUsage({
        pool,
        userId,
        connection,
        texts: chunks.map((chunk) => chunk.content),
        source: 'kb_ingest_embedding',
        requestId: `reindex:${job.id}`,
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
          const docFraction = total > 0 ? completed / total : 1
          const overall = (index + docFraction) / Math.max(1, candidates.length)
          const progress = Math.min(90, 10 + Math.floor(80 * overall))
          await withUserContext(pool, userId, async (client) => {
            await client.query(
              `UPDATE async_jobs SET progress = $3, updated_at = now()
               WHERE id = $1 AND user_id = $2 AND type = 'kb_reindex' AND status = 'running'`,
              [job.id, userId, progress],
            )
          })
        },
      })
      const outcome = await finalizeReindexedDocument({
        pool,
        userId,
        kbId: kb.id,
        jobId: job.id,
        documentId: doc.id,
        expectedGeneration: doc.generation,
        modelId: connection.modelId,
        modelName: connection.modelName,
        embeddingDim: connection.embeddingDim,
        chunks,
        embeddings,
        parsedText: doc.extracted_text,
        metadata: doc.metadata ?? {},
      })
      if (outcome === 'canceled') {
        return {
          processed: false,
          jobId: job.id,
          kbId: kb.id,
          reason: 'canceled',
          errorCode: 'CANCELED',
        }
      }
      if (outcome === 'indexed') documentsReindexed += 1
      const progress = Math.min(
        90,
        10 + Math.floor((80 * (index + 1)) / Math.max(1, candidates.length)),
      )
      await withUserContext(pool, userId, async (client) => {
        await client.query(
          `UPDATE async_jobs SET progress = $3, updated_at = now()
           WHERE id = $1 AND user_id = $2 AND type = 'kb_reindex' AND status = 'running'`,
          [job.id, userId, progress],
        )
      })
    }
    const pending = await countPendingDocuments({
      pool,
      userId,
      kbId: kb.id,
      modelId: connection.modelId,
    })
    if (pending > 0) {
      throw new ReindexFailure('EMBEDDING_FAILED', '仍有文档等待完成索引，稍后继续重建', false)
    }
    await withUserContext(pool, userId, async (client) => {
      await client.query(
        `UPDATE async_jobs SET progress = 95, updated_at = now()
         WHERE id = $1 AND user_id = $2 AND type = 'kb_reindex' AND status = 'running'`,
        [job.id, userId],
      )
    })
    const finalized = await finalizeReindex({
      pool,
      userId,
      jobId: job.id,
      kbId: kb.id,
      modelId: connection.modelId,
      embeddingDim: connection.embeddingDim,
      documentsReindexed,
    })
    if (finalized === 'canceled') {
      return {
        processed: false,
        jobId: job.id,
        kbId: kb.id,
        reason: 'canceled',
        errorCode: 'CANCELED',
      }
    }
    await ensureKbChunkEmbeddingIndex(input.ddlPool ?? pool, connection.embeddingDim).catch(
      (err: unknown) => {
        logger?.warn(
          {
            job_id: job.id,
            embedding_dim: connection.embeddingDim,
            ...embeddingIndexErrorFields(err),
          },
          'failed to ensure kb chunk vector index',
        )
      },
    )
    logger?.info(
      {
        job_id: job.id,
        kb_id: kb.id,
        documents_reindexed: documentsReindexed,
        embedding_model_id: connection.modelId,
        embedding_dim: connection.embeddingDim,
      },
      'kb reindex completed',
    )
    return { processed: true, jobId: job.id, kbId: kb.id, documents: documentsReindexed }
  } catch (err) {
    let code = 'EMBEDDING_FAILED'
    let message = '知识库重建失败，请稍后重试'
    let permanent = false
    if (err instanceof KbEmbeddingError) {
      code = err.code
      message = err.message
      permanent = err.options.permanent ?? false
    } else if (err instanceof ReindexFailure) {
      code = err.code
      message = err.message
      permanent = err.permanent
    } else {
      logger?.error(
        { job_id: jobId, kb_id: kb.id, error: errorName(err) },
        'unexpected kb reindex error',
      )
    }
    const outcome = await recordReindexFailure({
      pool,
      userId,
      job,
      kbId: kb.id,
      code,
      message,
      permanent,
      ...(input.retryBackoffSeconds !== undefined
        ? { backoffSeconds: input.retryBackoffSeconds }
        : {}),
      ...(logger ? { logger } : {}),
    }).catch((failureErr: unknown) => {
      logger?.error(
        { job_id: job.id, kb_id: kb.id, error: errorName(failureErr) },
        'failed to record kb reindex failure',
      )
      return 'failed' as const
    })
    return {
      processed: false,
      jobId: job.id,
      kbId: kb.id,
      reason: outcome,
      ...(outcome === 'canceled' ? {} : { errorCode: code }),
    }
  }
}

async function markStaleReindexFailed(input: {
  pool: Pool
  jobId: string
  userId: string
  attempt: number
}): Promise<boolean> {
  return withUserContext(input.pool, input.userId, async (client) => {
    const updated = await client.query<{ id: string; payload: Record<string, unknown> }>(
      `UPDATE async_jobs
       SET status = 'failed', error_code = 'INGEST_TIMEOUT', error_message = '知识库重建超时，请重试',
           finished_at = now(), updated_at = now()
       WHERE id = $1 AND user_id = $2 AND status = 'running'
       RETURNING id, payload`,
      [input.jobId, input.userId],
    )
    const row = updated.rows[0]
    if (!row) return false
    const kbId = isUuid(row.payload.kb_id) ? row.payload.kb_id : null
    let kbName = '知识库'
    if (kbId) {
      const kbRes = await client.query<{ name: string }>(
        `SELECT name FROM knowledge_bases WHERE id = $1 AND user_id = $2`,
        [kbId, input.userId],
      )
      kbName = kbRes.rows[0]?.name ?? kbName
    }
    await client.query(
      `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
       VALUES ($1, '知识库与资源', 'kb.reindex.failed', $2, 'failed', $3, $4::jsonb)`,
      [
        input.userId,
        kbName,
        `job:${row.id}`.slice(0, 64),
        JSON.stringify({
          kb_id: kbId,
          error_code: 'INGEST_TIMEOUT',
          attempt: input.attempt,
        }),
      ],
    )
    return true
  })
}

export async function runKbReindexSweep(input: {
  sweepPool: Pool
  queue: Queue<KbReindexQueueData>
  logger?: KbIngestLogger
  staleRunningSeconds?: number
}): Promise<{ recovered: number; enqueued: number }> {
  const staleSeconds = input.staleRunningSeconds ?? DEFAULT_STALE_RUNNING_SECONDS
  const stale = await input.sweepPool.query<{
    id: string
    user_id: string
    attempt: number
    max_attempts: number
  }>(
    `SELECT id, user_id, attempt, max_attempts
     FROM async_jobs
     WHERE type = 'kb_reindex' AND status = 'running'
       AND started_at < now() - make_interval(secs => $1)
     ORDER BY started_at ASC
     LIMIT 50`,
    [staleSeconds],
  )
  let recovered = 0
  for (const job of stale.rows) {
    let changed = false
    if (job.attempt >= job.max_attempts) {
      changed = await markStaleReindexFailed({
        pool: input.sweepPool,
        jobId: job.id,
        userId: job.user_id,
        attempt: job.attempt,
      })
    } else {
      const result = await input.sweepPool.query(
        `UPDATE async_jobs
         SET status = 'queued', progress = 5, run_after = now(),
             error_code = 'INGEST_TIMEOUT', error_message = '知识库重建超时，请重试', updated_at = now()
         WHERE id = $1 AND user_id = $2 AND status = 'running'`,
        [job.id, job.user_id],
      )
      changed = (result.rowCount ?? 0) > 0
    }
    if (!changed) continue
    recovered += 1
    input.logger?.warn({ job_id: job.id, attempt: job.attempt }, 'recovered stale kb reindex job')
  }
  const due = await input.sweepPool.query<{
    id: string
    user_id: string
    kb_id: string | null
    attempt: number
  }>(
    `SELECT id, user_id, payload->>'kb_id' AS kb_id, attempt
     FROM async_jobs
     WHERE type = 'kb_reindex' AND status = 'queued' AND run_after <= now()
     ORDER BY run_after ASC, id ASC
     LIMIT 50`,
  )
  let enqueued = 0
  for (const job of due.rows) {
    await input.queue.add(
      'kb_reindex',
      {
        jobId: job.id,
        userId: job.user_id,
        kbId: job.kb_id ?? '',
        attempt: job.attempt,
      },
      {
        jobId: kbReindexQueueJobId(job.id, job.attempt),
        removeOnComplete: true,
        removeOnFail: 100,
      },
    )
    enqueued += 1
  }
  if (recovered > 0 || enqueued > 0) {
    input.logger?.info({ recovered, enqueued }, 'kb reindex sweep completed')
  }
  return { recovered, enqueued }
}

export function createKbReindexRunner(input: {
  pool: Pool
  sweepPool: Pool
  redisUrl: string
  logger?: KbIngestLogger
  kmsConfig?: KmsConfig
  embedTexts?: EmbedTextsFn
  embeddingTransport?: EmbeddingTransport
  embedBatchSize?: number
  embedTimeoutMs?: number
  retryBackoffSeconds?: readonly number[]
  concurrency?: number
}) {
  const connection = connectionFromUrl(input.redisUrl)
  const queue = new Queue<KbReindexQueueData>(KB_REINDEX_QUEUE_NAME, { connection })
  const embedTexts =
    input.embedTexts ??
    createEmbeddingClient({
      ...(input.embeddingTransport ? { transport: input.embeddingTransport } : {}),
      ...(input.embedTimeoutMs !== undefined ? { timeoutMs: input.embedTimeoutMs } : {}),
    })
  const worker = new Worker<KbReindexQueueData>(
    KB_REINDEX_QUEUE_NAME,
    async (job) => {
      const data = job.data
      if (
        job.name !== 'kb_reindex' ||
        !data ||
        typeof data.jobId !== 'string' ||
        typeof data.userId !== 'string'
      ) {
        throw new Error('invalid kb reindex payload')
      }
      const result = await processKbReindexJob({
        pool: input.pool,
        ddlPool: input.sweepPool,
        jobId: data.jobId,
        userId: data.userId,
        ...(input.logger ? { logger: input.logger } : {}),
        ...(input.kmsConfig !== undefined ? { kmsConfig: input.kmsConfig } : {}),
        embedTexts,
        ...(input.embedBatchSize !== undefined ? { embedBatchSize: input.embedBatchSize } : {}),
        ...(input.embedTimeoutMs !== undefined ? { embedTimeoutMs: input.embedTimeoutMs } : {}),
        ...(input.retryBackoffSeconds !== undefined
          ? { retryBackoffSeconds: input.retryBackoffSeconds }
          : {}),
      })
      if (!result.processed) {
        input.logger?.info(
          {
            job_id: data.jobId,
            reason: result.reason,
            ...(result.errorCode ? { error_code: result.errorCode } : {}),
          },
          'kb reindex job finished without completion',
        )
      }
      return result
    },
    { connection, concurrency: input.concurrency ?? 1 },
  )
  worker.on('error', (err) => {
    input.logger?.error({ error: errorName(err) }, 'kb reindex worker error')
  })
  queue.on('error', (err) => {
    input.logger?.error({ error: errorName(err) }, 'kb reindex queue error')
  })
  return {
    queue,
    worker,
    sweep: () =>
      runKbReindexSweep({
        sweepPool: input.sweepPool,
        queue,
        ...(input.logger ? { logger: input.logger } : {}),
      }),
    processJob: (jobId: string, userId: string) =>
      processKbReindexJob({
        pool: input.pool,
        ddlPool: input.sweepPool,
        jobId,
        userId,
        ...(input.logger ? { logger: input.logger } : {}),
        ...(input.kmsConfig !== undefined ? { kmsConfig: input.kmsConfig } : {}),
        embedTexts,
        ...(input.embedBatchSize !== undefined ? { embedBatchSize: input.embedBatchSize } : {}),
        ...(input.embedTimeoutMs !== undefined ? { embedTimeoutMs: input.embedTimeoutMs } : {}),
        ...(input.retryBackoffSeconds !== undefined
          ? { retryBackoffSeconds: input.retryBackoffSeconds }
          : {}),
      }),
    close: async () => {
      await worker.close().catch(() => undefined)
      await queue.close().catch(() => undefined)
    },
  }
}
