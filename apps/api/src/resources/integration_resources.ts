import net from 'node:net'
import { z } from 'zod'
import { parse as parseYaml } from 'yaml'
import SwaggerParser from '@apidevtools/swagger-parser'
import type { EncryptedCredential, TransitKms } from '@agentstudio/platform'
import { IntegrationCredentialCipher, keyHint } from '../models/provider_credential_cipher.js'
import {
  normalizeResourceDescription,
  validateResourceName,
  validationError,
  zodError,
} from './resources_validation.js'

export const OPENAPI_MAX_BYTES = 512 * 1024
export const OPENAPI_MAX_OPERATIONS = 50
export const TOOL_SCHEMA_MAX_BYTES = 32 * 1024
export const TOOL_DEFINITIONS_MAX_BYTES = 128 * 1024
export const MCP_TOOLS_MAX = 100
export const MCP_TOOL_SCHEMA_MAX_BYTES = 64 * 1024

const TOOL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const HTTP_METHODS = ['get', 'head', 'post', 'put', 'patch', 'delete'] as const
const BLOCKED_HEADERS = new Set(['authorization', 'cookie', 'host', 'content-length'])

export type ToolKind = 'builtin' | 'sandbox' | 'http_api' | 'custom'
export type ToolSourceType = 'template' | 'openapi_url' | 'openapi_paste' | 'manual'
export type ToolAuthType = 'none' | 'api_key' | 'bearer'
export type McpTransport = 'streamable_http' | 'sse'
export type McpAuthType = 'none' | 'api_key' | 'oauth2'
export type McpConnectionStatus = 'pending' | 'connected' | 'error'
export type McpOauthStatus = 'not_required' | 'pending' | 'authorized' | 'revoked' | 'error'
export type CredentialKind =
  'tool_api_key' | 'mcp_api_key' | 'mcp_client_secret' | 'mcp_access_token' | 'mcp_refresh_token'

export interface ToolDefinition {
  name: string
  description: string
  method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | null
  path: string | null
  risk_level: 'read_only' | 'side_effect'
  parameters_schema: Record<string, unknown>
}

export interface McpToolCacheEntry {
  name: string
  description: string
  input_schema: Record<string, unknown>
  enabled: boolean
}

export interface ToolDetailView {
  tool_kind: ToolKind
  source_type: ToolSourceType
  source_url?: string | null
  base_url?: string | null
  openapi_schema?: Record<string, unknown> | null
  builtin_adapter?: string | null
  auth_type: ToolAuthType
  auth_location?: 'header' | 'query' | null
  auth_key_name?: string | null
  credential_configured: boolean
  credential_hint?: string | null
  tool_definitions: ToolDefinition[]
  last_test_status: 'untested' | 'succeeded' | 'failed'
  last_tested_at?: string | null
  last_error_code?: string | null
}

export interface McpDetailView {
  transport: McpTransport
  url: string
  auth_type: McpAuthType
  auth_location?: 'header' | 'query' | null
  auth_key_name?: string | null
  credential_configured: boolean
  credential_hint?: string | null
  oauth_client_id?: string | null
  oauth_scopes?: string | null
  oauth_authorized: boolean
  connection_status: McpConnectionStatus
  oauth_status: McpOauthStatus
  server_name?: string | null
  server_protocol_version?: string | null
  last_connected_at?: string | null
  last_error_code?: string | null
  tools: McpToolCacheEntry[]
  tools_cached_at?: string | null
}

export interface ToolAuthConfig {
  type: ToolAuthType
  location: 'header' | 'query' | null
  key_name: string | null
  value: string | null
}

export interface McpAuthConfig {
  type: McpAuthType
  location: 'header' | 'query' | null
  key_name: string | null
  value: string | null
  client_id: string | null
  scopes: string | null
}

const toolAuthSchema = z
  .object({
    type: z.enum(['none', 'api_key', 'bearer']),
    location: z.enum(['header', 'query']).optional(),
    key_name: z.string().max(400).optional(),
    value: z.string().max(4096).optional(),
  })
  .strict()

const mcpAuthSchema = z
  .object({
    type: z.enum(['none', 'api_key', 'oauth2']),
    location: z.enum(['header', 'query']).optional(),
    key_name: z.string().max(400).optional(),
    value: z.string().max(4096).optional(),
    client_id: z.string().max(200).optional(),
    client_secret: z.string().max(4096).optional(),
    scopes: z.string().max(500).optional(),
  })
  .strict()

const toolDefinitionInputSchema = z
  .object({
    name: z.string().max(256),
    description: z.string().max(2000),
    method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']),
    path: z.string().max(2048),
    parameters_schema: z.record(z.string(), z.unknown()),
  })
  .strict()

export const toolCreateSchema = z
  .object({
    type: z.literal('tool'),
    name: z.string().max(120),
    description: z.string().max(800).nullable().optional(),
    status: z.enum(['enabled', 'disabled']).optional(),
    tool_kind: z.enum(['builtin', 'sandbox', 'http_api', 'custom']),
    source_type: z.enum(['template', 'openapi_url', 'openapi_paste', 'manual']).optional(),
    source_url: z.string().max(2048).optional(),
    schema_text: z.string().max(OPENAPI_MAX_BYTES).optional(),
    base_url: z.string().max(2048).optional(),
    builtin_adapter: z.enum(['web_search', 'code_runner']).optional(),
    auth: toolAuthSchema.optional(),
    tools: z.array(toolDefinitionInputSchema).max(OPENAPI_MAX_OPERATIONS).optional(),
  })
  .strict()

export const toolPatchSchema = z
  .object({
    source_url: z.string().max(2048).nullable().optional(),
    schema_text: z.string().max(OPENAPI_MAX_BYTES).optional(),
    base_url: z.string().max(2048).optional(),
    auth: toolAuthSchema.optional(),
    tools: z.array(toolDefinitionInputSchema).max(OPENAPI_MAX_OPERATIONS).optional(),
  })
  .strict()

export const mcpCreateSchema = z
  .object({
    type: z.literal('mcp'),
    name: z.string().max(120),
    description: z.string().max(800).nullable().optional(),
    transport: z.enum(['streamable_http', 'sse']).optional(),
    url: z.string().max(2048),
    auth: mcpAuthSchema.optional(),
  })
  .strict()

export const mcpPatchSchema = z
  .object({
    url: z.string().max(2048).optional(),
    transport: z.enum(['streamable_http', 'sse']).optional(),
    auth: mcpAuthSchema.optional(),
    tools: z
      .array(
        z
          .object({
            name: z.string().max(512),
            enabled: z.boolean(),
          })
          .strict(),
      )
      .max(MCP_TOOLS_MAX)
      .optional(),
  })
  .strict()

export type ToolCreateInput = z.infer<typeof toolCreateSchema>
export type ToolPatchInput = z.infer<typeof toolPatchSchema>
export type McpCreateInput = z.infer<typeof mcpCreateSchema>
export type McpPatchInput = z.infer<typeof mcpPatchSchema>

export const resourceUpdateStrictSchema = z
  .object({
    type: z.unknown().optional(),
    name: z.string().max(120).optional(),
    description: z.string().max(800).nullable().optional(),
    content: z.string().max(80000).optional(),
    status: z.enum(['enabled', 'disabled']).optional(),
    version: z.number().int().min(1).optional(),
    expected_version: z.number().int().min(1).optional(),
    tool: z.unknown().optional(),
    mcp: z.unknown().optional(),
  })
  .strict()

export const resourceCreateStrictSchema = z.object({
  type: z.unknown(),
  name: z.unknown(),
  description: z.unknown().optional(),
  content: z.unknown().optional(),
  status: z.unknown().optional(),
  tool_kind: z.unknown().optional(),
  source_type: z.unknown().optional(),
  source_url: z.unknown().optional(),
  schema_text: z.unknown().optional(),
  base_url: z.unknown().optional(),
  builtin_adapter: z.unknown().optional(),
  auth: z.unknown().optional(),
  tools: z.unknown().optional(),
  transport: z.unknown().optional(),
  url: z.unknown().optional(),
})
export type ResourceCreateInput = z.infer<typeof resourceCreateStrictSchema>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function charLength(value: string): number {
  return Array.from(value).length
}

function jsonBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8')
  } catch {
    throw validationError('schema_text', 'invalid_json', '配置包含无法序列化的循环结构')
  }
}

function normalizeSecret(raw: string | undefined): string | null {
  if (raw === undefined) return null
  if (raw.trim().length === 0) return null
  if (raw.length > 4096) {
    throw validationError('auth.value', 'too_long', '凭据不能超过 4096 个字符')
  }
  for (const char of raw) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x1f || code === 0x7f) {
      throw validationError('auth.value', 'invalid_chars', '凭据不能包含控制字符')
    }
  }
  return raw
}

function validateAuthKeyName(raw: string | undefined, field: string): string {
  const value = (raw ?? '').trim()
  if (value.length === 0 || charLength(value) > 100) {
    throw validationError(field, 'invalid_key_name', '鉴权参数名不能为空且不能超过 100 个字符')
  }
  if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(value)) {
    throw validationError(field, 'invalid_key_name', '鉴权参数名格式不正确')
  }
  return value
}

export function normalizeToolAuth(raw: unknown): ToolAuthConfig {
  if (raw === undefined || raw === null) {
    return { type: 'none', location: null, key_name: null, value: null }
  }
  const parsed = toolAuthSchema.safeParse(raw)
  if (!parsed.success) throw zodError(parsed.error)
  const input = parsed.data
  if (input.type === 'none') {
    return { type: 'none', location: null, key_name: null, value: null }
  }
  if (input.type === 'bearer') {
    return {
      type: 'bearer',
      location: 'header',
      key_name: 'Authorization',
      value: normalizeSecret(input.value),
    }
  }
  if (input.location === undefined) {
    throw validationError('auth.location', 'required', 'API Key 必须指定注入位置')
  }
  const keyName = validateAuthKeyName(input.key_name, 'auth.key_name')
  return {
    type: 'api_key',
    location: input.location,
    key_name: keyName,
    value: normalizeSecret(input.value),
  }
}

export function normalizeMcpAuth(raw: unknown): McpAuthConfig {
  if (raw === undefined || raw === null) {
    return {
      type: 'none',
      location: null,
      key_name: null,
      value: null,
      client_id: null,
      scopes: null,
    }
  }
  const parsed = mcpAuthSchema.safeParse(raw)
  if (!parsed.success) throw zodError(parsed.error)
  const input = parsed.data
  if (input.type === 'none') {
    return {
      type: 'none',
      location: null,
      key_name: null,
      value: null,
      client_id: null,
      scopes: null,
    }
  }
  if (input.type === 'api_key') {
    if (input.location === undefined) {
      throw validationError('auth.location', 'required', 'API Key 必须指定注入位置')
    }
    const keyName =
      input.key_name === undefined || input.key_name.trim().length === 0
        ? 'Authorization'
        : validateAuthKeyName(input.key_name, 'auth.key_name')
    if (
      input.location === 'header' &&
      [
        'host',
        'content-length',
        'connection',
        'transfer-encoding',
        'cookie',
        'set-cookie',
        'proxy-authorization',
      ].includes(keyName.toLowerCase())
    ) {
      throw validationError(
        'auth.key_name',
        'reserved_header',
        'API Key Header 名称不能使用系统保留头',
      )
    }
    return {
      type: 'api_key',
      location: input.location,
      key_name: keyName,
      value: normalizeSecret(input.value),
      client_id: null,
      scopes: null,
    }
  }
  const clientId = (input.client_id ?? '').trim()
  if (clientId.length === 0 || charLength(clientId) > 200) {
    throw validationError('auth.client_id', 'required', 'OAuth 2.0 必须填写 Client ID')
  }
  const scopes = (input.scopes ?? '').trim()
  if (charLength(scopes) > 500) {
    throw validationError('auth.scopes', 'too_long', 'Scopes 不能超过 500 个字符')
  }
  return {
    type: 'oauth2',
    location: null,
    key_name: null,
    value: normalizeSecret(input.client_secret),
    client_id: clientId,
    scopes: scopes.length > 0 ? scopes : null,
  }
}

export function validateIntegrationUrl(
  raw: string,
  field: string,
  options: { queryAllowed: boolean; hashAllowed?: boolean } = { queryAllowed: true },
): string {
  const input = raw.trim()
  if (input.length === 0 || input.length > 2048) {
    throw validationError(field, 'invalid_url', '地址长度不合法')
  }
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw validationError(field, 'invalid_url', '地址格式不正确')
  }
  if (url.protocol !== 'https:') {
    throw validationError(field, 'https_required', '地址仅支持 HTTPS')
  }
  if (url.port !== '' && url.port !== '443') {
    throw validationError(field, 'port_not_allowed', '仅允许 443 端口')
  }
  if (url.username || url.password) {
    throw validationError(field, 'credentials_not_allowed', '地址不允许包含认证信息')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (host.length === 0 || net.isIP(host) !== 0) {
    throw validationError(field, 'invalid_host', '地址不允许使用 IP 字面量')
  }
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    !host.includes('.')
  ) {
    throw validationError(field, 'invalid_host', '地址不允许指向本机或内网域名')
  }
  if (!options.queryAllowed && url.search.length > 0) {
    throw validationError(field, 'query_not_allowed', 'Base URL 不允许包含查询参数')
  }
  if (options.hashAllowed === false && url.hash.length > 0) {
    throw validationError(field, 'hash_not_allowed', '地址不允许包含片段')
  }
  return url.toString()
}

export function normalizeBaseUrl(raw: string): string {
  const normalized = validateIntegrationUrl(raw, 'base_url', {
    queryAllowed: false,
    hashAllowed: false,
  })
  return normalized.replace(/\/+$/, '')
}

export function fixedToolDefinitions(kind: 'builtin' | 'sandbox'): ToolDefinition[] {
  if (kind === 'builtin') {
    return [
      {
        name: 'web_search',
        description: '搜索公开网页并返回结构化搜索结果',
        method: null,
        path: null,
        risk_level: 'read_only',
        parameters_schema: {
          type: 'object',
          properties: {
            query: { type: 'string', minLength: 1, maxLength: 512, description: '搜索关键词' },
            max_results: {
              type: 'integer',
              minimum: 1,
              maximum: 10,
              default: 5,
              description: '返回结果数量',
            },
          },
          required: ['query'],
          additionalProperties: false,
        },
      },
    ]
  }
  return [
    {
      name: 'run_code',
      description: '在隔离沙箱中执行 Python 3.12 或 Node.js 26 代码并返回标准输出',
      method: null,
      path: null,
      risk_level: 'side_effect',
      parameters_schema: {
        type: 'object',
        properties: {
          language: { type: 'string', enum: ['python3.12', 'node26'] },
          code: { type: 'string', minLength: 1, maxLength: 32768 },
        },
        required: ['language', 'code'],
        additionalProperties: false,
      },
    },
  ]
}

export function normalizeCustomDefinitions(raw: unknown): ToolDefinition[] {
  if (!Array.isArray(raw)) throw validationError('tools', 'required', '请至少定义一个工具')
  if (raw.length === 0) throw validationError('tools', 'required', '请至少定义一个工具')
  if (raw.length > OPENAPI_MAX_OPERATIONS) {
    throw validationError(
      'tools',
      'too_many_operations',
      `最多定义 ${OPENAPI_MAX_OPERATIONS} 个工具`,
    )
  }
  const seen = new Set<string>()
  const definitions: ToolDefinition[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const parsed = toolDefinitionInputSchema.safeParse(raw[index])
    if (!parsed.success) throw zodError(parsed.error)
    const item = parsed.data
    if (!TOOL_NAME_RE.test(item.name)) {
      throw validationError(
        `tools.${index}.name`,
        'invalid_name',
        '工具名须匹配 ^[A-Za-z_][A-Za-z0-9_]{0,63}$',
      )
    }
    if (seen.has(item.name)) {
      throw validationError(`tools.${index}.name`, 'duplicate', '工具名不能重复')
    }
    seen.add(item.name)
    if (charLength(item.description.trim()) === 0 || charLength(item.description) > 500) {
      throw validationError(
        `tools.${index}.description`,
        'invalid_description',
        '工具说明不能为空且不能超过 500 个字符',
      )
    }
    if (
      !item.path.startsWith('/') ||
      item.path.startsWith('//') ||
      item.path.length > 512 ||
      /\s/.test(item.path) ||
      hasControlCharacter(item.path) ||
      item.path.includes('?') ||
      item.path.includes('#') ||
      item.path.includes('\\') ||
      item.path.split('/').some((segment) => segment === '..' || segment === '.')
    ) {
      throw validationError(
        `tools.${index}.path`,
        'invalid_path',
        '工具路径须以 / 开头且不超过 512 个字符',
      )
    }
    const schemaBytes = jsonBytes(item.parameters_schema)
    if (schemaBytes > TOOL_SCHEMA_MAX_BYTES) {
      throw validationError(
        `tools.${index}.parameters_schema`,
        'schema_too_large',
        '单个输入 Schema 不能超过 32 KB',
      )
    }
    definitions.push({
      name: item.name,
      description: item.description.trim(),
      method: item.method,
      path: item.path,
      risk_level: item.method === 'GET' || item.method === 'HEAD' ? 'read_only' : 'side_effect',
      parameters_schema: item.parameters_schema,
    })
  }
  assertDefinitionsLimits(definitions)
  return definitions
}

function assertDefinitionsLimits(definitions: ToolDefinition[]): void {
  if (definitions.length > OPENAPI_MAX_OPERATIONS) {
    throw validationError('schema_text', 'too_many_operations', '最多支持 50 个操作')
  }
  for (const definition of definitions) {
    if (jsonBytes(definition.parameters_schema) > TOOL_SCHEMA_MAX_BYTES) {
      throw validationError('schema_text', 'schema_too_large', '单个输入 Schema 不能超过 32 KB')
    }
  }
  if (jsonBytes(definitions) > TOOL_DEFINITIONS_MAX_BYTES) {
    throw validationError('schema_text', 'definitions_too_large', '工具定义总量不能超过 128 KB')
  }
}

function ensureLocalRefs(value: unknown, seen: WeakSet<object> = new WeakSet()): void {
  if (Array.isArray(value)) {
    if (seen.has(value)) return
    seen.add(value)
    for (const item of value) ensureLocalRefs(item, seen)
    return
  }
  if (!isRecord(value)) return
  if (seen.has(value)) return
  seen.add(value)
  for (const [key, item] of Object.entries(value)) {
    if (key === '$ref' && typeof item === 'string' && !item.startsWith('#/')) {
      throw validationError(
        'schema_text',
        'external_ref_not_allowed',
        'OpenAPI 文档禁止引用外部 $ref',
      )
    }
    ensureLocalRefs(item, seen)
  }
}

function buildToolName(rawOperationId: unknown, method: string, path: string): string {
  let candidate = typeof rawOperationId === 'string' ? rawOperationId.trim() : ''
  if (!TOOL_NAME_RE.test(candidate)) {
    const suffix = path
      .replace(/[{}]/g, '')
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
    const joined = `${method.toLowerCase()}_${suffix || 'root'}`
    candidate = joined.replace(/^([^A-Za-z_])/, '_$1').slice(0, 64)
  }
  if (!TOOL_NAME_RE.test(candidate)) candidate = `${method.toLowerCase()}_tool`
  return candidate
}

function uniqueToolName(base: string, used: Set<string>): string {
  let name = base.slice(0, 64)
  if (!used.has(name)) {
    used.add(name)
    return name
  }
  let suffix = 2
  while (suffix < 10000) {
    const suffixText = `_${suffix}`
    const next = `${base.slice(0, 64 - suffixText.length)}${suffixText}`
    if (!used.has(next)) {
      used.add(next)
      return next
    }
    suffix += 1
  }
  throw validationError('schema_text', 'duplicate_operation', '无法生成唯一工具名')
}

function cloneJson<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T
  } catch {
    throw validationError('schema_text', 'invalid_schema', 'Schema 存在循环引用或无法序列化')
  }
}

function parameterSchemaFromSwagger2(param: Record<string, unknown>): Record<string, unknown> {
  const schema: Record<string, unknown> = {}
  for (const key of [
    'type',
    'format',
    'items',
    'enum',
    'default',
    'minimum',
    'maximum',
    'minLength',
    'maxLength',
    'pattern',
    'description',
  ]) {
    if (param[key] !== undefined) schema[key] = cloneJson(param[key])
  }
  if (typeof schema.type !== 'string') schema.type = 'string'
  return schema
}

function extractParametersSchema(
  pathItem: Record<string, unknown>,
  operation: Record<string, unknown>,
  isSwagger2: boolean,
): { schema: Record<string, unknown>; hasRequestBody: boolean } {
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  let hasRequestBody = false
  const merged = new Map<string, Record<string, unknown>>()
  for (const list of [pathItem.parameters, operation.parameters]) {
    if (!Array.isArray(list)) continue
    for (const raw of list) {
      if (!isRecord(raw)) continue
      const name = typeof raw.name === 'string' ? raw.name : ''
      const location = typeof raw.in === 'string' ? raw.in : ''
      if (!name || !location) continue
      merged.set(`${location}:${name}`, raw)
    }
  }
  const formData: Record<string, unknown>[] = []
  for (const param of merged.values()) {
    const location = String(param.in)
    const name = String(param.name)
    if (location === 'body') {
      hasRequestBody = true
      properties.body = isRecord(param.schema) ? cloneJson(param.schema) : {}
      if (param.required === true) required.push('body')
      continue
    }
    if (location === 'formData') {
      hasRequestBody = true
      formData.push(param)
      continue
    }
    if (location !== 'path' && location !== 'query' && location !== 'header') continue
    if (location === 'header' && BLOCKED_HEADERS.has(name.toLowerCase())) continue
    let schema: Record<string, unknown>
    if (isRecord(param.schema)) {
      schema = cloneJson(param.schema)
    } else if (isRecord(param.content)) {
      const first = Object.values(param.content).find(isRecord)
      schema = first && isRecord(first.schema) ? cloneJson(first.schema) : { type: 'string' }
    } else if (isSwagger2) {
      schema = parameterSchemaFromSwagger2(param)
    } else {
      schema = { type: 'string' }
    }
    properties[name] = schema
    if (location === 'path' || param.required === true) required.push(name)
  }
  if (formData.length > 0) {
    const bodyProperties: Record<string, unknown> = {}
    const bodyRequired: string[] = []
    for (const param of formData) {
      const name = String(param.name)
      bodyProperties[name] = parameterSchemaFromSwagger2(param)
      if (param.required === true) bodyRequired.push(name)
    }
    properties.body = {
      type: 'object',
      properties: bodyProperties,
      ...(bodyRequired.length > 0 ? { required: Array.from(new Set(bodyRequired)) } : {}),
    }
    if (bodyRequired.length > 0 || formData.some((item) => item.required === true))
      required.push('body')
  }
  if (isRecord(operation.requestBody)) {
    hasRequestBody = true
    const content = operation.requestBody.content
    let bodySchema: Record<string, unknown> = {}
    if (isRecord(content)) {
      const media =
        (isRecord(content['application/json']) && content['application/json']) ||
        Object.values(content).find(isRecord)
      if (isRecord(media) && isRecord(media.schema)) bodySchema = cloneJson(media.schema)
    }
    properties.body = bodySchema
    if (operation.requestBody.required === true) required.push('body')
  }
  const uniqueRequired = Array.from(new Set(required))
  return {
    schema: {
      type: 'object',
      properties,
      ...(uniqueRequired.length > 0 ? { required: uniqueRequired } : {}),
    },
    hasRequestBody,
  }
}

function serverUrlFromDocument(
  document: Record<string, unknown>,
  isSwagger2: boolean,
  sourceUrl: string | null,
): string | null {
  if (isSwagger2) {
    const host = typeof document.host === 'string' ? document.host.trim() : ''
    if (!host) return null
    const schemes = Array.isArray(document.schemes)
      ? document.schemes.filter((item): item is string => typeof item === 'string')
      : []
    const scheme = schemes.includes('https') ? 'https' : schemes[0] || 'https'
    const basePath =
      typeof document.basePath === 'string' && document.basePath.startsWith('/')
        ? document.basePath
        : ''
    return `${scheme}://${host}${basePath}`
  }
  if (!Array.isArray(document.servers) || document.servers.length === 0) return null
  const first = document.servers[0]
  if (!isRecord(first) || typeof first.url !== 'string') return null
  let url = first.url
  if (isRecord(first.variables)) {
    for (const [name, variable] of Object.entries(first.variables)) {
      if (isRecord(variable) && typeof variable.default === 'string') {
        url = url.replaceAll(`{${name}}`, variable.default)
      }
    }
  }
  if (url.startsWith('/')) {
    if (!sourceUrl) return null
    return new URL(url, sourceUrl).toString()
  }
  return url
}

export interface ParsedOpenApiImport {
  normalizedDocument: Record<string, unknown>
  definitions: ToolDefinition[]
  baseUrl: string
}

export interface ParseOpenApiOptions {
  baseUrl?: string | null
  sourceUrl?: string | null
}

export async function parseOpenApiDocument(
  schemaText: string,
  options: ParseOpenApiOptions = {},
): Promise<ParsedOpenApiImport> {
  if (Buffer.byteLength(schemaText, 'utf8') > OPENAPI_MAX_BYTES) {
    throw validationError('schema_text', 'too_large', 'OpenAPI 文档不能超过 512 KB')
  }
  if (schemaText.trim().length === 0) {
    throw validationError('schema_text', 'required', '请提供 OpenAPI/Swagger 原文')
  }
  let raw: unknown
  try {
    raw = parseYaml(schemaText, { maxAliasCount: 100 })
  } catch {
    throw validationError('schema_text', 'openapi_parse_failed', 'OpenAPI/Swagger 文档解析失败')
  }
  if (!isRecord(raw)) {
    throw validationError('schema_text', 'openapi_parse_failed', 'OpenAPI/Swagger 文档格式不正确')
  }
  ensureLocalRefs(raw)
  let serialized: string
  try {
    serialized = JSON.stringify(raw)
  } catch {
    throw validationError('schema_text', 'openapi_parse_failed', '文档包含循环引用或无法序列化')
  }
  if (!serialized) {
    throw validationError('schema_text', 'openapi_parse_failed', 'OpenAPI/Swagger 文档解析失败')
  }
  const parsed = JSON.parse(serialized) as Record<string, unknown>
  let validated: Record<string, unknown>
  try {
    const rawValidated: unknown = await SwaggerParser.validate(structuredClone(parsed) as never)
    validated = rawValidated as Record<string, unknown>
  } catch {
    throw validationError('schema_text', 'openapi_validation_failed', 'OpenAPI/Swagger 校验失败')
  }
  let dereferenced: Record<string, unknown>
  try {
    const rawDereferenced: unknown = await SwaggerParser.dereference(
      structuredClone(parsed) as never,
    )
    dereferenced = rawDereferenced as Record<string, unknown>
  } catch {
    throw validationError(
      'schema_text',
      'openapi_validation_failed',
      'OpenAPI/Swagger 引用解析失败',
    )
  }
  const isSwagger2 = validated.swagger === '2.0'
  const isOpenApi3 = typeof validated.openapi === 'string' && validated.openapi.startsWith('3.')
  if (!isSwagger2 && !isOpenApi3) {
    throw validationError('schema_text', 'unsupported_spec', '仅支持 OpenAPI 3.x 与 Swagger 2.0')
  }
  const documentBase = serverUrlFromDocument(validated, isSwagger2, options.sourceUrl ?? null)
  const baseUrlRaw = options.baseUrl?.trim() || documentBase
  if (!baseUrlRaw) {
    throw validationError('base_url', 'required', '请填写 HTTPS Base URL 或在文档中声明 servers')
  }
  const baseUrl = normalizeBaseUrl(baseUrlRaw)
  const paths = dereferenced.paths
  if (!isRecord(paths)) {
    throw validationError('schema_text', 'openapi_parse_failed', 'OpenAPI 文档缺少 paths')
  }
  const definitions: ToolDefinition[] = []
  const usedNames = new Set<string>()
  let operationCount = 0
  for (const [pathKey, pathItemRaw] of Object.entries(paths)) {
    if (!isRecord(pathItemRaw)) continue
    for (const method of HTTP_METHODS) {
      const operationRaw = pathItemRaw[method]
      if (!isRecord(operationRaw)) continue
      operationCount += 1
      if (operationCount > OPENAPI_MAX_OPERATIONS) {
        throw validationError(
          'schema_text',
          'too_many_operations',
          `最多支持 ${OPENAPI_MAX_OPERATIONS} 个操作`,
        )
      }
      const pathValue = pathKey.trim()
      if (!pathValue.startsWith('/') || pathValue.length > 512) {
        throw validationError('schema_text', 'invalid_path', 'OpenAPI 路径格式不正确')
      }
      const methodUpper = method.toUpperCase() as NonNullable<ToolDefinition['method']>
      const extracted = extractParametersSchema(pathItemRaw, operationRaw, isSwagger2)
      if (jsonBytes(extracted.schema) > TOOL_SCHEMA_MAX_BYTES) {
        throw validationError('schema_text', 'schema_too_large', '单个输入 Schema 不能超过 32 KB')
      }
      const rawDescription =
        (typeof operationRaw.summary === 'string' && operationRaw.summary.trim()) ||
        (typeof operationRaw.description === 'string' && operationRaw.description.trim()) ||
        `${methodUpper} ${pathValue}`
      const description = Array.from(rawDescription.replace(/\s+/g, ' ').trim())
        .slice(0, 500)
        .join('')
      const name = uniqueToolName(
        buildToolName(operationRaw.operationId, methodUpper, pathValue),
        usedNames,
      )
      definitions.push({
        name,
        description,
        method: methodUpper,
        path: pathValue,
        risk_level:
          (methodUpper === 'GET' || methodUpper === 'HEAD') && !extracted.hasRequestBody
            ? 'read_only'
            : 'side_effect',
        parameters_schema: extracted.schema,
      })
    }
  }
  if (definitions.length === 0) {
    throw validationError('schema_text', 'no_operations', '文档中未发现可用操作')
  }
  assertDefinitionsLimits(definitions)
  const normalizedBytes = jsonBytes(validated)
  if (normalizedBytes > OPENAPI_MAX_BYTES) {
    throw validationError('schema_text', 'too_large', '规范化 OpenAPI 文档不能超过 512 KB')
  }
  return { normalizedDocument: validated, definitions, baseUrl }
}

export interface CipherCredentialWriter {
  encrypt(resourceId: string, kind: CredentialKind, value: string): Promise<EncryptedCredential>
}

export function createIntegrationCipher(kms: TransitKms): IntegrationCredentialCipher {
  return new IntegrationCredentialCipher(kms)
}

export { keyHint }

export function validateToolStatusForCredential(
  authType: ToolAuthType,
  credentialConfigured: boolean,
  requestedStatus: 'enabled' | 'disabled',
  strict: boolean,
): 'enabled' | 'disabled' {
  if (requestedStatus === 'enabled' && authType !== 'none' && !credentialConfigured) {
    if (strict) {
      throw validationError('auth.value', 'credential_required', '该工具需要先配置凭据后才能启用')
    }
    return 'disabled'
  }
  return requestedStatus
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

export function validateToolNameAndDescription(
  rawName: string,
  rawDescription: string | null | undefined,
): { name: string; description: string | null } {
  const nameResult = validateResourceName(rawName)
  if (!nameResult.ok) {
    throw validationError(
      nameResult.issue.field,
      nameResult.issue.reason,
      nameResult.issue.message ?? '名称不正确',
    )
  }
  const descriptionResult = normalizeResourceDescription(rawDescription)
  if (!descriptionResult.ok) {
    throw validationError(
      descriptionResult.issue.field,
      descriptionResult.issue.reason,
      descriptionResult.issue.message ?? '说明不正确',
    )
  }
  return { name: nameResult.value, description: descriptionResult.value }
}
