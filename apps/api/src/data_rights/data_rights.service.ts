import { createHash } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import {
  AUDIT_DEFAULT_RETENTION_DAYS,
  DOWNLOAD_URL_TTL_SECONDS,
  EXPORT_DAILY_LIMIT,
  EXPORT_RATE_WINDOW_HOURS,
  EXPORT_TYPES,
  MAX_ARCHIVE_TOTAL_BYTES,
  type AuditFilter,
  type DataJobType,
} from '@agentstudio/contracts'
import type { ObjectStorage } from '@agentstudio/platform'
import { AppError } from '../errors.js'
import type { AuditService } from '../audit/audit.service.js'
import type { AuthService } from '../auth/auth.service.js'
import { parseAuditFilterInput } from '../audit/audit_filter.js'
import { usageExportBodySchema } from '../settings/settings_validation.js'
import type { DataJobQueue } from '../infra/data_job_queue.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,64}$/

const exportBodySchema = z
  .object({
    types: z.array(z.enum(EXPORT_TYPES)).min(1).max(2),
    include_original_files: z.boolean().optional(),
    knowledge_base_ids: z.array(z.string().uuid()).optional(),
  })
  .strict()

const importBodySchema = z
  .object({
    file_id: z.string().uuid(),
  })
  .strict()

const businessClearBodySchema = z
  .object({
    confirmation: z.literal('清空'),
    code: z.string().regex(/^\d{6}$/),
  })
  .strict()

interface JobRow {
  id: string
  user_id: string
  type: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'
  progress: number
  payload: Record<string, unknown>
  result: Record<string, unknown> | null
  error_code: string | null
  error_message: string | null
  attempt: number
  max_attempts: number
  run_after: Date
  started_at: Date | null
  finished_at: Date | null
  created_at: Date
  updated_at: Date
}

interface FileRow {
  id: string
  object_key: string
  status: string
  expires_at: Date | null
}

export interface JobResponse {
  id: string
  type: string
  status: string
  progress: number
  attempt: number
  max_attempts: number
  run_after: string
  started_at: string | null
  finished_at: string | null
  error_code: string | null
  error_message: string | null
  result: Record<string, unknown> | null
  created_at: string
  updated_at: string
}

export interface RequestContext {
  requestId: string
  ip?: string
  userAgent?: string
}

function zodError(error: z.ZodError): AppError {
  return new AppError(
    400,
    'VALIDATION_ERROR',
    '请求参数不正确',
    error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      reason: issue.code,
    })),
  )
}

function parseIdempotencyKey(raw: string | undefined): string {
  if (!raw || !IDEMPOTENCY_KEY_RE.test(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
      { field: 'Idempotency-Key', reason: raw ? 'invalid' : 'required' },
    ])
  }
  return raw
}

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')
}

function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString()
}

const JOB_COLUMNS = `id, user_id, type, status, progress, payload, result, error_code, error_message,
  attempt, max_attempts, run_after, started_at, finished_at, created_at, updated_at`

function jobToResponse(
  job: JobRow,
  result: Record<string, unknown> | null = job.result,
): JobResponse {
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    progress: job.progress,
    attempt: job.attempt,
    max_attempts: job.max_attempts,
    run_after: iso(job.run_after)!,
    started_at: iso(job.started_at),
    finished_at: iso(job.finished_at),
    error_code: job.error_code,
    error_message: job.error_message,
    result,
    created_at: iso(job.created_at)!,
    updated_at: iso(job.updated_at)!,
  }
}

export interface DataRightsServiceDeps {
  pool: Pool
  audit: AuditService
  storage: ObjectStorage
  queue: DataJobQueue
  auth: AuthService
}

export class DataRightsService {
  private readonly pool: Pool
  private readonly audit: AuditService
  private readonly storage: ObjectStorage
  private readonly queue: DataJobQueue
  private readonly auth: AuthService

  constructor(deps: DataRightsServiceDeps) {
    this.pool = deps.pool
    this.audit = deps.audit
    this.storage = deps.storage
    this.queue = deps.queue
    this.auth = deps.auth
  }

  private async withUserContext<T>(
    userId: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect()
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

  private async wake(jobId: string, userId: string, type: DataJobType): Promise<void> {
    await this.queue.enqueue({ jobId, userId, type, attempt: 0 })
  }

  private async createJob(input: {
    userId: string
    scope: string
    types: DataJobType[]
    idempotencyKey: string
    requestHash: string
    payload: Record<string, unknown>
    maxAttempts?: number
    jobType?: DataJobType
    checkQuota?: (client: PoolClient) => Promise<void>
  }): Promise<{ job: JobResponse; created: boolean }> {
    const idempotencyKey = parseIdempotencyKey(input.idempotencyKey)
    let created = false
    const job = await this.withUserContext(input.userId, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `${input.userId}:${input.scope}:${idempotencyKey}`,
      ])
      const existing = await client.query<JobRow>(
        `SELECT ${JOB_COLUMNS}
         FROM async_jobs
         WHERE user_id = $1 AND type = ANY($2::async_job_type[])
           AND payload->>'idempotency_key' = $3
           AND created_at > now() - interval '24 hours'
         ORDER BY created_at DESC
         LIMIT 1`,
        [input.userId, input.types, idempotencyKey],
      )
      const prior = existing.rows[0]
      if (prior) {
        const priorHash = prior.payload?.request_hash
        if (priorHash !== input.requestHash) {
          throw new AppError(409, 'CONFLICT', '幂等键已用于不同请求')
        }
        return jobToResponse(prior)
      }
      if (input.checkQuota) await input.checkQuota(client)
      const payload = {
        ...input.payload,
        idempotency_key: idempotencyKey,
        request_hash: input.requestHash,
      }
      const inserted = await client.query<JobRow>(
        `INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)
         VALUES ($1, $2::async_job_type, 'queued', $3::jsonb, $4)
         RETURNING ${JOB_COLUMNS}`,
        [
          input.userId,
          input.jobType ?? input.types[0],
          JSON.stringify(payload),
          input.maxAttempts ?? 3,
        ],
      )
      const row = inserted.rows[0]
      if (!row) throw new Error('insert async job returned no row')
      created = true
      return jobToResponse(row)
    })
    if (created) {
      await this.wake(job.id, input.userId, (input.jobType ?? input.types[0])!)
    }
    return { job, created }
  }

  async createExport(
    userId: string,
    rawBody: unknown,
    idempotencyKeyRaw: string | undefined,
    context: RequestContext,
  ): Promise<JobResponse> {
    const parsed = exportBodySchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    const types = [...new Set(input.types)].sort()
    const knowledgeBaseIds = [...new Set(input.knowledge_base_ids ?? [])].sort()
    if (knowledgeBaseIds.length > 0 && !types.includes('knowledge_base')) {
      throw new AppError(400, 'VALIDATION_ERROR', '指定知识库导出时必须包含 knowledge_base 类型', [
        { field: 'knowledge_base_ids', reason: 'requires_knowledge_base_type' },
      ])
    }
    const includeOriginalFiles = input.include_original_files === true
    const idempotencyKey = parseIdempotencyKey(idempotencyKeyRaw)
    const jobType: DataJobType =
      types.length === 1 && types[0] === 'knowledge_base' ? 'kb_export' : 'user_export'
    const normalized = {
      types,
      include_original_files: includeOriginalFiles,
      ...(knowledgeBaseIds.length > 0 ? { knowledge_base_ids: knowledgeBaseIds } : {}),
    }
    const { job, created } = await this.createJob({
      userId,
      scope: 'exports',
      types: ['user_export', 'kb_export'],
      jobType,
      idempotencyKey,
      requestHash: sha256(normalized),
      payload: normalized,
      checkQuota: async (client) => {
        const quota = await client.query<{ total: number; earliest: Date | null; db_now: Date }>(
          `SELECT count(*)::int AS total, min(created_at) AS earliest, now() AS db_now
             FROM async_jobs
             WHERE user_id = $1 AND type IN ('user_export', 'kb_export')
               AND created_at > now() - make_interval(hours => $2)`,
          [userId, EXPORT_RATE_WINDOW_HOURS],
        )
        const row = quota.rows[0]
        if ((row?.total ?? 0) >= EXPORT_DAILY_LIMIT) {
          const earliest = row?.earliest ? new Date(row.earliest).getTime() : Date.now()
          const dbNow = row?.db_now ? new Date(row.db_now).getTime() : Date.now()
          const retryAfter = Math.max(
            1,
            Math.ceil((EXPORT_RATE_WINDOW_HOURS * 3600 * 1000 - (dbNow - earliest)) / 1000),
          )
          throw new AppError(
            429,
            'RATE_LIMITED',
            '导出任务过于频繁，请稍后再试',
            { scope: 'export_rate_limit', retry_after: retryAfter },
            retryAfter,
          )
        }
      },
    })
    if (created) {
      await this.audit.log({
        userId,
        category: '账号',
        action: 'export_requested',
        result: 'success',
        requestId: context.requestId,
        target: job.id,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: {
          job_type: jobType,
          types,
          include_original_files: includeOriginalFiles,
          knowledge_base_ids: knowledgeBaseIds,
        },
      })
    }
    return job
  }

  async createAuditExport(
    userId: string,
    rawBody: unknown,
    idempotencyKeyRaw: string | undefined,
    context: RequestContext,
  ): Promise<JobResponse> {
    const retentionDays = await this.withUserContext(userId, async (client) => {
      const res = await client.query<{ audit_retention_days: number }>(
        'SELECT audit_retention_days FROM user_settings WHERE user_id = $1',
        [userId],
      )
      return res.rows[0]?.audit_retention_days ?? AUDIT_DEFAULT_RETENTION_DAYS
    })
    const filter: AuditFilter = parseAuditFilterInput(rawBody ?? {}, retentionDays)
    const idempotencyKey = parseIdempotencyKey(idempotencyKeyRaw)
    const normalized = {
      range: filter.range,
      category: filter.category ?? null,
      q: filter.q ?? null,
    }
    const { job, created } = await this.createJob({
      userId,
      scope: 'audit-logs/export',
      types: ['audit_export'],
      idempotencyKey,
      requestHash: sha256(normalized),
      payload: {
        range: filter.range,
        ...(filter.category ? { category: filter.category } : {}),
        ...(filter.q ? { q: filter.q } : {}),
      },
    })
    if (created) {
      await this.audit.log({
        userId,
        category: '账号',
        action: 'audit_export_requested',
        result: 'success',
        requestId: context.requestId,
        target: job.id,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { job_type: 'audit_export', range: filter.range },
      })
    }
    return job
  }

  async createUsageExport(
    userId: string,
    rawBody: unknown,
    idempotencyKeyRaw: string | undefined,
    context: RequestContext,
  ): Promise<JobResponse> {
    const parsed = usageExportBodySchema.safeParse(rawBody ?? {})
    if (!parsed.success) throw zodError(parsed.error)
    const filter = parsed.data
    const idempotencyKey = parseIdempotencyKey(idempotencyKeyRaw)
    const normalized = {
      range: filter.range,
      model: filter.model ?? null,
      source: filter.source ?? null,
    }
    const { job, created } = await this.createJob({
      userId,
      scope: 'usage/export',
      types: ['usage_export'],
      idempotencyKey,
      requestHash: sha256(normalized),
      payload: {
        range: filter.range,
        ...(filter.model ? { model: filter.model } : {}),
        ...(filter.source ? { source: filter.source } : {}),
      },
    })
    if (created) {
      await this.audit.log({
        userId,
        category: '用量统计',
        action: 'usage_export_requested',
        result: 'success',
        requestId: context.requestId,
        target: job.id,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { job_type: 'usage_export', range: filter.range },
      })
    }
    return job
  }

  async createImport(
    userId: string,
    rawBody: unknown,
    idempotencyKeyRaw: string | undefined,
    context: RequestContext,
  ): Promise<JobResponse> {
    const parsed = importBodySchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const fileId = parsed.data.file_id
    const idempotencyKey = parseIdempotencyKey(idempotencyKeyRaw)
    const file = await this.withUserContext(userId, async (client) => {
      const res = await client.query<{
        id: string
        purpose: string
        status: string
        size_bytes: string
      }>(
        `SELECT id, purpose, status, size_bytes
         FROM files
         WHERE id = $1 AND user_id = $2`,
        [fileId, userId],
      )
      return res.rows[0]
    })
    if (!file) throw new AppError(404, 'NOT_FOUND', '文件不存在')
    if (file.purpose !== 'backup' || file.status !== 'ready') {
      throw new AppError(400, 'VALIDATION_ERROR', '备份文件不可用于导入', [
        { field: 'file_id', reason: 'invalid_file' },
      ])
    }
    if (Number(file.size_bytes) > MAX_ARCHIVE_TOTAL_BYTES) {
      throw new AppError(400, 'VALIDATION_ERROR', '备份文件超过大小限制', [
        { field: 'file_id', reason: 'too_large' },
      ])
    }
    const normalized = { file_id: fileId }
    const { job, created } = await this.createJob({
      userId,
      scope: 'imports',
      types: ['backup_import'],
      idempotencyKey,
      requestHash: sha256(normalized),
      payload: normalized,
    })
    if (created) {
      await this.audit.log({
        userId,
        category: '账号',
        action: 'import_requested',
        result: 'success',
        requestId: context.requestId,
        target: job.id,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { job_type: 'backup_import', file_id: fileId },
      })
    }
    return job
  }

  async createBusinessClear(
    userId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<{ job_id: string }> {
    const parsed = businessClearBodySchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    await this.auth.verifyEmailCodeForUser(userId, parsed.data.code, 'clear_business')
    let created = false
    const jobId = await this.withUserContext(userId, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `${userId}:data_clear`,
      ])
      const active = await client.query(
        `SELECT id FROM async_jobs
         WHERE user_id = $1 AND type = 'data_clear' AND status IN ('queued', 'running')
         LIMIT 1`,
        [userId],
      )
      if (active.rowCount) {
        throw new AppError(409, 'CONFLICT', '已有清空业务数据任务正在执行，请稍候')
      }
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO async_jobs (user_id, type, status, progress, payload, max_attempts)
         VALUES ($1, 'data_clear', 'queued', 0, $2::jsonb, 3)
         RETURNING id`,
        [userId, JSON.stringify({ requested_at: new Date().toISOString() })],
      )
      const id = inserted.rows[0]?.id
      if (!id) throw new Error('insert data_clear job returned no row')
      created = true
      return id
    })
    if (created) {
      await this.queue.enqueue({ jobId, userId, type: 'data_clear', attempt: 0 })
      await this.audit.log({
        userId,
        category: '账号',
        action: 'data_clear_requested',
        result: 'success',
        requestId: context.requestId,
        target: jobId,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { job_type: 'data_clear', job_id: jobId },
      })
    }
    return { job_id: jobId }
  }

  async getJob(userId: string, jobId: string): Promise<JobResponse> {
    if (!UUID_RE.test(jobId)) throw new AppError(404, 'NOT_FOUND', '任务不存在')
    const found = await this.withUserContext(userId, async (client) => {
      const jobRes = await client.query<JobRow>(
        `SELECT ${JOB_COLUMNS}
         FROM async_jobs
         WHERE id = $1 AND user_id = $2`,
        [jobId, userId],
      )
      const job = jobRes.rows[0]
      if (!job) return null
      let file: FileRow | null = null
      if (
        job.status === 'succeeded' &&
        ['user_export', 'kb_export', 'audit_export'].includes(job.type) &&
        typeof job.result?.file_id === 'string' &&
        UUID_RE.test(job.result.file_id)
      ) {
        const fileRes = await client.query<FileRow>(
          `SELECT id, object_key, status, expires_at
           FROM files
           WHERE id = $1 AND user_id = $2`,
          [job.result.file_id, userId],
        )
        file = fileRes.rows[0] ?? null
      }
      return { job, file }
    })
    if (!found) throw new AppError(404, 'NOT_FOUND', '任务不存在')
    const { job, file } = found
    let result = job.result ? { ...job.result } : null
    if (
      job.status === 'succeeded' &&
      result &&
      ['user_export', 'kb_export', 'audit_export'].includes(job.type)
    ) {
      const active =
        file &&
        file.status === 'ready' &&
        file.expires_at &&
        new Date(file.expires_at).getTime() > Date.now()
      if (active && file) {
        const url = await this.storage.presignedGetUrl(file.object_key, DOWNLOAD_URL_TTL_SECONDS)
        result = {
          ...result,
          download_url: url,
          download_url_expires_at: new Date(
            Date.now() + DOWNLOAD_URL_TTL_SECONDS * 1000,
          ).toISOString(),
          expired: false,
        }
      } else if ('file_id' in result) {
        const copy = { ...result }
        delete copy.download_url
        delete copy.download_url_expires_at
        result = { ...copy, expired: true }
      }
    }
    return jobToResponse(job, result)
  }
}
