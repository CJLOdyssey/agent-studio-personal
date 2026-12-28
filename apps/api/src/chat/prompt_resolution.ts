import { renderPromptTemplate } from '@agentstudio/contracts'

export const DEFAULT_ASSISTANT_PROMPT =
  '你是一名专业、可靠的 AI 助手。请使用清晰、准确的中文回答用户问题；不确定时请明确说明。'

export interface PromptTemplateResource {
  status: 'enabled' | 'disabled'
  content: string
}

export interface ResolveAgentPromptInput {
  promptId: string | null
  promptVersion: number | null
  /** Bound prompt resource; null when it was deleted or is not owned by the user. */
  resource: PromptTemplateResource | null
  /** Immutable version row content; null when the bound version is missing. */
  versionContent: string | null
  description: string | null
  systemPrompt: string
}

export type PromptResolutionSource =
  'prompt_version' | 'prompt_current' | 'system_prompt' | 'default'

export interface ResolvedAgentPrompt {
  text: string
  source: PromptResolutionSource
  versionMissing: boolean
}

/**
 * Resolves the effective agent prompt in a fixed fallback order:
 * bound version → bound current content → system_prompt → built-in default.
 */
export function resolveAgentPromptText(input: ResolveAgentPromptInput): ResolvedAgentPrompt {
  const fallback = (): ResolvedAgentPrompt => {
    const systemPrompt = input.systemPrompt.trim()
    if (systemPrompt.length > 0) {
      return { text: systemPrompt, source: 'system_prompt', versionMissing: false }
    }
    return { text: DEFAULT_ASSISTANT_PROMPT, source: 'default', versionMissing: false }
  }

  if (!input.promptId || !input.resource || input.resource.status !== 'enabled') {
    return fallback()
  }

  let templateContent: string
  let source: PromptResolutionSource
  let versionMissing = false
  if (input.promptVersion !== null && input.versionContent !== null) {
    templateContent = input.versionContent
    source = 'prompt_version'
  } else {
    templateContent = input.resource.content
    source = 'prompt_current'
    versionMissing = true
  }

  const description = input.description?.trim() ?? ''
  const rendered = renderPromptTemplate(templateContent, {
    description: description.length > 0 ? description : undefined,
  }).trim()
  if (rendered.length === 0) return fallback()

  return { text: rendered, source, versionMissing }
}
