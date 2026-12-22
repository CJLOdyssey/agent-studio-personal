import { afterEach, describe, expect, it, vi } from 'vitest'
import { SseParser, type SseFrame } from './sse'
import { ChatStreamError, streamChatRequest, type ChatSseEvent } from './chat_stream'

describe('SseParser', () => {
  it('parses split frames, CRLF, multiline data, comments and multiple frames per chunk', () => {
    const frames: SseFrame[] = []
    const parser = new SseParser((frame) => frames.push(frame))
    parser.push(': ping\n\nevent: meta\r\ndata: {"seq":1}\r\n\r\nevent: delta\ndata: {"seq":2,')
    parser.push('"text":"你"}\n\ndata: line1\ndata: line2\n\n')
    parser.flush()
    expect(frames).toEqual([
      { event: 'meta', data: '{"seq":1}' },
      { event: 'delta', data: '{"seq":2,"text":"你"}' },
      { event: 'message', data: 'line1\nline2' },
    ])
  })

  it('flushes a trailing frame without a final blank line', () => {
    const frames: SseFrame[] = []
    const parser = new SseParser((frame) => frames.push(frame))
    parser.push('event: done\ndata: {"seq":3}')
    parser.flush()
    expect(frames).toHaveLength(1)
    expect(frames[0]?.event).toBe('done')
  })
})

describe('streamChatRequest', () => {
  afterEach(() => vi.restoreAllMocks())

  it('delivers ordered events once and ignores duplicate sequence numbers', async () => {
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'event: meta\ndata: {"seq":1,"conversation_id":"c1","message_id":"m1"}\n\n',
          ),
        )
        controller.enqueue(
          encoder.encode(
            'event: delta\ndata: {"seq":2,"text":"你"}\n\nevent: delta\ndata: {"seq":2,"text":"你"}\n\nevent: delta\ndata: {"seq":3,"text":"好"}\n\n',
          ),
        )
        controller.enqueue(
          encoder.encode('event: done\ndata: {"seq":4,"finish_reason":"stop"}\n\n'),
        )
        controller.close()
      },
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    )
    const events: ChatSseEvent[] = []
    await streamChatRequest({
      path: '/v1/chat/stream',
      body: { content: 'hi' },
      idempotencyKey: 'idem-test-1',
      onEvent: (event) => events.push(event),
    })
    expect(events.map((event) => event.event)).toEqual(['meta', 'delta', 'delta', 'done'])
    expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4])
    expect(
      events
        .filter((event) => event.event === 'delta')
        .map((event) => event.data.text)
        .join(''),
    ).toBe('你好')
  })

  it('maps non-2xx responses into ChatStreamError with code and retry-after', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'RATE_LIMITED',
            message: '操作太频繁，请稍后再试。',
            details: { retry_after: 42 },
            request_id: 'req-1',
          },
        }),
        { status: 429, headers: { 'content-type': 'application/json' } },
      ),
    )
    await expect(
      streamChatRequest({
        path: '/v1/chat/stream',
        body: { content: 'hi' },
        idempotencyKey: 'idem-test-2',
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({
      name: 'ChatStreamError',
      chatError: { status: 429, code: 'RATE_LIMITED', retryAfterSeconds: 42, requestId: 'req-1' },
    })
    await expect(
      streamChatRequest({
        path: '/v1/chat/stream',
        body: { content: 'hi' },
        idempotencyKey: 'idem-test-3',
        onEvent: () => undefined,
      }),
    ).rejects.toBeInstanceOf(ChatStreamError)
  })

  it('omits Content-Type and body for body-less retry requests', async () => {
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode('event: meta\ndata: {"seq":1}\n\nevent: done\ndata: {"seq":2}\n\n'),
        )
        controller.close()
      },
    })
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      )
    await streamChatRequest({
      path: '/v1/conversations/c1/messages/m1/retry',
      idempotencyKey: 'idem-test-4',
      onEvent: () => undefined,
    })
    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit
    const headers = init.headers as Record<string, string>
    expect(headers['Content-Type']).toBeUndefined()
    expect(init.body).toBeUndefined()
  })
})
