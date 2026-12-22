import { ChatSseWriter, type SseSink } from './sse.js'

export interface PreparedReplay {
  conversationId: string
  messageId: string
  modelName: string
  agentId: string | null
  content: string
  outcome: 'completed' | 'failed' | 'stopped'
  finishReason: string
  inputTokens: number
  outputTokens: number
  usageEstimated: boolean
  errorCode: string | null
  errorMessage: string | null
  retryable: boolean
  durationMs: number
  citations?: unknown[]
  runSteps?: unknown[]
}

const REPLAY_DELTA_CHARS = 200

/** Replays a finalized assistant message over SSE with the same contract as a live stream. */
export function streamChatReplay(replay: PreparedReplay, sink: SseSink, requestId: string): void {
  const writer = new ChatSseWriter(sink)
  try {
    writer.write('meta', {
      conversation_id: replay.conversationId,
      message_id: replay.messageId,
      model: replay.modelName,
      agent_id: replay.agentId,
    })
    for (const step of replay.runSteps ?? []) {
      if (step && typeof step === 'object' && !Array.isArray(step)) {
        writer.write('run_step', { ...(step as Record<string, unknown>) })
      }
    }
    if (replay.content.length > 0) {
      const chars = Array.from(replay.content)
      for (let offset = 0; offset < chars.length; offset += REPLAY_DELTA_CHARS) {
        writer.write('delta', { text: chars.slice(offset, offset + REPLAY_DELTA_CHARS).join('') })
      }
    }
    if (replay.outcome === 'failed') {
      writer.write('error', {
        code: replay.errorCode ?? 'PROVIDER_UNAVAILABLE',
        message: replay.errorMessage ?? '供应商服务暂不可用，请稍后重试',
        retryable: replay.retryable,
        request_id: requestId,
      })
    } else {
      if (replay.citations !== undefined) {
        writer.write('citations', { items: replay.citations })
      }
      writer.write('usage', {
        input_tokens: replay.inputTokens,
        output_tokens: replay.outputTokens,
        usage_estimated: replay.usageEstimated,
        cost_estimate: 0,
      })
      writer.write('done', {
        message_id: replay.messageId,
        finish_reason: replay.finishReason,
        duration_ms: replay.durationMs,
      })
    }
  } finally {
    sink.end()
  }
}
