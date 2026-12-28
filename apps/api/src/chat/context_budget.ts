import { estimateTokens } from './token_estimate.js'

export interface ContextHistoryItem {
  role: 'user' | 'assistant'
  content: string
}

export interface ChatContextBudget {
  /** 模型 `capabilities.context_window`；未声明为 null（不按预算裁剪）。 */
  contextWindow: number | null
  /** 输出预留 token，默认取 `capabilities.max_output_tokens`。 */
  outputReserveTokens: number
}

/** 组装提示词时给上下文窗口预留的安全余量，避免边界溢出。 */
export const CONTEXT_SAFETY_TOKENS = 256
/** 模型未声明 `max_output_tokens` 时的输出预留。 */
export const DEFAULT_OUTPUT_RESERVE = 1024

/**
 * 解析模型 `capabilities.context_tiers` 里选中档位对应的 token 上限；
 * 档位不存在或数值非法时返回 null（不额外收紧窗口）。
 */
export function contextTierTokens(capabilities: unknown, contextTier: unknown): number | null {
  if (typeof contextTier !== 'string' || contextTier.length === 0) return null
  const caps =
    typeof capabilities === 'object' && capabilities !== null
      ? (capabilities as Record<string, unknown>)
      : {}
  const tiers = Array.isArray(caps.context_tiers) ? caps.context_tiers : []
  const matched = tiers.find(
    (tier): tier is { value?: unknown; tokens?: unknown } =>
      typeof tier === 'object' &&
      tier !== null &&
      (tier as { value?: unknown }).value === contextTier,
  )
  const tokens = matched?.tokens
  return typeof tokens === 'number' && Number.isFinite(tokens) && tokens > 0
    ? Math.floor(tokens)
    : null
}

/**
 * 从模型能力读取上下文预算；窗口缺失或非法返回 null，由调用方跳过裁剪。
 * 传入智能体的 `context_tier` 时，以其档位 tokens 收紧窗口（与 `context_window` 取较小值）。
 */
export function chatContextBudgetFromCapabilities(
  capabilities: unknown,
  contextTier?: unknown,
): ChatContextBudget {
  const caps =
    typeof capabilities === 'object' && capabilities !== null
      ? (capabilities as Record<string, unknown>)
      : {}
  const window = caps.context_window
  const reserve = caps.max_output_tokens
  const declaredWindow =
    typeof window === 'number' && Number.isFinite(window) && window > 0 ? Math.floor(window) : null
  const tierWindow = contextTierTokens(capabilities, contextTier)
  return {
    contextWindow:
      tierWindow === null
        ? declaredWindow
        : declaredWindow === null
          ? tierWindow
          : Math.min(declaredWindow, tierWindow),
    outputReserveTokens:
      typeof reserve === 'number' && Number.isFinite(reserve) && reserve > 0
        ? Math.floor(reserve)
        : DEFAULT_OUTPUT_RESERVE,
  }
}

/**
 * 按窗口预算从最旧开始丢弃历史，返回保留的历史与丢弃条数。
 * `usedTokens` 为同一次请求里非历史部分（系统提示、引用块、本次用户消息）的估算值。
 * 裁剪后不会以 assistant 开头：悬空的助手消息一并丢弃。
 */
export function trimHistoryForContext(
  history: ContextHistoryItem[],
  options: ChatContextBudget & { usedTokens: number },
): { kept: ContextHistoryItem[]; trimmed: number } {
  const window = options.contextWindow
  if (window === null || !Number.isFinite(window) || window <= 0) {
    return { kept: history, trimmed: 0 }
  }
  const reserve = Math.max(0, Math.floor(options.outputReserveTokens))
  const budget = window - reserve - options.usedTokens - CONTEXT_SAFETY_TOKENS
  if (budget <= 0) return { kept: [], trimmed: history.length }
  let total = 0
  let keepFrom = history.length
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const item = history[index]
    if (!item) continue
    const cost = estimateTokens(item.content)
    if (total + cost > budget) break
    total += cost
    keepFrom = index
  }
  while (keepFrom < history.length) {
    const item = history[keepFrom]
    if (!item || item.role === 'user') break
    keepFrom += 1
  }
  const kept = history
    .slice(keepFrom)
    .filter(
      (item) => (item.role === 'user' || item.role === 'assistant') && item.content.length > 0,
    )
  return { kept, trimmed: history.length - kept.length }
}
