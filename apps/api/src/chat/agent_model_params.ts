import type { ChatModelResolution } from '../models/provider_models.service.js'

/** 智能体默认记忆轮数（无智能体绑定的会话与未声明的智能体共用）。 */
export const DEFAULT_AGENT_HISTORY_TURNS = 10
/** 智能体记忆轮数硬上限，与 `history_turns` 字段取值范围一致。 */
export const AGENT_HISTORY_TURNS_MAX = 50

/**
 * `agents.model_params` 键 → 上游聊天补全请求体字段。
 * `null` 表示该键不进请求体，而是换算为上下文预算（见 `chatContextBudgetFromCapabilities`）。
 */
export const AGENT_MODEL_PARAM_PAYLOAD_KEYS = {
  thinking_level: 'reasoning_effort',
  temperature: 'temperature',
  max_tokens: 'max_tokens',
  context_tier: null,
} as const

export type AgentModelParamsKey = keyof typeof AGENT_MODEL_PARAM_PAYLOAD_KEYS

export interface AgentModelParams {
  temperature?: number
  max_tokens?: number
  reasoning_effort?: string
}

/**
 * OpenAI 兼容聊天补全接口支持顶层 `reasoning_effort` 的供应商白名单。
 * 自定义 OpenAI 兼容供应商的字段语义未知，未登记前不注入该参数。
 */
const REASONING_EFFORT_VENDORS = new Set<string>([
  'openai',
  'deepseek',
  'qwen',
  'zhipu',
  'moonshot',
])

function reasoningEffortEnabled(model: ChatModelResolution): boolean {
  return REASONING_EFFORT_VENDORS.has(model.providerVendor)
}

/**
 * 把智能体保存的 `model_params` 过滤成发往上游的模型参数：
 * - `temperature` 仅在模型支持温度时透传；
 * - `max_tokens` 不超过模型 `capabilities.max_output_tokens`；
 * - `thinking_level` 仅当模型声明支持推理且档位属于其 `reasoning_levels`、供应商在
 *   `reasoning_effort` 白名单内时映射为 `reasoning_effort`。
 */
export function extractAgentModelParams(
  model: ChatModelResolution,
  raw: Record<string, unknown>,
): AgentModelParams {
  const caps = (model.modelCapabilities ?? {}) as Record<string, unknown>
  const result: AgentModelParams = {}
  if (
    typeof raw.temperature === 'number' &&
    Number.isFinite(raw.temperature) &&
    caps.supports_temperature === true
  ) {
    result.temperature = raw.temperature
  }
  if (
    typeof raw.max_tokens === 'number' &&
    Number.isInteger(raw.max_tokens) &&
    raw.max_tokens > 0
  ) {
    const maxOutput =
      typeof caps.max_output_tokens === 'number' && caps.max_output_tokens > 0
        ? Math.floor(caps.max_output_tokens)
        : null
    result.max_tokens = maxOutput ? Math.min(raw.max_tokens, maxOutput) : raw.max_tokens
  }
  if (
    typeof raw.thinking_level === 'string' &&
    raw.thinking_level.length > 0 &&
    caps.supports_reasoning === true &&
    reasoningEffortEnabled(model)
  ) {
    const levels = Array.isArray(caps.reasoning_levels) ? caps.reasoning_levels : []
    const levelAllowed = levels.some(
      (level) =>
        typeof level === 'object' &&
        level !== null &&
        (level as { value?: unknown }).value === raw.thinking_level,
    )
    if (levelAllowed) result.reasoning_effort = raw.thinking_level
  }
  return result
}

/** 智能体记忆轮数换算为消息条数：每轮含 user + assistant 各一条。 */
export function historyMessageLimitForTurns(historyTurns: unknown): number {
  const turns =
    typeof historyTurns === 'number' && Number.isInteger(historyTurns) && historyTurns >= 0
      ? Math.min(historyTurns, AGENT_HISTORY_TURNS_MAX)
      : DEFAULT_AGENT_HISTORY_TURNS
  return turns * 2
}
