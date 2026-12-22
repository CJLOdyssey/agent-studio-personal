import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatSseWriter, RawSseSink, SSE_HEADERS, type SseEvent, type SseSink } from './sse.js'

class FakeRawResponse extends EventEmitter {
  status: number | undefined
  headers: Record<string, string> | undefined
  chunks: string[] = []
  writableEnded = false
  destroyed = false
  endCalls = 0
  writeError: Error | null = null

  writeHead(status: number, headers: Record<string, string>): this {
    this.status = status
    this.headers = headers
    return this
  }

  flushHeaders(): void {}

  write(chunk: string): boolean {
    if (this.writeError) throw this.writeError
    this.chunks.push(chunk)
    return true
  }

  end(): void {
    this.endCalls += 1
    this.writableEnded = true
  }
}

function makeSink(heartbeatMs = 15_000): { raw: FakeRawResponse; sink: RawSseSink } {
  const raw = new FakeRawResponse()
  const sink = new RawSseSink(raw as unknown as ServerResponse, heartbeatMs)
  return { raw, sink }
}

describe('RawSseSink', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('writes SSE headers and exact event/comment framing without buffering', () => {
    const { raw, sink } = makeSink()
    expect(raw.status).toBe(200)
    expect(raw.headers).toEqual(SSE_HEADERS)
    expect(sink.isOpen()).toBe(true)

    sink.write({ event: 'meta', data: { seq: 1, model: 'demo' } })
    sink.writeComment('ping')
    expect(raw.chunks).toEqual(['event: meta\ndata: {"seq":1,"model":"demo"}\n\n', ': ping\n\n'])

    sink.end()
    sink.end()
    expect(raw.endCalls).toBe(1)
    expect(sink.isOpen()).toBe(false)
    sink.write({ event: 'delta', data: { seq: 2, text: 'late' } })
    expect(raw.chunks).toHaveLength(2)
  })

  it('sends heartbeat comments and stops them on normal end without firing close listeners', () => {
    vi.useFakeTimers()
    const { raw, sink } = makeSink(15_000)
    const onClose = vi.fn()
    sink.onClose(onClose)

    vi.advanceTimersByTime(14_999)
    expect(raw.chunks).toEqual([])
    vi.advanceTimersByTime(1)
    expect(raw.chunks).toEqual([': ping\n\n'])
    vi.advanceTimersByTime(15_000)
    expect(raw.chunks).toEqual([': ping\n\n', ': ping\n\n'])

    sink.end()
    vi.advanceTimersByTime(60_000)
    raw.emit('close')
    expect(raw.chunks).toHaveLength(2)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('reports a premature client disconnect once and suppresses later writes', () => {
    const { raw, sink } = makeSink()
    const onClose = vi.fn()
    sink.onClose(onClose)

    raw.emit('close')
    raw.emit('close')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(sink.isOpen()).toBe(false)

    sink.write({ event: 'delta', data: { text: 'after-close' } })
    expect(raw.chunks).toEqual([])

    const lateListener = vi.fn()
    sink.onClose(lateListener)
    expect(lateListener).toHaveBeenCalledTimes(1)
  })

  it('treats response write failures as a closed stream for both events and comments', () => {
    const eventFailure = makeSink()
    const onEventClose = vi.fn()
    eventFailure.sink.onClose(onEventClose)
    eventFailure.raw.writeError = new Error('socket write failed')
    eventFailure.sink.write({ event: 'delta', data: { text: 'x' } })
    expect(onEventClose).toHaveBeenCalledTimes(1)
    expect(eventFailure.sink.isOpen()).toBe(false)

    const commentFailure = makeSink()
    const onCommentClose = vi.fn()
    commentFailure.sink.onClose(onCommentClose)
    commentFailure.raw.writeError = new Error('heartbeat write failed')
    commentFailure.sink.writeComment('ping')
    expect(onCommentClose).toHaveBeenCalledTimes(1)
    expect(commentFailure.sink.isOpen()).toBe(false)
  })

  it('treats an error event on the response as a disconnect', () => {
    const { raw, sink } = makeSink()
    const onClose = vi.fn()
    sink.onClose(onClose)

    raw.emit('error', new Error('EPIPE'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(sink.isOpen()).toBe(false)
  })
})

class CaptureSink implements SseSink {
  events: SseEvent[] = []
  open = true
  ended = 0

  write(event: SseEvent): void {
    this.events.push(event)
  }

  writeComment(): void {}

  isOpen(): boolean {
    return this.open
  }

  end(): void {
    this.ended += 1
  }

  onClose(): void {}
}

describe('ChatSseWriter', () => {
  it('assigns a monotonic seq starting at 1 and cannot be overridden by payload data', () => {
    const sink = new CaptureSink()
    const writer = new ChatSseWriter(sink)
    writer.write('meta', { seq: 999, conversation_id: 'c1' })
    writer.write('delta', { text: 'hi' })
    expect(sink.events).toEqual([
      { event: 'meta', data: { conversation_id: 'c1', seq: 1 } },
      { event: 'delta', data: { text: 'hi', seq: 2 } },
    ])
  })

  it('keeps incrementing seq locally while suppressing writes after the sink closes', () => {
    const sink = new CaptureSink()
    const writer = new ChatSseWriter(sink)
    writer.write('meta', { conversation_id: 'c1' })
    sink.open = false
    writer.write('delta', { text: 'dropped' })
    sink.open = true
    writer.write('done', { finish_reason: 'stop' })
    expect(sink.events.map((event) => event.data.seq)).toEqual([1, 3])
  })
})
