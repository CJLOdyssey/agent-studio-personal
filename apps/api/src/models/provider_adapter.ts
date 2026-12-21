import { suggestModelType, type ModelCapabilities, type ModelType } from '@agentstudio/contracts'
import {
  OutboundRequestError,
  safeHttpRequest,
  type SafeHttpResponse,
  type SafeRequestOptions,
} from './outbound_url.js'

export type ProviderAdapterErrorCode =
  | 'PROVIDER_AUTH_FAILED'
  | 'PROVIDER_RATE_LIMITED'
  | 'PROVIDER_TIMEOUT'
  | 'PROVIDER_UNAVAILABLE'
  | 'VALIDATION_ERROR'
  | 'MODEL_UNAVAILABLE'
  | 'EMBEDDING_DIM_MISMATCH'

export class ProviderAdapterError extends Error {
  constructor(
    readonly code: ProviderAdapterErrorCode,
    message: string,
    readonly providerStatus?: number,
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
    this.name = 'ProviderAdapterError'
  }
}

export type HttpTransport = (url: string, options: SafeRequestOptions) => Promise<SafeHttpResponse>

export interface ProviderConnection {
  baseUrl: string
  apiKey: string
}

export interface RemoteModelItem {
  model_key: string
  display_name: string
  suggested_type: 'chat' | 'embedding' | 'rerank'
  embedding_dim: null
}

export interface ModelTestTarget {
  model_key: string
  type: ModelType
  embedding_dim: number | null
  capabilities: ModelCapabilities
}

function authHeaders(apiKey: string, hasBody: boolean): Record<string, string> {
  return {
    authorization: `Bearer ${apiKey}`,
    accept: 'application/json',
    ...(hasBody ? { 'content-type': 'application/json' } : {}),
  }
}

function parseRetryAfter(value: string | string[] | undefined): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value
  if (!raw) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.floor(seconds)
  const timestamp = Date.parse(raw)
  if (!Number.isFinite(timestamp)) return undefined
  return Math.max(0, Math.ceil((timestamp - Date.now()) / 1000))
}

function mapErrorCode(code: ProviderAdapterErrorCode, message: string): string {
  switch (code) {
    case 'PROVIDER_AUTH_FAILED':
      return '供应商鉴权失败，请检查 API Key'
    case 'PROVIDER_RATE_LIMITED':
      return '供应商请求过于频繁，请稍后重试'
    case 'PROVIDER_TIMEOUT':
      return '供应商响应超时，请稍后重试'
    case 'PROVIDER_UNAVAILABLE':
      return '供应商服务暂不可用，请稍后重试'
    case 'MODEL_UNAVAILABLE':
      return '模型不可用，请检查模型配置'
    case 'EMBEDDING_DIM_MISMATCH':
      return '嵌入向量维度与模型配置不一致'
    case 'VALIDATION_ERROR':
      return message
  }
}

function statusError(
  status: number,
  retryAfter: string | string[] | undefined,
): ProviderAdapterError {
  if (status === 401 || status === 403) {
    return new ProviderAdapterError('PROVIDER_AUTH_FAILED', 'provider auth failed', status)
  }
  if (status === 429) {
    return new ProviderAdapterError(
      'PROVIDER_RATE_LIMITED',
      'provider rate limited',
      status,
      parseRetryAfter(retryAfter),
    )
  }
  if (status === 408 || status === 504) {
    return new ProviderAdapterError('PROVIDER_TIMEOUT', 'provider timeout', status)
  }
  if (status === 400 || status === 422) {
    return new ProviderAdapterError('VALIDATION_ERROR', 'provider rejected request', status)
  }
  if (status === 404) {
    return new ProviderAdapterError('MODEL_UNAVAILABLE', 'model endpoint not found', status)
  }
  if (status >= 500) {
    return new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider unavailable', status)
  }
  return new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider request failed', status)
}

async function requestJson(
  transport: HttpTransport,
  connection: ProviderConnection,
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
  timeoutMs = 10_000,
): Promise<{ status: number; json: unknown }> {
  let response
  try {
    response = await transport(`${connection.baseUrl.replace(/\/+$/, '')}${path}`, {
      method,
      headers: authHeaders(connection.apiKey, body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
      timeoutMs,
      maxBytes: 5 * 1024 * 1024,
    })
  } catch (err) {
    if (err instanceof OutboundRequestError) {
      if (err.code === 'TIMEOUT') {
        throw new ProviderAdapterError('PROVIDER_TIMEOUT', 'provider timeout')
      }
      throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider network or TLS failure')
    }
    throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider request failed')
  }
  if (response.status < 200 || response.status >= 300) {
    throw statusError(response.status, response.headers['retry-after'])
  }
  try {
    const text = response.body.toString('utf8')
    return { status: response.status, json: text.length === 0 ? null : JSON.parse(text) }
  } catch {
    throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider returned invalid JSON')
  }
}

/**
 * OpenAI-compatible provider adapter (D11). All requests go through the pinned-DNS SSRF guard;
 * response bodies are validated and never echoed to callers.
 */
export class OpenAICompatibleAdapter {
  constructor(private readonly transport: HttpTransport = safeHttpRequest) {}

  async verifyCredential(connection: ProviderConnection): Promise<void> {
    await requestJson(this.transport, connection, 'GET', '/models')
  }

  async listRemoteModels(connection: ProviderConnection): Promise<RemoteModelItem[]> {
    const { json } = await requestJson(this.transport, connection, 'GET', '/models')
    const data = (json as { data?: unknown } | null)?.data
    if (!Array.isArray(data)) {
      throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider returned invalid model list')
    }
    const items: RemoteModelItem[] = []
    for (const raw of data.slice(0, 500)) {
      if (typeof raw !== 'object' || raw === null) continue
      const id = (raw as { id?: unknown }).id
      if (typeof id !== 'string') continue
      const trimmed = id.trim()
      if (trimmed.length === 0 || trimmed.length > 128) continue
      items.push({
        model_key: trimmed,
        display_name: trimmed,
        suggested_type: suggestModelType(trimmed),
        embedding_dim: null,
      })
    }
    return items
  }

  async testModel(connection: ProviderConnection, model: ModelTestTarget): Promise<void> {
    if (model.type === 'chat') {
      const { json } = await requestJson(
        this.transport,
        connection,
        'POST',
        '/chat/completions',
        {
          model: model.model_key,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
          stream: false,
        },
        30_000,
      )
      const choices = (json as { choices?: unknown } | null)?.choices
      if (!Array.isArray(choices) || choices.length === 0) {
        throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider returned no choices')
      }
      return
    }
    if (model.type === 'embedding') {
      const { json } = await requestJson(
        this.transport,
        connection,
        'POST',
        '/embeddings',
        {
          model: model.model_key,
          input: 'ping',
        },
        30_000,
      )
      const data = (json as { data?: unknown } | null)?.data
      if (!Array.isArray(data) || data.length === 0) {
        throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider returned no embedding')
      }
      const embedding = (data[0] as { embedding?: unknown } | null)?.embedding
      if (
        !Array.isArray(embedding) ||
        embedding.length === 0 ||
        !embedding.every((item) => typeof item === 'number' && Number.isFinite(item))
      ) {
        throw new ProviderAdapterError(
          'PROVIDER_UNAVAILABLE',
          'provider returned invalid embedding',
        )
      }
      if (model.embedding_dim !== null && embedding.length !== model.embedding_dim) {
        throw new ProviderAdapterError(
          'EMBEDDING_DIM_MISMATCH',
          `expected ${model.embedding_dim}, got ${embedding.length}`,
        )
      }
      return
    }
    const { json } = await requestJson(
      this.transport,
      connection,
      'POST',
      '/rerank',
      {
        model: model.model_key,
        query: 'ping',
        documents: ['ping'],
        top_n: 1,
      },
      30_000,
    )
    const results =
      (json as { results?: unknown; data?: unknown } | null)?.results ??
      (json as { data?: unknown } | null)?.data
    if (!Array.isArray(results)) {
      throw new ProviderAdapterError(
        'PROVIDER_UNAVAILABLE',
        'provider returned invalid rerank list',
      )
    }
  }
}

export function adapterErrorMessage(error: ProviderAdapterError): string {
  return mapErrorCode(error.code, error.message)
}
