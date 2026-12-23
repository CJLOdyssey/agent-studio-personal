import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'
import { SSEClientTransport, SseError } from '@modelcontextprotocol/sdk/client/sse.js'
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import {
  OutboundRequestError,
  OutboundUrlError,
  safeHttpRequestStream,
  validateOutboundRedirect,
  validateOutboundUrl,
  type DnsLookupFn,
  type OutboundHttpMethod,
  type OutboundStreamResponse,
  type OutboundStreamTransport,
  type SafeRequestOptions,
} from '@agentstudio/platform'
import type { McpToolCacheEntry, McpTransport } from '../resources/integration_resources.js'

export const MCP_CONNECT_TIMEOUT_MS = 30_000
export const MCP_HTTP_MAX_BYTES = 2 * 1024 * 1024
export const MCP_TOOLS_MAX_COUNT = 100
export const MCP_TOOL_SCHEMA_MAX_BYTES = 64 * 1024
export const MCP_TOOL_DESCRIPTION_MAX_CHARS = 1000
export const MCP_TOOL_NAME_MAX_CHARS = 128
export const MCP_SERVER_NAME_MAX_CHARS = 100
export const MCP_SESSION_TTL_SECONDS = 30 * 60
export const MCP_TOOLS_CACHE_TTL_MS = 60 * 60 * 1000
export const MCP_OAUTH_STATE_TTL_SECONDS = 10 * 60
export const MCP_OAUTH_REFRESH_SKEW_MS = 60_000

export interface McpRedis {
  get(key: string): Promise<string | null>
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>
  del(...keys: string[]): Promise<number>
  getdel?(key: string): Promise<string | null>
  sadd(key: string, ...members: string[]): Promise<number>
  srem(key: string, ...members: string[]): Promise<number>
  smembers(key: string): Promise<string[]>
  expire(key: string, seconds: number): Promise<number>
}

export interface McpOAuthFallbackEndpoints {
  authorizeUrl?: string
  tokenUrl?: string
}

export interface McpRuntimeOptions {
  /** Shared Redis client used for OAuth state and short-lived MCP sessions. */
  redis?: McpRedis
  /** Test-only outbound streaming transport override; production uses safeHttpRequestStream. */
  transport?: OutboundStreamTransport
  /** Test-only DNS resolver override used by every SSRF check. */
  dnsLookup?: DnsLookupFn
  timeoutMs?: number
  /** Fixed HTTPS origin used to build `/v1/oauth/mcp/callback` and post-auth redirects. */
  publicOrigin?: string
  oauthFallbackEndpoints?: McpOAuthFallbackEndpoints
}

export type McpFetchErrorCode =
  'OUTBOUND_BLOCKED' | 'TIMEOUT' | 'TLS' | 'NETWORK' | 'RESPONSE_TOO_LARGE' | 'REDIRECT' | 'ABORTED'

export class McpFetchError extends Error {
  constructor(
    readonly code: McpFetchErrorCode,
    message: string,
    readonly reason?: string,
  ) {
    super(message)
    this.name = 'McpFetchError'
  }
}

export type McpClientErrorCode =
  'VALIDATION_ERROR' | 'MCP_AUTH_FAILED' | 'MCP_CONNECT_FAILED' | 'MCP_TOOLS_EMPTY'

export class McpClientError extends Error {
  constructor(
    readonly code: McpClientErrorCode,
    message: string,
    readonly reason?: string,
  ) {
    super(message)
    this.name = 'McpClientError'
  }
}

export interface McpConnectResult {
  tools: McpToolCacheEntry[]
  truncated: boolean
  serverName: string
  protocolVersion: string | null
  sessionId: string | null
  summary: string
  toolsCount: number
}

export interface ConnectMcpOptions {
  endpointUrl: string
  transport: McpTransport
  headers?: Record<string, string>
  queryParam?: { name: string; value: string }
  existingTools?: McpToolCacheEntry[]
  runtime?: McpRuntimeOptions
}

const ALLOWED_METHODS = new Set<OutboundHttpMethod>([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
])

function mapOutboundUrlError(err: OutboundUrlError): McpFetchError {
  return new McpFetchError('OUTBOUND_BLOCKED', 'MCP 地址未通过出站安全校验', err.reason)
}

function mapOutboundRequestError(err: OutboundRequestError): McpFetchError {
  switch (err.code) {
    case 'TIMEOUT':
      return new McpFetchError('TIMEOUT', 'MCP 请求超时')
    case 'TLS':
      return new McpFetchError('TLS', 'MCP 出站 TLS 校验失败')
    case 'RESPONSE_TOO_LARGE':
      return new McpFetchError('RESPONSE_TOO_LARGE', 'MCP 响应体超过 2 MB 上限')
    case 'REDIRECT':
      return new McpFetchError('REDIRECT', 'MCP 重定向未通过同源安全校验', 'redirect_blocked')
    case 'ABORTED':
      return new McpFetchError('ABORTED', 'MCP 请求已取消')
    default:
      return new McpFetchError('NETWORK', 'MCP 出站网络请求失败')
  }
}

function mapTransportError(err: unknown): McpFetchError {
  if (err instanceof McpFetchError) return err
  if (err instanceof OutboundUrlError) {
    if (err.reason === 'redirect_blocked') {
      return new McpFetchError('REDIRECT', 'MCP 重定向未通过同源安全校验', 'redirect_blocked')
    }
    return mapOutboundUrlError(err)
  }
  if (err instanceof OutboundRequestError) return mapOutboundRequestError(err)
  if (err instanceof Error && err.name === 'AbortError') {
    return new McpFetchError('ABORTED', 'MCP 请求已取消')
  }
  return new McpFetchError('NETWORK', 'MCP 出站网络请求失败')
}

function headersToRecord(headers: unknown): Record<string, string> {
  const record: Record<string, string> = {}
  if (!headers) return record
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    headers.forEach((value, key) => {
      record[key] = value
    })
    return record
  }
  if (Array.isArray(headers)) {
    for (const entry of headers) {
      if (Array.isArray(entry) && entry.length >= 2) {
        record[String(entry[0])] = String(entry[1])
      }
    }
    return record
  }
  if (typeof headers === 'object') {
    for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
      if (value !== undefined) record[key] = String(value)
    }
  }
  return record
}

async function serializeBody(body: unknown): Promise<string | undefined> {
  if (body === null || body === undefined) return undefined
  if (typeof body === 'string') return body
  if (body instanceof URLSearchParams) return body.toString()
  if (body instanceof Uint8Array) return Buffer.from(body).toString('utf8')
  if (body instanceof ArrayBuffer) return Buffer.from(body).toString('utf8')
  if (typeof Blob !== 'undefined' && body instanceof Blob) return body.text()
  throw new McpFetchError('NETWORK', '不支持的 MCP 请求体格式')
}

function toResponseHeaders(raw: Record<string, string | string[] | undefined>): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    headers.set(key, Array.isArray(value) ? value.join(', ') : value)
  }
  return headers
}

function toWebResponse(
  response: OutboundStreamResponse,
  maxBytes: number,
  signal: AbortSignal | null | undefined,
): Response {
  const headers = toResponseHeaders(response.headers)
  if (response.status === 204 || response.status === 205 || response.status === 304) {
    response.abort()
    return new Response(null, { status: response.status, headers })
  }
  let aborted = false
  let total = 0
  let activeController: ReadableStreamDefaultController<Uint8Array> | null = null
  const onAbort = () => {
    if (aborted) return
    aborted = true
    response.abort()
    try {
      activeController?.error(new McpFetchError('ABORTED', 'MCP 请求已取消'))
    } catch {
      // stream already closed
    }
  }
  if (signal) {
    if (signal.aborted) {
      onAbort()
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      activeController = controller
      void (async () => {
        try {
          for await (const chunk of response.body) {
            if (aborted) return
            const bytes = new Uint8Array(chunk)
            total += bytes.byteLength
            if (total > maxBytes) {
              aborted = true
              response.abort()
              controller.error(new McpFetchError('RESPONSE_TOO_LARGE', 'MCP 响应体超过 2 MB 上限'))
              return
            }
            controller.enqueue(bytes)
          }
          if (!aborted) controller.close()
        } catch (err) {
          if (!aborted) controller.error(mapTransportError(err))
        } finally {
          signal?.removeEventListener('abort', onAbort)
        }
      })()
    },
    cancel() {
      aborted = true
      signal?.removeEventListener('abort', onAbort)
      response.abort()
    },
  })
  return new Response(stream, { status: response.status, headers })
}

/**
 * Fetch implementation compatible with the MCP TypeScript SDK that routes every request
 * (MCP endpoint, OAuth metadata, authorize/token/revocation endpoints) through the unified
 * HTTPS:443 pinned-DNS SSRF guard, same-origin redirect re-validation and 2 MB body limit.
 */
export function createMcpFetch(runtime: McpRuntimeOptions = {}): FetchLike {
  const timeoutMs = Math.min(
    Math.max(runtime.timeoutMs ?? MCP_CONNECT_TIMEOUT_MS, 100),
    MCP_CONNECT_TIMEOUT_MS,
  )
  const rawTransport: OutboundStreamTransport = runtime.transport ?? safeHttpRequestStream
  return async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input.toString()
    const method = (init?.method ?? 'GET').toUpperCase() as OutboundHttpMethod
    if (!ALLOWED_METHODS.has(method)) {
      throw new McpFetchError('NETWORK', '不支持的 MCP 请求方法')
    }
    if (init?.signal?.aborted) {
      throw new McpFetchError('ABORTED', 'MCP 请求已取消')
    }
    const headers = headersToRecord(init?.headers)
    const body = await serializeBody(init?.body)
    let currentMethod: OutboundHttpMethod = method
    let currentBody = body

    let target
    try {
      target = await validateOutboundUrl(rawUrl, {
        dnsLookup: runtime.dnsLookup,
        allowQuery: true,
      })
    } catch (err) {
      throw mapTransportError(err)
    }

    for (let hop = 0; hop <= 2; hop += 1) {
      const requestOptions: SafeRequestOptions = {
        method: currentMethod,
        headers,
        timeoutMs,
        connectTimeoutMs: timeoutMs,
        maxBytes: MCP_HTTP_MAX_BYTES,
        allowQuery: true,
        dnsLookup: runtime.dnsLookup,
        ...(currentBody !== undefined ? { body: currentBody } : {}),
        ...(init?.signal ? { signal: init.signal } : {}),
      }
      let response: OutboundStreamResponse
      try {
        response = await rawTransport(target.url.toString(), requestOptions)
      } catch (err) {
        throw mapTransportError(err)
      }
      const rawLocation = response.headers.location
      const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation
      if (
        [301, 302, 303, 307, 308].includes(response.status) &&
        typeof location === 'string' &&
        location.length > 0
      ) {
        response.abort()
        if (hop === 2) {
          throw new McpFetchError('REDIRECT', 'MCP 重定向次数超过上限', 'redirect_blocked')
        }
        try {
          target = await validateOutboundRedirect(target.url, location, {
            dnsLookup: runtime.dnsLookup,
            allowQuery: true,
          })
        } catch (err) {
          throw mapTransportError(err)
        }
        if (
          response.status === 303 ||
          ((response.status === 301 || response.status === 302) && currentMethod === 'POST')
        ) {
          currentMethod = 'GET'
          currentBody = undefined
        }
        continue
      }
      return toWebResponse(response, MCP_HTTP_MAX_BYTES, init?.signal)
    }
    throw new McpFetchError('REDIRECT', 'MCP 重定向次数超过上限', 'redirect_blocked')
  }
}

function truncateChars(value: string, max: number): string {
  const chars = Array.from(value)
  return chars.length <= max ? value : chars.slice(0, max).join('')
}

function jsonByteLength(value: unknown): number | null {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8')
  } catch {
    return null
  }
}

/**
 * Applies MCP tool discovery limits and merges persisted enabled flags:
 * max 100 tools, input schema <= 64 KB, description <= 1000 chars, name <= 128 chars.
 * Newly discovered tools are disabled by default; previously enabled names keep their flag.
 */
export function mergeMcpTools(
  rawTools: unknown[],
  existing: McpToolCacheEntry[] = [],
): { tools: McpToolCacheEntry[]; truncated: boolean } {
  const existingEnabled = new Map(existing.map((tool) => [tool.name, tool.enabled === true]))
  const seen = new Set<string>()
  const tools: McpToolCacheEntry[] = []
  let truncated = false
  for (const raw of rawTools) {
    if (tools.length >= MCP_TOOLS_MAX_COUNT) {
      truncated = true
      break
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      truncated = true
      continue
    }
    const item = raw as Record<string, unknown>
    if (typeof item.name !== 'string') {
      truncated = true
      continue
    }
    const name = item.name.trim()
    if (name.length === 0 || Array.from(name).length > MCP_TOOL_NAME_MAX_CHARS || seen.has(name)) {
      truncated = true
      continue
    }
    const rawSchema = item.inputSchema ?? item.input_schema
    if (typeof rawSchema !== 'object' || rawSchema === null || Array.isArray(rawSchema)) {
      truncated = true
      continue
    }
    const schema = rawSchema as Record<string, unknown>
    const schemaBytes = jsonByteLength(schema)
    if (schemaBytes === null || schemaBytes > MCP_TOOL_SCHEMA_MAX_BYTES) {
      truncated = true
      continue
    }
    let description = typeof item.description === 'string' ? item.description : ''
    const descriptionChars = Array.from(description)
    if (descriptionChars.length > MCP_TOOL_DESCRIPTION_MAX_CHARS) {
      description = descriptionChars.slice(0, MCP_TOOL_DESCRIPTION_MAX_CHARS).join('')
      truncated = true
    }
    seen.add(name)
    tools.push({
      name,
      description,
      input_schema: schema,
      enabled: existingEnabled.get(name) ?? false,
    })
  }
  return { tools, truncated }
}

export function isMcpCacheFresh(
  cachedAt: Date | string | null | undefined,
  now = Date.now(),
): boolean {
  if (!cachedAt) return false
  const time = cachedAt instanceof Date ? cachedAt.getTime() : new Date(cachedAt).getTime()
  if (!Number.isFinite(time)) return false
  return now - time <= MCP_TOOLS_CACHE_TTL_MS && time - now <= 60_000
}

export function formatMcpConnectSummary(
  serverName: string,
  toolsCount: number,
  truncated: boolean,
): string {
  const base = `已连接 MCP 服务「${truncateChars(serverName, MCP_SERVER_NAME_MAX_CHARS)}」，发现 ${toolsCount} 个工具`
  const suffix = truncated
    ? '；工具列表已按上限截断（最多 100 个，单个输入 Schema ≤64 KB、说明 ≤1000 字）'
    : ''
  return truncateChars(`${base}${suffix}`, 500)
}

function errorChain(err: unknown): unknown[] {
  const chain: unknown[] = []
  let current: unknown = err
  for (let depth = 0; depth < 6; depth += 1) {
    if (current === undefined || current === null) break
    chain.push(current)
    if (typeof current !== 'object' || !('cause' in current)) break
    const next = (current as { cause?: unknown }).cause
    if (next === current) break
    current = next
  }
  return chain
}

function statusFromError(err: unknown): number | null {
  for (const item of errorChain(err)) {
    if (typeof item !== 'object' || item === null) continue
    const code = (item as { code?: unknown }).code
    if (typeof code === 'number' && code >= 400 && code <= 599) return code
    const status = (item as { status?: unknown }).status
    if (typeof status === 'number' && status >= 400 && status <= 599) return status
    const statusCode = (item as { statusCode?: unknown }).statusCode
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode <= 599) return statusCode
    if (item instanceof Error) {
      const match = /HTTP\s+(?:status\s+)?(\d{3})/i.exec(item.message)
      if (match?.[1]) {
        const parsed = Number(match[1])
        if (parsed >= 400 && parsed <= 599) return parsed
      }
    }
  }
  return null
}

export function classifyMcpError(err: unknown): McpClientError {
  if (err instanceof McpClientError) return err
  for (const item of errorChain(err)) {
    if (item instanceof McpFetchError) {
      if (item.code === 'OUTBOUND_BLOCKED') {
        return new McpClientError(
          'VALIDATION_ERROR',
          'MCP 地址未通过出站安全校验',
          item.reason ?? 'invalid_url',
        )
      }
      if (item.code === 'REDIRECT') {
        return new McpClientError(
          'VALIDATION_ERROR',
          'MCP 重定向未通过安全校验',
          'redirect_blocked',
        )
      }
      return new McpClientError(
        'MCP_CONNECT_FAILED',
        '无法连接到该 MCP 服务，请检查地址、网络与授权后重试。',
      )
    }
    if (item instanceof OutboundUrlError) {
      return new McpClientError('VALIDATION_ERROR', 'MCP 地址未通过出站安全校验', item.reason)
    }
    if (item instanceof OutboundRequestError) {
      if (item.code === 'REDIRECT') {
        return new McpClientError(
          'VALIDATION_ERROR',
          'MCP 重定向未通过安全校验',
          'redirect_blocked',
        )
      }
      return new McpClientError(
        'MCP_CONNECT_FAILED',
        '无法连接到该 MCP 服务，请检查地址、网络与授权后重试。',
      )
    }
    if (item instanceof UnauthorizedError) {
      return new McpClientError('MCP_AUTH_FAILED', 'MCP 凭据无效或已过期')
    }
    if (item instanceof StreamableHTTPError || item instanceof SseError) {
      if (item.code === 401 || item.code === 403) {
        return new McpClientError('MCP_AUTH_FAILED', 'MCP 凭据无效或已过期')
      }
    }
  }
  const status = statusFromError(err)
  if (status === 401 || status === 403) {
    return new McpClientError('MCP_AUTH_FAILED', 'MCP 凭据无效或已过期')
  }
  for (const item of errorChain(err)) {
    if (typeof item !== 'object' || item === null) continue
    const code = (item as { code?: unknown }).code
    const message = item instanceof Error ? item.message : ''
    if (code === -32601 || /method not found|does not support tools/i.test(message)) {
      return new McpClientError('MCP_TOOLS_EMPTY', '该 MCP 服务未提供可用工具')
    }
    if (code === -32001 || /timed?\s*out|timeout/i.test(message)) {
      return new McpClientError('MCP_CONNECT_FAILED', '连接 MCP 服务超时')
    }
  }
  return new McpClientError(
    'MCP_CONNECT_FAILED',
    '无法连接到该 MCP 服务，请检查地址、网络与授权后重试。',
  )
}

function buildEndpointUrl(endpointUrl: string, queryParam?: { name: string; value: string }): URL {
  let url: URL
  try {
    url = new URL(endpointUrl)
  } catch {
    throw new McpClientError('VALIDATION_ERROR', 'MCP 服务地址格式不正确', 'invalid_url')
  }
  if (queryParam) {
    url.searchParams.set(queryParam.name, queryParam.value)
  }
  return url
}

/**
 * Performs a real MCP initialize + tools/list over Streamable HTTP (default) or legacy HTTP+SSE.
 * The official SDK client drives protocol negotiation; all transport requests go through createMcpFetch.
 */
export async function connectMcpServer(options: ConnectMcpOptions): Promise<McpConnectResult> {
  const runtime = options.runtime ?? {}
  const fetchFn = createMcpFetch(runtime)
  const endpoint = buildEndpointUrl(options.endpointUrl, options.queryParam)
  const requestInit = options.headers ? { headers: options.headers } : undefined
  const transport =
    options.transport === 'sse'
      ? new SSEClientTransport(endpoint, {
          fetch: fetchFn,
          ...(requestInit ? { requestInit } : {}),
          redirectPolicy: 'same-origin',
        })
      : new StreamableHTTPClientTransport(endpoint, {
          fetch: fetchFn,
          ...(requestInit ? { requestInit } : {}),
          redirectPolicy: 'same-origin',
        })
  const client = new Client({ name: 'agentstudio', version: '1.0.0' }, { capabilities: {} })
  try {
    await client.connect(transport, { timeout: MCP_CONNECT_TIMEOUT_MS })
    const serverInfo = client.getServerVersion()
    const rawTools: unknown[] = []
    let cursor: string | undefined
    let serverTruncated = false
    for (let page = 0; page < 20; page += 1) {
      const result = await client.listTools(cursor ? { cursor } : undefined, {
        timeout: MCP_CONNECT_TIMEOUT_MS,
      })
      rawTools.push(...(Array.isArray(result.tools) ? result.tools : []))
      const nextCursor = (result as { nextCursor?: unknown }).nextCursor
      if (rawTools.length > MCP_TOOLS_MAX_COUNT) {
        serverTruncated = true
        break
      }
      if (typeof nextCursor === 'string' && nextCursor.length > 0) {
        cursor = nextCursor
        if (rawTools.length >= MCP_TOOLS_MAX_COUNT) {
          serverTruncated = true
          break
        }
        continue
      }
      cursor = undefined
      break
    }
    if (cursor && rawTools.length >= MCP_TOOLS_MAX_COUNT) serverTruncated = true
    const merged = mergeMcpTools(rawTools, options.existingTools ?? [])
    if (merged.tools.length === 0) {
      throw new McpClientError('MCP_TOOLS_EMPTY', '该 MCP 服务未提供可用工具')
    }
    const serverName = truncateChars(
      serverInfo?.name?.trim() || 'MCP 服务',
      MCP_SERVER_NAME_MAX_CHARS,
    )
    const negotiatedProtocol = (transport as { protocolVersion?: string }).protocolVersion
    const protocolVersion = negotiatedProtocol ? truncateChars(negotiatedProtocol, 30) : null
    const sessionId =
      transport instanceof StreamableHTTPClientTransport && transport.sessionId
        ? truncateChars(transport.sessionId, 256)
        : null
    const truncated = merged.truncated || serverTruncated
    return {
      tools: merged.tools,
      truncated,
      serverName,
      protocolVersion,
      sessionId,
      summary: formatMcpConnectSummary(serverName, merged.tools.length, truncated),
      toolsCount: merged.tools.length,
    }
  } catch (err) {
    throw classifyMcpError(err)
  } finally {
    await client.close().catch(() => undefined)
  }
}

export interface CallMcpToolOptions {
  endpointUrl: string
  transport: McpTransport
  toolName: string
  arguments: Record<string, unknown>
  headers?: Record<string, string>
  queryParam?: { name: string; value: string }
  runtime?: McpRuntimeOptions
  timeoutMs?: number
}

export interface McpToolCallResult {
  content: string
  isError: boolean
  durationMs: number
}

/**
 * Performs a real MCP tools/call over Streamable HTTP or legacy HTTP+SSE using the official
 * SDK client and the shared SSRF-guarded fetch. No synthetic local success path exists.
 */
export async function callMcpTool(options: CallMcpToolOptions): Promise<McpToolCallResult> {
  const started = Date.now()
  const runtime = options.runtime ?? {}
  const timeoutMs = options.timeoutMs ?? MCP_CONNECT_TIMEOUT_MS
  const fetchFn = createMcpFetch(runtime)
  const endpoint = buildEndpointUrl(options.endpointUrl, options.queryParam)
  const requestInit = options.headers ? { headers: options.headers } : undefined
  const transport =
    options.transport === 'sse'
      ? new SSEClientTransport(endpoint, {
          fetch: fetchFn,
          ...(requestInit ? { requestInit } : {}),
          redirectPolicy: 'same-origin',
        })
      : new StreamableHTTPClientTransport(endpoint, {
          fetch: fetchFn,
          ...(requestInit ? { requestInit } : {}),
          redirectPolicy: 'same-origin',
        })
  const client = new Client({ name: 'agentstudio', version: '1.0.0' }, { capabilities: {} })
  try {
    await client.connect(transport, { timeout: timeoutMs })
    const result = await client.callTool(
      { name: options.toolName, arguments: options.arguments },
      undefined,
      { timeout: timeoutMs },
    )
    const record =
      typeof result === 'object' && result !== null ? (result as Record<string, unknown>) : {}
    let content: string
    if (record.structuredContent !== undefined) {
      try {
        content = JSON.stringify(record.structuredContent)
      } catch {
        content = String(record.structuredContent)
      }
    } else if (Array.isArray(record.content)) {
      content = record.content
        .map((part) => {
          if (typeof part !== 'object' || part === null) return String(part)
          const item = part as Record<string, unknown>
          if (typeof item.text === 'string') return item.text
          try {
            return JSON.stringify(item)
          } catch {
            return `[${String(item.type ?? 'content')}]`
          }
        })
        .join('\n')
    } else {
      content = JSON.stringify(result)
    }
    return {
      content,
      isError: record.isError === true,
      durationMs: Math.max(0, Math.round(Date.now() - started)),
    }
  } catch (err) {
    throw classifyMcpError(err)
  } finally {
    await client.close().catch(() => undefined)
  }
}

export type { SafeRequestOptions }
