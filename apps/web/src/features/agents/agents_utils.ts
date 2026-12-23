import type { Agent, AgentUpdateBody, Model } from '../../api/endpoints'

export const AGENT_NAME_MAX_CHARS = 30
export const AGENT_DESCRIPTION_MAX_CHARS = 200
export const AGENT_SYSTEM_PROMPT_MAX_CHARS = 8000
export const AGENT_HISTORY_MIN = 0
export const AGENT_HISTORY_MAX = 50
export const AGENT_KB_MAX = 10
export const AGENT_SKILL_MAX = 20
export const AGENT_TOOL_MAX = 20
export const AGENT_MCP_MAX = 10

const NAME_FORBIDDEN_RE = /["'<>`]/

export interface AgentModelCapabilities {
  supports_temperature: boolean
  temperature_min: number
  temperature_max: number
  temperature_step: number
  temperature_requires_reasoning_off: boolean
  max_output_tokens: number | null
  supports_reasoning: boolean
  reasoning_levels: Array<{ value: string; label: string }>
  context_tiers: Array<{ value: string; label: string; tokens: number | null }>
  supports_tools: boolean
}

export interface AgentParamForm {
  thinking_level: string | null
  temperature: string
  max_tokens: string
  context_tier: string | null
}

export interface AgentDraft {
  name: string
  description: string
  system_prompt: string
  model_id: string | null
  params: AgentParamForm
  history_turns: string
  kb_ids: string[]
  skill_ids: string[]
  tool_ids: string[]
  mcp_ids: string[]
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

export function validateAgentNameLocal(raw: string): string | null {
  const value = raw.normalize('NFC').trim()
  if (value.length === 0) return '请输入智能体名称'
  if (charLength(value) > AGENT_NAME_MAX_CHARS) return `名称不能超过 ${AGENT_NAME_MAX_CHARS} 个字符`
  if (hasControlChars(value) || NAME_FORBIDDEN_RE.test(value)) {
    return '名称不能包含引号、尖括号、反引号或控制字符'
  }
  return null
}

export function validateAgentDescriptionLocal(raw: string): string | null {
  if (charLength(raw.trim()) > AGENT_DESCRIPTION_MAX_CHARS) {
    return `说明不能超过 ${AGENT_DESCRIPTION_MAX_CHARS} 个字符`
  }
  return null
}

export function validateAgentSystemPromptLocal(raw: string): string | null {
  if (charLength(raw) > AGENT_SYSTEM_PROMPT_MAX_CHARS) {
    return `系统提示词不能超过 ${AGENT_SYSTEM_PROMPT_MAX_CHARS} 个字符`
  }
  return null
}

export function parseHistoryTurnsInput(raw: string): {
  value: number | null
  error: string | null
} {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    return { value: null, error: `记忆轮数需为 ${AGENT_HISTORY_MIN}–${AGENT_HISTORY_MAX} 的整数` }
  }
  const value = Number(trimmed)
  if (!Number.isInteger(value) || value < AGENT_HISTORY_MIN || value > AGENT_HISTORY_MAX) {
    return { value: null, error: `记忆轮数需为 ${AGENT_HISTORY_MIN}–${AGENT_HISTORY_MAX} 的整数` }
  }
  return { value, error: null }
}

export function readAgentCapabilities(model: Model | null | undefined): AgentModelCapabilities {
  const raw = (model?.capabilities ?? {}) as Record<string, unknown>
  const levels = Array.isArray(raw.reasoning_levels)
    ? raw.reasoning_levels
        .filter(
          (item): item is { value: string; label?: unknown } =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as { value?: unknown }).value === 'string',
        )
        .map((item) => ({
          value: item.value,
          label: typeof item.label === 'string' ? item.label : item.value,
        }))
    : []
  const tiers = Array.isArray(raw.context_tiers)
    ? raw.context_tiers
        .filter(
          (item): item is { value: string; label?: unknown; tokens?: unknown } =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as { value?: unknown }).value === 'string',
        )
        .map((item) => ({
          value: item.value,
          label: typeof item.label === 'string' ? item.label : item.value,
          tokens: typeof item.tokens === 'number' ? item.tokens : null,
        }))
    : []
  const min = typeof raw.temperature_min === 'number' ? raw.temperature_min : 0
  const max =
    typeof raw.temperature_max === 'number' && raw.temperature_max > min ? raw.temperature_max : 2
  const step =
    typeof raw.temperature_step === 'number' && raw.temperature_step > 0
      ? raw.temperature_step
      : 0.1
  const maxOutput =
    typeof raw.max_output_tokens === 'number' && raw.max_output_tokens >= 1
      ? raw.max_output_tokens
      : null
  const supportsTemperature = raw.supports_temperature === true
  return {
    supports_temperature: supportsTemperature,
    temperature_min: supportsTemperature ? min : 0,
    temperature_max: supportsTemperature ? max : 2,
    temperature_step: supportsTemperature ? step : 0.1,
    temperature_requires_reasoning_off: raw.temperature_requires_reasoning_off === true,
    max_output_tokens: maxOutput,
    supports_reasoning: raw.supports_reasoning === true,
    reasoning_levels: raw.supports_reasoning === true ? levels : [],
    context_tiers: tiers,
    supports_tools: raw.supports_tools === true,
  }
}

export function emptyParams(): AgentParamForm {
  return { thinking_level: null, temperature: '', max_tokens: '', context_tier: null }
}

export function draftFromAgent(agent: Agent): AgentDraft {
  const params = agent.model_params ?? {}
  return {
    name: agent.name,
    description: agent.description ?? '',
    system_prompt: agent.system_prompt ?? '',
    model_id: agent.model_id ?? null,
    params: {
      thinking_level: params.thinking_level ?? null,
      temperature:
        typeof params.temperature === 'number' && Number.isFinite(params.temperature)
          ? String(params.temperature)
          : '',
      max_tokens:
        typeof params.max_tokens === 'number' && Number.isFinite(params.max_tokens)
          ? String(params.max_tokens)
          : '',
      context_tier: params.context_tier ?? null,
    },
    history_turns: String(agent.history_turns ?? 6),
    kb_ids: [...(agent.kb_ids ?? [])],
    skill_ids: [...(agent.skill_ids ?? [])],
    tool_ids: [...(agent.tool_ids ?? [])],
    mcp_ids: [...(agent.mcp_ids ?? [])],
  }
}

export function pruneParamsForModel(
  params: AgentParamForm,
  capabilities: AgentModelCapabilities | null,
): AgentParamForm {
  if (!capabilities) return params
  const reasoningSupported =
    capabilities.supports_reasoning &&
    params.thinking_level !== null &&
    capabilities.reasoning_levels.some((level) => level.value === params.thinking_level)
  const contextSupported =
    params.context_tier !== null &&
    capabilities.context_tiers.some((tier) => tier.value === params.context_tier)
  const temperatureEnabled =
    capabilities.supports_temperature &&
    !(capabilities.temperature_requires_reasoning_off && reasoningSupported)
  return {
    thinking_level: reasoningSupported ? params.thinking_level : null,
    temperature: temperatureEnabled ? params.temperature : '',
    max_tokens: params.max_tokens,
    context_tier: contextSupported ? params.context_tier : null,
  }
}

export function maxTokensHint(
  capabilities: AgentModelCapabilities | null,
  raw: string,
): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (!/^\d+$/.test(trimmed)) return '回复上限需为正整数'
  const value = Number(trimmed)
  if (!Number.isInteger(value) || value < 1 || value > 200000) {
    return '回复上限需为 1–200000 的整数'
  }
  if (capabilities?.max_output_tokens && value > capabilities.max_output_tokens) {
    return `回复上限超过模型最大输出（${capabilities.max_output_tokens}），保存时将裁剪为 ${capabilities.max_output_tokens}`
  }
  return null
}

export function validateParamsLocal(
  params: AgentParamForm,
  capabilities: AgentModelCapabilities | null,
): { thinking_level?: string; temperature?: number; max_tokens?: number; context_tier?: string } {
  const result: {
    thinking_level?: string
    temperature?: number
    max_tokens?: number
    context_tier?: string
  } = {}
  if (params.thinking_level) result.thinking_level = params.thinking_level
  const temperatureRaw = params.temperature.trim()
  if (temperatureRaw !== '') {
    const value = Number(temperatureRaw)
    if (Number.isFinite(value)) result.temperature = value
  }
  const maxTokensRaw = params.max_tokens.trim()
  if (maxTokensRaw !== '') {
    const value = Number(maxTokensRaw)
    if (Number.isInteger(value) && value >= 1 && value <= 200000) result.max_tokens = value
  }
  if (params.context_tier) result.context_tier = params.context_tier
  if (capabilities && !capabilities.supports_temperature) delete result.temperature
  if (
    capabilities?.temperature_requires_reasoning_off &&
    result.thinking_level &&
    capabilities.supports_reasoning
  ) {
    delete result.temperature
  }
  return result
}

export function buildAgentUpdatePayload(
  draft: AgentDraft,
  capabilities: AgentModelCapabilities | null,
): AgentUpdateBody {
  const history = parseHistoryTurnsInput(draft.history_turns)
  return {
    name: draft.name.normalize('NFC').trim(),
    description: draft.description.trim() || null,
    system_prompt: draft.system_prompt,
    model_id: draft.model_id,
    model_params: validateParamsLocal(draft.params, capabilities),
    history_turns: history.value ?? 0,
    kb_ids: [...new Set(draft.kb_ids)],
    skill_ids: [...new Set(draft.skill_ids)],
    tool_ids: [...new Set(draft.tool_ids)],
    mcp_ids: [...new Set(draft.mcp_ids)],
  }
}

export function agentFieldError(error: unknown, field: string): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const details = (error as { details?: unknown }).details
  if (!Array.isArray(details)) return undefined
  for (const item of details) {
    if (
      typeof item === 'object' &&
      item !== null &&
      (item as { field?: unknown }).field === field
    ) {
      const message = (item as { message?: unknown }).message
      const reason = String((item as { reason?: unknown }).reason ?? '')
      if (typeof message === 'string' && message.length > 0) return message
      if (reason === 'duplicate') return '智能体名称已存在，请更换后重试'
      if (reason === 'required') return '此项为必填'
      if (reason === 'too_long') return '内容超出长度限制'
      if (reason === 'invalid_chars') return '名称不能包含引号、尖括号、反引号或控制字符'
      return '参数不正确'
    }
  }
  return undefined
}

export function agentIsConflict(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const candidate = error as { status?: unknown; code?: unknown; details?: unknown }
  if (candidate.status !== 409 || candidate.code !== 'CONFLICT') return false
  return (
    typeof candidate.details === 'object' &&
    candidate.details !== null &&
    !Array.isArray(candidate.details) &&
    'current' in candidate.details
  )
}
