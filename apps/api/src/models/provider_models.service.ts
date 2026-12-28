import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { AppConfig } from '@agentstudio/platform'
import {
  PROVIDER_BY_VENDOR,
  providerRuntimeBaseUrl,
  type ModelCapabilities,
  type ModelStatus,
  type ModelType,
  type ProviderKeyStatus,
  type VendorOption,
} from '@agentstudio/contracts'
import type { AuditService, AuditResult } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import {
  ProviderCredentialCipher,
  VaultTransitKms,
  isValidApiKey,
  keyHint,
  type StoredCredential,
  type TransitKms,
} from './provider_credential_cipher.js'
import {
  OpenAICompatibleAdapter,
  ProviderAdapterError,
  adapterErrorMessage,
  type ProviderConnection,
  type ModelTestTarget,
  type RemoteModelItem,
} from './provider_adapter.js'
import {
  OutboundUrlError,
  defaultDnsLookup,
  validateOutboundUrl,
  type DnsLookupFn,
} from './outbound_url.js'
import { assertNoKnowledgeBaseModelRefs, referenceTableExists } from './model_reference_guard.js'
import type {
  ParsedCapabilities,
  providerCreateSchema,
  providerPatchSchema,
  credentialPatchSchema,
  providerVerifySchema,
  modelCreateSchema,
  modelPatchSchema,
  modelListQuerySchema,
} from './models_validation.js'
import type { z } from 'zod'

export interface ModelServiceContext {
  requestId: string
  ip?: string
  userAgent?: string
}

export interface ProviderRow {
  id: string
  user_id: string
  name: string
  alias: string | null
  vendor_option: VendorOption
  base_url: string | null
  credential_ciphertext: Buffer | null
  credential_iv: Buffer | null
  credential_tag: Buffer | null
  credential_dek_wrapped: string | null
  credential_kms_key_id: string | null
  key_hint: string | null
  key_status: ProviderKeyStatus
  verified_at: Date | null
  last_error_code: string | null
  version: number
  created_at: Date
  updated_at: Date
  model_count?: number
}

export interface ModelRow {
  id: string
  user_id: string
  provider_id: string
  name: string
  model_key: string
  type: ModelType
  status: ModelStatus
  capabilities: ModelCapabilities
  embedding_dim: number | null
  tested_at: Date | null
  created_at: Date
  updated_at: Date
}

export interface ProviderView {
  id: string
  name: string
  vendor_option: VendorOption
  alias: string | null
  base_url: string | null
  key_hint: string | null
  key_status: ProviderKeyStatus
  verified_at: string | null
  last_error_code: string | null
  model_count: number
  version: number
  created_at: string
  updated_at: string
  affected_count?: number
  default_model_id?: string | null
  affected_knowledge_bases?: number
}

export interface ModelView {
  id: string
  provider_id: string
  name: string
  model_key: string
  type: ModelType
  embedding_dim: number | null
  capabilities: ModelCapabilities
  status: ModelStatus
  tested_at: string | null
  created_at: string
  updated_at: string
}

export interface ProviderDeleteResult {
  deleted: true
  affected_count: number
  default_model_id: string | null
  affected_knowledge_bases: number
}

export interface ProviderVerifyResult {
  ok: boolean
  key_status: ProviderKeyStatus
  error_code?: string
}

export interface ModelTestResult {
  ok: boolean
  duration_ms: number
  error_code?: string
}

export interface ChatModelResolution {
  modelId: string
  modelName: string
  modelKey: string
  modelCapabilities: ModelCapabilities
  providerId: string
  providerName: string
  providerVendor: VendorOption
  providerKeyStatus: ProviderKeyStatus
  globalInstructions: string
}

export interface ChatProviderConnection {
  providerId: string
  providerName: string
  baseUrl: string
  apiKey: string
}

interface ReferenceCleanup {
  affectedAgents: number
  affectedKnowledgeBases: number
  defaultModelId: string | null
}

const PROVIDER_COLUMNS = `id, user_id, name, alias, vendor_option, base_url,
  credential_ciphertext, credential_iv, credential_tag, credential_dek_wrapped,
  credential_kms_key_id, key_hint, key_status, verified_at, last_error_code,
  version, created_at, updated_at`

const MODEL_COLUMNS = `id, user_id, provider_id, name, model_key, type, status,
  capabilities, embedding_dim, tested_at, created_at, updated_at`

function iso(value: Date | string | null): string | null {
  if (value === null) return null
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function mapProvider(row: ProviderRow): ProviderView {
  return {
    id: row.id,
    name: row.name,
    vendor_option: row.vendor_option,
    alias: row.alias,
    base_url: row.base_url,
    key_hint: row.key_hint,
    key_status: row.key_status,
    verified_at: iso(row.verified_at),
    last_error_code: row.last_error_code,
    model_count: row.model_count ?? 0,
    version: row.version,
    created_at: iso(row.created_at) ?? new Date(0).toISOString(),
    updated_at: iso(row.updated_at) ?? new Date(0).toISOString(),
  }
}

function mapModel(row: ModelRow): ModelView {
  return {
    id: row.id,
    provider_id: row.provider_id,
    name: row.name,
    model_key: row.model_key,
    type: row.type,
    embedding_dim: row.embedding_dim,
    capabilities: row.capabilities ?? {},
    status: row.status,
    tested_at: iso(row.tested_at),
    created_at: iso(row.created_at) ?? new Date(0).toISOString(),
    updated_at: iso(row.updated_at) ?? new Date(0).toISOString(),
  }
}

export interface ProviderModelsServiceDeps {
  pool: Pool
  audit: AuditService
  config: AppConfig
  kms?: TransitKms
  dnsLookup?: DnsLookupFn
  adapter?: OpenAICompatibleAdapter
}

export class ProviderModelsService {
  private readonly pool: Pool
  private readonly audit: AuditService
  private readonly cipher: ProviderCredentialCipher
  private readonly adapter: OpenAICompatibleAdapter
  private readonly dnsLookup: DnsLookupFn

  constructor(deps: ProviderModelsServiceDeps) {
    this.pool = deps.pool
    this.audit = deps.audit
    this.cipher = new ProviderCredentialCipher(deps.kms ?? new VaultTransitKms(deps.config))
    this.adapter = deps.adapter ?? new OpenAICompatibleAdapter()
    this.dnsLookup = deps.dnsLookup ?? defaultDnsLookup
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

  private async lockUser(client: PoolClient, userId: string): Promise<void> {
    const res = await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId])
    if (res.rowCount !== 1) {
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
  }

  private async auditLog(input: {
    userId: string
    action: string
    result: AuditResult
    context: ModelServiceContext
    target?: string | null
    metadata?: Record<string, unknown>
  }): Promise<void> {
    await this.audit.log({
      userId: input.userId,
      category: '模型服务',
      action: input.action,
      result: input.result,
      requestId: input.context.requestId,
      target: input.target ?? null,
      ip: input.context.ip,
      userAgent: input.context.userAgent,
      metadata: input.metadata ?? null,
    })
  }

  private async validateBaseUrl(raw: string): Promise<string> {
    try {
      const validated = await validateOutboundUrl(raw, { dnsLookup: this.dnsLookup })
      return validated.normalizedUrl
    } catch (err) {
      if (err instanceof OutboundUrlError) {
        throw new AppError(400, 'VALIDATION_ERROR', err.message, [
          { field: 'base_url', reason: err.reason },
        ])
      }
      throw new AppError(400, 'VALIDATION_ERROR', 'Base URL 校验失败', [
        { field: 'base_url', reason: 'invalid_url' },
      ])
    }
  }

  private mapAdapterError(err: ProviderAdapterError): AppError {
    const status =
      err.code === 'PROVIDER_AUTH_FAILED'
        ? 502
        : err.code === 'PROVIDER_RATE_LIMITED'
          ? 502
          : err.code === 'PROVIDER_TIMEOUT'
            ? 504
            : err.code === 'VALIDATION_ERROR'
              ? 400
              : 503
    const details =
      err.providerStatus === undefined ? undefined : { provider_status: err.providerStatus }
    return new AppError(status, err.code, adapterErrorMessage(err), details, err.retryAfterSeconds)
  }

  private runtimeBaseUrl(row: Pick<ProviderRow, 'vendor_option' | 'base_url'>): string {
    return providerRuntimeBaseUrl(PROVIDER_BY_VENDOR[row.vendor_option], row.base_url)
  }

  private async decryptProviderKey(row: ProviderRow): Promise<string> {
    const stored: StoredCredential = {
      ciphertext: row.credential_ciphertext,
      iv: row.credential_iv,
      tag: row.credential_tag,
      dekWrapped: row.credential_dek_wrapped,
      kmsKeyId: row.credential_kms_key_id,
    }
    try {
      return await this.cipher.decrypt(row.id, stored)
    } catch {
      throw new AppError(502, 'PROVIDER_AUTH_FAILED', '无法读取供应商密钥，请更新密钥')
    }
  }

  private async loadProvider(
    client: PoolClient,
    userId: string,
    providerId: string,
    forUpdate = false,
  ): Promise<ProviderRow | undefined> {
    const res = await client.query<ProviderRow>(
      `SELECT ${PROVIDER_COLUMNS} FROM providers WHERE id = $1 AND user_id = $2${
        forUpdate ? ' FOR UPDATE' : ''
      }`,
      [providerId, userId],
    )
    return res.rows[0]
  }

  private async loadModel(
    client: PoolClient,
    userId: string,
    modelId: string,
    forUpdate = false,
  ): Promise<ModelRow | undefined> {
    const res = await client.query<ModelRow>(
      `SELECT ${MODEL_COLUMNS} FROM models WHERE id = $1 AND user_id = $2${
        forUpdate ? ' FOR UPDATE' : ''
      }`,
      [modelId, userId],
    )
    return res.rows[0]
  }

  private async findFallbackChatModel(
    client: PoolClient,
    userId: string,
    excludedModelIds: string[],
  ): Promise<string | null> {
    const res = await client.query<{ id: string }>(
      `SELECT m.id FROM models m
       JOIN providers p ON p.id = m.provider_id AND p.user_id = m.user_id
       WHERE m.user_id = $1
         AND m.type = 'chat'
         AND m.status = 'enabled'
         AND p.key_status = 'active'
         AND NOT (m.id = ANY($2::uuid[]))
       ORDER BY m.created_at ASC, m.id ASC
       LIMIT 1`,
      [userId, excludedModelIds],
    )
    return res.rows[0]?.id ?? null
  }

  private async cleanupReferences(
    client: PoolClient,
    userId: string,
    affectedModelIds: string[],
  ): Promise<ReferenceCleanup> {
    let affectedAgents = 0
    let affectedKnowledgeBases = 0
    let defaultModelId: string | null = null
    if (affectedModelIds.length === 0)
      return { affectedAgents, affectedKnowledgeBases, defaultModelId }

    const settings = await client.query<{ default_model_id: string | null }>(
      'SELECT default_model_id FROM user_settings WHERE user_id = $1 FOR UPDATE',
      [userId],
    )
    if (settings.rows[0]) {
      const currentDefault = settings.rows[0].default_model_id
      if (currentDefault && affectedModelIds.includes(currentDefault)) {
        const fallback = await this.findFallbackChatModel(client, userId, affectedModelIds)
        await client.query(
          `UPDATE user_settings
           SET default_model_id = $2, updated_at = now()
           WHERE user_id = $1`,
          [userId, fallback],
        )
        defaultModelId = fallback
      } else {
        defaultModelId = currentDefault
      }
    }

    if (await referenceTableExists(client, 'agents')) {
      const res = await client.query(
        `UPDATE agents
         SET model_id = NULL, version = version + 1, updated_at = now()
         WHERE user_id = $1 AND model_id = ANY($2::uuid[])`,
        [userId, affectedModelIds],
      )
      affectedAgents = res.rowCount ?? 0
    }

    if (await referenceTableExists(client, 'knowledge_bases')) {
      const countRes = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM knowledge_bases
         WHERE user_id = $1 AND (agent_model_id = ANY($2::uuid[]) OR vlm_model_id = ANY($2::uuid[]))`,
        [userId, affectedModelIds],
      )
      affectedKnowledgeBases = countRes.rows[0]?.total ?? 0
      if (affectedKnowledgeBases > 0) {
        await client.query(
          `UPDATE knowledge_bases
           SET agent_model_id = CASE WHEN agent_model_id = ANY($2::uuid[]) THEN NULL ELSE agent_model_id END,
               vlm_model_id = CASE WHEN vlm_model_id = ANY($2::uuid[]) THEN NULL ELSE vlm_model_id END,
               updated_at = now()
           WHERE user_id = $1 AND (agent_model_id = ANY($2::uuid[]) OR vlm_model_id = ANY($2::uuid[]))`,
          [userId, affectedModelIds],
        )
      }
    }
    return { affectedAgents, affectedKnowledgeBases, defaultModelId }
  }

  private async ensureNotLastChatProvider(
    client: PoolClient,
    userId: string,
    provider: ProviderRow,
    models: Array<Pick<ModelRow, 'id' | 'type' | 'status'>>,
  ): Promise<void> {
    if (provider.key_status !== 'active') return
    const providerChats = models.filter(
      (model) => model.type === 'chat' && model.status === 'enabled',
    )
    if (providerChats.length === 0) return
    const res = await client.query<{ remaining: number }>(
      `SELECT count(*)::int AS remaining FROM models m
       JOIN providers p ON p.id = m.provider_id AND p.user_id = m.user_id
       WHERE m.user_id = $1
         AND m.type = 'chat'
         AND m.status = 'enabled'
         AND p.key_status = 'active'
         AND p.id <> $2`,
      [userId, provider.id],
    )
    if ((res.rows[0]?.remaining ?? 0) === 0) {
      throw new AppError(409, 'LAST_CHAT_MODEL_REQUIRED', '至少保留一个可用对话模型')
    }
  }

  private async ensureNotLastChatModel(
    client: PoolClient,
    userId: string,
    model: ModelRow,
    provider: ProviderRow,
  ): Promise<void> {
    if (model.type !== 'chat' || model.status !== 'enabled' || provider.key_status !== 'active') {
      return
    }
    const res = await client.query<{ remaining: number }>(
      `SELECT count(*)::int AS remaining FROM models m
       JOIN providers p ON p.id = m.provider_id AND p.user_id = m.user_id
       WHERE m.user_id = $1
         AND m.type = 'chat'
         AND m.status = 'enabled'
         AND p.key_status = 'active'
         AND m.id <> $2`,
      [userId, model.id],
    )
    if ((res.rows[0]?.remaining ?? 0) === 0) {
      throw new AppError(409, 'LAST_CHAT_MODEL_REQUIRED', '至少保留一个可用对话模型')
    }
  }

  private async listProviderModels(
    client: PoolClient,
    userId: string,
    providerId: string,
  ): Promise<ModelRow[]> {
    const res = await client.query<ModelRow>(
      `SELECT ${MODEL_COLUMNS} FROM models WHERE user_id = $1 AND provider_id = $2 ORDER BY created_at ASC, id ASC`,
      [userId, providerId],
    )
    return res.rows
  }

  private async providerViewWithCount(
    client: PoolClient,
    userId: string,
    providerId: string,
  ): Promise<ProviderView> {
    const res = await client.query<ProviderRow>(
      `SELECT ${PROVIDER_COLUMNS},
        (SELECT count(*)::int FROM models m WHERE m.user_id = providers.user_id AND m.provider_id = providers.id) AS model_count
       FROM providers WHERE id = $1 AND user_id = $2`,
      [providerId, userId],
    )
    const row = res.rows[0]
    if (!row) throw new AppError(404, 'NOT_FOUND', '供应商不存在')
    return mapProvider(row)
  }

  /**
   * Resolves the chat model used by the conversation gateway without decrypting its credential.
   * Explicit model_id must belong to the caller and be an enabled chat model; otherwise the
   * user's default chat model is used (falling back to the earliest enabled chat model).
   */
  async resolveChatModel(userId: string, requestedModelId?: string): Promise<ChatModelResolution> {
    return this.withUserContext(userId, async (client) => {
      const settings = await client.query<{
        default_model_id: string | null
        global_instructions: string
      }>(`SELECT default_model_id, global_instructions FROM user_settings WHERE user_id = $1`, [
        userId,
      ])
      const globalInstructions = settings.rows[0]?.global_instructions ?? ''
      const unavailable = (reason: string): AppError =>
        new AppError(503, 'MODEL_UNAVAILABLE', '当前模型不可用，请启用模型或更换其他模型。', {
          reason,
          action: { label: '去配置模型服务', route: '/models' },
        })
      let model: ModelRow | undefined
      if (requestedModelId) {
        const res = await client.query<ModelRow>(
          `SELECT ${MODEL_COLUMNS} FROM models WHERE id = $1 AND user_id = $2`,
          [requestedModelId, userId],
        )
        model = res.rows[0]
        if (!model) throw unavailable('requested_model_not_found')
        if (model.type !== 'chat') throw unavailable('requested_model_not_chat')
      } else if (settings.rows[0]?.default_model_id) {
        const res = await client.query<ModelRow>(
          `SELECT ${MODEL_COLUMNS} FROM models WHERE id = $1 AND user_id = $2`,
          [settings.rows[0].default_model_id, userId],
        )
        model = res.rows[0]
        if (!model) throw unavailable('default_model_not_found')
      } else {
        const res = await client.query<ModelRow>(
          `SELECT ${MODEL_COLUMNS} FROM models
           WHERE user_id = $1 AND type = 'chat' AND status = 'enabled'
           ORDER BY created_at ASC, id ASC
           LIMIT 1`,
          [userId],
        )
        model = res.rows[0]
      }
      if (!model) throw unavailable('no_available_chat_model')
      if (model.type !== 'chat' || model.status !== 'enabled') {
        throw unavailable('model_disabled')
      }
      const providerRes = await client.query<ProviderRow>(
        `SELECT ${PROVIDER_COLUMNS} FROM providers WHERE id = $1 AND user_id = $2`,
        [model.provider_id, userId],
      )
      const provider = providerRes.rows[0]
      if (!provider || provider.key_status === 'disabled') {
        throw unavailable('provider_disabled')
      }
      if (provider.key_status === 'invalid') {
        throw new AppError(
          502,
          'PROVIDER_AUTH_FAILED',
          '供应商密钥无效或已过期，请到「模型服务」更新密钥。',
          {
            action: { label: '去配置模型服务', route: '/models' },
          },
        )
      }
      return {
        modelId: model.id,
        modelName: model.name,
        modelKey: model.model_key,
        modelCapabilities: model.capabilities ?? {},
        providerId: provider.id,
        providerName: provider.name,
        providerVendor: provider.vendor_option,
        providerKeyStatus: provider.key_status,
        globalInstructions,
      }
    })
  }

  /** Decrypts the provider credential after the SSE meta event, just before the upstream call. */
  async resolveChatProviderConnection(
    userId: string,
    providerId: string,
  ): Promise<ChatProviderConnection> {
    return this.withUserContext(userId, async (client) => {
      const provider = await this.loadProvider(client, userId, providerId)
      if (!provider) throw new AppError(404, 'NOT_FOUND', '供应商不存在')
      if (provider.key_status === 'disabled') {
        throw new AppError(503, 'MODEL_UNAVAILABLE', '模型所属供应商已停用，请检查模型配置')
      }
      if (provider.key_status === 'invalid' || provider.credential_ciphertext === null) {
        throw new AppError(502, 'PROVIDER_AUTH_FAILED', '供应商鉴权失败，请检查 API Key')
      }
      const apiKey = await this.decryptProviderKey(provider)
      return {
        providerId: provider.id,
        providerName: provider.name,
        baseUrl: this.runtimeBaseUrl(provider),
        apiKey,
      }
    })
  }

  /** Marks a provider key invalid after a real upstream 401/403. */
  async markProviderAuthFailed(userId: string, providerId: string): Promise<void> {
    await this.withUserContext(userId, async (client) => {
      await client.query(
        `UPDATE providers
         SET key_status = 'invalid', last_error_code = 'PROVIDER_AUTH_FAILED',
             version = version + 1, updated_at = now()
         WHERE id = $1 AND user_id = $2 AND key_status <> 'disabled'`,
        [providerId, userId],
      )
    })
  }

  async listProviders(userId: string): Promise<{ items: ProviderView[] }> {
    return this.withUserContext(userId, async (client) => {
      const res = await client.query<ProviderRow>(
        `SELECT ${PROVIDER_COLUMNS},
          (SELECT count(*)::int FROM models m WHERE m.user_id = providers.user_id AND m.provider_id = providers.id) AS model_count
         FROM providers WHERE user_id = $1 ORDER BY created_at ASC, id ASC`,
        [userId],
      )
      return { items: res.rows.map(mapProvider) }
    })
  }

  async createProvider(
    userId: string,
    input: z.infer<typeof providerCreateSchema>,
    context: ModelServiceContext,
  ): Promise<ProviderView> {
    const catalog = PROVIDER_BY_VENDOR[input.vendor_option]
    if (!catalog.enabled) {
      throw new AppError(400, 'VALIDATION_ERROR', '当前未启用该供应商', [
        { field: 'vendor_option', reason: 'provider_disabled' },
      ])
    }
    const isCustom = input.vendor_option === 'custom_openai_compatible'
    if (isCustom && input.alias === undefined) {
      throw new AppError(400, 'VALIDATION_ERROR', '自定义供应商必须填写别名', [
        { field: 'alias', reason: 'required' },
      ])
    }
    if (!isCustom && input.alias !== undefined) {
      throw new AppError(400, 'VALIDATION_ERROR', '预设供应商使用固定名称，不能填写别名', [
        { field: 'alias', reason: 'not_allowed_for_preset' },
      ])
    }
    if (isCustom && !input.base_url?.trim()) {
      throw new AppError(400, 'VALIDATION_ERROR', '自定义供应商必须填写 Base URL', [
        { field: 'base_url', reason: 'required' },
      ])
    }
    const normalizedBaseUrl = input.base_url?.trim()
      ? await this.validateBaseUrl(input.base_url)
      : null
    const displayName = isCustom ? input.alias! : catalog.display_name
    const alias = isCustom ? input.alias! : null
    const providerId = randomUUID()

    // Fail duplicate names before making an external credential verification call.
    await this.withUserContext(userId, async (client) => {
      const dup = await client.query(
        'SELECT 1 FROM providers WHERE user_id = $1 AND lower(name) = lower($2)',
        [userId, displayName],
      )
      if (dup.rowCount) {
        throw new AppError(409, 'CONFLICT', '供应商名称已存在', [
          { field: 'name', reason: 'duplicate' },
        ])
      }
      if (input.model) {
        const modelDup = await client.query(
          'SELECT 1 FROM models WHERE user_id = $1 AND lower(name) = lower($2)',
          [userId, input.model.name],
        )
        if (modelDup.rowCount) {
          throw new AppError(409, 'CONFLICT', '模型名称已存在', [
            { field: 'model.name', reason: 'duplicate' },
          ])
        }
      }
    })

    const connectionBaseUrl = normalizedBaseUrl ?? catalog.default_base_url
    if (!connectionBaseUrl) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Base URL 不合法', [
        { field: 'base_url', reason: 'required' },
      ])
    }
    let keyStatus: ProviderKeyStatus = 'invalid'
    let verifiedAt: Date | null = null
    if (input.verify) {
      const connection: ProviderConnection = { baseUrl: connectionBaseUrl, apiKey: input.api_key }
      try {
        try {
          await this.adapter.verifyCredential(connection)
        } catch (err) {
          if (
            err instanceof ProviderAdapterError &&
            err.code === 'MODEL_UNAVAILABLE' &&
            input.model
          ) {
            await this.adapter.testModel(connection, {
              model_key: input.model.model_key,
              type: input.model.type,
              embedding_dim: input.model.embedding_dim ?? null,
              capabilities: {},
            })
          } else {
            throw err
          }
        }
      } catch (err) {
        const mapped =
          err instanceof ProviderAdapterError
            ? this.mapAdapterError(err)
            : new AppError(503, 'PROVIDER_UNAVAILABLE', '供应商服务暂不可用，请稍后重试')
        await this.auditLog({
          userId,
          action: 'provider_added',
          result: 'failed',
          context,
          target: displayName,
          metadata: {
            vendor_option: input.vendor_option,
            error_code: mapped.code,
          },
        })
        throw mapped
      }
      keyStatus = 'active'
      verifiedAt = new Date()
    }

    const encrypted = await this.cipher.encrypt(providerId, input.api_key)
    const hint = keyHint(input.api_key)

    const created = await this.withUserContext(userId, async (client) => {
      await this.lockUser(client, userId)
      const dup = await client.query(
        'SELECT 1 FROM providers WHERE user_id = $1 AND lower(name) = lower($2)',
        [userId, displayName],
      )
      if (dup.rowCount) {
        throw new AppError(409, 'CONFLICT', '供应商名称已存在', [
          { field: 'name', reason: 'duplicate' },
        ])
      }
      if (input.model) {
        const modelDup = await client.query(
          'SELECT 1 FROM models WHERE user_id = $1 AND lower(name) = lower($2)',
          [userId, input.model.name],
        )
        if (modelDup.rowCount) {
          throw new AppError(409, 'CONFLICT', '模型名称已存在', [
            { field: 'model.name', reason: 'duplicate' },
          ])
        }
      }
      const insertProvider = await client.query<ProviderRow>(
        `INSERT INTO providers (
           id, user_id, name, alias, vendor_option, base_url,
           credential_ciphertext, credential_iv, credential_tag, credential_dek_wrapped,
           credential_kms_key_id, key_hint, key_status, verified_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING ${PROVIDER_COLUMNS}`,
        [
          providerId,
          userId,
          displayName,
          alias,
          input.vendor_option,
          normalizedBaseUrl,
          encrypted.ciphertext,
          encrypted.iv,
          encrypted.tag,
          encrypted.dekWrapped,
          encrypted.kmsKeyId,
          hint,
          keyStatus,
          verifiedAt,
        ],
      )
      const providerRow = insertProvider.rows[0]!
      let modelRow: ModelRow | undefined
      if (input.model) {
        const insertedModel = await client.query<ModelRow>(
          `INSERT INTO models (user_id, provider_id, name, model_key, type, embedding_dim)
           VALUES ($1,$2,$3,$4,$5,$6)
           RETURNING ${MODEL_COLUMNS}`,
          [
            userId,
            providerId,
            input.model.name,
            input.model.model_key,
            input.model.type,
            input.model.embedding_dim ?? null,
          ],
        )
        modelRow = insertedModel.rows[0]
      }
      return { providerRow, modelRow }
    })

    await this.auditLog({
      userId,
      action: 'provider_added',
      result: 'success',
      context,
      target: created.providerRow.name,
      metadata: {
        provider_id: created.providerRow.id,
        vendor_option: created.providerRow.vendor_option,
        key_status: created.providerRow.key_status,
        verified: input.verify,
      },
    })
    if (created.modelRow) {
      await this.auditLog({
        userId,
        action: 'model_added',
        result: 'success',
        context,
        target: created.modelRow.name,
        metadata: {
          model_id: created.modelRow.id,
          provider_id: providerId,
          model_type: created.modelRow.type,
        },
      })
    }
    return mapProvider({ ...created.providerRow, model_count: created.modelRow ? 1 : 0 })
  }

  async updateProvider(
    userId: string,
    providerId: string,
    input: z.infer<typeof providerPatchSchema>,
    context: ModelServiceContext,
  ): Promise<ProviderView> {
    const existing = await this.withUserContext(userId, (client) =>
      this.loadProvider(client, userId, providerId),
    )
    if (!existing) throw new AppError(404, 'NOT_FOUND', '供应商不存在')
    const isCustom = existing.vendor_option === 'custom_openai_compatible'
    if (!isCustom && input.alias !== undefined) {
      throw new AppError(400, 'VALIDATION_ERROR', '预设供应商使用固定名称，不能填写别名', [
        { field: 'alias', reason: 'not_allowed_for_preset' },
      ])
    }
    if (isCustom && input.alias === undefined && existing.alias === null) {
      throw new AppError(400, 'VALIDATION_ERROR', '自定义供应商必须填写别名', [
        { field: 'alias', reason: 'required' },
      ])
    }
    const normalizedBaseUrl =
      input.base_url !== undefined ? await this.validateBaseUrl(input.base_url) : existing.base_url
    const newAlias = isCustom && input.alias !== undefined ? input.alias : existing.alias
    const newName = isCustom && input.alias !== undefined ? input.alias : existing.name

    const updated = await this.withUserContext(userId, async (client) => {
      await this.lockUser(client, userId)
      const row = await this.loadProvider(client, userId, providerId, true)
      if (!row) throw new AppError(404, 'NOT_FOUND', '供应商不存在')
      if (newName.toLowerCase() !== row.name.toLowerCase()) {
        const dup = await client.query(
          'SELECT 1 FROM providers WHERE user_id = $1 AND lower(name) = lower($2) AND id <> $3',
          [userId, newName, providerId],
        )
        if (dup.rowCount) {
          throw new AppError(409, 'CONFLICT', '供应商名称已存在', [
            { field: 'alias', reason: 'duplicate' },
          ])
        }
      }
      await client.query(
        `UPDATE providers
         SET name = $3, alias = $4, base_url = $5, version = version + 1, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [providerId, userId, newName, newAlias, normalizedBaseUrl],
      )
      return this.providerViewWithCount(client, userId, providerId)
    })
    await this.auditLog({
      userId,
      action: 'provider_updated',
      result: 'success',
      context,
      target: updated.name,
      metadata: {
        provider_id: providerId,
        alias_changed: newAlias !== existing.alias,
        base_url_changed: normalizedBaseUrl !== existing.base_url,
      },
    })
    return updated
  }

  async updateCredential(
    userId: string,
    providerId: string,
    input: z.infer<typeof credentialPatchSchema>,
    context: ModelServiceContext,
  ): Promise<ProviderView> {
    const existing = await this.withUserContext(userId, (client) =>
      this.loadProvider(client, userId, providerId),
    )
    if (!existing) throw new AppError(404, 'NOT_FOUND', '供应商不存在')

    if (input.api_key !== undefined) {
      const apiKey = input.api_key
      if (!isValidApiKey(apiKey)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'API Key 格式不正确', [
          { field: 'api_key', reason: 'invalid' },
        ])
      }
      const connection: ProviderConnection = {
        baseUrl: this.runtimeBaseUrl(existing),
        apiKey,
      }
      try {
        await this.adapter.verifyCredential(connection)
      } catch (err) {
        const mapped =
          err instanceof ProviderAdapterError
            ? this.mapAdapterError(err)
            : new AppError(503, 'PROVIDER_UNAVAILABLE', '供应商服务暂不可用，请稍后重试')
        await this.auditLog({
          userId,
          action: 'provider_credential_updated',
          result: 'failed',
          context,
          target: existing.name,
          metadata: { provider_id: providerId, error_code: mapped.code },
        })
        throw mapped
      }
      const encrypted = await this.cipher.encrypt(providerId, apiKey)
      const hint = keyHint(apiKey)
      const updated = await this.withUserContext(userId, async (client) => {
        await this.lockUser(client, userId)
        await client.query(
          `UPDATE providers
           SET credential_ciphertext = $3, credential_iv = $4, credential_tag = $5,
               credential_dek_wrapped = $6, credential_kms_key_id = $7,
               key_hint = $8, key_status = 'active', verified_at = now(),
               last_error_code = NULL, version = version + 1, updated_at = now()
           WHERE id = $1 AND user_id = $2`,
          [
            providerId,
            userId,
            encrypted.ciphertext,
            encrypted.iv,
            encrypted.tag,
            encrypted.dekWrapped,
            encrypted.kmsKeyId,
            hint,
          ],
        )
        return this.providerViewWithCount(client, userId, providerId)
      })
      await this.auditLog({
        userId,
        action: 'provider_credential_updated',
        result: 'success',
        context,
        target: updated.name,
        metadata: { provider_id: providerId, key_status: 'active' },
      })
      return updated
    }

    if (input.key_status === 'active') {
      if (!existing.credential_ciphertext || !existing.key_hint) {
        throw new AppError(400, 'VALIDATION_ERROR', '尚未保存供应商密钥', [
          { field: 'key_status', reason: 'credential_missing' },
        ])
      }
      const updated = await this.withUserContext(userId, async (client) => {
        await this.lockUser(client, userId)
        await client.query(
          `UPDATE providers
           SET key_status = 'active', last_error_code = NULL, version = version + 1, updated_at = now()
           WHERE id = $1 AND user_id = $2`,
          [providerId, userId],
        )
        return this.providerViewWithCount(client, userId, providerId)
      })
      await this.auditLog({
        userId,
        action: 'provider_credential_updated',
        result: 'success',
        context,
        target: updated.name,
        metadata: { provider_id: providerId, key_status: 'active' },
      })
      return updated
    }

    // Disabling the provider/key is idempotent when already disabled; otherwise check references, revoke default model links, and audit.
    if (existing.key_status === 'disabled') {
      return mapProvider({
        ...existing,
        model_count:
          (await this.listProviders(userId)).items.find((item) => item.id === providerId)
            ?.model_count ?? 0,
      })
    }
    const result = await this.withUserContext(userId, async (client) => {
      await this.lockUser(client, userId)
      const row = await this.loadProvider(client, userId, providerId, true)
      if (!row) throw new AppError(404, 'NOT_FOUND', '供应商不存在')
      const models = await this.listProviderModels(client, userId, providerId)
      const embeddingOrRerank = models
        .filter((model) => model.type === 'embedding' || model.type === 'rerank')
        .map((model) => model.id)
      await assertNoKnowledgeBaseModelRefs(
        client,
        userId,
        embeddingOrRerank,
        '该供应商的嵌入或重排模型正被知识库使用，无法停用',
      )
      await this.ensureNotLastChatProvider(client, userId, row, models)
      await client.query(
        `UPDATE providers
         SET key_status = 'disabled', version = version + 1, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [providerId, userId],
      )
      const cleanup = await this.cleanupReferences(
        client,
        userId,
        models.map((model) => model.id),
      )
      const view = await this.providerViewWithCount(client, userId, providerId)
      return { view, cleanup }
    })
    await this.auditLog({
      userId,
      action: 'provider_credential_updated',
      result: 'success',
      context,
      target: result.view.name,
      metadata: {
        provider_id: providerId,
        key_status: 'disabled',
        affected_count: result.cleanup.affectedAgents,
      },
    })
    return {
      ...result.view,
      affected_count: result.cleanup.affectedAgents,
      default_model_id: result.cleanup.defaultModelId,
      affected_knowledge_bases: result.cleanup.affectedKnowledgeBases,
    }
  }

  async verifyProvider(
    userId: string,
    providerId: string,
    input: z.infer<typeof providerVerifySchema>,
    context: ModelServiceContext,
  ): Promise<ProviderVerifyResult> {
    const existing = await this.withUserContext(userId, (client) =>
      this.loadProvider(client, userId, providerId),
    )
    if (!existing) throw new AppError(404, 'NOT_FOUND', '供应商不存在')

    if (input.api_key !== undefined) {
      const connection: ProviderConnection = {
        baseUrl: this.runtimeBaseUrl(existing),
        apiKey: input.api_key,
      }
      try {
        await this.adapter.verifyCredential(connection)
        await this.auditLog({
          userId,
          action: 'provider_verified',
          result: 'success',
          context,
          target: existing.name,
          metadata: { provider_id: providerId, temporary_key: true },
        })
        return { ok: true, key_status: 'active' }
      } catch (err) {
        const code = err instanceof ProviderAdapterError ? err.code : 'PROVIDER_UNAVAILABLE'
        await this.auditLog({
          userId,
          action: 'provider_verified',
          result: 'failed',
          context,
          target: existing.name,
          metadata: { provider_id: providerId, temporary_key: true, error_code: code },
        })
        return { ok: false, key_status: 'invalid', error_code: code }
      }
    }

    if (!existing.credential_ciphertext) {
      throw new AppError(400, 'VALIDATION_ERROR', '尚未保存供应商密钥', [
        { field: 'api_key', reason: 'required' },
      ])
    }
    if (existing.key_status === 'disabled') {
      return { ok: false, key_status: 'disabled', error_code: 'MODEL_UNAVAILABLE' }
    }
    const apiKey = await this.decryptProviderKey(existing)
    const connection: ProviderConnection = { baseUrl: this.runtimeBaseUrl(existing), apiKey }
    const started = Date.now()
    try {
      await this.adapter.verifyCredential(connection)
      const updated = await this.withUserContext(userId, async (client) => {
        await client.query(
          `UPDATE providers
           SET key_status = 'active', verified_at = now(), last_error_code = NULL,
               version = version + 1, updated_at = now()
           WHERE id = $1 AND user_id = $2 AND key_status <> 'disabled'`,
          [providerId, userId],
        )
        const res = await client.query<{ key_status: ProviderKeyStatus }>(
          'SELECT key_status FROM providers WHERE id = $1 AND user_id = $2',
          [providerId, userId],
        )
        return res.rows[0]?.key_status ?? existing.key_status
      })
      await this.auditLog({
        userId,
        action: 'provider_verified',
        result: 'success',
        context,
        target: existing.name,
        metadata: { provider_id: providerId, duration_ms: Date.now() - started },
      })
      return { ok: updated === 'active', key_status: updated }
    } catch (err) {
      const adapterErr =
        err instanceof ProviderAdapterError
          ? err
          : new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'verify failed')
      const newStatus: ProviderKeyStatus =
        adapterErr.code === 'PROVIDER_AUTH_FAILED' ? 'invalid' : existing.key_status
      await this.withUserContext(userId, async (client) => {
        await client.query(
          `UPDATE providers
           SET key_status = $3, last_error_code = $4, version = version + 1, updated_at = now()
           WHERE id = $1 AND user_id = $2 AND key_status <> 'disabled'`,
          [providerId, userId, newStatus, adapterErr.code],
        )
      })
      await this.auditLog({
        userId,
        action: 'provider_verified',
        result: 'failed',
        context,
        target: existing.name,
        metadata: {
          provider_id: providerId,
          error_code: adapterErr.code,
          duration_ms: Date.now() - started,
        },
      })
      return { ok: false, key_status: newStatus, error_code: adapterErr.code }
    }
  }

  async listRemoteModels(
    userId: string,
    providerId: string,
    context: ModelServiceContext,
  ): Promise<{ items: RemoteModelItem[] }> {
    const existing = await this.withUserContext(userId, (client) =>
      this.loadProvider(client, userId, providerId),
    )
    if (!existing) throw new AppError(404, 'NOT_FOUND', '供应商不存在')
    if (existing.key_status === 'disabled') {
      throw new AppError(503, 'MODEL_UNAVAILABLE', '供应商已停用，无法发现模型')
    }
    if (existing.key_status !== 'active') {
      throw new AppError(502, 'PROVIDER_AUTH_FAILED', '供应商密钥校验失败，请先更新密钥')
    }
    const apiKey = await this.decryptProviderKey(existing)
    const connection: ProviderConnection = { baseUrl: this.runtimeBaseUrl(existing), apiKey }
    try {
      const items = await this.adapter.listRemoteModels(connection)
      await this.auditLog({
        userId,
        action: 'provider_models_discovered',
        result: 'success',
        context,
        target: existing.name,
        metadata: { provider_id: providerId, count: items.length },
      })
      return { items }
    } catch (err) {
      const adapterErr =
        err instanceof ProviderAdapterError
          ? err
          : new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'discover failed')
      if (adapterErr.code === 'PROVIDER_AUTH_FAILED') {
        await this.withUserContext(userId, async (client) => {
          await client.query(
            `UPDATE providers
             SET key_status = 'invalid', last_error_code = $3, version = version + 1, updated_at = now()
             WHERE id = $1 AND user_id = $2 AND key_status <> 'disabled'`,
            [providerId, userId, adapterErr.code],
          )
        })
      }
      await this.auditLog({
        userId,
        action: 'provider_models_discovered',
        result: 'failed',
        context,
        target: existing.name,
        metadata: { provider_id: providerId, error_code: adapterErr.code },
      })
      throw this.mapAdapterError(adapterErr)
    }
  }

  async deleteProvider(
    userId: string,
    providerId: string,
    context: ModelServiceContext,
  ): Promise<ProviderDeleteResult> {
    const result = await this.withUserContext(userId, async (client) => {
      await this.lockUser(client, userId)
      const row = await this.loadProvider(client, userId, providerId, true)
      if (!row) throw new AppError(404, 'NOT_FOUND', '供应商不存在')
      const models = await this.listProviderModels(client, userId, providerId)
      const embeddingOrRerank = models
        .filter((model) => model.type === 'embedding' || model.type === 'rerank')
        .map((model) => model.id)
      await assertNoKnowledgeBaseModelRefs(
        client,
        userId,
        embeddingOrRerank,
        '该供应商的嵌入或重排模型正被知识库使用，无法删除',
      )
      await this.ensureNotLastChatProvider(client, userId, row, models)
      const cleanup = await this.cleanupReferences(
        client,
        userId,
        models.map((model) => model.id),
      )
      const deleted = await client.query('DELETE FROM providers WHERE id = $1 AND user_id = $2', [
        providerId,
        userId,
      ])
      if (deleted.rowCount !== 1) throw new AppError(404, 'NOT_FOUND', '供应商不存在')
      return { name: row.name, cleanup }
    })
    await this.auditLog({
      userId,
      action: 'provider_deleted',
      result: 'success',
      context,
      target: result.name,
      metadata: {
        provider_id: providerId,
        affected_count: result.cleanup.affectedAgents,
        affected_knowledge_bases: result.cleanup.affectedKnowledgeBases,
      },
    })
    return {
      deleted: true,
      affected_count: result.cleanup.affectedAgents,
      default_model_id: result.cleanup.defaultModelId,
      affected_knowledge_bases: result.cleanup.affectedKnowledgeBases,
    }
  }

  async listModels(
    userId: string,
    query: z.infer<typeof modelListQuerySchema>,
  ): Promise<{ items: ModelView[] }> {
    return this.withUserContext(userId, async (client) => {
      const conditions = ['user_id = $1']
      const params: unknown[] = [userId]
      if (query.type !== undefined) {
        params.push(query.type)
        conditions.push(`type = $${params.length}`)
      }
      if (query.provider_id !== undefined) {
        params.push(query.provider_id)
        conditions.push(`provider_id = $${params.length}`)
      }
      const q = query.q?.trim()
      if (q) {
        params.push(`%${q}%`)
        conditions.push(`(name ILIKE $${params.length} OR model_key ILIKE $${params.length})`)
      }
      const res = await client.query<ModelRow>(
        `SELECT ${MODEL_COLUMNS} FROM models
         WHERE ${conditions.join(' AND ')}
         ORDER BY created_at ASC, id ASC`,
        params,
      )
      return { items: res.rows.map(mapModel) }
    })
  }

  async createModel(
    userId: string,
    input: z.infer<typeof modelCreateSchema>,
    context: ModelServiceContext,
  ): Promise<ModelView> {
    const created = await this.withUserContext(userId, async (client) => {
      await this.lockUser(client, userId)
      const provider = await this.loadProvider(client, userId, input.provider_id)
      if (!provider) throw new AppError(404, 'NOT_FOUND', '供应商不存在')
      const nameDup = await client.query(
        'SELECT 1 FROM models WHERE user_id = $1 AND lower(name) = lower($2)',
        [userId, input.name],
      )
      if (nameDup.rowCount) {
        throw new AppError(409, 'CONFLICT', '模型名称已存在', [
          { field: 'name', reason: 'duplicate' },
        ])
      }
      const keyDup = await client.query(
        'SELECT 1 FROM models WHERE user_id = $1 AND provider_id = $2 AND model_key = $3',
        [userId, input.provider_id, input.model_key],
      )
      if (keyDup.rowCount) {
        throw new AppError(409, 'CONFLICT', '该供应商下模型标识已存在', [
          { field: 'model_key', reason: 'duplicate' },
        ])
      }
      const res = await client.query<ModelRow>(
        `INSERT INTO models (
           user_id, provider_id, name, model_key, type, status, capabilities, embedding_dim
         ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
         RETURNING ${MODEL_COLUMNS}`,
        [
          userId,
          input.provider_id,
          input.name,
          input.model_key,
          input.type,
          input.status ?? 'enabled',
          JSON.stringify(input.capabilities ?? {}),
          input.type === 'embedding' ? (input.embedding_dim ?? null) : null,
        ],
      )
      return { model: res.rows[0]!, providerName: provider.name }
    })
    await this.auditLog({
      userId,
      action: 'model_added',
      result: 'success',
      context,
      target: created.model.name,
      metadata: {
        model_id: created.model.id,
        provider_id: created.model.provider_id,
        model_type: created.model.type,
      },
    })
    return mapModel(created.model)
  }

  async updateModel(
    userId: string,
    modelId: string,
    input: z.infer<typeof modelPatchSchema>,
    context: ModelServiceContext,
  ): Promise<ModelView> {
    const updated = await this.withUserContext(userId, async (client) => {
      await this.lockUser(client, userId)
      const model = await this.loadModel(client, userId, modelId, true)
      if (!model) throw new AppError(404, 'NOT_FOUND', '模型不存在')
      const provider = await this.loadProvider(client, userId, model.provider_id)
      if (!provider) throw new AppError(404, 'NOT_FOUND', '供应商不存在')

      if (input.status === 'disabled' && model.status === 'enabled') {
        await this.ensureNotLastChatModel(client, userId, model, provider)
      }
      if (input.name !== undefined && input.name.toLowerCase() !== model.name.toLowerCase()) {
        const dup = await client.query(
          'SELECT 1 FROM models WHERE user_id = $1 AND lower(name) = lower($2) AND id <> $3',
          [userId, input.name, modelId],
        )
        if (dup.rowCount) {
          throw new AppError(409, 'CONFLICT', '模型名称已存在', [
            { field: 'name', reason: 'duplicate' },
          ])
        }
      }
      if (input.model_key !== undefined && input.model_key !== model.model_key) {
        const dup = await client.query(
          `SELECT 1 FROM models
           WHERE user_id = $1 AND provider_id = $2 AND model_key = $3 AND id <> $4`,
          [userId, model.provider_id, input.model_key, modelId],
        )
        if (dup.rowCount) {
          throw new AppError(409, 'CONFLICT', '该供应商下模型标识已存在', [
            { field: 'model_key', reason: 'duplicate' },
          ])
        }
      }
      const newName = input.name ?? model.name
      const newModelKey = input.model_key ?? model.model_key
      const newStatus = input.status ?? model.status
      const newCapabilities: ParsedCapabilities | ModelCapabilities =
        input.capabilities ?? model.capabilities
      const res = await client.query<ModelRow>(
        `UPDATE models
         SET name = $3, model_key = $4::text, status = $5, capabilities = $6::jsonb,
             tested_at = CASE WHEN model_key <> $4::text THEN NULL ELSE tested_at END,
             updated_at = now()
         WHERE id = $1 AND user_id = $2
         RETURNING ${MODEL_COLUMNS}`,
        [modelId, userId, newName, newModelKey, newStatus, JSON.stringify(newCapabilities)],
      )
      return res.rows[0]!
    })
    await this.auditLog({
      userId,
      action: 'model_updated',
      result: 'success',
      context,
      target: updated.name,
      metadata: {
        model_id: updated.id,
        provider_id: updated.provider_id,
        status: updated.status,
        model_type: updated.type,
      },
    })
    return mapModel(updated)
  }

  async deleteModel(userId: string, modelId: string, context: ModelServiceContext): Promise<void> {
    const deleted = await this.withUserContext(userId, async (client) => {
      await this.lockUser(client, userId)
      const model = await this.loadModel(client, userId, modelId, true)
      if (!model) throw new AppError(404, 'NOT_FOUND', '模型不存在')
      const provider = await this.loadProvider(client, userId, model.provider_id)
      if (!provider) throw new AppError(404, 'NOT_FOUND', '供应商不存在')
      if (model.type === 'embedding' || model.type === 'rerank') {
        await assertNoKnowledgeBaseModelRefs(
          client,
          userId,
          [model.id],
          '该模型正被知识库使用，无法删除',
        )
      }
      await this.ensureNotLastChatModel(client, userId, model, provider)
      const cleanup = await this.cleanupReferences(client, userId, [model.id])
      const res = await client.query('DELETE FROM models WHERE id = $1 AND user_id = $2', [
        modelId,
        userId,
      ])
      if (res.rowCount !== 1) throw new AppError(404, 'NOT_FOUND', '模型不存在')
      return { model, cleanup }
    })
    await this.auditLog({
      userId,
      action: 'model_deleted',
      result: 'success',
      context,
      target: deleted.model.name,
      metadata: {
        model_id: deleted.model.id,
        provider_id: deleted.model.provider_id,
        affected_count: deleted.cleanup.affectedAgents,
      },
    })
  }

  async testModel(
    userId: string,
    modelId: string,
    context: ModelServiceContext,
  ): Promise<ModelTestResult> {
    const loaded = await this.withUserContext(userId, async (client) => {
      const model = await this.loadModel(client, userId, modelId)
      if (!model) throw new AppError(404, 'NOT_FOUND', '模型不存在')
      const provider = await this.loadProvider(client, userId, model.provider_id)
      if (!provider) throw new AppError(404, 'NOT_FOUND', '供应商不存在')
      return { model, provider }
    })
    const { model, provider } = loaded
    const blockedCode =
      model.status !== 'enabled' || provider.key_status === 'disabled'
        ? 'MODEL_UNAVAILABLE'
        : provider.key_status === 'invalid'
          ? 'PROVIDER_AUTH_FAILED'
          : null
    if (blockedCode) {
      await this.auditLog({
        userId,
        action: 'model_tested',
        result: 'blocked',
        context,
        target: model.name,
        metadata: { model_id: modelId, error_code: blockedCode },
      })
      return { ok: false, duration_ms: 0, error_code: blockedCode }
    }

    const apiKey = await this.decryptProviderKey(provider)
    const connection: ProviderConnection = { baseUrl: this.runtimeBaseUrl(provider), apiKey }
    const target: ModelTestTarget = {
      model_key: model.model_key,
      type: model.type,
      embedding_dim: model.embedding_dim,
      capabilities: model.capabilities,
    }
    const started = Date.now()
    try {
      await this.adapter.testModel(connection, target)
      const duration = Date.now() - started
      await this.withUserContext(userId, async (client) => {
        await client.query(
          'UPDATE models SET tested_at = now(), updated_at = now() WHERE id = $1 AND user_id = $2',
          [modelId, userId],
        )
        await client.query(
          `UPDATE providers SET last_error_code = NULL, updated_at = now()
           WHERE id = $1 AND user_id = $2 AND key_status = 'active'`,
          [provider.id, userId],
        )
      })
      await this.auditLog({
        userId,
        action: 'model_tested',
        result: 'success',
        context,
        target: model.name,
        metadata: { model_id: modelId, duration_ms: duration },
      })
      return { ok: true, duration_ms: duration }
    } catch (err) {
      const duration = Date.now() - started
      const adapterErr =
        err instanceof ProviderAdapterError
          ? err
          : new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'model test failed')
      const newStatus: ProviderKeyStatus | null =
        adapterErr.code === 'PROVIDER_AUTH_FAILED' ? 'invalid' : null
      await this.withUserContext(userId, async (client) => {
        await client.query(
          `UPDATE providers
           SET key_status = COALESCE($3, key_status), last_error_code = $4, updated_at = now()
           WHERE id = $1 AND user_id = $2 AND key_status <> 'disabled'`,
          [provider.id, userId, newStatus, adapterErr.code],
        )
      })
      await this.auditLog({
        userId,
        action: 'model_tested',
        result: 'failed',
        context,
        target: model.name,
        metadata: { model_id: modelId, error_code: adapterErr.code, duration_ms: duration },
      })
      return { ok: false, duration_ms: duration, error_code: adapterErr.code }
    }
  }
}
