import type { Model, Provider, Settings, UsageSummary } from '../api/endpoints'

export const testUser = {
  id: 'user-1',
  email_masked: 't***@example.com',
  status: 'active' as const,
  created_at: '2026-12-01T00:00:00.000Z',
}

export const activeProvider: Provider = {
  id: 'provider-deepseek',
  name: 'DeepSeek',
  vendor_option: 'deepseek',
  alias: null,
  base_url: null,
  key_hint: 'sk-****abcd',
  key_status: 'active',
  verified_at: '2026-12-20T08:00:00.000Z',
  last_error_code: null,
  model_count: 2,
  version: 2,
  created_at: '2026-12-19T08:00:00.000Z',
  updated_at: '2026-12-20T08:00:00.000Z',
}

export const disabledProvider: Provider = {
  id: 'provider-zhipu',
  name: '智谱 AI',
  vendor_option: 'zhipu',
  alias: null,
  base_url: null,
  key_hint: 'zp-****9999',
  key_status: 'disabled',
  verified_at: '2026-12-18T08:00:00.000Z',
  last_error_code: null,
  model_count: 1,
  version: 3,
  created_at: '2026-12-17T08:00:00.000Z',
  updated_at: '2026-12-18T08:00:00.000Z',
}

export const qwenProvider: Provider = {
  id: 'provider-qwen',
  name: '通义千问（百炼兼容）',
  vendor_option: 'qwen',
  alias: null,
  base_url: null,
  key_hint: 'sk-****wxyz',
  key_status: 'active',
  verified_at: '2026-12-21T08:00:00.000Z',
  last_error_code: null,
  model_count: 1,
  version: 1,
}

export const chatModel: Model = {
  id: 'model-deepseek-flash',
  provider_id: 'provider-deepseek',
  name: 'DeepSeek Flash',
  model_key: 'deepseek-flash',
  type: 'chat',
  embedding_dim: null,
  capabilities: {
    context_window: 128000,
    max_output_tokens: 8192,
    supports_vision: true,
  },
  status: 'enabled',
  tested_at: null,
}

export const embeddingModel: Model = {
  id: 'model-zhipu-embedding',
  provider_id: 'provider-zhipu',
  name: 'Embedding 3',
  model_key: 'embedding-3',
  type: 'embedding',
  embedding_dim: 1024,
  capabilities: {},
  status: 'disabled',
  tested_at: null,
}

export const qwenChatModel: Model = {
  id: 'model-qwen-chat',
  provider_id: 'provider-qwen',
  name: 'Qwen Max',
  model_key: 'qwen-max',
  type: 'chat',
  embedding_dim: null,
  capabilities: { context_window: 32000, max_output_tokens: 4096 },
  status: 'enabled',
  tested_at: null,
}

export const defaultSettings: Settings = {
  theme: 'light',
  default_model_id: 'model-deepseek-flash',
  global_instructions: '',
  memory_enabled: true,
  sensitive_filter_enabled: true,
  auto_cleanup_enabled: true,
  auto_cleanup_days: 180,
  monthly_token_budget: 1000000,
  budget_hard_limit: true,
  audit_retention_days: 180,
  version: 4,
  updated_at: '2026-12-21T08:00:00.000Z',
}

export function makeUsage(budget: Partial<UsageSummary['budget']> = {}): UsageSummary {
  return {
    totals: { calls: 12, input_tokens: 150000, output_tokens: 100000, estimated_calls: 12 },
    by_model: [],
    by_day: [],
    budget: {
      monthly_token_budget: 1000000,
      used_tokens: 250000,
      hard_limit: true,
      ratio: 0.25,
      status: 'normal',
      remaining_tokens: 750000,
      ...budget,
    },
  }
}
