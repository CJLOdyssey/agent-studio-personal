import { createHash } from 'node:crypto'
import type { Logger } from 'pino'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import type { ObjectStorage } from '../infra/object-storage.js'
import { isUuid, nextDocumentName, normalizeDocumentName, validateKbName } from './kb_validation.js'

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,64}$/

const createKbSchema = z
  .object({
    name: z.string().max(200),
    description: z.string().max(400).nullable().optional(),
    folder_id: z.string().uuid().nullable().optional(),
    embedding_model_id: z.string().uuid(),
    agent_model_id: z.string().uuid().nullable().optional(),
    vlm_model_id: z.string().uuid().nullable().optional(),
  })
  .strict()

const createDocumentSchema = z
  .object({
    file_id: z.string().uuid(),
    name: z.string().max(400).optional(),
    chunk_mode: z.enum(['auto', 'custom', 'qa']).optional(),
    chunk_size: z.number().int().optional(),
    chunk_overlap: z.number().int().optional(),
  })
  .strict()

export interface RequestContext {
  requestId: string
  ip?: string
  userAgent?: string
}

export interface KnowledgeBaseView {
  id: string
  name: string
  description: string | null
  folder_id: string | null
  embedding_model_id: string
  agent_model_id: string | null
  vlm_model_id: string | null
  status: 'ready' | 'reindexing'
  reindex_from_model_id: string | null
  reindex_job_id: string | null
  document_count: number
  chunk_count: number
  created_at: string
  updated_at: string
}

export interface DocumentView {
  id: string
  kb_id: string
  name: string
  file_id: string | null
  size_bytes: number
  source_type: 'upload' | 'blank' | 'csv_import' | 'backup_import'
  status: 'pending' | 'processing' | 'indexed' | 'failed'
  enabled: boolean
  chunk_mode: 'auto' | 'custom' | 'qa'
  chunk_size: number | null
  chunk_overlap: number | null
  chunk_count: number
  char_count: number
  error_code: string | null
  error_message: string | null
  progress: number
  generation: number
  created_at: string
  updated_at: string
}

interface KnowledgeBaseRow {
  id: string
  name: string
  description: string | null
  folder_id: string | null
  embedding_model_id: string
  agent_model_id: string | null
  vlm_model_id: string | null
  status: 'ready' | 'reindexing'
  reindex_from_model_id: string | null
  reindex_job_id: string | null
  document_count: number | string
  chunk_count: number | string
  created_at: Date
  updated_at: Date
}

interface DocumentRow {
  id: string
  kb_id: string
  name: string
  file_id: string | null
  size_bytes: string | number
  source_type: DocumentView['source_type']
  status: DocumentView['status']
  enabled: boolean
  chunk_mode: DocumentView['chunk_mode']
  chunk_size: number | null
  chunk_overlap: number | null
  chunk_count: number | string
  char_count: number | string
  error_code: string | null
  error_message: string | null
  progress?: number | string
  generation: number
  created_at: Date
  updated_at: Date
}

interface KnowledgeBasesServiceDeps {
  pool: Pool
  storage: ObjectStorage
  audit: AuditService
  logger?: Logger
}

const KB_COLUMNS = `
  kb.id, kb.name, kb.description, kb.folder_id, kb.embedding_model_id,
  kb.agent_model_id, kb.vlm_model_id, kb.status, kb.reindex_from_model_id,
  kb.reindex_job_id,
  (SELECT count(*)::int FROM kb_documents d
     WHERE d.kb_id = kb.id AND d.user_id = kb.user_id) AS document_count,
  (SELECT COALESCE(sum(d.chunk_count), 0)::int FROM kb_documents d
     WHERE d.kb_id = kb.id AND d.user_id = kb.user_id) AS chunk_count,
  kb.created_at, kb.updated_at`

const DOCUMENT_COLUMNS = `
  id, kb_id, name, file_id, size_bytes, source_type, status, enabled, chunk_mode,
  chunk_size, chunk_overlap, chunk_count, char_count, error_code, error_message,
  generation, created_at, updated_at`

const DOCUMENT_SELECT_COLUMNS = `
  d.id, d.kb_id, d.name, d.file_id, d.size_bytes, d.source_type, d.status, d.enabled,
  d.chunk_mode, d.chunk_size, d.chunk_overlap, d.chunk_count, d.char_count,
  d.error_code, d.error_message, d.generation, d.created_at, d.updated_at,
  COALESCE((
    SELECT j.progress
    FROM async_jobs j
    WHERE j.user_id = d.user_id AND j.type = 'kb_ingest'
      AND j.payload->>'document_id' = d.id::text
    ORDER BY j.created_at DESC, j.id DESC
    LIMIT 1
  ), CASE d.status WHEN 'indexed' THEN 100 ELSE 0 END)::int AS progress`

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function zodError(error: z.ZodError): AppError {
  return new AppError(
    400,
    'VALIDATION_ERROR',
    '请求参数不正确',
    error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      reason: issue.code,
      message: issue.message,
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

function hasControlChars(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.codePointAt(0) ?? 0
    return code <= 0x1f || code === 0x7f
  })
}

function encodeCursor(updatedAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ u: iso(updatedAt), id }), 'utf8').toString('base64url')
}

function decodeCursor(raw: string | undefined): { updatedAt: string; id: string } | null {
  if (raw === undefined || raw === '') return null
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      u?: unknown
      id?: unknown
    }
    if (typeof parsed.u !== 'string' || typeof parsed.id !== 'string' || !isUuid(parsed.id)) {
      throw new Error('invalid cursor')
    }
    if (Number.isNaN(Date.parse(parsed.u))) throw new Error('invalid cursor')
    return { updatedAt: parsed.u, id: parsed.id }
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', '分页游标无效', [
      { field: 'cursor', reason: 'invalid' },
    ])
  }
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 20
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new AppError(400, 'VALIDATION_ERROR', 'limit 必须在 1–100 之间', [
      { field: 'limit', reason: 'out_of_range' },
    ])
  }
  return parsed
}

function mapKnowledgeBase(row: KnowledgeBaseRow): KnowledgeBaseView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    folder_id: row.folder_id,
    embedding_model_id: row.embedding_model_id,
    agent_model_id: row.agent_model_id,
    vlm_model_id: row.vlm_model_id,
    status: row.status,
    reindex_from_model_id: row.reindex_from_model_id,
    reindex_job_id: row.reindex_job_id,
    document_count: Number(row.document_count),
    chunk_count: Number(row.chunk_count),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

function mapDocument(row: DocumentRow): DocumentView {
  return {
    id: row.id,
    kb_id: row.kb_id,
    name: row.name,
    file_id: row.file_id,
    size_bytes: Number(row.size_bytes),
    source_type: row.source_type,
    status: row.status,
    enabled: row.enabled,
    chunk_mode: row.chunk_mode,
    chunk_size: row.chunk_size,
    chunk_overlap: row.chunk_overlap,
    chunk_count: Number(row.chunk_count),
    char_count: Number(row.char_count),
    error_code: row.error_code,
    error_message: row.error_message,
    progress: Number(row.progress ?? (row.status === 'indexed' ? 100 : 0)),
    generation: row.generation,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

export class KnowledgeBasesService {
  private readonly pool: Pool
  private readonly storage: ObjectStorage
  private readonly audit: AuditService
  private readonly logger?: Logger

  constructor(deps: KnowledgeBasesServiceDeps) {
    this.pool = deps.pool
    this.storage = deps.storage
    this.audit = deps.audit
    this.logger = deps.logger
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

  private async validateModel(
    client: PoolClient,
    userId: string,
    modelId: string,
    field: string,
    requiredType: 'embedding' | 'chat',
    requireVision = false,
  ): Promise<void> {
    const result = await client.query<{
      type: string
      status: string
      key_status: string
      has_vision: boolean
    }>(
      `SELECT m.type, m.status, p.key_status,
              COALESCE((m.capabilities->>'supports_vision')::boolean, false) AS has_vision
       FROM models m
       JOIN providers p ON p.id = m.provider_id AND p.user_id = m.user_id
       WHERE m.id = $1 AND m.user_id = $2`,
      [modelId, userId],
    )
    const model = result.rows[0]
    if (
      !model ||
      model.type !== requiredType ||
      model.status !== 'enabled' ||
      model.key_status !== 'active' ||
      (requireVision && !model.has_vision)
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', '所选模型不可用', [
        { field, reason: requireVision ? 'invalid_vision_model' : `invalid_${requiredType}_model` },
      ])
    }
  }

  async createKnowledgeBase(
    userId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<KnowledgeBaseView> {
    const parsed = createKbSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    const nameError = validateKbName(input.name)
    if (nameError) {
      throw new AppError(400, 'VALIDATION_ERROR', nameError, [{ field: 'name', reason: 'invalid' }])
    }
    const name = input.name.trim()
    const description =
      input.description === undefined || input.description === null
        ? null
        : input.description.trim()
    if (description !== null) {
      if (hasControlChars(description)) {
        throw new AppError(400, 'VALIDATION_ERROR', '知识库描述不能包含控制字符', [
          { field: 'description', reason: 'invalid' },
        ])
      }
      if (Array.from(description).length > 200) {
        throw new AppError(400, 'VALIDATION_ERROR', '知识库描述不能超过 200 个字符', [
          { field: 'description', reason: 'too_long' },
        ])
      }
    }

    const created = await this.withUserContext(userId, async (client) => {
      if (input.folder_id) {
        const folder = await client.query(
          'SELECT id FROM kb_folders WHERE id = $1 AND user_id = $2',
          [input.folder_id, userId],
        )
        if (!folder.rowCount) {
          throw new AppError(400, 'VALIDATION_ERROR', '文件夹不存在或无权访问', [
            { field: 'folder_id', reason: 'invalid' },
          ])
        }
      }
      await this.validateModel(
        client,
        userId,
        input.embedding_model_id,
        'embedding_model_id',
        'embedding',
      )
      if (input.agent_model_id) {
        await this.validateModel(client, userId, input.agent_model_id, 'agent_model_id', 'chat')
      }
      if (input.vlm_model_id) {
        await this.validateModel(client, userId, input.vlm_model_id, 'vlm_model_id', 'chat', true)
      }
      try {
        const inserted = await client.query<KnowledgeBaseRow>(
          `WITH inserted AS (
               INSERT INTO knowledge_bases
                 (user_id, folder_id, name, description, embedding_model_id, agent_model_id, vlm_model_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7)
               RETURNING *
             )
             SELECT ${KB_COLUMNS} FROM inserted kb`,
          [
            userId,
            input.folder_id ?? null,
            name,
            description === null || description === '' ? null : description,
            input.embedding_model_id,
            input.agent_model_id ?? null,
            input.vlm_model_id ?? null,
          ],
        )
        return mapKnowledgeBase(inserted.rows[0]!)
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError(409, 'CONFLICT', '知识库名称已存在', [
            { field: 'name', reason: 'duplicate' },
          ])
        }
        throw err
      }
    })
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.create',
      result: 'success',
      requestId: context.requestId,
      target: created.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { kb_id: created.id },
    })
    return created
  }

  async listKnowledgeBases(
    userId: string,
    query: Record<string, unknown>,
  ): Promise<{ items: KnowledgeBaseView[]; next_cursor: string | null }> {
    const q = typeof query.q === 'string' ? query.q.trim() : ''
    if (q.length > 80) {
      throw new AppError(400, 'VALIDATION_ERROR', '搜索词不能超过 80 个字符', [
        { field: 'q', reason: 'too_long' },
      ])
    }
    const folderId = typeof query.folder_id === 'string' ? query.folder_id : undefined
    if (folderId && !isUuid(folderId)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'folder_id 格式不正确', [
        { field: 'folder_id', reason: 'invalid' },
      ])
    }
    const sort = typeof query.sort === 'string' ? query.sort : 'updated_at:desc'
    if (!['updated_at:desc', 'updated_at:asc', 'created_at:desc'].includes(sort)) {
      throw new AppError(400, 'VALIDATION_ERROR', '排序参数不支持', [
        { field: 'sort', reason: 'invalid' },
      ])
    }
    const limit = parseLimit(typeof query.limit === 'string' ? query.limit : undefined)
    const cursor = decodeCursor(typeof query.cursor === 'string' ? query.cursor : undefined)

    const rows = await this.withUserContext(userId, async (client) => {
      const where: string[] = ['kb.user_id = $1']
      const values: unknown[] = [userId]
      if (folderId) {
        values.push(folderId)
        where.push(`kb.folder_id = $${values.length}`)
      }
      if (q) {
        values.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`)
        where.push(`kb.name ILIKE $${values.length} ESCAPE '\\'`)
      }
      const sortColumn = sort.startsWith('created_at') ? 'kb.created_at' : 'kb.updated_at'
      const descending = sort.endsWith(':desc')
      if (cursor) {
        values.push(cursor.updatedAt, cursor.id)
        const p1 = values.length - 1
        const p2 = values.length
        where.push(
          `(${sortColumn}, kb.id) ${descending ? '<' : '>'} ($${p1}::timestamptz, $${p2}::uuid)`,
        )
      }
      values.push(limit + 1)
      const res = await client.query<KnowledgeBaseRow>(
        `SELECT ${KB_COLUMNS}
         FROM knowledge_bases kb
         WHERE ${where.join(' AND ')}
         ORDER BY ${sortColumn} ${descending ? 'DESC' : 'ASC'}, kb.id ${descending ? 'DESC' : 'ASC'}
         LIMIT $${values.length}`,
        values,
      )
      return res.rows
    })
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    const last = page[page.length - 1]
    const cursorDate = sort.startsWith('created_at') ? last?.created_at : last?.updated_at
    return {
      items: page.map(mapKnowledgeBase),
      next_cursor: hasMore && last && cursorDate ? encodeCursor(cursorDate, last.id) : null,
    }
  }

  async getKnowledgeBase(userId: string, kbId: string): Promise<KnowledgeBaseView> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<KnowledgeBaseRow>(
        `SELECT ${KB_COLUMNS}
         FROM knowledge_bases kb
         WHERE kb.id = $1 AND kb.user_id = $2`,
        [kbId, userId],
      )
      return res.rows[0]
    })
    if (!row) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    return mapKnowledgeBase(row)
  }

  async createDocument(
    userId: string,
    kbId: string,
    rawBody: unknown,
    rawIdempotencyKey: string | undefined,
    context: RequestContext,
  ): Promise<DocumentView> {
    const idempotencyKey = parseIdempotencyKey(rawIdempotencyKey)
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const parsed = createDocumentSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    const chunkMode = input.chunk_mode ?? 'auto'
    let chunkSize: number | null = null
    let chunkOverlap: number | null = null
    if (chunkMode === 'custom') {
      chunkSize = input.chunk_size ?? 800
      chunkOverlap = input.chunk_overlap ?? 0
      if (!Number.isInteger(chunkSize) || chunkSize < 200 || chunkSize > 4000) {
        throw new AppError(400, 'VALIDATION_ERROR', 'chunk_size 必须在 200–4000 之间', [
          { field: 'chunk_size', reason: 'out_of_range' },
        ])
      }
      if (
        !Number.isInteger(chunkOverlap) ||
        chunkOverlap < 0 ||
        chunkOverlap > Math.min(500, Math.floor(chunkSize / 2))
      ) {
        throw new AppError(400, 'VALIDATION_ERROR', 'chunk_overlap 超出允许范围', [
          { field: 'chunk_overlap', reason: 'out_of_range' },
        ])
      }
    } else if (input.chunk_size !== undefined || input.chunk_overlap !== undefined) {
      throw new AppError(400, 'VALIDATION_ERROR', '仅 custom 模式可指定 chunk_size/chunk_overlap', [
        { field: 'chunk_mode', reason: 'invalid_chunk_options' },
      ])
    }
    const normalized = {
      file_id: input.file_id,
      name: input.name ?? null,
      chunk_mode: chunkMode,
      chunk_size: chunkSize,
      chunk_overlap: chunkOverlap,
    }
    const requestHash = sha256(normalized)

    const result = await this.withUserContext(userId, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `${userId}:kb-documents:${idempotencyKey}`,
      ])
      const existingJob = await client.query<{
        payload: { document_id?: string; request_hash?: string }
      }>(
        `SELECT payload
         FROM async_jobs
         WHERE user_id = $1 AND type = 'kb_ingest'
           AND payload->>'idempotency_key' = $2
           AND created_at > now() - interval '24 hours'
         ORDER BY created_at DESC
         LIMIT 1`,
        [userId, idempotencyKey],
      )
      const priorJob = existingJob.rows[0]
      if (priorJob) {
        if (priorJob.payload.request_hash !== requestHash) {
          throw new AppError(409, 'CONFLICT', '幂等键已用于不同请求')
        }
        const priorId = priorJob.payload.document_id
        if (!priorId || !isUuid(priorId)) {
          throw new AppError(409, 'CONFLICT', '幂等请求对应的文档不存在')
        }
        const prior = await client.query<DocumentRow>(
          `SELECT ${DOCUMENT_COLUMNS}
           FROM kb_documents
           WHERE id = $1 AND user_id = $2`,
          [priorId, userId],
        )
        if (!prior.rows[0]) {
          throw new AppError(
            409,
            'CONFLICT',
            '幂等请求对应的文档已不存在，请使用新的 Idempotency-Key',
          )
        }
        return { document: mapDocument(prior.rows[0]), created: false }
      }

      const kb = await client.query<{ id: string }>(
        'SELECT id FROM knowledge_bases WHERE id = $1 AND user_id = $2 FOR UPDATE',
        [kbId, userId],
      )
      if (!kb.rowCount) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')

      const fileRes = await client.query<{
        id: string
        original_name: string
        size_bytes: string | number
        status: string
        purpose: string
      }>(
        `SELECT id, original_name, size_bytes, status, purpose
         FROM files
         WHERE id = $1 AND user_id = $2`,
        [input.file_id, userId],
      )
      const file = fileRes.rows[0]
      if (!file || file.purpose !== 'kb_document' || file.status !== 'ready') {
        throw new AppError(400, 'VALIDATION_ERROR', '文件不存在、已失效或不可用', [
          { field: 'file_id', reason: 'unavailable' },
        ])
      }
      const linked = await client.query(
        'SELECT id FROM kb_documents WHERE file_id = $1 AND user_id = $2',
        [file.id, userId],
      )
      if (linked.rowCount) {
        throw new AppError(409, 'CONFLICT', '该文件已关联到其他文档', [
          { field: 'file_id', reason: 'already_linked' },
        ])
      }
      const normalizedName = normalizeDocumentName(input.name, file.original_name)
      if (!normalizedName.name) {
        throw new AppError(400, 'VALIDATION_ERROR', normalizedName.error ?? '文档名称不合法', [
          { field: 'name', reason: 'invalid' },
        ])
      }
      const existingNamesRes = await client.query<{ normalized: string }>(
        'SELECT lower(btrim(name)) AS normalized FROM kb_documents WHERE kb_id = $1 AND user_id = $2',
        [kbId, userId],
      )
      const existingNames = new Set(existingNamesRes.rows.map((row) => row.normalized))
      const finalName = nextDocumentName(normalizedName.name, existingNames)
      let doc: DocumentRow
      try {
        const insertedDoc = await client.query<DocumentRow>(
          `INSERT INTO kb_documents
             (user_id, kb_id, file_id, name, source_type, size_bytes, status, enabled,
              chunk_mode, chunk_size, chunk_overlap)
           VALUES ($1, $2, $3, $4, 'upload', $5, 'pending', true, $6, $7, $8)
           RETURNING ${DOCUMENT_COLUMNS}`,
          [
            userId,
            kbId,
            file.id,
            finalName,
            Number(file.size_bytes),
            chunkMode,
            chunkSize,
            chunkOverlap,
          ],
        )
        doc = insertedDoc.rows[0]!
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError(409, 'CONFLICT', '该文件已关联到其他文档', [
            { field: 'file_id', reason: 'already_linked' },
          ])
        }
        throw err
      }
      const job = await client.query<{ id: string }>(
        `INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)
         VALUES ($1, 'kb_ingest', 'queued', $2::jsonb, 3)
         RETURNING id`,
        [
          userId,
          JSON.stringify({
            document_id: doc.id,
            kb_id: kbId,
            idempotency_key: idempotencyKey,
            request_hash: requestHash,
          }),
        ],
      )
      const jobId = job.rows[0]!.id
      await client.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
         VALUES ('kb_document', $1, 'kb.document.ingest', $2::jsonb)`,
        [doc.id, JSON.stringify({ job_id: jobId, document_id: doc.id, kb_id: kbId })],
      )
      return { document: mapDocument(doc), created: true }
    })

    if (result.created) {
      await this.audit.log({
        userId,
        category: '知识库与资源',
        action: 'kb.document.create',
        result: 'success',
        requestId: context.requestId,
        target: result.document.name,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { kb_id: kbId, document_id: result.document.id },
      })
    }
    return result.document
  }

  async listDocuments(
    userId: string,
    kbId: string,
    query: Record<string, unknown>,
  ): Promise<{ items: DocumentView[]; next_cursor: string | null }> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const limit = parseLimit(typeof query.limit === 'string' ? query.limit : undefined)
    const cursor = decodeCursor(typeof query.cursor === 'string' ? query.cursor : undefined)
    const rows = await this.withUserContext(userId, async (client) => {
      const kb = await client.query(
        'SELECT id FROM knowledge_bases WHERE id = $1 AND user_id = $2',
        [kbId, userId],
      )
      if (!kb.rowCount) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
      const values: unknown[] = [userId, kbId]
      let cursorClause = ''
      if (cursor) {
        values.push(cursor.updatedAt, cursor.id)
        cursorClause = `AND (d.created_at, d.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`
      }
      values.push(limit + 1)
      const res = await client.query<DocumentRow>(
        `SELECT ${DOCUMENT_SELECT_COLUMNS}
         FROM kb_documents d
         WHERE d.user_id = $1 AND d.kb_id = $2 ${cursorClause}
         ORDER BY d.created_at DESC, d.id DESC
         LIMIT $${values.length}`,
        values,
      )
      return res.rows
    })
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    const last = page[page.length - 1]
    return {
      items: page.map(mapDocument),
      next_cursor: hasMore && last ? encodeCursor(last.created_at, last.id) : null,
    }
  }

  async getDocument(userId: string, documentId: string): Promise<DocumentView> {
    if (!isUuid(documentId)) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<DocumentRow>(
        `SELECT ${DOCUMENT_SELECT_COLUMNS}
         FROM kb_documents d
         WHERE d.id = $1 AND d.user_id = $2`,
        [documentId, userId],
      )
      return res.rows[0]
    })
    if (!row) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    return mapDocument(row)
  }

  async retryDocument(
    userId: string,
    documentId: string,
    context: RequestContext,
  ): Promise<DocumentView> {
    if (!isUuid(documentId)) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    const row = await this.withUserContext(userId, async (client) => {
      const docRes = await client.query<DocumentRow>(
        `SELECT ${DOCUMENT_COLUMNS}
         FROM kb_documents
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [documentId, userId],
      )
      const doc = docRes.rows[0]
      if (!doc) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
      if (doc.status !== 'failed' && doc.status !== 'indexed') {
        throw new AppError(409, 'CONFLICT', '文档正在处理中，请稍后再试')
      }
      const active = await client.query(
        `SELECT id FROM async_jobs
         WHERE user_id = $1 AND type = 'kb_ingest'
           AND status IN ('queued', 'running')
           AND payload->>'document_id' = $2
         LIMIT 1`,
        [userId, documentId],
      )
      if (active.rowCount) {
        throw new AppError(409, 'CONFLICT', '文档已有进行中的处理任务，请稍后再试')
      }
      if (doc.source_type !== 'upload' || !doc.file_id) {
        throw new AppError(409, 'CONFLICT', '当前文档类型暂不支持重试')
      }
      const fileRes = await client.query<{ status: string; purpose: string }>(
        'SELECT status, purpose FROM files WHERE id = $1 AND user_id = $2',
        [doc.file_id, userId],
      )
      const file = fileRes.rows[0]
      if (!file || file.status !== 'ready' || file.purpose !== 'kb_document') {
        throw new AppError(409, 'CONFLICT', '原始文件已不存在，请重新上传')
      }
      await client.query(
        'DELETE FROM kb_document_staging WHERE document_id = $1 AND user_id = $2',
        [documentId, userId],
      )
      try {
        await client.query(
          `INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)
           VALUES ($1, 'kb_ingest', 'queued', $2::jsonb, 3)`,
          [
            userId,
            JSON.stringify({
              document_id: documentId,
              kb_id: doc.kb_id,
              idempotency_key: `retry:${documentId}:${doc.generation + 1}`,
              request_hash: sha256(
                JSON.stringify({
                  retry: true,
                  document_id: documentId,
                  generation: doc.generation + 1,
                }),
              ),
            }),
          ],
        )
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError(409, 'CONFLICT', '文档已有进行中的处理任务，请稍后再试')
        }
        throw err
      }
      await client.query(
        `UPDATE kb_documents
         SET status = 'processing', error_code = NULL, error_message = NULL,
             chunk_count = 0, char_count = 0, generation = generation + 1, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [documentId, userId],
      )
      const job = await client.query<{ id: string }>(
        `SELECT id FROM async_jobs
         WHERE user_id = $1 AND type = 'kb_ingest'
           AND status = 'queued' AND payload->>'document_id' = $2`,
        [userId, documentId],
      )
      await client.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
         VALUES ('kb_document', $1, 'kb.document.ingest', $2::jsonb)`,
        [
          documentId,
          JSON.stringify({
            job_id: job.rows[0]!.id,
            document_id: documentId,
            kb_id: doc.kb_id,
          }),
        ],
      )
      const updated = await client.query<DocumentRow>(
        `SELECT ${DOCUMENT_SELECT_COLUMNS}
         FROM kb_documents d
         WHERE d.id = $1 AND d.user_id = $2`,
        [documentId, userId],
      )
      return updated.rows[0]!
    })
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.document.retry',
      result: 'success',
      requestId: context.requestId,
      target: row.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        kb_id: row.kb_id,
        document_id: row.id,
        generation: row.generation,
      },
    })
    return mapDocument(row)
  }

  async getDocumentErrorReport(
    userId: string,
    documentId: string,
  ): Promise<{ filename: string; content: string }> {
    if (!isUuid(documentId)) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<{
        id: string
        name: string
        status: string
        error_code: string | null
        error_message: string | null
        size_bytes: string | number
        generation: number
        updated_at: Date
        original_name: string | null
        job_attempt: number | null
        job_error_code: string | null
        job_error_message: string | null
      }>(
        `SELECT d.id, d.name, d.status, d.error_code, d.error_message, d.size_bytes,
                d.generation, d.updated_at, f.original_name,
                j.attempt AS job_attempt, j.error_code AS job_error_code,
                j.error_message AS job_error_message
         FROM kb_documents d
         LEFT JOIN files f ON f.id = d.file_id AND f.user_id = d.user_id
         LEFT JOIN LATERAL (
           SELECT attempt, error_code, error_message
           FROM async_jobs aj
           WHERE aj.user_id = d.user_id AND aj.type = 'kb_ingest'
             AND aj.payload->>'document_id' = d.id::text
           ORDER BY aj.created_at DESC, aj.id DESC
           LIMIT 1
         ) j ON true
         WHERE d.id = $1 AND d.user_id = $2`,
        [documentId, userId],
      )
      return res.rows[0] ?? null
    })
    if (!row) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    if (row.status !== 'failed') {
      throw new AppError(409, 'CONFLICT', '文档未处于失败状态，无需下载错误说明')
    }
    const code = row.error_code ?? row.job_error_code ?? 'UNKNOWN'
    const message = row.error_message ?? row.job_error_message ?? '文档处理失败'
    const guidance: Record<string, string> = {
      PARSE_EMPTY_TEXT:
        '文件未提取到可用文本，请确认不是扫描件/纯图片文档，或先执行 OCR 后再上传。',
      PARSE_CORRUPTED: '文件可能损坏或受密码保护，请用原始软件重新导出后重试。',
      UNSUPPORTED_FILE_TYPE:
        '请转换为受支持的格式（txt/md/csv/pdf/docx/xlsx/html/pptx）后重新上传。',
      PARSE_LIMIT_EXCEEDED: '请拆分工作表或减少单元格数量后重新上传。',
      INGEST_TIMEOUT: '请拆分或压缩文件后重试；如多次超时请联系支持。',
      STORAGE_ERROR: '请检查原始文件是否存在，稍后重试或重新上传。',
    }
    const content = [
      '# 文档解析失败说明',
      '',
      `- 文档名称：${row.name}`,
      `- 原始文件：${row.original_name ?? '未知'}`,
      `- 文件大小：${Number(row.size_bytes)} 字节`,
      `- 错误码：${code}`,
      `- 错误说明：${message}`,
      `- 失败时间：${iso(row.updated_at)}`,
      `- 文档代次：${row.generation}`,
      `- 处理尝试次数：${row.job_attempt ?? 0}`,
      '',
      '## 处理建议',
      '',
      guidance[code] ?? '请检查文件内容后重试，或重新上传文件。',
      '',
      '> 原始文件未被修改；可在知识库文档页点击“重试”重新解析。',
      '',
    ].join('\n')
    return { filename: `document-error-${row.id}.md`, content }
  }

  async deleteDocument(userId: string, documentId: string, context: RequestContext): Promise<void> {
    if (!isUuid(documentId)) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    const toClean = await this.withUserContext(userId, async (client) => {
      const docRes = await client.query<{
        id: string
        kb_id: string
        name: string
        file_id: string | null
      }>(
        `SELECT id, kb_id, name, file_id
         FROM kb_documents
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [documentId, userId],
      )
      const doc = docRes.rows[0]
      if (!doc) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
      let cleanup: { id: string; objectKey: string; fileId: string } | undefined
      if (doc.file_id) {
        const fileRes = await client.query<{ id: string; object_key: string }>(
          `SELECT id, object_key
           FROM files
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [doc.file_id, userId],
        )
        const file = fileRes.rows[0]
        if (file) {
          await client.query(`UPDATE files SET status = 'deleted' WHERE id = $1 AND user_id = $2`, [
            file.id,
            userId,
          ])
          const job = await client.query<{ id: string }>(
            `INSERT INTO cleanup_jobs (user_id, resource_type, resource_id, object_key, status)
             VALUES ($1, 'file', $2, $3, 'pending')
             RETURNING id`,
            [userId, file.id, file.object_key],
          )
          cleanup = { id: job.rows[0]!.id, objectKey: file.object_key, fileId: file.id }
        }
      }
      await client.query(
        `UPDATE async_jobs
         SET status = 'canceled', updated_at = now(), finished_at = now()
         WHERE user_id = $1 AND type = 'kb_ingest'
           AND payload->>'document_id' = $2
           AND status IN ('queued', 'running')`,
        [userId, doc.id],
      )
      await client.query(
        `DELETE FROM outbox
         WHERE aggregate_type = 'kb_document' AND aggregate_id = $1 AND status = 'pending'`,
        [doc.id],
      )
      await client.query('DELETE FROM kb_documents WHERE id = $1 AND user_id = $2', [
        doc.id,
        userId,
      ])
      return { doc, cleanup }
    })

    if (toClean.cleanup) {
      const cleanup = toClean.cleanup
      try {
        await this.storage.deleteObject(cleanup.objectKey)
        await this.withUserContext(userId, async (client) => {
          await client.query(
            `UPDATE cleanup_jobs
             SET status = 'succeeded', updated_at = now()
             WHERE id = $1 AND user_id = $2`,
            [cleanup.id, userId],
          )
        })
      } catch (err) {
        const message = err instanceof Error ? err.message.slice(0, 300) : 'object delete failed'
        this.logger?.warn(
          { cleanup_job_id: cleanup.id, file_id: cleanup.fileId, error: message },
          'object cleanup failed; queued for retry',
        )
        await this.withUserContext(userId, async (client) => {
          await client.query(
            `UPDATE cleanup_jobs
             SET status = 'pending', attempt = attempt + 1, last_error = $3,
                 next_run_at = now() + interval '5 minutes', updated_at = now()
             WHERE id = $1 AND user_id = $2`,
            [cleanup.id, userId, message],
          )
        }).catch(() => undefined)
      }
    }

    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.document.delete',
      result: 'success',
      requestId: context.requestId,
      target: toClean.doc.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { kb_id: toClean.doc.kb_id, document_id: toClean.doc.id },
    })
  }
}
