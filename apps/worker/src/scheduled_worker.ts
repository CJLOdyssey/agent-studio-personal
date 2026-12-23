import pg from 'pg'
import { Queue, Worker } from 'bullmq'
import { createLogger, loadConfig } from '@agentstudio/platform'
import { connectionFromUrl } from './worker.js'
import {
  SCHEDULED_TASK_RUN_JOB_NAME,
  SCHEDULED_TASK_RUNS_QUEUE_NAME,
  publishTaskRunOutbox,
  recoverQueuedTaskRuns,
  type ScheduledTaskQueueData,
} from './scheduled_tasks_scheduler.js'
import { Redis } from 'ioredis'
import { processScheduledTaskRun } from './scheduled_tasks_executor.js'
import { WorkerToolQuota } from './worker_tool_quota.js'

const RECOVERY_INTERVAL_MS = 5_000

async function main(): Promise<void> {
  const config = loadConfig()
  if (!config.MAINTENANCE_DATABASE_URL) {
    throw new Error('MAINTENANCE_DATABASE_URL is required for the scheduled task worker')
  }
  const logger = createLogger({
    service: 'agentstudio-scheduled-worker',
    env: config.NODE_ENV,
    level: config.LOG_LEVEL,
  })
  const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 6 })
  const maintenancePool = new pg.Pool({ connectionString: config.MAINTENANCE_DATABASE_URL, max: 2 })
  const connection = connectionFromUrl(config.REDIS_URL)
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null })
  const toolQuota = new WorkerToolQuota(redis, {
    callsPerHour: config.TOOL_CALLS_PER_HOUR,
    maxConcurrency: config.TOOL_MAX_CONCURRENCY,
  })
  const queue = new Queue<ScheduledTaskQueueData>(SCHEDULED_TASK_RUNS_QUEUE_NAME, { connection })
  const worker = new Worker<ScheduledTaskQueueData>(
    SCHEDULED_TASK_RUNS_QUEUE_NAME,
    async (job) => {
      if (job.name !== SCHEDULED_TASK_RUN_JOB_NAME) return { processed: false }
      const result = await processScheduledTaskRun({
        pool,
        userId: job.data.userId,
        taskRunId: job.data.taskRunId,
        attempt: job.data.attempt,
        logger,
        toolQuota,
      })
      return result
    },
    { connection, concurrency: 2 },
  )
  worker.on('error', (err) => {
    logger.error({ error: err instanceof Error ? err.name : 'unknown' }, 'scheduled worker error')
  })
  queue.on('error', (err) => {
    logger.error({ error: err instanceof Error ? err.name : 'unknown' }, 'scheduled queue error')
  })
  const recover = async (): Promise<void> => {
    try {
      await publishTaskRunOutbox({ maintenancePool, queue, logger })
      await recoverQueuedTaskRuns({ maintenancePool, queue })
    } catch (err) {
      logger.error(
        { error: err instanceof Error ? err.name : 'unknown' },
        'scheduled task recovery sweep failed',
      )
    }
  }
  await recover()
  const timer = setInterval(() => void recover(), RECOVERY_INTERVAL_MS)
  logger.info({ queue: SCHEDULED_TASK_RUNS_QUEUE_NAME }, 'scheduled task worker started')
  const shutdown = async (): Promise<void> => {
    clearInterval(timer)
    await worker.close().catch(() => undefined)
    await queue.close().catch(() => undefined)
    await redis.quit().catch(() => redis.disconnect())
    await pool.end().catch(() => undefined)
    await maintenancePool.end().catch(() => undefined)
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : 'scheduled task worker failed')
  process.exitCode = 1
})
