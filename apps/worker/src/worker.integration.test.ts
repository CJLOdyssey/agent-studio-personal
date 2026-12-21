import { describe, expect, it } from 'vitest'
import { Queue } from 'bullmq'
import { loadConfig } from '@agentstudio/platform'
import { createWorker, connectionFromUrl, QUEUE_NAME, type TaskJobResult } from './worker.js'

describe.skipIf(process.env.RUN_INTEGRATION !== '1')('M1-05 worker integration', () => {
  it('runs a real BullMQ job through Redis and returns the processed result', async () => {
    const config = loadConfig()
    const connection = connectionFromUrl(config.REDIS_URL)
    const queue = new Queue(QUEUE_NAME, { connection })
    const worker = createWorker(connection)
    try {
      const completed = new Promise<TaskJobResult>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('worker integration timed out')), 15_000)
        worker.once('completed', (_job, value) => {
          clearTimeout(timer)
          resolve(value)
        })
        worker.once('failed', (_job, err) => {
          clearTimeout(timer)
          reject(err)
        })
      })
      const job = await queue.add(
        'm1-05-integration',
        { kind: 'integration-probe', payload: { source: 'm1-05' } },
        { removeOnComplete: true, removeOnFail: true },
      )
      const result = await completed
      expect(result.kind).toBe('integration-probe')
      expect(Number.isFinite(result.processedAt)).toBe(true)
      expect(result.processedAt).toBeGreaterThan(Date.now() - 60_000)
      expect(job.id).toBeTruthy()
    } finally {
      await worker.close().catch(() => undefined)
      await queue.close().catch(() => undefined)
    }
  }, 30_000)
})
