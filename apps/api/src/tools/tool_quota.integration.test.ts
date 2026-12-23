import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { Redis } from 'ioredis'
import { AppError } from '../errors.js'
import { ToolQuota } from './tool_quota.js'

const enabled = process.env.RUN_INTEGRATION === '1'

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe.skipIf(!enabled)('ToolQuota with real Redis', () => {
  const stamp = `m423_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  let sequence = 0
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
    maxRetriesPerRequest: 1,
  })

  const nextId = (prefix: string): string => {
    sequence += 1
    return `${prefix}_${stamp}_${sequence}`
  }

  afterEach(async () => {
    const keys = await redis.keys(`tool:*${stamp}*`)
    if (keys.length > 0) await redis.del(...keys)
  })

  afterAll(async () => {
    await redis.quit().catch(() => undefined)
  })

  it('atomically enforces the per-user concurrency cap under parallel acquire', async () => {
    const user = nextId('user')
    const quota = new ToolQuota(redis, { callsPerHour: 10, maxConcurrency: 1 })
    const settled = await Promise.allSettled(
      Array.from({ length: 5 }, (_, index) => quota.acquire(user, `parallel-${index}`)),
    )
    const fulfilled = settled.filter(
      (item): item is PromiseFulfilledResult<Awaited<ReturnType<ToolQuota['acquire']>>> =>
        item.status === 'fulfilled',
    )
    const rejected = settled.filter(
      (item): item is PromiseRejectedResult => item.status === 'rejected',
    )
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(4)
    for (const item of rejected) {
      expect(item.reason).toBeInstanceOf(AppError)
      expect(item.reason).toMatchObject({
        status: 429,
        code: 'TOOL_RATE_LIMITED',
        details: [expect.objectContaining({ reason: 'concurrency' })],
      })
      expect((item.reason as AppError).retryAfterSeconds).toBeGreaterThanOrEqual(1)
    }
    const slot = await redis.get(`tool:concurrency:${user}:0`)
    expect(slot).not.toBeNull()
    await fulfilled[0]!.value.release()
    expect(await redis.get(`tool:concurrency:${user}:0`)).toBeNull()
  })

  it('reclaims expired concurrency slots and prevents a stale lease from deleting another call', async () => {
    const user = nextId('user')
    const quota = new ToolQuota(redis, {
      callsPerHour: 10,
      maxConcurrency: 1,
      concurrencyTtlMs: 80,
    })
    const first = await quota.acquire(user, 'first-call')
    expect(await redis.get(`tool:concurrency:${user}:0`)).toBe('first-call')
    await delay(140)
    const second = await quota.acquire(user, 'second-call')
    expect(await redis.get(`tool:concurrency:${user}:0`)).toBe('second-call')
    await first.release()
    expect(await redis.get(`tool:concurrency:${user}:0`)).toBe('second-call')
    await second.release()
    expect(await redis.get(`tool:concurrency:${user}:0`)).toBeNull()
  })

  it('enforces the hourly user quota, reports Retry-After and isolates users', async () => {
    const user = nextId('user')
    const otherUser = nextId('user')
    const quota = new ToolQuota(redis, { callsPerHour: 2, maxConcurrency: 1 })
    await (await quota.acquire(user, 'hour-1')).release()
    await (await quota.acquire(user, 'hour-2')).release()
    await expect(quota.acquire(user, 'hour-3')).rejects.toMatchObject({
      status: 429,
      code: 'TOOL_RATE_LIMITED',
      details: [expect.objectContaining({ reason: 'user' })],
    })
    try {
      await quota.acquire(user, 'hour-4')
    } catch (error) {
      expect((error as AppError).retryAfterSeconds).toBeGreaterThan(0)
    }
    expect(await redis.exists(`tool:concurrency:${user}:0`)).toBe(0)
    expect(await redis.zcard(`tool:quota:user:${user}`)).toBe(2)
    const otherLease = await quota.acquire(otherUser, 'other-hour-1')
    await otherLease.release()
    expect(await redis.zcard(`tool:quota:user:${otherUser}`)).toBe(1)
  })

  it('enforces the per-MCP minute quota, isolates services and rolls back the concurrency slot', async () => {
    const user = nextId('user')
    const mcpA = nextId('mcp')
    const mcpB = nextId('mcp')
    const quota = new ToolQuota(redis, {
      callsPerHour: 100,
      maxConcurrency: 1,
      mcpCallsPerMinute: 2,
    })
    await (await quota.acquire(user, 'mcp-a-1', mcpA)).release()
    await (await quota.acquire(user, 'mcp-a-2', mcpA)).release()
    await expect(quota.acquire(user, 'mcp-a-3', mcpA)).rejects.toMatchObject({
      status: 429,
      code: 'TOOL_RATE_LIMITED',
      details: [expect.objectContaining({ reason: 'mcp' })],
    })
    expect(await redis.exists(`tool:concurrency:${user}:0`)).toBe(0)
    expect(await redis.zcard(`tool:quota:mcp:${mcpA}`)).toBe(2)
    expect(await redis.ttl(`tool:quota:mcp:${mcpA}`)).toBeGreaterThan(0)
    await (await quota.acquire(user, 'mcp-b-1', mcpB)).release()
    await (await quota.acquire(user, 'plain-1', null)).release()
    expect(await redis.zcard(`tool:quota:mcp:${mcpB}`)).toBe(1)
    expect(await redis.zcard(`tool:quota:user:${user}`)).toBe(4)
  })
})
