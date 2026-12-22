import type { Pool } from 'pg'
import type { Queue } from 'bullmq'
import {
  SCHEDULED_TASK_RUN_JOB_NAME,
  SCHEDULED_TASK_RUNS_QUEUE_NAME,
  nextScheduleOccurrence,
  type ScheduleKind,
} from '@agentstudio/contracts'

export interface ScheduledTaskQueueData {
  taskRunId: string
  userId: string
  attempt: number
}

export interface ScheduledSweepLogger {
  info: (obj: Record<string, unknown>, msg: string) => void
  warn: (obj: Record<string, unknown>, msg: string) => void
  error: (obj: Record<string, unknown>, msg: string) => void
}

export interface ScheduledSweepResult {
  created: number
  published: number
  enqueued: number
  cleaned: number
}

type TaskQueue = Pick<Queue<ScheduledTaskQueueData>, 'add'>

function jobIdFor(runId: string, attempt: number): string {
  return `task-run-${runId}-${attempt}`
}

interface DueTaskRow {
  id: string
  user_id: string
  next_run_at: Date | string
  schedule_preset: string
  schedule_kind: ScheduleKind
  schedule_time: string
  schedule_weekday: number | null
  schedule_day: number | null
}

const MISSED_BACKFILL_WINDOW_MS = 60 * 60 * 1000

function nextRunForRow(task: DueTaskRow, after: Date): Date {
  return nextScheduleOccurrence(
    {
      kind: task.schedule_kind,
      time: task.schedule_time,
      weekday: task.schedule_weekday,
      day: task.schedule_day,
    },
    after,
  )
}

interface TaskRunQueueRow {
  id: string
  user_id: string
  attempt: number
}

export async function publishTaskRunOutbox(input: {
  maintenancePool: Pool
  queue: TaskQueue
  logger?: ScheduledSweepLogger
  limit?: number
}): Promise<number> {
  const outboxRows = await input.maintenancePool.query<{
    id: string
    payload: Record<string, unknown>
    outbox_attempt: number
  }>(
    `SELECT id, payload, attempt AS outbox_attempt
       FROM outbox
      WHERE event_type = 'task.run' AND aggregate_type = 'task_run'
        AND status = 'pending' AND available_at <= now()
      ORDER BY id ASC
      LIMIT $1`,
    [input.limit ?? 100],
  )
  let published = 0
  for (const event of outboxRows.rows) {
    try {
      const runId = String(event.payload.task_run_id ?? '')
      const userId = String(event.payload.user_id ?? '')
      const attempt = Number(event.payload.attempt ?? 1)
      if (!/^[0-9a-f-]{36}$/i.test(runId) || !/^[0-9a-f-]{36}$/i.test(userId)) {
        throw new Error('invalid task run outbox payload')
      }
      const run = await input.maintenancePool.query<{ status: string; attempt: number }>(
        `SELECT status::text AS status, attempt FROM task_runs WHERE id = $1 AND user_id = $2`,
        [runId, userId],
      )
      const row = run.rows[0]
      if (row && row.status === 'queued' && row.attempt === attempt) {
        await input.queue.add(
          SCHEDULED_TASK_RUN_JOB_NAME,
          { taskRunId: runId, userId, attempt },
          {
            jobId: jobIdFor(runId, attempt),
            removeOnComplete: true,
            removeOnFail: 100,
          },
        )
      }
      await input.maintenancePool.query(
        `UPDATE outbox SET status = 'published', published_at = now(), last_error = NULL
          WHERE id = $1 AND status = 'pending'`,
        [event.id],
      )
      published += 1
    } catch (err) {
      const nextAttempt = Number(event.outbox_attempt ?? 0) + 1
      const terminal = nextAttempt >= 5
      await input.maintenancePool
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
            err instanceof Error ? err.name.slice(0, 300) : 'unknown',
          ],
        )
        .catch(() => undefined)
      input.logger?.warn(
        { outbox_id: event.id, attempt: nextAttempt },
        'publish task run outbox failed',
      )
    }
  }
  return published
}

export async function recoverQueuedTaskRuns(input: {
  maintenancePool: Pool
  queue: TaskQueue
  limit?: number
}): Promise<number> {
  const due = await input.maintenancePool.query<TaskRunQueueRow>(
    `SELECT id, user_id, attempt
       FROM task_runs
      WHERE status = 'queued' AND queued_at <= now()
      ORDER BY queued_at ASC, id ASC
      LIMIT $1`,
    [input.limit ?? 100],
  )
  let enqueued = 0
  for (const run of due.rows) {
    await input.queue.add(
      SCHEDULED_TASK_RUN_JOB_NAME,
      { taskRunId: run.id, userId: run.user_id, attempt: run.attempt },
      {
        jobId: jobIdFor(run.id, run.attempt),
        removeOnComplete: true,
        removeOnFail: 100,
      },
    )
    enqueued += 1
  }
  return enqueued
}

export async function cleanupTaskRunHistory(input: {
  maintenancePool: Pool
  retentionDays?: number
}): Promise<number> {
  const result = await input.maintenancePool.query(
    `DELETE FROM task_runs
      WHERE status IN ('succeeded', 'failed', 'canceled')
        AND COALESCE(finished_at, created_at) < now() - make_interval(days => $1)`,
    [input.retentionDays ?? 90],
  )
  return result.rowCount ?? 0
}

/**
 * Claims due active schedules under row locks, creates idempotent queued task runs and
 * advances next_run_at to the next future occurrence. Missed triggers collapse into one run.
 */
export async function claimDueSchedules(input: {
  maintenancePool: Pool
  now?: Date
  limit?: number
}): Promise<number> {
  const now = input.now ?? new Date()
  const client = await input.maintenancePool.connect()
  let created = 0
  try {
    await client.query('BEGIN')
    const due = await client.query<DueTaskRow>(
      `SELECT id, user_id, next_run_at, schedule_preset, schedule_kind, schedule_time,
              schedule_weekday, schedule_day
         FROM scheduled_tasks
        WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= $1
        ORDER BY next_run_at ASC, id ASC
        LIMIT $2
        FOR UPDATE SKIP LOCKED`,
      [now, input.limit ?? 100],
    )
    for (const task of due.rows) {
      const originalNext =
        task.next_run_at instanceof Date ? task.next_run_at : new Date(task.next_run_at)
      const missedByMs = now.getTime() - originalNext.getTime()
      if (missedByMs <= MISSED_BACKFILL_WINDOW_MS) {
        const idempotencyKey = `${task.id}:${originalNext.toISOString()}`.slice(0, 120)
        const inserted = await client.query<{ id: string; attempt: number }>(
          `INSERT INTO task_runs
             (user_id, task_id, trigger, attempt, idempotency_key, scheduled_for)
           VALUES ($1, $2, 'schedule', 1, $3, $4)
           ON CONFLICT (task_id, idempotency_key) DO NOTHING
           RETURNING id, attempt`,
          [task.user_id, task.id, idempotencyKey, originalNext],
        )
        const run = inserted.rows[0]
        if (run) {
          await client.query(
            `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
             VALUES ('task_run', $1, 'task.run', $2::jsonb)`,
            [
              run.id,
              JSON.stringify({
                task_run_id: run.id,
                task_id: task.id,
                user_id: task.user_id,
                attempt: run.attempt,
              }),
            ],
          )
          created += 1
        }
      }
      const nextBase = new Date(Math.max(now.getTime(), originalNext.getTime()))
      const nextRun = nextRunForRow(task, nextBase)
      await client.query(
        `UPDATE scheduled_tasks
            SET next_run_at = $3, version = version + 1, updated_at = now()
          WHERE id = $1 AND user_id = $2 AND status = 'active'`,
        [task.id, task.user_id, nextRun],
      )
    }
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw err
  } finally {
    client.release()
  }
  return created
}

export async function runScheduledTaskSweep(input: {
  maintenancePool: Pool
  queue: TaskQueue
  logger?: ScheduledSweepLogger
  now?: Date
}): Promise<ScheduledSweepResult> {
  const created = await claimDueSchedules({
    maintenancePool: input.maintenancePool,
    ...(input.now ? { now: input.now } : {}),
  })
  const published = await publishTaskRunOutbox({
    maintenancePool: input.maintenancePool,
    queue: input.queue,
    ...(input.logger ? { logger: input.logger } : {}),
  })
  const enqueued = await recoverQueuedTaskRuns({
    maintenancePool: input.maintenancePool,
    queue: input.queue,
  })
  const cleaned = await cleanupTaskRunHistory({ maintenancePool: input.maintenancePool })
  if (created > 0 || published > 0 || enqueued > 0 || cleaned > 0) {
    input.logger?.info({ created, published, enqueued, cleaned }, 'scheduled task sweep completed')
  }
  return { created, published, enqueued, cleaned }
}

export { SCHEDULED_TASK_RUN_JOB_NAME, SCHEDULED_TASK_RUNS_QUEUE_NAME }
