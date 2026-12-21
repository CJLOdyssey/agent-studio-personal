import { Worker, type Job, type ConnectionOptions } from 'bullmq'

export const QUEUE_NAME = 'agentstudio:tasks'

export interface TaskJobData {
  kind: string
  payload: Record<string, unknown>
}

export function createWorker(connection: ConnectionOptions): Worker<TaskJobData> {
  return new Worker<TaskJobData>(
    QUEUE_NAME,
    async (job: Job<TaskJobData>) => {
      // scaffold processor: real task kinds are registered in later milestones
      return { kind: job.data.kind, processedAt: Date.now() }
    },
    { connection },
  )
}
