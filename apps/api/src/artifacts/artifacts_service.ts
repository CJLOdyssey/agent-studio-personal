import type { Pool, PoolClient } from 'pg'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import {
  ARTIFACT_VERSION_RETENTION,
  artifactCreateSchema,
  artifactNotFoundError,
  artifactUpdateSchema,
  artifactValidationError,
  artifactVersionNotFoundError,
  decodeArtifactCursor,
  deriveArtifactSummary,
  encodeArtifactCursor,
  escapeLike,
  isUuid,
  parseArtifactListQuery,
  parseArtifactRevisionParam,
  parseArtifactVersionHeader,
  parseArtifactVersionsQuery,
  zodErrorForArtifacts,
} from './artifacts_validation.js'

export interface ArtifactRequestContext {
  requestId: string
  ip?: string
  userAgent?: string
}

export interface ArtifactView {
  id: string
  name: string
  type: 'markdown'
  summary: string | null
  project_id: string | null
  project_name: string | null
  source_conversation_id: string | null
  source_conversation_title: string | null
  source_todo_id: string | null
  source_todo_title: string | null
  source_task_id: string | null
  source_task_name: string | null
  agent_id: string | null
  agent_name_snapshot: string | null
  revision: number
  version_count: number
  version: number
  content?: string
  created_at: string
  updated_at: string
}

export interface ArtifactVersionView {
  id: string
  artifact_id: string
  revision: number
  summary: string | null
  content_chars: number
  content?: string
  source: 'create' | 'edit' | 'restore' | 'import'
  created_at: string
}

export interface ArtifactDownload {
  artifact: ArtifactView
  filename: string
  content: string
}

interface ArtifactRow {
  id: string
  user_id: string
  project_id: string | null
  project_name: string | null
  source_conversation_id: string | null
  source_conversation_title: string | null
  source_todo_id: string | null
  source_todo_title: string | null
  source_task_id: string | null
  source_task_name: string | null
  agent_id: string | null
  agent_name_snapshot: string | null
  name: string
  type: 'markdown'
  revision: number
  summary: string | null
  content: string
  version: number
  version_count: number
  created_at: Date | string
  updated_at: Date | string
  cursor_ts?: string
}

interface ArtifactVersionRow {
  id: string
  artifact_id: string
  revision: number
  summary: string | null
  content_chars: number
  content?: string
  source: ArtifactVersionView['source']
  created_at: Date | string
}

const ARTIFACT_SELECT = `a.id, a.user_id, a.project_id, p.name AS project_name,
  a.source_conversation_id, c.title AS source_conversation_title,
  a.source_todo_id, td.title AS source_todo_title,
  a.source_task_id, st.name AS source_task_name,
  a.agent_id, a.agent_name_snapshot, a.name, a.type::text AS type,
  a.revision, a.summary, a.content, a.version, a.created_at, a.updated_at,
  (SELECT count(*)::int FROM artifact_versions av WHERE av.artifact_id = a.id) AS version_count,
  to_char(a.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
  FROM artifacts a
  LEFT JOIN projects p ON p.id = a.project_id AND p.user_id = a.user_id
  LEFT JOIN conversations c ON c.id = a.source_conversation_id AND c.user_id = a.user_id
  LEFT JOIN todos td ON td.id = a.source_todo_id AND td.user_id = a.user_id
  LEFT JOIN scheduled_tasks st ON st.id = a.source_task_id AND st.user_id = a.user_id`

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function mapArtifact(row: ArtifactRow, includeContent: boolean): ArtifactView {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    summary: row.summary,
    project_id: row.project_id,
    project_name: row.project_name,
    source_conversation_id: row.source_conversation_id,
    source_conversation_title: row.source_conversation_title,
    source_todo_id: row.source_todo_id,
    source_todo_title: row.source_todo_title,
    source_task_id: row.source_task_id,
    source_task_name: row.source_task_name,
    agent_id: row.agent_id,
    agent_name_snapshot: row.agent_name_snapshot,
    revision: row.revision,
    version_count: Number(row.version_count ?? 0),
    version: row.version,
    ...(includeContent ? { content: row.content } : {}),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

function mapVersion(row: ArtifactVersionRow, includeContent: boolean): ArtifactVersionView {
  return {
    id: row.id,
    artifact_id: row.artifact_id,
    revision: row.revision,
    summary: row.summary,
    content_chars: Number(row.content_chars ?? 0),
    ...(includeContent ? { content: row.content ?? '' } : {}),
    source: row.source,
    created_at: iso(row.created_at),
  }
}

function safeDownloadFilename(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\r\n]/g, '_').trim()
  return cleaned || '未命名成果.md'
}

function buildDownloadContent(artifact: ArtifactView, exportedAt: string): string {
  const metadata = [
    '<!--',
    'AI 生成内容隐式标识',
    '服务提供者：AgentStudio Personal',
    `内容 ID：${artifact.id}:${artifact.revision}`,
    `成果版本：v${artifact.revision}`,
    `导出时间：${exportedAt}`,
    '说明：本成果由 AgentStudio Personal 管理，可能包含 AI 生成或辅助编辑内容。',
    '-->',
    '',
  ].join('\n')
  return `${metadata}${artifact.content ?? ''}`
}

export class ArtifactsService {
  constructor(
    private readonly pool: Pool,
    private readonly audit: AuditService,
  ) {}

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

  private async loadArtifactRow(
    client: PoolClient,
    userId: string,
    artifactId: string,
    forUpdate = false,
  ): Promise<ArtifactRow | null> {
    const res = await client.query<ArtifactRow>(
      `SELECT ${ARTIFACT_SELECT}
       WHERE a.id = $1 AND a.user_id = $2
       ${forUpdate ? 'FOR UPDATE OF a' : ''}`,
      [artifactId, userId],
    )
    return res.rows[0] ?? null
  }

  private async assertProjectOwned(
    client: PoolClient,
    userId: string,
    projectId: string | null | undefined,
  ): Promise<void> {
    if (!projectId) return
    const res = await client.query<{ id: string }>(
      `SELECT id FROM projects WHERE id = $1 AND user_id = $2`,
      [projectId, userId],
    )
    if (res.rowCount === 0) {
      throw artifactValidationError('project_id', 'not_found', '项目不存在或无权访问')
    }
  }

  private async assertSourceOwned(
    client: PoolClient,
    userId: string,
    table: 'conversations' | 'todos' | 'scheduled_tasks' | 'agents',
    sourceId: string | null | undefined,
    field: string,
    label: string,
  ): Promise<string | null> {
    if (!sourceId) return null
    const columns = table === 'agents' ? 'id, name' : 'id'
    const res = await client.query<{ id: string; name?: string }>(
      `SELECT ${columns} FROM ${table} WHERE id = $1 AND user_id = $2`,
      [sourceId, userId],
    )
    const row = res.rows[0]
    if (!row) {
      throw artifactValidationError(field, 'not_found', `${label}不存在或无权访问`)
    }
    return row.name ?? null
  }

  private async pruneVersions(
    client: PoolClient,
    userId: string,
    artifactId: string,
  ): Promise<void> {
    await client.query(
      `DELETE FROM artifact_versions
        WHERE artifact_id = $1 AND user_id = $2
          AND revision NOT IN (
            SELECT revision FROM artifact_versions
             WHERE artifact_id = $1 AND user_id = $2
             ORDER BY revision DESC
             LIMIT $3
          )`,
      [artifactId, userId, ARTIFACT_VERSION_RETENTION],
    )
  }

  async listArtifacts(
    userId: string,
    rawQuery: Record<string, unknown>,
  ): Promise<{ items: ArtifactView[]; next_cursor: string | null }> {
    const query = parseArtifactListQuery(rawQuery)
    const cursor = decodeArtifactCursor(query.cursor)
    return this.withUserContext(userId, async (client) => {
      const conditions = ['a.user_id = $1']
      const params: unknown[] = [userId]
      if (query.project_id) {
        params.push(query.project_id)
        conditions.push(`a.project_id = $${params.length}::uuid`)
      }
      if (query.q) {
        params.push(`%${escapeLike(query.q)}%`)
        const placeholder = `$${params.length}`
        conditions.push(
          `(a.name ILIKE ${placeholder} ESCAPE '\\' OR a.content ILIKE ${placeholder} ESCAPE '\\')`,
        )
      }
      if (cursor) {
        params.push(cursor.ts, cursor.id)
        conditions.push(
          `(a.updated_at, a.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        )
      }
      params.push(query.limit + 1)
      const res = await client.query<ArtifactRow>(
        `SELECT ${ARTIFACT_SELECT}
          WHERE ${conditions.join(' AND ')}
          ORDER BY a.updated_at DESC, a.id DESC
          LIMIT $${params.length}`,
        params,
      )
      const rows = res.rows
      const hasMore = rows.length > query.limit
      const page = hasMore ? rows.slice(0, query.limit) : rows
      const last = page[page.length - 1]
      return {
        items: page.map((row) => mapArtifact(row, false)),
        next_cursor:
          hasMore && last?.cursor_ts
            ? encodeArtifactCursor({ ts: last.cursor_ts, id: last.id })
            : null,
      }
    })
  }

  async getArtifact(userId: string, artifactId: string): Promise<ArtifactView> {
    if (!isUuid(artifactId)) throw artifactNotFoundError()
    const artifact = await this.withUserContext(userId, async (client) => {
      const row = await this.loadArtifactRow(client, userId, artifactId)
      return row ? mapArtifact(row, true) : null
    })
    if (!artifact) throw artifactNotFoundError()
    return artifact
  }

  async createArtifact(
    userId: string,
    rawBody: unknown,
    context: ArtifactRequestContext,
  ): Promise<ArtifactView> {
    const parsed = artifactCreateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodErrorForArtifacts(parsed.error)
    const input = parsed.data
    const artifact = await this.withUserContext(userId, async (client) => {
      await this.assertProjectOwned(client, userId, input.project_id)
      await this.assertSourceOwned(
        client,
        userId,
        'conversations',
        input.source_conversation_id,
        'source_conversation_id',
        '来源对话',
      )
      await this.assertSourceOwned(
        client,
        userId,
        'todos',
        input.source_todo_id,
        'source_todo_id',
        '来源待办',
      )
      await this.assertSourceOwned(
        client,
        userId,
        'scheduled_tasks',
        input.source_task_id,
        'source_task_id',
        '来源定时任务',
      )
      const agentName = await this.assertSourceOwned(
        client,
        userId,
        'agents',
        input.agent_id,
        'agent_id',
        '智能体',
      )
      const summary = deriveArtifactSummary(input.content)
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO artifacts
           (user_id, project_id, source_conversation_id, source_todo_id, source_task_id,
            agent_id, agent_name_snapshot, name, revision, summary, content)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9, $10)
         RETURNING id`,
        [
          userId,
          input.project_id ?? null,
          input.source_conversation_id ?? null,
          input.source_todo_id ?? null,
          input.source_task_id ?? null,
          input.agent_id ?? null,
          agentName,
          input.name,
          summary,
          input.content,
        ],
      )
      const artifactId = inserted.rows[0]!.id
      await client.query(
        `INSERT INTO artifact_versions (artifact_id, user_id, revision, content, summary, source)
         VALUES ($1, $2, 1, $3, $4, 'create')`,
        [artifactId, userId, input.content, summary],
      )
      const row = await this.loadArtifactRow(client, userId, artifactId)
      if (!row) throw new AppError(500, 'INTERNAL_ERROR', '成果创建失败')
      return mapArtifact(row, true)
    })

    await this.audit.log({
      userId,
      category: '项目',
      action: 'artifact.create',
      result: 'success',
      requestId: context.requestId,
      target: artifact.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        artifact_id: artifact.id,
        revision: artifact.revision,
        project_id: artifact.project_id,
      },
    })
    return artifact
  }

  async updateArtifact(
    userId: string,
    artifactId: string,
    rawBody: unknown,
    ifMatch: string | undefined,
    context: ArtifactRequestContext,
  ): Promise<ArtifactView> {
    if (!isUuid(artifactId)) throw artifactNotFoundError()
    const parsed = artifactUpdateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodErrorForArtifacts(parsed.error)
    const { version: bodyVersion, ...input } = parsed.data
    const changedFields = Object.keys(input).filter(
      (key) => input[key as keyof typeof input] !== undefined,
    )
    if (changedFields.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', '至少提供一个可更新字段', [
        { field: 'body', reason: 'empty' },
      ])
    }
    const headerVersion = parseArtifactVersionHeader(ifMatch)
    if (bodyVersion !== undefined && headerVersion !== null && bodyVersion !== headerVersion) {
      throw artifactValidationError('version', 'mismatch', '版本参数不一致')
    }
    const expectedVersion = headerVersion ?? bodyVersion ?? null

    const outcome = await this.withUserContext(userId, async (client) => {
      const current = await this.loadArtifactRow(client, userId, artifactId, true)
      if (!current) throw artifactNotFoundError()
      if (expectedVersion !== null && current.version !== expectedVersion) {
        throw new AppError(409, 'CONFLICT', '成果已被更新，请刷新后重试', {
          current: mapArtifact(current, true),
        })
      }
      if (input.project_id !== undefined && input.project_id !== current.project_id) {
        await this.assertProjectOwned(client, userId, input.project_id)
      }
      const nextName = input.name ?? current.name
      const nextProjectId = input.project_id === undefined ? current.project_id : input.project_id
      const contentChanged = input.content !== undefined && input.content !== current.content
      const nextContent = input.content === undefined ? current.content : input.content
      const nextSummary = contentChanged ? deriveArtifactSummary(nextContent) : current.summary
      const nextRevision = contentChanged ? current.revision + 1 : current.revision
      await client.query(
        `UPDATE artifacts
            SET name = $3, project_id = $4, revision = $5, summary = $6, content = $7,
                version = version + 1, updated_at = now()
          WHERE id = $1 AND user_id = $2`,
        [artifactId, userId, nextName, nextProjectId, nextRevision, nextSummary, nextContent],
      )
      if (contentChanged) {
        await client.query(
          `INSERT INTO artifact_versions (artifact_id, user_id, revision, content, summary, source)
           VALUES ($1, $2, $3, $4, $5, 'edit')`,
          [artifactId, userId, nextRevision, nextContent, nextSummary],
        )
        await this.pruneVersions(client, userId, artifactId)
      }
      const row = await this.loadArtifactRow(client, userId, artifactId)
      if (!row) throw artifactNotFoundError()
      return {
        artifact: mapArtifact(row, true),
        fromRevision: current.revision,
        toRevision: nextRevision,
      }
    })

    await this.audit.log({
      userId,
      category: '项目',
      action: 'artifact.update',
      result: 'success',
      requestId: context.requestId,
      target: outcome.artifact.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        artifact_id: outcome.artifact.id,
        fields: changedFields,
        from_revision: outcome.fromRevision,
        to_revision: outcome.toRevision,
      },
    })
    return outcome.artifact
  }

  async deleteArtifact(
    userId: string,
    artifactId: string,
    context: ArtifactRequestContext,
  ): Promise<void> {
    if (!isUuid(artifactId)) throw artifactNotFoundError()
    const removed = await this.withUserContext(userId, async (client) => {
      const current = await client.query<{ id: string; name: string; revision: number }>(
        `SELECT id, name, revision FROM artifacts
          WHERE id = $1 AND user_id = $2
          FOR UPDATE`,
        [artifactId, userId],
      )
      const row = current.rows[0]
      if (!row) throw artifactNotFoundError()
      const unlinkedRuns = await client.query(
        `UPDATE task_runs SET artifact_id = NULL
          WHERE artifact_id = $1 AND user_id = $2`,
        [artifactId, userId],
      )
      const deletedNotifications = await client.query(
        `DELETE FROM notifications
          WHERE user_id = $1 AND link->>'artifact_id' = $2`,
        [userId, artifactId],
      )
      await client.query(`DELETE FROM artifacts WHERE id = $1 AND user_id = $2`, [
        artifactId,
        userId,
      ])
      return {
        id: row.id,
        name: row.name,
        revision: row.revision,
        unlinkedTaskRuns: unlinkedRuns.rowCount ?? 0,
        deletedNotifications: deletedNotifications.rowCount ?? 0,
      }
    })

    await this.audit.log({
      userId,
      category: '项目',
      action: 'artifact.delete',
      result: 'success',
      requestId: context.requestId,
      target: removed.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        artifact_id: removed.id,
        revision: removed.revision,
        unlinked_task_runs: removed.unlinkedTaskRuns,
        deleted_notifications: removed.deletedNotifications,
      },
    })
  }

  async downloadArtifact(
    userId: string,
    artifactId: string,
    context: ArtifactRequestContext,
  ): Promise<ArtifactDownload> {
    if (!isUuid(artifactId)) throw artifactNotFoundError()
    const artifact = await this.withUserContext(userId, async (client) => {
      const row = await this.loadArtifactRow(client, userId, artifactId)
      return row ? mapArtifact(row, true) : null
    })
    if (!artifact) throw artifactNotFoundError()
    const filename = safeDownloadFilename(artifact.name)
    const content = buildDownloadContent(artifact, new Date().toISOString())
    await this.audit.log({
      userId,
      category: '项目',
      action: 'artifact.download',
      result: 'success',
      requestId: context.requestId,
      target: artifact.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { artifact_id: artifact.id, revision: artifact.revision },
    })
    return { artifact, filename, content }
  }

  async listVersions(
    userId: string,
    artifactId: string,
    rawQuery: Record<string, unknown>,
  ): Promise<{ items: ArtifactVersionView[] }> {
    if (!isUuid(artifactId)) throw artifactNotFoundError()
    const { includeContent } = parseArtifactVersionsQuery(rawQuery)
    return this.withUserContext(userId, async (client) => {
      const exists = await client.query<{ id: string }>(
        `SELECT id FROM artifacts WHERE id = $1 AND user_id = $2`,
        [artifactId, userId],
      )
      if (exists.rowCount === 0) throw artifactNotFoundError()
      const res = await client.query<ArtifactVersionRow>(
        `SELECT id, artifact_id, revision, summary, source::text AS source, created_at,
                char_length(content)::int AS content_chars
                ${includeContent ? ', content' : ''}
           FROM artifact_versions
          WHERE artifact_id = $1 AND user_id = $2
          ORDER BY revision DESC`,
        [artifactId, userId],
      )
      return { items: res.rows.map((row) => mapVersion(row, includeContent)) }
    })
  }

  async restoreVersion(
    userId: string,
    artifactId: string,
    rawRevision: string,
    context: ArtifactRequestContext,
  ): Promise<ArtifactView> {
    if (!isUuid(artifactId)) throw artifactNotFoundError()
    const targetRevision = parseArtifactRevisionParam(rawRevision)
    const outcome = await this.withUserContext(userId, async (client) => {
      const current = await this.loadArtifactRow(client, userId, artifactId, true)
      if (!current) throw artifactNotFoundError()
      const target = await client.query<{
        revision: number
        content: string
        summary: string | null
      }>(
        `SELECT revision, content, summary FROM artifact_versions
          WHERE artifact_id = $1 AND user_id = $2 AND revision = $3`,
        [artifactId, userId, targetRevision],
      )
      const targetRow = target.rows[0]
      if (!targetRow) throw artifactVersionNotFoundError()
      if (targetRow.revision === current.revision) {
        return {
          artifact: mapArtifact(current, true),
          fromRevision: current.revision,
          toRevision: current.revision,
          restoredFrom: targetRow.revision,
          changed: false,
        }
      }

      let workingRevision = current.revision
      const latest = await client.query<{ revision: number; content: string }>(
        `SELECT revision, content FROM artifact_versions
          WHERE artifact_id = $1 AND user_id = $2
          ORDER BY revision DESC
          LIMIT 1`,
        [artifactId, userId],
      )
      const latestRow = latest.rows[0]
      const currentDiverged =
        !latestRow ||
        latestRow.revision !== current.revision ||
        latestRow.content !== current.content
      if (currentDiverged) {
        workingRevision += 1
        await client.query(
          `INSERT INTO artifact_versions (artifact_id, user_id, revision, content, summary, source)
           VALUES ($1, $2, $3, $4, $5, 'edit')`,
          [artifactId, userId, workingRevision, current.content, current.summary],
        )
      }

      const nextRevision = workingRevision + 1
      const restoredSummary = targetRow.summary ?? deriveArtifactSummary(targetRow.content)
      await client.query(
        `INSERT INTO artifact_versions (artifact_id, user_id, revision, content, summary, source)
         VALUES ($1, $2, $3, $4, $5, 'restore')`,
        [artifactId, userId, nextRevision, targetRow.content, restoredSummary],
      )
      await client.query(
        `UPDATE artifacts
            SET content = $3, summary = $4, revision = $5, version = version + 1,
                updated_at = now()
          WHERE id = $1 AND user_id = $2`,
        [artifactId, userId, targetRow.content, restoredSummary, nextRevision],
      )
      await this.pruneVersions(client, userId, artifactId)
      const row = await this.loadArtifactRow(client, userId, artifactId)
      if (!row) throw artifactNotFoundError()
      return {
        artifact: mapArtifact(row, true),
        fromRevision: current.revision,
        toRevision: nextRevision,
        restoredFrom: targetRow.revision,
        changed: true,
      }
    })

    if (outcome.changed) {
      await this.audit.log({
        userId,
        category: '项目',
        action: 'artifact.restore',
        result: 'success',
        requestId: context.requestId,
        target: outcome.artifact.name,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: {
          artifact_id: outcome.artifact.id,
          restored_from: outcome.restoredFrom,
          from_revision: outcome.fromRevision,
          to_revision: outcome.toRevision,
        },
      })
    }
    return outcome.artifact
  }
}
