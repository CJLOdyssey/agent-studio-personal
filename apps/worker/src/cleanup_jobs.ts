import type { Pool } from 'pg'
import type { ObjectStorage } from '@agentstudio/platform'

export interface CleanupJobLogger {
  info: (obj: Record<string, unknown>, msg: string) => void
  warn: (obj: Record<string, unknown>, msg: string) => void
}

interface CleanupJobRow {
  id: string
  resource_type: string
  resource_id: string
  object_key: string | null
  attempt: number
}

const MAX_CLEANUP_ATTEMPTS = 10

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : 'unknown'
}

/**
 * Claims due cleanup_jobs rows, deletes their object storage keys and records
 * retry/failure compensation state. Safe to call repeatedly from the maintenance sweep.
 */
export async function processCleanupJobs(input: {
  pool: Pool
  storage: ObjectStorage
  logger?: CleanupJobLogger
  limit?: number
}): Promise<{ claimed: number; succeeded: number; failed: number }> {
  const limit = input.limit ?? 20
  await input.pool.query(
    `UPDATE cleanup_jobs
     SET status = 'pending', next_run_at = now(), updated_at = now()
     WHERE status = 'processing' AND updated_at < now() - interval '10 minutes'`,
  )
  const claimed = await input.pool.query<CleanupJobRow>(
    `UPDATE cleanup_jobs
     SET status = 'processing', attempt = attempt + 1, updated_at = now()
     WHERE id IN (
       SELECT id FROM cleanup_jobs
       WHERE status = 'pending' AND next_run_at <= now()
       ORDER BY next_run_at ASC, id ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING id, resource_type, resource_id, object_key, attempt`,
    [limit],
  )
  let succeeded = 0
  let failed = 0
  for (const job of claimed.rows) {
    try {
      if (job.object_key) await input.storage.deleteObject(job.object_key)
      await input.pool.query(
        `UPDATE cleanup_jobs
         SET status = 'succeeded', last_error = NULL, updated_at = now()
         WHERE id = $1`,
        [job.id],
      )
      succeeded += 1
    } catch (err) {
      failed += 1
      const terminal = job.attempt >= MAX_CLEANUP_ATTEMPTS
      const backoffMinutes = Math.min(60, 5 * job.attempt)
      await input.pool.query(
        `UPDATE cleanup_jobs
         SET status = $2, next_run_at = now() + ($3::text || ' minutes')::interval,
             last_error = $4, updated_at = now()
         WHERE id = $1`,
        [
          job.id,
          terminal ? 'failed' : 'pending',
          String(backoffMinutes),
          `${errorName(err)}: cleanup object delete failed`.slice(0, 300),
        ],
      )
      input.logger?.warn(
        {
          cleanup_job_id: job.id,
          resource_type: job.resource_type,
          attempt: job.attempt,
          terminal,
          error: errorName(err),
        },
        'cleanup job failed; retry scheduled',
      )
    }
  }
  if (claimed.rowCount) {
    input.logger?.info(
      { claimed: claimed.rowCount, succeeded, failed },
      'processed object cleanup jobs',
    )
  }
  return { claimed: claimed.rowCount ?? 0, succeeded, failed }
}
