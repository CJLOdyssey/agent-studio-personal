import 'reflect-metadata'
import pg from 'pg'
import { Redis } from 'ioredis'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { createLogger, loadConfig, type AppConfig } from '@agentstudio/platform'
import { AppModule } from './app.module.js'
import { HealthService } from './infra/health.service.js'
import { ObjectStorage } from './infra/object-storage.js'

const { Pool } = pg

export interface ApiRuntime {
  app: NestFastifyApplication
  config: AppConfig
  close: () => Promise<void>
}

export async function createApp(): Promise<ApiRuntime> {
  const config = loadConfig()
  const logger = createLogger({
    service: 'agentstudio-api',
    env: config.NODE_ENV,
    level: config.LOG_LEVEL,
  })
  const pool = new Pool({ connectionString: config.DATABASE_URL, max: 10 })
  const redis = new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: (times: number) => Math.min(times * 200, 2000),
  })
  redis.on('error', (err: Error) => {
    logger.warn({ error: err.name }, 'redis client error')
  })
  const storage = new ObjectStorage({
    endpoint: config.S3_ENDPOINT,
    bucket: config.S3_BUCKET,
    region: config.S3_REGION,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
  })
  void storage.ensureBucket().catch((err: unknown) => {
    logger.warn(
      { error: err instanceof Error ? err.name : 'unknown' },
      'object storage bucket check failed at startup',
    )
  })
  const health = new HealthService({ config, pool, redis, storage, logger })
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.register(health),
    new FastifyAdapter(),
  )
  app.enableShutdownHooks()
  await app.init()
  return {
    app,
    config,
    close: async () => {
      await app.close()
      await redis.quit().catch(() => undefined)
      await pool.end().catch(() => undefined)
    },
  }
}

async function bootstrap(): Promise<void> {
  const runtime = await createApp()
  await runtime.app.listen(runtime.config.PORT, '0.0.0.0')
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ service: 'agentstudio-api', listening: runtime.config.PORT }))
  const shutdown = () => {
    runtime.close().finally(() => process.exit(0))
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

bootstrap().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : 'api bootstrap failed')
  process.exitCode = 1
})
