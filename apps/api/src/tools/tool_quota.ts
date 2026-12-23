import { AppError } from '../errors.js'

export interface ToolQuotaRedis {
  eval(script: string, numkeys: number, ...args: Array<string | number>): Promise<unknown>
}

export interface ToolQuotaOptions {
  callsPerHour: number
  maxConcurrency: number
  mcpCallsPerMinute?: number
  concurrencyTtlMs?: number
}

export interface ToolQuotaLease {
  release(): Promise<void>
}

const ACQUIRE_SCRIPT = `
local now = tonumber(ARGV[1])
local callId = ARGV[2]
local hourWindow = tonumber(ARGV[3])
local userLimit = tonumber(ARGV[4])
local concLimit = tonumber(ARGV[5])
local mcpWindow = tonumber(ARGV[6])
local mcpLimit = tonumber(ARGV[7])
local concTtl = tonumber(ARGV[8])

local slot = 0
for i = 1, concLimit do
  local ok = redis.call('SET', KEYS[i], callId, 'PX', concTtl, 'NX')
  if ok then
    slot = i
    break
  end
end
if slot == 0 then
  return {0, 'concurrency', 1, 0}
end

local userKey = KEYS[concLimit + 1]
redis.call('ZREMRANGEBYSCORE', userKey, '-inf', now - hourWindow)
local count = redis.call('ZCARD', userKey)
if count >= userLimit then
  redis.call('DEL', KEYS[slot])
  local oldest = redis.call('ZRANGE', userKey, 0, 0, 'WITHSCORES')
  local retry = math.ceil(hourWindow / 1000)
  if oldest[2] then
    retry = math.max(1, math.ceil((tonumber(oldest[2]) + hourWindow - now) / 1000))
  end
  return {0, 'user', retry, count}
end

local mcpKey = KEYS[concLimit + 2]
if mcpKey ~= '' then
  redis.call('ZREMRANGEBYSCORE', mcpKey, '-inf', now - mcpWindow)
  local mcpCount = redis.call('ZCARD', mcpKey)
  if mcpCount >= mcpLimit then
    redis.call('DEL', KEYS[slot])
    local oldest = redis.call('ZRANGE', mcpKey, 0, 0, 'WITHSCORES')
    local retry = math.ceil(mcpWindow / 1000)
    if oldest[2] then
      retry = math.max(1, math.ceil((tonumber(oldest[2]) + mcpWindow - now) / 1000))
    end
    return {0, 'mcp', retry, mcpCount}
  end
  redis.call('ZADD', mcpKey, now, callId)
  redis.call('EXPIRE', mcpKey, math.ceil(mcpWindow / 1000) + 60)
end

redis.call('ZADD', userKey, now, callId)
redis.call('EXPIRE', userKey, math.ceil(hourWindow / 1000) + 60)
return {1, 'ok', 0, count + 1, slot}
`

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`

function numberResult(value: unknown, index: number, fallback: number): number {
  if (!Array.isArray(value)) return fallback
  const raw = value[index]
  const parsed = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

/**
 * Enforces the shared per-user sliding-window call quota, per-user concurrency cap and
 * per-MCP-service minute rate limit with atomic Redis scripts (real counters, no local state).
 */
export class ToolQuota {
  private readonly mcpCallsPerMinute: number
  private readonly concurrencyTtlMs: number

  constructor(
    private readonly redis: ToolQuotaRedis | undefined,
    private readonly options: ToolQuotaOptions,
  ) {
    this.mcpCallsPerMinute = options.mcpCallsPerMinute ?? 60
    this.concurrencyTtlMs = options.concurrencyTtlMs ?? 70_000
  }

  async acquire(
    userId: string,
    callId: string,
    mcpResourceId: string | null = null,
  ): Promise<ToolQuotaLease> {
    if (!this.redis) return { release: async () => undefined }
    const concLimit = Math.max(1, this.options.maxConcurrency)
    const slotKeys = Array.from(
      { length: concLimit },
      (_, index) => `tool:concurrency:${userId}:${index}`,
    )
    const userKey = `tool:quota:user:${userId}`
    const mcpKey = mcpResourceId ? `tool:quota:mcp:${mcpResourceId}` : ''
    const result = await this.redis.eval(
      ACQUIRE_SCRIPT,
      concLimit + 2,
      ...slotKeys,
      userKey,
      mcpKey,
      String(Date.now()),
      callId,
      String(60 * 60 * 1000),
      String(Math.max(1, this.options.callsPerHour)),
      String(concLimit),
      String(60 * 1000),
      String(this.mcpCallsPerMinute),
      String(this.concurrencyTtlMs),
    )
    if (numberResult(result, 0, 0) !== 1) {
      const scope = Array.isArray(result) && typeof result[1] === 'string' ? result[1] : 'user'
      const retryAfter = Math.max(1, Math.round(numberResult(result, 2, 60)))
      const message =
        scope === 'concurrency'
          ? '当前同时执行的工具调用过多，请稍后重试'
          : '工具调用次数已达配额上限，请稍后重试'
      throw new AppError(
        429,
        'TOOL_RATE_LIMITED',
        message,
        [{ field: 'tool_call', reason: scope, retry_after: retryAfter }],
        retryAfter,
      )
    }
    const slot = Array.isArray(result) && typeof result[4] === 'number' ? result[4] : 1
    const releaseKey = slotKeys[Math.min(concLimit, Math.max(1, slot)) - 1]!
    return {
      release: async () => {
        try {
          await this.redis?.eval(RELEASE_SCRIPT, 1, releaseKey, callId)
        } catch {
          // Slot TTL bounds leaks if Redis is briefly unavailable.
        }
      },
    }
  }
}
