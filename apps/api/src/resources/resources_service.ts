import type { Pool, PoolClient } from 'pg'
import { randomUUID } from 'node:crypto'
import type { StoredCredential, TransitKms } from '@agentstudio/platform'
import { VaultTransitKms } from '@agentstudio/platform'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import { IntegrationCredentialCipher, keyHint } from '../models/provider_credential_cipher.js'
import { OutboundRequestError, OutboundUrlError, safeHttpRequest } from '../models/outbound_url.js'
import {
  classifyMcpError,
  connectMcpServer,
  isMcpCacheFresh,
  McpClientError,
  MCP_OAUTH_REFRESH_SKEW_MS,
  MCP_OAUTH_STATE_TTL_SECONDS,
  MCP_SESSION_TTL_SECONDS,
  type McpConnectResult,
  type McpRuntimeOptions,
} from '../mcp/mcp_client.js'
import {
  exchangeMcpOAuthCode,
  McpOAuthError,
  refreshMcpOAuthTokens,
  revokeMcpOAuthTokens,
  startMcpOAuth as beginMcpOAuth,
  type McpOAuthStatePayload,
  type McpOAuthTokens,
  type RevokeMcpOAuthResult,
} from '../mcp/mcp_oauth.js'
import {
  ToolDebugService,
  type ResourceTestResult,
  type ToolDebugConfig,
} from '../tools/tool_debug_service.js'
import { ToolQuota, type ToolQuotaRedis } from '../tools/tool_quota.js'
import type { ToolRuntimeOptions } from '../tools/tool_executor.js'
import { assertToolDefinitionLimits } from '../tools/tool_definition_limits.js'
import {
  fixedToolDefinitions,
  mcpCreateSchema,
  mcpPatchSchema,
  normalizeBaseUrl,
  normalizeCustomDefinitions,
  normalizeMcpAuth,
  normalizeToolAuth,
  OPENAPI_MAX_BYTES,
  parseOpenApiDocument,
  resourceCreateStrictSchema,
  resourceUpdateStrictSchema,
  toolCreateSchema,
  toolPatchSchema,
  validateIntegrationUrl,
  validateToolNameAndDescription,
  validateToolStatusForCredential,
  type CredentialKind,
  type McpAuthConfig,
  type McpDetailView,
  type McpPatchInput,
  type McpToolCacheEntry,
  type McpTransport,
  type ToolAuthConfig,
  type ToolCreateInput,
  type ToolDefinition,
  type ToolDetailView,
  type ToolKind,
  type ToolPatchInput,
  type ToolSourceType,
} from './integration_resources.js'
import {
  assertRawResourceTypeSupported,
  ensureSupportedResourceType,
  issueError,
  normalizeResourceDescription,
  parseResourceListQuery,
  parseResourceVersionHeader,
  resourceBulkSchema,
  resourceCreateSchema,
  validateResourceContent,
  validateResourceName,
  validationError,
  zodError,
  type ResourceStatus,
  type SupportedResourceType,
} from './resources_validation.js'
import { appendResourceVersion } from './resource_versions.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ResourceRequestContext {
  requestId: string
  ip?: string
  userAgent?: string
  /** Request origin derived from forwarded headers; OAuth requires HTTPS publicOrigin override. */
  origin?: string
}

export interface ResourceView {
  id: string
  type: SupportedResourceType
  name: string
  description: string | null
  content: string | null
  status: ResourceStatus
  tool: ToolDetailView | null
  mcp: McpDetailView | null
  reference_count: number
  version: number
  created_at: string
  updated_at: string
}

export interface AgentReferenceView {
  id: string
  name: string
  description: string | null
  icon: string | null
}

export interface ResourceVersionSummaryView {
  version: number
  created_at: string
  is_current: boolean
  name: string
  preview: string
}

export interface ResourceVersionDetailView {
  version: number
  name: string
  description: string | null
  content: string
  created_at: string
  is_current: boolean
}

interface BaseResourceRow {
  id: string
  type: SupportedResourceType
  name: string
  description: string | null
  content: string | null
  status: ResourceStatus
  version: number
  created_at: Date | string
  updated_at: Date | string
}

interface ResourceRow extends BaseResourceRow {
  reference_count: number
}

interface ToolExtensionRow {
  resource_id: string
  kind: ToolKind
  source_type: ToolSourceType
  source_url: string | null
  base_url: string | null
  openapi_schema: unknown
  builtin_adapter: string | null
  auth_type: 'none' | 'api_key' | 'bearer'
  auth_location: 'header' | 'query' | null
  auth_key_name: string | null
  tool_definitions: unknown
  last_test_status: 'untested' | 'succeeded' | 'failed'
  last_tested_at: Date | string | null
  last_error_code: string | null
}

interface McpExtensionRow {
  resource_id: string
  transport: McpTransport
  endpoint_url: string
  auth_type: 'none' | 'api_key' | 'oauth2'
  auth_location: 'header' | 'query' | null
  auth_key_name: string | null
  oauth_client_id: string | null
  oauth_scopes: string | null
  oauth_status: 'not_required' | 'pending' | 'authorized' | 'revoked' | 'error'
  connection_status: 'pending' | 'connected' | 'error'
  tools_cache: unknown
  tools_cached_at: Date | string | null
  server_name: string | null
  server_protocol_version: string | null
  last_connected_at: Date | string | null
  last_error_code: string | null
}

interface McpOperationRow extends McpExtensionRow {
  name: string
  oauth_authorize_url: string | null
  oauth_token_url: string | null
}

interface McpOperationSnapshot {
  resourceId: string
  name: string
  transport: McpTransport
  endpointUrl: string
  authType: 'none' | 'api_key' | 'oauth2'
  authLocation: 'header' | 'query' | null
  authKeyName: string | null
  oauthClientId: string | null
  oauthScopes: string | null
  oauthAuthorizeUrl: string | null
  oauthTokenUrl: string | null
  oauthStatus: 'not_required' | 'pending' | 'authorized' | 'revoked' | 'error'
  connectionStatus: 'pending' | 'connected' | 'error'
  toolsCache: McpToolCacheEntry[]
  serverName: string | null
  serverProtocolVersion: string | null
  lastErrorCode: string | null
}

interface McpCredentialRow extends StoredCredential {
  expires_at: Date | string | null
}

interface McpCleanupSnapshot {
  resourceId: string
  name: string
  transport: McpTransport
  endpointUrl: string
  authType: 'none' | 'api_key' | 'oauth2'
  oauthClientId: string | null
  oauthAuthorizeUrl: string | null
  oauthTokenUrl: string | null
  credentials: Partial<Record<CredentialKind, McpCredentialRow>>
}

interface CredentialSummary {
  kind: CredentialKind
  key_hint: string
}

interface PreparedToolConfig {
  kind: ToolKind
  sourceType: ToolSourceType
  sourceUrl: string | null
  baseUrl: string | null
  openapiSchema: Record<string, unknown> | null
  builtinAdapter: string | null
  auth: ToolAuthConfig
  definitions: ToolDefinition[]
}

const BASE_COLUMNS = `r.id, r.type::text AS type, r.name, r.description, r.content,
  r.status::text AS status, r.version, r.created_at, r.updated_at`

const REFERENCE_COUNT_SQL = `CASE
  WHEN r.type = 'skill' THEN (
    SELECT count(*)::int FROM agents a
    WHERE a.user_id = r.user_id AND r.id = ANY(a.skill_ids)
  )
  WHEN r.type = 'prompt' THEN (
    SELECT count(*)::int FROM agents a
    WHERE a.user_id = r.user_id AND a.prompt_id = r.id
  )
  WHEN r.type = 'tool' THEN (
    SELECT count(*)::int FROM agents a
    WHERE a.user_id = r.user_id AND r.id = ANY(a.tool_ids)
  )
  WHEN r.type = 'mcp' THEN (
    SELECT count(*)::int FROM agents a
    WHERE a.user_id = r.user_id AND r.id = ANY(a.mcp_ids)
  )
  ELSE 0
END`

const VIEW_COLUMNS = `${BASE_COLUMNS}, ${REFERENCE_COUNT_SQL} AS reference_count`

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  return value === null || value === undefined ? null : iso(value)
}

function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505'
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

const RESOURCE_VERSION_PREVIEW_CHARS = 120

function versionPreview(content: string): string {
  const chars = Array.from(content)
  if (chars.length <= RESOURCE_VERSION_PREVIEW_CHARS) return content
  return `${chars.slice(0, RESOURCE_VERSION_PREVIEW_CHARS).join('')}…`
}

function notFoundError(): AppError {
  return new AppError(404, 'NOT_FOUND', '资源不存在或无权访问')
}

function resourceTypeLabel(type: SupportedResourceType): string {
  switch (type) {
    case 'skill':
      return '技能'
    case 'prompt':
      return '提示词'
    case 'tool':
      return '工具'
    default:
      return '外部服务'
  }
}

function duplicateNameError(type: SupportedResourceType): AppError {
  return new AppError(409, 'CONFLICT', `${resourceTypeLabel(type)}名称已存在`, [
    { field: 'name', reason: 'duplicate' },
  ])
}

function resourceVersionConflictError(currentVersion: number): AppError {
  return new AppError(409, 'RESOURCE_VERSION_CONFLICT', '资源已被其他操作修改，请刷新后重试', {
    field: 'version',
    current: currentVersion,
  })
}

function parseDefinitions(raw: unknown): ToolDefinition[] {
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return []
    }
  }
  return Array.isArray(value) ? (value as ToolDefinition[]) : []
}

function parseMcpTools(raw: unknown): McpToolCacheEntry[] {
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return []
    }
  }
  return Array.isArray(value) ? (value as McpToolCacheEntry[]) : []
}

function expectedCredentialKind(
  type: 'tool' | 'mcp',
  authType: 'none' | 'api_key' | 'bearer' | 'oauth2',
): CredentialKind | null {
  if (type === 'tool') return authType === 'none' ? null : 'tool_api_key'
  if (authType === 'api_key') return 'mcp_api_key'
  if (authType === 'oauth2') return 'mcp_client_secret'
  return null
}

function credentialKey(resourceId: string, kind: CredentialKind): string {
  return `${resourceId}:${kind}`
}

function toolCredentialKind(authType: ToolAuthConfig['type']): CredentialKind | null {
  return expectedCredentialKind('tool', authType)
}

function mcpCredentialKind(authType: McpAuthConfig['type']): CredentialKind | null {
  return expectedCredentialKind('mcp', authType)
}

export class ResourcesService {
  private readonly cipher: IntegrationCredentialCipher
  private readonly toolDebug: ToolDebugService
  private readonly mcpRuntime: McpRuntimeOptions

  constructor(
    private readonly pool: Pool,
    private readonly audit: AuditService,
    private readonly config: ToolDebugConfig,
    kms?: TransitKms,
    toolRuntime: ToolRuntimeOptions = {},
    mcpRuntime: McpRuntimeOptions = {},
  ) {
    this.cipher = new IntegrationCredentialCipher(kms ?? new VaultTransitKms(config))
    this.mcpRuntime = mcpRuntime
    const quotaRedis = mcpRuntime.redis as unknown as ToolQuotaRedis | undefined
    this.toolDebug = new ToolDebugService({
      pool,
      audit,
      config,
      cipher: this.cipher,
      ...(kms ? { kms } : {}),
      runtime: toolRuntime,
      ...(quotaRedis && typeof quotaRedis.eval === 'function'
        ? {
            quota: new ToolQuota(quotaRedis, {
              callsPerHour: config.TOOL_CALLS_PER_HOUR,
              maxConcurrency: config.TOOL_MAX_CONCURRENCY,
            }),
          }
        : {}),
    })
  }

  private async withUserContext<T>(
    userId: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect()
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

  private async loadCredentialSummaries(
    client: PoolClient,
    userId: string,
    resourceIds: string[],
  ): Promise<Map<string, CredentialSummary>> {
    const map = new Map<string, CredentialSummary>()
    if (resourceIds.length === 0) return map
    const rows = await client.query<{
      resource_id: string
      kind: CredentialKind
      key_hint: string
    }>(
      `SELECT resource_id, kind::text AS kind, key_hint
       FROM integration_credentials
       WHERE user_id = $1 AND resource_id = ANY($2::uuid[]) AND status = 'active'`,
      [userId, resourceIds],
    )
    for (const row of rows.rows) {
      map.set(credentialKey(row.resource_id, row.kind), {
        kind: row.kind,
        key_hint: row.key_hint,
      })
    }
    return map
  }

  private async loadToolRows(
    client: PoolClient,
    userId: string,
    resourceIds: string[],
    includeSchema: boolean,
  ): Promise<Map<string, ToolExtensionRow>> {
    const map = new Map<string, ToolExtensionRow>()
    if (resourceIds.length === 0) return map
    const schemaColumn = includeSchema ? 'openapi_schema' : 'NULL::jsonb AS openapi_schema'
    const rows = await client.query<ToolExtensionRow>(
      `SELECT resource_id, kind::text AS kind, source_type::text AS source_type,
              source_url, base_url, ${schemaColumn}, builtin_adapter,
              auth_type::text AS auth_type, auth_location::text AS auth_location,
              auth_key_name, tool_definitions, last_test_status::text AS last_test_status,
              last_tested_at, last_error_code
       FROM tools
       WHERE user_id = $1 AND resource_id = ANY($2::uuid[])`,
      [userId, resourceIds],
    )
    for (const row of rows.rows) map.set(row.resource_id, row)
    return map
  }

  private async loadMcpRows(
    client: PoolClient,
    userId: string,
    resourceIds: string[],
  ): Promise<Map<string, McpExtensionRow>> {
    const map = new Map<string, McpExtensionRow>()
    if (resourceIds.length === 0) return map
    const rows = await client.query<McpExtensionRow>(
      `SELECT resource_id, transport::text AS transport, endpoint_url,
              auth_type::text AS auth_type, auth_location::text AS auth_location,
              auth_key_name, oauth_client_id, oauth_scopes,
              oauth_status::text AS oauth_status, connection_status::text AS connection_status,
              tools_cache, tools_cached_at, server_name, server_protocol_version,
              last_connected_at, last_error_code
       FROM mcp_servers
       WHERE user_id = $1 AND resource_id = ANY($2::uuid[])`,
      [userId, resourceIds],
    )
    for (const row of rows.rows) map.set(row.resource_id, row)
    return map
  }

  private async decorateRows(
    client: PoolClient,
    userId: string,
    rows: ResourceRow[],
    includeSchema: boolean,
  ): Promise<ResourceView[]> {
    const toolIds = rows.filter((row) => row.type === 'tool').map((row) => row.id)
    const mcpIds = rows.filter((row) => row.type === 'mcp').map((row) => row.id)
    const toolMap = await this.loadToolRows(client, userId, toolIds, includeSchema)
    const mcpMap = await this.loadMcpRows(client, userId, mcpIds)
    const credentials = await this.loadCredentialSummaries(client, userId, [...toolIds, ...mcpIds])
    return rows.map((row) => {
      let tool: ToolDetailView | null = null
      let mcp: McpDetailView | null = null
      if (row.type === 'tool') {
        const ext = toolMap.get(row.id)
        if (ext) {
          const kind = toolCredentialKind(ext.auth_type)
          const cred = kind ? credentials.get(credentialKey(row.id, kind)) : undefined
          tool = {
            tool_kind: ext.kind,
            source_type: ext.source_type,
            source_url: ext.source_url,
            base_url: ext.base_url,
            ...(includeSchema
              ? { openapi_schema: (ext.openapi_schema as Record<string, unknown>) ?? null }
              : {}),
            builtin_adapter: ext.builtin_adapter,
            auth_type: ext.auth_type,
            auth_location: ext.auth_location,
            auth_key_name: ext.auth_key_name,
            credential_configured: Boolean(cred),
            credential_hint: cred?.key_hint ?? null,
            tool_definitions: parseDefinitions(ext.tool_definitions),
            last_test_status: ext.last_test_status,
            last_tested_at: isoOrNull(ext.last_tested_at),
            last_error_code: ext.last_error_code,
          }
        }
      } else if (row.type === 'mcp') {
        const ext = mcpMap.get(row.id)
        if (ext) {
          const kind = mcpCredentialKind(ext.auth_type)
          const cred = kind ? credentials.get(credentialKey(row.id, kind)) : undefined
          // The cached tool list expires after one hour; a stale cache is never exposed as connected.
          const effectiveConnectionStatus: 'pending' | 'connected' | 'error' =
            ext.connection_status === 'connected' && !isMcpCacheFresh(ext.tools_cached_at)
              ? 'pending'
              : ext.connection_status
          mcp = {
            transport: ext.transport,
            url: ext.endpoint_url,
            auth_type: ext.auth_type,
            auth_location: ext.auth_location,
            auth_key_name: ext.auth_key_name,
            credential_configured: Boolean(cred),
            credential_hint: cred?.key_hint ?? null,
            oauth_client_id: ext.oauth_client_id,
            oauth_scopes: ext.oauth_scopes,
            oauth_authorized:
              ext.oauth_status === 'authorized' && effectiveConnectionStatus === 'connected',
            connection_status: effectiveConnectionStatus,
            oauth_status: ext.oauth_status,
            server_name: ext.server_name,
            server_protocol_version: ext.server_protocol_version,
            last_connected_at: isoOrNull(ext.last_connected_at),
            last_error_code: ext.last_error_code,
            tools: parseMcpTools(ext.tools_cache),
            tools_cached_at: isoOrNull(ext.tools_cached_at),
          }
        }
      }
      return {
        id: row.id,
        type: row.type,
        name: row.name,
        description: row.description,
        content: row.content,
        status: row.status,
        tool,
        mcp,
        reference_count: Number(row.reference_count ?? 0),
        version: row.version,
        created_at: iso(row.created_at),
        updated_at: iso(row.updated_at),
      }
    })
  }

  private async loadSingleResource(
    client: PoolClient,
    userId: string,
    resourceId: string,
    includeSchema: boolean,
  ): Promise<ResourceView> {
    const result = await client.query<ResourceRow>(
      `SELECT ${VIEW_COLUMNS} FROM resources r WHERE r.id = $1 AND r.user_id = $2`,
      [resourceId, userId],
    )
    const row = result.rows[0]
    if (!row) throw notFoundError()
    const [view] = await this.decorateRows(client, userId, [row], includeSchema)
    return view!
  }

  private async upsertCredential(
    client: PoolClient,
    userId: string,
    resourceId: string,
    kind: CredentialKind,
    value: string,
    expiresAt: Date | null = null,
  ): Promise<void> {
    const encrypted = await this.cipher.encrypt(resourceId, kind, value)
    await client.query(
      `INSERT INTO integration_credentials
         (user_id, resource_id, kind, ciphertext, iv, tag, dek_wrapped, kms_key_id, key_hint,
          expires_at, status)
       VALUES ($1, $2, $3::integration_credential_kind, $4, $5, $6, $7, $8, $9, $10, 'active')
       ON CONFLICT (resource_id, kind) DO UPDATE SET
         ciphertext = EXCLUDED.ciphertext,
         iv = EXCLUDED.iv,
         tag = EXCLUDED.tag,
         dek_wrapped = EXCLUDED.dek_wrapped,
         kms_key_id = EXCLUDED.kms_key_id,
         key_hint = EXCLUDED.key_hint,
         expires_at = EXCLUDED.expires_at,
         status = 'active',
         updated_at = now()`,
      [
        userId,
        resourceId,
        kind,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.tag,
        encrypted.dekWrapped,
        encrypted.kmsKeyId,
        keyHint(value),
        expiresAt,
      ],
    )
  }

  private async deleteCredentials(
    client: PoolClient,
    userId: string,
    resourceId: string,
    kinds?: CredentialKind[],
  ): Promise<void> {
    if (kinds && kinds.length === 0) return
    if (kinds) {
      await client.query(
        `DELETE FROM integration_credentials
         WHERE user_id = $1 AND resource_id = $2 AND kind = ANY($3::integration_credential_kind[])`,
        [userId, resourceId, kinds],
      )
    } else {
      await client.query(
        `DELETE FROM integration_credentials WHERE user_id = $1 AND resource_id = $2`,
        [userId, resourceId],
      )
    }
  }

  private async hasActiveCredential(
    client: PoolClient,
    userId: string,
    resourceId: string,
    kind: CredentialKind | null,
  ): Promise<boolean> {
    if (!kind) return false
    const rows = await client.query(
      `SELECT 1 FROM integration_credentials
       WHERE user_id = $1 AND resource_id = $2 AND kind = $3::integration_credential_kind
         AND status = 'active'`,
      [userId, resourceId, kind],
    )
    return rows.rows.length > 0
  }

  private async fetchOpenApiFromUrl(url: string): Promise<string> {
    try {
      const response = await safeHttpRequest(url, {
        method: 'GET',
        timeoutMs: 10_000,
        maxBytes: OPENAPI_MAX_BYTES,
      })
      if (response.status < 200 || response.status >= 300) {
        throw validationError('source_url', 'openapi_fetch_failed', 'OpenAPI 文档获取失败')
      }
      return response.body.toString('utf8')
    } catch (err) {
      if (err instanceof AppError) throw err
      if (err instanceof OutboundUrlError || err instanceof OutboundRequestError) {
        throw validationError('source_url', 'openapi_fetch_failed', 'OpenAPI 文档获取失败')
      }
      throw validationError('source_url', 'openapi_fetch_failed', 'OpenAPI 文档获取失败')
    }
  }

  private async prepareToolCreate(input: ToolCreateInput): Promise<PreparedToolConfig> {
    const kind = input.tool_kind
    const baseAuthDefault: unknown =
      input.auth ??
      (kind === 'builtin'
        ? { type: 'api_key', location: 'header', key_name: 'X-API-Key' }
        : undefined)
    const auth = normalizeToolAuth(baseAuthDefault)
    if (kind === 'builtin' && auth.type !== 'api_key') {
      throw validationError(
        'auth.type',
        'builtin_requires_api_key',
        '内置网页搜索仅支持 API Key 鉴权',
      )
    }
    if (kind === 'sandbox' && auth.type !== 'none') {
      throw validationError('auth.type', 'sandbox_no_auth', '沙箱工具不支持配置鉴权凭据')
    }
    if (kind === 'builtin') {
      if (input.builtin_adapter !== undefined && input.builtin_adapter !== 'web_search') {
        throw validationError(
          'builtin_adapter',
          'invalid_adapter',
          '内置工具仅支持 web_search 适配器',
        )
      }
      if (input.source_type !== undefined && input.source_type !== 'template') {
        throw validationError('source_type', 'invalid_value', '内置工具创建来源必须为 template')
      }
      if (
        input.source_url !== undefined ||
        input.base_url !== undefined ||
        input.schema_text !== undefined ||
        input.tools !== undefined
      ) {
        throw validationError(
          'tool_kind',
          'unsupported_field',
          '内置工具不支持自定义端点或工具定义',
        )
      }
      return {
        kind,
        sourceType: 'template',
        sourceUrl: null,
        baseUrl: null,
        openapiSchema: null,
        builtinAdapter: 'web_search',
        auth,
        definitions: fixedToolDefinitions('builtin'),
      }
    }
    if (kind === 'sandbox') {
      if (input.builtin_adapter !== undefined && input.builtin_adapter !== 'code_runner') {
        throw validationError(
          'builtin_adapter',
          'invalid_adapter',
          '沙箱工具适配器固定为 code_runner',
        )
      }
      if (input.source_type !== undefined && input.source_type !== 'template') {
        throw validationError('source_type', 'invalid_value', '沙箱工具创建来源必须为 template')
      }
      if (
        input.source_url !== undefined ||
        input.base_url !== undefined ||
        input.schema_text !== undefined ||
        input.tools !== undefined
      ) {
        throw validationError(
          'tool_kind',
          'unsupported_field',
          '沙箱工具不支持自定义端点或工具定义',
        )
      }
      return {
        kind,
        sourceType: 'template',
        sourceUrl: null,
        baseUrl: null,
        openapiSchema: null,
        builtinAdapter: 'code_runner',
        auth,
        definitions: fixedToolDefinitions('sandbox'),
      }
    }
    if (input.builtin_adapter !== undefined) {
      throw validationError(
        'builtin_adapter',
        'unsupported_field',
        '该工具类型不支持 builtin_adapter',
      )
    }
    if (kind === 'custom') {
      if (input.schema_text !== undefined || input.source_url !== undefined) {
        throw validationError(
          'schema_text',
          'unsupported_field',
          '自定义工具不支持 OpenAPI 文档导入',
        )
      }
      if (input.source_type !== undefined && input.source_type !== 'manual') {
        throw validationError('source_type', 'invalid_value', '自定义工具创建来源必须为 manual')
      }
      if (input.base_url === undefined) {
        throw validationError('base_url', 'required', '请填写 HTTPS Base URL')
      }
      const baseUrl = normalizeBaseUrl(input.base_url)
      const definitions = input.tools
        ? normalizeCustomDefinitions(input.tools)
        : (() => {
            throw validationError('tools', 'required', '请至少定义一个工具')
          })()
      return {
        kind,
        sourceType: 'manual',
        sourceUrl: null,
        baseUrl,
        openapiSchema: null,
        builtinAdapter: null,
        auth,
        definitions,
      }
    }
    if (input.tools !== undefined) {
      throw validationError('tools', 'unsupported_field', 'OpenAPI 工具不支持手动 tools 定义')
    }
    if (input.schema_text !== undefined && input.source_url !== undefined) {
      throw validationError('schema_text', 'ambiguous_source', 'OpenAPI 原文与文档地址只能提供其一')
    }
    if (input.schema_text === undefined && input.source_url === undefined) {
      throw validationError('schema_text', 'required', '请提供 OpenAPI/Swagger 原文或文档地址')
    }
    const expectedSource = input.schema_text !== undefined ? 'openapi_paste' : 'openapi_url'
    if (input.source_type !== undefined && input.source_type !== expectedSource) {
      throw validationError('source_type', 'invalid_value', '创建来源与提供的文档方式不一致')
    }
    if (input.schema_text !== undefined) {
      const parsed = await parseOpenApiDocument(input.schema_text, {
        baseUrl: input.base_url ?? null,
      })
      return {
        kind,
        sourceType: 'openapi_paste',
        sourceUrl: null,
        baseUrl: parsed.baseUrl,
        openapiSchema: parsed.normalizedDocument,
        builtinAdapter: null,
        auth,
        definitions: parsed.definitions,
      }
    }
    const sourceUrl = validateIntegrationUrl(input.source_url!, 'source_url')
    const schemaText = await this.fetchOpenApiFromUrl(sourceUrl)
    const parsed = await parseOpenApiDocument(schemaText, {
      baseUrl: input.base_url ?? null,
      sourceUrl,
    })
    return {
      kind,
      sourceType: 'openapi_url',
      sourceUrl,
      baseUrl: parsed.baseUrl,
      openapiSchema: parsed.normalizedDocument,
      builtinAdapter: null,
      auth,
      definitions: parsed.definitions,
    }
  }

  async listResources(
    userId: string,
    rawQuery: { type?: unknown; status?: unknown; q?: unknown },
  ): Promise<{ items: ResourceView[] }> {
    const query = parseResourceListQuery(rawQuery)
    const conditions = ['r.user_id = $1']
    const params: unknown[] = [userId]
    if (query.type) {
      params.push(query.type)
      conditions.push(`r.type = $${params.length}::resource_type`)
    }
    if (query.status) {
      params.push(query.status)
      conditions.push(`r.status = $${params.length}::resource_status`)
    }
    if (query.q) {
      params.push(escapeLike(query.q))
      const placeholder = `$${params.length}`
      conditions.push(
        `(r.name ILIKE '%' || ${placeholder} || '%'
          OR COALESCE(r.description, '') ILIKE '%' || ${placeholder} || '%'
          OR COALESCE(r.content, '') ILIKE '%' || ${placeholder} || '%')`,
      )
    }
    const items = await this.withUserContext(userId, async (client) => {
      const result = await client.query<ResourceRow>(
        `SELECT ${VIEW_COLUMNS}
         FROM resources r
         WHERE ${conditions.join(' AND ')}
         ORDER BY r.updated_at DESC, r.id DESC`,
        params,
      )
      return this.decorateRows(client, userId, result.rows, false)
    })
    return { items }
  }

  async testTool(
    userId: string,
    resourceId: string,
    rawBody: unknown,
    context: ResourceRequestContext,
  ): Promise<ResourceTestResult> {
    return this.toolDebug.testTool(userId, resourceId, rawBody, context)
  }

  async testMcp(
    userId: string,
    resourceId: string,
    context: ResourceRequestContext,
  ): Promise<ResourceTestResult> {
    if (!isUuid(resourceId)) throw notFoundError()
    const snapshot = await this.withUserContext(userId, (client) =>
      this.loadMcpOperationSnapshot(client, userId, resourceId),
    )
    const startedAt = Date.now()
    try {
      const { connect, durationMs } = await this.runMcpConnection(userId, resourceId, false)
      await this.writeMcpAudit({
        userId,
        action: 'mcp.test',
        result: 'success',
        target: snapshot.name,
        resourceId,
        context,
        metadata: {
          status: 'success',
          transport: snapshot.transport,
          auth_type: snapshot.authType,
          duration_ms: durationMs,
          tools_count: connect.toolsCount,
          truncated: connect.truncated,
          connected: true,
        },
      })
      return {
        ok: true,
        duration_ms: durationMs,
        tools_count: connect.toolsCount,
        server_name: connect.serverName,
        summary: connect.summary,
        truncated: connect.truncated,
      }
    } catch (err) {
      const mapped = err instanceof McpClientError ? err : classifyMcpError(err)
      await this.writeMcpAudit({
        userId,
        action: 'mcp.test',
        result: 'failed',
        target: snapshot.name,
        resourceId,
        context,
        metadata: {
          status: 'failed',
          transport: snapshot.transport,
          auth_type: snapshot.authType,
          duration_ms: Date.now() - startedAt,
          error_code: mapped.code,
          connected: false,
        },
      })
      throw this.mcpErrorToAppError(mapped)
    }
  }

  async refreshMcpTools(
    userId: string,
    resourceId: string,
    context: ResourceRequestContext,
  ): Promise<ResourceView> {
    if (!isUuid(resourceId)) throw notFoundError()
    const snapshot = await this.withUserContext(userId, (client) =>
      this.loadMcpOperationSnapshot(client, userId, resourceId),
    )
    const startedAt = Date.now()
    try {
      const { connect, durationMs } = await this.runMcpConnection(userId, resourceId, false)
      await this.writeMcpAudit({
        userId,
        action: 'mcp.refresh_tools',
        result: 'success',
        target: snapshot.name,
        resourceId,
        context,
        metadata: {
          status: 'success',
          transport: snapshot.transport,
          auth_type: snapshot.authType,
          duration_ms: durationMs,
          tools_count: connect.toolsCount,
          truncated: connect.truncated,
          connected: true,
        },
      })
    } catch (err) {
      const mapped = err instanceof McpClientError ? err : classifyMcpError(err)
      await this.writeMcpAudit({
        userId,
        action: 'mcp.refresh_tools',
        result: 'failed',
        target: snapshot.name,
        resourceId,
        context,
        metadata: {
          status: 'failed',
          transport: snapshot.transport,
          auth_type: snapshot.authType,
          duration_ms: Date.now() - startedAt,
          error_code: mapped.code,
          connected: false,
        },
      })
      throw this.mcpErrorToAppError(mapped)
    }
    return this.getResource(userId, resourceId)
  }

  async startMcpOAuth(
    userId: string,
    resourceId: string,
    context: ResourceRequestContext,
  ): Promise<{ authorization_url: string; expires_at: string }> {
    if (!isUuid(resourceId)) throw notFoundError()
    const snapshot = await this.withUserContext(userId, (client) =>
      this.loadMcpOperationSnapshot(client, userId, resourceId),
    )
    if (snapshot.authType !== 'oauth2') {
      throw new AppError(400, 'VALIDATION_ERROR', '仅 OAuth 2.0 鉴权的 MCP 服务需要发起授权', {
        field: 'mcp.auth',
        reason: 'oauth_not_enabled',
      })
    }
    if (!snapshot.oauthClientId) {
      throw new AppError(400, 'VALIDATION_ERROR', '请先填写 OAuth Client ID 并保存后再授权', {
        field: 'mcp.oauth.client_id',
        reason: 'client_id_required',
      })
    }
    const redis = this.mcpRuntime.redis
    if (!redis) throw new AppError(502, 'MCP_CONNECT_FAILED', 'OAuth 状态存储不可用，请稍后重试')
    const origin = this.resolveOAuthOrigin(context)
    const redirectUri = `${origin}/v1/oauth/mcp/callback`
    try {
      const clientSecret = await this.decryptOptionalCredential(
        userId,
        resourceId,
        'mcp_client_secret',
      )
      const started = await beginMcpOAuth({
        serverUrl: snapshot.endpointUrl,
        redirectUrl: redirectUri,
        clientId: snapshot.oauthClientId,
        ...(clientSecret ? { clientSecret } : {}),
        ...(snapshot.oauthScopes ? { scopes: snapshot.oauthScopes } : {}),
        runtime: this.mcpRuntime,
        fallback: this.mcpFallback(snapshot),
      })
      const payload: McpOAuthStatePayload = {
        state: started.state,
        userId,
        resourceId,
        verifier: started.codeVerifier,
        redirectUri,
        clientId: snapshot.oauthClientId,
        scopes: snapshot.oauthScopes,
        ...(started.resource !== undefined ? { resource: started.resource } : {}),
        discoveryState: started.discoveryState,
        origin,
        createdAt: new Date().toISOString(),
      }
      const stateKey = `mcp:oauth:state:${started.state}`
      const indexKey = `mcp:oauth:states:${userId}:${resourceId}`
      await redis.set(stateKey, JSON.stringify(payload), 'EX', MCP_OAUTH_STATE_TTL_SECONDS)
      await redis.sadd(indexKey, started.state)
      await redis.expire(indexKey, MCP_OAUTH_STATE_TTL_SECONDS)
      await this.withUserContext(userId, async (client) => {
        await client.query(
          `UPDATE mcp_servers
           SET oauth_authorize_url = $3, oauth_token_url = $4,
               oauth_status = CASE WHEN oauth_status = 'authorized' THEN oauth_status ELSE 'pending'::oauth_status END,
               last_error_code = NULL, updated_at = now()
           WHERE resource_id = $1 AND user_id = $2`,
          [resourceId, userId, started.authorizeUrl, started.tokenUrl],
        )
      })
      await this.writeMcpAudit({
        userId,
        action: 'mcp.oauth.start',
        result: 'success',
        target: snapshot.name,
        resourceId,
        context,
        metadata: {
          status: 'success',
          transport: snapshot.transport,
          auth_type: 'oauth2',
          expires_in: MCP_OAUTH_STATE_TTL_SECONDS,
        },
      })
      return {
        authorization_url: started.authorizationUrl,
        expires_at: new Date(Date.now() + MCP_OAUTH_STATE_TTL_SECONDS * 1000).toISOString(),
      }
    } catch (err) {
      const mapped = this.toMcpClientError(err)
      await this.withUserContext(userId, async (client) => {
        await client.query(
          `UPDATE mcp_servers
           SET oauth_status = 'error'::oauth_status, connection_status = 'error',
               last_error_code = $3, last_tested_at = now(), updated_at = now()
           WHERE resource_id = $1 AND user_id = $2`,
          [resourceId, userId, mapped.code],
        )
      })
      await this.clearMcpSession(userId, resourceId)
      await this.writeMcpAudit({
        userId,
        action: 'mcp.oauth.start',
        result: 'failed',
        target: snapshot.name,
        resourceId,
        context,
        metadata: {
          status: 'failed',
          transport: snapshot.transport,
          auth_type: 'oauth2',
          error_code: mapped.code,
        },
      })
      throw this.mcpErrorToAppError(mapped)
    }
  }

  async completeMcpOAuth(
    rawQuery: unknown,
    context: ResourceRequestContext,
  ): Promise<{ redirectUrl: string }> {
    const query = (rawQuery ?? {}) as Record<string, unknown>
    const state = typeof query.state === 'string' ? query.state.trim() : ''
    if (!state) {
      throw new AppError(400, 'VALIDATION_ERROR', 'OAuth 回调缺少有效 state，请重新发起授权')
    }
    const redis = this.mcpRuntime.redis
    if (!redis) {
      throw new AppError(400, 'VALIDATION_ERROR', 'OAuth 授权状态无效或已过期，请重新发起授权')
    }
    const stateKey = `mcp:oauth:state:${state}`
    let raw: string | null = null
    try {
      raw = redis.getdel ? await redis.getdel(stateKey) : await redis.get(stateKey)
      if (raw && !redis.getdel) await redis.del(stateKey)
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'OAuth 授权状态无效或已过期，请重新发起授权')
    }
    if (!raw) {
      throw new AppError(400, 'VALIDATION_ERROR', 'OAuth 授权状态无效或已过期，请重新发起授权')
    }
    let payload: McpOAuthStatePayload
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!isOAuthStatePayload(parsed) || parsed.state !== state) {
        throw new Error('invalid payload')
      }
      payload = parsed
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'OAuth 授权状态无效或已过期，请重新发起授权')
    }
    await redis
      .srem(`mcp:oauth:states:${payload.userId}:${payload.resourceId}`, state)
      .catch(() => undefined)

    let snapshot: McpOperationSnapshot
    try {
      snapshot = await this.withUserContext(payload.userId, (client) =>
        this.loadMcpOperationSnapshot(client, payload.userId, payload.resourceId),
      )
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'OAuth 授权状态无效或已过期，请重新发起授权')
    }
    if (snapshot.authType !== 'oauth2' || snapshot.oauthClientId !== payload.clientId) {
      throw new AppError(400, 'VALIDATION_ERROR', 'OAuth 授权状态无效或已过期，请重新发起授权')
    }
    const successUrl = this.oauthResultUrl(payload.origin, 'success')
    const errorUrl = this.oauthResultUrl(payload.origin, 'error')
    const errorParam = typeof query.error === 'string' ? query.error.trim() : ''
    const code = typeof query.code === 'string' ? query.code.trim() : ''
    if (errorParam) {
      await this.markOAuthCallbackFailure(
        payload,
        snapshot,
        'MCP_AUTH_FAILED',
        'cancelled',
        context,
      )
      return { redirectUrl: errorUrl }
    }
    if (!code) {
      await this.markOAuthCallbackFailure(
        payload,
        snapshot,
        'MCP_AUTH_FAILED',
        'missing_code',
        context,
      )
      return { redirectUrl: errorUrl }
    }
    let tokens: McpOAuthTokens
    try {
      const clientSecret = await this.decryptOptionalCredential(
        payload.userId,
        payload.resourceId,
        'mcp_client_secret',
      )
      tokens = await exchangeMcpOAuthCode({
        discoveryState: payload.discoveryState,
        ...(payload.resource !== undefined ? { resource: payload.resource } : {}),
        clientId: payload.clientId,
        ...(clientSecret ? { clientSecret } : {}),
        code,
        codeVerifier: payload.verifier,
        redirectUri: payload.redirectUri,
        runtime: this.mcpRuntime,
      })
    } catch (err) {
      const mapped = this.toMcpClientError(err)
      await this.markOAuthCallbackFailure(
        payload,
        snapshot,
        mapped.code === 'VALIDATION_ERROR' ? 'VALIDATION_ERROR' : 'MCP_AUTH_FAILED',
        undefined,
        context,
      )
      return { redirectUrl: errorUrl }
    }
    const expiresAt = expiresAtFromTokens(tokens)
    const metadata = payload.discoveryState.authorizationServerMetadata
    await this.withUserContext(payload.userId, async (client) => {
      await this.upsertCredential(
        client,
        payload.userId,
        payload.resourceId,
        'mcp_access_token',
        tokens.access_token,
        expiresAt,
      )
      if (tokens.refresh_token) {
        await this.upsertCredential(
          client,
          payload.userId,
          payload.resourceId,
          'mcp_refresh_token',
          tokens.refresh_token,
        )
      }
      await client.query(
        `UPDATE mcp_servers
         SET oauth_status = 'authorized'::oauth_status,
             oauth_authorize_url = COALESCE($3, oauth_authorize_url),
             oauth_token_url = COALESCE($4, oauth_token_url),
             updated_at = now()
         WHERE resource_id = $1 AND user_id = $2`,
        [
          payload.resourceId,
          payload.userId,
          metadata?.authorization_endpoint ?? null,
          metadata?.token_endpoint ?? null,
        ],
      )
    })
    try {
      const { connect } = await this.runMcpConnection(payload.userId, payload.resourceId, true)
      await this.writeMcpAudit({
        userId: payload.userId,
        action: 'mcp.oauth.callback',
        result: 'success',
        target: snapshot.name,
        resourceId: payload.resourceId,
        context,
        metadata: {
          status: 'success',
          transport: snapshot.transport,
          auth_type: 'oauth2',
          tools_count: connect.toolsCount,
          truncated: connect.truncated,
          connected: true,
        },
      })
      return { redirectUrl: successUrl }
    } catch (err) {
      const mapped = err instanceof McpClientError ? err : classifyMcpError(err)
      await this.writeMcpAudit({
        userId: payload.userId,
        action: 'mcp.oauth.callback',
        result: 'failed',
        target: snapshot.name,
        resourceId: payload.resourceId,
        context,
        metadata: {
          status: 'failed',
          transport: snapshot.transport,
          auth_type: 'oauth2',
          error_code: mapped.code,
          connected: false,
        },
      })
      return { redirectUrl: errorUrl }
    }
  }

  private async markOAuthCallbackFailure(
    payload: McpOAuthStatePayload,
    snapshot: McpOperationSnapshot,
    errorCode: string,
    reason: string | undefined,
    context: ResourceRequestContext,
  ): Promise<void> {
    await this.withUserContext(payload.userId, async (client) => {
      await client.query(
        `UPDATE mcp_servers
         SET oauth_status = 'error'::oauth_status, connection_status = 'error',
             last_error_code = $3, last_tested_at = now(), updated_at = now()
         WHERE resource_id = $1 AND user_id = $2`,
        [payload.resourceId, payload.userId, errorCode],
      )
    })
    await this.clearMcpSession(payload.userId, payload.resourceId)
    await this.writeMcpAudit({
      userId: payload.userId,
      action: 'mcp.oauth.callback',
      result: 'failed',
      target: snapshot.name,
      resourceId: payload.resourceId,
      context,
      metadata: {
        status: 'failed',
        transport: snapshot.transport,
        auth_type: 'oauth2',
        error_code: errorCode,
        ...(reason ? { reason } : {}),
        connected: false,
      },
    })
  }

  private async runMcpConnection(
    userId: string,
    resourceId: string,
    skipProactiveRefresh: boolean,
  ): Promise<{ connect: McpConnectResult; durationMs: number }> {
    const startedAt = Date.now()
    try {
      const connect = await this.attemptMcpConnection(userId, resourceId, skipProactiveRefresh)
      return { connect, durationMs: Date.now() - startedAt }
    } catch (err) {
      const mapped = err instanceof McpClientError ? err : classifyMcpError(err)
      await this.recordMcpFailure(userId, resourceId, mapped)
      throw mapped
    }
  }

  private async attemptMcpConnection(
    userId: string,
    resourceId: string,
    skipProactiveRefresh: boolean,
  ): Promise<McpConnectResult> {
    const { snapshot, credentials } = await this.withUserContext(userId, async (client) => {
      const snapshot = await this.loadMcpOperationSnapshot(client, userId, resourceId)
      const credentials = await this.loadMcpCredentialRows(client, userId, resourceId)
      return { snapshot, credentials }
    })
    const headers: Record<string, string> = {}
    let queryParam: { name: string; value: string } | undefined
    if (snapshot.authType === 'api_key') {
      const row = credentials.mcp_api_key
      const apiKey = await this.decryptStoredCredential(resourceId, 'mcp_api_key', row)
      if (snapshot.authLocation === 'query') {
        queryParam = { name: snapshot.authKeyName || 'key', value: apiKey }
      } else {
        headers[snapshot.authKeyName || 'Authorization'] = apiKey
      }
    } else if (snapshot.authType === 'oauth2') {
      const accessRow = credentials.mcp_access_token
      let accessToken = await this.decryptStoredCredential(
        resourceId,
        'mcp_access_token',
        accessRow,
      )
      let accessExpiresAt = credentialExpiresAtMs(accessRow)
      const refreshRow = credentials.mcp_refresh_token
      if (
        !skipProactiveRefresh &&
        refreshRow &&
        accessExpiresAt !== null &&
        accessExpiresAt - Date.now() <= MCP_OAUTH_REFRESH_SKEW_MS
      ) {
        const refreshStarted = Date.now()
        try {
          if (!snapshot.oauthClientId) {
            throw new McpClientError(
              'MCP_AUTH_FAILED',
              'OAuth 客户端信息不完整，请重新授权',
              'oauth_client_missing',
            )
          }
          const refreshToken = await this.decryptStoredCredential(
            resourceId,
            'mcp_refresh_token',
            refreshRow,
          )
          const clientSecret = await this.decryptOptionalCredential(
            userId,
            resourceId,
            'mcp_client_secret',
          )
          const refreshed = await refreshMcpOAuthTokens({
            serverUrl: snapshot.endpointUrl,
            refreshToken,
            clientId: snapshot.oauthClientId,
            ...(clientSecret ? { clientSecret } : {}),
            storedEndpoints: this.storedOAuthEndpoints(snapshot),
            runtime: this.mcpRuntime,
            fallback: this.mcpFallback(snapshot),
          })
          const nextExpiresAt = expiresAtFromTokens(refreshed.tokens)
          await this.withUserContext(userId, async (client) => {
            await this.upsertCredential(
              client,
              userId,
              resourceId,
              'mcp_access_token',
              refreshed.tokens.access_token,
              nextExpiresAt,
            )
            if (refreshed.tokens.refresh_token) {
              await this.upsertCredential(
                client,
                userId,
                resourceId,
                'mcp_refresh_token',
                refreshed.tokens.refresh_token,
              )
            }
            await client.query(
              `UPDATE mcp_servers
               SET oauth_status = 'authorized'::oauth_status,
                   oauth_authorize_url = $3, oauth_token_url = $4,
                   last_error_code = NULL, updated_at = now()
               WHERE resource_id = $1 AND user_id = $2`,
              [resourceId, userId, refreshed.discovery.authorizeUrl, refreshed.discovery.tokenUrl],
            )
          })
          accessToken = refreshed.tokens.access_token
          accessExpiresAt = nextExpiresAt ? nextExpiresAt.getTime() : null
          await this.writeMcpAudit({
            userId,
            action: 'mcp.oauth.refresh',
            result: 'success',
            target: snapshot.name,
            resourceId,
            metadata: {
              status: 'success',
              transport: snapshot.transport,
              auth_type: 'oauth2',
              duration_ms: Date.now() - refreshStarted,
            },
          })
        } catch (err) {
          void accessExpiresAt
          await this.withUserContext(userId, async (client) => {
            await client.query(
              `UPDATE mcp_servers
               SET oauth_status = 'error'::oauth_status, connection_status = 'error',
                   last_error_code = 'MCP_AUTH_FAILED', last_tested_at = now(), updated_at = now()
               WHERE resource_id = $1 AND user_id = $2`,
              [resourceId, userId],
            )
          })
          await this.clearMcpSession(userId, resourceId)
          await this.writeMcpAudit({
            userId,
            action: 'mcp.oauth.refresh',
            result: 'failed',
            target: snapshot.name,
            resourceId,
            metadata: {
              status: 'failed',
              transport: snapshot.transport,
              auth_type: 'oauth2',
              error_code: 'MCP_AUTH_FAILED',
              duration_ms: Date.now() - refreshStarted,
            },
          })
          void err
          throw new McpClientError(
            'MCP_AUTH_FAILED',
            'OAuth 授权已失效，请重新授权',
            'oauth_refresh_failed',
          )
        }
      }
      headers.authorization = `Bearer ${accessToken}`
    }
    const connect = await connectMcpServer({
      endpointUrl: snapshot.endpointUrl,
      transport: snapshot.transport,
      headers,
      ...(queryParam ? { queryParam } : {}),
      existingTools: snapshot.toolsCache,
      runtime: this.mcpRuntime,
    })
    await this.withUserContext(userId, async (client) => {
      await client.query(
        `UPDATE mcp_servers
         SET connection_status = 'connected',
             oauth_status = CASE WHEN auth_type = 'oauth2' THEN 'authorized'::oauth_status ELSE oauth_status END,
             tools_cache = $3::jsonb, tools_cached_at = now(),
             server_name = $4, server_protocol_version = $5,
             last_connected_at = now(), last_tested_at = now(), last_error_code = NULL,
             updated_at = now()
         WHERE resource_id = $1 AND user_id = $2`,
        [
          resourceId,
          userId,
          JSON.stringify(connect.tools),
          connect.serverName,
          connect.protocolVersion,
        ],
      )
    })
    await this.cacheMcpSession(userId, resourceId, connect.sessionId, connect.protocolVersion)
    return connect
  }

  private async recordMcpFailure(
    userId: string,
    resourceId: string,
    error: McpClientError,
  ): Promise<void> {
    await this.withUserContext(userId, async (client) => {
      await client.query(
        `UPDATE mcp_servers
         SET connection_status = 'error',
             oauth_status = CASE
               WHEN auth_type = 'oauth2' AND oauth_status IN ('authorized', 'error') AND $4::boolean
                 THEN 'error'::oauth_status
               ELSE oauth_status
             END,
             last_tested_at = now(), last_error_code = $3::text,
             tools_cache = CASE WHEN $3::text = 'MCP_TOOLS_EMPTY' THEN '[]'::jsonb ELSE tools_cache END,
             tools_cached_at = CASE WHEN $3::text = 'MCP_TOOLS_EMPTY' THEN now() ELSE tools_cached_at END,
             updated_at = now()
         WHERE resource_id = $1 AND user_id = $2`,
        [resourceId, userId, error.code, error.code === 'MCP_AUTH_FAILED'],
      )
    })
    await this.clearMcpSession(userId, resourceId)
  }

  private mcpErrorToAppError(error: McpClientError): AppError {
    if (error.code === 'MCP_TOOLS_EMPTY') {
      return new AppError(400, 'MCP_TOOLS_EMPTY', error.message)
    }
    if (error.code === 'VALIDATION_ERROR') {
      return new AppError(
        400,
        'VALIDATION_ERROR',
        error.message,
        error.reason ? { field: 'mcp.url', reason: error.reason } : undefined,
      )
    }
    return new AppError(502, error.code, error.message)
  }

  private toMcpClientError(err: unknown): McpClientError {
    if (err instanceof McpClientError) return err
    if (err instanceof McpOAuthError) return new McpClientError(err.code, err.message, err.reason)
    return classifyMcpError(err)
  }

  private resolveOAuthOrigin(context: ResourceRequestContext): string {
    const candidate = this.mcpRuntime.publicOrigin?.trim() || context.origin?.trim() || ''
    if (!candidate) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'OAuth 回调需要 HTTPS 站点域名，请配置站点域名后重试',
        {
          field: 'origin',
          reason: 'https_origin_required',
        },
      )
    }
    let url: URL
    try {
      url = new URL(candidate)
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'OAuth 回调站点域名格式不正确', {
        field: 'origin',
        reason: 'invalid_origin',
      })
    }
    if (
      url.protocol !== 'https:' ||
      url.username !== '' ||
      url.password !== '' ||
      url.pathname !== '/' ||
      url.search !== '' ||
      url.hash !== ''
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', 'OAuth 回调需要 HTTPS 站点域名', {
        field: 'origin',
        reason: 'https_origin_required',
      })
    }
    return url.origin
  }

  private oauthResultUrl(origin: string, result: 'success' | 'error'): string {
    return `${origin}/resources?tab=mcp&oauth=${result}`
  }

  private mcpFallback(snapshot?: {
    oauthAuthorizeUrl: string | null
    oauthTokenUrl: string | null
  }): { authorizeUrl: string; tokenUrl: string } | undefined {
    const authorizeUrl =
      this.mcpRuntime.oauthFallbackEndpoints?.authorizeUrl ??
      this.config.MCP_OAUTH_AUTHORIZE_URL ??
      snapshot?.oauthAuthorizeUrl ??
      undefined
    const tokenUrl =
      this.mcpRuntime.oauthFallbackEndpoints?.tokenUrl ??
      this.config.MCP_OAUTH_TOKEN_URL ??
      snapshot?.oauthTokenUrl ??
      undefined
    if (!authorizeUrl || !tokenUrl) return undefined
    return { authorizeUrl, tokenUrl }
  }

  private storedOAuthEndpoints(snapshot: {
    oauthAuthorizeUrl: string | null
    oauthTokenUrl: string | null
  }): { authorizeUrl?: string; tokenUrl?: string } | undefined {
    if (!snapshot.oauthAuthorizeUrl || !snapshot.oauthTokenUrl) return undefined
    return { authorizeUrl: snapshot.oauthAuthorizeUrl, tokenUrl: snapshot.oauthTokenUrl }
  }

  private async loadMcpOperationSnapshot(
    client: PoolClient,
    userId: string,
    resourceId: string,
  ): Promise<McpOperationSnapshot> {
    const result = await client.query<McpOperationRow>(
      `SELECT r.name, m.resource_id, m.transport, m.endpoint_url, m.auth_type,
              m.auth_location, m.auth_key_name, m.oauth_client_id, m.oauth_scopes,
              m.oauth_authorize_url, m.oauth_token_url, m.oauth_status, m.connection_status,
              m.tools_cache, m.tools_cached_at, m.server_name, m.server_protocol_version,
              m.last_error_code
       FROM resources r
       JOIN mcp_servers m ON m.resource_id = r.id
       WHERE r.id = $1 AND r.user_id = $2 AND r.type = 'mcp'`,
      [resourceId, userId],
    )
    const row = result.rows[0]
    if (!row) throw notFoundError()
    return {
      resourceId: row.resource_id,
      name: row.name,
      transport: row.transport,
      endpointUrl: row.endpoint_url,
      authType: row.auth_type,
      authLocation: row.auth_location,
      authKeyName: row.auth_key_name,
      oauthClientId: row.oauth_client_id,
      oauthScopes: row.oauth_scopes,
      oauthAuthorizeUrl: row.oauth_authorize_url,
      oauthTokenUrl: row.oauth_token_url,
      oauthStatus: row.oauth_status,
      connectionStatus: row.connection_status,
      toolsCache: parseMcpTools(row.tools_cache),
      serverName: row.server_name,
      serverProtocolVersion: row.server_protocol_version,
      lastErrorCode: row.last_error_code,
    }
  }

  private async loadMcpCredentialRows(
    client: PoolClient,
    userId: string,
    resourceId: string,
  ): Promise<Partial<Record<CredentialKind, McpCredentialRow>>> {
    const result = await client.query<McpCredentialRow & { kind: CredentialKind }>(
      `SELECT kind::text AS kind, ciphertext, iv, tag,
              dek_wrapped AS "dekWrapped", kms_key_id AS "kmsKeyId", expires_at
       FROM integration_credentials
       WHERE resource_id = $1 AND user_id = $2`,
      [resourceId, userId],
    )
    const map: Partial<Record<CredentialKind, McpCredentialRow>> = {}
    for (const row of result.rows) {
      if (
        row.kind === 'mcp_api_key' ||
        row.kind === 'mcp_client_secret' ||
        row.kind === 'mcp_access_token' ||
        row.kind === 'mcp_refresh_token'
      ) {
        map[row.kind] = {
          ciphertext: row.ciphertext,
          iv: row.iv,
          tag: row.tag,
          dekWrapped: row.dekWrapped,
          kmsKeyId: row.kmsKeyId,
          expires_at: row.expires_at,
        }
      }
    }
    return map
  }

  private async decryptStoredCredential(
    resourceId: string,
    kind: CredentialKind,
    row: StoredCredential | undefined,
  ): Promise<string> {
    if (!row) {
      throw new McpClientError(
        'MCP_AUTH_FAILED',
        'MCP 凭据未配置或已失效，请重新配置',
        'credential_missing',
      )
    }
    try {
      return await this.cipher.decrypt(resourceId, kind, row)
    } catch {
      throw new McpClientError(
        'MCP_AUTH_FAILED',
        'MCP 凭据无法解密，请重新保存凭据',
        'credential_unavailable',
      )
    }
  }

  private async decryptOptionalCredential(
    userId: string,
    resourceId: string,
    kind: CredentialKind,
  ): Promise<string | undefined> {
    const row = await this.withUserContext(userId, async (client) => {
      const result = await client.query<McpCredentialRow>(
        `SELECT ciphertext, iv, tag,
                dek_wrapped AS "dekWrapped", kms_key_id AS "kmsKeyId", expires_at
         FROM integration_credentials
         WHERE resource_id = $1 AND user_id = $2 AND kind = $3::integration_credential_kind`,
        [resourceId, userId, kind],
      )
      return result.rows[0]
    })
    if (!row) return undefined
    return this.cipher.decrypt(resourceId, kind, row)
  }

  private async cacheMcpSession(
    userId: string,
    resourceId: string,
    sessionId: string | null,
    protocolVersion: string | null,
  ): Promise<void> {
    const redis = this.mcpRuntime.redis
    if (!redis) return
    const key = `mcp:session:${userId}:${resourceId}`
    try {
      if (!sessionId) {
        await redis.del(key)
        return
      }
      await redis.set(
        key,
        JSON.stringify({ sessionId, protocolVersion }),
        'EX',
        MCP_SESSION_TTL_SECONDS,
      )
    } catch {
      // Session cache is an optimization only; the real connection result is already persisted.
    }
  }

  private async clearMcpSession(userId: string, resourceId: string): Promise<void> {
    const redis = this.mcpRuntime.redis
    if (!redis) return
    try {
      await redis.del(`mcp:session:${userId}:${resourceId}`)
    } catch {
      // best effort
    }
  }

  private async clearMcpRedisState(userId: string, resourceId: string): Promise<void> {
    const redis = this.mcpRuntime.redis
    if (!redis) return
    try {
      await redis.del(`mcp:session:${userId}:${resourceId}`)
      const indexKey = `mcp:oauth:states:${userId}:${resourceId}`
      const states = await redis.smembers(indexKey)
      if (states.length > 0) {
        await redis.del(...states.map((state) => `mcp:oauth:state:${state}`))
      }
      await redis.del(indexKey)
    } catch {
      // Redis cleanup is best effort; deletion of the resource and credentials is authoritative.
    }
  }

  private async writeMcpAudit(input: {
    userId: string
    action: string
    result: 'success' | 'failed'
    target: string
    resourceId: string
    context?: ResourceRequestContext
    metadata: Record<string, unknown>
  }): Promise<void> {
    try {
      await this.audit.log({
        userId: input.userId,
        category: '工具与外部服务',
        action: input.action,
        result: input.result,
        requestId: input.context?.requestId ?? randomUUID(),
        target: input.target,
        ip: input.context?.ip,
        userAgent: input.context?.userAgent,
        metadata: { resource_id: input.resourceId, ...input.metadata },
      })
    } catch {
      // Auditing failures must not mask the primary MCP operation outcome.
    }
  }

  private async loadMcpCleanupSnapshot(
    client: PoolClient,
    userId: string,
    resourceId: string,
  ): Promise<McpCleanupSnapshot | null> {
    const result = await client.query<{
      name: string
      resource_id: string
      transport: McpTransport
      endpoint_url: string
      auth_type: 'none' | 'api_key' | 'oauth2'
      oauth_client_id: string | null
      oauth_authorize_url: string | null
      oauth_token_url: string | null
    }>(
      `SELECT r.name, m.resource_id, m.transport, m.endpoint_url, m.auth_type,
              m.oauth_client_id, m.oauth_authorize_url, m.oauth_token_url
       FROM resources r
       JOIN mcp_servers m ON m.resource_id = r.id
       WHERE r.id = $1 AND r.user_id = $2 AND r.type = 'mcp'`,
      [resourceId, userId],
    )
    const row = result.rows[0]
    if (!row) return null
    const credentials = await this.loadMcpCredentialRows(client, userId, resourceId)
    return {
      resourceId: row.resource_id,
      name: row.name,
      transport: row.transport,
      endpointUrl: row.endpoint_url,
      authType: row.auth_type,
      oauthClientId: row.oauth_client_id,
      oauthAuthorizeUrl: row.oauth_authorize_url,
      oauthTokenUrl: row.oauth_token_url,
      credentials,
    }
  }

  private async cleanupDeletedMcp(
    userId: string,
    snapshot: McpCleanupSnapshot,
    context: ResourceRequestContext,
  ): Promise<void> {
    await this.clearMcpRedisState(userId, snapshot.resourceId)
    if (snapshot.authType !== 'oauth2') return
    let result: RevokeMcpOAuthResult
    let tokenCount = 0
    try {
      const tokens: Array<{ token: string; hint: 'access_token' | 'refresh_token' }> = []
      for (const [kind, hint] of [
        ['mcp_access_token', 'access_token'],
        ['mcp_refresh_token', 'refresh_token'],
      ] as const) {
        const row = snapshot.credentials[kind]
        if (!row) continue
        try {
          tokens.push({ token: await this.cipher.decrypt(snapshot.resourceId, kind, row), hint })
        } catch {
          // Credential unavailable: skip revocation for this token.
        }
      }
      tokenCount = tokens.length
      if (!snapshot.oauthClientId) {
        result = {
          attempted: false,
          ok: false,
          skippedReason: 'client_id_missing',
          errorCode: 'REVOCATION_FAILED',
        }
      } else if (tokens.length === 0) {
        result = { attempted: false, ok: true, skippedReason: 'no_token' }
      } else {
        let clientSecret: string | undefined
        const secretRow = snapshot.credentials.mcp_client_secret
        if (secretRow) {
          try {
            clientSecret = await this.cipher.decrypt(
              snapshot.resourceId,
              'mcp_client_secret',
              secretRow,
            )
          } catch {
            clientSecret = undefined
          }
        }
        result = await revokeMcpOAuthTokens({
          serverUrl: snapshot.endpointUrl,
          tokens,
          clientId: snapshot.oauthClientId,
          ...(clientSecret ? { clientSecret } : {}),
          storedEndpoints: this.storedOAuthEndpoints(snapshot),
          runtime: this.mcpRuntime,
          fallback: this.mcpFallback(snapshot),
        })
      }
    } catch {
      result = { attempted: true, ok: false, errorCode: 'REVOCATION_FAILED' }
    }
    await this.writeMcpAudit({
      userId,
      action: 'mcp.oauth.revoke',
      result: result.ok ? 'success' : 'failed',
      target: snapshot.name,
      resourceId: snapshot.resourceId,
      context,
      metadata: {
        status: result.ok ? 'success' : 'failed',
        transport: snapshot.transport,
        auth_type: 'oauth2',
        attempted: result.attempted,
        token_count: tokenCount,
        ...(result.skippedReason ? { skipped_reason: result.skippedReason } : {}),
        ...(result.errorCode ? { error_code: result.errorCode } : {}),
      },
    })
  }

  async getResource(userId: string, resourceId: string): Promise<ResourceView> {
    if (!isUuid(resourceId)) throw notFoundError()
    return this.withUserContext(userId, (client) =>
      this.loadSingleResource(client, userId, resourceId, true),
    )
  }

  async listResourceVersions(
    userId: string,
    resourceId: string,
  ): Promise<{ items: ResourceVersionSummaryView[] }> {
    if (!isUuid(resourceId)) throw notFoundError()
    return this.withUserContext(userId, async (client) => {
      const current = await this.loadPromptResourceForVersions(client, userId, resourceId)
      const rows = await client.query<{
        version: number
        name: string
        content: string
        created_at: Date | string
      }>(
        `SELECT version, name, content, created_at
         FROM resource_versions
         WHERE resource_id = $1 AND user_id = $2
         ORDER BY version DESC`,
        [resourceId, userId],
      )
      return {
        items: rows.rows.map((row) => ({
          version: row.version,
          created_at: iso(row.created_at),
          is_current: row.version === current.version,
          name: row.name,
          preview: versionPreview(row.content),
        })),
      }
    })
  }

  async getResourceVersion(
    userId: string,
    resourceId: string,
    rawVersion: string,
  ): Promise<ResourceVersionDetailView> {
    if (!isUuid(resourceId)) throw notFoundError()
    const version = /^\d+$/.test(rawVersion) ? Number(rawVersion) : 0
    if (!Number.isInteger(version) || version < 1) {
      throw new AppError(404, 'NOT_FOUND', '版本不存在或无权访问')
    }
    return this.withUserContext(userId, async (client) => {
      const current = await this.loadPromptResourceForVersions(client, userId, resourceId)
      const res = await client.query<{
        version: number
        name: string
        description: string | null
        content: string
        created_at: Date | string
      }>(
        `SELECT version, name, description, content, created_at
         FROM resource_versions
         WHERE resource_id = $1 AND user_id = $2 AND version = $3`,
        [resourceId, userId, version],
      )
      const row = res.rows[0]
      if (!row) throw new AppError(404, 'NOT_FOUND', '版本不存在或无权访问')
      return {
        version: row.version,
        name: row.name,
        description: row.description,
        content: row.content,
        created_at: iso(row.created_at),
        is_current: row.version === current.version,
      }
    })
  }

  private async loadPromptResourceForVersions(
    client: PoolClient,
    userId: string,
    resourceId: string,
  ): Promise<{ id: string; version: number }> {
    const res = await client.query<{ id: string; type: string; version: number }>(
      `SELECT id, type::text AS type, version
       FROM resources
       WHERE id = $1 AND user_id = $2`,
      [resourceId, userId],
    )
    const row = res.rows[0]
    if (!row) throw notFoundError()
    if (row.type !== 'prompt') {
      throw validationError('type', 'unsupported_type', '仅提示词模板支持版本历史')
    }
    return row
  }

  private async createContentResource(
    userId: string,
    rawBody: unknown,
    context: ResourceRequestContext,
  ): Promise<ResourceView> {
    const parsed = resourceCreateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const type = ensureSupportedResourceType(parsed.data.type)
    if (type !== 'skill' && type !== 'prompt') throw notFoundError()
    const nameResult = validateResourceName(parsed.data.name)
    if (!nameResult.ok) throw issueError(nameResult.issue)
    const descriptionResult = normalizeResourceDescription(parsed.data.description)
    if (!descriptionResult.ok) throw issueError(descriptionResult.issue)
    const contentResult = validateResourceContent(type, parsed.data.content)
    if (!contentResult.ok) throw issueError(contentResult.issue)
    const status: ResourceStatus = parsed.data.status ?? 'enabled'
    const resource = await this.withUserContext(userId, async (client) => {
      const inserted = await client.query<{ id: string; version: number }>(
        `INSERT INTO resources (user_id, type, name, description, content, status)
         VALUES ($1, $2::resource_type, $3, $4, $5, $6::resource_status)
         RETURNING id, version`,
        [userId, type, nameResult.value, descriptionResult.value, contentResult.value, status],
      )
      const created = inserted.rows[0]!
      if (type === 'prompt') {
        await appendResourceVersion(client, userId, {
          resourceId: created.id,
          version: created.version,
          name: nameResult.value,
          description: descriptionResult.value,
          content: contentResult.value,
        })
      }
      return this.loadSingleResource(client, userId, created.id, true)
    }).catch((err: unknown) => {
      if (isUniqueViolation(err)) throw duplicateNameError(type)
      throw err
    })
    await this.logResourceCreate(userId, resource, context)
    return resource
  }

  private async createToolResource(
    userId: string,
    rawBody: unknown,
    context: ResourceRequestContext,
  ): Promise<ResourceView> {
    const parsed = toolCreateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const { name, description } = validateToolNameAndDescription(
      parsed.data.name,
      parsed.data.description,
    )
    const config = await this.prepareToolCreate(parsed.data)
    assertToolDefinitionLimits(config.definitions)
    const credentialConfigured = config.auth.value !== null
    const requestedStatus = parsed.data.status ?? 'enabled'
    const effectiveStatus = validateToolStatusForCredential(
      config.auth.type,
      credentialConfigured,
      requestedStatus,
      false,
    )
    const resource = await this.withUserContext(userId, async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO resources (user_id, type, name, description, content, status)
         VALUES ($1, 'tool', $2, $3, NULL, $4::resource_status)
         RETURNING id`,
        [userId, name, description, effectiveStatus],
      )
      const resourceId = inserted.rows[0]!.id
      await client.query(
        `INSERT INTO tools
           (resource_id, user_id, kind, source_type, source_url, base_url, openapi_schema,
            builtin_adapter, auth_type, auth_location, auth_key_name, tool_definitions,
            last_test_status)
         VALUES ($1, $2, $3::tool_kind, $4::tool_source_type, $5, $6, $7::jsonb,
                 $8, $9::tool_auth_type, $10::auth_location, $11, $12::jsonb, 'untested')`,
        [
          resourceId,
          userId,
          config.kind,
          config.sourceType,
          config.sourceUrl,
          config.baseUrl,
          config.openapiSchema === null ? null : JSON.stringify(config.openapiSchema),
          config.builtinAdapter,
          config.auth.type,
          config.auth.location,
          config.auth.key_name,
          JSON.stringify(config.definitions),
        ],
      )
      if (config.auth.value !== null && toolCredentialKind(config.auth.type)) {
        await this.upsertCredential(client, userId, resourceId, 'tool_api_key', config.auth.value)
      }
      return this.loadSingleResource(client, userId, resourceId, true)
    }).catch((err: unknown) => {
      if (isUniqueViolation(err)) throw duplicateNameError('tool')
      throw err
    })
    await this.logResourceCreate(userId, resource, context)
    return resource
  }

  private async createMcpResource(
    userId: string,
    rawBody: unknown,
    context: ResourceRequestContext,
  ): Promise<ResourceView> {
    const parsed = mcpCreateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const { name, description } = validateToolNameAndDescription(
      parsed.data.name,
      parsed.data.description,
    )
    const url = validateIntegrationUrl(parsed.data.url, 'url')
    const transport: McpTransport = parsed.data.transport ?? 'streamable_http'
    const auth = normalizeMcpAuth(parsed.data.auth)
    const oauthStatus = auth.type === 'oauth2' ? 'pending' : 'not_required'
    const resource = await this.withUserContext(userId, async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO resources (user_id, type, name, description, content, status)
         VALUES ($1, 'mcp', $2, $3, NULL, 'enabled')
         RETURNING id`,
        [userId, name, description],
      )
      const resourceId = inserted.rows[0]!.id
      await client.query(
        `INSERT INTO mcp_servers
           (resource_id, user_id, transport, endpoint_url, auth_type, auth_location,
            auth_key_name, oauth_client_id, oauth_scopes, oauth_status, connection_status,
            tools_cache)
         VALUES ($1, $2, $3::mcp_transport, $4, $5::mcp_auth_type, $6::auth_location,
                 $7, $8, $9, $10::oauth_status, 'pending', '[]'::jsonb)`,
        [
          resourceId,
          userId,
          transport,
          url,
          auth.type,
          auth.location,
          auth.key_name,
          auth.client_id,
          auth.scopes,
          oauthStatus,
        ],
      )
      const credentialKind = mcpCredentialKind(auth.type)
      if (auth.value !== null && credentialKind) {
        await this.upsertCredential(client, userId, resourceId, credentialKind, auth.value)
      }
      return this.loadSingleResource(client, userId, resourceId, true)
    }).catch((err: unknown) => {
      if (isUniqueViolation(err)) throw duplicateNameError('mcp')
      throw err
    })
    await this.logResourceCreate(userId, resource, context)
    return resource
  }

  private async logResourceCreate(
    userId: string,
    resource: ResourceView,
    context: ResourceRequestContext,
  ): Promise<void> {
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'resource.create',
      result: 'success',
      requestId: context.requestId,
      target: resource.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        resource_id: resource.id,
        resource_type: resource.type,
        ...(resource.tool ? { tool_kind: resource.tool.tool_kind } : {}),
      },
    })
  }

  async createResource(
    userId: string,
    rawBody: unknown,
    context: ResourceRequestContext,
  ): Promise<ResourceView> {
    if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
      throw validationError('body', 'invalid_type', '请求体必须为对象')
    }
    assertRawResourceTypeSupported(rawBody)
    const basic = resourceCreateStrictSchema.safeParse(rawBody)
    if (!basic.success) throw zodError(basic.error)
    const type = basic.data.type
    if (typeof type !== 'string') {
      throw validationError('type', 'required', '请选择资源类型')
    }
    ensureSupportedResourceType(type)
    if (type === 'skill' || type === 'prompt') {
      return this.createContentResource(userId, rawBody, context)
    }
    if (type === 'tool') return this.createToolResource(userId, rawBody, context)
    return this.createMcpResource(userId, rawBody, context)
  }

  private async updateContentResource(
    client: PoolClient,
    userId: string,
    resourceId: string,
    current: BaseResourceRow,
    input: {
      name?: string
      description?: string | null
      content?: string
      status?: ResourceStatus
    },
    changedFields: string[],
    expectedVersion: number | null,
  ): Promise<ResourceView> {
    const type = current.type === 'skill' || current.type === 'prompt' ? current.type : 'skill'
    let nextName = current.name
    if (input.name !== undefined) {
      const nameResult = validateResourceName(input.name)
      if (!nameResult.ok) throw issueError(nameResult.issue)
      nextName = nameResult.value
    }
    let nextDescription = current.description
    if (input.description !== undefined) {
      const descriptionResult = normalizeResourceDescription(input.description)
      if (!descriptionResult.ok) throw issueError(descriptionResult.issue)
      nextDescription = descriptionResult.value
    }
    let nextContent = current.content
    if (input.content !== undefined) {
      const contentResult = validateResourceContent(type, input.content)
      if (!contentResult.ok) throw issueError(contentResult.issue)
      nextContent = contentResult.value
    }
    const sets: string[] = []
    const values: unknown[] = []
    const add = (column: string, value: unknown, cast = ''): void => {
      values.push(value)
      sets.push(`${column} = $${values.length}${cast}`)
    }
    if (input.name !== undefined) add('name', nextName)
    if (input.description !== undefined) add('description', nextDescription)
    if (input.content !== undefined) add('content', nextContent)
    if (input.status !== undefined) add('status', input.status, '::resource_status')
    const isPrompt = type === 'prompt'
    const contentChanged =
      input.name !== undefined || input.description !== undefined || input.content !== undefined
    if (!isPrompt || contentChanged) sets.push('version = version + 1')
    sets.push('updated_at = now()')
    values.push(resourceId, userId)
    let where = `id = $${values.length - 1} AND user_id = $${values.length}`
    if (isPrompt && expectedVersion !== null) {
      values.push(expectedVersion)
      where += ` AND version = $${values.length}`
    }
    let rowCount = 0
    try {
      const updated = await client.query(
        `UPDATE resources SET ${sets.join(', ')} WHERE ${where}`,
        values,
      )
      rowCount = updated.rowCount ?? 0
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateNameError(type)
      throw err
    }
    if (isPrompt && rowCount === 0) throw resourceVersionConflictError(current.version)
    if (isPrompt && contentChanged) {
      if (nextContent === null) throw new Error('prompt resource content is required')
      await appendResourceVersion(client, userId, {
        resourceId,
        version: current.version + 1,
        name: nextName,
        description: nextDescription,
        content: nextContent,
      })
    }
    void changedFields
    return this.loadSingleResource(client, userId, resourceId, true)
  }

  private async updateToolResource(
    client: PoolClient,
    userId: string,
    resourceId: string,
    current: BaseResourceRow,
    input: {
      name?: string
      description?: string | null
      status?: ResourceStatus
      tool?: ToolPatchInput
      content?: unknown
      mcp?: unknown
    },
    changedFields: string[],
  ): Promise<ResourceView> {
    if (input.content !== undefined) {
      throw validationError('content', 'unsupported_field', '工具资源不支持 content 字段')
    }
    if (input.mcp !== undefined) {
      throw validationError('mcp', 'unsupported_field', '工具资源不支持 mcp 配置')
    }
    const extRes = await client.query<ToolExtensionRow>(
      `SELECT resource_id, kind::text AS kind, source_type::text AS source_type,
              source_url, base_url, openapi_schema, builtin_adapter,
              auth_type::text AS auth_type, auth_location::text AS auth_location,
              auth_key_name, tool_definitions, last_test_status::text AS last_test_status,
              last_tested_at, last_error_code
       FROM tools WHERE resource_id = $1 AND user_id = $2 FOR UPDATE`,
      [resourceId, userId],
    )
    const ext = extRes.rows[0]
    if (!ext) throw notFoundError()
    let nextName = current.name
    if (input.name !== undefined) {
      const result = validateResourceName(input.name)
      if (!result.ok) throw issueError(result.issue)
      nextName = result.value
    }
    let nextDescription = current.description
    if (input.description !== undefined) {
      const result = normalizeResourceDescription(input.description)
      if (!result.ok) throw issueError(result.issue)
      nextDescription = result.value
    }
    const patch = input.tool
    if (patch && Object.keys(patch).length === 0) {
      throw validationError('tool', 'empty', '请至少提供一个工具配置字段')
    }
    const kind = ext.kind
    let nextSourceType = ext.source_type
    let nextSourceUrl = ext.source_url
    let nextBaseUrl = ext.base_url
    let nextSchema = ext.openapi_schema as Record<string, unknown> | null
    let nextDefinitions = parseDefinitions(ext.tool_definitions)
    let nextBuiltinAdapter = ext.builtin_adapter
    let nextAuth: ToolAuthConfig = {
      type: ext.auth_type,
      location: ext.auth_location,
      key_name: ext.auth_key_name,
      value: null,
    }
    if (patch?.auth !== undefined) {
      nextAuth = normalizeToolAuth(patch.auth)
      if (kind === 'builtin' && nextAuth.type !== 'api_key') {
        throw validationError(
          'auth.type',
          'builtin_requires_api_key',
          '内置网页搜索仅支持 API Key 鉴权',
        )
      }
      if (kind === 'sandbox' && nextAuth.type !== 'none') {
        throw validationError('auth.type', 'sandbox_no_auth', '沙箱工具不支持配置鉴权凭据')
      }
      if (nextAuth.type === 'none') {
        await this.deleteCredentials(client, userId, resourceId, ['tool_api_key'])
      } else if (nextAuth.value !== null) {
        await this.upsertCredential(client, userId, resourceId, 'tool_api_key', nextAuth.value)
      }
    } else if (patch && (patch.schema_text !== undefined || patch.source_url !== undefined)) {
      if (kind === 'builtin' || kind === 'sandbox') {
        throw validationError('tool', 'unsupported_field', '内置或沙箱工具不支持修改文档地址')
      }
    }
    if (patch) {
      if (kind === 'builtin' || kind === 'sandbox') {
        if (
          patch.source_url !== undefined ||
          patch.schema_text !== undefined ||
          patch.base_url !== undefined ||
          patch.tools !== undefined
        ) {
          throw validationError(
            'tool',
            'unsupported_field',
            '内置或沙箱工具不支持修改端点或工具定义',
          )
        }
      } else if (kind === 'custom') {
        if (patch.source_url !== undefined || patch.schema_text !== undefined) {
          throw validationError(
            'schema_text',
            'unsupported_field',
            '自定义工具不支持 OpenAPI 文档导入',
          )
        }
        if (patch.base_url !== undefined) nextBaseUrl = normalizeBaseUrl(patch.base_url)
        if (patch.tools !== undefined) {
          nextDefinitions = normalizeCustomDefinitions(patch.tools)
        }
      } else {
        if (patch.tools !== undefined) {
          throw validationError('tools', 'unsupported_field', 'OpenAPI 工具不支持手动 tools 定义')
        }
        const schemaTextChanged = patch.schema_text !== undefined
        const sourceUrlChanged = patch.source_url !== undefined && patch.source_url !== null
        if (schemaTextChanged && sourceUrlChanged) {
          throw validationError(
            'schema_text',
            'ambiguous_source',
            'OpenAPI 原文与文档地址只能提供其一',
          )
        }
        if (schemaTextChanged) {
          const parsed = await parseOpenApiDocument(patch.schema_text!, {
            baseUrl: patch.base_url ?? nextBaseUrl ?? null,
          })
          nextSourceType = 'openapi_paste'
          nextSourceUrl = null
          nextBaseUrl = parsed.baseUrl
          nextSchema = parsed.normalizedDocument
          nextDefinitions = parsed.definitions
        } else if (sourceUrlChanged) {
          const url = validateIntegrationUrl(patch.source_url!, 'source_url')
          const text = await this.fetchOpenApiFromUrl(url)
          const parsed = await parseOpenApiDocument(text, {
            baseUrl: patch.base_url ?? nextBaseUrl ?? null,
            sourceUrl: url,
          })
          nextSourceType = 'openapi_url'
          nextSourceUrl = url
          nextBaseUrl = parsed.baseUrl
          nextSchema = parsed.normalizedDocument
          nextDefinitions = parsed.definitions
        } else if (patch.base_url !== undefined) {
          nextBaseUrl = normalizeBaseUrl(patch.base_url)
          if (nextBaseUrl === null)
            throw validationError('base_url', 'required', '请填写 HTTPS Base URL')
        }
      }
    }
    if (kind === 'builtin') nextBuiltinAdapter = 'web_search'
    if (kind === 'sandbox') nextBuiltinAdapter = 'code_runner'
    assertToolDefinitionLimits(nextDefinitions)
    const credKind = toolCredentialKind(nextAuth.type)
    const credentialConfigured = await this.hasActiveCredential(
      client,
      userId,
      resourceId,
      credKind,
    )
    let nextStatus: ResourceStatus = input.status ?? current.status
    if (input.status !== undefined) {
      nextStatus = validateToolStatusForCredential(
        nextAuth.type,
        credentialConfigured,
        input.status,
        true,
      )
    } else if (nextStatus === 'enabled' && nextAuth.type !== 'none' && !credentialConfigured) {
      nextStatus = 'disabled'
    }
    try {
      await client.query(
        `UPDATE resources
         SET name = $1, description = $2, status = $3::resource_status,
             version = version + 1, updated_at = now()
         WHERE id = $4 AND user_id = $5`,
        [nextName, nextDescription, nextStatus, resourceId, userId],
      )
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateNameError('tool')
      throw err
    }
    await client.query(
      `UPDATE tools
       SET source_type = $1::tool_source_type, source_url = $2, base_url = $3,
           openapi_schema = $4::jsonb, builtin_adapter = $5, auth_type = $6::tool_auth_type,
           auth_location = $7::auth_location, auth_key_name = $8,
           tool_definitions = $9::jsonb, updated_at = now()
       WHERE resource_id = $10 AND user_id = $11`,
      [
        nextSourceType,
        nextSourceUrl,
        nextBaseUrl,
        nextSchema === null ? null : JSON.stringify(nextSchema),
        nextBuiltinAdapter,
        nextAuth.type,
        nextAuth.location,
        nextAuth.key_name,
        JSON.stringify(nextDefinitions),
        resourceId,
        userId,
      ],
    )
    void changedFields
    return this.loadSingleResource(client, userId, resourceId, true)
  }

  private async updateMcpResource(
    client: PoolClient,
    userId: string,
    resourceId: string,
    current: BaseResourceRow,
    input: {
      name?: string
      description?: string | null
      status?: ResourceStatus
      mcp?: McpPatchInput
      content?: unknown
      tool?: unknown
    },
    changedFields: string[],
  ): Promise<ResourceView> {
    if (input.status !== undefined) {
      throw validationError(
        'status',
        'mcp_status_immutable',
        '外部服务状态由连接状态决定，不能手动启用或停用',
      )
    }
    if (input.content !== undefined) {
      throw validationError('content', 'unsupported_field', '外部服务不支持 content 字段')
    }
    if (input.tool !== undefined) {
      throw validationError('tool', 'unsupported_field', '外部服务不支持 tool 配置')
    }
    const extRes = await client.query<McpExtensionRow>(
      `SELECT resource_id, transport::text AS transport, endpoint_url,
              auth_type::text AS auth_type, auth_location::text AS auth_location,
              auth_key_name, oauth_client_id, oauth_scopes,
              oauth_status::text AS oauth_status, connection_status::text AS connection_status,
              tools_cache, tools_cached_at, server_name, server_protocol_version,
              last_connected_at, last_error_code
       FROM mcp_servers WHERE resource_id = $1 AND user_id = $2 FOR UPDATE`,
      [resourceId, userId],
    )
    const ext = extRes.rows[0]
    if (!ext) throw notFoundError()
    let nextName = current.name
    if (input.name !== undefined) {
      const result = validateResourceName(input.name)
      if (!result.ok) throw issueError(result.issue)
      nextName = result.value
    }
    let nextDescription = current.description
    if (input.description !== undefined) {
      const result = normalizeResourceDescription(input.description)
      if (!result.ok) throw issueError(result.issue)
      nextDescription = result.value
    }
    const patch = input.mcp
    if (patch && Object.keys(patch).length === 0) {
      throw validationError('mcp', 'empty', '请至少提供一个外部服务配置字段')
    }
    let nextTransport = ext.transport
    let nextUrl = ext.endpoint_url
    let nextAuth: McpAuthConfig = {
      type: ext.auth_type,
      location: ext.auth_location,
      key_name: ext.auth_key_name,
      value: null,
      client_id: ext.oauth_client_id,
      scopes: ext.oauth_scopes,
    }
    let nextTools = parseMcpTools(ext.tools_cache)
    let configChanged = false
    let authChanged = false
    if (patch?.transport !== undefined && patch.transport !== nextTransport) {
      nextTransport = patch.transport
      configChanged = true
    }
    if (patch?.url !== undefined) {
      const normalized = validateIntegrationUrl(patch.url, 'url')
      if (normalized !== nextUrl) {
        nextUrl = normalized
        configChanged = true
      }
    }
    if (patch?.auth !== undefined) {
      const parsedAuth = normalizeMcpAuth(patch.auth)
      const typeChanged = parsedAuth.type !== ext.auth_type
      const locationChanged =
        parsedAuth.location !== ext.auth_location || parsedAuth.key_name !== ext.auth_key_name
      const clientChanged =
        parsedAuth.client_id !== ext.oauth_client_id || parsedAuth.scopes !== ext.oauth_scopes
      authChanged = typeChanged || locationChanged || clientChanged || parsedAuth.value !== null
      if (typeChanged) configChanged = true
      if (typeChanged) {
        const obsolete: CredentialKind[] =
          parsedAuth.type === 'api_key'
            ? ['mcp_client_secret', 'mcp_access_token', 'mcp_refresh_token']
            : parsedAuth.type === 'oauth2'
              ? ['mcp_api_key']
              : ['mcp_api_key', 'mcp_client_secret', 'mcp_access_token', 'mcp_refresh_token']
        await this.deleteCredentials(client, userId, resourceId, obsolete)
      } else if (parsedAuth.type === 'none') {
        await this.deleteCredentials(client, userId, resourceId)
      } else if (
        parsedAuth.type === 'oauth2' &&
        (parsedAuth.client_id !== ext.oauth_client_id ||
          parsedAuth.scopes !== ext.oauth_scopes ||
          parsedAuth.value !== null)
      ) {
        // Changing OAuth client configuration invalidates previously issued tokens.
        await this.deleteCredentials(client, userId, resourceId, [
          'mcp_access_token',
          'mcp_refresh_token',
        ])
      }
      const kind = mcpCredentialKind(parsedAuth.type)
      if (parsedAuth.value !== null && kind) {
        await this.upsertCredential(client, userId, resourceId, kind, parsedAuth.value)
      }
      nextAuth = parsedAuth
    }
    if (patch?.tools !== undefined) {
      const cacheByName = new Map(nextTools.map((tool) => [tool.name, tool]))
      const seen = new Set<string>()
      const nextCache = nextTools.map((tool) => ({ ...tool }))
      for (const update of patch.tools) {
        if (seen.has(update.name)) {
          throw validationError('mcp.tools', 'duplicate_tool', '工具名不能重复')
        }
        seen.add(update.name)
        if (!cacheByName.has(update.name)) {
          throw validationError('mcp.tools', 'unknown_tool', '只能更新已发现工具的启用状态')
        }
        const target = nextCache.find((tool) => tool.name === update.name)
        if (target) target.enabled = update.enabled
      }
      nextTools = nextCache
    }
    let nextOauthStatus = ext.oauth_status
    let nextConnectionStatus = ext.connection_status
    let nextClientId = nextAuth.client_id
    let nextScopes = nextAuth.scopes
    if (authChanged || configChanged) {
      nextConnectionStatus = 'pending'
      nextOauthStatus = nextAuth.type === 'oauth2' ? 'pending' : 'not_required'
      if (authChanged) {
        // keep client id/scopes from parsed auth; switching types clears obsolete data
        if (nextAuth.type !== 'oauth2') {
          nextClientId = null
          nextScopes = null
        }
      }
    }
    if (configChanged) {
      nextTools = []
    }
    await client.query(
      `UPDATE resources
       SET name = $1, description = $2, status = 'enabled',
           version = version + 1, updated_at = now()
       WHERE id = $3 AND user_id = $4`,
      [nextName, nextDescription, resourceId, userId],
    )
    await client.query(
      `UPDATE mcp_servers
       SET transport = $1::mcp_transport, endpoint_url = $2,
           auth_type = $3::mcp_auth_type, auth_location = $4::auth_location,
           auth_key_name = $5, oauth_client_id = $6, oauth_scopes = $7,
           oauth_authorize_url = CASE WHEN $8 THEN NULL ELSE oauth_authorize_url END,
           oauth_token_url = CASE WHEN $8 THEN NULL ELSE oauth_token_url END,
           oauth_status = $9::oauth_status, connection_status = $10::mcp_connection_status,
           tools_cache = $11::jsonb,
           tools_cached_at = CASE WHEN $12 THEN NULL ELSE tools_cached_at END,
           server_name = CASE WHEN $12 THEN NULL ELSE server_name END,
           server_protocol_version = CASE WHEN $12 THEN NULL ELSE server_protocol_version END,
           last_connected_at = CASE WHEN $8 THEN NULL ELSE last_connected_at END,
           last_error_code = CASE WHEN $8 THEN NULL ELSE last_error_code END,
           updated_at = now()
       WHERE resource_id = $13 AND user_id = $14`,
      [
        nextTransport,
        nextUrl,
        nextAuth.type,
        nextAuth.location,
        nextAuth.key_name,
        nextClientId,
        nextScopes,
        authChanged,
        nextOauthStatus,
        nextConnectionStatus,
        JSON.stringify(nextTools),
        configChanged,
        resourceId,
        userId,
      ],
    )
    void changedFields
    return this.loadSingleResource(client, userId, resourceId, true)
  }

  async updateResource(
    userId: string,
    resourceId: string,
    rawBody: unknown,
    ifMatch: string | undefined,
    context: ResourceRequestContext,
  ): Promise<ResourceView> {
    if (!isUuid(resourceId)) throw notFoundError()
    const parsed = resourceUpdateStrictSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    if (input.type !== undefined) {
      throw validationError('type', 'immutable', '资源类型创建后不可修改')
    }
    const headerVersion = parseResourceVersionHeader(ifMatch)
    const bodyVersions = [input.version, input.expected_version].filter(
      (value): value is number => value !== undefined,
    )
    if (new Set(bodyVersions).size > 1) {
      throw validationError('expected_version', 'mismatch', '版本参数不一致')
    }
    if (headerVersion !== null && bodyVersions.some((value) => value !== headerVersion)) {
      throw validationError('version', 'mismatch', '版本参数不一致')
    }
    const expectedVersion = headerVersion ?? bodyVersions[0] ?? null
    const changedFields = (
      ['name', 'description', 'content', 'status', 'tool', 'mcp'] as const
    ).filter((key) => input[key] !== undefined)
    if (changedFields.length === 0) {
      throw validationError('body', 'empty', '至少提供一个可更新字段')
    }
    const result = await this.withUserContext(userId, async (client) => {
      const currentRes = await client.query<BaseResourceRow>(
        `SELECT ${BASE_COLUMNS}
         FROM resources r WHERE r.id = $1 AND r.user_id = $2 FOR UPDATE`,
        [resourceId, userId],
      )
      const current = currentRes.rows[0]
      if (!current) throw notFoundError()
      if (
        current.type !== 'prompt' &&
        expectedVersion !== null &&
        current.version !== expectedVersion
      ) {
        throw new AppError(409, 'CONFLICT', '资源已被其他操作修改，请刷新后重试', {
          field: 'version',
          current: current.version,
        })
      }
      if (current.type === 'skill' || current.type === 'prompt') {
        if (input.tool !== undefined) {
          throw validationError('tool', 'unsupported_field', '技能与提示词不支持工具专属配置')
        }
        if (input.mcp !== undefined) {
          throw validationError('mcp', 'unsupported_field', '技能与提示词不支持外部服务专属配置')
        }
        return this.updateContentResource(
          client,
          userId,
          resourceId,
          current,
          input,
          changedFields,
          expectedVersion,
        )
      }
      if (current.type === 'tool') {
        if (input.content !== undefined) {
          throw validationError('content', 'unsupported_field', '工具资源不支持 content 字段')
        }
        if (input.mcp !== undefined) {
          throw validationError('mcp', 'unsupported_field', '工具资源不支持 mcp 配置')
        }
        let toolPatch: ToolPatchInput | undefined
        if (input.tool !== undefined) {
          const toolParsed = toolPatchSchema.safeParse(input.tool)
          if (!toolParsed.success) throw zodError(toolParsed.error)
          toolPatch = toolParsed.data
        }
        return this.updateToolResource(
          client,
          userId,
          resourceId,
          current,
          {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(toolPatch !== undefined ? { tool: toolPatch } : {}),
          },
          changedFields,
        )
      }
      if (input.content !== undefined) {
        throw validationError('content', 'unsupported_field', '外部服务不支持 content 字段')
      }
      if (input.tool !== undefined) {
        throw validationError('tool', 'unsupported_field', '外部服务不支持 tool 配置')
      }
      let mcpPatch: McpPatchInput | undefined
      if (input.mcp !== undefined) {
        const mcpParsed = mcpPatchSchema.safeParse(input.mcp)
        if (!mcpParsed.success) throw zodError(mcpParsed.error)
        mcpPatch = mcpParsed.data
      }
      return this.updateMcpResource(
        client,
        userId,
        resourceId,
        current,
        {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(mcpPatch !== undefined ? { mcp: mcpPatch } : {}),
        },
        changedFields,
      )
    })
    if (result.type === 'mcp' && input.mcp !== undefined) {
      await this.clearMcpRedisState(userId, resourceId)
    }
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'resource.update',
      result: 'success',
      requestId: context.requestId,
      target: result.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        resource_id: result.id,
        resource_type: result.type,
        changed_fields: changedFields,
      },
    })
    return result
  }

  async deleteResource(
    userId: string,
    resourceId: string,
    context: ResourceRequestContext,
  ): Promise<void> {
    if (!isUuid(resourceId)) throw notFoundError()
    let cleanup: McpCleanupSnapshot | null = null
    const result = await this.withUserContext(userId, async (client) => {
      const currentRes = await client.query<BaseResourceRow>(
        `SELECT ${BASE_COLUMNS}
         FROM resources r WHERE r.id = $1 AND r.user_id = $2 FOR UPDATE`,
        [resourceId, userId],
      )
      const current = currentRes.rows[0]
      if (!current) throw notFoundError()
      const type = ensureSupportedResourceType(current.type)
      if (type === 'mcp') {
        cleanup = await this.loadMcpCleanupSnapshot(client, userId, resourceId)
      }
      let unbound = 0
      if (type === 'skill') {
        const refs = await client.query<{ id: string }>(
          `SELECT id FROM agents WHERE user_id = $1 AND $2::uuid = ANY(skill_ids)
           ORDER BY id FOR UPDATE`,
          [userId, resourceId],
        )
        if (refs.rows.length > 0) {
          await client.query(
            `UPDATE agents SET skill_ids = array_remove(skill_ids, $1::uuid),
               version = version + 1, updated_at = now()
             WHERE user_id = $2 AND $1::uuid = ANY(skill_ids)`,
            [resourceId, userId],
          )
        }
        unbound = refs.rows.length
      } else if (type === 'prompt') {
        const refs = await client.query<{ id: string }>(
          `SELECT id FROM agents WHERE user_id = $1 AND prompt_id = $2
           ORDER BY id FOR UPDATE`,
          [userId, resourceId],
        )
        if (refs.rows.length > 0) {
          await client.query(
            `UPDATE agents
             SET prompt_id = NULL, prompt_version = NULL, version = version + 1, updated_at = now()
             WHERE user_id = $1 AND prompt_id = $2`,
            [userId, resourceId],
          )
        }
        unbound = refs.rows.length
      } else if (type === 'tool') {
        const refs = await client.query<{ id: string }>(
          `SELECT id FROM agents WHERE user_id = $1 AND $2::uuid = ANY(tool_ids)
           ORDER BY id FOR UPDATE`,
          [userId, resourceId],
        )
        if (refs.rows.length > 0) {
          await client.query(
            `UPDATE agents SET tool_ids = array_remove(tool_ids, $1::uuid),
               version = version + 1, updated_at = now()
             WHERE user_id = $2 AND $1::uuid = ANY(tool_ids)`,
            [resourceId, userId],
          )
        }
        unbound = refs.rows.length
      } else {
        const refs = await client.query<{ id: string }>(
          `SELECT id FROM agents WHERE user_id = $1 AND $2::uuid = ANY(mcp_ids)
           ORDER BY id FOR UPDATE`,
          [userId, resourceId],
        )
        if (refs.rows.length > 0) {
          await client.query(
            `UPDATE agents SET mcp_ids = array_remove(mcp_ids, $1::uuid),
               version = version + 1, updated_at = now()
             WHERE user_id = $2 AND $1::uuid = ANY(mcp_ids)`,
            [resourceId, userId],
          )
        }
        unbound = refs.rows.length
      }
      await client.query(`DELETE FROM resources WHERE id = $1 AND user_id = $2`, [
        resourceId,
        userId,
      ])
      return { current, unbound }
    })
    if (cleanup) {
      await this.cleanupDeletedMcp(userId, cleanup, context)
    }
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'resource.delete',
      result: 'success',
      requestId: context.requestId,
      target: result.current.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        resource_id: result.current.id,
        resource_type: result.current.type,
        unbound_agent_count: result.unbound,
      },
    })
  }

  async listReferences(
    userId: string,
    resourceId: string,
  ): Promise<{ items: AgentReferenceView[] }> {
    if (!isUuid(resourceId)) throw notFoundError()
    const result = await this.withUserContext(userId, async (client) => {
      const currentRes = await client.query<Pick<BaseResourceRow, 'id' | 'type'>>(
        `SELECT id, type::text AS type FROM resources WHERE id = $1 AND user_id = $2`,
        [resourceId, userId],
      )
      const current = currentRes.rows[0]
      if (!current) throw notFoundError()
      const type = ensureSupportedResourceType(current.type)
      const agents = await client.query<AgentReferenceView>(
        type === 'skill'
          ? `SELECT id, name, description, icon FROM agents
             WHERE user_id = $1 AND $2::uuid = ANY(skill_ids)
             ORDER BY updated_at DESC, id DESC`
          : type === 'prompt'
            ? `SELECT id, name, description, icon FROM agents
               WHERE user_id = $1 AND prompt_id = $2
               ORDER BY updated_at DESC, id DESC`
            : type === 'tool'
              ? `SELECT id, name, description, icon FROM agents
                 WHERE user_id = $1 AND $2::uuid = ANY(tool_ids)
                 ORDER BY updated_at DESC, id DESC`
              : `SELECT id, name, description, icon FROM agents
                 WHERE user_id = $1 AND $2::uuid = ANY(mcp_ids)
                 ORDER BY updated_at DESC, id DESC`,
        [userId, resourceId],
      )
      return agents.rows
    })
    return { items: result }
  }

  private async validateBulkEnable(
    client: PoolClient,
    userId: string,
    rows: BaseResourceRow[],
  ): Promise<void> {
    for (const row of rows) {
      if (row.type !== 'tool') continue
      const tool = await client.query<{ auth_type: string }>(
        `SELECT auth_type::text AS auth_type FROM tools
         WHERE resource_id = $1 AND user_id = $2`,
        [row.id, userId],
      )
      const authType = tool.rows[0]?.auth_type
      if (!authType) continue
      const credKind = authType === 'none' ? null : ('tool_api_key' as CredentialKind)
      const configured = await this.hasActiveCredential(client, userId, row.id, credKind)
      if (authType !== 'none' && !configured) {
        throw validationError('ids', 'credential_required', '所选工具缺少凭据，无法启用')
      }
    }
  }

  async bulkResources(
    userId: string,
    rawBody: unknown,
    context: ResourceRequestContext,
  ): Promise<{ affected: number }> {
    const parsed = resourceBulkSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const ids = Array.from(new Set(parsed.data.ids))
    const action = parsed.data.action
    let cleanupList: McpCleanupSnapshot[] = []
    const result = await this.withUserContext(userId, async (client) => {
      const locked = await client.query<BaseResourceRow>(
        `SELECT ${BASE_COLUMNS}
         FROM resources r
         WHERE r.user_id = $1 AND r.id = ANY($2::uuid[])
         ORDER BY r.id FOR UPDATE`,
        [userId, ids],
      )
      if (locked.rows.length !== ids.length) throw notFoundError()
      for (const row of locked.rows) ensureSupportedResourceType(row.type)
      if (
        (action === 'enable' || action === 'disable') &&
        locked.rows.some((row) => row.type === 'mcp')
      ) {
        throw validationError(
          'ids',
          'mcp_status_not_allowed',
          '外部服务不支持批量启用或停用，请通过连接测试表达可用状态',
        )
      }
      let unbound = 0
      if (action === 'enable' || action === 'disable') {
        if (action === 'enable') await this.validateBulkEnable(client, userId, locked.rows)
        const status: ResourceStatus = action === 'enable' ? 'enabled' : 'disabled'
        await client.query(
          `UPDATE resources
           SET status = $1::resource_status,
               version = CASE WHEN type = 'prompt' THEN version ELSE version + 1 END,
               updated_at = now()
           WHERE user_id = $2 AND id = ANY($3::uuid[])`,
          [status, userId, ids],
        )
      } else {
        const skillIds = locked.rows.filter((row) => row.type === 'skill').map((row) => row.id)
        const promptIds = locked.rows.filter((row) => row.type === 'prompt').map((row) => row.id)
        const toolIds = locked.rows.filter((row) => row.type === 'tool').map((row) => row.id)
        const mcpIds = locked.rows.filter((row) => row.type === 'mcp').map((row) => row.id)
        const affectedAgents = await client.query<{
          id: string
          skill_ids: string[]
          prompt_id: string | null
          prompt_version: number | null
          tool_ids: string[]
          mcp_ids: string[]
        }>(
          `SELECT id, skill_ids, prompt_id, prompt_version, tool_ids, mcp_ids
           FROM agents
           WHERE user_id = $1
             AND (
               (cardinality($2::uuid[]) > 0 AND skill_ids && $2::uuid[])
               OR (cardinality($3::uuid[]) > 0 AND prompt_id = ANY($3::uuid[]))
               OR (cardinality($4::uuid[]) > 0 AND tool_ids && $4::uuid[])
               OR (cardinality($5::uuid[]) > 0 AND mcp_ids && $5::uuid[])
             )
           ORDER BY id FOR UPDATE`,
          [userId, skillIds, promptIds, toolIds, mcpIds],
        )
        const skillSet = new Set(skillIds)
        const promptSet = new Set(promptIds)
        const toolSet = new Set(toolIds)
        const mcpSet = new Set(mcpIds)
        for (const agent of affectedAgents.rows) {
          const currentSkills = agent.skill_ids ?? []
          const nextSkills = currentSkills.filter((id) => !skillSet.has(id))
          const nextPromptId =
            agent.prompt_id !== null && promptSet.has(agent.prompt_id) ? null : agent.prompt_id
          const nextPromptVersion = nextPromptId === null ? null : (agent.prompt_version ?? null)
          const currentTools = agent.tool_ids ?? []
          const nextTools = currentTools.filter((id) => !toolSet.has(id))
          const currentMcps = agent.mcp_ids ?? []
          const nextMcps = currentMcps.filter((id) => !mcpSet.has(id))
          if (
            nextSkills.length !== currentSkills.length ||
            nextPromptId !== agent.prompt_id ||
            nextPromptVersion !== (agent.prompt_version ?? null) ||
            nextTools.length !== currentTools.length ||
            nextMcps.length !== currentMcps.length
          ) {
            await client.query(
              `UPDATE agents
               SET skill_ids = $1::uuid[], prompt_id = $2, prompt_version = $5,
                   tool_ids = $3::uuid[], mcp_ids = $4::uuid[],
                   version = version + 1, updated_at = now()
               WHERE id = $6 AND user_id = $7`,
              [nextSkills, nextPromptId, nextTools, nextMcps, nextPromptVersion, agent.id, userId],
            )
            unbound += 1
          }
        }
        if (action === 'delete' && mcpIds.length > 0) {
          for (const id of mcpIds) {
            const snapshot = await this.loadMcpCleanupSnapshot(client, userId, id)
            if (snapshot) cleanupList.push(snapshot)
          }
        }
        await client.query(`DELETE FROM resources WHERE user_id = $1 AND id = ANY($2::uuid[])`, [
          userId,
          ids,
        ])
      }
      return {
        affected: locked.rows.length,
        unbound,
        types: Array.from(new Set(locked.rows.map((row) => row.type))),
      }
    })
    for (const snapshot of cleanupList) {
      await this.cleanupDeletedMcp(userId, snapshot, context)
    }
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: `resource.bulk_${action}`,
      result: 'success',
      requestId: context.requestId,
      target: `${result.affected} 项资源`,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        resource_ids: ids,
        resource_types: result.types,
        affected: result.affected,
        ...(action === 'delete' ? { unbound_agent_count: result.unbound } : {}),
      },
    })
    return { affected: result.affected }
  }
}

function expiresAtFromTokens(tokens: { expires_in?: number }): Date | null {
  if (
    typeof tokens.expires_in === 'number' &&
    Number.isFinite(tokens.expires_in) &&
    tokens.expires_in > 0
  ) {
    return new Date(Date.now() + tokens.expires_in * 1000)
  }
  return null
}

function credentialExpiresAtMs(
  row: { expires_at?: Date | string | null } | undefined,
): number | null {
  if (!row?.expires_at) return null
  const time =
    row.expires_at instanceof Date ? row.expires_at.getTime() : new Date(row.expires_at).getTime()
  return Number.isFinite(time) ? time : null
}

function isOAuthStatePayload(value: unknown): value is McpOAuthStatePayload {
  if (typeof value !== 'object' || value === null) return false
  const payload = value as Record<string, unknown>
  const discovery = payload.discoveryState
  return (
    typeof payload.state === 'string' &&
    payload.state.length > 0 &&
    typeof payload.userId === 'string' &&
    isUuid(payload.userId) &&
    typeof payload.resourceId === 'string' &&
    isUuid(payload.resourceId) &&
    typeof payload.verifier === 'string' &&
    payload.verifier.length > 0 &&
    typeof payload.redirectUri === 'string' &&
    payload.redirectUri.startsWith('https://') &&
    typeof payload.clientId === 'string' &&
    payload.clientId.length > 0 &&
    typeof payload.origin === 'string' &&
    payload.origin.startsWith('https://') &&
    typeof discovery === 'object' &&
    discovery !== null &&
    (payload.scopes === null ||
      payload.scopes === undefined ||
      typeof payload.scopes === 'string') &&
    (payload.resource === undefined || typeof payload.resource === 'string') &&
    typeof payload.createdAt === 'string'
  )
}
