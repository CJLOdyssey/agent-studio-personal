import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ChatModelResolution } from '../models/provider_models.service.js'
import { buildChatCompletionRequestBody } from '../models/provider_adapter.js'
import { AGENT_MODEL_PARAM_KEYS } from '../agents/agents_validation.js'
import {
  AGENT_MODEL_PARAM_PAYLOAD_KEYS,
  DEFAULT_AGENT_HISTORY_TURNS,
  extractAgentModelParams,
  historyMessageLimitForTurns,
} from './agent_model_params.js'

function modelOf(overrides: Partial<ChatModelResolution> = {}): ChatModelResolution {
  return {
    modelId: 'model-1',
    modelName: '测试模型',
    modelKey: 'test-model',
    modelCapabilities: {
      supports_temperature: true,
      supports_reasoning: true,
      max_output_tokens: 4096,
      reasoning_levels: [
        { value: 'low', label: '低' },
        { value: 'high', label: '高' },
      ],
      context_tiers: [{ value: '32k', label: '32K', tokens: 32000 }],
    },
    providerId: 'provider-1',
    providerName: '供应商',
    providerVendor: 'deepseek',
    providerKeyStatus: 'active',
    globalInstructions: '',
    ...overrides,
  }
}

describe('extractAgentModelParams', () => {
  it('maps thinking_level to reasoning_effort for vendors that support it', () => {
    for (const vendor of ['openai', 'deepseek', 'qwen', 'zhipu', 'moonshot'] as const) {
      const result = extractAgentModelParams(modelOf({ providerVendor: vendor }), {
        thinking_level: 'low',
      })
      expect(result, vendor).toEqual({ reasoning_effort: 'low' })
    }
    expect(extractAgentModelParams(modelOf(), { thinking_level: 'high' })).toEqual({
      reasoning_effort: 'high',
    })
  })

  it('does not inject reasoning_effort for unknown vendors or unsupported models', () => {
    expect(
      extractAgentModelParams(modelOf({ providerVendor: 'custom_openai_compatible' }), {
        thinking_level: 'high',
      }),
    ).toEqual({})
    expect(
      extractAgentModelParams(modelOf({ modelCapabilities: { supports_reasoning: false } }), {
        thinking_level: 'high',
      }),
    ).toEqual({})
    expect(
      extractAgentModelParams(modelOf({ modelCapabilities: { supports_reasoning: true } }), {
        thinking_level: 'high',
      }),
    ).toEqual({})
    expect(extractAgentModelParams(modelOf(), { thinking_level: 'max' })).toEqual({})
  })

  it('keeps temperature and max_tokens filtering unchanged', () => {
    expect(extractAgentModelParams(modelOf(), { temperature: 0.7, max_tokens: 8192 })).toEqual({
      temperature: 0.7,
      max_tokens: 4096,
    })
    expect(
      extractAgentModelParams(
        modelOf({ modelCapabilities: { supports_temperature: false, max_output_tokens: 100 } }),
        { temperature: 0.7, max_tokens: 50 },
      ),
    ).toEqual({ max_tokens: 50 })
  })

  it('does not emit context_tier into upstream model params', () => {
    const result = extractAgentModelParams(modelOf(), {
      context_tier: '32k',
      thinking_level: 'low',
    })
    expect(result).toEqual({ reasoning_effort: 'low' })
    expect('context_tier' in result).toBe(false)
  })
})

describe('model_params 键到上游请求体字段的映射断言', () => {
  it('保存键集合与请求体/预算映射表双向一致', () => {
    expect(Object.keys(AGENT_MODEL_PARAM_PAYLOAD_KEYS).sort()).toEqual(
      [...AGENT_MODEL_PARAM_KEYS].sort(),
    )
  })

  it('每个映射到请求体的键都出现在适配器请求体中', () => {
    const expectedPayload: Record<string, unknown> = {
      reasoning_effort: 'high',
      temperature: 0.3,
      max_tokens: 512,
    }
    const params = extractAgentModelParams(modelOf(), {
      thinking_level: 'high',
      temperature: 0.3,
      max_tokens: 512,
      context_tier: '32k',
    }) as Record<string, unknown>
    const body = buildChatCompletionRequestBody(
      {
        model_key: 'test-model',
        messages: [{ role: 'user', content: 'hi' }],
        ...(typeof params.temperature === 'number' ? { temperature: params.temperature } : {}),
        ...(typeof params.max_tokens === 'number' ? { max_tokens: params.max_tokens } : {}),
        ...(typeof params.reasoning_effort === 'string'
          ? { reasoning_effort: params.reasoning_effort }
          : {}),
      },
      true,
    )
    for (const [key, payloadKey] of Object.entries(AGENT_MODEL_PARAM_PAYLOAD_KEYS)) {
      if (payloadKey === null) {
        expect(body, key).not.toHaveProperty(key)
        continue
      }
      expect(body[payloadKey], `${key} -> ${payloadKey}`).toBe(expectedPayload[payloadKey])
    }
  })
})

describe('historyMessageLimitForTurns', () => {
  it('converts turns to user+assistant message count', () => {
    expect(historyMessageLimitForTurns(3)).toBe(6)
    expect(historyMessageLimitForTurns(1)).toBe(2)
    expect(historyMessageLimitForTurns(0)).toBe(0)
  })

  it('falls back to ten turns and clamps at fifty turns', () => {
    expect(historyMessageLimitForTurns(null)).toBe(DEFAULT_AGENT_HISTORY_TURNS * 2)
    expect(historyMessageLimitForTurns(undefined)).toBe(20)
    expect(historyMessageLimitForTurns(-1)).toBe(20)
    expect(historyMessageLimitForTurns(1.5)).toBe(20)
    expect(historyMessageLimitForTurns(80)).toBe(100)
  })
})

describe('历史装载限制守卫', () => {
  const source = readFileSync(join(process.cwd(), 'apps/api/src/chat/chat.service.ts'), 'utf8')

  it('loadHistoryBefore 显式接收 limit 入参且不带默认值', () => {
    const signature = /private async loadHistoryBefore\(([\s\S]*?)\)\s*: Promise/.exec(source)
    expect(signature).not.toBeNull()
    expect(signature?.[1]).toMatch(/\blimit:\s*number\b/)
    expect(signature?.[1]).not.toMatch(/\blimit:\s*number\s*=/)
  })

  it('不再有模块级历史条数常量直接进入 SQL', () => {
    expect(source).not.toContain('HISTORY_LIMIT')
  })
})
