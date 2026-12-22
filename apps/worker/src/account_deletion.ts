import { Queue, Worker } from 'bullmq'
import type { Pool } from 'pg'
import { connectionFromUrl } from './worker.js'

export const MAINTENANCE_QUEUE_NAME = 'agentstudio-maintenance'
export const ACCOUNT_DELETE_JOB_NAME = 'account-delete'
const STALE_RUNNING_SECONDS = 10 * 60

export interface MaintenanceLogger {
  info: (obj: Record<string, unknown>, msg: string) => void
  warn: (obj: Record<string, unknown>, msg: string) => void
  error: (obj: Record<string, unknown>, msg: string) => void
}

/**
 * User-owned tables purged when an account deletion request matures.
 * Append new business tables here as they are introduced; `audit_logs` is intentionally
 * retained for its legal/audit retention period and `users` becomes an anonymized tombstone
 * (email blanked, email_hash preserved for anti-abuse).
 */
export const ACCOUNT_DELETION_TABLES = [
  'user_settings',
  'kb_chunks',
  'kb_test_history',
  'kb_document_staging',
  'kb_documents',
  'knowledge_bases',
  'kb_folders',
  'models',
  'providers',
  'assistant_memories',
  'task_runs',
  'artifact_versions',
  'artifacts',
  'scheduled_tasks',
  'tool_calls',
  'messages',
  'conversations',
  'usage_events',
  'usage_monthly_budget_counters',
  'notifications',
  'auth_sessions',
  'cleanup_jobs',
  'files',
] as const

export interface AccountDeleteJobData {
  jobId: string
}

export interface MaintenanceSweepResult {
  recovered: number
  enqueued: string[]
}

export type AccountDeletionResult =
  | { processed: true; jobId: string; deletedCounts: Record<string, number> }
  | {
      processed: false
      jobId: string
      reason:
        | 'not_due_or_claimed'
        | 'canceled'
        | 'already_deleted'
        | 'user_missing'
        | 'invalid_state'
        | 'retry_scheduled'
        | 'failed'
    }

interface ClaimedJobRow {
  id: string
  user_id: string
  attempt: number
  max_attempts: number
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'unknown'
}

export async function runMaintenanceSweep(
  pool: Pool,
  queue: Queue<AccountDeleteJobData>,
  logger?: MaintenanceLogger,
): Promise<MaintenanceSweepResult> {
  const recovered = await pool.query(
    `UPDATE async_jobs
     SET status = CASE WHEN attempt >= max_attempts THEN 'failed'::job_status ELSE 'queued'::job_status END,
         error_code = CASE WHEN attempt >= max_attempts THEN 'ACCOUNT_DELETE_TIMEOUT' ELSE error_code END,
         error_message = CASE WHEN attempt >= max_attempts THEN '账号注销清理超时' ELSE error_message END,
         finished_at = CASE WHEN attempt >= max_attempts THEN now() ELSE finished_at END,
         run_after = CASE WHEN attempt >= max_attempts THEN run_after ELSE now() END,
         updated_at = now()
     WHERE type = 'account_delete'
       AND status = 'running'
       AND started_at < now() - make_interval(secs => $1)`,
    [STALE_RUNNING_SECONDS],
  )

  const due = await pool.query<{ id: string }>(
    `SELECT id FROM async_jobs
     WHERE type = 'account_delete' AND status = 'queued' AND run_after <= now()
     ORDER BY run_after ASC, id ASC
     LIMIT 100`,
  )
  const enqueued: string[] = []
  for (const row of due.rows) {
    await queue.add(
      ACCOUNT_DELETE_JOB_NAME,
      { jobId: row.id },
      { jobId: row.id, removeOnComplete: true, removeOnFail: 100 },
    )
    enqueued.push(row.id)
  }
  if (enqueued.length > 0) {
    logger?.info({ enqueued: enqueued.length }, 'maintenance sweep enqueued due account deletions')
  }
  return { recovered: recovered.rowCount ?? 0, enqueued }
}

async function recordJobFailure(
  pool: Pool,
  jobId: string,
  attempt: number,
  maxAttempts: number,
  logger?: MaintenanceLogger,
): Promise<'retry_scheduled' | 'failed'> {
  const exhausted = attempt >= maxAttempts
  const delaySeconds = Math.min(3600, 30 * 2 ** Math.max(attempt - 1, 0))
  await pool.query(
    `UPDATE async_jobs
     SET status = $2::job_status,
         run_after = CASE WHEN $2 = 'queued' THEN now() + make_interval(secs => $3) ELSE run_after END,
         error_code = 'ACCOUNT_DELETE_FAILED',
         error_message = '账号注销清理失败',
         finished_at = CASE WHEN $2 = 'failed' THEN now() ELSE NULL END,
         updated_at = now()
     WHERE id = $1 AND status = 'running'`,
    [jobId, exhausted ? 'failed' : 'queued', delaySeconds],
  )
  logger?.warn(
    {
      job_id: jobId,
      attempt,
      max_attempts: maxAttempts,
      outcome: exhausted ? 'failed' : 'retry_scheduled',
    },
    'account deletion job failed',
  )
  return exhausted ? 'failed' : 'retry_scheduled'
}

export async function processAccountDeletionJob(input: {
  pool: Pool
  jobId: string
  logger?: MaintenanceLogger
}): Promise<AccountDeletionResult> {
  const { pool, jobId, logger } = input
  const claim = await pool.query<ClaimedJobRow>(
    `UPDATE async_jobs
     SET status = 'running', attempt = attempt + 1, started_at = now(), updated_at = now()
     WHERE id = $1 AND type = 'account_delete' AND status = 'queued'
       AND run_after <= now() AND attempt < max_attempts
     RETURNING id, user_id, attempt, max_attempts`,
    [jobId],
  )
  const job = claim.rows[0]
  if (!job) return { processed: false, jobId, reason: 'not_due_or_claimed' }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SELECT set_config('app.user_id', $1, true)", [job.user_id])
    const userRes = await client.query<{ status: string; email_hash: Buffer }>(
      'SELECT status, email_hash FROM users WHERE id = $1 FOR UPDATE',
      [job.user_id],
    )
    const user = userRes.rows[0]
    if (!user) {
      await client.query(
        `UPDATE async_jobs
         SET status = 'failed', error_code = 'ACCOUNT_DELETE_USER_MISSING',
             error_message = '账号不存在', finished_at = now(), updated_at = now()
         WHERE id = $1 AND status = 'running'`,
        [job.id],
      )
      await client.query('COMMIT')
      return { processed: false, jobId: job.id, reason: 'user_missing' }
    }
    if (user.status === 'active') {
      await client.query(
        `UPDATE async_jobs
         SET status = 'canceled', finished_at = now(), updated_at = now()
         WHERE id = $1 AND status = 'running'`,
        [job.id],
      )
      await client.query('COMMIT')
      return { processed: false, jobId: job.id, reason: 'canceled' }
    }
    if (user.status === 'deleted') {
      const nowRes = await client.query<{ now: Date }>('SELECT now() AS now')
      const completedAt = nowRes.rows[0]!.now
      await client.query(
        `UPDATE async_jobs
         SET status = 'succeeded', progress = 100, result = $2::jsonb,
             finished_at = $3, updated_at = now()
         WHERE id = $1 AND status = 'running'`,
        [
          job.id,
          JSON.stringify({
            job_id: job.id,
            completed_at: completedAt.toISOString(),
            already_deleted: true,
            deleted_counts: {},
            retained: ['audit_logs', 'users.email_hash'],
          }),
          completedAt,
        ],
      )
      await client.query('COMMIT')
      return { processed: false, jobId: job.id, reason: 'already_deleted' }
    }
    if (user.status !== 'pending_deletion') {
      await client.query(
        `UPDATE async_jobs
         SET status = 'failed', error_code = 'ACCOUNT_DELETE_STATE_INVALID',
             error_message = '账号状态不允许注销清理', finished_at = now(), updated_at = now()
         WHERE id = $1 AND status = 'running'`,
        [job.id],
      )
      await client.query('COMMIT')
      return { processed: false, jobId: job.id, reason: 'invalid_state' }
    }

    const deletedCounts: Record<string, number> = {}
    const userDocuments = await client.query<{ id: string }>(
      'SELECT id FROM kb_documents WHERE user_id = $1',
      [job.user_id],
    )
    const docIds = userDocuments.rows.map((row) => row.id)
    if (docIds.length > 0) {
      const deletedOutbox = await client.query(
        `DELETE FROM outbox
         WHERE aggregate_type = 'kb_document' AND aggregate_id = ANY($1::uuid[])`,
        [docIds],
      )
      deletedCounts['outbox'] = deletedOutbox.rowCount ?? 0
    } else {
      deletedCounts['outbox'] = 0
    }
    for (const table of ACCOUNT_DELETION_TABLES) {
      const deleted = await client.query(`DELETE FROM ${table} WHERE user_id = $1`, [job.user_id])
      deletedCounts[table] = deleted.rowCount ?? 0
    }
    const otherJobs = await client.query('DELETE FROM async_jobs WHERE user_id = $1 AND id <> $2', [
      job.user_id,
      job.id,
    ])
    deletedCounts['async_jobs'] = otherJobs.rowCount ?? 0

    const tombstone = await client.query(
      `UPDATE users
       SET email = '', status = 'deleted',
           terms_version = NULL, privacy_version = NULL, ai_notice_version = NULL,
           agreed_at = NULL, disabled_reason = NULL, last_login_at = NULL,
           failed_attempts = 0, locked_until = NULL, updated_at = now()
       WHERE id = $1 AND status = 'pending_deletion'
       RETURNING id`,
      [job.user_id],
    )
    if (tombstone.rowCount !== 1) throw new Error('account state changed during deletion')

    const nowRes = await client.query<{ now: Date }>('SELECT now() AS now')
    const completedAt = nowRes.rows[0]!.now
    const metadata = {
      job_id: job.id,
      completed_at: completedAt.toISOString(),
      deleted_counts: deletedCounts,
      retained: ['audit_logs', 'users.email_hash'],
    }
    await client.query(
      `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
       VALUES ($1, '账号', 'account_delete_completed', NULL, 'success', $2, $3::jsonb)`,
      [job.user_id, `account_delete:${job.id}`.slice(0, 64), JSON.stringify(metadata)],
    )
    const finished = await client.query(
      `UPDATE async_jobs
       SET status = 'succeeded', progress = 100, result = $2::jsonb,
           error_code = NULL, error_message = NULL, finished_at = $3, updated_at = now()
       WHERE id = $1 AND status = 'running'`,
      [job.id, JSON.stringify(metadata), completedAt],
    )
    if (finished.rowCount !== 1) throw new Error('account deletion job state changed')
    await client.query('COMMIT')
    logger?.info(
      {
        job_id: job.id,
        attempt: job.attempt,
        deleted_counts: deletedCounts,
        retained: metadata.retained,
      },
      'account deletion completed',
    )
    return { processed: true, jobId: job.id, deletedCounts }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined)
    logger?.error(
      { job_id: job.id, attempt: job.attempt, error: errorName(err) },
      'account deletion transaction failed',
    )
    const outcome = await recordJobFailure(
      pool,
      job.id,
      job.attempt,
      job.max_attempts,
      logger,
    ).catch((failureErr: unknown) => {
      logger?.error(
        { job_id: job.id, error: errorName(failureErr) },
        'failed to record account deletion job failure',
      )
      return 'failed' as const
    })
    return { processed: false, jobId: job.id, reason: outcome }
  } finally {
    client.release()
  }
}

export function createMaintenanceRunner(input: {
  pool: Pool
  redisUrl: string
  logger?: MaintenanceLogger
}) {
  const connection = connectionFromUrl(input.redisUrl)
  const queue = new Queue<AccountDeleteJobData>(MAINTENANCE_QUEUE_NAME, { connection })
  const worker = new Worker<AccountDeleteJobData>(
    MAINTENANCE_QUEUE_NAME,
    async (job) => {
      if (job.name !== ACCOUNT_DELETE_JOB_NAME || typeof job.data?.jobId !== 'string') {
        throw new Error('invalid maintenance job payload')
      }
      return processAccountDeletionJob({
        pool: input.pool,
        jobId: job.data.jobId,
        logger: input.logger,
      })
    },
    { connection, concurrency: 2 },
  )
  worker.on('error', (err) => {
    input.logger?.error({ error: errorName(err) }, 'maintenance worker error')
  })
  queue.on('error', (err) => {
    input.logger?.error({ error: errorName(err) }, 'maintenance queue error')
  })
  return {
    queue,
    worker,
    sweep: () => runMaintenanceSweep(input.pool, queue, input.logger),
    close: async () => {
      await worker.close().catch(() => undefined)
      await queue.close().catch(() => undefined)
    },
  }
}
