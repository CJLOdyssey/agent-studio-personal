import { randomUUID } from 'node:crypto'
import type { Redis } from 'ioredis'
import { AppError } from '../errors.js'

export const CHAT_RATE_LIMIT_MAX = 30
export const CHAT_RATE_LIMIT_WINDOW_MS = 60_000

export const CHAT_RATE_LIMIT_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retry = 1
  if oldest and oldest[2] then
    retry = math.ceil(((tonumber(oldest[2]) + window) - now) / 1000)
    if retry < 1 then retry = 1 end
  end
  return {0, retry, count}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, 0, count + 1}
`

export interface ChatRateLimitDecision {
  allowed: boolean
  retryAfterSeconds: number
  count: number
}

/** Normalizes the Lua reply into a bounded decision without trusting Redis numeric edge values. */
export function parseChatRateLimitResult(raw: unknown): ChatRateLimitDecision {
  const result = Array.isArray(raw) ? raw : []
  const allowed = Number(result[0] ?? 1) === 1
  const countRaw = Number(result[2] ?? 0)
  const count = Number.isFinite(countRaw) && countRaw >= 0 ? Math.floor(countRaw) : 0
  if (allowed) return { allowed: true, retryAfterSeconds: 0, count }
  const retryRaw = Number(result[1] ?? 1)
  const retryAfterSeconds = Number.isFinite(retryRaw) && retryRaw >= 1 ? Math.ceil(retryRaw) : 1
  return { allowed: false, retryAfterSeconds, count }
}

export function chatRateLimitedError(retryAfterSeconds: number): AppError {
  const retryAfter =
    Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 1 ? Math.ceil(retryAfterSeconds) : 1
  return new AppError(
    429,
    'RATE_LIMITED',
    '操作太频繁，请稍后再试。',
    { scope: 'chat_rate_limit', retry_after: retryAfter },
    retryAfter,
  )
}

type RateLimitRedis = Pick<Redis, 'eval'>

/** Enforces 30 chat requests per rolling 60 seconds per user. */
export async function enforceChatRateLimit(
  redis: RateLimitRedis,
  userId: string,
  options: { now?: number; member?: string } = {},
): Promise<void> {
  const now = options.now ?? Date.now()
  const raw = await redis.eval(
    CHAT_RATE_LIMIT_LUA,
    1,
    `chat:rl:${userId}`,
    String(now),
    String(CHAT_RATE_LIMIT_WINDOW_MS),
    String(CHAT_RATE_LIMIT_MAX),
    options.member ?? `${now}:${randomUUID()}`,
  )
  const decision = parseChatRateLimitResult(raw)
  if (decision.allowed) return
  throw chatRateLimitedError(decision.retryAfterSeconds)
}
