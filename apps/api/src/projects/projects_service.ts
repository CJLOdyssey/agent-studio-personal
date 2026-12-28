import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { isProjectFileExtensionAllowed } from '@agentstudio/contracts'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import { nextRunForTaskFields } from '../scheduled/scheduled_validation.js'
import type { ObjectStorage } from '../infra/object-storage.js'
import {
  extractProjectFileText,
  fileExtension,
  sanitizeFileName,
} from '../files/files_validation.js'
import {
  decodeProjectCursor,
  encodeProjectCursor,
  escapeLike,
  iconForProjectName,
  isUuid,
  memoryComparable,
  normalizeMemoryContent,
  projectArchivedError,
  projectCreateSchema,
  projectFileAddSchema,
  projectKbSetSchema,
  projectListQuerySchema,
  projectMemoryCreateSchema,
  projectNotFoundError,
  projectUpdateSchema,
  toneForProjectCount,
  validationError,
  hasSingleLineControlChar,
  zodError,
} from './projects_validation.js'

export interface RequestContext {
  requestId: string
  ip?: string
  userAgent?: string
}

export type ProjectStatus = 'active' | 'archived'

export interface ProjectCounts {
  total_todos: number
  todo: number
  doing: number
  done: number
  conversations: number
  artifacts: number
  files: number
}

export interface ProjectView {
  id: string
  name: string
  description: string | null
  instructions: string | null
  icon: string | null
  tone: 'blue' | 'green' | 'amber' | 'purple'
  status: ProjectStatus
  kb_ids: string[]
  counts: ProjectCounts
  archived_at: string | null
  version: number
  created_at: string
  updated_at: string
}

export interface ProjectFileView {
  id: string
  file_id: string
  name: string
  ext: string
  size: number
  excerpt: string
  readable: boolean
  created_at: string
}

export interface ProjectMemoryView {
  id: string
  content: string
  created_at: string
}

export interface ProjectChatContext {
  id: string
  name: string
  instructions: string | null
  memories: string[]
  files: Array<{ name: string; excerpt: string }>
  kbIds: string[]
}

export interface ProjectMutationResult {
  project: ProjectView
  affected_task_count: number
}

interface ProjectRow {
  id: string
  user_id: string
  name: string
  description: string | null
  instructions: string | null
  icon: string | null
  tone: 'blue' | 'green' | 'amber' | 'purple'
  status: ProjectStatus
  archived_at: Date | string | null
  version: number
  created_at: Date | string
  updated_at: Date | string
  kb_ids: string[] | null
  file_count: number | string
  conversation_count: number | string
  artifact_count?: number | string
  todo_count?: number | string
  todo_todo_count?: number | string
  todo_doing_count?: number | string
  todo_done_count?: number | string
  cursor_ts?: string
}

interface ProjectFileRow {
  id: string
  file_id: string
  name: string
  ext: string
  size_bytes: string | number
  excerpt: string
  readable: boolean
  created_at: Date | string
}

interface FileRow {
  id: string
  purpose: string
  original_name: string
  ext: string
  mime: string
  size_bytes: string | number
  object_key: string
  status: string
  created_at: Date | string
}

const PROJECT_BASIC_SELECT = `p.id, p.user_id, p.name, p.description, p.instructions, p.icon,
  p.tone, p.status::text AS status, p.archived_at, p.version, p.created_at, p.updated_at,
  NULL::uuid[] AS kb_ids, 0 AS file_count, 0 AS conversation_count,
  0 AS todo_count, 0 AS todo_todo_count, 0 AS todo_doing_count, 0 AS todo_done_count`

const PROJECT_SELECT = `p.id, p.user_id, p.name, p.description, p.instructions, p.icon,
  p.tone, p.status::text AS status, p.archived_at, p.version, p.created_at, p.updated_at,
  COALESCE((
    SELECT array_agg(pk.kb_id ORDER BY pk.created_at ASC, pk.kb_id ASC)
    FROM project_kbs pk
    WHERE pk.project_id = p.id AND pk.user_id = p.user_id
  ), ARRAY[]::uuid[]) AS kb_ids,
  (
    SELECT count(*)::int FROM project_files pf
    WHERE pf.project_id = p.id AND pf.user_id = p.user_id
  ) AS file_count,
  (
    SELECT count(*)::int FROM conversations c
    WHERE c.project_id = p.id AND c.user_id = p.user_id
  ) AS conversation_count,
  (
    SELECT count(*)::int FROM artifacts a
    WHERE a.project_id = p.id AND a.user_id = p.user_id
  ) AS artifact_count,
  (
    SELECT count(*)::int FROM todos t
    WHERE t.project_id = p.id AND t.user_id = p.user_id
  ) AS todo_count,
  (
    SELECT count(*)::int FROM todos t
    WHERE t.project_id = p.id AND t.user_id = p.user_id AND t.status = 'todo'
  ) AS todo_todo_count,
  (
    SELECT count(*)::int FROM todos t
    WHERE t.project_id = p.id AND t.user_id = p.user_id AND t.status = 'doing'
  ) AS todo_doing_count,
  (
    SELECT count(*)::int FROM todos t
    WHERE t.project_id = p.id AND t.user_id = p.user_id AND t.status = 'done'
  ) AS todo_done_count`

const FILE_COLUMNS = `id, file_id, name, ext, size_bytes, excerpt, readable, created_at`

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505'
}

function duplicateNameError(): AppError {
  return new AppError(409, 'CONFLICT', '已存在同名项目', [{ field: 'name', reason: 'duplicate' }])
}

function mapProject(row: ProjectRow): ProjectView {
  // Artifact and scheduled-task tables are introduced with their own feature areas;
  // their derived counters remain part of the stable project response contract.
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    icon: row.icon,
    tone: row.tone,
    status: row.status,
    kb_ids: row.kb_ids ?? [],
    counts: {
      total_todos: Number(row.todo_count ?? 0),
      todo: Number(row.todo_todo_count ?? 0),
      doing: Number(row.todo_doing_count ?? 0),
      done: Number(row.todo_done_count ?? 0),
      conversations: Number(row.conversation_count ?? 0),
      artifacts: Number(row.artifact_count ?? 0),
      files: Number(row.file_count ?? 0),
    },
    archived_at: row.archived_at ? iso(row.archived_at) : null,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

function mapProjectFile(row: ProjectFileRow): ProjectFileView {
  return {
    id: row.id,
    file_id: row.file_id,
    name: row.name,
    ext: row.ext,
    size: Number(row.size_bytes),
    excerpt: row.excerpt,
    readable: row.readable,
    created_at: iso(row.created_at),
  }
}

function mapProjectMemory(row: {
  id: string
  content: string
  created_at: Date | string
}): ProjectMemoryView {
  return {
    id: row.id,
    content: row.content,
    created_at: iso(row.created_at),
  }
}

export class ProjectsService {
  constructor(
    private readonly pool: Pool,
    private readonly storage: ObjectStorage,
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

  private async loadProjectRow(
    client: PoolClient,
    userId: string,
    projectId: string,
    forUpdate = false,
  ): Promise<ProjectRow | null> {
    if (!isUuid(projectId)) return null
    const res = await client.query<ProjectRow>(
      `SELECT ${forUpdate ? PROJECT_BASIC_SELECT : PROJECT_SELECT} FROM projects p
       WHERE p.id = $1 AND p.user_id = $2${forUpdate ? ' FOR UPDATE' : ''}`,
      [projectId, userId],
    )
    return res.rows[0] ?? null
  }

  private async requireProjectRow(
    client: PoolClient,
    userId: string,
    projectId: string,
    forUpdate = false,
  ): Promise<ProjectRow> {
    const row = await this.loadProjectRow(client, userId, projectId, forUpdate)
    if (!row) throw projectNotFoundError()
    return row
  }

  private assertProjectActive(row: { status: ProjectStatus }): void {
    if (row.status === 'archived') throw projectArchivedError()
  }

  private async loadProjectView(
    client: PoolClient,
    userId: string,
    projectId: string,
  ): Promise<ProjectView | null> {
    const row = await this.loadProjectRow(client, userId, projectId)
    return row ? mapProject(row) : null
  }

  private async runObjectCleanup(
    userId: string,
    jobs: Array<{ id: string; objectKey: string }>,
  ): Promise<void> {
    for (const job of jobs) {
      try {
        await this.storage.deleteObject(job.objectKey)
        await this.withUserContext(userId, async (client) => {
          await client.query(
            `UPDATE cleanup_jobs
             SET status = 'succeeded', updated_at = now()
             WHERE id = $1 AND user_id = $2`,
            [job.id, userId],
          )
        })
      } catch (err) {
        const message = err instanceof Error ? err.message.slice(0, 300) : 'object delete failed'
        await this.withUserContext(userId, async (client) => {
          await client.query(
            `UPDATE cleanup_jobs
             SET status = 'pending', attempt = attempt + 1, last_error = $3,
                 next_run_at = now() + interval '5 minutes', updated_at = now()
             WHERE id = $1 AND user_id = $2`,
            [job.id, userId, message],
          )
        }).catch(() => undefined)
      }
    }
  }

  async listProjects(
    userId: string,
    rawQuery: unknown,
  ): Promise<{
    items: ProjectView[]
    next_cursor: string | null
  }> {
    const parsed = projectListQuerySchema.safeParse(rawQuery ?? {})
    if (!parsed.success) throw zodError(parsed.error)
    const query = parsed.data
    const cursor = decodeProjectCursor(query.cursor, query.sort)

    return this.withUserContext(userId, async (client) => {
      const values: unknown[] = [userId]
      const conditions = ['p.user_id = $1']
      if (query.status) {
        values.push(query.status)
        conditions.push(`p.status = $${values.length}::project_status`)
      }
      const q = query.q?.trim()
      if (q) {
        values.push(`%${escapeLike(q)}%`)
        conditions.push(
          `(p.name ILIKE $${values.length} ESCAPE '\\'
            OR COALESCE(p.description, '') ILIKE $${values.length} ESCAPE '\\'
            OR COALESCE(p.instructions, '') ILIKE $${values.length} ESCAPE '\\')`,
        )
      }
      const sortColumn =
        query.sort === 'created_at:desc'
          ? 'p.created_at'
          : query.sort === 'updated_at:asc'
            ? 'p.updated_at'
            : 'p.updated_at'
      if (cursor) {
        values.push(cursor.ts, cursor.id)
        const operator = query.sort === 'updated_at:asc' ? '>' : '<'
        conditions.push(
          `(${sortColumn}, p.id) ${operator} ($${values.length - 1}::timestamptz, $${values.length}::uuid)`,
        )
      }
      values.push(query.limit + 1)
      const orderDirection = query.sort === 'updated_at:asc' ? 'ASC' : 'DESC'
      const res = await client.query<ProjectRow>(
        `SELECT ${PROJECT_SELECT},
          to_char(${sortColumn} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
         FROM projects p
         WHERE ${conditions.join(' AND ')}
         ORDER BY ${sortColumn} ${orderDirection}, p.id ${orderDirection}
         LIMIT $${values.length}`,
        values,
      )
      const hasMore = res.rows.length > query.limit
      const rows = res.rows.slice(0, query.limit)
      const last = rows[rows.length - 1]
      return {
        items: rows.map(mapProject),
        next_cursor:
          hasMore && last
            ? encodeProjectCursor({
                sort: query.sort,
                ts:
                  last.cursor_ts ??
                  iso(sortColumn === 'p.created_at' ? last.created_at : last.updated_at),
                id: last.id,
              })
            : null,
      }
    })
  }

  async createProject(
    userId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<ProjectView> {
    const parsed = projectCreateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    let result: ProjectView
    try {
      result = await this.withUserContext(userId, async (client) => {
        await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId])
        const countRes = await client.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM projects WHERE user_id = $1`,
          [userId],
        )
        const count = countRes.rows[0]?.total ?? 0
        const id = randomUUID()
        await client.query(
          `INSERT INTO projects (id, user_id, name, description, instructions, icon, tone)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            id,
            userId,
            input.name,
            input.description ?? null,
            input.instructions ?? null,
            iconForProjectName(input.name),
            toneForProjectCount(count),
          ],
        )
        const view = await this.loadProjectView(client, userId, id)
        if (!view) throw new AppError(500, 'INTERNAL_ERROR', '项目创建失败')
        return view
      })
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateNameError()
      throw err
    }

    await this.audit.log({
      userId,
      category: '项目',
      action: 'project.create',
      result: 'success',
      requestId: context.requestId,
      target: result.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { project_id: result.id, tone: result.tone },
    })
    return result
  }

  async getProject(userId: string, projectId: string): Promise<ProjectView> {
    const view = await this.withUserContext(userId, async (client) => {
      return this.loadProjectView(client, userId, projectId)
    })
    if (!view) throw projectNotFoundError()
    return view
  }

  async updateProject(
    userId: string,
    projectId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<ProjectView> {
    if (!isUuid(projectId)) throw projectNotFoundError()
    const parsed = projectUpdateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    const changedFields = Object.keys(input).filter(
      (key) => (input as Record<string, unknown>)[key] !== undefined,
    )

    let result: ProjectView
    try {
      result = await this.withUserContext(userId, async (client) => {
        await this.requireProjectRow(client, userId, projectId, true)
        if (changedFields.length === 0) {
          const unchanged = await this.loadProjectView(client, userId, projectId)
          if (!unchanged) throw projectNotFoundError()
          return unchanged
        }
        const values: unknown[] = [projectId, userId]
        const sets: string[] = []
        if (input.name !== undefined) {
          values.push(input.name)
          sets.push(`name = $${values.length}`)
        }
        if (input.description !== undefined) {
          values.push(input.description)
          sets.push(`description = $${values.length}`)
        }
        if (input.instructions !== undefined) {
          values.push(input.instructions)
          sets.push(`instructions = $${values.length}`)
        }
        sets.push('version = version + 1', 'updated_at = now()')
        await client.query(
          `UPDATE projects SET ${sets.join(', ')}
           WHERE id = $1 AND user_id = $2`,
          values,
        )
        const view = await this.loadProjectView(client, userId, projectId)
        if (!view) throw projectNotFoundError()
        return view
      })
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateNameError()
      throw err
    }

    if (changedFields.length > 0) {
      await this.audit.log({
        userId,
        category: '项目',
        action: 'project.update',
        result: 'success',
        requestId: context.requestId,
        target: result.name,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { project_id: result.id, fields: changedFields },
      })
    }
    return result
  }

  async archiveProject(
    userId: string,
    projectId: string,
    context: RequestContext,
  ): Promise<ProjectMutationResult> {
    const outcome = await this.withUserContext(userId, async (client) => {
      const row = await this.requireProjectRow(client, userId, projectId, true)
      if (row.status === 'archived') {
        const view = await this.loadProjectView(client, userId, projectId)
        if (!view) throw projectNotFoundError()
        return { project: view, changed: false, affectedTaskCount: 0 }
      }
      await client.query(
        `UPDATE projects
         SET status = 'archived', archived_at = now(), version = version + 1, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [projectId, userId],
      )
      const pausedTasks = await client.query(
        `UPDATE scheduled_tasks
            SET status = 'paused', paused_by_project_archive = true, next_run_at = NULL,
                version = version + 1, updated_at = now()
          WHERE project_id = $1 AND user_id = $2 AND status = 'active'
          RETURNING id`,
        [projectId, userId],
      )
      const view = await this.loadProjectView(client, userId, projectId)
      if (!view) throw projectNotFoundError()
      return { project: view, changed: true, affectedTaskCount: pausedTasks.rowCount ?? 0 }
    })

    if (outcome.changed) {
      await this.audit.log({
        userId,
        category: '项目',
        action: 'project.archive',
        result: 'success',
        requestId: context.requestId,
        target: outcome.project.name,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: {
          project_id: outcome.project.id,
          affected_task_count: outcome.affectedTaskCount,
        },
      })
    }
    return { project: outcome.project, affected_task_count: outcome.affectedTaskCount }
  }

  async restoreProject(
    userId: string,
    projectId: string,
    context: RequestContext,
  ): Promise<ProjectMutationResult> {
    const outcome = await this.withUserContext(userId, async (client) => {
      const row = await this.requireProjectRow(client, userId, projectId, true)
      if (row.status === 'active') {
        const view = await this.loadProjectView(client, userId, projectId)
        if (!view) throw projectNotFoundError()
        return { project: view, changed: false, affectedTaskCount: 0 }
      }
      await client.query(
        `UPDATE projects
         SET status = 'active', archived_at = NULL, version = version + 1, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [projectId, userId],
      )
      const pausedTasks = await client.query<{
        id: string
        schedule_preset: string
        schedule_kind: 'daily' | 'weekdays' | 'weekly' | 'monthly'
        schedule_time: string
        schedule_weekday: number | null
        schedule_day: number | null
      }>(
        `SELECT id, schedule_preset, schedule_kind, schedule_time, schedule_weekday, schedule_day
           FROM scheduled_tasks
          WHERE project_id = $1 AND user_id = $2 AND paused_by_project_archive = true
          ORDER BY id ASC FOR UPDATE`,
        [projectId, userId],
      )
      const now = new Date()
      for (const task of pausedTasks.rows) {
        const nextRun = nextRunForTaskFields(task, now)
        await client.query(
          `UPDATE scheduled_tasks
              SET status = 'active', paused_by_project_archive = false, next_run_at = $3,
                  version = version + 1, updated_at = now()
            WHERE id = $1 AND user_id = $2`,
          [task.id, userId, nextRun],
        )
      }
      const view = await this.loadProjectView(client, userId, projectId)
      if (!view) throw projectNotFoundError()
      return { project: view, changed: true, affectedTaskCount: pausedTasks.rows.length }
    })

    if (outcome.changed) {
      await this.audit.log({
        userId,
        category: '项目',
        action: 'project.restore',
        result: 'success',
        requestId: context.requestId,
        target: outcome.project.name,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: {
          project_id: outcome.project.id,
          affected_task_count: outcome.affectedTaskCount,
        },
      })
    }
    return { project: outcome.project, affected_task_count: outcome.affectedTaskCount }
  }

  async deleteProject(userId: string, projectId: string, context: RequestContext): Promise<void> {
    const result = await this.withUserContext(userId, async (client) => {
      const row = await this.requireProjectRow(client, userId, projectId, true)
      const filesRes = await client.query<{ file_id: string; object_key: string }>(
        `SELECT pf.file_id, f.object_key
         FROM project_files pf
         JOIN files f ON f.id = pf.file_id AND f.user_id = pf.user_id
         WHERE pf.project_id = $1 AND pf.user_id = $2 AND f.status <> 'deleted'`,
        [projectId, userId],
      )
      const cleanupJobs: Array<{ id: string; objectKey: string }> = []
      for (const file of filesRes.rows) {
        await client.query(`UPDATE files SET status = 'deleted' WHERE id = $1 AND user_id = $2`, [
          file.file_id,
          userId,
        ])
        const job = await client.query<{ id: string }>(
          `INSERT INTO cleanup_jobs (user_id, resource_type, resource_id, object_key, status)
           VALUES ($1, 'file', $2, $3, 'pending')
           RETURNING id`,
          [userId, file.file_id, file.object_key],
        )
        cleanupJobs.push({ id: job.rows[0]!.id, objectKey: file.object_key })
      }
      const memoryCountRes = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM project_memories WHERE project_id = $1 AND user_id = $2`,
        [projectId, userId],
      )
      const kbCountRes = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM project_kbs WHERE project_id = $1 AND user_id = $2`,
        [projectId, userId],
      )
      const conversations = await client.query<{ id: string }>(
        `UPDATE conversations
         SET project_id = NULL, version = version + 1, updated_at = now()
         WHERE project_id = $1 AND user_id = $2
         RETURNING id`,
        [projectId, userId],
      )
      const todos = await client.query<{ id: string }>(
        `UPDATE todos
         SET project_id = NULL, version = version + 1, updated_at = now()
         WHERE project_id = $1 AND user_id = $2
         RETURNING id`,
        [projectId, userId],
      )
      const scheduledTasks = await client.query<{ id: string }>(
        `UPDATE scheduled_tasks
         SET project_id = NULL, paused_by_project_archive = false,
             version = version + 1, updated_at = now()
         WHERE project_id = $1 AND user_id = $2
         RETURNING id`,
        [projectId, userId],
      )
      await client.query('DELETE FROM projects WHERE id = $1 AND user_id = $2', [projectId, userId])
      return {
        project: row,
        cleanupJobs,
        fileCount: filesRes.rows.length,
        memoryCount: memoryCountRes.rows[0]?.total ?? 0,
        kbCount: kbCountRes.rows[0]?.total ?? 0,
        conversationCount: conversations.rows.length,
        todoCount: todos.rows.length,
        unboundTaskCount: scheduledTasks.rows.length,
      }
    })

    await this.runObjectCleanup(userId, result.cleanupJobs)
    await this.audit.log({
      userId,
      category: '项目',
      action: 'project.delete',
      result: 'success',
      requestId: context.requestId,
      target: result.project.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        project_id: result.project.id,
        file_count: result.fileCount,
        memory_count: result.memoryCount,
        kb_count: result.kbCount,
        unbound_conversation_count: result.conversationCount,
        unbound_todo_count: result.todoCount,
        unbound_task_count: result.unboundTaskCount,
      },
    })
  }

  async listProjectFiles(userId: string, projectId: string): Promise<{ items: ProjectFileView[] }> {
    return this.withUserContext(userId, async (client) => {
      await this.requireProjectRow(client, userId, projectId)
      const res = await client.query<ProjectFileRow>(
        `SELECT ${FILE_COLUMNS} FROM project_files
         WHERE project_id = $1 AND user_id = $2
         ORDER BY created_at ASC, id ASC`,
        [projectId, userId],
      )
      return { items: res.rows.map(mapProjectFile) }
    })
  }

  async addProjectFile(
    userId: string,
    projectId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<ProjectFileView> {
    if (!isUuid(projectId)) throw projectNotFoundError()
    const parsed = projectFileAddSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data

    const ownerProjectName = await this.withUserContext(userId, async (client) => {
      const project = await this.requireProjectRow(client, userId, projectId)
      this.assertProjectActive(project)
      return project.name
    })

    const fileRow = await this.withUserContext(userId, async (client) => {
      const res = await client.query<FileRow>(
        `SELECT id, purpose, original_name, ext, mime, size_bytes, object_key, status, created_at
         FROM files
         WHERE id = $1 AND user_id = $2 AND purpose = 'project_file' AND status = 'ready'`,
        [input.file_id, userId],
      )
      return res.rows[0] ?? null
    })
    if (!fileRow) {
      throw validationError('file_id', 'file_unavailable', '项目资料文件不存在或不可用')
    }

    let overrideName: string | undefined
    if (input.name !== undefined) {
      const trimmed = input.name.normalize('NFC').trim()
      if (!trimmed) throw validationError('name', 'too_small', '项目资料名称不能为空')
      if (hasSingleLineControlChar(trimmed)) {
        throw validationError('name', 'custom', '项目资料名称不能包含控制字符')
      }
      const sanitized = sanitizeFileName(trimmed)
      if (!isProjectFileExtensionAllowed(fileExtension(sanitized))) {
        throw validationError('name', 'invalid_extension', '项目资料名称后缀不在允许列表内')
      }
      overrideName = sanitized
    }
    const effectiveName = overrideName ?? sanitizeFileName(fileRow.original_name)
    const effectiveExt = fileExtension(effectiveName)
    if (!isProjectFileExtensionAllowed(effectiveExt)) {
      throw validationError('file_id', 'invalid_extension', '项目资料后缀不在允许列表内')
    }

    let bytes: Buffer
    try {
      bytes = await this.storage.getBytes(fileRow.object_key)
    } catch {
      throw new AppError(503, 'SERVICE_UNAVAILABLE', '文件存储暂不可用，请稍后重试')
    }
    const extracted = extractProjectFileText(bytes)

    let created: ProjectFileView
    try {
      created = await this.withUserContext(userId, async (client) => {
        const project = await this.requireProjectRow(client, userId, projectId, true)
        this.assertProjectActive(project)
        const freshFile = await client.query<{ id: string }>(
          `SELECT id FROM files
           WHERE id = $1 AND user_id = $2 AND purpose = 'project_file' AND status = 'ready'`,
          [input.file_id, userId],
        )
        if (freshFile.rowCount === 0) {
          throw validationError('file_id', 'file_unavailable', '项目资料文件不存在或不可用')
        }
        const countRes = await client.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM project_files
           WHERE project_id = $1 AND user_id = $2`,
          [projectId, userId],
        )
        if ((countRes.rows[0]?.total ?? 0) >= 10) {
          throw validationError('files', 'limit_exceeded', '每个项目最多添加 10 份资料')
        }
        const linked = await client.query<{ id: string }>(
          `SELECT id FROM project_files WHERE file_id = $1`,
          [input.file_id],
        )
        if (linked.rowCount && linked.rowCount > 0) {
          throw new AppError(409, 'CONFLICT', '该文件已关联到项目资料', [
            { field: 'file_id', reason: 'already_linked' },
          ])
        }
        const duplicateName = await client.query<{ id: string }>(
          `SELECT id FROM project_files
           WHERE project_id = $1 AND lower(btrim(name)) = lower(btrim($2))`,
          [projectId, effectiveName],
        )
        if (duplicateName.rowCount && duplicateName.rowCount > 0) {
          throw new AppError(409, 'CONFLICT', '项目资料名称已存在，请重命名后再添加', [
            { field: 'name', reason: 'duplicate' },
          ])
        }
        const inserted = await client.query<ProjectFileRow>(
          `INSERT INTO project_files
             (user_id, project_id, file_id, name, ext, size_bytes, excerpt, readable)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING ${FILE_COLUMNS}`,
          [
            userId,
            projectId,
            input.file_id,
            effectiveName,
            effectiveExt,
            Number(fileRow.size_bytes),
            extracted.excerpt,
            extracted.readable,
          ],
        )
        return mapProjectFile(inserted.rows[0]!)
      })
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError(409, 'CONFLICT', '该文件已关联到项目资料', [
          { field: 'file_id', reason: 'already_linked' },
        ])
      }
      throw err
    }

    await this.audit.log({
      userId,
      category: '项目',
      action: 'project.file_add',
      result: 'success',
      requestId: context.requestId,
      target: ownerProjectName,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        project_id: projectId,
        project_file_id: created.id,
        file_id: created.file_id,
        readable: created.readable,
        size_bytes: created.size,
      },
    })
    return created
  }

  async removeProjectFile(
    userId: string,
    projectId: string,
    fileId: string,
    context: RequestContext,
  ): Promise<void> {
    if (!isUuid(projectId)) throw projectNotFoundError()
    if (!isUuid(fileId)) throw new AppError(404, 'NOT_FOUND', '项目资料不存在')
    const result = await this.withUserContext(userId, async (client) => {
      const project = await this.requireProjectRow(client, userId, projectId, true)
      this.assertProjectActive(project)
      const found = await client.query<{
        id: string
        file_id: string
        object_key: string
      }>(
        `SELECT pf.id, pf.file_id, f.object_key
         FROM project_files pf
         JOIN files f ON f.id = pf.file_id AND f.user_id = pf.user_id
         WHERE pf.project_id = $1 AND pf.user_id = $2
           AND (pf.id = $3::uuid OR pf.file_id = $3::uuid)
         FOR UPDATE OF pf`,
        [projectId, userId, fileId],
      )
      const row = found.rows[0]
      if (!row) throw new AppError(404, 'NOT_FOUND', '项目资料不存在')
      await client.query('DELETE FROM project_files WHERE id = $1 AND user_id = $2', [
        row.id,
        userId,
      ])
      await client.query(`UPDATE files SET status = 'deleted' WHERE id = $1 AND user_id = $2`, [
        row.file_id,
        userId,
      ])
      const job = await client.query<{ id: string }>(
        `INSERT INTO cleanup_jobs (user_id, resource_type, resource_id, object_key, status)
         VALUES ($1, 'file', $2, $3, 'pending')
         RETURNING id`,
        [userId, row.file_id, row.object_key],
      )
      return {
        projectName: project.name,
        projectFileId: row.id,
        fileId: row.file_id,
        cleanupJob: { id: job.rows[0]!.id, objectKey: row.object_key },
      }
    })

    await this.runObjectCleanup(userId, [result.cleanupJob])
    await this.audit.log({
      userId,
      category: '项目',
      action: 'project.file_delete',
      result: 'success',
      requestId: context.requestId,
      target: result.projectName,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        project_id: projectId,
        project_file_id: result.projectFileId,
        file_id: result.fileId,
      },
    })
  }

  async listProjectMemories(
    userId: string,
    projectId: string,
  ): Promise<{ items: ProjectMemoryView[] }> {
    return this.withUserContext(userId, async (client) => {
      await this.requireProjectRow(client, userId, projectId)
      const res = await client.query<{ id: string; content: string; created_at: Date | string }>(
        `SELECT id, content, created_at FROM project_memories
         WHERE project_id = $1 AND user_id = $2
         ORDER BY created_at ASC, id ASC`,
        [projectId, userId],
      )
      return { items: res.rows.map(mapProjectMemory) }
    })
  }

  async addProjectMemory(
    userId: string,
    projectId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<ProjectMemoryView> {
    if (!isUuid(projectId)) throw projectNotFoundError()
    const parsed = projectMemoryCreateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const content = normalizeMemoryContent(parsed.data.content)
    const comparable = memoryComparable(content)

    const outcome = await this.withUserContext(userId, async (client) => {
      const project = await this.requireProjectRow(client, userId, projectId, true)
      this.assertProjectActive(project)
      const countRes = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM project_memories
         WHERE project_id = $1 AND user_id = $2`,
        [projectId, userId],
      )
      if ((countRes.rows[0]?.total ?? 0) >= 20) {
        throw validationError('content', 'limit_exceeded', '每个项目最多保存 20 条记忆')
      }
      const existing = await client.query<{ content: string }>(
        `SELECT content FROM project_memories WHERE project_id = $1 AND user_id = $2`,
        [projectId, userId],
      )
      if (existing.rows.some((item) => memoryComparable(item.content) === comparable)) {
        throw new AppError(409, 'CONFLICT', '存在相同内容的项目记忆', [
          { field: 'content', reason: 'duplicate' },
        ])
      }
      const inserted = await client.query<{ id: string; content: string; created_at: Date }>(
        `INSERT INTO project_memories (user_id, project_id, content)
         VALUES ($1, $2, $3)
         RETURNING id, content, created_at`,
        [userId, projectId, content],
      )
      return { projectName: project.name, memory: mapProjectMemory(inserted.rows[0]!) }
    })

    await this.audit.log({
      userId,
      category: '项目',
      action: 'project.memory_add',
      result: 'success',
      requestId: context.requestId,
      target: outcome.projectName,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { project_id: projectId, memory_id: outcome.memory.id },
    })
    return outcome.memory
  }

  async deleteProjectMemory(
    userId: string,
    projectId: string,
    memoryId: string,
    context: RequestContext,
  ): Promise<void> {
    if (!isUuid(projectId)) throw projectNotFoundError()
    if (!isUuid(memoryId)) throw new AppError(404, 'NOT_FOUND', '项目记忆不存在')
    const outcome = await this.withUserContext(userId, async (client) => {
      const project = await this.requireProjectRow(client, userId, projectId, true)
      this.assertProjectActive(project)
      const deleted = await client.query<{ id: string }>(
        `DELETE FROM project_memories
         WHERE id = $1 AND project_id = $2 AND user_id = $3
         RETURNING id`,
        [memoryId, projectId, userId],
      )
      if (!deleted.rows[0]) throw new AppError(404, 'NOT_FOUND', '项目记忆不存在')
      return { projectName: project.name, memoryId: deleted.rows[0].id }
    })

    await this.audit.log({
      userId,
      category: '项目',
      action: 'project.memory_delete',
      result: 'success',
      requestId: context.requestId,
      target: outcome.projectName,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { project_id: projectId, memory_id: outcome.memoryId },
    })
  }

  async setProjectKbs(
    userId: string,
    projectId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<{ kb_ids: string[] }> {
    if (!isUuid(projectId)) throw projectNotFoundError()
    const parsed = projectKbSetSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const kbIds = parsed.data.kb_ids

    const outcome = await this.withUserContext(userId, async (client) => {
      const project = await this.requireProjectRow(client, userId, projectId, true)
      this.assertProjectActive(project)
      if (kbIds.length > 0) {
        const owned = await client.query<{ id: string }>(
          `SELECT id FROM knowledge_bases WHERE user_id = $1 AND id = ANY($2::uuid[])`,
          [userId, kbIds],
        )
        if (owned.rows.length !== kbIds.length) {
          throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
        }
      }
      const previousRes = await client.query<{ kb_id: string }>(
        `SELECT kb_id FROM project_kbs WHERE project_id = $1 AND user_id = $2`,
        [projectId, userId],
      )
      const previous = new Set(previousRes.rows.map((row) => row.kb_id))
      await client.query('DELETE FROM project_kbs WHERE project_id = $1 AND user_id = $2', [
        projectId,
        userId,
      ])
      if (kbIds.length > 0) {
        await client.query(
          `INSERT INTO project_kbs (project_id, kb_id, user_id, created_at)
           SELECT $1, t.kb_id, $2, now() + (t.ord * interval '1 microsecond')
           FROM unnest($3::uuid[]) WITH ORDINALITY AS t(kb_id, ord)`,
          [projectId, userId, kbIds],
        )
      }
      const next = new Set(kbIds)
      return {
        projectName: project.name,
        addedCount: kbIds.filter((id) => !previous.has(id)).length,
        removedCount: [...previous].filter((id) => !next.has(id)).length,
      }
    })

    await this.audit.log({
      userId,
      category: '项目',
      action: 'project.kb_update',
      result: 'success',
      requestId: context.requestId,
      target: outcome.projectName,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        project_id: projectId,
        kb_count: kbIds.length,
        added_count: outcome.addedCount,
        removed_count: outcome.removedCount,
      },
    })
    return { kb_ids: kbIds }
  }

  async loadProjectContextForChat(userId: string, projectId: string): Promise<ProjectChatContext> {
    if (!isUuid(projectId)) throw projectNotFoundError()
    return this.withUserContext(userId, async (client) => {
      const project = await this.requireProjectRow(client, userId, projectId)
      this.assertProjectActive(project)
      const memories = await client.query<{ content: string }>(
        `SELECT content FROM project_memories
         WHERE project_id = $1 AND user_id = $2
         ORDER BY created_at ASC, id ASC`,
        [projectId, userId],
      )
      const files = await client.query<{ name: string; excerpt: string }>(
        `SELECT name, excerpt FROM project_files
         WHERE project_id = $1 AND user_id = $2 AND readable = true AND excerpt <> ''
         ORDER BY created_at ASC, id ASC`,
        [projectId, userId],
      )
      const kbs = await client.query<{ kb_id: string }>(
        `SELECT kb_id FROM project_kbs
         WHERE project_id = $1 AND user_id = $2
         ORDER BY created_at ASC, kb_id ASC`,
        [projectId, userId],
      )
      return {
        id: project.id,
        name: project.name,
        instructions: project.instructions,
        memories: memories.rows.map((row) => row.content),
        files: files.rows,
        kbIds: kbs.rows.map((row) => row.kb_id),
      }
    })
  }
}
