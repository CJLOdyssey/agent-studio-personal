import { z } from 'zod'
import {
  EMBEDDING_DIM_MAX,
  EMBEDDING_DIM_MIN,
  FORBIDDEN_ALIAS_PATTERN,
  MODEL_KEY_MAX_LENGTH,
  MODEL_NAME_MAX_LENGTH,
  MODEL_STATUSES,
  MODEL_TYPES,
  PROVIDER_ALIAS_MAX_LENGTH,
  PROVIDER_KEY_STATUSES,
  vendorOptionSchema,
} from '@agentstudio/contracts'
import { isValidApiKey } from './provider_credential_cipher.js'

export interface ValidationIssue {
  field: string
  reason: string
}

function noControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x1f || code === 0x7f) return false
  }
  return true
}

const trimmedName = (max: number, label: string) =>
  z
    .string()
    .max(max * 4)
    .transform((value) => value.trim())
    .refine((value) => value.length >= 1 && value.length <= max, {
      message: `${label}长度不合法`,
    })

export const providerAliasSchema = trimmedName(PROVIDER_ALIAS_MAX_LENGTH, '别名')
  .refine((value) => noControlChars(value), { message: '别名包含控制字符' })
  .refine((value) => !FORBIDDEN_ALIAS_PATTERN.test(value), { message: '别名包含非法字符' })

const modelKeySchema = z
  .string()
  .max(MODEL_KEY_MAX_LENGTH * 4)
  .transform((value) => value.trim())
  .refine(
    (value) => value.length >= 1 && value.length <= MODEL_KEY_MAX_LENGTH && noControlChars(value),
    {
      message: '模型标识不合法',
    },
  )

export const embeddingDimSchema = z.number().int().min(EMBEDDING_DIM_MIN).max(EMBEDDING_DIM_MAX)

const reasoningLevelSchema = z
  .object({
    value: z.string().trim().min(1).max(40),
    label: z.string().trim().min(1).max(60),
  })
  .strict()

const contextTierSchema = z
  .object({
    value: z.string().trim().min(1).max(40),
    label: z.string().trim().min(1).max(60),
    tokens: z.number().int().min(1).max(10_000_000),
  })
  .strict()

const tokenLimit = z.number().int().min(1).max(10_000_000)
const temperatureValue = z.number().finite().min(-100).max(100)

export const capabilitiesSchema = z
  .object({
    context_window: tokenLimit.optional(),
    max_output_tokens: tokenLimit.optional(),
    supports_reasoning: z.boolean().optional(),
    reasoning_levels: z.array(reasoningLevelSchema).min(1).max(20).optional(),
    supports_temperature: z.boolean().optional(),
    temperature_min: temperatureValue.optional(),
    temperature_max: temperatureValue.optional(),
    temperature_step: z.number().finite().positive().max(100).optional(),
    temperature_requires_reasoning_off: z.boolean().optional(),
    context_tiers: z.array(contextTierSchema).min(1).max(20).optional(),
    supports_vision: z.boolean().optional(),
    supports_streaming: z.boolean().optional(),
    supports_tools: z.boolean().optional(),
    /** 嵌入模型单条输入的最大 token 数；知识库 qa 模式用它限定索引尺寸。 */
    max_tokens: tokenLimit.optional(),
    /** 嵌入模型单次请求最多条数；未配置时 worker 回落 32。 */
    max_batch_size: z.number().int().min(1).max(2048).optional(),
    /** 嵌入模型单次请求合计 token 上限（厂商差异大，如 OpenAI 限 300000）。 */
    max_batch_tokens: tokenLimit.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.max_batch_tokens !== undefined && value.max_batch_size === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['max_batch_tokens'],
        message: '设置单请求合计 Tokens 前需先设置单请求最多条数',
      })
    }
    if (
      value.context_window !== undefined &&
      value.max_output_tokens !== undefined &&
      value.max_output_tokens > value.context_window
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['max_output_tokens'],
        message: '最大输出不能超过上下文窗口',
      })
    }
    if (value.reasoning_levels && value.supports_reasoning !== true) {
      ctx.addIssue({
        code: 'custom',
        path: ['reasoning_levels'],
        message: '仅推理模型可配置 reasoning_levels',
      })
    }
    if (value.reasoning_levels) {
      const seen = new Set<string>()
      for (let index = 0; index < value.reasoning_levels.length; index += 1) {
        const item = value.reasoning_levels[index]!
        if (seen.has(item.value)) {
          ctx.addIssue({
            code: 'custom',
            path: ['reasoning_levels', index, 'value'],
            message: 'reasoning_levels value 必须唯一',
          })
        }
        seen.add(item.value)
      }
    }
    const min = value.temperature_min ?? 0
    const max = value.temperature_max ?? 2
    if (min >= max) {
      ctx.addIssue({
        code: 'custom',
        path: ['temperature_min'],
        message: 'temperature_min 必须小于 temperature_max',
      })
    }
    if (value.context_tiers) {
      const seen = new Set<string>()
      for (let index = 0; index < value.context_tiers.length; index += 1) {
        const item = value.context_tiers[index]!
        if (seen.has(item.value)) {
          ctx.addIssue({
            code: 'custom',
            path: ['context_tiers', index, 'value'],
            message: 'context_tiers value 必须唯一',
          })
        }
        seen.add(item.value)
      }
    }
  })

export type ParsedCapabilities = z.infer<typeof capabilitiesSchema>

export const modelInputSchema = z
  .object({
    name: trimmedName(MODEL_NAME_MAX_LENGTH, '模型名称'),
    model_key: modelKeySchema,
    type: z.enum(MODEL_TYPES),
    embedding_dim: embeddingDimSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.type === 'embedding' && value.embedding_dim === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['embedding_dim'],
        message: '嵌入模型必须填写正整数维度',
      })
    }
    if (value.type !== 'embedding' && value.embedding_dim !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['embedding_dim'],
        message: '仅嵌入模型可设置 embedding_dim',
      })
    }
  })

export const providerCreateSchema = z
  .object({
    vendor_option: vendorOptionSchema,
    alias: providerAliasSchema.optional(),
    base_url: z.string().max(4096).optional(),
    api_key: z.string().refine(isValidApiKey, { message: 'API Key 格式不正确' }),
    verify: z.boolean().default(true),
    model: modelInputSchema.optional(),
  })
  .strict()

export const providerPatchSchema = z
  .object({
    alias: providerAliasSchema.optional(),
    base_url: z.string().max(4096).optional(),
  })
  .strict()
  .refine((value) => value.alias !== undefined || value.base_url !== undefined, {
    message: '至少提供一个可更新字段',
  })

export const credentialPatchSchema = z
  .object({
    api_key: z.string().refine(isValidApiKey, { message: 'API Key 格式不正确' }).optional(),
    key_status: z.enum(['active', 'disabled']).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasKey = value.api_key !== undefined
    const hasStatus = value.key_status !== undefined
    if (!hasKey && !hasStatus) {
      ctx.addIssue({ code: 'custom', path: ['body'], message: '至少提供一个字段' })
    }
    if (hasKey && hasStatus) {
      ctx.addIssue({ code: 'custom', path: ['key_status'], message: '不能同时提交密钥与状态' })
    }
  })

export const providerVerifySchema = z
  .object({
    api_key: z.string().refine(isValidApiKey, { message: 'API Key 格式不正确' }).optional(),
  })
  .strict()

export const modelCreateSchema = z
  .object({
    name: trimmedName(MODEL_NAME_MAX_LENGTH, '模型名称'),
    provider_id: z.string().uuid(),
    model_key: modelKeySchema,
    type: z.enum(MODEL_TYPES),
    embedding_dim: embeddingDimSchema.optional(),
    capabilities: capabilitiesSchema.optional(),
    status: z.enum(MODEL_STATUSES).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.type === 'embedding' && value.embedding_dim === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['embedding_dim'],
        message: '嵌入模型必须填写正整数维度',
      })
    }
    if (value.type !== 'embedding' && value.embedding_dim !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['embedding_dim'],
        message: '仅嵌入模型可设置 embedding_dim',
      })
    }
    if (value.type !== 'embedding' && value.capabilities?.max_tokens !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['capabilities', 'max_tokens'],
        message: '仅嵌入模型可设置最大输入 token',
      })
    }
    if (value.type !== 'embedding' && value.capabilities?.max_batch_size !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['capabilities', 'max_batch_size'],
        message: '仅嵌入模型可设置单请求最多条数',
      })
    }
    if (value.type !== 'embedding' && value.capabilities?.max_batch_tokens !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['capabilities', 'max_batch_tokens'],
        message: '仅嵌入模型可设置单请求合计 Tokens',
      })
    }
  })

export const modelPatchSchema = z
  .object({
    name: trimmedName(MODEL_NAME_MAX_LENGTH, '模型名称').optional(),
    model_key: modelKeySchema.optional(),
    capabilities: capabilitiesSchema.optional(),
    status: z.enum(MODEL_STATUSES).optional(),
  })
  .strict()
  .refine((value) => Object.values(value).some((item) => item !== undefined), {
    message: '至少提供一个可更新字段',
  })

export const modelListQuerySchema = z.object({
  type: z.enum(MODEL_TYPES).optional(),
  provider_id: z.string().uuid().optional(),
  q: z.string().max(60).optional(),
})

export const providerKeyStatusSchema = z.enum(PROVIDER_KEY_STATUSES)

export function zodIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    field: issue.path.join('.') || 'body',
    reason: issue.code,
  }))
}
