import type { Pool } from 'pg'
import {
  PROVIDER_BY_VENDOR,
  providerRuntimeBaseUrl,
  type VendorOption,
} from '@agentstudio/contracts'
import {
  ProviderCredentialCipher,
  VaultTransitKms,
  estimateTokens,
  type StoredCredential,
} from '@agentstudio/platform'
import { MAX_CHUNK_CHARS, type KbChunkDraft } from './kb_chunker.js'
import type { KmsConfig } from './kb_embedding.js'

/**
 * QA extraction for "问答对提取" imports, aligned with FastGPT's `generateDatasetQa`
 * (projects/app/src/service/core/dataset/queues/generateQA.ts):
 * each slice is sent to the file-processing model, the answer is parsed with a Q/A regex, and a
 * slice that yields no pair degrades to a plain chunk instead of failing the whole document.
 */
export const QA_SLICE_CHARS = 4000
export const QA_MAX_QUESTIONS = 50
export const QA_CALL_TIMEOUT_MS = 60_000

export const QA_PROMPT_DESCRIPTION = `<Context></Context> 标记中是一段文本，学习和分析它，并整理学习成果：
- 提出问题并给出每个问题的答案。
- 答案需详细完整，尽可能保留原文描述，可以适当扩展答案描述。
- 答案可以包含普通文字、链接、代码、表格、公式、媒体链接等 Markdown 元素。
- 最多提出 ${QA_MAX_QUESTIONS} 个问题。
- 生成的问题和答案和源文本语言相同。
`

export const QA_PROMPT_FIXED_TEXT = `请按以下格式整理学习成果:
<Context>
文本
</Context>
Q1: 问题。
A1: 答案。
Q2:
A2:

------

我们开始吧!

<Context>
{{text}}
</Context>
`

export type QaErrorCode =
  | 'QA_MODEL_TIMEOUT'
  | 'QA_MODEL_UNAVAILABLE'
  | 'QA_MODEL_AUTH_FAILED'
  | 'QA_MODEL_RATE_LIMITED'
  | 'QA_MODEL_UNAVAILABLE_CONFIG'

export class QaExtractionError extends Error {
  constructor(
    readonly code: QaErrorCode,
    message: string,
    readonly options: { permanent?: boolean; providerId?: string } = {},
  ) {
    super(message)
    this.name = 'QaExtractionError'
  }
}

export interface ChatModelConnection {
  modelId: string
  modelName: string
  modelKey: string
  providerId: string
  providerName: string
  baseUrl: string
  apiKey: string
  /** 模型上下文窗口（tokens）；未配置时为 null，调用方回落到 4000 字分片。 */
  contextWindowTokens: number | null
}

interface ChatModelRow {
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
  capabilities: unknown
}

export async function withUserContext<T>(
  pool: Pool,
  userId: string,
  fn: (client: import('pg').PoolClient) => Promise<T>,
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

/** Loads the enabled chat model used as FastGPT's "文件处理模型" for QA extraction. */
export async function loadChatModelConnection(input: {
  pool: Pool
  userId: string
  modelId: string
  kmsConfig: KmsConfig
  cipher?: ProviderCredentialCipher
}): Promise<ChatModelConnection> {
  const row = await withUserContext(input.pool, input.userId, async (client) => {
    const res = await client.query<ChatModelRow>(
      `SELECT m.id AS model_id, m.name AS model_name, m.model_key,
              m.type::text AS model_type, m.status::text AS model_status,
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
    row.model_type !== 'chat' ||
    row.model_status !== 'enabled' ||
    row.key_status !== 'active'
  ) {
    throw new QaExtractionError(
      'QA_MODEL_UNAVAILABLE_CONFIG',
      '文本理解模型当前不可用，已降级为分块存储',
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
    throw new QaExtractionError(
      'QA_MODEL_UNAVAILABLE_CONFIG',
      '无法读取文本理解模型密钥，已降级为分块存储',
      { permanent: true, providerId: row.provider_id },
    )
  }
  let baseUrl: string
  try {
    const catalog = PROVIDER_BY_VENDOR[row.vendor_option as VendorOption]
    if (!catalog) throw new Error('unknown vendor')
    baseUrl = providerRuntimeBaseUrl(catalog, row.base_url)
  } catch {
    throw new QaExtractionError(
      'QA_MODEL_UNAVAILABLE_CONFIG',
      '文本理解供应商地址未配置，已降级为分块存储',
      { permanent: true, providerId: row.provider_id },
    )
  }
  return {
    modelId: row.model_id,
    modelName: row.model_name,
    modelKey: row.model_key,
    providerId: row.provider_id,
    providerName: row.provider_name,
    baseUrl,
    apiKey,
    contextWindowTokens: readContextWindow(row.capabilities),
  }
}

/** 读 `models.capabilities.context_window`；缺失或非法时返回 null，由调用方回落默认分片。 */
export function readContextWindow(capabilities: unknown): number | null {
  if (!capabilities || typeof capabilities !== 'object') return null
  const value = (capabilities as Record<string, unknown>).context_window
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null
}

export function buildQaPrompt(text: string): string {
  return `${QA_PROMPT_DESCRIPTION}\n${QA_PROMPT_FIXED_TEXT.replace('{{text}}', text)}`
}

/**
 * Parses `Q1: … / A1: …` blocks. The question stops at the line break (same as FastGPT's `(.*)`),
 * the answer runs until the next question or the end of the response.
 */
export function parseQaPairs(answer: string): Array<{ q: string; a: string }> {
  const pattern =
    /Q\d+\s*[:：]\s*([^\n]*)\s*\n?\s*A\d+\s*[:：]\s*([\s\S]*?)(?=\n\s*Q\d+\s*[:：]|$)/g
  const pairs: Array<{ q: string; a: string }> = []
  for (const match of answer.matchAll(pattern)) {
    const q = (match[1] ?? '').trim()
    const a = (match[2] ?? '').trim()
    if (q) pairs.push({ q, a })
  }
  return pairs
}

export interface QaExtractionResult {
  pairs: Array<{ q: string; a: string }>
  inputTokens: number
  outputTokens: number
  usageEstimated: boolean
}

/** One slice → one upstream call. Throws `QaExtractionError` on transport/provider failures. */
export async function extractQaPairs(input: {
  connection: ChatModelConnection
  text: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<QaExtractionResult> {
  const fetchImpl = input.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? QA_CALL_TIMEOUT_MS)
  try {
    let response: Response
    try {
      response = await fetchImpl(
        `${input.connection.baseUrl.replace(/\/+$/, '')}/chat/completions`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${input.connection.apiKey}`,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({
            model: input.connection.modelKey,
            messages: [{ role: 'user', content: buildQaPrompt(input.text) }],
            stream: false,
            temperature: 0,
          }),
          signal: controller.signal,
        },
      )
    } catch {
      throw controller.signal.aborted
        ? new QaExtractionError('QA_MODEL_TIMEOUT', '文本理解模型响应超时，已降级为分块存储')
        : new QaExtractionError('QA_MODEL_UNAVAILABLE', '文本理解模型暂不可用，已降级为分块存储')
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new QaExtractionError(
          'QA_MODEL_AUTH_FAILED',
          '文本理解模型鉴权失败，已降级为分块存储',
          {
            providerId: input.connection.providerId,
          },
        )
      }
      if (response.status === 429) {
        throw new QaExtractionError(
          'QA_MODEL_RATE_LIMITED',
          '文本理解模型请求限流，已降级为分块存储',
        )
      }
      throw new QaExtractionError('QA_MODEL_UNAVAILABLE', '文本理解模型暂不可用，已降级为分块存储')
    }
    const json = (await response.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: unknown } }>
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown }
    } | null
    const content = json?.choices?.[0]?.message?.content
    const answer = typeof content === 'string' ? content : ''
    const pairs = parseQaPairs(answer.replace(/\\n/g, '\n'))
    const promptTokens = Number(json?.usage?.prompt_tokens)
    const completionTokens = Number(json?.usage?.completion_tokens)
    const hasUsage = Number.isFinite(promptTokens) && Number.isFinite(completionTokens)
    return {
      pairs,
      inputTokens: hasUsage ? promptTokens : estimateTokens(input.text),
      outputTokens: hasUsage ? completionTokens : estimateTokens(answer),
      usageEstimated: !hasUsage,
    }
  } finally {
    clearTimeout(timer)
  }
}

function qaChunk(question: string, answer: string): KbChunkDraft {
  const raw = `${question}\n${answer}`
  const chars = Array.from(raw)
  const content = chars.length > MAX_CHUNK_CHARS ? chars.slice(0, MAX_CHUNK_CHARS).join('') : raw
  return {
    content,
    token_count: estimateTokens(content),
    metadata: { qa_question: question, qa_source: 'model' },
  }
}

function degradedChunk(text: string, reason: string): KbChunkDraft {
  const chars = Array.from(text)
  const content = chars.length > MAX_CHUNK_CHARS ? chars.slice(0, MAX_CHUNK_CHARS).join('') : text
  return {
    content,
    token_count: estimateTokens(content),
    metadata: { qa_degraded: true, qa_degrade_reason: reason },
  }
}

/**
 * Runs QA extraction over pre-split slices. A slice that yields no pair (empty output, provider
 * failure, timeout) becomes a plain chunk tagged `qa_degraded`, so nothing is silently lost and the
 * degradation stays queryable in the chunk metadata.
 */
export async function extractQaChunks(input: {
  connection: ChatModelConnection
  slices: string[]
  timeoutMs?: number
  fetchImpl?: typeof fetch
  onSliceComplete?: (completed: number, total: number) => Promise<void> | void
}): Promise<{
  chunks: KbChunkDraft[]
  degraded: boolean
  degradeReason: string | null
  inputTokens: number
  outputTokens: number
  usageEstimated: boolean
}> {
  const chunks: KbChunkDraft[] = []
  let degraded = false
  let degradeReason: string | null = null
  let inputTokens = 0
  let outputTokens = 0
  let usageEstimated = false
  for (const [index, slice] of input.slices.entries()) {
    if (slice.trim().length === 0) continue
    try {
      const outcome = await extractQaPairs({
        connection: input.connection,
        text: slice,
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      })
      inputTokens += outcome.inputTokens
      outputTokens += outcome.outputTokens
      usageEstimated = usageEstimated || outcome.usageEstimated
      if (outcome.pairs.length === 0) {
        degraded = true
        degradeReason = degradeReason ?? 'QA_EMPTY_EXTRACTION'
        chunks.push(degradedChunk(slice, 'QA_EMPTY_EXTRACTION'))
      } else {
        for (const pair of outcome.pairs) chunks.push(qaChunk(pair.q, pair.a))
      }
    } catch (err) {
      degraded = true
      const code = err instanceof QaExtractionError ? err.code : 'QA_MODEL_UNAVAILABLE'
      degradeReason = degradeReason ?? code
      chunks.push(degradedChunk(slice, code))
    }
    await input.onSliceComplete?.(index + 1, input.slices.length)
  }
  return {
    chunks,
    degraded: degraded || chunks.length === 0,
    degradeReason: chunks.length === 0 ? (degradeReason ?? 'QA_EMPTY_EXTRACTION') : degradeReason,
    inputTokens,
    outputTokens,
    usageEstimated,
  }
}

/** Records extractor token usage under the existing `kb_ingest_llm` source. */
export async function recordQaExtractionUsage(input: {
  pool: Pool
  userId: string
  connection: ChatModelConnection
  requestId: string
  inputTokens: number
  outputTokens: number
  usageEstimated: boolean
}): Promise<void> {
  if (input.inputTokens <= 0 && input.outputTokens <= 0) return
  await withUserContext(input.pool, input.userId, async (client) => {
    await client.query(
      `INSERT INTO usage_events
         (user_id, request_id, model_id, model_name, provider_name, source,
          input_tokens, output_tokens, calls, usage_estimated, cost_estimate, status)
       VALUES ($1, $2, $3, $4, $5, 'kb_ingest_llm', $6, $7, 1, $8, 0, 'succeeded')`,
      [
        input.userId,
        input.requestId.slice(0, 64),
        input.connection.modelId,
        input.connection.modelName.slice(0, 100),
        input.connection.providerName.slice(0, 40),
        input.inputTokens,
        input.outputTokens,
        input.usageEstimated,
      ],
    )
    await client.query(
      `INSERT INTO usage_monthly_budget_counters (user_id, month, tokens_used)
       VALUES ($1, to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM'), $2)
       ON CONFLICT (user_id, month) DO UPDATE
       SET tokens_used = usage_monthly_budget_counters.tokens_used + EXCLUDED.tokens_used,
           updated_at = now()`,
      [input.userId, input.inputTokens + input.outputTokens],
    )
  })
}

/** 「增强索引」摘要：`auto` 模式下每块一行摘要，参与检索文本，仍是同一文本理解模型。 */
export const SUMMARY_MAX_CHARS = 200
export const SUMMARY_PROMPT = `用一行不超过 ${SUMMARY_MAX_CHARS} 字的中文概括下面这段文档内容，只输出摘要本身，不要引号、不要列表、不要解释。`

export interface ChunkSummaryResult {
  summaries: Array<string | null>
  inputTokens: number
  outputTokens: number
  usageEstimated: boolean
  degradeReason: string | null
}

/** 单块摘要；失败返回 null 由调用方跳过，保证摘要只是增强、不阻断入库。 */
export async function summarizeChunk(input: {
  connection: ChatModelConnection
  text: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{
  summary: string | null
  inputTokens: number
  outputTokens: number
  usageEstimated: boolean
}> {
  const fetchImpl = input.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? QA_CALL_TIMEOUT_MS)
  try {
    const response = await fetchImpl(
      `${input.connection.baseUrl.replace(/\/+$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${input.connection.apiKey}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          model: input.connection.modelKey,
          messages: [
            { role: 'system', content: SUMMARY_PROMPT },
            { role: 'user', content: input.text.slice(0, 8000) },
          ],
          stream: false,
          temperature: 0,
          max_tokens: SUMMARY_MAX_CHARS * 2,
        }),
        signal: controller.signal,
      },
    )
    if (!response.ok) {
      throw new QaExtractionError('QA_MODEL_UNAVAILABLE', '文本理解模型暂不可用，摘要已跳过')
    }
    const json = (await response.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: unknown } }>
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown }
    } | null
    const content = json?.choices?.[0]?.message?.content
    const raw = typeof content === 'string' ? content.replace(/\s+/g, ' ').trim() : ''
    const summary = raw ? raw.slice(0, SUMMARY_MAX_CHARS) : null
    const promptTokens = Number(json?.usage?.prompt_tokens)
    const completionTokens = Number(json?.usage?.completion_tokens)
    const hasUsage = Number.isFinite(promptTokens) && Number.isFinite(completionTokens)
    return {
      summary,
      inputTokens: hasUsage ? promptTokens : estimateTokens(input.text),
      outputTokens: hasUsage ? completionTokens : estimateTokens(raw),
      usageEstimated: !hasUsage,
    }
  } catch (err) {
    if (err instanceof QaExtractionError) throw err
    throw new QaExtractionError('QA_MODEL_UNAVAILABLE', '文本理解模型暂不可用，摘要已跳过')
  } finally {
    clearTimeout(timer)
  }
}

/** 逐块摘要：任一块失败只丢该块摘要，不整体失败。 */
export async function summarizeChunks(input: {
  connection: ChatModelConnection
  texts: string[]
  timeoutMs?: number
  fetchImpl?: typeof fetch
  onChunkComplete?: (completed: number, total: number) => Promise<void> | void
}): Promise<ChunkSummaryResult> {
  const summaries: Array<string | null> = []
  let inputTokens = 0
  let outputTokens = 0
  let usageEstimated = false
  let degradeReason: string | null = null
  for (const [index, text] of input.texts.entries()) {
    if (text.trim().length === 0) {
      summaries.push(null)
      continue
    }
    try {
      const outcome = await summarizeChunk({
        connection: input.connection,
        text,
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      })
      inputTokens += outcome.inputTokens
      outputTokens += outcome.outputTokens
      usageEstimated = usageEstimated || outcome.usageEstimated
      summaries.push(outcome.summary)
    } catch (err) {
      degradeReason =
        degradeReason ?? (err instanceof QaExtractionError ? err.code : 'QA_MODEL_UNAVAILABLE')
      summaries.push(null)
    }
    if (input.onChunkComplete) await input.onChunkComplete(index + 1, input.texts.length)
  }
  return { summaries, inputTokens, outputTokens, usageEstimated, degradeReason }
}
