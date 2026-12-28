import { z } from 'zod'
import { AppError } from '../errors.js'

export const AGENT_NAME_MAX_CHARS = 30
export const AGENT_DESCRIPTION_MAX_CHARS = 200
export const AGENT_SYSTEM_PROMPT_MAX_CHARS = 8000
export const AGENT_HISTORY_TURNS_MIN = 0
export const AGENT_HISTORY_TURNS_MAX = 50
export const AGENT_KB_MAX = 10
export const AGENT_TOOL_MAX = 20
export const AGENT_MCP_MAX = 10
export const AGENT_DEFAULT_HISTORY_TURNS = 6

const NAME_FORBIDDEN_RE = /["'<>`]/

export interface AgentValidationIssue {
  field: string
  reason: string
  message?: string
}

export interface AgentWarning {
  field: string
  code: string
  message: string
}

export interface ModelCapabilities {
  max_output_tokens?: number
  supports_reasoning?: boolean
  reasoning_levels?: { value?: unknown; label?: unknown }[]
  supports_temperature?: boolean
  temperature_min?: number
  temperature_max?: number
  temperature_step?: number
  temperature_requires_reasoning_off?: boolean
  context_tiers?: { value?: unknown; label?: unknown; tokens?: unknown }[]
  supports_tools?: boolean
}

export type AgentModelParams = {
  thinking_level?: string
  temperature?: number
  max_tokens?: number
  context_tier?: string
}

function charLength(value: string): number {
  return Array.from(value).length
}

function hasControlChars(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.codePointAt(0) ?? 0
    return code <= 0x1f || code === 0x7f
  })
}

export function validateAgentName(
  raw: string,
): { ok: true; value: string } | { ok: false; reason: string; message: string } {
  const value = raw.normalize('NFC').trim()
  if (value.length === 0) {
    return { ok: false, reason: 'required', message: '请输入智能体名称' }
  }
  if (charLength(value) > AGENT_NAME_MAX_CHARS) {
    return { ok: false, reason: 'too_long', message: `名称不能超过 ${AGENT_NAME_MAX_CHARS} 个字符` }
  }
  if (hasControlChars(value) || NAME_FORBIDDEN_RE.test(value)) {
    return {
      ok: false,
      reason: 'invalid_chars',
      message: '名称不能包含引号、尖括号、反引号或控制字符',
    }
  }
  return { ok: true, value }
}

export function normalizeAgentDescription(
  raw: string | null | undefined,
): { ok: true; value: string | null } | { ok: false; reason: string; message: string } {
  if (raw === null || raw === undefined) return { ok: true, value: null }
  const value = raw.trim()
  if (value.length === 0) return { ok: true, value: null }
  if (charLength(value) > AGENT_DESCRIPTION_MAX_CHARS) {
    return {
      ok: false,
      reason: 'too_long',
      message: `说明不能超过 ${AGENT_DESCRIPTION_MAX_CHARS} 个字符`,
    }
  }
  return { ok: true, value }
}

export function validateAgentSystemPrompt(
  raw: string,
): { ok: true; value: string } | { ok: false; reason: string; message: string } {
  if (charLength(raw) > AGENT_SYSTEM_PROMPT_MAX_CHARS) {
    return {
      ok: false,
      reason: 'too_long',
      message: `系统提示词不能超过 ${AGENT_SYSTEM_PROMPT_MAX_CHARS} 个字符`,
    }
  }
  return { ok: true, value: raw }
}

function agentNameSchema(): z.ZodString {
  return z.string().max(AGENT_NAME_MAX_CHARS * 4)
}

export const agentCreateSchema = z
  .object({
    name: agentNameSchema(),
    description: z
      .string()
      .max(AGENT_DESCRIPTION_MAX_CHARS * 4)
      .nullable()
      .optional(),
    prompt_id: z.string().uuid().nullable().optional(),
  })
  .strict()

export const agentUpdateSchema = z
  .object({
    name: agentNameSchema().optional(),
    description: z
      .string()
      .max(AGENT_DESCRIPTION_MAX_CHARS * 4)
      .nullable()
      .optional(),
    system_prompt: z.string().optional(),
    model_id: z.string().uuid().nullable().optional(),
    model_params: z.record(z.string(), z.unknown()).optional(),
    history_turns: z.number().int().min(0).max(50).optional(),
    kb_ids: z
      .array(z.string().uuid())
      .max(AGENT_KB_MAX * 4)
      .optional(),
    skill_ids: z.array(z.string().uuid()).optional(),
    tool_ids: z
      .array(z.string().uuid())
      .max(AGENT_TOOL_MAX * 4)
      .optional(),
    mcp_ids: z
      .array(z.string().uuid())
      .max(AGENT_MCP_MAX * 4)
      .optional(),
    prompt_id: z.string().uuid().nullable().optional(),
    prompt_version: z.number().int().min(1).nullable().optional(),
    version: z.number().int().min(1).optional(),
  })
  .strict()

export function zodError(error: z.ZodError): AppError {
  return new AppError(
    400,
    'VALIDATION_ERROR',
    '请求参数不正确',
    error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      reason: issue.code,
      message: issue.message,
    })),
  )
}

export function validationError(field: string, reason: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, [{ field, reason }])
}

function decimalPlaces(value: number): number {
  const text = value.toString()
  if (text.includes('e-')) {
    const [rawBase, exponent] = text.split('e-')
    const base = rawBase ?? ''
    const baseDecimals = base.includes('.') ? base.split('.')[1]!.length : 0
    return Math.min(6, baseDecimals + Number(exponent))
  }
  if (!text.includes('.')) return 0
  return Math.min(6, text.split('.')[1]!.length)
}

function normalizeTemperature(
  value: number,
  capabilities: ModelCapabilities,
  warnings: AgentWarning[],
): number {
  const min =
    typeof capabilities.temperature_min === 'number' &&
    Number.isFinite(capabilities.temperature_min)
      ? capabilities.temperature_min
      : 0
  const configuredMax =
    typeof capabilities.temperature_max === 'number' &&
    Number.isFinite(capabilities.temperature_max)
      ? capabilities.temperature_max
      : 2
  const max = configuredMax > min ? configuredMax : 2
  const configuredStep =
    typeof capabilities.temperature_step === 'number' &&
    Number.isFinite(capabilities.temperature_step) &&
    capabilities.temperature_step > 0
      ? capabilities.temperature_step
      : 0.1
  let next = value
  if (next < min || next > max) {
    next = Math.min(max, Math.max(min, next))
    warnings.push({
      field: 'model_params.temperature',
      code: 'temperature_clamped',
      message: `温度超出当前模型范围（${min}–${max}），已裁剪为 ${next}`,
    })
  }
  const step = configuredStep
  const precision = Math.min(6, Math.max(decimalPlaces(step), decimalPlaces(min)))
  const aligned = Number((Math.round((next - min) / step) * step + min).toFixed(precision))
  next = Math.min(max, Math.max(min, aligned))
  if (next !== value) {
    const alreadyWarned = warnings.some((item) => item.field === 'model_params.temperature')
    if (!alreadyWarned) {
      warnings.push({
        field: 'model_params.temperature',
        code: 'temperature_rounded',
        message: `温度精度为 ${step}，已调整为 ${next}`,
      })
    }
  }
  return next
}

/** `agents.model_params` 允许保存的键；新增键时须同步请求体/预算映射与测试断言。 */
export const AGENT_MODEL_PARAM_KEYS = [
  'thinking_level',
  'temperature',
  'max_tokens',
  'context_tier',
] as const

export function sanitizeModelParams(
  input: Record<string, unknown>,
  capabilities: ModelCapabilities | null,
): { params: AgentModelParams; warnings: AgentWarning[]; issues: AgentValidationIssue[] } {
  const warnings: AgentWarning[] = []
  const issues: AgentValidationIssue[] = []
  const params: AgentModelParams = {}
  const knownKeys = new Set<string>(AGENT_MODEL_PARAM_KEYS)

  for (const key of Object.keys(input)) {
    if (!knownKeys.has(key)) {
      warnings.push({
        field: `model_params.${key}`,
        code: 'unknown_parameter',
        message: `不支持的模型参数 ${key}，已忽略`,
      })
    }
  }

  const rawThinking = input.thinking_level
  if (rawThinking !== undefined && rawThinking !== null) {
    if (typeof rawThinking !== 'string' || rawThinking.length === 0 || rawThinking.length > 40) {
      issues.push({
        field: 'model_params.thinking_level',
        reason: 'invalid_type',
        message: '思考强度必须是非空字符串',
      })
    } else if (capabilities) {
      const supported =
        capabilities.supports_reasoning === true &&
        Array.isArray(capabilities.reasoning_levels) &&
        capabilities.reasoning_levels.some((level) => level?.value === rawThinking)
      if (supported) {
        params.thinking_level = rawThinking
      } else {
        warnings.push({
          field: 'model_params.thinking_level',
          code: 'thinking_level_unsupported',
          message: '当前模型不支持所选思考强度，已移除该参数',
        })
      }
    } else {
      params.thinking_level = rawThinking
    }
  }

  const rawTemperature = input.temperature
  if (rawTemperature !== undefined && rawTemperature !== null) {
    if (typeof rawTemperature !== 'number' || !Number.isFinite(rawTemperature)) {
      issues.push({
        field: 'model_params.temperature',
        reason: 'invalid_type',
        message: '温度必须是数字',
      })
    } else if (!capabilities) {
      const clamped = Math.min(2, Math.max(0, rawTemperature))
      const rounded = Number(clamped.toFixed(1))
      if (rounded !== rawTemperature) {
        warnings.push({
          field: 'model_params.temperature',
          code: 'temperature_clamped',
          message: `温度超出范围（0–2），已裁剪为 ${rounded}`,
        })
      }
      params.temperature = rounded
    } else if (capabilities.supports_temperature !== true) {
      warnings.push({
        field: 'model_params.temperature',
        code: 'temperature_unsupported',
        message: '当前模型不支持温度设置，已移除温度参数',
      })
    } else {
      params.temperature = normalizeTemperature(rawTemperature, capabilities, warnings)
    }
  }

  const rawMaxTokens = input.max_tokens
  if (rawMaxTokens !== undefined && rawMaxTokens !== null) {
    if (
      typeof rawMaxTokens !== 'number' ||
      !Number.isInteger(rawMaxTokens) ||
      rawMaxTokens < 1 ||
      rawMaxTokens > 200000
    ) {
      issues.push({
        field: 'model_params.max_tokens',
        reason: 'invalid_type',
        message: '回复上限必须是 1–200000 的整数',
      })
    } else {
      let maxTokens = rawMaxTokens
      const modelMax = capabilities?.max_output_tokens
      if (typeof modelMax === 'number' && Number.isFinite(modelMax) && modelMax >= 1) {
        if (maxTokens > modelMax) {
          maxTokens = Math.trunc(modelMax)
          warnings.push({
            field: 'model_params.max_tokens',
            code: 'max_tokens_clamped',
            message: `回复上限超过模型最大输出（${maxTokens}），已裁剪为 ${maxTokens}`,
          })
        }
      }
      params.max_tokens = maxTokens
    }
  }

  const rawContextTier = input.context_tier
  if (rawContextTier !== undefined && rawContextTier !== null) {
    if (
      typeof rawContextTier !== 'string' ||
      rawContextTier.length === 0 ||
      rawContextTier.length > 40
    ) {
      issues.push({
        field: 'model_params.context_tier',
        reason: 'invalid_type',
        message: '上下文长度档位必须是字符串',
      })
    } else if (!capabilities) {
      params.context_tier = rawContextTier
    } else {
      const supported =
        Array.isArray(capabilities.context_tiers) &&
        capabilities.context_tiers.some((tier) => tier?.value === rawContextTier)
      if (supported) {
        params.context_tier = rawContextTier
      } else {
        warnings.push({
          field: 'model_params.context_tier',
          code: 'context_tier_unsupported',
          message: '当前模型不支持所选上下文长度，已移除该参数',
        })
      }
    }
  }

  if (
    capabilities?.temperature_requires_reasoning_off === true &&
    params.thinking_level !== undefined &&
    params.temperature !== undefined
  ) {
    delete params.temperature
    warnings.push({
      field: 'model_params.temperature',
      code: 'temperature_suppressed_by_reasoning',
      message: '当前模型在推理模式下不生效温度参数，已移除温度',
    })
  }

  const ordered: AgentModelParams = {}
  if (params.thinking_level !== undefined) ordered.thinking_level = params.thinking_level
  if (params.temperature !== undefined) ordered.temperature = params.temperature
  if (params.max_tokens !== undefined) ordered.max_tokens = params.max_tokens
  if (params.context_tier !== undefined) ordered.context_tier = params.context_tier
  return { params: ordered, warnings, issues }
}

export function dedupeIds(ids: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}

export function parseVersionHeader(raw: string | undefined): number | null {
  if (raw === undefined) return null
  let normalized = raw.trim().replace(/^W\//, '')
  if (normalized.length >= 2 && normalized.startsWith('"') && normalized.endsWith('"')) {
    normalized = normalized.slice(1, -1)
  }
  if (!/^\d+$/.test(normalized)) {
    throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
      { field: 'If-Match', reason: 'invalid' },
    ])
  }
  const value = Number(normalized)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
      { field: 'If-Match', reason: 'invalid' },
    ])
  }
  return value
}
