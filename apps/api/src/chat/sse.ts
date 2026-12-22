import type { ServerResponse } from 'node:http'

export interface SseEvent {
  event: string
  data: Record<string, unknown>
}

export interface SseSink {
  write(event: SseEvent): void
  writeComment(comment: string): void
  isOpen(): boolean
  end(): void
  onClose(listener: () => void): void
}

export const SSE_HEADERS: Readonly<Record<string, string>> = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  'X-Accel-Buffering': 'no',
  Connection: 'keep-alive',
}

/**
 * Raw SSE writer for Fastify/Node responses. It never buffers events, sends `: ping` comments
 * every heartbeatMs, and reports premature client disconnects so the upstream call can be aborted.
 */
export class RawSseSink implements SseSink {
  private readonly raw: ServerResponse
  private readonly listeners: Array<() => void> = []
  private closed = false
  private ended = false
  private heartbeat: NodeJS.Timeout | undefined

  constructor(raw: ServerResponse, heartbeatMs = 15_000) {
    this.raw = raw
    raw.writeHead(200, SSE_HEADERS)
    raw.flushHeaders?.()
    this.heartbeat = setInterval(
      () => {
        if (this.isOpen()) this.writeComment('ping')
      },
      Math.max(10, heartbeatMs),
    )
    this.heartbeat.unref?.()
    raw.on('close', () => {
      if (this.ended) return
      this.markClosed()
    })
    raw.on('error', () => {
      if (this.ended) return
      this.markClosed()
    })
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) {
      clearInterval(this.heartbeat)
      this.heartbeat = undefined
    }
  }

  private markClosed(): void {
    if (this.closed) return
    this.closed = true
    this.stopHeartbeat()
    for (const listener of this.listeners.splice(0)) listener()
  }

  isOpen(): boolean {
    return !this.closed && !this.ended && !this.raw.writableEnded && !this.raw.destroyed
  }

  write(event: SseEvent): void {
    if (!this.isOpen()) return
    try {
      this.raw.write(`event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`)
    } catch {
      this.markClosed()
    }
  }

  writeComment(comment: string): void {
    if (!this.isOpen()) return
    try {
      this.raw.write(`: ${comment}\n\n`)
    } catch {
      this.markClosed()
    }
  }

  onClose(listener: () => void): void {
    if (this.closed && !this.ended) {
      listener()
      return
    }
    this.listeners.push(listener)
  }

  end(): void {
    if (this.ended) return
    this.ended = true
    this.stopHeartbeat()
    if (!this.raw.writableEnded && !this.raw.destroyed) {
      this.raw.end()
    }
  }
}

/**
 * Enforces the chat SSE envelope contract: every event carries a per-stream `seq` starting at 1,
 * monotonically increasing even after the sink closes (callers may still use it for local bookkeeping).
 */
export class ChatSseWriter {
  private sequence = 0

  constructor(private readonly sink: SseSink) {}

  write(event: string, data: Record<string, unknown>): void {
    this.sequence += 1
    if (!this.sink.isOpen()) return
    this.sink.write({ event, data: { ...data, seq: this.sequence } })
  }
}
