export interface ActiveChatStream {
  messageId: string
  conversationId: string
  userId: string
  abort: AbortController
  stopRequested: boolean
  clientClosed: boolean
  finished: boolean
}

/**
 * In-process registry of active SSE streams. It lets POST /conversations/{id}/stop abort the
 * upstream request immediately and lets conversation deletion release related upstream calls.
 */
export class ChatStreamRegistry {
  private readonly streams = new Map<string, ActiveChatStream>()

  register(input: { messageId: string; conversationId: string; userId: string }): ActiveChatStream {
    const existing = this.streams.get(input.messageId)
    if (existing && !existing.finished) return existing
    const stream: ActiveChatStream = {
      ...input,
      abort: new AbortController(),
      stopRequested: false,
      clientClosed: false,
      finished: false,
    }
    this.streams.set(input.messageId, stream)
    return stream
  }

  get(messageId: string): ActiveChatStream | undefined {
    const stream = this.streams.get(messageId)
    return stream && !stream.finished ? stream : undefined
  }

  requestStop(messageId: string): boolean {
    const stream = this.get(messageId)
    if (!stream) return false
    stream.stopRequested = true
    stream.abort.abort()
    return true
  }

  abortConversation(conversationId: string, userId: string): void {
    for (const stream of this.streams.values()) {
      if (
        !stream.finished &&
        stream.conversationId === conversationId &&
        stream.userId === userId
      ) {
        stream.stopRequested = true
        stream.abort.abort()
      }
    }
  }

  release(stream: ActiveChatStream): void {
    stream.finished = true
    if (this.streams.get(stream.messageId) === stream) {
      this.streams.delete(stream.messageId)
    }
  }
}
