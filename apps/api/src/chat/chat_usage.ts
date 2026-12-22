import { estimateTokens } from './token_estimate.js'

export interface ProviderUsage {
  input_tokens: number
  output_tokens: number
}

export interface ResolvedChatUsage extends ProviderUsage {
  usage_estimated: boolean
}

/**
 * Uses the provider's reported usage when present (including exact zeros); otherwise falls back
 * to the D11 token estimate and marks the usage row as estimated.
 */
export function resolveChatUsage(
  providerUsage: ProviderUsage | null,
  promptText: string,
  outputText: string,
): ResolvedChatUsage {
  if (providerUsage) {
    return {
      input_tokens: providerUsage.input_tokens,
      output_tokens: providerUsage.output_tokens,
      usage_estimated: false,
    }
  }
  return {
    input_tokens: estimateTokens(promptText),
    output_tokens: estimateTokens(outputText),
    usage_estimated: true,
  }
}
