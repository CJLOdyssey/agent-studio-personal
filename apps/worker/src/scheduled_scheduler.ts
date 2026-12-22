import pg from 'pg'
import { Queue } from 'bullmq'
import { createLogger, loadConfig } from '@agentstudio/platform'
import { connectionFromUrl } from './worker.js'
import {
  SCHEDULED_TASK_RUNS_QUEUE_NAME,
  runScheduledTaskSweep,
  type ScheduledTaskQueueData,
} from './scheduled_tasks_scheduler.js'

const SWEEP_INTERVAL_MS = 30_000

async function main(): Promise<void> {
  const config = loadConfig()
  if (!config.MAINTENANCE_DATABASE_URL) {
    throw new Error('MAINTENANCE_DATABASE_URL is required for the scheduled task scheduler')
  }
  const logger = createLogger({
    service: 'agentstudio-scheduler',
    env: config.NODE_ENV,
    level: config.LOG_LEVEL,
  })
  const maintenancePool = new pg.Pool({ connectionString: config.MAINTENANCE_DATABASE_URL, max: 3 })
  const queue = new Queue<ScheduledTaskQueueData>(SCHEDULED_TASK_RUNS_QUEUE_NAME, {
    connection: connectionFromUrl(config.REDIS_URL),
  })
  queue.on('error', (err) => {
    logger.error({ error: err instanceof Error ? err.name : 'unknown' }, 'scheduler queue error')
  })
  const sweep = async (): Promise<void> => {
    try {
      await runScheduledTaskSweep({ maintenancePool, queue, logger })
    } catch (err) {
      logger.error(
        { error: err instanceof Error ? err.name : 'unknown' },
        'scheduled task sweep failed',
      )
    }
  }
  await sweep()
  const timer = setInterval(() => void sweep(), SWEEP_INTERVAL_MS)
  logger.info({ interval_ms: SWEEP_INTERVAL_MS }, 'scheduled task scheduler started')
  const shutdown = async (): Promise<void> => {
    clearInterval(timer)
    await queue.close().catch(() => undefined)
    await maintenancePool.end().catch(() => undefined)
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : 'scheduled task scheduler failed')
  process.exitCode = 1
})
