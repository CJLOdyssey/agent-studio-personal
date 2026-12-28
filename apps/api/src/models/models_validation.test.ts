import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  capabilitiesSchema,
  credentialPatchSchema,
  modelCreateSchema,
  modelPatchSchema,
  providerAliasSchema,
  providerCreateSchema,
  providerVerifySchema,
} from './models_validation.js'

describe('model service request validation', () => {
  it('validates capabilities constraints from D07', () => {
    expect(
      capabilitiesSchema.safeParse({
        context_window: 128000,
        max_output_tokens: 8192,
        supports_reasoning: true,
        reasoning_levels: [{ value: 'high', label: '高' }],
        supports_temperature: true,
        temperature_min: 0,
        temperature_max: 2,
        temperature_step: 0.1,
        context_tiers: [{ value: 'standard', label: '标准', tokens: 32000 }],
        supports_vision: true,
        supports_streaming: true,
        supports_tools: false,
      }).success,
    ).toBe(true)
    expect(
      capabilitiesSchema.safeParse({ max_output_tokens: 100, context_window: 50 }).success,
    ).toBe(false)
    expect(
      capabilitiesSchema.safeParse({
        supports_reasoning: false,
        reasoning_levels: [{ value: 'high', label: '高' }],
      }).success,
    ).toBe(false)
    expect(
      capabilitiesSchema.safeParse({
        supports_reasoning: true,
        reasoning_levels: [
          { value: 'high', label: '高' },
          { value: 'high', label: '重复' },
        ],
      }).success,
    ).toBe(false)
    expect(capabilitiesSchema.safeParse({ temperature_min: 2, temperature_max: 1 }).success).toBe(
      false,
    )
    expect(
      capabilitiesSchema.safeParse({
        context_tiers: [
          { value: 'a', label: 'A', tokens: 100 },
          { value: 'a', label: 'B', tokens: 200 },
        ],
      }).success,
    ).toBe(false)
    expect(capabilitiesSchema.safeParse({ unknown_key: true }).success).toBe(false)
  })

  it('enforces embedding dimension rules and cross-type unique inputs', () => {
    const base = {
      name: 'embed-small',
      provider_id: randomUUID(),
      model_key: 'embed-small',
      type: 'embedding' as const,
      embedding_dim: 1024,
    }
    expect(modelCreateSchema.safeParse(base).success).toBe(true)
    expect(modelCreateSchema.safeParse({ ...base, embedding_dim: undefined }).success).toBe(false)
    expect(modelCreateSchema.safeParse({ ...base, embedding_dim: 0 }).success).toBe(false)
    expect(modelCreateSchema.safeParse({ ...base, embedding_dim: 1.5 }).success).toBe(false)
    expect(modelCreateSchema.safeParse({ ...base, embedding_dim: 20000 }).success).toBe(false)
    expect(
      modelCreateSchema.safeParse({ ...base, type: 'chat', embedding_dim: 1024 }).success,
    ).toBe(false)
    expect(
      modelCreateSchema.safeParse({ ...base, type: 'chat', embedding_dim: undefined }).success,
    ).toBe(true)
  })

  it('validates embedding batch budget capabilities', () => {
    const base = {
      name: 'embed-batch',
      provider_id: randomUUID(),
      model_key: 'embed-batch',
      type: 'embedding' as const,
      embedding_dim: 1024,
    }
    expect(
      modelCreateSchema.safeParse({
        ...base,
        capabilities: { max_batch_size: 100, max_batch_tokens: 300000 },
      }).success,
    ).toBe(true)
    expect(
      modelCreateSchema.safeParse({ ...base, capabilities: { max_batch_size: 10 } }).success,
    ).toBe(true)
    // 只设合计 token、条数越界、非整数一律拒
    expect(capabilitiesSchema.safeParse({ max_batch_tokens: 1000 }).success).toBe(false)
    expect(capabilitiesSchema.safeParse({ max_batch_size: 0 }).success).toBe(false)
    expect(capabilitiesSchema.safeParse({ max_batch_size: 2049 }).success).toBe(false)
    expect(capabilitiesSchema.safeParse({ max_batch_size: 1.5 }).success).toBe(false)
    // 非嵌入模型不得声明批预算
    const chatBase = {
      name: 'chat-batch',
      provider_id: randomUUID(),
      model_key: 'chat-batch',
      type: 'chat' as const,
    }
    expect(
      modelCreateSchema.safeParse({ ...chatBase, capabilities: { max_batch_size: 10 } }).success,
    ).toBe(false)
    expect(
      modelCreateSchema.safeParse({ ...chatBase, capabilities: { max_batch_tokens: 10 } }).success,
    ).toBe(false)
  })

  it('rejects immutable fields on model PATCH and empty updates', () => {
    expect(modelPatchSchema.safeParse({ name: '新名称' }).success).toBe(true)
    expect(modelPatchSchema.safeParse({}).success).toBe(false)
    expect(modelPatchSchema.safeParse({ type: 'chat' }).success).toBe(false)
    expect(modelPatchSchema.safeParse({ embedding_dim: 1536 }).success).toBe(false)
  })

  it('validates provider aliases, credentials and verify payloads', () => {
    expect(providerAliasSchema.safeParse('我的供应商').success).toBe(true)
    expect(providerAliasSchema.safeParse('bad"alias').success).toBe(false)
    expect(providerAliasSchema.safeParse('bad<alias').success).toBe(false)
    expect(providerAliasSchema.safeParse('a'.repeat(25)).success).toBe(false)
    expect(
      providerCreateSchema.safeParse({
        vendor_option: 'deepseek',
        api_key: 'valid-key-12345678',
      }).success,
    ).toBe(true)
    expect(
      providerCreateSchema.safeParse({
        vendor_option: 'deepseek',
        api_key: 'bad key with spaces',
      }).success,
    ).toBe(false)
    expect(credentialPatchSchema.safeParse({ api_key: 'valid-key-12345678' }).success).toBe(true)
    expect(credentialPatchSchema.safeParse({ key_status: 'disabled' }).success).toBe(true)
    expect(
      credentialPatchSchema.safeParse({
        api_key: 'valid-key-12345678',
        key_status: 'disabled',
      }).success,
    ).toBe(false)
    expect(credentialPatchSchema.safeParse({}).success).toBe(false)
    expect(providerVerifySchema.safeParse({}).success).toBe(true)
    expect(providerVerifySchema.safeParse({ api_key: 'valid-key-12345678' }).success).toBe(true)
  })
})
