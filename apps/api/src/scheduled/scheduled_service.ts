import { createHash } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import { projectArchivedError, projectNotFoundError } from '../projects/projects_validation.js'
import {
  hasScheduleInput,
  nextRunAt,
  parseTaskIdempotencyKey,
  nextRunForTaskFields,
  resolveScheduleInput,
  scheduledTaskCreateSchema,
  scheduledTaskNotFoundError,
  scheduledTaskRunNotFoundError,
  scheduledTaskRunsQuerySchema,
  scheduledTaskUpdateSchema,
  taskAlreadyRunningError,
  taskPausedError,
  taskRunNotFailedError,
  validationError,
  zodErrorForScheduled,
} from './scheduled_validation.js'

export interface ScheduledRequestContext {
  requestId: string
  ip?: string
  userAgent?: string
}

export interface ScheduledTaskView {
  id: string
  name: string
  project_id: string | null
  agent_id: string | null
  schedule_preset: string
  schedule_kind: 'daily' | 'weekdays' | 'weekly' | 'monthly'
  schedule_time: string
  schedule_weekday: number | null
  schedule_day: number | null
  timezone: string
  prompt: string
  status: 'active' | 'paused'
  paused_by_project_archive: boolean
  next_run_at: string | null
  last_run_at: string | null
  last_run_status: 'succeeded' | 'failed' | null
  version: number
  created_at: string
  updated_at: string
}

export interface TaskRunView {
  id: string
  task_id: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'
  trigger: 'schedule' | 'manual' | 'retry'
  attempt: number
  idempotency_key: string
  scheduled_for: string | null
  queued_at: string
  started_at: string | null
  finished_at: string | null
  duration_ms: number | null
  error_code: string | null
  error_message: string | null
  summary: string | null
  artifact_id: string | null
  conversation_id: string | null
  created_at: string
}

interface TaskRow {
  id: string
  user_id: string
  name: string
  project_id: string | null
  agent_id: string | null
  schedule_kind: 'daily' | 'weekdays' | 'weekly' | 'monthly'
  schedule_time: string
  schedule_weekday: number | null
  schedule_day: number | null
  schedule_preset: string
  timezone: string
  prompt: string
  status: 'active' | 'paused'
  paused_by_project_archive: boolean
  next_run_at: Date | string | null
  last_run_at: Date | string | null
  last_run_status: 'succeeded' | 'failed' | null
  version: number
  created_at: Date | string
  updated_at: Date | string
}

interface TaskRunRow {
  id: string
  task_id: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled'
  trigger: 'schedule' | 'manual' | 'retry'
  attempt: number
  idempotency_key: string
  scheduled_for: Date | string | null
  queued_at: Date | string
  started_at: Date | string | null
  finished_at: Date | string | null
  duration_ms: number | null
  error_code: string | null
  error_message: string | null
  summary: string | null
  artifact_id: string | null
  conversation_id: string | null
  created_at: Date | string
}

const TASK_COLUMNS = `id, user_id, name, project_id, agent_id, schedule_kind, schedule_time,
  schedule_weekday, schedule_day, schedule_preset, timezone, prompt, status, paused_by_project_archive,
  next_run_at, last_run_at, last_run_status, version, created_at, updated_at`
const RUN_COLUMNS = `id, task_id, status, trigger, attempt, idempotency_key, scheduled_for,
  queued_at, started_at, finished_at, duration_ms, error_code, error_message, summary,
  artifact_id, conversation_id, created_at`

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function isoOrNull(value: Date | string | null): string | null {
  return value ? iso(value) : null
}

function mapTask(row: TaskRow): ScheduledTaskView {
  return {
    id: row.id,
    name: row.name,
    project_id: row.project_id,
    agent_id: row.agent_id,
    schedule_preset: row.schedule_preset,
    schedule_kind: row.schedule_kind,
    schedule_time: row.schedule_time,
    schedule_weekday: row.schedule_weekday,
    schedule_day: row.schedule_day,
    timezone: row.timezone,
    prompt: row.prompt,
    status: row.status,
    paused_by_project_archive: row.paused_by_project_archive,
    next_run_at: isoOrNull(row.next_run_at),
    last_run_at: isoOrNull(row.last_run_at),
    last_run_status: row.last_run_status,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

function mapRun(row: TaskRunRow): TaskRunView {
  return {
    id: row.id,
    task_id: row.task_id,
    status: row.status,
    trigger: row.trigger,
    attempt: row.attempt,
    idempotency_key: row.idempotency_key,
    scheduled_for: isoOrNull(row.scheduled_for),
    queued_at: iso(row.queued_at),
    started_at: isoOrNull(row.started_at),
    finished_at: isoOrNull(row.finished_at),
    duration_ms: row.duration_ms,
    error_code: row.error_code,
    error_message: row.error_message,
    summary: row.summary,
    artifact_id: row.artifact_id,
    conversation_id: row.conversation_id,
    created_at: iso(row.created_at),
  }
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505'
}

function duplicateNameError(): AppError {
  return new AppError(409, 'CONFLICT', '已存在同名定时任务', [
    { field: 'name', reason: 'duplicate' },
  ])
}

function requestHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')
}

export class ScheduledTasksService {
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

  private async requireTaskRow(
    client: PoolClient,
    userId: string,
    taskId: string,
    forUpdate = false,
  ): Promise<TaskRow> {
    if (!/^[0-9a-f-]{36}$/i.test(taskId)) throw scheduledTaskNotFoundError()
    const res = await client.query<TaskRow>(
      `SELECT ${TASK_COLUMNS} FROM scheduled_tasks WHERE id = $1 AND user_id = $2${
        forUpdate ? ' FOR UPDATE' : ''
      }`,
      [taskId, userId],
    )
    const row = res.rows[0]
    if (!row) throw scheduledTaskNotFoundError()
    return row
  }

  private async validateProjectSelection(
    client: PoolClient,
    userId: string,
    projectId: string | null | undefined,
  ): Promise<void> {
    if (!projectId) return
    const res = await client.query<{ status: string }>(
      `SELECT status FROM projects WHERE id = $1 AND user_id = $2`,
      [projectId, userId],
    )
    const row = res.rows[0]
    if (!row) throw projectNotFoundError()
    if (row.status === 'archived') throw projectArchivedError()
  }

  private async validateAgentSelection(
    client: PoolClient,
    userId: string,
    agentId: string | null | undefined,
  ): Promise<void> {
    if (!agentId) return
    const res = await client.query(`SELECT 1 FROM agents WHERE id = $1 AND user_id = $2`, [
      agentId,
      userId,
    ])
    if (!res.rowCount) throw new AppError(404, 'NOT_FOUND', '智能体不存在或无权访问')
  }

  private async readIdempotent(
    client: PoolClient,
    userId: string,
    scope: string,
    key: string,
    hash: string,
  ): Promise<unknown | null> {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `${userId}:${scope}:${key}`,
    ])
    const res = await client.query<{ request_hash: string; response: unknown }>(
      `SELECT request_hash, response FROM request_idempotency
       WHERE user_id = $1 AND scope = $2 AND idempotency_key = $3`,
      [userId, scope, key],
    )
    const row = res.rows[0]
    if (!row) return null
    if (row.request_hash !== hash) {
      throw new AppError(409, 'CONFLICT', '幂等键已用于不同请求', [
        { field: 'Idempotency-Key', reason: 'reused' },
      ])
    }
    return row.response
  }

  private async storeIdempotent(
    client: PoolClient,
    userId: string,
    scope: string,
    key: string,
    hash: string,
    response: unknown,
  ): Promise<void> {
    await client.query(
      `INSERT INTO request_idempotency (user_id, scope, idempotency_key, request_hash, response)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [userId, scope, key, hash, JSON.stringify(response)],
    )
  }

  private async insertRunOutbox(
    client: PoolClient,
    run: TaskRunView,
    userId: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
       VALUES ('task_run', $1, 'task.run', $2::jsonb)`,
      [
        run.id,
        JSON.stringify({
          task_run_id: run.id,
          task_id: run.task_id,
          user_id: userId,
          attempt: run.attempt,
        }),
      ],
    )
  }

  async listTasks(userId: string): Promise<{ items: ScheduledTaskView[] }> {
    const rows = await this.withUserContext(userId, async (client) => {
      const res = await client.query<TaskRow>(
        `SELECT ${TASK_COLUMNS} FROM scheduled_tasks
         WHERE user_id = $1 ORDER BY updated_at DESC, id DESC`,
        [userId],
      )
      return res.rows
    })
    return { items: rows.map(mapTask) }
  }

  async getTask(userId: string, taskId: string): Promise<ScheduledTaskView> {
    const row = await this.withUserContext(userId, (client) =>
      this.requireTaskRow(client, userId, taskId),
    )
    return mapTask(row)
  }

  async createTask(
    userId: string,
    body: unknown,
    context: ScheduledRequestContext,
  ): Promise<ScheduledTaskView> {
    const parsed = scheduledTaskCreateSchema.safeParse(body)
    if (!parsed.success) throw zodErrorForScheduled(parsed.error)
    const input = parsed.data
    const spec = resolveScheduleInput(input)
    try {
      const task = await this.withUserContext(userId, async (client) => {
        await this.validateProjectSelection(client, userId, input.project_id)
        await this.validateAgentSelection(client, userId, input.agent_id)
        const inserted = await client.query<TaskRow>(
          `INSERT INTO scheduled_tasks
             (user_id, name, project_id, agent_id, schedule_kind, schedule_time,
              schedule_weekday, schedule_day, schedule_preset, prompt, next_run_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           RETURNING ${TASK_COLUMNS}`,
          [
            userId,
            input.name,
            input.project_id ?? null,
            input.agent_id ?? null,
            spec.kind,
            spec.time,
            spec.weekday,
            spec.day,
            spec.preset,
            input.prompt,
            nextRunAt(spec, new Date()),
          ],
        )
        return mapTask(inserted.rows[0]!)
      })
      await this.audit.log({
        userId,
        category: '任务',
        action: 'task.create',
        result: 'success',
        requestId: context.requestId,
        target: task.name,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { task_id: task.id, schedule_preset: task.schedule_preset },
      })
      return task
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateNameError()
      throw err
    }
  }

  async updateTask(
    userId: string,
    taskId: string,
    body: unknown,
    context: ScheduledRequestContext,
  ): Promise<ScheduledTaskView> {
    const parsed = scheduledTaskUpdateSchema.safeParse(body)
    if (!parsed.success) throw zodErrorForScheduled(parsed.error)
    const input = parsed.data
    try {
      const outcome = await this.withUserContext(userId, async (client) => {
        const current = await this.requireTaskRow(client, userId, taskId, true)
        if (input.project_id !== undefined) {
          await this.validateProjectSelection(client, userId, input.project_id)
        }
        if (input.agent_id !== undefined) {
          await this.validateAgentSelection(client, userId, input.agent_id)
        }
        const scheduleChanged = hasScheduleInput(input)
        const spec = scheduleChanged
          ? resolveScheduleInput(input)
          : {
              kind: current.schedule_kind,
              time: current.schedule_time,
              weekday: current.schedule_weekday,
              day: current.schedule_day,
              preset: current.schedule_preset,
            }
        const nextRunAtValue =
          current.status === 'active'
            ? scheduleChanged || current.next_run_at === null
              ? nextRunAt(spec, new Date())
              : current.next_run_at
            : null
        const updated = await client.query<TaskRow>(
          `UPDATE scheduled_tasks
              SET name = $3, project_id = $4, agent_id = $5,
                  schedule_kind = $6, schedule_time = $7, schedule_weekday = $8,
                  schedule_day = $9, schedule_preset = $10, prompt = $11,
                  next_run_at = $12, version = version + 1, updated_at = now()
            WHERE id = $1 AND user_id = $2
            RETURNING ${TASK_COLUMNS}`,
          [
            taskId,
            userId,
            input.name ?? current.name,
            input.project_id === undefined ? current.project_id : input.project_id,
            input.agent_id === undefined ? current.agent_id : input.agent_id,
            spec.kind,
            spec.time,
            spec.weekday,
            spec.day,
            spec.preset,
            input.prompt ?? current.prompt,
            nextRunAtValue,
          ],
        )
        return { task: mapTask(updated.rows[0]!), previous: current }
      })
      await this.audit.log({
        userId,
        category: '任务',
        action: 'task.update',
        result: 'success',
        requestId: context.requestId,
        target: outcome.task.name,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: {
          task_id: outcome.task.id,
          schedule_preset: outcome.task.schedule_preset,
          preset_changed: outcome.previous.schedule_preset !== outcome.task.schedule_preset,
        },
      })
      return outcome.task
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateNameError()
      throw err
    }
  }

  async pauseTask(
    userId: string,
    taskId: string,
    context: ScheduledRequestContext,
  ): Promise<ScheduledTaskView> {
    const outcome = await this.withUserContext(userId, async (client) => {
      const current = await this.requireTaskRow(client, userId, taskId, true)
      if (current.status === 'paused') return { task: mapTask(current), changed: false }
      const updated = await client.query<TaskRow>(
        `UPDATE scheduled_tasks
            SET status = 'paused', next_run_at = NULL,
                paused_by_project_archive = false,
                version = version + 1, updated_at = now()
          WHERE id = $1 AND user_id = $2
          RETURNING ${TASK_COLUMNS}`,
        [taskId, userId],
      )
      return { task: mapTask(updated.rows[0]!), changed: true }
    })
    if (outcome.changed) {
      await this.audit.log({
        userId,
        category: '任务',
        action: 'task.pause',
        result: 'success',
        requestId: context.requestId,
        target: outcome.task.name,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { task_id: outcome.task.id },
      })
    }
    return outcome.task
  }

  async resumeTask(
    userId: string,
    taskId: string,
    context: ScheduledRequestContext,
  ): Promise<ScheduledTaskView> {
    const outcome = await this.withUserContext(userId, async (client) => {
      const current = await this.requireTaskRow(client, userId, taskId, true)
      if (current.project_id) {
        const project = await client.query<{ status: string }>(
          `SELECT status FROM projects WHERE id = $1 AND user_id = $2`,
          [current.project_id, userId],
        )
        if (project.rows[0]?.status === 'archived') throw projectArchivedError()
      }
      if (current.status === 'active' && !current.paused_by_project_archive) {
        return { task: mapTask(current), changed: false }
      }
      const updated = await client.query<TaskRow>(
        `UPDATE scheduled_tasks
            SET status = 'active', paused_by_project_archive = false,
                next_run_at = $3, version = version + 1, updated_at = now()
          WHERE id = $1 AND user_id = $2
          RETURNING ${TASK_COLUMNS}`,
        [taskId, userId, nextRunForTaskFields(current, new Date())],
      )
      return { task: mapTask(updated.rows[0]!), changed: true }
    })
    if (outcome.changed) {
      await this.audit.log({
        userId,
        category: '任务',
        action: 'task.resume',
        result: 'success',
        requestId: context.requestId,
        target: outcome.task.name,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { task_id: outcome.task.id },
      })
    }
    return outcome.task
  }

  async deleteTask(
    userId: string,
    taskId: string,
    context: ScheduledRequestContext,
  ): Promise<void> {
    const removed = await this.withUserContext(userId, async (client) => {
      const current = await this.requireTaskRow(client, userId, taskId, true)
      await client.query(
        `DELETE FROM notifications
          WHERE user_id = $1 AND link->>'task_id' = $2`,
        [userId, taskId],
      )
      await client.query(`DELETE FROM scheduled_tasks WHERE id = $1 AND user_id = $2`, [
        taskId,
        userId,
      ])
      return current
    })
    await this.audit.log({
      userId,
      category: '任务',
      action: 'task.delete',
      result: 'success',
      requestId: context.requestId,
      target: removed.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { task_id: removed.id },
    })
  }

  async runNow(
    userId: string,
    taskId: string,
    rawIdempotencyKey: string | undefined,
    context: ScheduledRequestContext,
  ): Promise<TaskRunView> {
    const idempotencyKey = parseTaskIdempotencyKey(rawIdempotencyKey)
    const hash = requestHash({ operation: 'task.run', task_id: taskId })
    const outcome = await this.withUserContext(userId, async (client) => {
      const replay = await this.readIdempotent(
        client,
        userId,
        'scheduled_task.run',
        idempotencyKey,
        hash,
      )
      if (replay) return { run: replay as TaskRunView, created: false }
      const task = await this.requireTaskRow(client, userId, taskId, true)
      if (task.project_id) {
        const project = await client.query<{ status: string }>(
          `SELECT status FROM projects WHERE id = $1 AND user_id = $2`,
          [task.project_id, userId],
        )
        if (project.rows[0]?.status === 'archived') throw projectArchivedError()
      }
      if (task.status !== 'active') throw taskPausedError()
      const active = await client.query(
        `SELECT 1 FROM task_runs WHERE task_id = $1 AND user_id = $2 AND status IN ('queued', 'running')`,
        [taskId, userId],
      )
      if (active.rowCount) throw taskAlreadyRunningError()
      const inserted = await client.query<TaskRunRow>(
        `INSERT INTO task_runs (user_id, task_id, trigger, attempt, idempotency_key)
         VALUES ($1, $2, 'manual', 1, $3)
         RETURNING ${RUN_COLUMNS}`,
        [userId, taskId, `manual:${idempotencyKey}`.slice(0, 120)],
      )
      const run = mapRun(inserted.rows[0]!)
      await this.insertRunOutbox(client, run, userId)
      await this.storeIdempotent(client, userId, 'scheduled_task.run', idempotencyKey, hash, run)
      return { run, created: true, taskName: task.name }
    })
    if (outcome.created) {
      await this.audit.log({
        userId,
        category: '任务',
        action: 'task.run',
        result: 'success',
        requestId: context.requestId,
        target: outcome.taskName,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { task_id: taskId, task_run_id: outcome.run.id, trigger: 'manual' },
      })
    }
    return outcome.run
  }

  async listRuns(
    userId: string,
    taskId: string,
    rawQuery: Record<string, unknown>,
  ): Promise<{ items: TaskRunView[] }> {
    const parsed = scheduledTaskRunsQuerySchema.safeParse(rawQuery)
    if (!parsed.success) throw zodErrorForScheduled(parsed.error)
    const rows = await this.withUserContext(userId, async (client) => {
      await this.requireTaskRow(client, userId, taskId)
      const res = await client.query<TaskRunRow>(
        `SELECT ${RUN_COLUMNS} FROM task_runs
         WHERE task_id = $1 AND user_id = $2
         ORDER BY created_at DESC, id DESC
         LIMIT $3`,
        [taskId, userId, parsed.data.limit],
      )
      return res.rows
    })
    return { items: rows.map(mapRun) }
  }

  async retryRun(
    userId: string,
    runId: string,
    rawIdempotencyKey: string | undefined,
    context: ScheduledRequestContext,
  ): Promise<TaskRunView> {
    const idempotencyKey = parseTaskIdempotencyKey(rawIdempotencyKey)
    const hash = requestHash({ operation: 'task.retry', run_id: runId })
    const outcome = await this.withUserContext(userId, async (client) => {
      const replay = await this.readIdempotent(
        client,
        userId,
        'scheduled_task.retry',
        idempotencyKey,
        hash,
      )
      if (replay) return { run: replay as TaskRunView, created: false }
      if (!/^[0-9a-f-]{36}$/i.test(runId)) throw scheduledTaskRunNotFoundError()
      const failed = await client.query<TaskRunRow>(
        `SELECT ${RUN_COLUMNS} FROM task_runs
         WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [runId, userId],
      )
      const original = failed.rows[0]
      if (!original) throw scheduledTaskRunNotFoundError()
      if (original.status !== 'failed') throw taskRunNotFailedError()
      const task = await this.requireTaskRow(client, userId, original.task_id, true)
      if (task.project_id) {
        const project = await client.query<{ status: string }>(
          `SELECT status FROM projects WHERE id = $1 AND user_id = $2`,
          [task.project_id, userId],
        )
        if (project.rows[0]?.status === 'archived') throw projectArchivedError()
      }
      if (task.status !== 'active') throw taskPausedError()
      const active = await client.query(
        `SELECT 1 FROM task_runs WHERE task_id = $1 AND user_id = $2 AND status IN ('queued', 'running')`,
        [task.id, userId],
      )
      if (active.rowCount) throw taskAlreadyRunningError()
      const inserted = await client.query<TaskRunRow>(
        `INSERT INTO task_runs (user_id, task_id, trigger, attempt, idempotency_key)
         VALUES ($1, $2, 'manual', 1, $3)
         RETURNING ${RUN_COLUMNS}`,
        [userId, task.id, `retry:${idempotencyKey}`.slice(0, 120)],
      )
      const run = mapRun(inserted.rows[0]!)
      await this.insertRunOutbox(client, run, userId)
      await this.storeIdempotent(client, userId, 'scheduled_task.retry', idempotencyKey, hash, run)
      return { run, created: true, taskName: task.name }
    })
    if (outcome.created) {
      await this.audit.log({
        userId,
        category: '任务',
        action: 'task.retry',
        result: 'success',
        requestId: context.requestId,
        target: outcome.taskName,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { task_id: outcome.run.task_id, task_run_id: outcome.run.id, from_run_id: runId },
      })
    }
    return outcome.run
  }
}

export function scheduledTaskRouteIdError(): AppError {
  return validationError('id', 'invalid', '任务 ID 格式不正确')
}
