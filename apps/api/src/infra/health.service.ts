import type { Pool } from 'pg'
import type { Redis } from 'ioredis'
import { readyHealthSchema, type DependencyCheck } from '@agentstudio/contracts'
import type { Logger } from 'pino'
import type { AppConfig } from '@agentstudio/platform'
import type { ObjectStorage } from './object-storage.js'
import { checkKms } from './vault.js'

export interface HealthDeps {
  config: AppConfig
  pool: Pool
  redis: Redis
  storage: ObjectStorage
  logger: Logger
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  }) as Promise<T>
}

async function measure(
  label: string,
  logger: Logger,
  check: () => Promise<void>,
): Promise<DependencyCheck> {
  const started = performance.now()
  try {
    await withTimeout(check(), 3000, label)
    return { status: 'ok', latencyMs: Math.round((performance.now() - started) * 100) / 100 }
  } catch (err) {
    logger.warn(
      { dependency: label, error: err instanceof Error ? err.name : 'unknown' },
      'health check failed',
    )
    return {
      status: 'error',
      latencyMs: Math.round((performance.now() - started) * 100) / 100,
      error: 'check_failed',
    }
  }
}

export class HealthService {
  constructor(private readonly deps: HealthDeps) {}

  live(): { status: 'ok' } {
    return { status: 'ok' }
  }

  async ready() {
    const { pool, redis, storage, config, logger } = this.deps
    const [postgres, redisCheck, objectStorage, kms] = await Promise.all([
      measure('postgres', logger, async () => {
        await pool.query('SELECT 1')
      }),
      measure('redis', logger, async () => {
        const pong = await redis.ping()
        if (pong !== 'PONG') throw new Error('unexpected redis ping response')
      }),
      measure('objectStorage', logger, async () => {
        await storage.headBucket()
      }),
      measure('kms', logger, async () => {
        const result = await checkKms(config)
        if (!result.ok) throw new Error('kms key check failed')
      }),
    ])
    const checks = { postgres, redis: redisCheck, objectStorage, kms }
    const status = Object.values(checks).every((item) => item.status === 'ok') ? 'ok' : 'error'
    return readyHealthSchema.parse({ status, checks })
  }
}
