import {
  OutboundRequestError,
  OutboundUrlError,
  safeHttpRequest,
  type SafeHttpResponse,
  type SafeRequestOptions,
} from './outbound_url.js'

export type EmbeddingErrorCode =
  | 'AUTH_FAILED'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'UNAVAILABLE'
  | 'VALIDATION'
  | 'MODEL_UNAVAILABLE'
  | 'INVALID_RESPONSE'

export class EmbeddingClientError extends Error {
  constructor(
    readonly code: EmbeddingErrorCode,
    message: string,
    readonly options: { status?: number; retryAfterSeconds?: number } = {},
  ) {
    super(message)
    this.name = 'EmbeddingClientError'
  }
}

export type EmbeddingTransport = (
  url: string,
  options: SafeRequestOptions,
) => Promise<SafeHttpResponse>

export interface EmbeddingRequest {
  baseUrl: string
  apiKey: string
  modelKey: string
  input: string[]
  expectedDim: number
  timeoutMs?: number
  maxResponseBytes?: number
  transport?: EmbeddingTransport
}

export interface EmbeddingResponse {
  vectors: number[][]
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

/**
 * Calls an OpenAI-compatible `/embeddings` endpoint through safeHttpRequest by default.
 * Every vector is validated for count, dimension and finite numeric values before returning.
 */
export async function requestEmbeddings(request: EmbeddingRequest): Promise<EmbeddingResponse> {
  const baseUrl = request.baseUrl.replace(/\/+$/, '')
  const url = `${baseUrl}/embeddings`
  const headers: Record<string, string> = {
    authorization: `Bearer ${request.apiKey}`,
    'content-type': 'application/json',
    accept: 'application/json',
  }
  const body = JSON.stringify({ model: request.modelKey, input: request.input })
  let response: SafeHttpResponse
  try {
    response = await (request.transport ?? safeHttpRequest)(url, {
      method: 'POST',
      headers,
      body,
      timeoutMs: request.timeoutMs ?? 60_000,
      maxBytes: request.maxResponseBytes ?? 32 * 1024 * 1024,
    })
  } catch (err) {
    if (err instanceof OutboundRequestError) {
      if (err.code === 'TIMEOUT' || err.code === 'ABORTED') {
        throw new EmbeddingClientError('TIMEOUT', '嵌入请求超时')
      }
      throw new EmbeddingClientError('UNAVAILABLE', '无法连接嵌入服务')
    }
    if (err instanceof OutboundUrlError) {
      throw new EmbeddingClientError('UNAVAILABLE', '嵌入服务地址不可用')
    }
    throw new EmbeddingClientError('UNAVAILABLE', '无法连接嵌入服务')
  }

  if (response.status < 200 || response.status >= 300) {
    const status = response.status
    if (status === 401 || status === 403) {
      throw new EmbeddingClientError('AUTH_FAILED', '嵌入服务鉴权失败', { status })
    }
    if (status === 404) {
      throw new EmbeddingClientError('MODEL_UNAVAILABLE', '嵌入模型不存在', { status })
    }
    if (status === 429) {
      const retryAfterHeader = response.headers['retry-after']
      const retryAfter = Array.isArray(retryAfterHeader) ? retryAfterHeader[0] : retryAfterHeader
      throw new EmbeddingClientError('RATE_LIMITED', '嵌入服务限流', {
        status,
        ...(retryAfter !== undefined ? { retryAfterSeconds: parseRetryAfter(retryAfter) } : {}),
      })
    }
    if (status === 408 || status === 504) {
      throw new EmbeddingClientError('TIMEOUT', '嵌入请求超时', { status })
    }
    if (status === 400 || status === 422) {
      throw new EmbeddingClientError('VALIDATION', '嵌入请求被拒绝', { status })
    }
    throw new EmbeddingClientError('UNAVAILABLE', '嵌入服务暂时不可用', { status })
  }

  let payload: unknown
  try {
    payload = JSON.parse(response.body.toString('utf8'))
  } catch {
    throw new EmbeddingClientError('INVALID_RESPONSE', '嵌入服务返回了无效响应')
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new EmbeddingClientError('INVALID_RESPONSE', '嵌入服务返回了无效响应')
  }
  const record = payload as Record<string, unknown>
  const data = record['data']
  if (!Array.isArray(data) || data.length !== request.input.length) {
    throw new EmbeddingClientError('INVALID_RESPONSE', '嵌入响应数量与请求不一致')
  }
  const indexed: Array<{ index: number; vector: number[] }> = []
  for (let i = 0; i < data.length; i += 1) {
    const item = data[i]
    if (!item || typeof item !== 'object') {
      throw new EmbeddingClientError('INVALID_RESPONSE', '嵌入响应格式无效')
    }
    const itemRecord = item as Record<string, unknown>
    const index =
      typeof itemRecord['index'] === 'number' && Number.isInteger(itemRecord['index'])
        ? itemRecord['index']
        : i
    if (index < 0 || index >= request.input.length) {
      throw new EmbeddingClientError('INVALID_RESPONSE', '嵌入响应索引无效')
    }
    const rawVector = itemRecord['embedding']
    if (!Array.isArray(rawVector) || rawVector.length !== request.expectedDim) {
      throw new EmbeddingClientError('INVALID_RESPONSE', '嵌入向量维度与模型配置不一致')
    }
    const vector: number[] = []
    let nonZero = false
    for (const value of rawVector) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new EmbeddingClientError('INVALID_RESPONSE', '嵌入向量包含无效数值')
      }
      if (value !== 0) nonZero = true
      vector.push(value)
    }
    if (!nonZero) {
      throw new EmbeddingClientError('INVALID_RESPONSE', '嵌入向量不能全为零')
    }
    indexed.push({ index, vector })
  }
  if (new Set(indexed.map((entry) => entry.index)).size !== request.input.length) {
    throw new EmbeddingClientError('INVALID_RESPONSE', '嵌入响应索引重复')
  }
  indexed.sort((a, b) => a.index - b.index)
  const promptTokens = extractPromptTokens(record)
  return {
    vectors: indexed.map((entry) => entry.vector),
    promptTokens,
    usageEstimated: promptTokens === null,
  }
}
