import { createHash, randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { Queue, Worker } from 'bullmq'
import {
  AUDIT_CATEGORIES,
  AUDIT_DEFAULT_RETENTION_DAYS,
  AUDIT_RANGES,
  AUDIT_RANGE_DAYS,
  DATA_JOB_QUEUE_NAME,
  MAX_ARCHIVE_TOTAL_BYTES,
  DATA_JOB_TYPES,
  DOWNLOAD_URL_TTL_SECONDS,
  EXPORT_FILE_TTL_HOURS,
  auditRangeExceedsRetention,
  dataJobQueueJobId,
  escapeLikePattern,
  type AuditCategory,
  type AuditRange,
  type DataJobType,
} from '@agentstudio/contracts'
import type { ObjectStorage } from '@agentstudio/platform'
import { ArchiveValidationError, buildExportArchive, parseBackupArchive } from './backup_archive.js'
import {
  ArchiveOpError,
  applyBackupImport,
  clearBusinessData,
  collectExportSnapshot,
} from './data_archive_ops.js'
import {
  KbExportInputError,
  buildKbExportWorkbook,
  parseKbExportPayload,
} from './kb_export_file.js'
import { connectionFromUrl } from './worker.js'

const STALE_RUNNING_SECONDS = 10 * 60

export interface DataJobLogger {
  info: (obj: Record<string, unknown>, msg: string) => void
  warn: (obj: Record<string, unknown>, msg: string) => void
  error: (obj: Record<string, unknown>, msg: string) => void
}

export interface DataJobQueueData {
  jobId: string
  userId: string
  type: DataJobType
  attempt: number
}

interface ClaimedJobRow {
  id: string
  user_id: string
  type: DataJobType
  payload: Record<string, unknown>
  attempt: number
  max_attempts: number
}

export class PermanentJobError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'PermanentJobError'
  }
}

export type DataJobProcessResult =
  | { processed: true; jobId: string; type: DataJobType; fileId?: string }
  | {
      processed: false
      jobId: string
      type?: DataJobType
      reason: 'not_due_or_claimed' | 'retry_scheduled' | 'failed'
      errorCode?: string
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

function csvEscape(value: string | null | undefined): string {
  let text = value ?? ''
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

export function auditRowsToCsv(
  rows: Array<{
    id: string
    ts: Date | string
    category: string
    action: string
    target: string | null
    result: string
    request_id: string
    metadata: Record<string, unknown> | null
  }>,
): Buffer {
  const lines = ['id,ts,category,action,target,result,request_id,metadata']
  for (const row of rows) {
    const metadata = row.metadata === null ? '' : JSON.stringify(row.metadata)
    lines.push(
      [
        row.id,
        new Date(row.ts).toISOString(),
        row.category,
        row.action,
        row.target ?? '',
        row.result,
        row.request_id,
        metadata,
      ]
        .map((cell) => csvEscape(cell))
        .join(','),
    )
  }
  return Buffer.from(`${lines.join('\n')}\n`, 'utf8')
}

export function usageRowsToCsv(
  rows: Array<{
    ts: Date | string
    model_id: string | null
    model_name: string
    provider_name: string
    source: string
    agent_id: string | null
    task_id: string | null
    conversation_id: string | null
    input_tokens: string | number
    output_tokens: string | number
    calls: number
    usage_estimated: boolean
    cost_estimate: string | number
    status: string
  }>,
): Buffer {
  const lines = [
    'ts,model_id,model_name,provider_name,source,agent_id,task_id,conversation_id,input_tokens,output_tokens,calls,usage_estimated,cost_estimate,status',
  ]
  for (const row of rows) {
    lines.push(
      [
        new Date(row.ts).toISOString(),
        row.model_id ?? '',
        row.model_name,
        row.provider_name,
        row.source,
        row.agent_id ?? '',
        row.task_id ?? '',
        row.conversation_id ?? '',
        String(row.input_tokens),
        String(row.output_tokens),
        String(row.calls),
        String(row.usage_estimated),
        String(row.cost_estimate),
        row.status,
      ]
        .map((cell) => csvEscape(cell))
        .join(','),
    )
  }
  return Buffer.from(`${lines.join('\n')}\n`, 'utf8')
}

const USAGE_EXPORT_SOURCES = [
  'chat',
  'agent_trial',
  'scheduled_task',
  'kb_ingest_embedding',
  'kb_ingest_llm',
  'kb_query_embedding',
  'kb_rerank',
  'kb_query_optimize',
] as const

export interface UsageExportFilter {
  range: 'month' | '7d' | '30d'
  model?: string
  source?: string
}

function parseUsageExportFilter(payload: Record<string, unknown>): UsageExportFilter {
  const range = payload.range ?? 'month'
  if (range !== 'month' && range !== '7d' && range !== '30d') {
    throw new PermanentJobError('USAGE_EXPORT_INVALID_FILTER', '用量导出筛选参数无效')
  }
  const model = payload.model
  if (
    model !== undefined &&
    (typeof model !== 'string' || model.length === 0 || model.length > 100)
  ) {
    throw new PermanentJobError('USAGE_EXPORT_INVALID_FILTER', '用量导出筛选参数无效')
  }
  const source = payload.source
  if (
    source !== undefined &&
    (typeof source !== 'string' || !(USAGE_EXPORT_SOURCES as readonly string[]).includes(source))
  ) {
    throw new PermanentJobError('USAGE_EXPORT_INVALID_FILTER', '用量导出筛选参数无效')
  }
  return {
    range,
    ...(typeof model === 'string' ? { model } : {}),
    ...(typeof source === 'string' ? { source } : {}),
  }
}

export interface AuditExportFilter {
  range: AuditRange
  category?: AuditCategory
  q?: string
}

function parseAuditExportFilter(
  payload: Record<string, unknown>,
  retentionDays: number = AUDIT_DEFAULT_RETENTION_DAYS,
): AuditExportFilter {
  const range = payload.range
  if (typeof range !== 'string' || !(AUDIT_RANGES as readonly string[]).includes(range)) {
    throw new PermanentJobError('AUDIT_EXPORT_INVALID_FILTER', '审计导出筛选参数无效')
  }
  if (auditRangeExceedsRetention(range as AuditRange, retentionDays)) {
    throw new PermanentJobError('AUDIT_EXPORT_INVALID_FILTER', '审计导出范围超过留存期')
  }
  const category = payload.category
  if (
    category !== undefined &&
    (typeof category !== 'string' || !(AUDIT_CATEGORIES as readonly string[]).includes(category))
  ) {
    throw new PermanentJobError('AUDIT_EXPORT_INVALID_FILTER', '审计导出类别无效')
  }
  const q = payload.q
  if (q !== undefined && (typeof q !== 'string' || q.length > 100)) {
    throw new PermanentJobError('AUDIT_EXPORT_INVALID_FILTER', '审计导出关键字无效')
  }
  return {
    range: range as AuditRange,
    ...(category ? { category: category as AuditCategory } : {}),
    ...(q ? { q } : {}),
  }
}

async function claimJob(input: {
  pool: Pool
  jobId: string
  userId: string
}): Promise<ClaimedJobRow | null> {
  if (!isUuid(input.jobId) || !isUuid(input.userId)) return null
  return withUserContext(input.pool, input.userId, async (client) => {
    const res = await client.query<ClaimedJobRow>(
      `UPDATE async_jobs
       SET status = 'running', attempt = attempt + 1, started_at = now(), updated_at = now()
       WHERE id = $1 AND user_id = $2 AND type = ANY($3::async_job_type[])
         AND status = 'queued' AND run_after <= now() AND attempt < max_attempts
       RETURNING id, user_id, type, payload, attempt, max_attempts`,
      [input.jobId, input.userId, DATA_JOB_TYPES],
    )
    return res.rows[0] ?? null
  })
}

function failureAction(type: DataJobType): string {
  if (type === 'user_export' || type === 'kb_export') return 'export_failed'
  if (type === 'audit_export') return 'audit_export_failed'
  if (type === 'usage_export') return 'usage_export_failed'
  if (type === 'data_clear') return 'data_clear_failed'
  return 'import_failed'
}

function completedAction(type: DataJobType): string {
  if (type === 'user_export' || type === 'kb_export') return 'export_completed'
  if (type === 'audit_export') return 'audit_export_completed'
  if (type === 'usage_export') return 'usage_export_completed'
  if (type === 'data_clear') return 'data_clear_completed'
  return 'import_completed'
}

async function recordJobFailure(input: {
  pool: Pool
  job: ClaimedJobRow
  code: string
  message: string
  permanent: boolean
  logger?: DataJobLogger
}): Promise<'retry_scheduled' | 'failed'> {
  const { pool, job, code, message, permanent, logger } = input
  const exhausted = permanent || job.attempt >= job.max_attempts
  const delaySeconds = Math.min(3600, 30 * 2 ** Math.max(job.attempt - 1, 0))
  const safeCode = code.slice(0, 40)
  const safeMessage = message.slice(0, 300)
  await withUserContext(pool, job.user_id, async (client) => {
    await client.query(
      `UPDATE async_jobs
       SET status = $2::job_status,
           run_after = CASE WHEN $2 = 'queued' THEN now() + make_interval(secs => $3) ELSE run_after END,
           error_code = $4,
           error_message = $5,
           finished_at = CASE WHEN $2 = 'failed' THEN now() ELSE NULL END,
           updated_at = now()
       WHERE id = $1 AND user_id = $6 AND status = 'running'`,
      [job.id, exhausted ? 'failed' : 'queued', delaySeconds, safeCode, safeMessage, job.user_id],
    )
    if (exhausted) {
      await client.query(
        `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
         VALUES ($1, '账号', $2, $3, 'failed', $4, $5::jsonb)`,
        [
          job.user_id,
          failureAction(job.type),
          job.id,
          `job:${job.id}`.slice(0, 64),
          JSON.stringify({ job_type: job.type, error_code: safeCode }),
        ],
      )
    }
  })
  logger?.warn(
    {
      job_id: job.id,
      type: job.type,
      attempt: job.attempt,
      max_attempts: job.max_attempts,
      error_code: safeCode,
      outcome: exhausted ? 'failed' : 'retry_scheduled',
    },
    'data job failed',
  )
  return exhausted ? 'failed' : 'retry_scheduled'
}

async function finalizeFileJob(input: {
  pool: Pool
  storage: ObjectStorage
  userId: string
  job: ClaimedJobRow
  file: {
    id: string
    objectKey: string
    originalName: string
    ext: string
    mime: string
    buffer: Buffer
    sha256: string
    expiresAt: Date
  }
  resultExtra: Record<string, unknown>
  metadata: Record<string, unknown>
  logger?: DataJobLogger
}): Promise<void> {
  const { pool, storage, userId, job, file, resultExtra, metadata } = input
  const downloadUrl = await storage.presignedGetUrl(file.objectKey, DOWNLOAD_URL_TTL_SECONDS)
  const downloadUrlExpiresAt = new Date(Date.now() + DOWNLOAD_URL_TTL_SECONDS * 1000)
  await withUserContext(pool, userId, async (client) => {
    await client.query(
      `INSERT INTO files
        (id, user_id, purpose, status, object_key, original_name, ext, mime, size_bytes, sha256, expires_at)
       VALUES ($1, $2, 'export', 'ready', $3, $4, $5, $6, $7, $8, $9)`,
      [
        file.id,
        userId,
        file.objectKey,
        file.originalName,
        file.ext,
        file.mime,
        file.buffer.length,
        file.sha256,
        file.expiresAt,
      ],
    )
    const result = {
      file_id: file.id,
      expires_at: file.expiresAt.toISOString(),
      size_bytes: file.buffer.length,
      sha256: file.sha256,
      download_url: downloadUrl,
      download_url_expires_at: downloadUrlExpiresAt.toISOString(),
      expired: false,
      ...resultExtra,
    }
    const updated = await client.query(
      `UPDATE async_jobs
       SET status = 'succeeded', progress = 100, result = $2::jsonb,
           error_code = NULL, error_message = NULL, finished_at = now(), updated_at = now()
       WHERE id = $1 AND user_id = $3 AND status = 'running'`,
      [job.id, JSON.stringify(result), userId],
    )
    if (updated.rowCount !== 1) throw new Error('data job state changed before completion')
    await client.query(
      `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
       VALUES ($1, '账号', $2, $3, 'success', $4, $5::jsonb)`,
      [
        userId,
        completedAction(job.type),
        file.id,
        `job:${job.id}`.slice(0, 64),
        JSON.stringify({
          job_type: job.type,
          ...metadata,
          expires_at: file.expiresAt.toISOString(),
        }),
      ],
    )
  })
  input.logger?.info({ job_id: job.id, type: job.type, file_id: file.id }, 'data job completed')
}

async function processUserExport(input: {
  pool: Pool
  storage: ObjectStorage
  userId: string
  job: ClaimedJobRow
  logger?: DataJobLogger
}): Promise<{ fileId: string }> {
  const { pool, storage, userId, job } = input
  let snapshot: Awaited<ReturnType<typeof collectExportSnapshot>>
  try {
    snapshot = await collectExportSnapshot({
      pool,
      storage,
      userId,
      payload: job.payload,
    })
  } catch (err) {
    if (err instanceof ArchiveOpError) throw new PermanentJobError(err.code, err.message)
    throw err
  }
  const archive = await buildExportArchive(snapshot)
  if (archive.buffer.length > MAX_ARCHIVE_TOTAL_BYTES) {
    throw new PermanentJobError(
      'EXPORT_ARCHIVE_TOO_LARGE',
      '导出包超过 200 MB，请取消勾选“包含原始文件”或按知识库单独导出',
    )
  }
  const exportedAt = snapshot.exportedAt
  const fileId = randomUUID()
  const objectKey = `${userId}/export/${fileId}`
  const expiresAt = new Date(Date.now() + EXPORT_FILE_TTL_HOURS * 3600 * 1000)
  await storage.putBytes(objectKey, archive.buffer, 'application/zip')
  try {
    await finalizeFileJob({
      pool,
      storage,
      userId,
      job,
      file: {
        id: fileId,
        objectKey,
        originalName: `agentstudio-export-${exportedAt.toISOString().slice(0, 10)}.zip`,
        ext: 'zip',
        mime: 'application/zip',
        buffer: archive.buffer,
        sha256: archive.sha256,
        expiresAt,
      },
      resultExtra: {
        bundle_id: archive.manifest.bundle_id,
        counts: archive.manifest.counts,
        exported_at: archive.manifest.exported_at,
        job_type: job.type,
      },
      metadata: { bundle_id: archive.manifest.bundle_id, counts: archive.manifest.counts },
      logger: input.logger,
    })
  } catch (err) {
    await storage.deleteObject(objectKey).catch(() => undefined)
    throw err
  }
  return { fileId }
}

async function processKnowledgeBaseExport(input: {
  pool: Pool
  storage: ObjectStorage
  userId: string
  job: ClaimedJobRow
  logger?: DataJobLogger
}): Promise<{ fileId: string }> {
  const { pool, storage, userId, job, logger } = input
  let params: ReturnType<typeof parseKbExportPayload>
  try {
    params = parseKbExportPayload(job.payload)
  } catch (err) {
    if (err instanceof KbExportInputError) throw new PermanentJobError(err.code, err.message)
    throw err
  }
  let built: Awaited<ReturnType<typeof buildKbExportWorkbook>>
  try {
    built = await buildKbExportWorkbook({
      pool,
      userId,
      kbId: params.kbId,
      contents: params.contents,
      onProgress: async (progress) => {
        await withUserContext(pool, userId, async (client) => {
          await client.query(
            `UPDATE async_jobs SET progress = $3, updated_at = now()
             WHERE id = $1 AND user_id = $2 AND status = 'running'`,
            [job.id, userId, Math.max(0, Math.min(99, Math.round(progress)))],
          )
        })
      },
    })
  } catch (err) {
    if (err instanceof KbExportInputError) throw new PermanentJobError(err.code, err.message)
    throw err
  }
  const fileId = randomUUID()
  const objectKey = `${userId}/export/${fileId}`
  const expiresAt = new Date(Date.now() + EXPORT_FILE_TTL_HOURS * 3600 * 1000)
  const safeName =
    built.kbName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 60) || 'knowledge-base'
  const originalName = `${safeName}-导出.xlsx`
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  const sha256 = createHash('sha256').update(built.buffer).digest('hex')
  await storage.putBytes(objectKey, built.buffer, mime)
  try {
    await finalizeFileJob({
      pool,
      storage,
      userId,
      job,
      file: {
        id: fileId,
        objectKey,
        originalName,
        ext: 'xlsx',
        mime,
        buffer: built.buffer,
        sha256,
        expiresAt,
      },
      resultExtra: {
        surface: 'knowledge_base_export',
        job_type: job.type,
        kb_id: params.kbId,
        kb_name: built.kbName,
        contents: params.contents,
        doc_count: built.docCount,
        chunk_count: built.chunkCount,
      },
      metadata: {
        surface: 'knowledge_base_export',
        kb_id: params.kbId,
        contents: params.contents,
        doc_count: built.docCount,
        chunk_count: built.chunkCount,
      },
      logger,
    })
  } catch (err) {
    await storage.deleteObject(objectKey).catch(() => undefined)
    throw err
  }
  await withUserContext(pool, userId, async (client) => {
    await client.query(
      `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
       VALUES ($1, '知识库与资源', 'kb.export_completed', $2, 'success', $3, $4::jsonb)`,
      [
        userId,
        built.kbName,
        `job:${job.id}`.slice(0, 64),
        JSON.stringify({
          job_id: job.id,
          kb_id: params.kbId,
          contents: params.contents,
          doc_count: built.docCount,
          chunk_count: built.chunkCount,
          size_bytes: built.buffer.length,
        }),
      ],
    )
  })
  logger?.info(
    {
      job_id: job.id,
      kb_id: params.kbId,
      doc_count: built.docCount,
      chunk_count: built.chunkCount,
    },
    'knowledge base export completed',
  )
  return { fileId }
}

async function processAuditExport(input: {
  pool: Pool
  storage: ObjectStorage
  userId: string
  job: ClaimedJobRow
  logger?: DataJobLogger
}): Promise<{ fileId: string }> {
  const { pool, storage, userId, job } = input
  const retentionDays = await withUserContext(pool, userId, async (client) => {
    const res = await client.query<{ audit_retention_days: number }>(
      'SELECT audit_retention_days FROM user_settings WHERE user_id = $1',
      [userId],
    )
    return res.rows[0]?.audit_retention_days ?? AUDIT_DEFAULT_RETENTION_DAYS
  })
  const filter = parseAuditExportFilter(job.payload, retentionDays)
  const rows = await withUserContext(pool, userId, async (client) => {
    const values: unknown[] = [userId, AUDIT_RANGE_DAYS[filter.range]]
    const where = ['user_id = $1', 'ts >= now() - make_interval(days => $2::int)']
    if (filter.category) {
      values.push(filter.category)
      where.push(`category = $${values.length}::text`)
    }
    if (filter.q) {
      values.push(`%${escapeLikePattern(filter.q)}%`)
      where.push(
        `(action ILIKE $${values.length} ESCAPE '\\' OR coalesce(target, '') ILIKE $${values.length} ESCAPE '\\')`,
      )
    }
    const res = await client.query<{
      id: string
      ts: Date
      category: string
      action: string
      target: string | null
      result: string
      request_id: string
      metadata: Record<string, unknown> | null
    }>(
      `SELECT id, ts, category, action, target, result, request_id, metadata
       FROM audit_logs
       WHERE ${where.join(' AND ')}
       ORDER BY ts DESC, id DESC`,
      values,
    )
    return res.rows
  })
  const buffer = auditRowsToCsv(rows)
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const exportedAt = new Date()
  const fileId = randomUUID()
  const objectKey = `${userId}/export/${fileId}`
  const expiresAt = new Date(Date.now() + EXPORT_FILE_TTL_HOURS * 3600 * 1000)
  await storage.putBytes(objectKey, buffer, 'text/csv; charset=utf-8')
  try {
    await finalizeFileJob({
      pool,
      storage,
      userId,
      job,
      file: {
        id: fileId,
        objectKey,
        originalName: `audit-logs-${filter.range}-${exportedAt.toISOString().slice(0, 10)}.csv`,
        ext: 'csv',
        mime: 'text/csv; charset=utf-8',
        buffer,
        sha256,
        expiresAt,
      },
      resultExtra: {
        filter: {
          range: filter.range,
          ...(filter.category ? { category: filter.category } : {}),
          ...(filter.q ? { q: filter.q } : {}),
        },
        row_count: rows.length,
      },
      metadata: {
        range: filter.range,
        row_count: rows.length,
        ...(filter.category ? { category: filter.category } : {}),
      },
      logger: input.logger,
    })
  } catch (err) {
    await storage.deleteObject(objectKey).catch(() => undefined)
    throw err
  }
  return { fileId }
}

async function processUsageExport(input: {
  pool: Pool
  storage: ObjectStorage
  userId: string
  job: ClaimedJobRow
  logger?: DataJobLogger
}): Promise<{ fileId: string }> {
  const { pool, storage, userId, job } = input
  const filter = parseUsageExportFilter(job.payload)
  const rows = await withUserContext(pool, userId, async (client) => {
    const values: unknown[] = [userId]
    const where = ['user_id = $1']
    if (filter.range === 'month') {
      where.push(
        "(ts >= (date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai'))",
      )
    } else if (filter.range === '7d') {
      where.push("ts >= now() - interval '7 days'")
    } else {
      where.push("ts >= now() - interval '30 days'")
    }
    if (filter.model) {
      values.push(filter.model)
      where.push(`(model_id::text = $${values.length} OR model_name = $${values.length})`)
    }
    if (filter.source) {
      values.push(filter.source)
      where.push(`source = $${values.length}::usage_source`)
    }
    const res = await client.query<{
      ts: Date
      model_id: string | null
      model_name: string
      provider_name: string
      source: string
      agent_id: string | null
      task_id: string | null
      conversation_id: string | null
      input_tokens: string
      output_tokens: string
      calls: number
      usage_estimated: boolean
      cost_estimate: string
      status: string
    }>(
      `SELECT ts, model_id, model_name, provider_name, source, agent_id, task_id,
              conversation_id, input_tokens, output_tokens, calls, usage_estimated,
              cost_estimate, status
         FROM usage_events
        WHERE ${where.join(' AND ')}
        ORDER BY ts DESC, id DESC`,
      values,
    )
    return res.rows
  })
  const buffer = usageRowsToCsv(rows)
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const exportedAt = new Date()
  const fileId = randomUUID()
  const objectKey = `${userId}/export/${fileId}`
  const expiresAt = new Date(Date.now() + EXPORT_FILE_TTL_HOURS * 3600 * 1000)
  await storage.putBytes(objectKey, buffer, 'text/csv; charset=utf-8')
  try {
    await finalizeFileJob({
      pool,
      storage,
      userId,
      job,
      file: {
        id: fileId,
        objectKey,
        originalName: `usage-${filter.range}-${exportedAt.toISOString().slice(0, 10)}.csv`,
        ext: 'csv',
        mime: 'text/csv; charset=utf-8',
        buffer,
        sha256,
        expiresAt,
      },
      resultExtra: {
        filter: {
          range: filter.range,
          ...(filter.model ? { model: filter.model } : {}),
          ...(filter.source ? { source: filter.source } : {}),
        },
        row_count: rows.length,
      },
      metadata: {
        range: filter.range,
        row_count: rows.length,
        ...(filter.model ? { model: filter.model } : {}),
        ...(filter.source ? { source: filter.source } : {}),
      },
      logger: input.logger,
    })
  } catch (err) {
    await storage.deleteObject(objectKey).catch(() => undefined)
    throw err
  }
  return { fileId }
}

async function processBackupImport(input: {
  pool: Pool
  storage: ObjectStorage
  userId: string
  job: ClaimedJobRow
  logger?: DataJobLogger
}): Promise<void> {
  const { pool, storage, userId, job } = input
  const fileId = job.payload.file_id
  if (!isUuid(fileId)) {
    throw new PermanentJobError('IMPORT_INVALID_FILE', '导入文件参数无效')
  }
  const file = await withUserContext(pool, userId, async (client) => {
    const res = await client.query<{
      id: string
      purpose: string
      status: string
      object_key: string
      expires_at: Date | null
    }>(
      `SELECT id, purpose, status, object_key, expires_at
       FROM files WHERE id = $1 AND user_id = $2`,
      [fileId, userId],
    )
    return res.rows[0] ?? null
  })
  if (
    !file ||
    file.purpose !== 'backup' ||
    file.status !== 'ready' ||
    (file.expires_at !== null && new Date(file.expires_at).getTime() <= Date.now())
  ) {
    throw new PermanentJobError('IMPORT_FILE_NOT_FOUND', '备份文件不存在或已失效')
  }
  let buffer: Buffer
  try {
    buffer = await storage.getBytes(file.object_key)
  } catch (err) {
    const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
    if (status === 404 || (err instanceof Error && err.name === 'NoSuchKey')) {
      throw new PermanentJobError('IMPORT_FILE_MISSING', '备份文件对象不存在')
    }
    throw err
  }
  const archive = await parseBackupArchive(buffer)
  await applyBackupImport({
    pool,
    storage,
    userId,
    jobId: job.id,
    fileId,
    archive,
  })
  input.logger?.info(
    { job_id: job.id, type: job.type, file_id: fileId, bundle_id: archive.manifest.bundle_id },
    'import job completed',
  )
}

export async function processDataJob(input: {
  pool: Pool
  maintenancePool?: Pool
  storage: ObjectStorage
  jobId: string
  userId: string
  logger?: DataJobLogger
}): Promise<DataJobProcessResult> {
  const { pool, maintenancePool, storage, jobId, userId, logger } = input
  const job = await claimJob({ pool, jobId, userId })
  if (!job) return { processed: false, jobId, reason: 'not_due_or_claimed' }
  try {
    if (job.type === 'kb_export' && job.payload.surface === 'knowledge_base_export') {
      const { fileId } = await processKnowledgeBaseExport({ pool, storage, userId, job, logger })
      return { processed: true, jobId, type: job.type, fileId }
    }
    if (job.type === 'user_export' || job.type === 'kb_export') {
      const { fileId } = await processUserExport({ pool, storage, userId, job, logger })
      return { processed: true, jobId, type: job.type, fileId }
    }
    if (job.type === 'audit_export') {
      const { fileId } = await processAuditExport({ pool, storage, userId, job, logger })
      return { processed: true, jobId, type: job.type, fileId }
    }
    if (job.type === 'usage_export') {
      const { fileId } = await processUsageExport({ pool, storage, userId, job, logger })
      return { processed: true, jobId, type: job.type, fileId }
    }
    if (job.type === 'backup_import') {
      await processBackupImport({ pool, storage, userId, job, logger })
      return { processed: true, jobId, type: job.type }
    }
    if (job.type === 'data_clear') {
      await clearBusinessData({ pool: maintenancePool ?? pool, userId, jobId: job.id })
      return { processed: true, jobId, type: job.type }
    }
    throw new PermanentJobError('EXPORT_TYPE_UNAVAILABLE', '该导出类型尚未开放')
  } catch (err) {
    let code = 'DATA_JOB_FAILED'
    let message = '任务执行失败，请稍后重试'
    let permanent = false
    if (err instanceof ArchiveValidationError || err instanceof ArchiveOpError) {
      code = err.code
      message = err.message
      permanent = true
    } else if (err instanceof PermanentJobError) {
      code = err.code
      message = err.message
      permanent = true
    }
    logger?.error(
      {
        job_id: job.id,
        type: job.type,
        attempt: job.attempt,
        error_code: code,
        error: errorName(err),
      },
      'data job processing error',
    )
    const outcome = await recordJobFailure({
      pool,
      job,
      code,
      message,
      permanent,
      logger,
    }).catch((failureErr: unknown) => {
      logger?.error(
        { job_id: job.id, error: errorName(failureErr) },
        'failed to record data job failure',
      )
      return 'failed' as const
    })
    return {
      processed: false,
      jobId,
      type: job.type,
      reason: outcome,
      errorCode: code,
    }
  }
}

export async function cleanupExpiredFiles(input: {
  pool: Pool
  storage: ObjectStorage
  logger?: DataJobLogger
}): Promise<{ expired: number; failed: number }> {
  const due = await input.pool.query<{
    id: string
    user_id: string
    object_key: string
    purpose: string
  }>(
    `SELECT id, user_id, object_key, purpose
     FROM files
     WHERE purpose IN ('export', 'backup') AND status = 'ready'
       AND expires_at IS NOT NULL AND expires_at <= now()
     ORDER BY expires_at ASC
     LIMIT 100`,
  )
  let expired = 0
  let failed = 0
  for (const file of due.rows) {
    try {
      await input.storage.deleteObject(file.object_key)
      await withUserContext(input.pool, file.user_id, async (client) => {
        const updated = await client.query(
          `UPDATE files SET status = 'expired'
           WHERE id = $1 AND user_id = $2 AND status = 'ready'`,
          [file.id, file.user_id],
        )
        if (updated.rowCount === 1) {
          await client.query(
            `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
             VALUES ($1, '账号', 'export_file_expired', $2, 'success', $3, $4::jsonb)`,
            [
              file.user_id,
              file.id,
              `cleanup:${file.id}`.slice(0, 64),
              JSON.stringify({ purpose: file.purpose }),
            ],
          )
        }
      })
      expired += 1
    } catch (err) {
      failed += 1
      input.logger?.warn(
        { file_id: file.id, error: errorName(err) },
        'failed to expire file; will retry next sweep',
      )
    }
  }
  if (expired > 0 || failed > 0) {
    input.logger?.info({ expired, failed }, 'expired export/backup files')
  }
  return { expired, failed }
}

export async function runDataJobSweep(
  sweepPool: Pool,
  queue: Queue<DataJobQueueData>,
  logger?: DataJobLogger,
): Promise<{ recovered: number; enqueued: string[] }> {
  const recovered = await sweepPool.query(
    `UPDATE async_jobs
     SET status = CASE WHEN attempt >= max_attempts THEN 'failed'::job_status ELSE 'queued'::job_status END,
         error_code = CASE WHEN attempt >= max_attempts THEN 'JOB_TIMEOUT' ELSE error_code END,
         error_message = CASE WHEN attempt >= max_attempts THEN '任务执行超时' ELSE error_message END,
         finished_at = CASE WHEN attempt >= max_attempts THEN now() ELSE finished_at END,
         run_after = CASE WHEN attempt >= max_attempts THEN run_after ELSE now() END,
         updated_at = now()
     WHERE type = ANY($1::async_job_type[])
       AND status = 'running'
       AND started_at < now() - make_interval(secs => $2)`,
    [DATA_JOB_TYPES, STALE_RUNNING_SECONDS],
  )
  const due = await sweepPool.query<{
    id: string
    user_id: string
    type: DataJobType
    attempt: number
  }>(
    `SELECT id, user_id, type, attempt
     FROM async_jobs
     WHERE type = ANY($1::async_job_type[]) AND status = 'queued' AND run_after <= now()
     ORDER BY run_after ASC, id ASC
     LIMIT 100`,
    [DATA_JOB_TYPES],
  )
  const enqueued: string[] = []
  for (const row of due.rows) {
    await queue.add(
      'data_job',
      { jobId: row.id, userId: row.user_id, type: row.type, attempt: row.attempt },
      {
        jobId: dataJobQueueJobId(row.id, row.attempt),
        removeOnComplete: true,
        removeOnFail: 100,
      },
    )
    enqueued.push(row.id)
  }
  if (enqueued.length > 0) {
    logger?.info({ enqueued: enqueued.length }, 'data job sweep enqueued due jobs')
  }
  return { recovered: recovered.rowCount ?? 0, enqueued }
}

export function createDataJobRunner(input: {
  pool: Pool
  sweepPool: Pool
  storage: ObjectStorage
  redisUrl: string
  logger?: DataJobLogger
}) {
  const connection = connectionFromUrl(input.redisUrl)
  const queue = new Queue<DataJobQueueData>(DATA_JOB_QUEUE_NAME, { connection })
  const worker = new Worker<DataJobQueueData>(
    DATA_JOB_QUEUE_NAME,
    async (job) => {
      const data = job.data
      if (
        job.name !== 'data_job' ||
        !data ||
        typeof data.jobId !== 'string' ||
        typeof data.userId !== 'string' ||
        typeof data.type !== 'string'
      ) {
        throw new Error('invalid data job payload')
      }
      return processDataJob({
        pool: input.pool,
        maintenancePool: input.sweepPool,
        storage: input.storage,
        jobId: data.jobId,
        userId: data.userId,
        logger: input.logger,
      })
    },
    { connection, concurrency: 2 },
  )
  worker.on('error', (err) => {
    input.logger?.error({ error: errorName(err) }, 'data worker error')
  })
  queue.on('error', (err) => {
    input.logger?.error({ error: errorName(err) }, 'data queue error')
  })
  return {
    queue,
    worker,
    sweep: () => runDataJobSweep(input.sweepPool, queue, input.logger),
    cleanupExpiredFiles: () =>
      cleanupExpiredFiles({ pool: input.sweepPool, storage: input.storage, logger: input.logger }),
    processJob: (jobId: string, userId: string) =>
      processDataJob({
        pool: input.pool,
        maintenancePool: input.sweepPool,
        storage: input.storage,
        jobId,
        userId,
        logger: input.logger,
      }),
    close: async () => {
      await worker.close().catch(() => undefined)
      await queue.close().catch(() => undefined)
    },
  }
}
