import {
  OutboundRequestError,
  OutboundUrlError,
  safeHttpRequest,
  type SafeHttpResponse,
  type SafeRequestOptions,
} from './outbound_url.js'

export type RerankErrorCode =
  | 'AUTH_FAILED'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'UNAVAILABLE'
  | 'VALIDATION'
  | 'MODEL_UNAVAILABLE'
  | 'INVALID_RESPONSE'

export class RerankClientError extends Error {
  constructor(
    readonly code: RerankErrorCode,
    message: string,
    readonly options: { status?: number; retryAfterSeconds?: number } = {},
  ) {
    super(message)
    this.name = 'RerankClientError'
  }
}

export type RerankTransport = (
  url: string,
  options: SafeRequestOptions,
) => Promise<SafeHttpResponse>

export interface RerankScore {
  index: number
  score: number
}

export interface RerankRequest {
  baseUrl: string
  apiKey: string
  modelKey: string
  query: string
  documents: string[]
  topN?: number
  timeoutMs?: number
  maxResponseBytes?: number
  transport?: RerankTransport
}

export interface RerankResponse {
  results: RerankScore[]
  promptTokens: number | null
  usageEstimated: boolean
}

function parseRetryAfter(value: string | undefined): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds)
  const date = Date.parse(value)
  if (Number.isFinite(date)) {
    const delta = Math.ceil((date - Date.now()) / 1000)
    return delta > 0 ? delta : 0
  }
  return undefined
}

function extractPromptTokens(payload: Record<string, unknown>): number | null {
  const usage = payload['usage']
  if (!usage || typeof usage !== 'object') return null
  const record = usage as Record<string, unknown>
  for (const key of ['prompt_tokens', 'input_tokens', 'total_tokens']) {
    const value = record[key]
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      return Math.round(value)
    }
  }
  return null
}

function extractResultList(payload: Record<string, unknown>): unknown[] | null {
  const direct = payload['results'] ?? payload['data']
  if (Array.isArray(direct)) return direct
  const output = payload['output']
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const nested = (output as Record<string, unknown>)['results']
    if (Array.isArray(nested)) return nested
  }
  return null
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

/**
 * Normalizes provider rerank scores to 0–1. Values already in the unit interval
 * are preserved; raw logits are mapped monotonically with a logistic function.
 */
export function normalizeRerankScores(values: number[]): number[] {
  if (values.length === 0) return []
  const allUnitInterval = values.every((value) => value >= 0 && value <= 1)
  if (allUnitInterval) return values.map(clampUnit)
  return values.map((value) => {
    if (!Number.isFinite(value)) return 0
    if (value >= 0) {
      const negative = Math.exp(-value)
      return 1 / (1 + negative)
    }
    const positive = Math.exp(value)
    return positive / (1 + positive)
  })
}

/**
 * Calls an OpenAI-compatible `/rerank` endpoint through safeHttpRequest by default.
 * Results are validated for index bounds, duplicates, finite scores and non-empty output.
 */
export async function requestRerank(request: RerankRequest): Promise<RerankResponse> {
  if (!request.query.trim() || request.documents.length === 0) {
    throw new RerankClientError('VALIDATION', '重排请求缺少查询或候选文档')
  }
  const topN = request.topN ?? request.documents.length
  if (!Number.isInteger(topN) || topN < 1 || topN > request.documents.length) {
    throw new RerankClientError('VALIDATION', '重排 top_n 超出候选文档范围')
  }
  const baseUrl = request.baseUrl.replace(/\/+$/, '')
  const url = `${baseUrl}/rerank`
  const headers: Record<string, string> = {
    authorization: `Bearer ${request.apiKey}`,
    'content-type': 'application/json',
    accept: 'application/json',
  }
  const body = JSON.stringify({
    model: request.modelKey,
    query: request.query,
    documents: request.documents,
    top_n: topN,
  })
  let response: SafeHttpResponse
  try {
    response = await (request.transport ?? safeHttpRequest)(url, {
      method: 'POST',
      headers,
      body,
      timeoutMs: request.timeoutMs ?? 10_000,
      maxBytes: request.maxResponseBytes ?? 4 * 1024 * 1024,
    })
  } catch (err) {
    if (err instanceof OutboundRequestError) {
      if (err.code === 'TIMEOUT' || err.code === 'ABORTED') {
        throw new RerankClientError('TIMEOUT', '重排请求超时')
      }
      throw new RerankClientError('UNAVAILABLE', '无法连接重排服务')
    }
    if (err instanceof OutboundUrlError) {
      throw new RerankClientError('UNAVAILABLE', '重排服务地址不可用')
    }
    throw new RerankClientError('UNAVAILABLE', '无法连接重排服务')
  }

  if (response.status < 200 || response.status >= 300) {
    const status = response.status
    if (status === 401 || status === 403) {
      throw new RerankClientError('AUTH_FAILED', '重排服务鉴权失败', { status })
    }
    if (status === 404) {
      throw new RerankClientError('MODEL_UNAVAILABLE', '重排模型不存在', { status })
    }
    if (status === 429) {
      const retryAfterHeader = response.headers['retry-after']
      const retryAfter = Array.isArray(retryAfterHeader) ? retryAfterHeader[0] : retryAfterHeader
      throw new RerankClientError('RATE_LIMITED', '重排服务限流', {
        status,
        ...(retryAfter !== undefined ? { retryAfterSeconds: parseRetryAfter(retryAfter) } : {}),
      })
    }
    if (status === 408 || status === 504) {
      throw new RerankClientError('TIMEOUT', '重排请求超时', { status })
    }
    if (status === 400 || status === 422) {
      throw new RerankClientError('VALIDATION', '重排请求被拒绝', { status })
    }
    throw new RerankClientError('UNAVAILABLE', '重排服务暂时不可用', { status })
  }

  let payload: unknown
  try {
    payload = JSON.parse(response.body.toString('utf8'))
  } catch {
    throw new RerankClientError('INVALID_RESPONSE', '重排服务返回了无效响应')
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new RerankClientError('INVALID_RESPONSE', '重排服务返回了无效响应')
  }
  const record = payload as Record<string, unknown>
  const rawResults = extractResultList(record)
  if (!rawResults || rawResults.length === 0 || rawResults.length > request.documents.length) {
    throw new RerankClientError('INVALID_RESPONSE', '重排响应结果数量无效')
  }
  const parsed: Array<{ index: number; rawScore: number }> = []
  const seen = new Set<number>()
  for (const item of rawResults) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new RerankClientError('INVALID_RESPONSE', '重排响应格式无效')
    }
    const itemRecord = item as Record<string, unknown>
    const index = itemRecord['index']
    if (typeof index !== 'number' || !Number.isInteger(index)) {
      throw new RerankClientError('INVALID_RESPONSE', '重排响应索引无效')
    }
    if (index < 0 || index >= request.documents.length || seen.has(index)) {
      throw new RerankClientError('INVALID_RESPONSE', '重排响应索引重复或越界')
    }
    const rawScore = itemRecord['score'] ?? itemRecord['relevance_score']
    if (typeof rawScore !== 'number' || !Number.isFinite(rawScore)) {
      throw new RerankClientError('INVALID_RESPONSE', '重排响应包含无效分数')
    }
    seen.add(index)
    parsed.push({ index, rawScore })
  }
  const normalized = normalizeRerankScores(parsed.map((entry) => entry.rawScore))
  const promptTokens = extractPromptTokens(record)
  return {
    results: parsed.map((entry, position) => ({
      index: entry.index,
      score: normalized[position]!,
    })),
    promptTokens,
    usageEstimated: promptTokens === null,
  }
}
