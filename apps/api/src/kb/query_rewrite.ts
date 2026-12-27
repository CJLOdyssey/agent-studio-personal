import type { ChatMessage } from '../models/provider_adapter.js'
import { OpenAICompatibleAdapter, ProviderAdapterError } from '../models/provider_adapter.js'
import type { KbEmbeddingService } from './kb_embedding.js'

/**
 * Query rewrite for knowledge-base retrieval (the "问题优化" tab).
 *
 * Safety boundary: only the user query, the KB-level conversation background and the latest turns
 * are sent upstream. Retrieved chunks are never included, and the rewritten text is never persisted
 * (no `kb_search_history`, no audit body). This matches FastGPT's query-extension input surface.
 */
export const QUERY_REWRITE_TIMEOUT_MS = 3_000
export const QUERY_REWRITE_MAX_CHARS = 512
export const QUERY_REWRITE_MAX_HISTORY_MESSAGES = 6

const REWRITE_SYSTEM_PROMPT = [
  '你是检索问题改写器。',
  '根据对话背景与最近几轮对话，把用户当前问题改写成一条可以独立理解的检索查询。',
  '规则：保留专有名词、编号、数量与时间；补全代词指向的对象；不回答问题、不解释；',
  '只输出改写后的查询本身，不要引号、不要换行、不要任何前缀。',
].join('')

export interface QueryRewriteHistoryItem {
  role: 'user' | 'assistant'
  content: string
}

export interface QueryRewriteRequest {
  userId: string
  modelId: string
  query: string
  background: string | null
  history?: ReadonlyArray<QueryRewriteHistoryItem>
}

export type QueryRewriteOutcome =
  | { rewritten: true; query: string; modelId: string }
  | { rewritten: false; query: string; errorCode: string | null }

/** Builds the rewrite messages. Background comes from `search_config.query_extension_prompt`. */
export function buildRewriteMessages(input: {
  query: string
  background: string | null
  history?: ReadonlyArray<QueryRewriteHistoryItem>
}): ChatMessage[] {
  const parts: string[] = []
  const background = input.background?.trim()
  if (background) parts.push(`对话背景：${background}`)
  const history = (input.history ?? []).slice(-QUERY_REWRITE_MAX_HISTORY_MESSAGES)
  if (history.length > 0) {
    const lines = history.map(
      (item) => `${item.role === 'user' ? '用户' : '助手'}：${item.content.trim()}`,
    )
    parts.push(`最近对话：\n${lines.join('\n')}`)
  }
  parts.push(`当前问题：${input.query.trim()}`)
  return [
    { role: 'system', content: REWRITE_SYSTEM_PROMPT },
    { role: 'user', content: parts.join('\n\n') },
  ]
}

/**
 * Normalises model output into a single-line query. Returns null when nothing usable remains, so
 * the caller falls back to the original query instead of searching for garbage.
 */
export function sanitizeRewrittenQuery(raw: string): string | null {
  let text = raw.replace(/```[\s\S]*?```/g, (block) => block.replace(/```\w*/g, ''))
  text = text.replace(/\r/g, '\n')
  text = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ')
  text = text.replace(/^(改写后|改写|检索查询|查询|query|Query|Q)\s*[:：]\s*/u, '')
  text = text.replace(/^["'“”‘’《》]+|["'“”‘’《》]+$/gu, '')
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length === 0) return null
  return Array.from(text).slice(0, QUERY_REWRITE_MAX_CHARS).join('')
}

function rewriteErrorCode(err: unknown): string {
  if (err instanceof ProviderAdapterError) return err.code
  const name = (err as { name?: unknown } | null)?.name
  if (name === 'AbortError' || name === 'TimeoutError') return 'REWRITE_TIMEOUT'
  const message = err instanceof Error ? err.message.toLowerCase() : ''
  if (message.includes('timeout') || message.includes('timed out')) return 'REWRITE_TIMEOUT'
  return 'REWRITE_FAILED'
}

/**
 * Runs one rewrite attempt. Any failure (timeout, 4xx/5xx, empty output) degrades to the original
 * query — retrieval must never fail because the optional rewrite step failed.
 */
export class QueryRewriteService {
  private readonly embedding: KbEmbeddingService
  private readonly adapter: OpenAICompatibleAdapter
  private readonly timeoutMs: number

  constructor(deps: {
    embedding: KbEmbeddingService
    adapter?: OpenAICompatibleAdapter
    timeoutMs?: number
  }) {
    this.embedding = deps.embedding
    this.adapter = deps.adapter ?? new OpenAICompatibleAdapter()
    this.timeoutMs = deps.timeoutMs ?? QUERY_REWRITE_TIMEOUT_MS
  }

  async rewrite(input: QueryRewriteRequest): Promise<QueryRewriteOutcome> {
    const original = input.query
    try {
      const chat = await this.embedding.loadChatConnection(input.userId, input.modelId)
      const { content } = await this.adapter.chatOnce(
        { baseUrl: chat.baseUrl, apiKey: chat.apiKey },
        {
          model_key: chat.modelKey,
          messages: buildRewriteMessages({
            query: input.query,
            background: input.background,
            history: input.history,
          }),
          max_tokens: 256,
          temperature: 0,
        },
        this.timeoutMs,
      )
      const sanitized = sanitizeRewrittenQuery(content)
      if (!sanitized) return { rewritten: false, query: original, errorCode: 'EMPTY_REWRITE' }
      return { rewritten: true, query: sanitized, modelId: input.modelId }
    } catch (err) {
      return { rewritten: false, query: original, errorCode: rewriteErrorCode(err) }
    }
  }
}
