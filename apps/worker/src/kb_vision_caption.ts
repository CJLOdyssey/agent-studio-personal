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
import type { KmsConfig } from './kb_embedding.js'
import { withUserContext, type ChatModelConnection } from './kb_qa_extract.js'

/**
 * 图片理解模型（知识库 `vlm_model_id`）的真实消费点：把 PDF 里文本层几乎为空的页
 * （扫描页）渲染成 PNG 后交给模型转写，转写结果作为附加分块入索引。
 * 对齐 FastGPT 的 image caption 思路：只对「没有文本层」的页付费调用，逐页独立降级。
 */
export const VISION_CALL_TIMEOUT_MS = 60_000
export const VISION_MAX_CHARS = 1200

export const VISION_PROMPT = `这是一页文档的扫描图。请完成两件事：
- 完整转写图中可见的文字，保留段落顺序、标题层级和表格的 Markdown 结构。
- 如果图中还有图表或照片，用一句话说明它是什么。
只输出转写与说明，不要复述本段要求，不要编造图中不存在的内容。`

/** 图片数据集解析用提示词：面向独立图片，产出可直接入索引的文字描述。 */
export const VISION_IMAGE_PROMPT = `请准确描述这张图片的内容，用于知识库检索：
- 完整转写图中可见的文字，保留原有语言与段落顺序。
- 说明画面主体、场景、图表或关键元素。
只输出描述与转写，不要复述本段要求，不要编造图中不存在的内容。`

export type VisionErrorCode =
  | 'VISION_MODEL_TIMEOUT'
  | 'VISION_MODEL_UNAVAILABLE'
  | 'VISION_MODEL_AUTH_FAILED'
  | 'VISION_MODEL_RATE_LIMITED'
  | 'VISION_MODEL_NOT_CONFIGURED'

export class VisionCaptionError extends Error {
  readonly code: VisionErrorCode
  readonly providerId?: string

  constructor(code: VisionErrorCode, message: string, options: { providerId?: string } = {}) {
    super(message)
    this.code = code
    this.providerId = options.providerId
  }
}

interface VisionModelRow {
  model_id: string
  model_name: string
  model_key: string
  model_type: string
  model_status: string
  has_vision: boolean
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

/** 加载可用的图片理解模型连接；模型必须声明 supports_vision。 */
export async function loadVisionModelConnection(input: {
  pool: Pool
  userId: string
  modelId: string
  kmsConfig: KmsConfig
  cipher?: ProviderCredentialCipher
}): Promise<ChatModelConnection> {
  const row = await withUserContext(input.pool, input.userId, async (client) => {
    const res = await client.query<VisionModelRow>(
      `SELECT m.id AS model_id, m.name AS model_name, m.model_key,
              m.type::text AS model_type, m.status::text AS model_status,
              COALESCE((m.capabilities->>'supports_vision')::boolean, false) AS has_vision,
              p.id AS provider_id, p.name AS provider_name, p.vendor_option, p.base_url,
              p.key_status::text AS key_status,
              p.credential_ciphertext, p.credential_iv, p.credential_tag,
              p.credential_dek_wrapped, p.credential_kms_key_id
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
    throw new VisionCaptionError('VISION_MODEL_UNAVAILABLE', '图片理解模型当前不可用')
  }
  if (!row.has_vision) {
    throw new VisionCaptionError('VISION_MODEL_UNAVAILABLE', '所选图片理解模型未声明支持图片输入', {
      providerId: row.provider_id,
    })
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
    throw new VisionCaptionError('VISION_MODEL_UNAVAILABLE', '无法读取图片理解模型密钥', {
      providerId: row.provider_id,
    })
  }
  let baseUrl: string
  try {
    const catalog = PROVIDER_BY_VENDOR[row.vendor_option as VendorOption]
    if (!catalog) throw new Error('unknown vendor')
    baseUrl = providerRuntimeBaseUrl(catalog, row.base_url)
  } catch {
    throw new VisionCaptionError('VISION_MODEL_UNAVAILABLE', '图片理解供应商地址未配置', {
      providerId: row.provider_id,
    })
  }
  return {
    modelId: row.model_id,
    modelName: row.model_name,
    modelKey: row.model_key,
    providerId: row.provider_id,
    providerName: row.provider_name,
    baseUrl,
    apiKey,
    contextWindowTokens: null,
  }
}

type VisionContentPart =
  { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

export function buildVisionMessages(
  pngBase64: string,
  prompt: string = VISION_PROMPT,
  mime: string = 'image/png',
): Array<{ role: 'user'; content: VisionContentPart[] }> {
  return [
    {
      role: 'user',
      content: [
        { type: 'text', text: prompt },
        { type: 'image_url', image_url: { url: `data:${mime};base64,${pngBase64}` } },
      ],
    },
  ]
}

export interface VisionCaptionResult {
  text: string
  inputTokens: number
  outputTokens: number
  usageEstimated: boolean
}

export async function captionPageImage(input: {
  connection: ChatModelConnection
  pngBase64: string
  mime?: string
  prompt?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<VisionCaptionResult> {
  const fetchImpl = input.fetchImpl ?? fetch
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? VISION_CALL_TIMEOUT_MS)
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
            messages: buildVisionMessages(
              input.pngBase64,
              input.prompt ?? VISION_PROMPT,
              input.mime ?? 'image/png',
            ),
            stream: false,
            temperature: 0,
          }),
          signal: controller.signal,
        },
      )
    } catch {
      throw controller.signal.aborted
        ? new VisionCaptionError('VISION_MODEL_TIMEOUT', '图片理解模型响应超时')
        : new VisionCaptionError('VISION_MODEL_UNAVAILABLE', '图片理解模型暂不可用')
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new VisionCaptionError('VISION_MODEL_AUTH_FAILED', '图片理解模型鉴权失败', {
          providerId: input.connection.providerId,
        })
      }
      if (response.status === 429) {
        throw new VisionCaptionError('VISION_MODEL_RATE_LIMITED', '图片理解模型请求限流')
      }
      throw new VisionCaptionError('VISION_MODEL_UNAVAILABLE', '图片理解模型暂不可用')
    }
    const json = (await response.json().catch(() => null)) as {
      choices?: Array<{ message?: { content?: unknown } }>
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown }
    } | null
    const content = json?.choices?.[0]?.message?.content
    const text = typeof content === 'string' ? content.trim().slice(0, VISION_MAX_CHARS) : ''
    if (!text) {
      throw new VisionCaptionError('VISION_MODEL_UNAVAILABLE', '图片理解模型没有返回描述')
    }
    const promptTokens = Number(json?.usage?.prompt_tokens)
    const completionTokens = Number(json?.usage?.completion_tokens)
    const hasUsage = Number.isFinite(promptTokens) && Number.isFinite(completionTokens)
    return {
      text,
      inputTokens: hasUsage ? promptTokens : estimateTokens(VISION_PROMPT) + 1_000,
      outputTokens: hasUsage ? completionTokens : estimateTokens(text),
      usageEstimated: !hasUsage,
    }
  } finally {
    clearTimeout(timer)
  }
}

export interface VisionPageCaption {
  page: number
  text: string
}

/** 逐页转写；单页失败只跳过该页，不阻断整篇文档。 */
export async function captionDocumentPages(input: {
  connection: ChatModelConnection
  pages: Array<{ page: number; png: Buffer }>
  timeoutMs?: number
  fetchImpl?: typeof fetch
}): Promise<{
  captions: VisionPageCaption[]
  inputTokens: number
  outputTokens: number
  usageEstimated: boolean
  failedPages: number[]
  errorCode: VisionErrorCode | null
}> {
  const captions: VisionPageCaption[] = []
  const failedPages: number[] = []
  let inputTokens = 0
  let outputTokens = 0
  let usageEstimated = false
  let errorCode: VisionErrorCode | null = null
  for (const page of input.pages) {
    try {
      const outcome = await captionPageImage({
        connection: input.connection,
        pngBase64: page.png.toString('base64'),
        ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      })
      captions.push({ page: page.page, text: outcome.text })
      inputTokens += outcome.inputTokens
      outputTokens += outcome.outputTokens
      usageEstimated = usageEstimated || outcome.usageEstimated
    } catch (err) {
      failedPages.push(page.page)
      if (errorCode === null && err instanceof VisionCaptionError) errorCode = err.code
    }
  }
  return { captions, inputTokens, outputTokens, usageEstimated, failedPages, errorCode }
}
