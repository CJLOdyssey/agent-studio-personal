import { createHash, randomUUID } from 'node:crypto'
import {
  SANDBOX_OUTPUT_MAX_BYTES,
  sandboxRunRequestSchema,
  type SandboxRunRequest,
  type SandboxRunResult,
} from '@agentstudio/contracts'
import {
  OutboundRequestError,
  OutboundUrlError,
  safeHttpRequest,
  validateOutboundUrl,
  type DnsLookupFn,
  type OutboundHttpMethod,
  type SafeHttpResponse,
  type SafeRequestOptions,
} from '@agentstudio/platform'
import type { ToolDefinition } from '../resources/integration_resources.js'
import { AppError } from '../errors.js'
import { validateToolArguments } from './json_schema.js'
import { ToolRunnerClientError, type SandboxExecutionClient } from './tool_runner_client.js'

export const TOOL_EXECUTION_TIMEOUT_MS = 30_000
export const TOOL_CONNECT_TIMEOUT_MS = 10_000
export const TOOL_RESPONSE_MAX_BYTES = 2 * 1024 * 1024
export const TOOL_RESULT_DEFAULT_MAX_BYTES = 32 * 1024
export const TOOL_SUMMARY_MAX_CHARS = 500
export const TAVILY_SEARCH_URL = 'https://api.tavily.com/search'

export type ToolHttpTransport = (
  url: string,
  options: SafeRequestOptions,
) => Promise<SafeHttpResponse>

export interface ToolRuntimeOptions {
  transport?: ToolHttpTransport
  dnsLookup?: DnsLookupFn
  timeoutMs?: number
  resultMaxBytes?: number
  sandboxRunner?: SandboxExecutionClient
}

export interface ToolCredentialConfig {
  type: 'none' | 'api_key' | 'bearer'
  location: 'header' | 'query' | null
  key_name: string | null
}

export interface ToolInvocationInput {
  toolKind: 'builtin' | 'sandbox' | 'http_api' | 'custom'
  builtinAdapter: string | null
  baseUrl: string | null
  definition: ToolDefinition
  arguments: Record<string, unknown>
  auth: ToolCredentialConfig
  credential: string | null
  runtime?: ToolRuntimeOptions
  /** Correlation ID used for sandbox run audit/logging; callers pass the tool call ID. */
  taskId?: string
}

export interface ToolExecutionOutcome {
  ok: boolean
  content: string
  summary: string
  truncated: boolean
  resultBytes: number
  durationMs: number
  errorCode: string | null
  exitCode?: number | null
}

export interface BuiltToolRequest {
  method: OutboundHttpMethod
  url: string
  headers: Record<string, string>
  body?: string
}

export class ToolExecutionError extends Error {
  constructor(
    readonly code: string,
    readonly safeSummary: string,
  ) {
    super(safeSummary)
    this.name = 'ToolExecutionError'
  }
}

const BLOCKED_AUTH_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'cookie',
  'set-cookie',
  'proxy-authorization',
])

function validationIssue(field: string, reason: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [{ field, reason, message }])
}

export function truncateUtf8Bytes(
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return { text, truncated: false }
  let bytes = 0
  let output = ''
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8')
    if (bytes + size > maxBytes) break
    bytes += size
    output += char
  }
  return { text: output, truncated: true }
}

export function normalizeSummary(text: string, maxChars = TOOL_SUMMARY_MAX_CHARS): string {
  const collapsed = text.replace(/\s+/g, ' ').trim()
  if (collapsed.length === 0) return ''
  return Array.from(collapsed).slice(0, maxChars).join('')
}

function scrubSecret(text: string, secret: string | null): string {
  if (!secret || secret.length === 0) return text
  return text.split(secret).join('***')
}

function pathSegmentsUnsafe(path: string): boolean {
  if (!path.startsWith('/')) return true
  if (path.includes('?') || path.includes('#') || path.includes('\\')) return true
  if (path.startsWith('//')) return true
  return path.split('/').some((segment) => segment === '..' || segment === '.')
}

function encodeQueryValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

function applyAuth(
  request: BuiltToolRequest,
  auth: ToolCredentialConfig,
  credential: string | null,
): BuiltToolRequest {
  if (auth.type === 'none') return request
  if (!credential) {
    throw validationIssue('auth.value', 'credential_required', '请先配置工具凭据')
  }
  if (auth.type === 'bearer') {
    return { ...request, headers: { ...request.headers, Authorization: `Bearer ${credential}` } }
  }
  const keyName = auth.key_name ?? ''
  if (keyName.length === 0) {
    throw validationIssue('auth.key_name', 'invalid_key_name', '鉴权参数名不能为空')
  }
  if (auth.location === 'query') {
    const url = new URL(request.url)
    url.searchParams.set(keyName, credential)
    return { ...request, url: url.toString() }
  }
  if (BLOCKED_AUTH_HEADERS.has(keyName.toLowerCase())) {
    throw validationIssue('auth.key_name', 'reserved_header', '鉴权 Header 名称不允许覆盖系统头')
  }
  return { ...request, headers: { ...request.headers, [keyName]: credential } }
}

/**
 * Builds a pinned HTTP request for custom/OpenAPI tools. Arguments can only affect declared
 * path placeholders, query parameters and JSON body — never the host, method or auth header.
 */
export function buildHttpToolRequest(input: {
  toolKind: 'http_api' | 'custom'
  baseUrl: string
  definition: ToolDefinition
  arguments: Record<string, unknown>
  auth: ToolCredentialConfig
  credential: string | null
}): BuiltToolRequest {
  const { definition } = input
  const method = definition.method
  const path = definition.path
  if (!method) throw validationIssue('tool_name', 'method_required', '工具未声明请求方法')
  if (!path || pathSegmentsUnsafe(path)) {
    throw validationIssue('tool_name', 'invalid_path', '工具路径不合法')
  }
  let base: URL
  try {
    base = new URL(input.baseUrl)
  } catch {
    throw validationIssue('base_url', 'invalid_url', '工具 Base URL 不合法')
  }
  const rest: Record<string, unknown> = { ...input.arguments }
  const replacedPath = path.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
    if (!(name in rest)) {
      throw validationIssue(`arguments.${name}`, 'required', `缺少路径参数 ${name}`)
    }
    const value = rest[name]
    delete rest[name]
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      throw validationIssue(`arguments.${name}`, 'invalid_type', `路径参数 ${name} 须为标量`)
    }
    return encodeURIComponent(String(value))
  })
  if (/[{}]/.test(replacedPath) || pathSegmentsUnsafe(replacedPath)) {
    throw validationIssue('tool_name', 'invalid_path', '工具路径包含无法解析的占位符')
  }
  const basePath = base.pathname.replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(`${basePath}${replacedPath}`, base.origin)
  } catch {
    throw validationIssue('tool_name', 'invalid_path', '工具路径无法解析')
  }
  if (url.origin !== base.origin) {
    throw validationIssue('tool_name', 'invalid_path', '工具路径不能跳转到其他域名')
  }

  let body: string | undefined
  if (input.toolKind === 'http_api') {
    if ('body' in rest) {
      body = JSON.stringify(rest.body)
      delete rest.body
    }
  } else if (method !== 'GET' && method !== 'HEAD') {
    if (Object.keys(rest).length > 0) body = JSON.stringify(rest)
    for (const key of Object.keys(rest)) delete rest[key]
  }
  for (const [key, value] of Object.entries(rest)) {
    if (value === undefined) continue
    url.searchParams.append(key, encodeQueryValue(value))
  }
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  return applyAuth(
    { method, url: url.toString(), headers, ...(body === undefined ? {} : { body }) },
    input.auth,
    input.credential,
  )
}

function buildTavilyRequest(
  definition: ToolDefinition,
  args: Record<string, unknown>,
  credential: string | null,
): BuiltToolRequest {
  if (definition.name !== 'web_search') {
    throw validationIssue('tool_name', 'unsupported', '内置工具仅支持 web_search')
  }
  const parsed = args as { query: string; max_results?: number }
  const payload: Record<string, unknown> = {
    query: parsed.query,
    max_results: parsed.max_results ?? 5,
    search_depth: 'basic',
  }
  return {
    method: 'POST',
    url: TAVILY_SEARCH_URL,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${credential ?? ''}`,
    },
    body: JSON.stringify(payload),
  }
}

function mapOutboundError(err: unknown): never {
  if (err instanceof OutboundUrlError) {
    throw validationIssue('url', err.reason, err.message)
  }
  if (err instanceof OutboundRequestError) {
    if (err.code === 'REDIRECT') {
      throw validationIssue('url', 'redirect_blocked', '出站重定向被安全策略拒绝')
    }
    if (err.code === 'TIMEOUT') {
      throw new ToolExecutionError('TOOL_TIMEOUT', '工具调用超时（30 秒）')
    }
    if (err.code === 'RESPONSE_TOO_LARGE') {
      throw new ToolExecutionError('TOOL_RESPONSE_TOO_LARGE', '外部服务响应超过 2 MB 上限')
    }
    if (err.code === 'ABORTED') {
      throw new ToolExecutionError('TOOL_CANCELED', '工具调用已取消')
    }
    throw new ToolExecutionError('TOOL_NETWORK_ERROR', '无法连接外部服务或 TLS 校验失败')
  }
  throw err
}

async function requestWithTimeout(
  transport: ToolHttpTransport,
  url: string,
  options: SafeRequestOptions,
  timeoutMs: number,
): Promise<SafeHttpResponse> {
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new ToolExecutionError('TOOL_TIMEOUT', '工具调用超时（30 秒）'))
        controller.abort()
      }, timeoutMs)
    })
    return await Promise.race([
      transport(url, { ...options, timeoutMs, signal: controller.signal }),
      timeout,
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function summarizeHttpBody(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length === 0) return '外部服务返回空响应'
  return normalizeSummary(trimmed)
}

function parseTavilyResponse(
  response: SafeHttpResponse,
  scrub: (value: string) => string,
  maxResults: number,
): { content: string; summary: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(response.body.toString('utf8'))
  } catch {
    throw new ToolExecutionError('TOOL_INVALID_RESPONSE', '搜索服务返回了无法解析的响应')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ToolExecutionError('TOOL_INVALID_RESPONSE', '搜索服务响应格式不正确')
  }
  const rawResults = (parsed as { results?: unknown }).results
  if (!Array.isArray(rawResults)) {
    throw new ToolExecutionError('TOOL_INVALID_RESPONSE', '搜索服务响应缺少结果列表')
  }
  const results = rawResults.slice(0, maxResults).map((item) => {
    if (typeof item !== 'object' || item === null) return { title: '', url: '', content: '' }
    const record = item as Record<string, unknown>
    return {
      title: scrub(typeof record.title === 'string' ? record.title : ''),
      url: scrub(typeof record.url === 'string' ? record.url : ''),
      content: scrub(typeof record.content === 'string' ? record.content : ''),
    }
  })
  const content = scrub(JSON.stringify({ results }))
  const titles = results
    .map((item) => item.title)
    .filter((title) => title.length > 0)
    .slice(0, 5)
  const summary = normalizeSummary(
    `网页搜索返回 ${results.length} 条结果${titles.length > 0 ? `：${titles.join('；')}` : ''}`,
  )
  return { content, summary }
}

function sandboxRequestForInvocation(input: ToolInvocationInput): SandboxRunRequest {
  const taskId = input.taskId && /^[0-9a-f-]{36}$/i.test(input.taskId) ? input.taskId : randomUUID()
  const parsed = sandboxRunRequestSchema.safeParse({
    task_id: taskId,
    language: input.arguments.language,
    code: input.arguments.code,
  })
  if (!parsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      '沙箱工具参数不符合要求',
      parsed.error.issues.map((issue) => ({
        field: `arguments.${issue.path.join('.')}`,
        reason: 'schema_validation_failed',
        message: issue.message,
      })),
    )
  }
  return parsed.data
}

export function fitSandboxResult(
  result: SandboxRunResult,
  maxBytes: number,
): { content: string; truncated: boolean } {
  const runnerTruncated =
    Buffer.byteLength(result.stdout, 'utf8') >= SANDBOX_OUTPUT_MAX_BYTES ||
    Buffer.byteLength(result.stderr, 'utf8') >= SANDBOX_OUTPUT_MAX_BYTES
  const render = (limit: number | null, capped: boolean) => {
    const stdout =
      limit === null
        ? { text: result.stdout, truncated: false }
        : truncateUtf8Bytes(result.stdout, limit)
    const stderr =
      limit === null
        ? { text: result.stderr, truncated: false }
        : truncateUtf8Bytes(result.stderr, limit)
    const truncated = stdout.truncated || stderr.truncated || capped
    return {
      content: JSON.stringify({
        exit_code: result.exit_code,
        stdout: stdout.text,
        stderr: stderr.text,
        timed_out: result.timed_out,
        ...(truncated ? { truncated: true } : {}),
      }),
      truncated,
    }
  }
  const full = render(null, runnerTruncated)
  if (Buffer.byteLength(full.content, 'utf8') <= maxBytes) return full
  let low = 0
  let high = Math.max(
    Buffer.byteLength(result.stdout, 'utf8'),
    Buffer.byteLength(result.stderr, 'utf8'),
  )
  let best = render(0, true)
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const candidate = render(mid, true)
    if (Buffer.byteLength(candidate.content, 'utf8') <= maxBytes) {
      best = candidate
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return { content: best.content, truncated: true }
}

async function executeSandboxTool(
  input: ToolInvocationInput,
  runtime: ToolRuntimeOptions,
  resultMaxBytes: number,
  started: number,
): Promise<ToolExecutionOutcome> {
  const runner = runtime.sandboxRunner
  if (!runner) {
    throw new ToolExecutionError('SANDBOX_FAILED', '沙箱运行时尚未就绪，请等待沙箱服务部署后重试')
  }
  const request = sandboxRequestForInvocation(input)
  let result: SandboxRunResult
  try {
    result = await runner.run(request)
  } catch (error) {
    if (error instanceof ToolRunnerClientError) {
      if (error.code === 'SANDBOX_TIMEOUT') {
        throw new ToolExecutionError('SANDBOX_TIMEOUT', '代码运行超时（60 秒），已终止')
      }
      throw new ToolExecutionError('SANDBOX_FAILED', error.message)
    }
    throw new ToolExecutionError('SANDBOX_FAILED', '沙箱执行失败，请稍后重试')
  }
  if (result.timed_out) {
    throw new ToolExecutionError('SANDBOX_TIMEOUT', '代码运行超时（60 秒），已终止')
  }
  const fitted = fitSandboxResult(result, resultMaxBytes)
  const durationMs = Math.max(0, Math.round(performance.now() - started))
  const stdoutBytes = Buffer.byteLength(result.stdout, 'utf8')
  const stderrBytes = Buffer.byteLength(result.stderr, 'utf8')
  const preview = normalizeSummary(
    `代码执行完成（退出码 ${result.exit_code}；标准输出 ${stdoutBytes} 字节；标准错误 ${stderrBytes} 字节${fitted.truncated ? '；输出已截断' : ''}）`,
  )
  return {
    ok: true,
    content: fitted.content,
    summary: preview,
    truncated: fitted.truncated,
    resultBytes: Buffer.byteLength(fitted.content, 'utf8'),
    durationMs,
    errorCode: null,
    exitCode: result.exit_code,
  }
}

/**
 * Executes a real tool call through the unified SSRF-guarded outbound transport. External
 * failures are mapped to sanitized error codes; no synthetic success path exists.
 */
export async function executeTool(input: ToolInvocationInput): Promise<ToolExecutionOutcome> {
  const started = performance.now()
  const runtime = input.runtime ?? {}
  const timeoutMs = runtime.timeoutMs ?? TOOL_EXECUTION_TIMEOUT_MS
  const resultMaxBytes = Math.min(
    runtime.resultMaxBytes ?? TOOL_RESULT_DEFAULT_MAX_BYTES,
    TOOL_RESULT_DEFAULT_MAX_BYTES,
  )
  const transport = runtime.transport ?? safeHttpRequest
  const scrub = (value: string): string => scrubSecret(value, input.credential)

  const issues = validateToolArguments(input.definition.parameters_schema, input.arguments)
  if (issues.length > 0) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      '工具参数不符合定义',
      issues.map((issue) => ({
        field: `arguments.${issue.path}`,
        reason: 'schema_validation_failed',
        message: issue.message,
      })),
    )
  }

  if (input.toolKind === 'sandbox') {
    return executeSandboxTool(input, runtime, resultMaxBytes, started)
  }

  let request: BuiltToolRequest
  if (input.toolKind === 'builtin') {
    if (input.builtinAdapter !== 'web_search') {
      throw validationIssue('tool_kind', 'unsupported_adapter', '不支持的内置工具适配器')
    }
    if (!input.credential) {
      throw validationIssue('auth.value', 'credential_required', '请先配置内置工具 API Key')
    }
    request = buildTavilyRequest(input.definition, input.arguments, input.credential)
  } else if (input.toolKind === 'http_api' || input.toolKind === 'custom') {
    if (!input.baseUrl) {
      throw validationIssue('base_url', 'required', '请先配置 HTTPS Base URL')
    }
    request = buildHttpToolRequest({
      toolKind: input.toolKind,
      baseUrl: input.baseUrl,
      definition: input.definition,
      arguments: input.arguments,
      auth: input.auth,
      credential: input.credential,
    })
  } else {
    throw new ToolExecutionError('SANDBOX_FAILED', '沙箱运行时尚未就绪，请等待沙箱服务部署后重试')
  }

  // Validate both the configured base origin and the final request URL through the shared guard.
  if (input.baseUrl) {
    await validateOutboundUrl(input.baseUrl, { dnsLookup: runtime.dnsLookup }).catch(
      mapOutboundError,
    )
  }
  await validateOutboundUrl(request.url, {
    dnsLookup: runtime.dnsLookup,
    allowQuery: true,
  }).catch(mapOutboundError)

  let response: SafeHttpResponse
  try {
    response = await requestWithTimeout(
      transport,
      request.url,
      {
        method: request.method,
        headers: request.headers,
        ...(request.body === undefined ? {} : { body: request.body }),
        timeoutMs,
        connectTimeoutMs: TOOL_CONNECT_TIMEOUT_MS,
        maxBytes: TOOL_RESPONSE_MAX_BYTES,
        allowQuery: true,
        dnsLookup: runtime.dnsLookup,
      },
      timeoutMs,
    )
  } catch (err) {
    if (err instanceof ToolExecutionError || err instanceof AppError) throw err
    mapOutboundError(err)
  }

  if (response.body.byteLength > TOOL_RESPONSE_MAX_BYTES) {
    throw new ToolExecutionError('TOOL_RESPONSE_TOO_LARGE', '外部服务响应超过 2 MB 上限')
  }
  if (response.status === 401 || response.status === 403) {
    throw new ToolExecutionError('TOOL_AUTH_FAILED', '外部服务鉴权失败，请检查工具凭据')
  }
  if (response.status === 429) {
    throw new ToolExecutionError('TOOL_RATE_LIMITED', '外部服务触发限流，请稍后重试')
  }
  if (response.status < 200 || response.status >= 300) {
    throw new ToolExecutionError('TOOL_HTTP_ERROR', `外部服务返回 HTTP ${response.status}`)
  }

  let rawContent: string
  let summary: string
  if (input.toolKind === 'builtin') {
    const maxResults =
      typeof input.arguments.max_results === 'number' ? input.arguments.max_results : 5
    const parsed = parseTavilyResponse(response, scrub, maxResults)
    rawContent = parsed.content
    summary = parsed.summary
  } else {
    rawContent = scrub(response.body.toString('utf8'))
    summary = summarizeHttpBody(rawContent)
  }
  const { text: content, truncated } = truncateUtf8Bytes(rawContent, resultMaxBytes)
  const durationMs = Math.max(0, Math.round(performance.now() - started))
  return {
    ok: true,
    content,
    summary: summary.length > 0 ? summary : summarizeHttpBody(content),
    truncated,
    resultBytes: Buffer.byteLength(content, 'utf8'),
    durationMs,
    errorCode: null,
  }
}

export function hashToolArguments(args: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(args ?? {}), 'utf8')
    .digest('hex')
}
