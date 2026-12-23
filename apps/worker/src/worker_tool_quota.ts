export interface WorkerToolQuotaRedis {
  eval(script: string, numkeys: number, ...args: Array<string | number>): Promise<unknown>
}

export class WorkerToolQuotaError extends Error {
  constructor(
    readonly scope: string,
    readonly retryAfter: number,
  ) {
    super('工具调用次数已达配额上限，任务未执行该工具')
    this.name = 'WorkerToolQuotaError'
  }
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

function numeric(value: unknown, index: number, fallback: number): number {
  if (!Array.isArray(value)) return fallback
  const raw = value[index]
  const parsed = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

/**
 * Shares the same Redis keys and sliding-window script as the API tool quota so scheduled
 * task tool calls count toward the per-user hourly quota and concurrency cap.
 */
export class WorkerToolQuota {
  constructor(
    private readonly redis: WorkerToolQuotaRedis | undefined,
    private readonly options: {
      callsPerHour: number
      maxConcurrency: number
      concurrencyTtlMs?: number
    },
  ) {}

  async acquire(userId: string, callId: string): Promise<{ release(): Promise<void> }> {
    if (!this.redis) return { release: async () => undefined }
    const concLimit = Math.max(1, this.options.maxConcurrency)
    const slotKeys = Array.from(
      { length: concLimit },
      (_, index) => `tool:concurrency:${userId}:${index}`,
    )
    const userKey = `tool:quota:user:${userId}`
    const result = await this.redis.eval(
      ACQUIRE_SCRIPT,
      concLimit + 2,
      ...slotKeys,
      userKey,
      '',
      String(Date.now()),
      callId,
      String(60 * 60 * 1000),
      String(Math.max(1, this.options.callsPerHour)),
      String(concLimit),
      String(60 * 1000),
      '60',
      String(this.options.concurrencyTtlMs ?? 70_000),
    )
    if (numeric(result, 0, 0) !== 1) {
      const scope = Array.isArray(result) && typeof result[1] === 'string' ? result[1] : 'user'
      throw new WorkerToolQuotaError(scope, Math.max(1, Math.round(numeric(result, 2, 60))))
    }
    const slot = Array.isArray(result) && typeof result[4] === 'number' ? result[4] : 1
    const releaseKey = slotKeys[Math.min(concLimit, Math.max(1, slot)) - 1]!
    return {
      release: async () => {
        try {
          await this.redis?.eval(RELEASE_SCRIPT, 1, releaseKey, callId)
        } catch {
          // A failed cleanup only delays slot reuse until the concurrency TTL expires.
        }
      },
    }
  }
}
