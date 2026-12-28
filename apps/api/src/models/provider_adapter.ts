import { StringDecoder } from 'node:string_decoder'
import { suggestModelType, type ModelCapabilities, type ModelType } from '@agentstudio/contracts'
import {
  OutboundRequestError,
  OutboundUrlError,
  safeHttpRequest,
  safeHttpRequestStream,
  type OutboundStreamResponse,
  type OutboundStreamTransport,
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
  | 'CONTENT_POLICY_BLOCKED'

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
    case 'CONTENT_POLICY_BLOCKED':
      return '内容未通过供应商安全策略'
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

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'

export interface ChatToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface ChatMessage {
  role: ChatRole
  content: string
  tool_calls?: ChatToolCall[]
  tool_call_id?: string
  name?: string
}

export interface ChatToolDefinition {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface ChatStreamRequest {
  model_key: string
  messages: ChatMessage[]
  max_tokens?: number
  temperature?: number
  tools?: ChatToolDefinition[]
  tool_choice?: 'auto'
}

export interface ChatStreamTimeouts {
  connectMs: number
  firstTokenMs: number
  idleMs: number
  totalMs: number
}

export const DEFAULT_CHAT_STREAM_TIMEOUTS: Readonly<ChatStreamTimeouts> = {
  connectMs: 10_000,
  firstTokenMs: 30_000,
  idleMs: 30_000,
  totalMs: 300_000,
}

export interface ChatStreamCallOptions {
  signal?: AbortSignal
  timeouts?: Partial<ChatStreamTimeouts>
  /**
   * 是否走流式上游请求，默认 true。模型 `capabilities.supports_streaming === false` 时传 false，
   * 适配器改发一次性补全并按等价 chunks（文本/工具调用/用量/结束原因）产出。
   */
  stream?: boolean
}

export type ChatFinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'other'

export type ChatStreamChunk =
  | { type: 'text_delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'tool_call_delta'; index: number; id?: string; name?: string; arguments?: string }
  | { type: 'usage'; input_tokens: number; output_tokens: number }
  | { type: 'finish_reason'; finish_reason: ChatFinishReason }

function normalizeFinishReason(raw: string): ChatFinishReason {
  if (raw === 'stop') return 'stop'
  if (raw === 'length') return 'length'
  if (raw === 'tool_calls' || raw === 'function_call') return 'tool_calls'
  if (raw === 'content_filter') return 'content_filter'
  return 'other'
}

function parseStreamUsage(raw: unknown): { input_tokens: number; output_tokens: number } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const usage = raw as Record<string, unknown>
  const input = usage.prompt_tokens ?? usage.input_tokens
  const output = usage.completion_tokens ?? usage.output_tokens
  if (
    typeof input !== 'number' ||
    typeof output !== 'number' ||
    !Number.isFinite(input) ||
    !Number.isFinite(output) ||
    input < 0 ||
    output < 0
  ) {
    return null
  }
  return {
    input_tokens: Math.min(Number.MAX_SAFE_INTEGER, Math.floor(input)),
    output_tokens: Math.min(Number.MAX_SAFE_INTEGER, Math.floor(output)),
  }
}

function streamErrorFromPayload(raw: unknown): ProviderAdapterError {
  const payload = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const code = String(payload.code ?? payload.type ?? '').toLowerCase()
  const message = String(payload.message ?? '').toLowerCase()
  const combined = `${code} ${message}`
  if (/rate|too many requests|throttl/.test(combined)) {
    return new ProviderAdapterError('PROVIDER_RATE_LIMITED', 'provider rate limited')
  }
  if (/auth|unauthorized|invalid.*api.?key|incorrect.*api.?key|permission/.test(combined)) {
    return new ProviderAdapterError('PROVIDER_AUTH_FAILED', 'provider auth failed')
  }
  if (/timeout|timed out/.test(combined)) {
    return new ProviderAdapterError('PROVIDER_TIMEOUT', 'provider timeout')
  }
  if (/content[ _-]?policy|content[ _-]?filter|safety|sensitive/.test(combined)) {
    return new ProviderAdapterError('CONTENT_POLICY_BLOCKED', 'provider content policy blocked')
  }
  if (/model.*(not|does not).*(exist|found)|model_not_found|no such model/.test(combined)) {
    return new ProviderAdapterError('MODEL_UNAVAILABLE', 'model unavailable')
  }
  return new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider stream error')
}

interface SseParseState {
  sawEvent: boolean
  sawFinish: boolean
  done: boolean
}

function extractDeltaText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    let text = ''
    for (const part of content) {
      if (
        typeof part === 'object' &&
        part !== null &&
        (part as { type?: unknown }).type === 'text' &&
        typeof (part as { text?: unknown }).text === 'string'
      ) {
        text += (part as { text: string }).text
      }
    }
    return text
  }
  return ''
}

function parseSsePayload(payload: string, state: SseParseState): ChatStreamChunk[] {
  if (payload === '[DONE]') {
    state.done = true
    return []
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider returned invalid SSE JSON')
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider returned invalid SSE payload')
  }
  const object = parsed as Record<string, unknown>
  if (object.error !== undefined && object.error !== null) {
    throw streamErrorFromPayload(object.error)
  }
  state.sawEvent = true
  const chunks: ChatStreamChunk[] = []
  const usage = parseStreamUsage(object.usage)
  if (usage) chunks.push({ type: 'usage', ...usage })
  const choices = object.choices
  if (Array.isArray(choices) && choices.length > 0) {
    const choice = choices[0]
    if (typeof choice === 'object' && choice !== null) {
      const delta = (choice as { delta?: unknown }).delta
      if (typeof delta === 'object' && delta !== null) {
        const deltaObject = delta as Record<string, unknown>
        const text = extractDeltaText(deltaObject.content)
        if (text.length > 0) chunks.push({ type: 'text_delta', text })
        const reasoning = deltaObject.reasoning_content ?? deltaObject.reasoning
        if (typeof reasoning === 'string' && reasoning.length > 0) {
          chunks.push({ type: 'reasoning_delta', text: reasoning })
        }
        const toolCalls = deltaObject.tool_calls
        if (Array.isArray(toolCalls)) {
          for (const rawCall of toolCalls) {
            if (typeof rawCall !== 'object' || rawCall === null) continue
            const call = rawCall as Record<string, unknown>
            const index =
              typeof call.index === 'number' && Number.isInteger(call.index) && call.index >= 0
                ? call.index
                : 0
            const id = typeof call.id === 'string' && call.id.length > 0 ? call.id : undefined
            const fn =
              typeof call.function === 'object' && call.function !== null
                ? (call.function as Record<string, unknown>)
                : {}
            const name = typeof fn.name === 'string' && fn.name.length > 0 ? fn.name : undefined
            const args =
              typeof fn.arguments === 'string' && fn.arguments.length > 0 ? fn.arguments : undefined
            if (id || name || args) {
              chunks.push({
                type: 'tool_call_delta',
                index,
                ...(id ? { id } : {}),
                ...(name ? { name } : {}),
                ...(args ? { arguments: args } : {}),
              })
            }
          }
        }
      }
      const finish = (choice as { finish_reason?: unknown }).finish_reason
      if (typeof finish === 'string' && finish.length > 0) {
        state.sawFinish = true
        chunks.push({ type: 'finish_reason', finish_reason: normalizeFinishReason(finish) })
      }
    }
  }
  return chunks
}

function mapStreamTransportError(err: unknown, externallyAborted: boolean): ProviderAdapterError {
  if (err instanceof ProviderAdapterError) return err
  if (err instanceof OutboundUrlError) {
    return new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider base url rejected')
  }
  if (err instanceof OutboundRequestError) {
    if (err.code === 'ABORTED') {
      return externallyAborted
        ? new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider stream aborted')
        : new ProviderAdapterError('PROVIDER_TIMEOUT', 'provider request aborted')
    }
    if (err.code === 'TIMEOUT')
      return new ProviderAdapterError('PROVIDER_TIMEOUT', 'provider timeout')
    return new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider network or TLS failure')
  }
  return new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider request failed')
}

async function nextWithTimeout<T>(
  iterator: AsyncIterator<T>,
  waitMs: number,
  signal: AbortSignal,
): Promise<IteratorResult<T>> {
  if (signal.aborted) {
    throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider stream aborted')
  }
  let timer: NodeJS.Timeout | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      iterator.next(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => {
            reject(new ProviderAdapterError('PROVIDER_TIMEOUT', 'provider timeout'))
          },
          Math.max(1, waitMs),
        )
        onAbort = () => {
          reject(new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider stream aborted'))
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

async function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider stream aborted')
  }
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => {
          reject(new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider stream aborted'))
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    ])
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

/**
 * OpenAI-compatible provider adapter. All requests go through the pinned-DNS SSRF guard;
 * response bodies are validated and never echoed to callers.
 */
export class OpenAICompatibleAdapter {
  constructor(
    private readonly transport: HttpTransport = safeHttpRequest,
    private readonly streamTransport: OutboundStreamTransport = safeHttpRequestStream,
  ) {}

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

  /**
   * One-shot (non-streaming) chat completion. Knowledge-base query rewrite needs the whole answer
   * under a hard deadline and must not hold an open SSE stream for a 3-second budget.
   */
  async chatOnce(
    connection: ProviderConnection,
    request: ChatStreamRequest,
    timeoutMs = 30_000,
  ): Promise<{ content: string }> {
    const body: Record<string, unknown> = {
      model: request.model_key,
      messages: request.messages,
      stream: false,
    }
    if (request.max_tokens !== undefined) body.max_tokens = request.max_tokens
    if (request.temperature !== undefined) body.temperature = request.temperature
    const { json } = await requestJson(
      this.transport,
      connection,
      'POST',
      '/chat/completions',
      body,
      timeoutMs,
    )
    const choices = (json as { choices?: unknown } | null)?.choices
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider returned no choices')
    }
    const message = (choices[0] as { message?: { content?: unknown } } | null)?.message
    const content = typeof message?.content === 'string' ? message.content : ''
    return { content }
  }

  /**
   * 非流式补全：供 `supports_streaming=false` 的模型使用，把一次性响应拆成与流式等价的 chunks，
   * 让上层工具循环、用量统计与 SSE 输出无需分支。
   */
  private async *chatCompletionChunks(
    connection: ProviderConnection,
    request: ChatStreamRequest,
    timeoutMs: number,
  ): AsyncGenerator<ChatStreamChunk> {
    const body: Record<string, unknown> = {
      model: request.model_key,
      messages: request.messages,
      stream: false,
    }
    if (request.max_tokens !== undefined) body.max_tokens = request.max_tokens
    if (request.temperature !== undefined) body.temperature = request.temperature
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools
      body.tool_choice = request.tool_choice ?? 'auto'
    }
    const { json } = await requestJson(
      this.transport,
      connection,
      'POST',
      '/chat/completions',
      body,
      Math.max(1_000, timeoutMs),
    )
    const object = (json ?? {}) as Record<string, unknown>
    if (object.error !== undefined && object.error !== null) {
      throw streamErrorFromPayload(object.error)
    }
    const usage = parseStreamUsage(object.usage)
    const choices = object.choices
    if (!Array.isArray(choices) || choices.length === 0) {
      throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider returned no choices')
    }
    const choice = (choices[0] ?? {}) as Record<string, unknown>
    const message = (choice.message ?? {}) as Record<string, unknown>
    const reasoning = message.reasoning_content ?? message.reasoning
    if (typeof reasoning === 'string' && reasoning.length > 0) {
      yield { type: 'reasoning_delta', text: reasoning }
    }
    const text = extractDeltaText(message.content)
    if (text.length > 0) yield { type: 'text_delta', text }
    const toolCalls = message.tool_calls
    let toolCallCount = 0
    if (Array.isArray(toolCalls)) {
      for (const rawCall of toolCalls) {
        if (typeof rawCall !== 'object' || rawCall === null) continue
        const call = rawCall as Record<string, unknown>
        const fn =
          typeof call.function === 'object' && call.function !== null
            ? (call.function as Record<string, unknown>)
            : {}
        const id = typeof call.id === 'string' && call.id.length > 0 ? call.id : undefined
        const name = typeof fn.name === 'string' && fn.name.length > 0 ? fn.name : undefined
        const args =
          typeof fn.arguments === 'string' && fn.arguments.length > 0 ? fn.arguments : undefined
        if (!id && !name && !args) continue
        yield {
          type: 'tool_call_delta',
          index: toolCallCount,
          ...(id ? { id } : {}),
          ...(name ? { name } : {}),
          ...(args ? { arguments: args } : {}),
        }
        toolCallCount += 1
      }
    }
    const finish = choice.finish_reason
    if (typeof finish === 'string' && finish.length > 0) {
      yield { type: 'finish_reason', finish_reason: normalizeFinishReason(finish) }
    } else {
      yield {
        type: 'finish_reason',
        finish_reason: toolCallCount > 0 ? 'tool_calls' : 'stop',
      }
    }
    // 与流式一致：用量放在结束原因之后，上层按事件累计，不依赖顺序。
    if (usage) yield { type: 'usage', ...usage }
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

  /**
   * Streams an OpenAI-compatible chat completion. Enforces connect/first-token/idle/total
   * deadlines, parses SSE incrementally, drops reasoning deltas to callers, and maps upstream
   * errors to the provider error codes. Stop/disconnect aborts the pinned HTTPS request.
   */
  async *chatStream(
    connection: ProviderConnection,
    request: ChatStreamRequest,
    options: ChatStreamCallOptions = {},
  ): AsyncGenerator<ChatStreamChunk> {
    const timeouts: ChatStreamTimeouts = {
      ...DEFAULT_CHAT_STREAM_TIMEOUTS,
      ...options.timeouts,
    }
    const started = Date.now()
    let externallyAborted = false
    const controller = new AbortController()
    const onExternalAbort = () => {
      externallyAborted = true
      controller.abort()
    }
    if (options.signal?.aborted) {
      externallyAborted = true
      controller.abort()
    } else {
      options.signal?.addEventListener('abort', onExternalAbort, { once: true })
    }

    if (options.stream === false) {
      yield* this.chatCompletionChunks(connection, request, timeouts.totalMs)
      return
    }

    let response: OutboundStreamResponse | null = null
    let iterator: AsyncIterator<Buffer> | null = null
    let ended = false
    const abortUpstream = () => {
      try {
        response?.abort()
      } catch {
        // The upstream socket may already be closed.
      }
      controller.abort()
      if (iterator && typeof iterator.return === 'function') {
        void iterator.return().catch(() => undefined)
      }
    }

    try {
      if (controller.signal.aborted) {
        throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider stream aborted')
      }
      const url = `${connection.baseUrl.replace(/\/+$/, '')}/chat/completions`
      const body: Record<string, unknown> = {
        model: request.model_key,
        messages: request.messages,
        stream: true,
        stream_options: { include_usage: true },
      }
      if (request.max_tokens !== undefined) body.max_tokens = request.max_tokens
      if (request.temperature !== undefined) body.temperature = request.temperature
      if (request.tools && request.tools.length > 0) {
        body.tools = request.tools
        body.tool_choice = request.tool_choice ?? 'auto'
      }

      try {
        response = await awaitWithAbort(
          this.streamTransport(url, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${connection.apiKey}`,
              accept: 'text/event-stream',
              'content-type': 'application/json',
            },
            body: JSON.stringify(body),
            timeoutMs: Math.min(timeouts.connectMs, timeouts.totalMs),
            maxBytes: 5 * 1024 * 1024,
            signal: controller.signal,
          }),
          controller.signal,
        )
      } catch (err) {
        throw mapStreamTransportError(err, externallyAborted)
      }

      if (response.status < 200 || response.status >= 300) {
        const status = response.status
        const retryAfter = response.headers['retry-after']
        abortUpstream()
        throw statusError(status, retryAfter)
      }

      iterator = response.body[Symbol.asyncIterator]()
      const decoder = new StringDecoder('utf8')
      const lineQueue: string[] = []
      let lineBuffer = ''
      const dataLines: string[] = []
      const state: SseParseState = { sawEvent: false, sawFinish: false, done: false }
      let firstChunkSeen = false
      let idleDeadline = started + timeouts.firstTokenMs

      const pushDecoded = (text: string) => {
        lineBuffer += text
        let index = lineBuffer.indexOf('\n')
        while (index !== -1) {
          lineQueue.push(lineBuffer.slice(0, index).replace(/\r$/, ''))
          lineBuffer = lineBuffer.slice(index + 1)
          index = lineBuffer.indexOf('\n')
        }
      }

      const dispatchLines = function* (flushRemaining: boolean): Generator<ChatStreamChunk> {
        while (lineQueue.length > 0) {
          const line = lineQueue.shift()!
          if (line === '') {
            if (dataLines.length > 0) {
              const payload = dataLines.join('\n').trim()
              dataLines.length = 0
              if (payload.length > 0) {
                for (const chunk of parseSsePayload(payload, state)) yield chunk
              }
            }
            if (state.done) return
            continue
          }
          if (line.startsWith(':')) continue
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).replace(/^ /, ''))
          }
        }
        if (flushRemaining && dataLines.length > 0) {
          const payload = dataLines.join('\n').trim()
          dataLines.length = 0
          if (payload.length > 0) {
            for (const chunk of parseSsePayload(payload, state)) yield chunk
          }
        }
      }

      while (!state.done) {
        for (const chunk of dispatchLines(false)) yield chunk
        if (state.done) break
        const now = Date.now()
        const totalRemain = started + timeouts.totalMs - now
        const phaseRemain = firstChunkSeen
          ? idleDeadline - now
          : started + timeouts.firstTokenMs - now
        const waitMs = Math.min(totalRemain, phaseRemain)
        if (waitMs <= 0) {
          throw new ProviderAdapterError('PROVIDER_TIMEOUT', 'provider timeout')
        }
        const next = await nextWithTimeout(iterator, waitMs, controller.signal)
        if (next.done) {
          ended = true
          break
        }
        firstChunkSeen = true
        idleDeadline = Date.now() + timeouts.idleMs
        const text = decoder.write(next.value)
        if (text.length > 0) pushDecoded(text)
      }

      if (ended || state.done) {
        const tail = decoder.end()
        if (tail.length > 0) pushDecoded(tail)
        if (lineBuffer.length > 0) {
          lineQueue.push(lineBuffer.replace(/\r$/, ''))
          lineBuffer = ''
        }
        for (const chunk of dispatchLines(true)) yield chunk
      }

      if (!state.sawEvent) {
        throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider returned no stream data')
      }
      if (!state.done && !state.sawFinish) {
        throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'provider stream ended early')
      }
    } catch (err) {
      abortUpstream()
      throw mapStreamTransportError(err, externallyAborted)
    } finally {
      options.signal?.removeEventListener('abort', onExternalAbort)
      try {
        response?.abort()
      } catch {
        // Ignore double close.
      }
      if (!ended && iterator && typeof iterator.return === 'function') {
        void iterator.return().catch(() => undefined)
      }
    }
  }
}

export function adapterErrorMessage(error: ProviderAdapterError): string {
  return mapErrorCode(error.code, error.message)
}
