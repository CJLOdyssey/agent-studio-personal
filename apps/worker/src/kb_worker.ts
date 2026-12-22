import pg from 'pg'
import { createLogger, loadConfig, ObjectStorage } from '@agentstudio/platform'
import { KB_INGEST_QUEUE_NAME, KB_REINDEX_QUEUE_NAME } from '@agentstudio/contracts'
import { createKbIngestRunner } from './kb_ingest.js'
import { createKbReindexRunner } from './kb_reindex.js'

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
  const kmsConfig = {
    VAULT_ADDR: config.VAULT_ADDR,
    VAULT_TOKEN: config.VAULT_TOKEN,
    KMS_KEY_ID: config.KMS_KEY_ID,
  }
  const ingestRunner = createKbIngestRunner({
    pool,
    sweepPool,
    storage,
    redisUrl: config.REDIS_URL,
    logger,
    timeoutMs: config.KB_PARSE_TIMEOUT_MS,
    memoryMb: config.KB_PARSE_MEMORY_MB,
    kmsConfig,
    embedBatchSize: config.KB_EMBED_BATCH_SIZE,
    embedTimeoutMs: config.KB_EMBED_TIMEOUT_MS,
  })
  const reindexRunner = createKbReindexRunner({
    pool,
    sweepPool,
    redisUrl: config.REDIS_URL,
    logger,
    kmsConfig,
    embedBatchSize: config.KB_EMBED_BATCH_SIZE,
    embedTimeoutMs: config.KB_EMBED_TIMEOUT_MS,
  })
  const sweep = async (): Promise<void> => {
    try {
      await ingestRunner.sweep()
    } catch (err) {
      logger.error({ error: err instanceof Error ? err.name : 'unknown' }, 'kb ingest sweep failed')
    }
    try {
      await reindexRunner.sweep()
    } catch (err) {
      logger.error(
        { error: err instanceof Error ? err.name : 'unknown' },
        'kb reindex sweep failed',
      )
    }
  }
  await sweep()
  const timer = setInterval(() => void sweep(), SWEEP_INTERVAL_MS)
  logger.info({ queues: [KB_INGEST_QUEUE_NAME, KB_REINDEX_QUEUE_NAME] }, 'kb worker started')
  const shutdown = async (): Promise<void> => {
    clearInterval(timer)
    await ingestRunner.close()
    await reindexRunner.close()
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
