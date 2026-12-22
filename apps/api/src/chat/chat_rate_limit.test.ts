import type { Redis } from 'ioredis'
import { describe, expect, it, vi } from 'vitest'
import { AppError } from '../errors.js'
import {
  CHAT_RATE_LIMIT_LUA,
  CHAT_RATE_LIMIT_MAX,
  CHAT_RATE_LIMIT_WINDOW_MS,
  chatRateLimitedError,
  enforceChatRateLimit,
  parseChatRateLimitResult,
} from './chat_rate_limit.js'

function fakeRedis(reply: unknown): {
  redis: Pick<Redis, 'eval'>
  evalSpy: ReturnType<typeof vi.fn>
} {
  const evalSpy = vi.fn().mockResolvedValue(reply)
  return { redis: { eval: evalSpy } as unknown as Pick<Redis, 'eval'>, evalSpy }
}

describe('chat rate limit decision contract', () => {
  it('allows the first 30 requests per 60-second window in the Redis Lua script', () => {
    expect(CHAT_RATE_LIMIT_MAX).toBe(30)
    expect(CHAT_RATE_LIMIT_WINDOW_MS).toBe(60_000)
    expect(CHAT_RATE_LIMIT_LUA).toContain('ZREMRANGEBYSCORE')
    expect(CHAT_RATE_LIMIT_LUA).toContain('ZADD')
    expect(CHAT_RATE_LIMIT_LUA).toContain('PEXPIRE')
  })

  it('passes the user-scoped key, millisecond clock, window, limit and unique member to Redis', async () => {
    const { redis, evalSpy } = fakeRedis([1, 0, 12])
    await enforceChatRateLimit(redis, 'user-1', {
      now: 1_700_000_000_000,
      member: '1700000000000:m1',
    })
    expect(evalSpy).toHaveBeenCalledWith(
      CHAT_RATE_LIMIT_LUA,
      1,
      'chat:rl:user-1',
      '1700000000000',
      '60000',
      '30',
      '1700000000000:m1',
    )
  })

  it('throws 429 RATE_LIMITED with details and Retry-After when the 31st request is blocked', async () => {
    const { redis } = fakeRedis([0, 17, 30])
    let caught: unknown
    try {
      await enforceChatRateLimit(redis, 'user-1', { now: 1_700_000_000_000, member: 'm31' })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(AppError)
    expect(caught).toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      message: '操作太频繁，请稍后再试。',
      retryAfterSeconds: 17,
      details: { scope: 'chat_rate_limit', retry_after: 17 },
    })
  })

  it('normalizes Lua replies to bounded decisions', () => {
    expect(parseChatRateLimitResult([1, 0, 1])).toEqual({
      allowed: true,
      retryAfterSeconds: 0,
      count: 1,
    })
    expect(parseChatRateLimitResult([0, '7.2', '30'])).toEqual({
      allowed: false,
      retryAfterSeconds: 8,
      count: 30,
    })
    expect(parseChatRateLimitResult([0, 0.1, 30])).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
      count: 30,
    })
    expect(parseChatRateLimitResult([0, 'not-a-number', -1])).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
      count: 0,
    })
    // Unexpected non-array replies preserve the previous fail-open behavior.
    expect(parseChatRateLimitResult(undefined)).toEqual({
      allowed: true,
      retryAfterSeconds: 0,
      count: 0,
    })
  })

  it('builds a contract-compliant 429 error for any retry-after input', () => {
    expect(chatRateLimitedError(0.2).retryAfterSeconds).toBe(1)
    expect(chatRateLimitedError(0.2).details).toEqual({ scope: 'chat_rate_limit', retry_after: 1 })
    expect(chatRateLimitedError(Number.NaN).retryAfterSeconds).toBe(1)
    expect(chatRateLimitedError(12.1).retryAfterSeconds).toBe(13)
  })
})
