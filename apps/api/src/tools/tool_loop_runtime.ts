import { randomBytes, randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import {
  IntegrationCredentialCipher,
  VaultTransitKms,
  keyHint,
  type AppConfig,
  type StoredCredential,
  type TransitKms,
} from '@agentstudio/platform'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import type { ChatToolDefinition } from '../models/provider_adapter.js'
import {
  MCP_OAUTH_REFRESH_SKEW_MS,
  McpClientError,
  callMcpTool,
  type McpRuntimeOptions,
} from '../mcp/mcp_client.js'
import { refreshMcpOAuthTokens } from '../mcp/mcp_oauth.js'
import type { McpToolCacheEntry } from '../resources/integration_resources.js'
import { parseToolDefinitionList, type ToolDefinition } from './tool_records.js'
import {
  ToolExecutionError,
  executeTool,
  hashToolArguments,
  normalizeSummary,
  truncateUtf8Bytes,
  type ToolRuntimeOptions,
} from './tool_executor.js'
import { assertToolDefinitionLimits } from './tool_definition_limits.js'
import { validateToolArguments } from './json_schema.js'
import { ToolQuota, type ToolQuotaOptions, type ToolQuotaRedis } from './tool_quota.js'

export type ToolCallSource = 'builtin' | 'sandbox' | 'http_api' | 'custom' | 'mcp'
export type ToolRiskLevel = 'read_only' | 'side_effect'
export type ToolCallStatus =
  | 'pending'
  | 'approved'
  | 'denied'
  | 'expired'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'blocked'
  | 'canceled'
export type ToolConfirmationStatus = 'not_required' | 'approved' | 'denied' | 'expired'

export interface ToolCallSummary {
  id: string
  tool_name: string
  source: ToolCallSource
  risk_level: ToolRiskLevel
  status: ToolCallStatus
  confirmation_status: ToolConfirmationStatus
  arguments_summary: string | null
  result_summary: string | null
  truncated: boolean
  error_code: string | null
  duration_ms: number | null
  created_at: string
}

export interface ExposedTool {
  /** Public function name sent to the model (safe ASCII, unique per run). */
  name: string
  originalName: string
  source: ToolCallSource
  resourceId: string
  resourceName: string
  riskLevel: ToolRiskLevel
  description: string
  parametersSchema: Record<string, unknown>
  toolKind: 'builtin' | 'sandbox' | 'http_api' | 'custom' | null
  builtinAdapter: string | null
  baseUrl: string | null
  method: string | null
  path: string | null
  authType: 'none' | 'api_key' | 'bearer' | null
  authLocation: 'header' | 'query' | null
  authKeyName: string | null
  mcpTransport: 'streamable_http' | 'sse' | null
  mcpToolName: string | null
}

export interface ToolCatalog {
  tools: ExposedTool[]
  byName: Map<string, ExposedTool>
  definitions: ChatToolDefinition[]
}

export interface ToolLoopConfig extends Pick<
  AppConfig,
  | 'VAULT_ADDR'
  | 'VAULT_TOKEN'
  | 'KMS_KEY_ID'
  | 'TOOL_EXECUTION_ENABLED'
  | 'TOOL_RESULT_MAX_BYTES'
  | 'TOOL_CONFIRM_TTL_SECONDS'
  | 'TOOL_CALLS_PER_HOUR'
  | 'TOOL_MAX_CONCURRENCY'
  | 'APP_ORIGIN'
  | 'MCP_OAUTH_AUTHORIZE_URL'
  | 'MCP_OAUTH_TOKEN_URL'
> {}

export interface ToolLoopRuntimeOptions {
  confirmTtlMs?: number
  callsPerHour?: number
  maxConcurrency?: number
  mcpCallsPerMinute?: number
}

export interface ToolLoopRuntimeDeps {
  pool: Pool
  audit: AuditService
  config: ToolLoopConfig
  cipher?: IntegrationCredentialCipher
  kms?: TransitKms
  toolRuntime?: ToolRuntimeOptions
  mcpRuntime?: McpRuntimeOptions
  options?: ToolLoopRuntimeOptions
}

export interface ToolCallContext {
  requestId: string
  ip?: string
  userAgent?: string
}

export interface ToolCallScope {
  userId: string
  conversationId: string | null
  messageId: string | null
  agentId: string | null
  taskRunId?: string | null
}

export interface ToolExecutionOutcome {
  status: 'succeeded' | 'failed' | 'blocked'
  content: string
  summary: string
  truncated: boolean
  durationMs: number
  errorCode: string | null
  errorMessage: string | null
  resultBytes: number
}

interface ToolCredentialRow {
  ciphertext: Buffer | null
  iv: Buffer | null
  tag: Buffer | null
  dek_wrapped: string | null
  kms_key_id: string | null
  expires_at: Date | string | null
}

interface McpServerSnapshot {
  resourceName: string
  resourceStatus: string
  endpointUrl: string
  transport: 'streamable_http' | 'sse'
  authType: 'none' | 'api_key' | 'oauth2'
  authLocation: 'header' | 'query' | null
  authKeyName: string | null
  oauthClientId: string | null
  oauthScopes: string | null
  oauthAuthorizeUrl: string | null
  oauthTokenUrl: string | null
  oauthStatus: string
  connectionStatus: string
  toolsCache: McpToolCacheEntry[]
  toolsCachedAt: Date | string | null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SENSITIVE_KEY_RE =
  /pass(word|wd)?|secret|token|api[_-]?key|authorization|cookie|credential|private[_-]?key/i
const MAX_SUMMARY_CHARS = 500
const MAX_REDACTED_BYTES = 2048

function clampSummary(value: string | null | undefined, max = MAX_SUMMARY_CHARS): string | null {
  if (!value) return null
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (!normalized) return null
  return Array.from(normalized).slice(0, max).join('')
}

function maskSandboxCode(value: unknown, depth: number, maskCode: boolean): unknown {
  if (depth > 4) return '[truncated]'
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    return value.length > 160 ? `${value.slice(0, 160)}…` : value
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    return value.slice(0, 10).map((item) => maskSandboxCode(item, depth + 1, maskCode))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 30)) {
      if (SENSITIVE_KEY_RE.test(key)) {
        out[key] = '***'
      } else if (maskCode && key === 'code' && typeof item === 'string') {
        out[key] = `[代码已隐藏，共 ${Buffer.byteLength(item, 'utf8')} 字节]`
      } else {
        out[key] = maskSandboxCode(item, depth + 1, maskCode)
      }
    }
    return out
  }
  return '[unserializable]'
}

export function summarizeToolArguments(
  args: Record<string, unknown>,
  options: { maskCode?: boolean } = {},
): string {
  const redacted = maskSandboxCode(args, 0, options.maskCode === true)
  let text: string
  try {
    text = JSON.stringify(redacted)
  } catch {
    text = '{}'
  }
  return Array.from(text).slice(0, MAX_SUMMARY_CHARS).join('')
}

export function redactToolArgumentsForStorage(
  args: Record<string, unknown>,
  summary: string,
  options: { maskCode?: boolean } = {},
): Record<string, unknown> {
  const redacted = maskSandboxCode(args, 0, options.maskCode === true)
  if (typeof redacted === 'object' && redacted !== null && !Array.isArray(redacted)) {
    try {
      const serialized = JSON.stringify(redacted)
      if (Buffer.byteLength(serialized, 'utf8') <= MAX_REDACTED_BYTES) {
        return redacted as Record<string, unknown>
      }
    } catch {
      // fall through to text summary
    }
  }
  return { summary: summary.slice(0, 400) }
}

function sanitizeFunctionName(raw: string, prefix = ''): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+|_+$/g, '')
  const candidate = `${prefix}${cleaned || 'tool'}`
  return candidate.slice(0, 64)
}

function makeUniqueName(base: string, used: Set<string>): string {
  if (!used.has(base)) return base
  for (let index = 2; index < 1000; index += 1) {
    const suffix = `_${index}`
    const candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`
    if (!used.has(candidate)) return candidate
  }
  return `${base.slice(0, 55)}_${randomBytes(3).toString('hex')}`
}

function isToolCallSource(value: string): value is ToolCallSource {
  return (
    value === 'builtin' ||
    value === 'sandbox' ||
    value === 'http_api' ||
    value === 'custom' ||
    value === 'mcp'
  )
}

function credentialExpiresAtMs(row: ToolCredentialRow | undefined): number | null {
  if (!row?.expires_at) return null
  const ms = new Date(row.expires_at).getTime()
  return Number.isFinite(ms) ? ms : null
}

function toStoredCredential(row: ToolCredentialRow): StoredCredential | null {
  if (!row.ciphertext || !row.iv || !row.tag || !row.dek_wrapped || !row.kms_key_id) return null
  return {
    ciphertext: row.ciphertext,
    iv: row.iv,
    tag: row.tag,
    dekWrapped: row.dek_wrapped,
    kmsKeyId: row.kms_key_id,
  }
}

function expiresAtFromTokens(tokens: { expires_in?: number }): Date | null {
  if (
    typeof tokens.expires_in !== 'number' ||
    !Number.isFinite(tokens.expires_in) ||
    tokens.expires_in <= 0
  ) {
    return null
  }
  return new Date(Date.now() + Math.floor(tokens.expires_in) * 1000)
}

/**
 * Loads the exact exposed tool set for an agent run, runs real HTTP/MCP tool calls with
 * confirmation and quota enforcement, persists sanitized summaries, and owns confirmation
 * state across the SSE stream and POST /v1/tool-calls/{call_id}/confirm.
 */
export class ToolLoopRuntime {
  private readonly cipher: IntegrationCredentialCipher
  private readonly toolRuntime: ToolRuntimeOptions
  private readonly mcpRuntime: McpRuntimeOptions
  private readonly confirmTtlMs: number
  private readonly quota: ToolQuota

  constructor(private readonly deps: ToolLoopRuntimeDeps) {
    this.cipher =
      deps.cipher ?? new IntegrationCredentialCipher(deps.kms ?? new VaultTransitKms(deps.config))
    this.toolRuntime = {
      ...deps.toolRuntime,
      resultMaxBytes: Math.min(
        deps.toolRuntime?.resultMaxBytes ?? deps.config.TOOL_RESULT_MAX_BYTES,
        deps.config.TOOL_RESULT_MAX_BYTES,
      ),
    }
    this.mcpRuntime = deps.mcpRuntime ?? {}
    this.confirmTtlMs =
      deps.options?.confirmTtlMs ?? Math.max(1000, deps.config.TOOL_CONFIRM_TTL_SECONDS * 1000)
    const quotaOptions: ToolQuotaOptions = {
      callsPerHour: deps.options?.callsPerHour ?? deps.config.TOOL_CALLS_PER_HOUR,
      maxConcurrency: deps.options?.maxConcurrency ?? deps.config.TOOL_MAX_CONCURRENCY,
      ...(deps.options?.mcpCallsPerMinute !== undefined
        ? { mcpCallsPerMinute: deps.options.mcpCallsPerMinute }
        : {}),
    }
    const redis = this.mcpRuntime.redis as unknown as ToolQuotaRedis | undefined
    this.quota = new ToolQuota(
      redis && typeof redis.eval === 'function' ? redis : undefined,
      quotaOptions,
    )
  }

  get confirmationTtlSeconds(): number {
    return Math.ceil(this.confirmTtlMs / 1000)
  }

  async loadCatalog(
    userId: string,
    toolIds: readonly string[],
    mcpIds: readonly string[],
  ): Promise<ToolCatalog> {
    const wantedTools = [...new Set(toolIds.filter((id) => UUID_RE.test(id)))].slice(0, 20)
    const wantedMcps = [...new Set(mcpIds.filter((id) => UUID_RE.test(id)))].slice(0, 10)
    const tools: ExposedTool[] = []
    const usedNames = new Set<string>()
    if (wantedTools.length > 0 || wantedMcps.length > 0) {
      await this.withUserContext(userId, async (client) => {
        if (wantedTools.length > 0) {
          const res = await client.query<{
            id: string
            name: string
            status: string
            kind: string
            builtin_adapter: string | null
            base_url: string | null
            auth_type: string
            auth_location: string | null
            auth_key_name: string | null
            tool_definitions: unknown
          }>(
            `SELECT r.id, r.name, r.status::text AS status, t.kind::text AS kind,
                    t.builtin_adapter, t.base_url, t.auth_type::text AS auth_type,
                    t.auth_location::text AS auth_location, t.auth_key_name, t.tool_definitions
               FROM resources r
               JOIN tools t ON t.resource_id = r.id
              WHERE r.user_id = $1 AND r.id = ANY($2::uuid[]) AND r.type = 'tool'
                AND r.status = 'enabled'`,
            [userId, wantedTools],
          )
          const byId = new Map(res.rows.map((row) => [row.id, row]))
          for (const id of wantedTools) {
            const row = byId.get(id)
            if (!row) continue
            const definitions = parseToolDefinitionList(row.tool_definitions)
            for (const def of definitions) {
              if (!def || typeof def.name !== 'string' || !def.name.trim()) continue
              const risk: ToolRiskLevel =
                def.risk_level === 'side_effect' ? 'side_effect' : 'read_only'
              const name = makeUniqueName(sanitizeFunctionName(def.name), usedNames)
              usedNames.add(name)
              tools.push({
                name,
                originalName: def.name,
                source: row.kind as ToolCallSource,
                resourceId: row.id,
                resourceName: row.name,
                riskLevel: risk,
                description: (def.description || '').slice(0, 1000),
                parametersSchema: def.parameters_schema ?? { type: 'object', properties: {} },
                toolKind: row.kind as ExposedTool['toolKind'],
                builtinAdapter: row.builtin_adapter,
                baseUrl: row.base_url,
                method: typeof def.method === 'string' ? def.method : null,
                path: typeof def.path === 'string' ? def.path : null,
                authType: row.auth_type as ExposedTool['authType'],
                authLocation: row.auth_location as ExposedTool['authLocation'],
                authKeyName: row.auth_key_name,
                mcpTransport: null,
                mcpToolName: null,
              })
            }
          }
        }
        if (wantedMcps.length > 0) {
          const res = await client.query<{
            id: string
            name: string
            status: string
            transport: string
            tools_cache: unknown
          }>(
            `SELECT r.id, r.name, r.status::text AS status, m.transport::text AS transport,
                    m.tools_cache
               FROM resources r
               JOIN mcp_servers m ON m.resource_id = r.id
              WHERE r.user_id = $1 AND r.id = ANY($2::uuid[]) AND r.type = 'mcp'
                AND r.status = 'enabled'
                AND m.connection_status = 'connected'
                AND m.tools_cached_at IS NOT NULL
                AND m.tools_cached_at > now() - interval '1 hour'`,
            [userId, wantedMcps],
          )
          const byId = new Map(res.rows.map((row) => [row.id, row]))
          for (const id of wantedMcps) {
            const row = byId.get(id)
            if (!row) continue
            const cache = Array.isArray(row.tools_cache)
              ? (row.tools_cache as McpToolCacheEntry[])
              : []
            for (const entry of cache) {
              if (!entry || entry.enabled !== true || typeof entry.name !== 'string') continue
              if (!entry.name.trim()) continue
              const name = makeUniqueName(sanitizeFunctionName(entry.name, 'mcp_'), usedNames)
              usedNames.add(name)
              tools.push({
                name,
                originalName: entry.name,
                source: 'mcp',
                resourceId: row.id,
                resourceName: row.name,
                riskLevel: 'side_effect',
                description: (entry.description || '').slice(0, 1000),
                parametersSchema:
                  entry.input_schema && typeof entry.input_schema === 'object'
                    ? entry.input_schema
                    : { type: 'object', properties: {} },
                toolKind: null,
                builtinAdapter: null,
                baseUrl: null,
                method: null,
                path: null,
                authType: null,
                authLocation: null,
                authKeyName: null,
                mcpTransport: row.transport === 'sse' ? 'sse' : 'streamable_http',
                mcpToolName: entry.name,
              })
            }
          }
        }
      })
    }
    const definitions: ChatToolDefinition[] = tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description || tool.originalName,
        parameters: tool.parametersSchema,
      },
    }))
    if (definitions.length > 0) assertToolDefinitionLimits(definitions)
    return { tools, byName: new Map(tools.map((tool) => [tool.name, tool])), definitions }
  }

  assertModelSupportsTools(catalog: ToolCatalog, capabilities: Record<string, unknown>): void {
    if (catalog.tools.length > 0 && capabilities.supports_tools !== true) {
      throw new AppError(
        400,
        'MODEL_TOOL_UNSUPPORTED',
        '当前模型不支持工具调用，请更换支持工具调用的模型或移除绑定的工具与 MCP。',
      )
    }
  }

  async createPendingCall(
    scope: ToolCallScope,
    tool: {
      source: ToolCallSource
      resourceId: string
      mcpResourceId: string | null
      toolName: string
      riskLevel: ToolRiskLevel
    },
    args: Record<string, unknown>,
  ): Promise<{ callId: string; createdAt: string; expiresAt: string; argumentsSummary: string }> {
    const callId = randomUUID()
    const maskCode = tool.source === 'sandbox'
    const summary = summarizeToolArguments(args, { maskCode })
    const redacted = redactToolArgumentsForStorage(args, summary, { maskCode })
    const hash = hashToolArguments(args)
    const createdAt = await this.withUserContext(scope.userId, async (client) => {
      const res = await client.query<{ created_at: Date | string }>(
        `INSERT INTO tool_calls
           (id, user_id, conversation_id, message_id, agent_id, task_run_id, source,
            tool_resource_id, mcp_resource_id, tool_name, risk_level, status, confirmation_status,
            arguments_redacted, arguments_hash)
         VALUES ($1, $2, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::tool_call_source,
                 $8::uuid, $9::uuid, $10, $11::tool_risk_level, 'pending', 'not_required',
                 $12::jsonb, $13)
         RETURNING created_at`,
        [
          callId,
          scope.userId,
          scope.conversationId,
          scope.messageId,
          scope.agentId,
          scope.taskRunId ?? null,
          tool.source,
          tool.resourceId,
          tool.mcpResourceId,
          tool.toolName.slice(0, 100),
          tool.riskLevel,
          JSON.stringify(redacted),
          hash,
        ],
      )
      return new Date(res.rows[0]!.created_at).toISOString()
    })
    const expiresAt = new Date(Date.now() + this.confirmTtlMs).toISOString()
    if (this.mcpRuntime.redis) {
      await this.mcpRuntime.redis
        .set(
          `tool_confirm:${callId}`,
          JSON.stringify({ callId, status: 'pending', createdAt, expiresAt }),
          'EX',
          Math.max(1, Math.ceil(this.confirmTtlMs / 1000)),
        )
        .catch(() => undefined)
    }
    return { callId, createdAt, expiresAt, argumentsSummary: summary }
  }

  async loadExposedToolFresh(
    userId: string,
    entry: ExposedTool,
  ): Promise<{ tool: ExposedTool; credential: string | null; mcp?: McpServerSnapshot }> {
    return this.withUserContext(userId, async (client) => {
      if (entry.source === 'mcp') {
        const snapshot = await this.loadMcpSnapshot(client, userId, entry.resourceId)
        if (!snapshot) throw new AppError(404, 'TOOL_NOT_FOUND', '绑定的 MCP 服务不存在或已删除')
        if (snapshot.resourceStatus !== 'enabled') {
          throw new AppError(409, 'TOOL_DISABLED', 'MCP 服务已停用，无法执行工具调用')
        }
        if (snapshot.connectionStatus !== 'connected' || !snapshot.toolsCachedAt) {
          throw new AppError(409, 'TOOL_DISABLED', 'MCP 服务未连接，无法执行工具调用')
        }
        const cacheAge = Date.now() - new Date(snapshot.toolsCachedAt).getTime()
        if (cacheAge > 60 * 60 * 1000 || cacheAge < -60_000) {
          throw new AppError(409, 'TOOL_DISABLED', 'MCP 工具缓存已过期，请刷新工具后重试')
        }
        const cacheEntry = snapshot.toolsCache.find(
          (item) => item.name === entry.mcpToolName && item.enabled === true,
        )
        if (!cacheEntry) {
          throw new AppError(409, 'TOOL_DISABLED', 'MCP 工具未启用或已不存在，无法执行')
        }
        const freshTool: ExposedTool = {
          ...entry,
          resourceName: snapshot.resourceName,
          description: (cacheEntry.description || '').slice(0, 1000),
          parametersSchema:
            cacheEntry.input_schema && typeof cacheEntry.input_schema === 'object'
              ? cacheEntry.input_schema
              : { type: 'object', properties: {} },
          riskLevel: 'side_effect',
          mcpTransport: snapshot.transport,
          mcpToolName: cacheEntry.name,
        }
        return { tool: freshTool, credential: null, mcp: snapshot }
      }
      const res = await client.query<{
        name: string
        status: string
        kind: string
        builtin_adapter: string | null
        base_url: string | null
        auth_type: string
        auth_location: string | null
        auth_key_name: string | null
        tool_definitions: unknown
      }>(
        `SELECT r.name, r.status::text AS status, t.kind::text AS kind,
                t.builtin_adapter, t.base_url, t.auth_type::text AS auth_type,
                t.auth_location::text AS auth_location, t.auth_key_name, t.tool_definitions
           FROM resources r
           JOIN tools t ON t.resource_id = r.id
          WHERE r.id = $1 AND r.user_id = $2 AND r.type = 'tool'`,
        [entry.resourceId, userId],
      )
      const row = res.rows[0]
      if (!row) throw new AppError(404, 'TOOL_NOT_FOUND', '绑定的工具不存在或已删除')
      if (row.status !== 'enabled') {
        throw new AppError(409, 'TOOL_DISABLED', '工具已停用，无法执行工具调用')
      }
      const definitions = parseToolDefinitionList(row.tool_definitions)
      const definition = definitions.find((item) => item.name === entry.originalName)
      if (!definition) throw new AppError(404, 'TOOL_NOT_FOUND', '工具操作已不存在，请重新绑定')
      const freshTool: ExposedTool = {
        ...entry,
        resourceName: row.name,
        description: (definition.description || '').slice(0, 1000),
        parametersSchema: definition.parameters_schema ?? { type: 'object', properties: {} },
        riskLevel: definition.risk_level === 'side_effect' ? 'side_effect' : 'read_only',
        toolKind: row.kind as ExposedTool['toolKind'],
        builtinAdapter: row.builtin_adapter,
        baseUrl: row.base_url,
        method: typeof definition.method === 'string' ? definition.method : null,
        path: typeof definition.path === 'string' ? definition.path : null,
        authType: row.auth_type as ExposedTool['authType'],
        authLocation: row.auth_location as ExposedTool['authLocation'],
        authKeyName: row.auth_key_name,
      }
      let credential: string | null = null
      if (freshTool.authType !== 'none') {
        const credRow = await this.loadCredentialRow(
          client,
          userId,
          entry.resourceId,
          'tool_api_key',
        )
        if (!credRow) throw new AppError(502, 'TOOL_AUTH_FAILED', '工具凭据缺失，请重新保存凭据')
        try {
          credential = await this.decryptRow(entry.resourceId, 'tool_api_key', credRow)
        } catch {
          throw new AppError(502, 'TOOL_AUTH_FAILED', '工具凭据无法解密，请重新保存凭据')
        }
      }
      return { tool: freshTool, credential }
    })
  }

  get executionEnabled(): boolean {
    return this.deps.config.TOOL_EXECUTION_ENABLED
  }

  async recordRejectedCall(
    scope: ToolCallScope,
    entry: ExposedTool | null,
    rawToolName: string,
    args: Record<string, unknown> | null,
    code: string,
    message: string,
    status: 'failed' | 'blocked',
    context: ToolCallContext,
  ): Promise<{ callId: string; summary: ToolCallSummary }> {
    const callId = randomUUID()
    const safeArgs = args ?? {}
    const maskCode = entry?.source === 'sandbox'
    const summaryText = summarizeToolArguments(safeArgs, { maskCode })
    const redacted = redactToolArgumentsForStorage(safeArgs, summaryText, { maskCode })
    const hash = hashToolArguments(safeArgs)
    const toolName = (entry?.originalName ?? rawToolName ?? 'unknown').slice(0, 100) || 'unknown'
    const source = entry?.source ?? 'custom'
    const riskLevel = entry?.riskLevel ?? 'read_only'
    const row = await this.withUserContext(scope.userId, async (client) => {
      const res = await client.query<{
        id: string
        tool_name: string
        source: string
        risk_level: string
        status: string
        confirmation_status: string
        arguments_redacted: unknown
        result_summary: string | null
        result_bytes: number
        error_code: string | null
        duration_ms: number | null
        created_at: Date | string
      }>(
        `INSERT INTO tool_calls
           (id, user_id, conversation_id, message_id, agent_id, task_run_id, source,
            tool_resource_id, mcp_resource_id, tool_name, risk_level, status, confirmation_status,
            arguments_redacted, arguments_hash, result_summary, result_bytes, error_code,
            duration_ms, finished_at)
         VALUES ($1, $2, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::tool_call_source,
                 $8::uuid, $9::uuid, $10, $11::tool_risk_level, $12::tool_call_status,
                 'not_required', $13::jsonb, $14, $15, 0, $16, 0, now())
         RETURNING id, tool_name, source::text AS source, risk_level::text AS risk_level,
                   status::text AS status, confirmation_status::text AS confirmation_status,
                   arguments_redacted, result_summary, result_bytes, error_code, duration_ms,
                   created_at`,
        [
          callId,
          scope.userId,
          scope.conversationId,
          scope.messageId,
          scope.agentId,
          scope.taskRunId ?? null,
          source,
          entry && entry.source !== 'mcp' ? entry.resourceId : null,
          entry && entry.source === 'mcp' ? entry.resourceId : null,
          toolName,
          riskLevel,
          status,
          JSON.stringify(redacted),
          hash,
          clampSummary(message),
          code.slice(0, 40),
        ],
      )
      return res.rows[0]!
    })
    const base = entry
      ? await this.buildAuditBase(scope, entry, context, callId)
      : {
          userId: scope.userId,
          category: '工具与外部服务' as const,
          action: 'tool.call',
          result: 'blocked' as const,
          requestId: context.requestId,
          target: `unknown:${toolName}`.slice(0, 200),
          ...(context.ip ? { ip: context.ip } : {}),
          ...(context.userAgent ? { userAgent: context.userAgent } : {}),
          metadata: {},
        }
    await this.deps.audit
      .log({
        ...base,
        result: status === 'blocked' ? 'blocked' : 'failed',
        metadata: {
          call_id: callId,
          source,
          risk_level: riskLevel,
          status,
          duration_ms: 0,
          error_code: code.slice(0, 40),
          arguments_hash: hash,
          result_bytes: 0,
        },
      })
      .catch(() => undefined)
    return { callId, summary: this.mapSummaryRow(row) }
  }

  async executeCall(
    scope: ToolCallScope,
    entry: ExposedTool,
    args: Record<string, unknown>,
    callId: string,
    context: ToolCallContext,
  ): Promise<ToolExecutionOutcome> {
    const started = performance.now()
    const base = await this.buildAuditBase(scope, entry, context, callId)
    const blockedOutcome = async (
      code: string,
      message: string,
      status: 'blocked' | 'failed' = 'blocked',
    ): Promise<ToolExecutionOutcome> => {
      const durationMs = Math.round(performance.now() - started)
      await this.updateCallRow(scope.userId, callId, {
        status,
        errorCode: code,
        durationMs,
        resultSummary: null,
        resultBytes: 0,
      })
      await this.deps.audit
        .log({
          ...base,
          result: status === 'failed' ? 'failed' : 'blocked',
          metadata: this.auditMetadata(callId, entry, status, durationMs, code, 0, args),
        })
        .catch(() => undefined)
      return {
        status,
        content: '',
        summary: message,
        truncated: false,
        durationMs,
        errorCode: code,
        errorMessage: message,
        resultBytes: 0,
      }
    }

    if (!this.deps.config.TOOL_EXECUTION_ENABLED) {
      return blockedOutcome('TOOL_EXECUTION_DISABLED', '工具执行已被运维断路器关闭，请稍后重试')
    }

    let lease: Awaited<ReturnType<ToolQuota['acquire']>> | null = null
    try {
      try {
        lease = await this.quota.acquire(
          scope.userId,
          callId,
          entry.source === 'mcp' ? entry.resourceId : null,
        )
      } catch (err) {
        if (err instanceof AppError && err.code === 'TOOL_RATE_LIMITED') {
          return blockedOutcome('TOOL_RATE_LIMITED', '工具调用次数已达配额上限，请稍后重试')
        }
        throw err
      }
      const live = await this.loadExposedToolFresh(scope.userId, entry)
      const tool = live.tool
      const issues = validateToolArguments(tool.parametersSchema, args)
      if (issues.length > 0) {
        return blockedOutcome(
          'TOOL_ARGUMENT_INVALID',
          '工具参数不符合定义，未执行外部调用',
          'failed',
        )
      }
      let resultContent = ''
      let summary = ''
      let truncated = false
      let resultBytes = 0
      let durationMs = 0

      if (tool.source === 'mcp') {
        const snapshot = live.mcp
        if (!snapshot || !tool.mcpToolName)
          throw new AppError(409, 'TOOL_DISABLED', 'MCP 工具不可用')
        const auth = await this.resolveMcpAuth(scope, entry.resourceId, snapshot, context)
        try {
          const called = await callMcpTool({
            endpointUrl: snapshot.endpointUrl,
            transport: snapshot.transport,
            toolName: tool.mcpToolName,
            arguments: args,
            ...(auth.headers ? { headers: auth.headers } : {}),
            ...(auth.queryParam ? { queryParam: auth.queryParam } : {}),
            runtime: this.mcpRuntime,
            timeoutMs: 30_000,
          })
          const scrubbed = this.scrubSecrets(called.content, auth.secrets)
          if (called.isError) {
            throw new ToolExecutionError('MCP_TOOL_ERROR', 'MCP 工具执行返回错误')
          }
          const limited = truncateUtf8Bytes(scrubbed, this.toolRuntime.resultMaxBytes ?? 32_768)
          resultContent = limited.text
          truncated = limited.truncated
          resultBytes = Buffer.byteLength(limited.text, 'utf8')
          summary = normalizeSummary(limited.text)
          durationMs = called.durationMs
        } catch (err) {
          const mapped = this.mapExecutionError(err, 'MCP')
          return blockedOutcome(mapped.code, mapped.message, 'failed')
        }
      } else {
        const definition = this.toDefinition(tool)
        try {
          const outcome = await executeTool({
            toolKind: tool.toolKind ?? 'builtin',
            builtinAdapter: tool.builtinAdapter,
            baseUrl: tool.baseUrl,
            definition,
            arguments: args,
            auth: {
              type: tool.authType ?? 'none',
              location: tool.authLocation,
              key_name: tool.authKeyName,
            },
            credential: live.credential,
            runtime: this.toolRuntime,
            taskId: callId,
          })
          resultContent = outcome.content
          summary = outcome.summary
          truncated = outcome.truncated
          resultBytes = outcome.resultBytes
          durationMs = outcome.durationMs
        } catch (err) {
          const mapped = this.mapExecutionError(err, 'TOOL')
          return blockedOutcome(mapped.code, mapped.message, 'failed')
        }
      }

      const totalDuration = Math.max(0, Math.round(performance.now() - started))
      await this.updateCallRow(scope.userId, callId, {
        status: 'succeeded',
        resultSummary: clampSummary(summary),
        resultBytes,
        errorCode: null,
        durationMs: Math.max(durationMs, totalDuration),
      })
      await this.deps.audit
        .log({
          ...base,
          result: 'success',
          metadata: this.auditMetadata(
            callId,
            entry,
            'succeeded',
            Math.max(durationMs, totalDuration),
            null,
            resultBytes,
            args,
          ),
        })
        .catch(() => undefined)
      return {
        status: 'succeeded',
        content: resultContent,
        summary: clampSummary(summary) ?? '',
        truncated,
        durationMs: Math.max(durationMs, totalDuration),
        errorCode: null,
        errorMessage: null,
        resultBytes,
      }
    } catch (err) {
      const mapped = this.mapExecutionError(err, entry.source === 'mcp' ? 'MCP' : 'TOOL')
      return blockedOutcome(mapped.code, mapped.message, 'failed')
    } finally {
      await lease?.release()
    }
  }

  async waitForDecision(
    callId: string,
    userId: string,
    shouldStop: () => boolean,
  ): Promise<'approved' | 'denied' | 'expired' | 'canceled'> {
    const deadline = Date.now() + this.confirmTtlMs
    for (;;) {
      if (shouldStop()) {
        const canceled = await this.cancelPendingCalls(userId, [callId], 'TOOL_CANCELED')
        if (canceled > 0) return 'canceled'
      }
      const status = await this.readCallStatus(callId, userId)
      if (!status) return 'canceled'
      if (status === 'approved') return 'approved'
      if (status === 'denied') return 'denied'
      if (status === 'expired') return 'expired'
      if (status === 'canceled') return 'canceled'
      if (
        status === 'running' ||
        status === 'succeeded' ||
        status === 'failed' ||
        status === 'blocked'
      ) {
        return 'canceled'
      }
      if (Date.now() >= deadline) {
        const expired = await this.expirePendingCall(callId, userId)
        if (expired) return 'expired'
        const raced = await this.readCallStatus(callId, userId)
        if (raced === 'approved') return 'approved'
        if (raced === 'denied') return 'denied'
        if (raced === 'expired') return 'expired'
        return 'canceled'
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 75))
    }
  }

  async markCallStarted(callId: string, userId: string): Promise<boolean> {
    return this.withUserContext(userId, async (client) => {
      const res = await client.query(
        `UPDATE tool_calls SET status = 'running'
          WHERE id = $1 AND user_id = $2
            AND ((risk_level = 'read_only' AND status = 'pending')
              OR (risk_level = 'side_effect' AND status = 'approved'))`,
        [callId, userId],
      )
      return res.rowCount === 1
    })
  }

  async finalizeNonExecution(
    scope: ToolCallScope,
    entry: ExposedTool,
    args: Record<string, unknown>,
    callId: string,
    status: 'denied' | 'expired' | 'canceled',
    context: ToolCallContext,
  ): Promise<void> {
    const base = await this.buildAuditBase(scope, entry, context, callId)
    if (status === 'expired') {
      await this.expirePendingCall(callId, scope.userId)
    }
    if (status === 'canceled') {
      await this.withUserContext(scope.userId, async (client) => {
        await client.query(
          `UPDATE tool_calls
              SET status = 'canceled', result_summary = NULL, error_code = 'TOOL_CANCELED',
                  finished_at = now()
            WHERE id = $1 AND user_id = $2 AND status IN ('pending', 'approved')`,
          [callId, scope.userId],
        )
      })
    }
    if (status === 'denied') {
      await this.withUserContext(scope.userId, async (client) => {
        await client.query(
          `UPDATE tool_calls
              SET status = 'denied', confirmation_status = 'denied',
                  result_summary = '用户拒绝执行', error_code = NULL, finished_at = coalesce(finished_at, now())
            WHERE id = $1 AND user_id = $2 AND status IN ('denied','approved','pending')`,
          [callId, scope.userId],
        )
      })
    }
    await this.deleteConfirmKey(callId)
    await this.deps.audit
      .log({
        ...base,
        result: 'blocked',
        metadata: this.auditMetadata(callId, entry, status, 0, null, 0, args),
      })
      .catch(() => undefined)
  }

  async cancelPendingCalls(
    userId: string,
    callIds: readonly string[],
    reason: string,
  ): Promise<number> {
    const ids = callIds.filter((id) => UUID_RE.test(id))
    if (ids.length === 0) return 0
    const count = await this.withUserContext(userId, async (client) => {
      const res = await client.query(
        `UPDATE tool_calls
            SET status = 'canceled', error_code = $3, finished_at = now()
          WHERE user_id = $1 AND id = ANY($2::uuid[]) AND status IN ('pending', 'approved')`,
        [userId, ids, reason.slice(0, 40)],
      )
      let updated = res.rowCount ?? 0
      if (updated > 0) {
        await client.query(
          `UPDATE tool_calls SET result_summary = '用户停止或连接断开，未执行' WHERE user_id = $1 AND id = ANY($2::uuid[]) AND status = 'canceled' AND result_summary IS NULL`,
          [userId, ids],
        )
      } else {
        updated = 0
      }
      return updated
    })
    await Promise.all(ids.map((id) => this.deleteConfirmKey(id)))
    return count
  }

  async confirmToolCall(
    userId: string,
    callId: string,
    decision: 'approve' | 'deny',
  ): Promise<{ call_id: string; decision: 'approve' | 'deny'; status: 'approved' | 'denied' }> {
    if (!UUID_RE.test(callId)) {
      throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
        { field: 'call_id', reason: 'invalid_uuid' },
      ])
    }
    let response: {
      call_id: string
      decision: 'approve' | 'deny'
      status: 'approved' | 'denied'
    } | null = null
    let conflict: AppError | null = null
    await this.withUserContext(userId, async (client) => {
      const res = await client.query<{
        id: string
        status: string
        confirmation_status: string
        created_at: Date | string
      }>(
        `SELECT id, status::text AS status, confirmation_status::text AS confirmation_status, created_at
           FROM tool_calls WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [callId, userId],
      )
      const row = res.rows[0]
      if (!row) {
        conflict = new AppError(404, 'NOT_FOUND', '工具调用不存在')
        return
      }
      const wantedStatus = decision === 'approve' ? 'approved' : 'denied'
      if (row.confirmation_status === wantedStatus) {
        if (row.status === 'expired') {
          conflict = new AppError(409, 'TOOL_CONFIRM_EXPIRED', '确认已过期，工具调用不会执行')
          return
        }
        if (row.status === 'canceled') {
          conflict = new AppError(409, 'TOOL_CONFIRM_ALREADY_DECIDED', '该工具调用已取消，不会执行')
          return
        }
        response = { call_id: callId, decision, status: wantedStatus }
        return
      }
      if (row.confirmation_status === 'approved' || row.confirmation_status === 'denied') {
        conflict = new AppError(409, 'TOOL_CONFIRM_ALREADY_DECIDED', '该工具调用已有不同的确认决定')
        return
      }
      if (row.status === 'expired' || row.confirmation_status === 'expired') {
        conflict = new AppError(409, 'TOOL_CONFIRM_EXPIRED', '确认已过期，工具调用不会执行')
        return
      }
      if (row.status !== 'pending') {
        conflict = new AppError(409, 'TOOL_CONFIRM_ALREADY_DECIDED', '该工具调用已无法确认')
        return
      }
      const ageMs = Date.now() - new Date(row.created_at).getTime()
      if (ageMs >= this.confirmTtlMs) {
        await client.query(
          `UPDATE tool_calls
              SET status = 'expired', confirmation_status = 'expired',
                  error_code = 'TOOL_CONFIRM_TIMEOUT', result_summary = '确认已过期，未执行',
                  finished_at = now()
            WHERE id = $1 AND user_id = $2 AND status = 'pending'`,
          [callId, userId],
        )
        conflict = new AppError(409, 'TOOL_CONFIRM_EXPIRED', '确认已过期，工具调用不会执行')
        return
      }
      await client.query(
        `UPDATE tool_calls
            SET status = $3::tool_call_status,
                confirmation_status = $4::tool_confirmation_status,
                confirmed_at = now()
          WHERE id = $1 AND user_id = $2 AND status = 'pending'`,
        [callId, userId, wantedStatus, wantedStatus],
      )
      response = { call_id: callId, decision, status: wantedStatus }
    })
    if (conflict) {
      if ((conflict as AppError).code === 'TOOL_CONFIRM_EXPIRED') {
        await this.deleteConfirmKey(callId)
      }
      throw conflict
    }
    if (!response) throw new AppError(409, 'TOOL_CONFIRM_ALREADY_DECIDED', '该工具调用已无法确认')
    if (this.mcpRuntime.redis) {
      const remaining = Math.max(1, this.confirmationTtlSeconds)
      await this.mcpRuntime.redis
        .set(
          `tool_confirm:${callId}`,
          JSON.stringify({
            callId,
            decision,
            status: (response as { status: string }).status,
            decidedAt: new Date().toISOString(),
          }),
          'EX',
          remaining,
        )
        .catch(() => undefined)
    }
    return response
  }

  async getCallSummary(callId: string, userId: string): Promise<ToolCallSummary | null> {
    return this.withUserContext(userId, async (client) => {
      const res = await client.query<{
        id: string
        tool_name: string
        source: string
        risk_level: string
        status: string
        confirmation_status: string
        arguments_redacted: unknown
        result_summary: string | null
        result_bytes: number
        error_code: string | null
        duration_ms: number | null
        created_at: Date | string
      }>(
        `SELECT id, tool_name, source::text AS source, risk_level::text AS risk_level,
                status::text AS status, confirmation_status::text AS confirmation_status,
                arguments_redacted, result_summary, result_bytes, error_code, duration_ms, created_at
           FROM tool_calls WHERE id = $1 AND user_id = $2`,
        [callId, userId],
      )
      const row = res.rows[0]
      return row ? this.mapSummaryRow(row) : null
    })
  }

  private mapSummaryRow(row: {
    id: string
    tool_name: string
    source: string
    risk_level: string
    status: string
    confirmation_status: string
    arguments_redacted: unknown
    result_summary: string | null
    result_bytes: number
    error_code: string | null
    duration_ms: number | null
    created_at: Date | string
  }): ToolCallSummary {
    let argumentsSummary: string | null = null
    if (row.arguments_redacted && typeof row.arguments_redacted === 'object') {
      const record = row.arguments_redacted as Record<string, unknown>
      if (typeof record.summary === 'string') {
        argumentsSummary = record.summary.slice(0, 500)
      } else {
        try {
          argumentsSummary = clampSummary(JSON.stringify(record))
        } catch {
          argumentsSummary = null
        }
      }
    }
    return {
      id: row.id,
      tool_name: row.tool_name,
      source: isToolCallSource(row.source) ? row.source : 'custom',
      risk_level: row.risk_level === 'side_effect' ? 'side_effect' : 'read_only',
      status: row.status as ToolCallStatus,
      confirmation_status: row.confirmation_status as ToolConfirmationStatus,
      arguments_summary: argumentsSummary,
      result_summary: row.result_summary,
      truncated: row.result_summary?.includes('输出已截断') === true,
      error_code: row.error_code,
      duration_ms: row.duration_ms,
      created_at: new Date(row.created_at).toISOString(),
    }
  }

  private async readCallStatus(callId: string, userId: string): Promise<string | null> {
    return this.withUserContext(userId, async (client) => {
      const res = await client.query<{ status: string }>(
        `SELECT status::text AS status FROM tool_calls WHERE id = $1 AND user_id = $2`,
        [callId, userId],
      )
      return res.rows[0]?.status ?? null
    })
  }

  private async expirePendingCall(callId: string, userId: string): Promise<boolean> {
    const updated = await this.withUserContext(userId, async (client) => {
      const res = await client.query(
        `UPDATE tool_calls
            SET status = 'expired', confirmation_status = 'expired',
                error_code = 'TOOL_CONFIRM_TIMEOUT', result_summary = '确认已过期，未执行',
                finished_at = now()
          WHERE id = $1 AND user_id = $2 AND status = 'pending'`,
        [callId, userId],
      )
      return (res.rowCount ?? 0) > 0
    })
    await this.deleteConfirmKey(callId)
    return updated
  }

  private async deleteConfirmKey(callId: string): Promise<void> {
    if (!this.mcpRuntime.redis) return
    await this.mcpRuntime.redis.del(`tool_confirm:${callId}`).catch(() => undefined)
  }

  private async updateCallRow(
    userId: string,
    callId: string,
    patch: {
      status: ToolCallStatus
      errorCode: string | null
      durationMs: number
      resultSummary: string | null
      resultBytes: number
    },
  ): Promise<void> {
    await this.withUserContext(userId, async (client) => {
      await client.query(
        `UPDATE tool_calls
            SET status = $3::tool_call_status,
                error_code = $4,
                duration_ms = $5,
                result_summary = $6,
                result_bytes = $7,
                finished_at = now()
          WHERE id = $1 AND user_id = $2`,
        [
          callId,
          userId,
          patch.status,
          patch.errorCode ? patch.errorCode.slice(0, 40) : null,
          patch.durationMs,
          patch.resultSummary,
          Math.max(0, patch.resultBytes),
        ],
      )
    })
    await this.deleteConfirmKey(callId)
  }

  private toDefinition(tool: ExposedTool): ToolDefinition {
    return {
      name: tool.originalName,
      description: tool.description,
      method: tool.method as ToolDefinition['method'],
      path: tool.path,
      risk_level: tool.riskLevel,
      parameters_schema: tool.parametersSchema,
    }
  }

  private mapExecutionError(
    err: unknown,
    prefix: 'TOOL' | 'MCP',
  ): { code: string; message: string } {
    if (err instanceof ToolExecutionError) {
      return { code: err.code.slice(0, 40), message: err.safeSummary }
    }
    if (err instanceof McpClientError) {
      const code =
        err.code === 'MCP_AUTH_FAILED'
          ? 'MCP_AUTH_FAILED'
          : prefix === 'MCP'
            ? err.code
            : 'TOOL_FAILED'
      return {
        code: code.slice(0, 40),
        message:
          err.code === 'MCP_AUTH_FAILED'
            ? 'MCP 服务鉴权失败，请重新授权或检查凭据'
            : 'MCP 服务调用失败，请稍后重试',
      }
    }
    if (err instanceof AppError) {
      const code =
        err.code === 'MCP_AUTH_FAILED' ||
        err.code === 'TOOL_AUTH_FAILED' ||
        err.code === 'TOOL_DISABLED' ||
        err.code === 'TOOL_NOT_FOUND'
          ? err.code
          : err.code === 'TOOL_EXECUTION_DISABLED' || err.code === 'TOOL_RATE_LIMITED'
            ? err.code
            : prefix === 'MCP'
              ? 'MCP_CONNECT_FAILED'
              : 'TOOL_FAILED'
      return {
        code: code.slice(0, 40),
        message:
          err.code === 'TOOL_DISABLED' || err.code === 'TOOL_NOT_FOUND'
            ? err.message
            : '工具调用失败，请检查配置或稍后重试',
      }
    }
    return {
      code: prefix === 'MCP' ? 'MCP_CONNECT_FAILED' : 'TOOL_FAILED',
      message: '工具调用失败，请稍后重试',
    }
  }

  private scrubSecrets(text: string, secrets: readonly string[]): string {
    let output = text
    for (const secret of secrets) {
      if (secret && secret.length >= 4) output = output.split(secret).join('***')
    }
    return output
  }

  private async resolveMcpAuth(
    scope: ToolCallScope,
    resourceId: string,
    snapshot: McpServerSnapshot,
    context: ToolCallContext,
  ): Promise<{
    headers: Record<string, string> | null
    queryParam: { name: string; value: string } | null
    secrets: string[]
  }> {
    if (snapshot.authType === 'none') return { headers: null, queryParam: null, secrets: [] }
    const rows = await this.withUserContext(scope.userId, async (client) => {
      const res = await client.query<ToolCredentialRow & { kind: string }>(
        `SELECT kind::text AS kind, ciphertext, iv, tag, dek_wrapped, kms_key_id, expires_at
           FROM integration_credentials
          WHERE user_id = $1 AND resource_id = $2 AND status = 'active'
            AND kind IN ('mcp_api_key','mcp_access_token','mcp_refresh_token','mcp_client_secret')`,
        [scope.userId, resourceId],
      )
      return res.rows
    })
    const byKind = new Map(rows.map((row) => [row.kind, row]))
    const decryptKind = async (kind: string): Promise<string | null> => {
      const row = byKind.get(kind)
      if (!row) return null
      try {
        return await this.decryptRow(resourceId, kind, row)
      } catch {
        return null
      }
    }
    if (snapshot.authType === 'api_key') {
      const apiKey = await decryptKind('mcp_api_key')
      if (!apiKey)
        throw new AppError(502, 'MCP_AUTH_FAILED', 'MCP 服务凭据缺失或无法解密，请重新保存凭据')
      if (snapshot.authLocation === 'query') {
        return {
          headers: null,
          queryParam: { name: snapshot.authKeyName || 'key', value: apiKey },
          secrets: [apiKey],
        }
      }
      return {
        headers: { [snapshot.authKeyName || 'Authorization']: apiKey },
        queryParam: null,
        secrets: [apiKey],
      }
    }
    if (snapshot.authType !== 'oauth2') {
      return { headers: null, queryParam: null, secrets: [] }
    }
    const accessRow = byKind.get('mcp_access_token')
    const refreshRow = byKind.get('mcp_refresh_token')
    let accessToken = await decryptKind('mcp_access_token')
    if (!accessToken) throw new AppError(502, 'MCP_AUTH_FAILED', 'MCP OAuth 授权已失效，请重新授权')
    const secrets: string[] = [accessToken]
    let accessExpiresAt = credentialExpiresAtMs(accessRow)
    if (
      refreshRow &&
      accessExpiresAt !== null &&
      accessExpiresAt - Date.now() <= MCP_OAUTH_REFRESH_SKEW_MS
    ) {
      if (!snapshot.oauthClientId) {
        throw new AppError(502, 'MCP_AUTH_FAILED', 'MCP OAuth 客户端信息不完整，请重新授权')
      }
      const refreshToken = await decryptKind('mcp_refresh_token')
      if (!refreshToken)
        throw new AppError(502, 'MCP_AUTH_FAILED', 'MCP OAuth 刷新令牌缺失，请重新授权')
      secrets.push(refreshToken)
      const clientSecret = await decryptKind('mcp_client_secret')
      if (clientSecret) secrets.push(clientSecret)
      const started = Date.now()
      try {
        const stored =
          snapshot.oauthAuthorizeUrl && snapshot.oauthTokenUrl
            ? { authorizeUrl: snapshot.oauthAuthorizeUrl, tokenUrl: snapshot.oauthTokenUrl }
            : undefined
        const refreshed = await refreshMcpOAuthTokens({
          serverUrl: snapshot.endpointUrl,
          refreshToken,
          clientId: snapshot.oauthClientId,
          ...(clientSecret ? { clientSecret } : {}),
          ...(stored ? { storedEndpoints: stored } : {}),
          runtime: this.mcpRuntime,
          ...(this.mcpRuntime.oauthFallbackEndpoints
            ? { fallback: this.mcpRuntime.oauthFallbackEndpoints }
            : {}),
        })
        const nextExpiresAt = expiresAtFromTokens(refreshed.tokens)
        await this.withUserContext(scope.userId, async (client) => {
          await this.upsertCredential(
            client,
            scope.userId,
            resourceId,
            'mcp_access_token',
            refreshed.tokens.access_token,
            nextExpiresAt,
          )
          if (refreshed.tokens.refresh_token) {
            await this.upsertCredential(
              client,
              scope.userId,
              resourceId,
              'mcp_refresh_token',
              refreshed.tokens.refresh_token,
              null,
            )
            secrets.push(refreshed.tokens.refresh_token)
          }
          await client.query(
            `UPDATE mcp_servers
                SET oauth_status = 'authorized'::oauth_status,
                    oauth_authorize_url = $3, oauth_token_url = $4,
                    last_error_code = NULL, updated_at = now()
              WHERE resource_id = $1 AND user_id = $2`,
            [
              resourceId,
              scope.userId,
              refreshed.discovery.authorizeUrl,
              refreshed.discovery.tokenUrl,
            ],
          )
        })
        accessToken = refreshed.tokens.access_token
        accessExpiresAt = nextExpiresAt ? nextExpiresAt.getTime() : null
        secrets.push(accessToken)
        await this.deps.audit
          .log({
            userId: scope.userId,
            category: '工具与外部服务',
            action: 'mcp.oauth.refresh',
            result: 'success',
            requestId: context.requestId,
            target: snapshot.resourceName,
            ...(context.ip ? { ip: context.ip } : {}),
            ...(context.userAgent ? { userAgent: context.userAgent } : {}),
            metadata: {
              resource_id: resourceId,
              status: 'success',
              transport: snapshot.transport,
              auth_type: 'oauth2',
              duration_ms: Date.now() - started,
            },
          })
          .catch(() => undefined)
      } catch (err) {
        await this.withUserContext(scope.userId, async (client) => {
          await client.query(
            `UPDATE mcp_servers
                SET oauth_status = 'error'::oauth_status,
                    connection_status = 'error',
                    last_error_code = 'MCP_AUTH_FAILED',
                    last_tested_at = now(), updated_at = now()
              WHERE resource_id = $1 AND user_id = $2`,
            [resourceId, scope.userId],
          )
        })
        await this.deps.audit
          .log({
            userId: scope.userId,
            category: '工具与外部服务',
            action: 'mcp.oauth.refresh',
            result: 'failed',
            requestId: context.requestId,
            target: snapshot.resourceName,
            ...(context.ip ? { ip: context.ip } : {}),
            ...(context.userAgent ? { userAgent: context.userAgent } : {}),
            metadata: {
              resource_id: resourceId,
              status: 'failed',
              transport: snapshot.transport,
              auth_type: 'oauth2',
              error_code: 'MCP_AUTH_FAILED',
              duration_ms: Date.now() - started,
            },
          })
          .catch(() => undefined)
        void err
        throw new AppError(502, 'MCP_AUTH_FAILED', 'MCP OAuth 授权刷新失败，请重新授权')
      }
    }
    void accessExpiresAt
    return {
      headers: { authorization: `Bearer ${accessToken}` },
      queryParam: null,
      secrets,
    }
  }

  private async upsertCredential(
    client: PoolClient,
    userId: string,
    resourceId: string,
    kind: string,
    plaintext: string,
    expiresAt: Date | null,
  ): Promise<void> {
    const encrypted = await this.cipher.encrypt(resourceId, kind, plaintext)
    await client.query(
      `INSERT INTO integration_credentials
         (user_id, resource_id, kind, ciphertext, iv, tag, dek_wrapped, kms_key_id, key_hint,
          expires_at, status)
       VALUES ($1, $2, $3::integration_credential_kind, $4, $5, $6, $7, $8, $9, $10, 'active')
       ON CONFLICT (resource_id, kind) DO UPDATE
         SET ciphertext = EXCLUDED.ciphertext, iv = EXCLUDED.iv, tag = EXCLUDED.tag,
             dek_wrapped = EXCLUDED.dek_wrapped, kms_key_id = EXCLUDED.kms_key_id,
             key_hint = EXCLUDED.key_hint, expires_at = EXCLUDED.expires_at,
             status = 'active', updated_at = now()`,
      [
        userId,
        resourceId,
        kind,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.tag,
        encrypted.dekWrapped,
        encrypted.kmsKeyId,
        keyHint(plaintext),
        expiresAt,
      ],
    )
  }

  private async loadMcpSnapshot(
    client: PoolClient,
    userId: string,
    resourceId: string,
  ): Promise<McpServerSnapshot | null> {
    const res = await client.query<{
      name: string
      status: string
      endpoint_url: string
      transport: string
      auth_type: string
      auth_location: string | null
      auth_key_name: string | null
      oauth_client_id: string | null
      oauth_scopes: string | null
      oauth_authorize_url: string | null
      oauth_token_url: string | null
      oauth_status: string
      connection_status: string
      tools_cache: unknown
      tools_cached_at: Date | string | null
    }>(
      `SELECT r.name, r.status::text AS status, m.endpoint_url, m.transport::text AS transport,
              m.auth_type::text AS auth_type, m.auth_location::text AS auth_location,
              m.auth_key_name, m.oauth_client_id, m.oauth_scopes, m.oauth_authorize_url,
              m.oauth_token_url, m.oauth_status::text AS oauth_status,
              m.connection_status::text AS connection_status, m.tools_cache, m.tools_cached_at
         FROM resources r
         JOIN mcp_servers m ON m.resource_id = r.id
        WHERE r.id = $1 AND r.user_id = $2 AND r.type = 'mcp'`,
      [resourceId, userId],
    )
    const row = res.rows[0]
    if (!row) return null
    return {
      resourceName: row.name,
      resourceStatus: row.status,
      endpointUrl: row.endpoint_url,
      transport: row.transport === 'sse' ? 'sse' : 'streamable_http',
      authType: row.auth_type as McpServerSnapshot['authType'],
      authLocation: row.auth_location as McpServerSnapshot['authLocation'],
      authKeyName: row.auth_key_name,
      oauthClientId: row.oauth_client_id,
      oauthScopes: row.oauth_scopes,
      oauthAuthorizeUrl: row.oauth_authorize_url,
      oauthTokenUrl: row.oauth_token_url,
      oauthStatus: row.oauth_status,
      connectionStatus: row.connection_status,
      toolsCache: Array.isArray(row.tools_cache) ? (row.tools_cache as McpToolCacheEntry[]) : [],
      toolsCachedAt: row.tools_cached_at,
    }
  }

  private async loadCredentialRow(
    client: PoolClient,
    userId: string,
    resourceId: string,
    kind: string,
  ): Promise<ToolCredentialRow | null> {
    const res = await client.query<ToolCredentialRow>(
      `SELECT ciphertext, iv, tag, dek_wrapped, kms_key_id, expires_at
         FROM integration_credentials
        WHERE user_id = $1 AND resource_id = $2 AND kind = $3::integration_credential_kind
          AND status = 'active'`,
      [userId, resourceId, kind],
    )
    return res.rows[0] ?? null
  }

  private async decryptRow(
    resourceId: string,
    kind: string,
    row: ToolCredentialRow | null,
  ): Promise<string> {
    const stored = row ? toStoredCredential(row) : null
    if (!stored) throw new AppError(502, 'TOOL_AUTH_FAILED', '凭据缺失')
    return this.cipher.decrypt(resourceId, kind, stored)
  }

  private async withUserContext<T>(
    userId: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.deps.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId])
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  private async buildAuditBase(
    scope: ToolCallScope,
    entry: ExposedTool,
    context: ToolCallContext,
    callId: string,
  ): Promise<{
    userId: string
    category: '工具与外部服务'
    action: string
    result: 'success' | 'failed' | 'blocked'
    requestId: string
    target: string
    ip?: string
    userAgent?: string
    metadata: Record<string, unknown>
  }> {
    void callId
    return {
      userId: scope.userId,
      category: '工具与外部服务',
      action: 'tool.call',
      result: 'success',
      requestId: context.requestId,
      target: `${entry.resourceName}:${entry.originalName}`.slice(0, 200),
      ...(context.ip ? { ip: context.ip } : {}),
      ...(context.userAgent ? { userAgent: context.userAgent } : {}),
      metadata: {},
    }
  }

  private auditMetadata(
    callId: string,
    entry: ExposedTool,
    status: string,
    durationMs: number,
    errorCode: string | null,
    resultBytes: number,
    args: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      call_id: callId,
      source: entry.source,
      risk_level: entry.riskLevel,
      status,
      duration_ms: durationMs,
      error_code: errorCode,
      arguments_hash: hashToolArguments(args),
      result_bytes: resultBytes,
    }
  }
}
