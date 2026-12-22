import { describe, expect, it, vi } from 'vitest'
import type { Pool } from 'pg'
import type { ObjectStorage } from '@agentstudio/platform'
import { processCleanupJobs } from './cleanup_jobs.js'

function fakePool(
  claimedRows: Array<Record<string, unknown>>,
  updates: Array<{ sql: string; params: unknown[] }>,
) {
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('RETURNING id, resource_type'))
      return { rows: claimedRows, rowCount: claimedRows.length }
    if (sql.includes('SET status = $2') || sql.includes('last_error = NULL')) {
      updates.push({ sql, params })
      return { rows: [], rowCount: 1 }
    }
    return { rows: [], rowCount: 0 }
  })
  return { pool: { query } as unknown as Pool, query }
}

describe('processCleanupJobs', () => {
  it('deletes claimed objects and marks succeeded including empty keys', async () => {
    const updates: Array<{ sql: string; params: unknown[] }> = []
    const { pool } = fakePool(
      [
        {
          id: 'job-1',
          resource_type: 'file',
          resource_id: 'r1',
          object_key: 'u/kb/f1',
          attempt: 1,
        },
        { id: 'job-2', resource_type: 'file', resource_id: 'r2', object_key: null, attempt: 1 },
      ],
      updates,
    )
    const deleteObject = vi.fn(async () => undefined)
    const result = await processCleanupJobs({
      pool,
      storage: { deleteObject } as unknown as ObjectStorage,
    })
    expect(result).toEqual({ claimed: 2, succeeded: 2, failed: 0 })
    expect(deleteObject).toHaveBeenCalledTimes(1)
    expect(deleteObject).toHaveBeenCalledWith('u/kb/f1')
    expect(updates).toHaveLength(2)
    expect(updates[0]!.params[0]).toBe('job-1')
  })

  it('schedules retry with backoff on failure and marks terminal after max attempts', async () => {
    const updates: Array<{ sql: string; params: unknown[] }> = []
    const { pool } = fakePool(
      [
        {
          id: 'job-3',
          resource_type: 'file',
          resource_id: 'r3',
          object_key: 'u/kb/f3',
          attempt: 2,
        },
        {
          id: 'job-4',
          resource_type: 'file',
          resource_id: 'r4',
          object_key: 'u/kb/f4',
          attempt: 10,
        },
      ],
      updates,
    )
    const logger = { info: vi.fn(), warn: vi.fn() }
    const result = await processCleanupJobs({
      pool,
      storage: {
        deleteObject: vi.fn(async () => {
          throw new Error('unavailable')
        }),
      } as unknown as ObjectStorage,
      logger,
    })
    expect(result).toEqual({ claimed: 2, succeeded: 0, failed: 2 })
    expect(updates[0]!.params[1]).toBe('pending')
    expect(updates[0]!.params[2]).toBe('10')
    expect(updates[0]!.params[3]).toContain('Error')
    expect(updates[1]!.params[1]).toBe('failed')
    expect(logger.warn).toHaveBeenCalledTimes(2)
  })

  it('resets stale processing rows before claiming', async () => {
    const updates: Array<{ sql: string; params: unknown[] }> = []
    const { pool, query } = fakePool([], updates)
    const result = await processCleanupJobs({
      pool,
      storage: { deleteObject: vi.fn() } as unknown as ObjectStorage,
    })
    expect(result).toEqual({ claimed: 0, succeeded: 0, failed: 0 })
    expect(String(query.mock.calls[0]?.[0])).toContain("status = 'pending'")
    expect(String(query.mock.calls[1]?.[0])).toContain('FOR UPDATE SKIP LOCKED')
  })
})
