import type { Pool, PoolClient } from 'pg'
import {
  PROVIDER_BY_VENDOR,
  providerRuntimeBaseUrl,
  type VendorOption,
} from '@agentstudio/contracts'
import {
  EmbeddingClientError,
  ProviderCredentialCipher,
  VaultTransitKms,
  estimateTokens,
  requestEmbeddings,
  type AppConfig,
  type EmbeddingTransport,
  type StoredCredential,
} from '@agentstudio/platform'
import { AppError } from '../errors.js'
import { mapBudgetSnapshot, quotaExceededError } from '../usage/budget.js'

export interface ApiEmbeddingConnection {
  modelId: string
  modelName: string
  modelKey: string
  embeddingDim: number
  providerId: string
  providerName: string
  baseUrl: string
  apiKey: string
}

export interface ApiChatConnection {
  modelId: string
  modelKey: string
  providerId: string
  baseUrl: string
  apiKey: string
}

export type QueryEmbeddingSource = 'kb_ingest_embedding' | 'kb_query_embedding'

interface ConnectionRow {
  model_id: string
  model_name: string
  model_key: string
  model_type: string
  model_status: string
  embedding_dim: number | null
  provider_id: string
  provider_name: string
  vendor_option: string
  base_url: string | null
  key_status: string
  credential_ciphertext: Buffer | null
  credential_iv: Buffer | null
  credential_tag: Buffer | null
  credential_dek_wrapped: string | null
  credential_kms_key_id: string | null
}

export class KbEmbeddingService {
  private readonly pool: Pool
  private readonly config: AppConfig
  private readonly transport?: EmbeddingTransport
  private readonly retryDelaysMs: readonly number[]
  private readonly cipher: ProviderCredentialCipher

  constructor(deps: {
    pool: Pool
    config: AppConfig
    transport?: EmbeddingTransport
    retryDelaysMs?: readonly number[]
  }) {
    this.pool = deps.pool
    this.config = deps.config
    this.transport = deps.transport
    this.retryDelaysMs = deps.retryDelaysMs ?? [250, 750]
    this.cipher = new ProviderCredentialCipher(new VaultTransitKms(deps.config))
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

  async loadConnection(userId: string, modelId: string): Promise<ApiEmbeddingConnection> {
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<ConnectionRow>(
        `SELECT m.id AS model_id, m.name AS model_name, m.model_key,
                m.type::text AS model_type, m.status::text AS model_status, m.embedding_dim,
                p.id AS provider_id, p.name AS provider_name, p.vendor_option, p.base_url,
                p.key_status::text AS key_status,
                p.credential_ciphertext, p.credential_iv, p.credential_tag,
                p.credential_dek_wrapped, p.credential_kms_key_id
         FROM models m
         JOIN providers p ON p.id = m.provider_id AND p.user_id = m.user_id
         WHERE m.id = $1 AND m.user_id = $2`,
        [modelId, userId],
      )
      return res.rows[0] ?? null
    })
    if (
      !row ||
      row.model_type !== 'embedding' ||
      row.model_status !== 'enabled' ||
      row.key_status !== 'active' ||
      !row.embedding_dim ||
      row.embedding_dim < 1 ||
      row.embedding_dim > 16384
    ) {
      throw new AppError(503, 'MODEL_UNAVAILABLE', '嵌入模型不可用，请启用或更换模型后重试')
    }
    const stored: StoredCredential = {
      ciphertext: row.credential_ciphertext,
      iv: row.credential_iv,
      tag: row.credential_tag,
      dekWrapped: row.credential_dek_wrapped,
      kmsKeyId: row.credential_kms_key_id,
    }
    let apiKey: string
    try {
      apiKey = await this.cipher.decrypt(row.provider_id, stored)
    } catch {
      throw new AppError(
        503,
        'MODEL_UNAVAILABLE',
        '无法读取嵌入模型密钥，请在模型服务中更新密钥后重试',
      )
    }
    let baseUrl: string
    try {
      const catalog = PROVIDER_BY_VENDOR[row.vendor_option as VendorOption]
      if (!catalog) throw new Error('unknown vendor')
      baseUrl = providerRuntimeBaseUrl(catalog, row.base_url)
    } catch {
      throw new AppError(503, 'MODEL_UNAVAILABLE', '嵌入供应商地址未配置，请检查供应商设置')
    }
    return {
      modelId: row.model_id,
      modelName: row.model_name,
      modelKey: row.model_key,
      embeddingDim: row.embedding_dim,
      providerId: row.provider_id,
      providerName: row.provider_name,
      baseUrl,
      apiKey,
    }
  }

  /**
   * Loads an enabled chat model connection for knowledge-base query rewrite. Credential and vendor
   * address resolution is identical to embedding connections, restricted to `chat` models.
   */
  async loadChatConnection(userId: string, modelId: string): Promise<ApiChatConnection> {
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<ConnectionRow>(
        `SELECT m.id AS model_id, m.name AS model_name, m.model_key,
                m.type::text AS model_type, m.status::text AS model_status, m.embedding_dim,
                p.id AS provider_id, p.name AS provider_name, p.vendor_option, p.base_url,
                p.key_status::text AS key_status,
                p.credential_ciphertext, p.credential_iv, p.credential_tag,
                p.credential_dek_wrapped, p.credential_kms_key_id
         FROM models m
         JOIN providers p ON p.id = m.provider_id AND p.user_id = m.user_id
         WHERE m.id = $1 AND m.user_id = $2`,
        [modelId, userId],
      )
      return res.rows[0] ?? null
    })
    if (
      !row ||
      row.model_type !== 'chat' ||
      row.model_status !== 'enabled' ||
      row.key_status !== 'active'
    ) {
      throw new AppError(503, 'MODEL_UNAVAILABLE', '问题优化模型不可用，请启用或更换模型后重试')
    }
    const stored: StoredCredential = {
      ciphertext: row.credential_ciphertext,
      iv: row.credential_iv,
      tag: row.credential_tag,
      dekWrapped: row.credential_dek_wrapped,
      kmsKeyId: row.credential_kms_key_id,
    }
    let apiKey: string
    try {
      apiKey = await this.cipher.decrypt(row.provider_id, stored)
    } catch {
      throw new AppError(
        503,
        'MODEL_UNAVAILABLE',
        '无法读取问题优化模型密钥，请在模型服务中更新密钥后重试',
      )
    }
    let baseUrl: string
    try {
      const catalog = PROVIDER_BY_VENDOR[row.vendor_option as VendorOption]
      if (!catalog) throw new Error('unknown vendor')
      baseUrl = providerRuntimeBaseUrl(catalog, row.base_url)
    } catch {
      throw new AppError(503, 'MODEL_UNAVAILABLE', '问题优化供应商地址未配置，请检查供应商设置')
    }
    return {
      modelId: row.model_id,
      modelKey: row.model_key,
      providerId: row.provider_id,
      baseUrl,
      apiKey,
    }
  }

  private async assertBudget(userId: string, estimatedTokens: number): Promise<void> {
    await this.withUserContext(userId, async (client) => {
      await client.query(
        `INSERT INTO user_settings (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
        [userId],
      )
      const settings = await client.query<{
        monthly_token_budget: string
        budget_hard_limit: boolean
      }>(`SELECT monthly_token_budget, budget_hard_limit FROM user_settings WHERE user_id = $1`, [
        userId,
      ])
      const monthly = Number(settings.rows[0]?.monthly_token_budget ?? 0)
      const hardLimit = Boolean(settings.rows[0]?.budget_hard_limit)
      if (monthly <= 0 || !hardLimit) return
      const usage = await client.query<{ used: string }>(
        `SELECT COALESCE(sum(input_tokens + output_tokens), 0)::bigint AS used
         FROM usage_events
         WHERE user_id = $1
           AND ts >= (date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')`,
        [userId],
      )
      const used = Number(usage.rows[0]?.used ?? 0)
      const snapshot = mapBudgetSnapshot(monthly, used, hardLimit)
      if (used + estimatedTokens > monthly) {
        throw quotaExceededError(snapshot, 'budget_exhausted')
      }
    })
  }

  private async markProviderInvalid(userId: string, providerId: string): Promise<void> {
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

  private async recordUsage(input: {
    userId: string
    connection: ApiEmbeddingConnection
    source: QueryEmbeddingSource
    requestId: string
    inputTokens: number
    usageEstimated: boolean
  }): Promise<void> {
    await this.withUserContext(input.userId, async (client) => {
      await client.query(
        `INSERT INTO usage_events
           (user_id, request_id, model_id, model_name, provider_name, source,
            input_tokens, output_tokens, calls, usage_estimated, cost_estimate, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 1, $8, 0, 'succeeded')`,
        [
          input.userId,
          input.requestId.slice(0, 64),
          input.connection.modelId,
          input.connection.modelName.slice(0, 100),
          input.connection.providerName.slice(0, 40),
          input.source,
          input.inputTokens,
          input.usageEstimated,
        ],
      )
      await client.query(
        `INSERT INTO usage_monthly_budget_counters (user_id, month, tokens_used)
         VALUES ($1, to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM'), $2)
         ON CONFLICT (user_id, month) DO UPDATE
         SET tokens_used = usage_monthly_budget_counters.tokens_used + EXCLUDED.tokens_used,
             updated_at = now()`,
        [input.userId, input.inputTokens],
      )
    })
  }

  async embedTexts(input: {
    userId: string
    modelId: string
    texts: string[]
    source: QueryEmbeddingSource
    requestId: string
  }): Promise<{ vectors: number[][]; connection: ApiEmbeddingConnection }> {
    if (input.texts.length === 0) {
      const connection = await this.loadConnection(input.userId, input.modelId)
      return { vectors: [], connection }
    }
    const connection = await this.loadConnection(input.userId, input.modelId)
    const batchSize = 32
    const vectors: number[][] = []
    const totalBatches = Math.ceil(input.texts.length / batchSize)
    for (let batchIndex = 0; batchIndex < totalBatches; batchIndex += 1) {
      const batch = input.texts.slice(batchIndex * batchSize, (batchIndex + 1) * batchSize)
      const estimatedTokens = batch.reduce((sum, text) => sum + estimateTokens(text), 0)
      await this.assertBudget(input.userId, estimatedTokens)
      let response: Awaited<ReturnType<typeof requestEmbeddings>> | null = null
      let lastError: AppError | null = null
      for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt += 1) {
        try {
          response = await requestEmbeddings({
            baseUrl: connection.baseUrl,
            apiKey: connection.apiKey,
            modelKey: connection.modelKey,
            input: batch,
            expectedDim: connection.embeddingDim,
            timeoutMs: this.config.KB_EMBED_TIMEOUT_MS,
            ...(this.transport ? { transport: this.transport } : {}),
          })
          break
        } catch (err) {
          if (err instanceof EmbeddingClientError) {
            if (err.code === 'AUTH_FAILED') {
              await this.markProviderInvalid(input.userId, connection.providerId)
              throw new AppError(502, 'PROVIDER_AUTH_FAILED', '嵌入服务鉴权失败，请检查或更新密钥')
            }
            if (err.code === 'MODEL_UNAVAILABLE') {
              throw new AppError(503, 'MODEL_UNAVAILABLE', '嵌入模型不可用，请启用或更换模型后重试')
            }
            lastError = new AppError(502, 'EMBEDDING_FAILED', '文本向量化失败，请稍后重试')
            const retryable =
              err.code === 'RATE_LIMITED' || err.code === 'TIMEOUT' || err.code === 'UNAVAILABLE'
            if (!retryable || attempt >= this.retryDelaysMs.length) break
            const delay = this.retryDelaysMs[attempt] ?? 0
            if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
            continue
          }
          lastError = new AppError(502, 'EMBEDDING_FAILED', '文本向量化失败，请稍后重试')
          break
        }
      }
      if (!response)
        throw lastError ?? new AppError(502, 'EMBEDDING_FAILED', '文本向量化失败，请稍后重试')
      const promptTokens =
        response.promptTokens !== null && response.promptTokens >= 0
          ? Math.round(response.promptTokens)
          : estimatedTokens
      await this.recordUsage({
        userId: input.userId,
        connection,
        source: input.source,
        requestId: totalBatches > 1 ? `${input.requestId}:${batchIndex + 1}` : input.requestId,
        inputTokens: promptTokens,
        usageEstimated: response.promptTokens === null || response.usageEstimated,
      })
      vectors.push(...response.vectors)
    }
    return { vectors, connection }
  }
}
