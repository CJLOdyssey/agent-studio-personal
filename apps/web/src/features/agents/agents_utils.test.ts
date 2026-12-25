import { describe, expect, it } from 'vitest'
import type { Agent, Model } from '../../api/endpoints'
import {
  agentFieldError,
  agentIsConflict,
  buildAgentUpdatePayload,
  draftFromAgent,
  emptyParams,
  maxTokensHint,
  parseHistoryTurnsInput,
  pruneParamsForModel,
  readAgentCapabilities,
  validateAgentDescriptionLocal,
  validateAgentNameLocal,
  validateAgentSystemPromptLocal,
  validateParamsLocal,
  type AgentDraft,
} from './agents_utils'

const model = (capabilities: Record<string, unknown> | null) =>
  ({ capabilities }) as unknown as Model

describe('agent form validation helpers', () => {
  it('validates names using Unicode code points and forbidden characters', () => {
    expect(validateAgentNameLocal('   ')).toBe('请输入智能体名称')
    expect(validateAgentNameLocal('😀'.repeat(30))).toBeNull()
    expect(validateAgentNameLocal('😀'.repeat(31))).toBe('名称不能超过 30 个字符')
    for (const forbidden of ['a"b', "a'b", 'a<b', 'a>b', 'a`b', 'bad\u0001name']) {
      expect(validateAgentNameLocal(forbidden), forbidden).toBe(
        '名称不能包含引号、尖括号、反引号或控制字符',
      )
    }
    expect(validateAgentNameLocal('e\u0301')).toBeNull()
  })

  it('validates description and system prompt length limits', () => {
    expect(validateAgentDescriptionLocal('a'.repeat(200))).toBeNull()
    expect(validateAgentDescriptionLocal(` ${'a'.repeat(200)} `)).toBeNull()
    expect(validateAgentDescriptionLocal('a'.repeat(201))).toBe('说明不能超过 200 个字符')
    expect(validateAgentSystemPromptLocal('a'.repeat(8000))).toBeNull()
    expect(validateAgentSystemPromptLocal('a'.repeat(8001))).toBe('系统提示词不能超过 8000 个字符')
  })

  it('parses history turns only from integer strings inside 0-50', () => {
    expect(parseHistoryTurnsInput(' 6 ')).toEqual({ value: 6, error: null })
    expect(parseHistoryTurnsInput('0')).toEqual({ value: 0, error: null })
    expect(parseHistoryTurnsInput('50')).toEqual({ value: 50, error: null })
    for (const raw of ['', '-1', '1.5', '51', 'abc', '1e2']) {
      expect(parseHistoryTurnsInput(raw), raw).toEqual({
        value: null,
        error: '记忆轮数需为 0–50 的整数',
      })
    }
  })
})

describe('agent model capability normalization', () => {
  it('fills safe defaults for missing or malformed capabilities', () => {
    expect(readAgentCapabilities(null)).toEqual({
      supports_temperature: false,
      temperature_min: 0,
      temperature_max: 2,
      temperature_step: 0.1,
      temperature_requires_reasoning_off: false,
      max_output_tokens: null,
      supports_reasoning: false,
      reasoning_levels: [],
      context_tiers: [],
      supports_tools: false,
    })
  })

  it('filters malformed reasoning levels and context tiers while keeping valid entries', () => {
    const caps = readAgentCapabilities(
      model({
        supports_temperature: true,
        temperature_min: 0.2,
        temperature_max: 1.2,
        temperature_step: 0.2,
        temperature_requires_reasoning_off: true,
        max_output_tokens: 4096,
        supports_reasoning: true,
        reasoning_levels: [
          { value: 'low', label: '快速' },
          { value: 'high' },
          { label: '无 value' },
          null,
        ],
        context_tiers: [{ value: 'long', label: '长上下文', tokens: 128000 }, { value: 'bad' }, 1],
        supports_tools: true,
      }),
    )
    expect(caps).toMatchObject({
      supports_temperature: true,
      temperature_min: 0.2,
      temperature_max: 1.2,
      temperature_step: 0.2,
      temperature_requires_reasoning_off: true,
      max_output_tokens: 4096,
      supports_reasoning: true,
      supports_tools: true,
    })
    expect(caps.reasoning_levels).toEqual([
      { value: 'low', label: '快速' },
      { value: 'high', label: 'high' },
    ])
    expect(caps.context_tiers).toEqual([
      { value: 'long', label: '长上下文', tokens: 128000 },
      { value: 'bad', label: 'bad', tokens: null },
    ])
  })

  it('hides reasoning levels when reasoning is unsupported and ignores non-positive limits', () => {
    const caps = readAgentCapabilities(
      model({
        supports_temperature: true,
        temperature_min: 1,
        temperature_max: 0.5,
        temperature_step: 0,
        max_output_tokens: 0,
        supports_reasoning: false,
        reasoning_levels: [{ value: 'low', label: '低' }],
      }),
    )
    expect(caps.reasoning_levels).toEqual([])
    expect(caps.max_output_tokens).toBeNull()
    expect(caps.temperature_min).toBe(1)
    expect(caps.temperature_max).toBe(2)
    expect(caps.temperature_step).toBe(0.1)
  })
})

describe('agent parameter pruning and payload construction', () => {
  const caps = readAgentCapabilities(
    model({
      supports_temperature: true,
      temperature_min: 0,
      temperature_max: 1.2,
      temperature_step: 0.1,
      temperature_requires_reasoning_off: true,
      max_output_tokens: 2048,
      supports_reasoning: true,
      reasoning_levels: [{ value: 'high', label: '深度' }],
      context_tiers: [{ value: '128k', label: '128K', tokens: 128000 }],
    }),
  )
  const fullParams = {
    thinking_level: 'high',
    temperature: '0.7',
    max_tokens: '4096',
    context_tier: '128k',
  }

  it('prunes unsupported parameters and reasoning-conflicting temperature', () => {
    expect(pruneParamsForModel(fullParams, null)).toBe(fullParams)
    expect(pruneParamsForModel(fullParams, caps)).toEqual({
      thinking_level: 'high',
      temperature: '',
      max_tokens: '4096',
      context_tier: '128k',
    })
    expect(pruneParamsForModel(emptyParams(), caps)).toEqual(emptyParams())
    const unsupported = readAgentCapabilities(model({ supports_temperature: false }))
    expect(pruneParamsForModel({ ...fullParams, thinking_level: null }, unsupported)).toEqual({
      thinking_level: null,
      temperature: '',
      max_tokens: '4096',
      context_tier: null,
    })
  })

  it('warns on invalid or oversized max_tokens values', () => {
    expect(maxTokensHint(null, '')).toBeNull()
    expect(maxTokensHint(null, 'abc')).toBe('回复上限需为正整数')
    expect(maxTokensHint(null, '0')).toBe('回复上限需为 1–200000 的整数')
    expect(maxTokensHint(null, '200001')).toBe('回复上限需为 1–200000 的整数')
    expect(maxTokensHint(caps, '2048')).toBeNull()
    expect(maxTokensHint(caps, '2049')).toBe(
      '回复上限超过模型最大输出（2048），保存时将裁剪为 2048',
    )
  })

  it('builds only finite and supported parameters and deduplicates bound resources', () => {
    expect(validateParamsLocal(fullParams, caps)).toEqual({
      thinking_level: 'high',
      max_tokens: 4096,
      context_tier: '128k',
    })
    expect(
      validateParamsLocal(
        { thinking_level: 'high', temperature: 'NaN', max_tokens: '0', context_tier: '' },
        caps,
      ),
    ).toEqual({ thinking_level: 'high' })
    expect(validateParamsLocal({ ...fullParams, thinking_level: null }, caps)).toEqual({
      temperature: 0.7,
      max_tokens: 4096,
      context_tier: '128k',
    })
    expect(validateParamsLocal({ ...fullParams, thinking_level: 'low' }, caps)).toEqual({
      thinking_level: 'low',
      max_tokens: 4096,
      context_tier: '128k',
    })

    const draft: AgentDraft = {
      name: '  客服助手  ',
      description: '   ',
      system_prompt: '你是客服',
      model_id: 'model-1',
      params: { thinking_level: null, temperature: '', max_tokens: '', context_tier: null },
      history_turns: '6',
      kb_ids: ['kb-1', 'kb-1', 'kb-2'],
      skill_ids: ['s-1', 's-1'],
      tool_ids: ['t-1', 't-2', 't-1'],
      mcp_ids: ['m-1', 'm-1'],
    }
    expect(buildAgentUpdatePayload(draft, null)).toEqual({
      name: '客服助手',
      description: null,
      system_prompt: '你是客服',
      model_id: 'model-1',
      model_params: {},
      history_turns: 6,
      kb_ids: ['kb-1', 'kb-2'],
      skill_ids: ['s-1'],
      tool_ids: ['t-1', 't-2'],
      mcp_ids: ['m-1'],
    })
    expect(buildAgentUpdatePayload({ ...draft, history_turns: 'bad' }, null).history_turns).toBe(0)
  })

  it('hydrates form drafts from persisted agents and extracts field/conflict errors', () => {
    const agent = {
      name: '旧名称',
      description: null,
      system_prompt: null,
      model_id: null,
      model_params: null,
      history_turns: null,
      kb_ids: null,
      skill_ids: null,
      tool_ids: null,
      mcp_ids: null,
    } as unknown as Agent
    expect(draftFromAgent(agent)).toMatchObject({
      name: '旧名称',
      description: '',
      system_prompt: '',
      history_turns: '6',
      kb_ids: [],
      skill_ids: [],
      tool_ids: [],
      mcp_ids: [],
    })
    expect(agentFieldError({ details: [{ field: 'name', message: '名称已被占用' }] }, 'name')).toBe(
      '名称已被占用',
    )
    expect(agentFieldError({ details: [{ field: 'name', reason: 'duplicate' }] }, 'name')).toBe(
      '智能体名称已存在，请更换后重试',
    )
    expect(agentFieldError({ details: [{ field: 'name', reason: 'invalid_chars' }] }, 'name')).toBe(
      '名称不能包含引号、尖括号、反引号或控制字符',
    )
    expect(agentFieldError({ details: [{ field: 'name', reason: 'other' }] }, 'name')).toBe(
      '参数不正确',
    )
    expect(agentFieldError(new Error('x'), 'name')).toBeUndefined()
    expect(agentIsConflict({ status: 409, code: 'CONFLICT', details: { current: {} } })).toBe(true)
    expect(agentIsConflict({ status: 409, code: 'CONFLICT', details: [] })).toBe(false)
    expect(agentIsConflict({ status: 400, code: 'CONFLICT' })).toBe(false)
  })
})
