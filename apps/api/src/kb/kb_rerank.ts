import type { Pool, PoolClient } from 'pg'
import {
  PROVIDER_BY_VENDOR,
  providerRuntimeBaseUrl,
  type VendorOption,
} from '@agentstudio/contracts'
import {
  ProviderCredentialCipher,
  RerankClientError,
  VaultTransitKms,
  estimateTokens,
  requestRerank,
  type AppConfig,
  type RerankScore,
  type RerankTransport,
  type StoredCredential,
} from '@agentstudio/platform'
import { AppError } from '../errors.js'
import { mapBudgetSnapshot, quotaExceededError } from '../usage/budget.js'

export interface ApiRerankConnection {
  modelId: string
  modelName: string
  modelKey: string
  providerId: string
  providerName: string
  baseUrl: string
  apiKey: string
}

interface ConnectionRow {
  model_id: string
  model_name: string
  model_key: string
  model_type: string
  model_status: string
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

export class KbRerankService {
  private readonly pool: Pool
  private readonly config: AppConfig
  private readonly transport?: RerankTransport
  private readonly cipher: ProviderCredentialCipher

  constructor(deps: { pool: Pool; config: AppConfig; transport?: RerankTransport }) {
    this.pool = deps.pool
    this.config = deps.config
    this.transport = deps.transport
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

  async loadConnection(userId: string, modelId: string): Promise<ApiRerankConnection> {
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<ConnectionRow>(
        `SELECT m.id AS model_id, m.name AS model_name, m.model_key,
                m.type::text AS model_type, m.status::text AS model_status,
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
      row.model_type !== 'rerank' ||
      row.model_status !== 'enabled' ||
      row.key_status !== 'active'
    ) {
      throw new AppError(503, 'MODEL_UNAVAILABLE', '重排模型不可用，请启用或更换模型后重试')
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
        '无法读取重排模型密钥，请在模型服务中更新密钥后重试',
      )
    }
    let baseUrl: string
    try {
      const catalog = PROVIDER_BY_VENDOR[row.vendor_option as VendorOption]
      if (!catalog) throw new Error('unknown vendor')
      baseUrl = providerRuntimeBaseUrl(catalog, row.base_url)
    } catch {
      throw new AppError(503, 'MODEL_UNAVAILABLE', '重排供应商地址未配置，请检查供应商设置')
    }
    return {
      modelId: row.model_id,
      modelName: row.model_name,
      modelKey: row.model_key,
      providerId: row.provider_id,
      providerName: row.provider_name,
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
    connection: ApiRerankConnection
    requestId: string
    inputTokens: number
    usageEstimated: boolean
  }): Promise<void> {
    await this.withUserContext(input.userId, async (client) => {
      await client.query(
        `INSERT INTO usage_events
           (user_id, request_id, model_id, model_name, provider_name, source,
            input_tokens, output_tokens, calls, usage_estimated, cost_estimate, status)
         VALUES ($1, $2, $3, $4, $5, 'kb_rerank', $6, 0, 1, $7, 0, 'succeeded')`,
        [
          input.userId,
          input.requestId.slice(0, 64),
          input.connection.modelId,
          input.connection.modelName.slice(0, 100),
          input.connection.providerName.slice(0, 40),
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

  async rerank(input: {
    userId: string
    modelId: string
    query: string
    documents: string[]
    requestId: string
  }): Promise<{
    results: RerankScore[]
    connection: ApiRerankConnection
    usageEstimated: boolean
  }> {
    const connection = await this.loadConnection(input.userId, input.modelId)
    const estimatedTokens = Math.max(
      1,
      estimateTokens(input.query) +
        input.documents.reduce((sum, document) => sum + estimateTokens(document), 0),
    )
    await this.assertBudget(input.userId, estimatedTokens)
    let response: Awaited<ReturnType<typeof requestRerank>>
    try {
      response = await requestRerank({
        baseUrl: connection.baseUrl,
        apiKey: connection.apiKey,
        modelKey: connection.modelKey,
        query: input.query,
        documents: input.documents,
        topN: input.documents.length,
        timeoutMs: this.config.KB_RERANK_TIMEOUT_MS,
        ...(this.transport ? { transport: this.transport } : {}),
      })
    } catch (err) {
      if (err instanceof RerankClientError) {
        if (err.code === 'AUTH_FAILED') {
          await this.markProviderInvalid(input.userId, connection.providerId)
          throw new AppError(502, 'PROVIDER_AUTH_FAILED', '重排服务鉴权失败，请检查或更新密钥')
        }
        if (err.code === 'MODEL_UNAVAILABLE') {
          throw new AppError(503, 'MODEL_UNAVAILABLE', '重排模型不可用，请启用或更换模型后重试')
        }
        if (err.code === 'TIMEOUT') {
          throw new AppError(504, 'PROVIDER_TIMEOUT', '重排服务响应超时，已使用未重排结果')
        }
        if (err.code === 'RATE_LIMITED') {
          throw new AppError(
            429,
            'PROVIDER_RATE_LIMITED',
            '重排服务请求过于频繁，已使用未重排结果',
            undefined,
            err.options.retryAfterSeconds,
          )
        }
        if (err.code === 'VALIDATION') {
          throw new AppError(502, 'VALIDATION_ERROR', '重排请求被服务端拒绝，已使用未重排结果')
        }
        throw new AppError(502, 'PROVIDER_UNAVAILABLE', '重排服务暂时不可用，已使用未重排结果')
      }
      throw new AppError(502, 'PROVIDER_UNAVAILABLE', '重排服务调用失败，已使用未重排结果')
    }
    const promptTokens =
      response.promptTokens !== null && response.promptTokens >= 0
        ? Math.round(response.promptTokens)
        : estimatedTokens
    await this.recordUsage({
      userId: input.userId,
      connection,
      requestId: input.requestId,
      inputTokens: promptTokens,
      usageEstimated: response.promptTokens === null || response.usageEstimated,
    })
    return {
      results: response.results,
      connection,
      usageEstimated: response.usageEstimated,
    }
  }
}
