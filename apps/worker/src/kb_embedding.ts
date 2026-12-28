import type { Pool } from 'pg'
import {
  PROVIDER_BY_VENDOR,
  providerRuntimeBaseUrl,
  type VendorOption,
} from '@agentstudio/contracts'
import {
  EmbeddingClientError,
  ProviderCredentialCipher,
  VaultTransitKms,
  embeddingIndexName,
  embeddingIndexSpec,
  estimateTokens,
  requestEmbeddings,
  type EmbeddingTransport,
  type StoredCredential,
} from '@agentstudio/platform'
import type { PoolClient } from 'pg'

export type KbEmbeddingErrorCode = 'EMBEDDING_MODEL_UNAVAILABLE' | 'EMBEDDING_FAILED'

export class KbEmbeddingError extends Error {
  constructor(
    readonly code: KbEmbeddingErrorCode,
    message: string,
    readonly options: {
      permanent?: boolean
      providerInvalid?: boolean
      providerId?: string
    } = {},
  ) {
    super(message)
    this.name = 'KbEmbeddingError'
  }
}

export interface KmsConfig {
  VAULT_ADDR: string
  VAULT_TOKEN: string
  KMS_KEY_ID: string
}

export interface EmbeddingModelConnection {
  modelId: string
  modelName: string
  modelKey: string
  embeddingDim: number
  providerId: string
  providerName: string
  baseUrl: string
  apiKey: string
  /** `capabilities.max_tokens`：单条输入的最大 token 数；未配置时为 null。 */
  maxTokens: number | null
  /** `capabilities.max_batch_size`：单请求最多条数；未配置时为 null。 */
  maxBatchSize: number | null
  /** `capabilities.max_batch_tokens`：单请求合计 token 上限；未配置时为 null。 */
  maxBatchTokens: number | null
}

export interface EmbedTextsCall {
  connection: EmbeddingModelConnection
  texts: string[]
  timeoutMs: number
}

export interface EmbedTextsResult {
  vectors: number[][]
  promptTokens: number | null
  usageEstimated: boolean
  providerName?: string
}

export type EmbedTextsFn = (call: EmbedTextsCall) => Promise<EmbedTextsResult>

export type KbEmbeddingUsageSource = 'kb_ingest_embedding' | 'kb_query_embedding'

interface ModelProviderRow {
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
  capabilities: unknown
}

export const DEFAULT_EMBED_BATCH_SIZE = 10
export const DEFAULT_EMBED_TIMEOUT_MS = 60_000
const BATCH_RETRY_DELAYS_MS = [250, 750]

export function resolveKmsConfig(explicit?: KmsConfig): KmsConfig {
  if (explicit) return explicit
  const vaultAddr = process.env['VAULT_ADDR']
  const vaultToken = process.env['VAULT_TOKEN']
  const kmsKeyId = process.env['KMS_KEY_ID']
  if (!vaultAddr || !vaultToken || !kmsKeyId) {
    throw new KbEmbeddingError('EMBEDDING_MODEL_UNAVAILABLE', '嵌入服务缺少 KMS 配置', {
      permanent: true,
    })
  }
  return { VAULT_ADDR: vaultAddr, VAULT_TOKEN: vaultToken, KMS_KEY_ID: kmsKeyId }
}

async function withUserContext<T>(
  pool: Pool,
  userId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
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

export async function loadEmbeddingModelConnection(input: {
  pool: Pool
  userId: string
  modelId: string
  kmsConfig: KmsConfig
  cipher?: ProviderCredentialCipher
}): Promise<EmbeddingModelConnection> {
  const row = await withUserContext(input.pool, input.userId, async (client) => {
    const res = await client.query<ModelProviderRow>(
      `SELECT m.id AS model_id, m.name AS model_name, m.model_key,
              m.type::text AS model_type, m.status::text AS model_status, m.embedding_dim,
              p.id AS provider_id, p.name AS provider_name, p.vendor_option, p.base_url,
              p.key_status::text AS key_status,
              p.credential_ciphertext, p.credential_iv, p.credential_tag,
              p.credential_dek_wrapped, p.credential_kms_key_id,
              m.capabilities
       FROM models m
       JOIN providers p ON p.id = m.provider_id AND p.user_id = m.user_id
       WHERE m.id = $1 AND m.user_id = $2`,
      [input.modelId, input.userId],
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
    throw new KbEmbeddingError(
      'EMBEDDING_MODEL_UNAVAILABLE',
      '嵌入模型当前不可用，请启用或更换模型后重试',
    )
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
    const cipher =
      input.cipher ?? new ProviderCredentialCipher(new VaultTransitKms(input.kmsConfig))
    apiKey = await cipher.decrypt(row.provider_id, stored)
  } catch {
    throw new KbEmbeddingError(
      'EMBEDDING_MODEL_UNAVAILABLE',
      '无法读取嵌入模型密钥，请在模型服务中更新密钥后重试',
      { permanent: true, providerInvalid: true, providerId: row.provider_id },
    )
  }
  let baseUrl: string
  try {
    const catalog = PROVIDER_BY_VENDOR[row.vendor_option as VendorOption]
    if (!catalog) throw new Error('unknown vendor')
    baseUrl = providerRuntimeBaseUrl(catalog, row.base_url)
  } catch {
    throw new KbEmbeddingError(
      'EMBEDDING_MODEL_UNAVAILABLE',
      '嵌入供应商地址未配置，请检查供应商设置',
      { permanent: true, providerId: row.provider_id },
    )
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
    maxTokens: readMaxTokens(row.capabilities),
    maxBatchSize: readPositiveIntCapability(
      row.capabilities,
      'max_batch_size',
      EMBED_BATCH_HARD_MAX,
    ),
    maxBatchTokens: readPositiveIntCapability(row.capabilities, 'max_batch_tokens', 10_000_000),
  }
}

/** 读 `models.capabilities.max_tokens`；缺失或非法返回 null，调用方回落到分块默认值。 */
export function readMaxTokens(capabilities: unknown): number | null {
  return readPositiveIntCapability(capabilities, 'max_tokens', Number.MAX_SAFE_INTEGER)
}

/** 读嵌入能力里的正整数键；缺失、非法或超上限一律返回 null（调用方回落默认值）。 */
export function readPositiveIntCapability(
  capabilities: unknown,
  key: string,
  hardMax: number,
): number | null {
  if (!capabilities || typeof capabilities !== 'object') return null
  const value = (capabilities as Record<string, unknown>)[key]
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return Math.min(Math.floor(value), hardMax)
}

/** 单请求条数配置的硬上限（厂商侧最大值按 2048 收敛）。 */
export const EMBED_BATCH_HARD_MAX = 2048

/** 单请求条数：模型配置优先，其次调用方指定，最后默认 10（对齐厂商单请求 10 行的常见计费/限流档）；不超过硬上限。 */
export function resolveEmbedBatchCount(maxBatchSize?: number | null, requested?: number): number {
  const base = requested === undefined ? DEFAULT_EMBED_BATCH_SIZE : Math.floor(requested)
  const cap =
    typeof maxBatchSize === 'number' && maxBatchSize > 0
      ? Math.min(Math.floor(maxBatchSize), EMBED_BATCH_HARD_MAX)
      : EMBED_BATCH_HARD_MAX
  return Math.max(1, Math.min(cap, base > 0 ? base : DEFAULT_EMBED_BATCH_SIZE))
}

/** 按条数与合计 token 双重预算切批；单条即超预算时独占一批，避免空批与死循环。 */
export function planEmbedBatches(
  texts: string[],
  maxCount: number,
  maxTokens: number | null,
): string[][] {
  const batches: string[][] = []
  let current: string[] = []
  let tokens = 0
  for (const text of texts) {
    const cost = estimateTokens(text)
    const overTokens = maxTokens !== null && current.length > 0 && tokens + cost > maxTokens
    if (overTokens || current.length >= maxCount) {
      batches.push(current)
      current = []
      tokens = 0
    }
    current.push(text)
    tokens += cost
  }
  if (current.length > 0) batches.push(current)
  return batches
}

export function createEmbeddingClient(
  options: {
    transport?: EmbeddingTransport
    timeoutMs?: number
  } = {},
): EmbedTextsFn {
  const timeoutMs = options.timeoutMs ?? DEFAULT_EMBED_TIMEOUT_MS
  return async (call) => {
    try {
      const response = await requestEmbeddings({
        baseUrl: call.connection.baseUrl,
        apiKey: call.connection.apiKey,
        modelKey: call.connection.modelKey,
        input: call.texts,
        expectedDim: call.connection.embeddingDim,
        timeoutMs: call.timeoutMs || timeoutMs,
        ...(options.transport ? { transport: options.transport } : {}),
      })
      return {
        vectors: response.vectors,
        promptTokens: response.promptTokens,
        usageEstimated: response.usageEstimated,
      }
    } catch (err) {
      if (err instanceof EmbeddingClientError) {
        if (err.code === 'AUTH_FAILED') {
          throw new KbEmbeddingError(
            'EMBEDDING_MODEL_UNAVAILABLE',
            '嵌入服务鉴权失败，请检查或更新密钥',
            {
              providerInvalid: true,
              providerId: call.connection.providerId,
            },
          )
        }
        if (err.code === 'MODEL_UNAVAILABLE') {
          throw new KbEmbeddingError(
            'EMBEDDING_MODEL_UNAVAILABLE',
            '嵌入模型不存在或已下线，请更换模型',
            {
              providerId: call.connection.providerId,
            },
          )
        }
        throw new KbEmbeddingError('EMBEDDING_FAILED', '文本向量化失败，请稍后重试', {
          providerId: call.connection.providerId,
        })
      }
      throw new KbEmbeddingError('EMBEDDING_FAILED', '文本向量化失败，请稍后重试', {
        providerId: call.connection.providerId,
      })
    }
  }
}

function validateVectors(vectors: number[][], expectedCount: number, dim: number): void {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new KbEmbeddingError('EMBEDDING_FAILED', '嵌入响应数量与请求不一致')
  }
  for (const raw of vectors) {
    if (!Array.isArray(raw) || raw.length !== dim) {
      throw new KbEmbeddingError('EMBEDDING_FAILED', '嵌入向量维度与模型配置不一致')
    }
    let nonZero = false
    for (const value of raw) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new KbEmbeddingError('EMBEDDING_FAILED', '嵌入向量包含无效数值')
      }
      if (value !== 0) nonZero = true
    }
    if (!nonZero) throw new KbEmbeddingError('EMBEDDING_FAILED', '嵌入向量不能全为零')
  }
}

async function assertEmbeddingBudget(
  pool: Pool,
  userId: string,
  estimatedTokens: number,
): Promise<void> {
  await withUserContext(pool, userId, async (client) => {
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
    if (used + estimatedTokens > monthly) {
      throw new KbEmbeddingError(
        'EMBEDDING_FAILED',
        '本月 Token 预算已用完，新的模型调用已暂停。可提高预算、关闭预算硬限制或更换模型。',
        { permanent: true },
      )
    }
  })
}

async function recordEmbeddingUsage(input: {
  pool: Pool
  userId: string
  connection: EmbeddingModelConnection
  source: KbEmbeddingUsageSource
  requestId: string
  inputTokens: number
  usageEstimated: boolean
}): Promise<void> {
  await withUserContext(input.pool, input.userId, async (client) => {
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

async function markProviderInvalid(pool: Pool, userId: string, providerId: string): Promise<void> {
  await withUserContext(pool, userId, async (client) => {
    await client.query(
      `UPDATE providers
       SET key_status = 'invalid', last_error_code = 'PROVIDER_AUTH_FAILED',
           version = version + 1, updated_at = now()
       WHERE id = $1 AND user_id = $2 AND key_status <> 'disabled'`,
      [providerId, userId],
    )
  })
}

export interface EmbedTextsWithUsageInput {
  pool: Pool
  userId: string
  connection: EmbeddingModelConnection
  texts: string[]
  source: KbEmbeddingUsageSource
  requestId: string
  batchSize?: number
  /** 模型 `capabilities.max_batch_size`；优先于 batchSize 生效。 */
  maxBatchSize?: number | null
  /** 模型 `capabilities.max_batch_tokens`；单批累计 token 超过即提前拆批。 */
  maxBatchTokens?: number | null
  timeoutMs?: number
  embedTexts?: EmbedTextsFn
  retryDelaysMs?: readonly number[]
  onBatchComplete?: (completed: number, total: number) => Promise<void> | void
  logger?: {
    warn: (obj: Record<string, unknown>, msg: string) => void
    info?: (obj: Record<string, unknown>, msg: string) => void
  }
}

export async function embedTextsWithUsage(input: EmbedTextsWithUsageInput): Promise<number[][]> {
  if (input.texts.length === 0) return []
  const batchSize = resolveEmbedBatchCount(input.maxBatchSize, input.batchSize)
  const timeoutMs = input.timeoutMs ?? DEFAULT_EMBED_TIMEOUT_MS
  const embed =
    input.embedTexts ??
    createEmbeddingClient(
      input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : undefined,
    )
  const retryDelays = input.retryDelaysMs ?? BATCH_RETRY_DELAYS_MS
  const vectors: number[][] = []
  const batches = planEmbedBatches(input.texts, batchSize, input.maxBatchTokens ?? null)
  const totalBatches = batches.length
  let completed = 0
  for (let batchIndex = 0; batchIndex < totalBatches; batchIndex += 1) {
    const batch = batches[batchIndex] ?? []
    const estimatedTokens = batch.reduce((sum, text) => sum + estimateTokens(text), 0)
    await assertEmbeddingBudget(input.pool, input.userId, estimatedTokens)
    let result: EmbedTextsResult | null = null
    let lastError: KbEmbeddingError | null = null
    for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
      try {
        result = await embed({ connection: input.connection, texts: batch, timeoutMs })
        break
      } catch (err) {
        const embeddingError =
          err instanceof KbEmbeddingError
            ? err
            : new KbEmbeddingError('EMBEDDING_FAILED', '文本向量化失败，请稍后重试')
        if (embeddingError.options.providerInvalid && embeddingError.options.providerId) {
          await markProviderInvalid(
            input.pool,
            input.userId,
            embeddingError.options.providerId,
          ).catch(() => undefined)
        }
        lastError = embeddingError
        if (embeddingError.options.permanent || attempt >= retryDelays.length) break
        const delay = retryDelays[attempt] ?? 0
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
        input.logger?.warn(
          {
            attempt: attempt + 1,
            batch_index: batchIndex,
            error_code: embeddingError.code,
          },
          'embedding batch failed; retrying',
        )
      }
    }
    if (!result) {
      throw lastError ?? new KbEmbeddingError('EMBEDDING_FAILED', '文本向量化失败，请稍后重试')
    }
    validateVectors(result.vectors, batch.length, input.connection.embeddingDim)
    const promptTokens =
      result.promptTokens !== null && result.promptTokens >= 0
        ? Math.round(result.promptTokens)
        : estimatedTokens
    const usageEstimated = result.promptTokens === null || result.usageEstimated
    await recordEmbeddingUsage({
      pool: input.pool,
      userId: input.userId,
      connection: input.connection,
      source: input.source,
      requestId:
        totalBatches > 1 || input.requestId.length > 50
          ? `${input.requestId}:${batchIndex + 1}`.slice(0, 64)
          : input.requestId.slice(0, 64),
      inputTokens: promptTokens,
      usageEstimated,
    })
    vectors.push(...result.vectors)
    completed += batch.length
    await input.onBatchComplete?.(completed, input.texts.length)
  }
  return vectors
}

export interface EmbeddingIndexErrorFields {
  error_name: string
  error_code?: string
  error_message?: string
  error_detail?: string
}

/** Preserves pg error code/message/detail for vector index DDL warnings without logging credentials. */
export function embeddingIndexErrorFields(err: unknown): EmbeddingIndexErrorFields {
  if (!err || typeof err !== 'object') {
    return { error_name: typeof err === 'string' && err ? err.slice(0, 80) : 'unknown' }
  }
  const value = err as { name?: unknown; code?: unknown; message?: unknown; detail?: unknown }
  const fields: EmbeddingIndexErrorFields = {
    error_name: typeof value.name === 'string' && value.name ? value.name.slice(0, 80) : 'unknown',
  }
  if (typeof value.code === 'string' && value.code) fields.error_code = value.code.slice(0, 40)
  if (typeof value.message === 'string' && value.message) {
    fields.error_message = value.message.slice(0, 500)
  }
  if (typeof value.detail === 'string' && value.detail) {
    fields.error_detail = value.detail.slice(0, 500)
  }
  return fields
}

function normalizeIndexExpression(sql: string): string {
  return sql.replace(/\s+/g, '').toLowerCase()
}

interface ExistingEmbeddingIndexRow {
  expression: string | null
  predicate: string | null
  opclass: string
  access_method: string
  valid: boolean
}

export async function ensureKbChunkEmbeddingIndex(
  ddlPool: Pool,
  dim: number,
): Promise<{ created: boolean; name: string }> {
  const spec = embeddingIndexSpec(dim)
  const name = embeddingIndexName(dim)
  const expectedPredicate = `(embedding_dim = ${dim})`
  const client = await ddlPool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `kb_chunks_embedding_index:${name}`,
    ])
    const existing = await client.query<ExistingEmbeddingIndexRow>(
      `SELECT pg_get_indexdef(i.indexrelid, 1, true) AS expression,
              pg_get_expr(i.indpred, i.indrelid) AS predicate,
              opc.opcname AS opclass,
              am.amname AS access_method,
              i.indisvalid AS valid
       FROM pg_class c
       JOIN pg_index i ON i.indexrelid = c.oid
       JOIN pg_am am ON am.oid = c.relam
       JOIN pg_opclass opc ON opc.oid = i.indclass[0]
       WHERE c.relname = $1 AND c.relkind = 'i' AND pg_table_is_visible(c.oid)`,
      [name],
    )
    const current = existing.rows[0]
    const matches =
      current !== undefined &&
      current.valid &&
      current.access_method === 'hnsw' &&
      current.opclass === spec.opclass &&
      normalizeIndexExpression(current.expression ?? '') ===
        normalizeIndexExpression(spec.expression) &&
      normalizeIndexExpression(current.predicate ?? '') ===
        normalizeIndexExpression(expectedPredicate)
    if (matches) {
      await client.query('COMMIT')
      return { created: false, name }
    }
    if (current) {
      await client.query(`DROP INDEX ${name}`)
    }
    await client.query(
      `CREATE INDEX IF NOT EXISTS ${name}
         ON kb_chunks USING hnsw (${spec.expression} ${spec.opclass})
         WITH (m = 16, ef_construction = 64)
         WHERE embedding_dim = ${dim}`,
    )
    await client.query('COMMIT')
    return { created: true, name }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw err
  } finally {
    client.release()
  }
}
