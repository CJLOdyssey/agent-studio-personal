import type { Model, Provider } from '../../api/endpoints'

export type VendorOption =
  'deepseek' | 'qwen' | 'zhipu' | 'moonshot' | 'openai' | 'anthropic' | 'custom_openai_compatible'

export const VENDOR_LABELS: Record<VendorOption, string> = {
  deepseek: 'DeepSeek',
  qwen: '通义千问（百炼兼容）',
  zhipu: '智谱 AI',
  moonshot: 'Kimi（月之暗面）',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  custom_openai_compatible: '自定义（OpenAI 兼容）',
}

export const ENABLED_VENDORS: VendorOption[] = [
  'deepseek',
  'qwen',
  'zhipu',
  'moonshot',
  'custom_openai_compatible',
]

export const MODEL_TYPE_LABELS: Record<Model['type'], string> = {
  chat: '对话模型',
  embedding: '嵌入模型',
  rerank: '重排模型',
}

export function vendorLabel(vendorOption: string): string {
  return VENDOR_LABELS[vendorOption as VendorOption] ?? vendorOption
}

export function providerDisplayName(provider: Provider): string {
  return provider.vendor_option === 'custom_openai_compatible'
    ? provider.alias || provider.name
    : provider.name
}

export function providerAvatar(provider: Provider): string {
  const label = providerDisplayName(provider)
  return label.trim().charAt(0).toUpperCase() || '供'
}

export function keyStatusBadge(provider: Provider): {
  label: string
  tone: 'green' | 'amber' | 'gray' | 'red'
} {
  if (provider.key_status === 'active') return { label: '密钥有效', tone: 'green' }
  if (provider.key_status === 'invalid') return { label: '密钥无效', tone: 'amber' }
  return { label: '密钥已停用', tone: 'gray' }
}

export function modelStatusBadge(
  model: Model,
  provider: Provider | undefined,
): { label: string; tone: 'green' | 'amber' | 'gray' } {
  if (model.status === 'disabled') return { label: '已停用', tone: 'gray' }
  if (!provider || provider.key_status !== 'active') return { label: '密钥不可用', tone: 'amber' }
  return { label: '已启用', tone: 'green' }
}

export function modelSpecText(model: Model): string {
  if (model.type === 'embedding') {
    return model.embedding_dim ? `${model.embedding_dim} 维` : '未配置维度'
  }
  if (model.type === 'rerank') return '重排模型'
  const caps = model.capabilities ?? {}
  const bits: string[] = []
  if (typeof caps.context_window === 'number')
    bits.push(`上下文 ${formatTokens(caps.context_window)}`)
  if (typeof caps.max_output_tokens === 'number')
    bits.push(`输出 ${formatTokens(caps.max_output_tokens)}`)
  if (caps.supports_vision === true) bits.push('支持图片理解')
  return bits.length ? bits.join(' · ') : '未配置'
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value % 1_000_000 === 0 ? 0 : 1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(value % 1_000 === 0 ? 0 : 1)}K`
  return String(value)
}

export function typeBadgeTone(type: Model['type']): 'accent' | 'amber' | 'gray' {
  if (type === 'chat') return 'accent'
  if (type === 'embedding') return 'amber'
  return 'gray'
}
