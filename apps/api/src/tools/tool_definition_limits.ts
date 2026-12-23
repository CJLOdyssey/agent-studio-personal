import { estimateTokens } from '@agentstudio/platform'
import { AppError } from '../errors.js'

export const TOOL_DEFINITION_MAX_COUNT = 64
export const TOOL_DEFINITION_MAX_BYTES = 32 * 1024
export const TOOL_DEFINITION_MAX_TOKENS = 8000

export interface ExposedDefinitionLike {
  name: string
  description: string
  method?: string | null
  path?: string | null
  risk_level: string
  parameters_schema: Record<string, unknown>
}

export interface ToolDefinitionUsage {
  count: number
  bytes: number
  tokens: number
}

export function measureToolDefinitions(definitions: readonly unknown[]): ToolDefinitionUsage {
  const serialized = JSON.stringify(definitions)
  return {
    count: definitions.length,
    bytes: Buffer.byteLength(serialized, 'utf8'),
    tokens: estimateTokens(serialized),
  }
}

/**
 * Enforces the per-run exposure budget shared by tool resources, MCP tools and agent bindings.
 */
export function assertToolDefinitionLimits(definitions: readonly unknown[]): ToolDefinitionUsage {
  const usage = measureToolDefinitions(definitions)
  if (
    usage.count > TOOL_DEFINITION_MAX_COUNT ||
    usage.bytes > TOOL_DEFINITION_MAX_BYTES ||
    usage.tokens > TOOL_DEFINITION_MAX_TOKENS
  ) {
    throw new AppError(
      400,
      'TOOL_DEFINITION_LIMIT_EXCEEDED',
      '绑定的工具过多或定义过长，请减少绑定工具或精简工具描述。',
      {
        tool_count: usage.count,
        max_tools: TOOL_DEFINITION_MAX_COUNT,
        definition_bytes: usage.bytes,
        max_bytes: TOOL_DEFINITION_MAX_BYTES,
        estimated_tokens: usage.tokens,
        max_tokens: TOOL_DEFINITION_MAX_TOKENS,
      },
    )
  }
  return usage
}
