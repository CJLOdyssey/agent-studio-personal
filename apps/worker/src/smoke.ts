import { Queue } from 'bullmq'
import { createLogger, loadConfig } from '@agentstudio/platform'
import { createWorker, connectionFromUrl, QUEUE_NAME, type TaskJobResult } from './worker.js'

async function main(): Promise<void> {
  const config = loadConfig()
  const logger = createLogger({
    service: 'agentstudio-worker',
    env: config.NODE_ENV,
    level: config.LOG_LEVEL,
  })
  const connection = connectionFromUrl(config.REDIS_URL)
  const queue = new Queue(QUEUE_NAME, { connection })
  const worker = createWorker(connection)
  try {
    const result = new Promise<TaskJobResult>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('worker smoke timed out')), 15000)
      worker.once('completed', (_job, value) => {
        clearTimeout(timer)
        resolve(value)
      })
      worker.once('failed', (_job, err) => {
        clearTimeout(timer)
        reject(err)
      })
    })
    const job = await queue.add('smoke', { kind: 'smoke', payload: { source: 'smoke' } })
    const value = await result
    logger.info({ jobId: job.id, kind: value.kind }, 'worker smoke completed')
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({ ok: true, queue: QUEUE_NAME, jobId: job.id, kind: value.kind }))
  } finally {
    await worker.close()
    await queue.close()
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : 'worker smoke failed')
  process.exitCode = 1
})
