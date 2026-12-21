import { Worker, type Job } from 'bullmq'
import type { ConnectionOptions } from 'bullmq'

export const QUEUE_NAME = 'agentstudio-tasks'

export interface TaskJobData {
  kind: string
  payload: Record<string, unknown>
}

export interface TaskJobResult {
  kind: string
  processedAt: number
}

export function connectionFromUrl(redisUrl: string): ConnectionOptions {
  const url = new URL(redisUrl)
  const dbPath = url.pathname.replace(/^\//, '')
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: dbPath ? Number(dbPath) : undefined,
    maxRetriesPerRequest: null,
  }
}

export function createWorker(connection: ConnectionOptions): Worker<TaskJobData, TaskJobResult> {
  return new Worker<TaskJobData, TaskJobResult>(
    QUEUE_NAME,
    async (job: Job<TaskJobData>): Promise<TaskJobResult> => ({
      kind: job.data.kind,
      processedAt: Date.now(),
    }),
    { connection },
  )
}
