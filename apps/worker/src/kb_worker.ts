import pg from 'pg'
import { createLogger, loadConfig, ObjectStorage } from '@agentstudio/platform'
import { KB_INGEST_QUEUE_NAME } from '@agentstudio/contracts'
import { createKbIngestRunner } from './kb_ingest.js'

const { Pool } = pg
const SWEEP_INTERVAL_MS = 5000

async function main(): Promise<void> {
  const config = loadConfig()
  if (!config.MAINTENANCE_DATABASE_URL) {
    throw new Error('MAINTENANCE_DATABASE_URL is required for the kb worker sweep')
  }
  const logger = createLogger({
    service: 'agentstudio-kb',
    env: config.NODE_ENV,
    level: config.LOG_LEVEL,
  })
  const pool = new Pool({ connectionString: config.DATABASE_URL, max: 6 })
  const sweepPool = new Pool({ connectionString: config.MAINTENANCE_DATABASE_URL, max: 2 })
  const storage = new ObjectStorage({
    endpoint: config.S3_ENDPOINT,
    bucket: config.S3_BUCKET,
    region: config.S3_REGION,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
  })
  const runner = createKbIngestRunner({
    pool,
    sweepPool,
    storage,
    redisUrl: config.REDIS_URL,
    logger,
    timeoutMs: config.KB_PARSE_TIMEOUT_MS,
    memoryMb: config.KB_PARSE_MEMORY_MB,
  })
  const sweep = async (): Promise<void> => {
    try {
      await runner.sweep()
    } catch (err) {
      logger.error({ error: err instanceof Error ? err.name : 'unknown' }, 'kb worker sweep failed')
    }
  }
  await sweep()
  const timer = setInterval(() => void sweep(), SWEEP_INTERVAL_MS)
  logger.info({ queue: KB_INGEST_QUEUE_NAME }, 'kb worker started')
  const shutdown = async (): Promise<void> => {
    clearInterval(timer)
    await runner.close()
    await pool.end().catch(() => undefined)
    await sweepPool.end().catch(() => undefined)
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown())
  process.on('SIGTERM', () => void shutdown())
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : 'kb worker failed')
  process.exitCode = 1
})
