import { ApiError, getAccessToken, refreshAccessToken } from '../auth_store'
import { SseParser } from './sse'

export interface ChatSseEvent {
  event: string
  seq: number
  data: Record<string, unknown>
}

export class ChatStreamError extends Error {
  constructor(readonly chatError: ApiError) {
    super(chatError.message)
    this.name = 'ChatStreamError'
  }
}

interface StreamOptions {
  path: string
  body?: unknown
  idempotencyKey: string
  signal?: AbortSignal
  onEvent: (event: ChatSseEvent) => void
}

function requestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

interface ErrorEnvelope {
  error?: {
    code?: string
    message?: string
    details?: unknown
    request_id?: string
  }
}

async function parseError(response: Response): Promise<ApiError> {
  let payload: ErrorEnvelope = {}
  try {
    payload = (await response.json()) as ErrorEnvelope
  } catch {
    payload = {}
  }
  const details = payload.error?.details
  const retryAfterFromBody =
    typeof details === 'object' && details !== null && 'retry_after' in details
      ? Number((details as { retry_after?: unknown }).retry_after)
      : NaN
  const retryAfterRaw = response.headers.get('Retry-After')
  const retryAfterHeader = retryAfterRaw === null ? NaN : Number(retryAfterRaw)
  const retryAfterSeconds =
    Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
      ? retryAfterHeader
      : Number.isFinite(retryAfterFromBody) && retryAfterFromBody > 0
        ? retryAfterFromBody
        : undefined
  return new ApiError(
    response.status,
    payload.error?.code ?? 'HTTP_ERROR',
    payload.error?.message ?? '请求失败，请稍后重试',
    retryAfterSeconds,
    payload.error?.details,
    payload.error?.request_id,
  )
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  )
}

/**
 * POST an SSE chat request and deliver events in sequence order.
 * Deduplicates duplicate sequence numbers; 401 refreshes the access token once.
 */
export async function streamChatRequest(options: StreamOptions): Promise<void> {
  let refreshed = false
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const token = getAccessToken()
    const hasBody = options.body !== undefined
    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
      'Idempotency-Key': options.idempotencyKey,
      'X-Request-Id': requestId(),
    }
    if (hasBody) headers['Content-Type'] = 'application/json'
    if (token) headers.Authorization = `Bearer ${token}`
    let response: Response
    try {
      response = await fetch(options.path, {
        method: 'POST',
        headers,
        ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
        credentials: 'omit',
        signal: options.signal,
      })
    } catch (err) {
      if (isAbortError(err)) throw err
      throw new ChatStreamError(new ApiError(0, 'NETWORK_ERROR', '网络异常，请检查网络后重试'))
    }
    if (response.status === 401 && !refreshed) {
      refreshed = true
      if (await refreshAccessToken()) continue
    }
    if (!response.ok) {
      throw new ChatStreamError(await parseError(response))
    }
    if (!response.body) {
      throw new ChatStreamError(new ApiError(500, 'HTTP_ERROR', '响应流不可用，请重试'))
    }
    const seenSeq = new Set<number>()
    let lastSeq = 0
    let sawTerminal = false
    const parser = new SseParser((frame) => {
      if (frame.event === 'ping' || frame.data.trim() === '' || frame.data === '[DONE]') return
      let parsed: unknown
      try {
        parsed = JSON.parse(frame.data)
      } catch {
        return
      }
      if (typeof parsed !== 'object' || parsed === null) return
      const data = parsed as Record<string, unknown>
      const seq = typeof data.seq === 'number' ? data.seq : lastSeq + 1
      if (seenSeq.has(seq) || seq <= lastSeq) return
      seenSeq.add(seq)
      lastSeq = seq
      if (frame.event === 'done' || frame.event === 'error') sawTerminal = true
      options.onEvent({ event: frame.event, seq, data })
    })
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        parser.push(decoder.decode(value, { stream: true }))
      }
      parser.push(decoder.decode())
      parser.flush()
    } catch (err) {
      if (isAbortError(err)) throw err
      throw new ChatStreamError(new ApiError(0, 'NETWORK_ERROR', '连接中断，请检查网络后重试'))
    } finally {
      reader.releaseLock()
    }
    if (!sawTerminal) {
      throw new ChatStreamError(new ApiError(0, 'NETWORK_ERROR', '连接中断，请检查网络后重试'))
    }
    return
  }
}
