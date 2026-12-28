import { describe, expect, it } from 'vitest'
import { AppError } from '../errors.js'
import {
  agentCreateSchema,
  agentUpdateSchema,
  dedupeIds,
  normalizeAgentDescription,
  parseVersionHeader,
  sanitizeModelParams,
  validateAgentName,
  validateAgentSystemPrompt,
} from './agents_validation.js'

describe('agent name and text validation', () => {
  it('trims and accepts unicode names within 30 characters', () => {
    expect(validateAgentName('  客服助手  ')).toEqual({ ok: true, value: '客服助手' })
    const thirtyEmoji = '😀'.repeat(30)
    expect(validateAgentName(thirtyEmoji)).toEqual({ ok: true, value: thirtyEmoji })
  })

  it('rejects blank, overlong, control and forbidden characters', () => {
    expect(validateAgentName('   ')).toMatchObject({ ok: false, reason: 'required' })
    expect(validateAgentName('a'.repeat(31))).toMatchObject({ ok: false, reason: 'too_long' })
    expect(validateAgentName('😀'.repeat(31))).toMatchObject({ ok: false, reason: 'too_long' })
    for (const char of ['"', "'", '<', '>', '`', '\u0007', '\n']) {
      expect(validateAgentName(`助手${char}名`)).toMatchObject({
        ok: false,
        reason: 'invalid_chars',
      })
    }
  })

  it('normalizes optional descriptions and enforces the character limit', () => {
    expect(normalizeAgentDescription(undefined)).toEqual({ ok: true, value: null })
    expect(normalizeAgentDescription('   ')).toEqual({ ok: true, value: null })
    expect(normalizeAgentDescription('  负责答疑  ')).toEqual({ ok: true, value: '负责答疑' })
    expect(normalizeAgentDescription('字'.repeat(201))).toMatchObject({
      ok: false,
      reason: 'too_long',
    })
  })

  it('limits system prompts to 8000 unicode characters', () => {
    expect(validateAgentSystemPrompt('提'.repeat(8000))).toEqual({
      ok: true,
      value: '提'.repeat(8000),
    })
    expect(validateAgentSystemPrompt('提'.repeat(8001))).toMatchObject({
      ok: false,
      reason: 'too_long',
    })
  })
})

describe('agent request schemas', () => {
  it('rejects unknown create fields', () => {
    const parsed = agentCreateSchema.safeParse({ name: '助手', model_id: 'x' })
    expect(parsed.success).toBe(false)
  })

  it('enforces integer and range constraints for history_turns', () => {
    for (const value of [-1, 1.5, 51]) {
      const parsed = agentUpdateSchema.safeParse({ history_turns: value })
      expect(parsed.success).toBe(false)
      if (!parsed.success) {
        expect(parsed.error.issues[0]?.path).toEqual(['history_turns'])
      }
    }
    expect(agentUpdateSchema.safeParse({ history_turns: 0 }).success).toBe(true)
    expect(agentUpdateSchema.safeParse({ history_turns: 50 }).success).toBe(true)
  })

  it('accepts version in the body and rejects unknown update fields', () => {
    expect(agentUpdateSchema.safeParse({ name: '新名称', version: 2 }).success).toBe(true)
    expect(agentUpdateSchema.safeParse({ unknown_field: true }).success).toBe(false)
  })

  it('requires prompt_version to be a positive integer when present', () => {
    expect(
      agentUpdateSchema.safeParse({
        prompt_id: '00000000-0000-4000-8000-000000000001',
        prompt_version: 1,
      }).success,
    ).toBe(true)
    expect(agentUpdateSchema.safeParse({ prompt_version: null }).success).toBe(true)
    for (const value of [0, -1, 1.5, '2']) {
      const parsed = agentUpdateSchema.safeParse({ prompt_version: value })
      expect(parsed.success).toBe(false)
      if (!parsed.success) {
        expect(parsed.error.issues[0]?.path).toEqual(['prompt_version'])
      }
    }
  })
})

describe('model parameter sanitization', () => {
  const richCapabilities = {
    supports_temperature: true,
    temperature_min: 0.2,
    temperature_max: 1.2,
    temperature_step: 0.1,
    max_output_tokens: 2048,
    supports_reasoning: true,
    reasoning_levels: [
      { value: 'low', label: '低' },
      { value: 'high', label: '高' },
    ],
    context_tiers: [
      { value: '8k', label: '8K', tokens: 8192 },
      { value: '32k', label: '32K', tokens: 32768 },
    ],
  }

  it('keeps supported values and trims or removes unsupported values with warnings', () => {
    const result = sanitizeModelParams(
      {
        thinking_level: 'high',
        temperature: 1.55,
        max_tokens: 5000,
        context_tier: '128k',
        top_p: 0.9,
      },
      richCapabilities,
    )
    expect(result.issues).toEqual([])
    expect(result.params).toEqual({ thinking_level: 'high', temperature: 1.2, max_tokens: 2048 })
    expect(result.warnings.map((item) => item.code)).toEqual([
      'unknown_parameter',
      'temperature_clamped',
      'max_tokens_clamped',
      'context_tier_unsupported',
    ])
    expect(result.warnings.find((item) => item.code === 'max_tokens_clamped')?.message).toContain(
      '2048',
    )
  })

  it('removes temperature when the model does not support it', () => {
    const result = sanitizeModelParams(
      { temperature: 0.7, max_tokens: 1024 },
      { ...richCapabilities, supports_temperature: false },
    )
    expect(result.params).toEqual({ max_tokens: 1024 })
    expect(result.warnings).toEqual([
      expect.objectContaining({
        field: 'model_params.temperature',
        code: 'temperature_unsupported',
      }),
    ])
  })

  it('removes reasoning and context values the model does not declare', () => {
    const result = sanitizeModelParams(
      { thinking_level: 'max', context_tier: '1m', max_tokens: 512 },
      { ...richCapabilities, supports_reasoning: false, context_tiers: undefined },
    )
    expect(result.params).toEqual({ max_tokens: 512 })
    expect(result.warnings.map((item) => item.code)).toEqual([
      'thinking_level_unsupported',
      'context_tier_unsupported',
    ])
  })

  it('aligns temperature to the configured step', () => {
    const result = sanitizeModelParams({ temperature: 0.567 }, richCapabilities)
    expect(result.issues).toEqual([])
    expect(result.params).toEqual({ temperature: 0.6 })
    expect(result.warnings.map((item) => item.code)).toEqual(['temperature_rounded'])
  })

  it('drops temperature when reasoning mode requires temperature off', () => {
    const result = sanitizeModelParams(
      { thinking_level: 'low', temperature: 0.5 },
      { ...richCapabilities, temperature_requires_reasoning_off: true },
    )
    expect(result.params).toEqual({ thinking_level: 'low' })
    expect(result.warnings.map((item) => item.code)).toEqual([
      'temperature_suppressed_by_reasoning',
    ])
  })

  it('treats null as an explicit reset without warnings', () => {
    const result = sanitizeModelParams(
      { thinking_level: null, temperature: null, max_tokens: null, context_tier: null },
      richCapabilities,
    )
    expect(result.params).toEqual({})
    expect(result.warnings).toEqual([])
    expect(result.issues).toEqual([])
  })

  it('reports shape issues for invalid parameter values', () => {
    const result = sanitizeModelParams(
      {
        thinking_level: '',
        temperature: Number.POSITIVE_INFINITY,
        max_tokens: 1.5,
        context_tier: 3,
      },
      richCapabilities,
    )
    expect(result.params).toEqual({})
    expect(result.issues.map((item) => item.field)).toEqual([
      'model_params.thinking_level',
      'model_params.temperature',
      'model_params.max_tokens',
      'model_params.context_tier',
    ])
  })

  it('clamps to global bounds when no model is resolved', () => {
    const result = sanitizeModelParams(
      { temperature: 3, max_tokens: 1000, thinking_level: 'medium', context_tier: 'long' },
      null,
    )
    expect(result.params).toEqual({
      thinking_level: 'medium',
      temperature: 2,
      max_tokens: 1000,
      context_tier: 'long',
    })
    expect(result.warnings.map((item) => item.code)).toEqual(['temperature_clamped'])
  })

  it('rejects unknown integer max_tokens values outside global limits', () => {
    for (const value of [0, -1, 200001]) {
      const result = sanitizeModelParams({ max_tokens: value }, richCapabilities)
      expect(result.issues).toEqual([
        expect.objectContaining({ field: 'model_params.max_tokens', reason: 'invalid_type' }),
      ])
    }
  })
})

describe('agent helpers', () => {
  it('deduplicates ids while preserving first occurrence order', () => {
    expect(dedupeIds(['b', 'a', 'b', 'c', 'a'])).toEqual(['b', 'a', 'c'])
  })

  it('parses integer version headers and rejects malformed values', () => {
    expect(parseVersionHeader(undefined)).toBeNull()
    expect(parseVersionHeader('3')).toBe(3)
    expect(parseVersionHeader('"3"')).toBe(3)
    expect(parseVersionHeader('W/"3"')).toBe(3)
    for (const raw of ['0', 'abc', '1.5', '"3', '']) {
      let error: unknown
      try {
        parseVersionHeader(raw)
      } catch (err) {
        error = err
      }
      expect(error).toBeInstanceOf(AppError)
      expect(error).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })
    }
  })
})
