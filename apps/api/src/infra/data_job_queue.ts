import { Queue, type ConnectionOptions } from 'bullmq'
import { DATA_JOB_QUEUE_NAME, dataJobQueueJobId, type DataJobType } from '@agentstudio/contracts'

interface QueueLogger {
  warn: (obj: Record<string, unknown>, msg: string) => void
}

export interface DataJobQueueData {
  jobId: string
  userId: string
  type: DataJobType
  attempt: number
}

function connectionFromUrl(redisUrl: string): ConnectionOptions {
  const url = new URL(redisUrl)
  const dbPath = url.pathname.replace(/^\//, '')
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: dbPath ? Number(dbPath) : undefined,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 1500,
  }
}

/**
 * Best-effort wakeup queue. Database async_jobs stays the source of truth; if Redis is
 * unavailable the enqueue is logged and the worker sweep picks the job up later.
 */
export class DataJobQueue {
  private readonly queue: Queue<DataJobQueueData>

  constructor(
    redisUrl: string,
    private readonly logger?: QueueLogger,
  ) {
    this.queue = new Queue<DataJobQueueData>(DATA_JOB_QUEUE_NAME, {
      connection: connectionFromUrl(redisUrl),
    })
    this.queue.on('error', (err: Error) => {
      this.logger?.warn({ error: err.name }, 'data job queue error')
    })
  }

  async enqueue(data: DataJobQueueData): Promise<void> {
    const add = this.queue
      .add('data_job', data, {
        jobId: dataJobQueueJobId(data.jobId, data.attempt),
        removeOnComplete: true,
        removeOnFail: 100,
      })
      .catch((err: unknown) => {
        this.logger?.warn(
          { job_id: data.jobId, error: err instanceof Error ? err.name : 'unknown' },
          'failed to enqueue data job; sweep will retry',
        )
      })
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      add,
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          this.logger?.warn({ job_id: data.jobId }, 'data job enqueue timed out; sweep will retry')
          resolve()
        }, 1500)
      }),
    ])
    if (timer) clearTimeout(timer)
  }

  async close(): Promise<void> {
    await this.queue.close().catch(() => undefined)
  }
}
