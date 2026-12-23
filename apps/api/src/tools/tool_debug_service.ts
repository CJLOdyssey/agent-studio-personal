import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import {
  IntegrationCredentialCipher,
  VaultTransitKms,
  validateOutboundUrl,
  type AppConfig,
  type StoredCredential,
  type TransitKms,
} from '@agentstudio/platform'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import { parseToolDefinitionList, TOOL_NAME_RE, type ToolDefinition } from './tool_records.js'
import type { ToolQuota } from './tool_quota.js'
import {
  executeTool,
  hashToolArguments,
  normalizeSummary,
  TAVILY_SEARCH_URL,
  ToolExecutionError,
  type ToolRuntimeOptions,
} from './tool_executor.js'
import { assertToolDefinitionLimits } from './tool_definition_limits.js'
import { ToolRunnerClientError } from './tool_runner_client.js'
import { validationError, zodError } from '../resources/resources_validation.js'
import type { ResourceRequestContext } from '../resources/resources_service.js'

export interface ResourceTestResult {
  ok: boolean
  duration_ms: number
  tools_count?: number
  server_name?: string | null
  summary?: string | null
  truncated?: boolean
  exit_code?: number | null
  error_code?: string | null
}

export type ToolDebugConfig = Pick<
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
>

export interface ToolDebugServiceDeps {
  pool: Pool
  audit: AuditService
  config: ToolDebugConfig
  cipher?: IntegrationCredentialCipher
  kms?: TransitKms
  runtime?: ToolRuntimeOptions
  quota?: ToolQuota
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const debugBodySchema = z
  .object({
    tool_name: z.string().min(1).max(64).regex(TOOL_NAME_RE).optional(),
    arguments: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()

interface ToolDebugSnapshot {
  resourceId: string
  name: string
  status: 'enabled' | 'disabled'
  kind: 'builtin' | 'sandbox' | 'http_api' | 'custom'
  builtinAdapter: string | null
  baseUrl: string | null
  authType: 'none' | 'api_key' | 'bearer'
  authLocation: 'header' | 'query' | null
  authKeyName: string | null
  definitions: ToolDefinition[]
  credential: string | null
  credentialError: AppError | null
}

/**
 * Owns real tool validation/debug calls, audit metadata, credential decryption and
 * last_test_status persistence. Never returns or logs plaintext credentials.
 */
export class ToolDebugService {
  private readonly cipher: IntegrationCredentialCipher
  private readonly runtime: ToolRuntimeOptions

  constructor(private readonly deps: ToolDebugServiceDeps) {
    this.cipher =
      deps.cipher ?? new IntegrationCredentialCipher(deps.kms ?? new VaultTransitKms(deps.config))
    this.runtime = {
      ...deps.runtime,
      resultMaxBytes: Math.min(
        deps.runtime?.resultMaxBytes ?? deps.config.TOOL_RESULT_MAX_BYTES,
        deps.config.TOOL_RESULT_MAX_BYTES,
      ),
    }
  }

  async testTool(
    userId: string,
    resourceId: string,
    rawBody: unknown,
    context: ResourceRequestContext,
  ): Promise<ResourceTestResult> {
    if (!UUID_RE.test(resourceId)) throw toolNotFound()
    const parsed = debugBodySchema.safeParse(rawBody ?? {})
    if (!parsed.success) throw zodError(parsed.error)
    if (parsed.data.arguments !== undefined && !parsed.data.tool_name) {
      throw validationError('tool_name', 'required', '传入 arguments 时必须指定 tool_name')
    }
    const toolName = parsed.data.tool_name ?? null
    const args = parsed.data.arguments ?? {}
    const snapshot = await this.loadSnapshot(userId, resourceId)
    if (!snapshot) throw toolNotFound()
    const definition = toolName
      ? (snapshot.definitions.find((item) => item.name === toolName) ?? null)
      : null
    const callId = randomUUID()
    const started = performance.now()
    const baseAudit = {
      userId,
      category: '工具与外部服务' as const,
      action: toolName ? 'tool.debug' : 'tool.test',
      requestId: context.requestId,
      target: `${snapshot.name}:${toolName ?? 'config'}`,
      ip: context.ip,
      userAgent: context.userAgent,
    }
    let quotaRejected = false
    const audit = (
      status: 'success' | 'failed' | 'blocked',
      errorCode: string | null,
      durationMs: number,
      resultBytes: number,
      riskLevel: string | null,
    ) =>
      this.deps.audit.log({
        ...baseAudit,
        result: status,
        metadata: {
          call_id: callId,
          source: 'debug',
          risk_level: riskLevel,
          status,
          duration_ms: durationMs,
          error_code: errorCode,
          arguments_hash: toolName ? hashToolArguments(args) : null,
          result_bytes: resultBytes,
        },
      })

    if (!this.deps.config.TOOL_EXECUTION_ENABLED) {
      await audit('blocked', 'TOOL_EXECUTION_DISABLED', 0, 0, definition?.risk_level ?? null)
      throw new AppError(503, 'TOOL_EXECUTION_DISABLED', '工具执行已被运维断路器关闭，请稍后重试')
    }
    if (snapshot.status !== 'enabled') {
      await audit('blocked', 'TOOL_DISABLED', 0, 0, definition?.risk_level ?? null)
      throw new AppError(409, 'TOOL_DISABLED', '工具已停用，请先启用后再测试')
    }
    try {
      assertToolDefinitionLimits(snapshot.definitions)
    } catch (err) {
      const code = err instanceof AppError ? err.code : 'TOOL_DEFINITION_LIMIT_EXCEEDED'
      const durationMs = elapsed(started)
      await audit('failed', code, durationMs, 0, null)
      await this.recordTestStatus(userId, resourceId, 'failed', code)
      throw err
    }
    if (toolName && !definition) {
      await audit('blocked', 'TOOL_NOT_FOUND', elapsed(started), 0, null)
      throw new AppError(404, 'TOOL_NOT_FOUND', '未找到指定工具，请刷新后重试')
    }
    if (snapshot.credentialError) {
      await audit(
        'failed',
        'credential_unavailable',
        elapsed(started),
        0,
        definition?.risk_level ?? null,
      )
      await this.recordTestStatus(userId, resourceId, 'failed', 'credential_unavailable')
      throw snapshot.credentialError
    }

    try {
      if (snapshot.kind === 'sandbox' && !toolName) {
        const runner = this.runtime.sandboxRunner
        if (!runner) {
          throw new ToolExecutionError(
            'SANDBOX_FAILED',
            '沙箱运行时尚未就绪，请等待沙箱服务部署后重试',
          )
        }
        let health: Awaited<ReturnType<typeof runner.health>>
        try {
          health = await runner.health()
        } catch (error) {
          if (error instanceof ToolRunnerClientError) {
            throw new ToolExecutionError('SANDBOX_FAILED', error.message)
          }
          throw new ToolExecutionError('SANDBOX_FAILED', '沙箱运行时尚未就绪，请稍后重试')
        }
        if (health.status !== 'ok' || !health.checks.runsc || !health.checks.rootfs) {
          throw new ToolExecutionError(
            'SANDBOX_FAILED',
            '沙箱运行时尚未就绪，请检查 runsc 与根文件系统',
          )
        }
        const durationMs = elapsed(started)
        await audit('success', null, durationMs, 0, null)
        await this.recordTestStatus(userId, resourceId, 'succeeded', null)
        return {
          ok: true,
          duration_ms: durationMs,
          tools_count: snapshot.definitions.length,
          summary: '配置校验通过，gVisor 沙箱运行时就绪（未执行代码）',
          truncated: false,
          exit_code: null,
        }
      }
      if (snapshot.kind === 'builtin' && snapshot.builtinAdapter !== 'web_search') {
        throw validationError('tool_kind', 'unsupported_adapter', '不支持的内置工具适配器')
      }
      const needsCredential = snapshot.authType !== 'none'
      if (needsCredential && !snapshot.credential) {
        throw validationError('auth.value', 'credential_required', '该工具需要先配置凭据')
      }
      if (snapshot.kind === 'builtin') {
        await validateOutboundUrl(TAVILY_SEARCH_URL, {
          dnsLookup: this.runtime.dnsLookup,
        }).catch((err: unknown) => {
          throw mapValidationOutboundError(err)
        })
      } else if (snapshot.kind === 'http_api' || snapshot.kind === 'custom') {
        if (!snapshot.baseUrl) {
          throw validationError('base_url', 'required', '请先配置 HTTPS Base URL')
        }
        await validateOutboundUrl(snapshot.baseUrl, {
          dnsLookup: this.runtime.dnsLookup,
        }).catch((err: unknown) => {
          throw mapValidationOutboundError(err)
        })
      }

      if (!toolName) {
        const durationMs = elapsed(started)
        const summary =
          snapshot.kind === 'builtin'
            ? '配置校验通过，内置网页搜索适配器与出站地址有效（未发起搜索请求）'
            : '配置校验通过，出站地址、凭据与工具定义有效（未发起外部调用）'
        await audit('success', null, durationMs, 0, null)
        await this.recordTestStatus(userId, resourceId, 'succeeded', null)
        return {
          ok: true,
          duration_ms: durationMs,
          tools_count: snapshot.definitions.length,
          summary,
          truncated: false,
        }
      }

      // validation of the selected definition occurs before any external request.
      if (!definition) throw new AppError(404, 'TOOL_NOT_FOUND', '未找到指定工具')
      let lease: Awaited<ReturnType<ToolQuota['acquire']>> | null = null
      try {
        lease = this.deps.quota ? await this.deps.quota.acquire(userId, callId, null) : null
      } catch (quotaErr) {
        if (quotaErr instanceof AppError && quotaErr.code === 'TOOL_RATE_LIMITED') {
          quotaRejected = true
          await audit('blocked', 'TOOL_RATE_LIMITED', elapsed(started), 0, definition.risk_level)
          await this.recordTestStatus(userId, resourceId, 'failed', 'TOOL_RATE_LIMITED')
        }
        throw quotaErr
      }
      let outcome: Awaited<ReturnType<typeof executeTool>>
      try {
        outcome = await executeTool({
          toolKind: snapshot.kind,
          builtinAdapter: snapshot.builtinAdapter,
          baseUrl: snapshot.baseUrl,
          definition,
          arguments: args,
          auth: {
            type: snapshot.authType,
            location: snapshot.authLocation,
            key_name: snapshot.authKeyName,
          },
          credential: snapshot.credential,
          runtime: this.runtime,
          taskId: callId,
        })
      } finally {
        await lease?.release()
      }
      await audit('success', null, outcome.durationMs, outcome.resultBytes, definition.risk_level)
      await this.recordTestStatus(userId, resourceId, 'succeeded', null)
      return {
        ok: true,
        duration_ms: outcome.durationMs,
        tools_count: snapshot.definitions.length,
        summary: normalizeSummary(outcome.summary),
        truncated: outcome.truncated,
        ...(snapshot.kind === 'sandbox' ? { exit_code: outcome.exitCode ?? null } : {}),
      }
    } catch (err) {
      if (quotaRejected) throw err
      const durationMs = elapsed(started)
      if (err instanceof ToolExecutionError) {
        await audit('failed', err.code, durationMs, 0, definition?.risk_level ?? null)
        await this.recordTestStatus(userId, resourceId, 'failed', err.code)
        return {
          ok: false,
          duration_ms: durationMs,
          tools_count: snapshot.definitions.length,
          summary: normalizeSummary(err.safeSummary),
          truncated: false,
          error_code: err.code,
          ...(snapshot.kind === 'sandbox' ? { exit_code: null } : {}),
        }
      }
      if (err instanceof AppError) {
        const errorCode = extractErrorCode(err)
        const blocked = err.status === 400 && isBlockedOutboundReason(err)
        await audit(
          blocked ? 'blocked' : 'failed',
          errorCode,
          durationMs,
          0,
          definition?.risk_level ?? null,
        )
        await this.recordTestStatus(userId, resourceId, 'failed', errorCode)
        throw err
      }
      await audit('failed', 'INTERNAL_ERROR', durationMs, 0, definition?.risk_level ?? null)
      throw err
    }
  }

  private async loadSnapshot(
    userId: string,
    resourceId: string,
  ): Promise<ToolDebugSnapshot | null> {
    return this.withUserContext(userId, async (client) => {
      const rows = await client.query<{
        id: string
        name: string
        status: 'enabled' | 'disabled'
        kind: 'builtin' | 'sandbox' | 'http_api' | 'custom'
        builtin_adapter: string | null
        base_url: string | null
        auth_type: 'none' | 'api_key' | 'bearer'
        auth_location: 'header' | 'query' | null
        auth_key_name: string | null
        tool_definitions: unknown
      }>(
        `SELECT r.id, r.name, r.status::text AS status, t.kind::text AS kind,
                t.builtin_adapter, t.base_url, t.auth_type::text AS auth_type,
                t.auth_location::text AS auth_location, t.auth_key_name, t.tool_definitions
         FROM resources r
         JOIN tools t ON t.resource_id = r.id
         WHERE r.id = $1 AND r.user_id = $2 AND r.type = 'tool'`,
        [resourceId, userId],
      )
      const row = rows.rows[0]
      if (!row) return null
      let credential: string | null = null
      let credentialError: AppError | null = null
      if (row.auth_type !== 'none') {
        const credRes = await client.query<{
          ciphertext: Buffer | null
          iv: Buffer | null
          tag: Buffer | null
          dek_wrapped: string | null
          kms_key_id: string | null
        }>(
          `SELECT ciphertext, iv, tag, dek_wrapped, kms_key_id
           FROM integration_credentials
           WHERE user_id = $1 AND resource_id = $2 AND kind = 'tool_api_key'
             AND status = 'active'`,
          [userId, resourceId],
        )
        const cred = credRes.rows[0]
        if (cred) {
          const stored: StoredCredential = {
            ciphertext: cred.ciphertext,
            iv: cred.iv,
            tag: cred.tag,
            dekWrapped: cred.dek_wrapped,
            kmsKeyId: cred.kms_key_id,
          }
          try {
            credential = await this.cipher.decrypt(resourceId, 'tool_api_key', stored)
          } catch {
            credentialError = validationError(
              'auth.value',
              'credential_unavailable',
              '工具凭据无法解密，请重新保存凭据',
            )
          }
        }
      }
      return {
        resourceId: row.id,
        name: row.name,
        status: row.status,
        kind: row.kind,
        builtinAdapter: row.builtin_adapter,
        baseUrl: row.base_url,
        authType: row.auth_type,
        authLocation: row.auth_location,
        authKeyName: row.auth_key_name,
        definitions: parseToolDefinitionList(row.tool_definitions),
        credential,
        credentialError,
      }
    })
  }

  private async recordTestStatus(
    userId: string,
    resourceId: string,
    status: 'succeeded' | 'failed',
    errorCode: string | null,
  ): Promise<void> {
    await this.withUserContext(userId, async (client) => {
      await client.query(
        `UPDATE tools
         SET last_test_status = $1::tool_test_status,
             last_tested_at = now(),
             last_error_code = $2,
             updated_at = updated_at
         WHERE resource_id = $3 AND user_id = $4`,
        [status, errorCode ? errorCode.slice(0, 40) : null, resourceId, userId],
      )
    })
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
}

function toolNotFound(): AppError {
  return new AppError(404, 'NOT_FOUND', '资源不存在')
}

function elapsed(started: number): number {
  return Math.max(0, Math.round(performance.now() - started))
}

function extractErrorCode(err: AppError): string {
  const details = err.details
  if (Array.isArray(details) && details.length > 0) {
    const first = details[0]
    if (typeof first === 'object' && first !== null && 'reason' in first) {
      const reason = (first as { reason?: unknown }).reason
      if (typeof reason === 'string' && reason.length > 0) return reason.slice(0, 40)
    }
  }
  return err.code.slice(0, 40)
}

function isBlockedOutboundReason(err: AppError): boolean {
  if (!Array.isArray(err.details)) return false
  return err.details.some((item) => {
    if (typeof item !== 'object' || item === null) return false
    const record = item as { field?: unknown; reason?: unknown }
    return (
      (record.field === 'url' || record.field === 'base_url') &&
      typeof record.reason === 'string' &&
      [
        'https_required',
        'port_not_allowed',
        'credentials_not_allowed',
        'ip_literal',
        'internal_host',
        'dns_failed',
        'private_address',
        'redirect_blocked',
      ].includes(record.reason)
    )
  })
}

function mapValidationOutboundError(err: unknown): AppError {
  if (err instanceof AppError) return err
  if (typeof err === 'object' && err !== null && 'reason' in err) {
    const reason = String((err as { reason?: unknown }).reason ?? 'invalid_url')
    const message =
      typeof (err as unknown as { message?: unknown }).message === 'string'
        ? (err as unknown as { message: string }).message
        : '出站地址未通过安全校验'
    return new AppError(400, 'VALIDATION_ERROR', message, [{ field: 'url', reason, message }])
  }
  return new AppError(400, 'VALIDATION_ERROR', '出站地址未通过安全校验', [
    { field: 'url', reason: 'invalid_url', message: '出站地址未通过安全校验' },
  ])
}
