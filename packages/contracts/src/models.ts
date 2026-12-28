import { z } from 'zod'

export const VENDOR_OPTIONS = [
  'deepseek',
  'qwen',
  'zhipu',
  'moonshot',
  'openai',
  'anthropic',
  'custom_openai_compatible',
] as const

export type VendorOption = (typeof VENDOR_OPTIONS)[number]

export const vendorOptionSchema = z.enum(VENDOR_OPTIONS)

export const MODEL_TYPES = ['chat', 'embedding', 'rerank'] as const
export type ModelType = (typeof MODEL_TYPES)[number]
export const modelTypeSchema = z.enum(MODEL_TYPES)

export const MODEL_STATUSES = ['enabled', 'disabled'] as const
export type ModelStatus = (typeof MODEL_STATUSES)[number]
export const modelStatusSchema = z.enum(MODEL_STATUSES)

export const PROVIDER_KEY_STATUSES = ['active', 'disabled', 'invalid'] as const
export type ProviderKeyStatus = (typeof PROVIDER_KEY_STATUSES)[number]
export const providerKeyStatusSchema = z.enum(PROVIDER_KEY_STATUSES)

export interface ProviderCatalogItem {
  vendor_option: VendorOption
  display_name: string
  default_base_url: string | null
  adapter: 'openai_compatible' | null
  enabled: boolean
  overseas: boolean
}

/**
 * Code-only provider catalog. No secrets live here. Overseas/unsupported adapters stay
 * disabled until their consent and adapter flows are implemented.
 */
export const PROVIDER_CATALOG: readonly ProviderCatalogItem[] = [
  {
    vendor_option: 'deepseek',
    display_name: 'DeepSeek',
    default_base_url: 'https://api.deepseek.com',
    adapter: 'openai_compatible',
    enabled: true,
    overseas: false,
  },
  {
    vendor_option: 'qwen',
    display_name: '通义千问（百炼兼容）',
    default_base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    adapter: 'openai_compatible',
    enabled: true,
    overseas: false,
  },
  {
    vendor_option: 'zhipu',
    display_name: '智谱 AI',
    default_base_url: 'https://open.bigmodel.cn/api/paas/v4',
    adapter: 'openai_compatible',
    enabled: true,
    overseas: false,
  },
  {
    vendor_option: 'moonshot',
    display_name: 'Kimi（月之暗面）',
    default_base_url: 'https://api.moonshot.cn/v1',
    adapter: 'openai_compatible',
    enabled: true,
    overseas: false,
  },
  {
    vendor_option: 'openai',
    display_name: 'OpenAI',
    default_base_url: 'https://api.openai.com/v1',
    adapter: 'openai_compatible',
    enabled: false,
    overseas: true,
  },
  {
    vendor_option: 'anthropic',
    display_name: 'Anthropic',
    default_base_url: 'https://api.anthropic.com',
    adapter: null,
    enabled: false,
    overseas: true,
  },
  {
    vendor_option: 'custom_openai_compatible',
    display_name: '自定义 OpenAI 兼容',
    default_base_url: null,
    adapter: 'openai_compatible',
    enabled: true,
    overseas: false,
  },
]

export const PROVIDER_BY_VENDOR: Readonly<Record<VendorOption, ProviderCatalogItem>> =
  Object.fromEntries(PROVIDER_CATALOG.map((item) => [item.vendor_option, item])) as Record<
    VendorOption,
    ProviderCatalogItem
  >

export const PROVIDER_ALIAS_MAX_LENGTH = 24
export const PROVIDER_NAME_MAX_LENGTH = 40
export const MODEL_NAME_MAX_LENGTH = 100
export const MODEL_KEY_MAX_LENGTH = 128
export const EMBEDDING_DIM_MIN = 1
export const EMBEDDING_DIM_MAX = 16384

/** Characters forbidden in provider aliases and agent-like names. */
export const FORBIDDEN_ALIAS_PATTERN = /["'<>`]/

export const CAPABILITY_KEYS = [
  'context_window',
  'max_output_tokens',
  'supports_reasoning',
  'reasoning_levels',
  'supports_temperature',
  'temperature_min',
  'temperature_max',
  'temperature_step',
  'temperature_requires_reasoning_off',
  'context_tiers',
  'supports_vision',
  'supports_streaming',
  'supports_tools',
  'max_tokens',
  'max_batch_size',
  'max_batch_tokens',
] as const

export type ModelCapabilities = {
  context_window?: number
  max_output_tokens?: number
  supports_reasoning?: boolean
  reasoning_levels?: Array<{ value: string; label: string }>
  supports_temperature?: boolean
  temperature_min?: number
  temperature_max?: number
  temperature_step?: number
  temperature_requires_reasoning_off?: boolean
  context_tiers?: Array<{ value: string; label: string; tokens: number }>
  supports_vision?: boolean
  supports_streaming?: boolean
  supports_tools?: boolean
  max_tokens?: number
  max_batch_size?: number
  max_batch_tokens?: number
}

export type SuggestedModelType = 'embedding' | 'rerank' | 'chat'

export function suggestModelType(remoteModelKey: string): SuggestedModelType {
  const normalized = remoteModelKey.toLowerCase()
  if (normalized.includes('embed')) return 'embedding'
  if (normalized.includes('rerank')) return 'rerank'
  return 'chat'
}

export function providerRuntimeBaseUrl(item: ProviderCatalogItem, baseUrl: string | null): string {
  const resolved = baseUrl ?? item.default_base_url
  if (!resolved) throw new Error('provider base url is not configured')
  return resolved.replace(/\/+$/, '')
}
