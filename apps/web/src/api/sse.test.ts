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

  it('handles CRLF split across chunks and resets an empty event name to message', () => {
    const frames: SseFrame[] = []
    const parser = new SseParser((frame) => frames.push(frame))
    parser.push('event: meta\r')
    parser.push('\ndata: {"seq":1}\r')
    parser.push('\n\r')
    parser.push('\nevent:\r\ndata: line\r\ndata: two\r\n\r\n')
    parser.flush()
    expect(frames).toEqual([
      { event: 'meta', data: '{"seq":1}' },
      { event: 'message', data: 'line\ntwo' },
    ])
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

  it('decodes multi-byte UTF-8 split across network chunks and ignores malformed frames', async () => {
    const encoder = new TextEncoder()
    const prefix = 'event: meta\ndata: {"seq":1}\n\nevent: delta\ndata: {"seq":2,"text":"'
    const suffix = '"}\n\nevent: delta\ndata: not-json\n\nevent: done\ndata: {"seq":3}\n\n'
    const bytes = encoder.encode(`${prefix}你好${suffix}`)
    const split = encoder.encode(prefix).length + 1
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, split))
        controller.enqueue(bytes.slice(split, split + 1))
        controller.enqueue(bytes.slice(split + 1))
        controller.close()
      },
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    )
    const events: ChatSseEvent[] = []
    await streamChatRequest({
      path: '/v1/chat/stream',
      body: { content: 'utf8' },
      idempotencyKey: 'idem-test-utf8',
      onEvent: (event) => events.push(event),
    })
    expect(events.map((event) => event.event)).toEqual(['meta', 'delta', 'done'])
    expect(events[1]?.data.text).toBe('你好')
  })

  it('requires a terminal done/error event and treats premature clean EOF as a network interruption', async () => {
    const encoder = new TextEncoder()
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    fetchSpy.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'event: meta\ndata: {"seq":1}\n\nevent: delta\ndata: {"seq":2,"text":"半句"}\n\n',
              ),
            )
            controller.close()
          },
        }),
        { status: 200 },
      ),
    )
    const interruptedEvents: ChatSseEvent[] = []
    await expect(
      streamChatRequest({
        path: '/v1/chat/stream',
        body: { content: 'eof' },
        idempotencyKey: 'idem-test-eof',
        onEvent: (event) => interruptedEvents.push(event),
      }),
    ).rejects.toMatchObject({
      name: 'ChatStreamError',
      chatError: { status: 0, code: 'NETWORK_ERROR', message: '连接中断，请检查网络后重试' },
    })
    expect(interruptedEvents.map((event) => event.event)).toEqual(['meta', 'delta'])

    fetchSpy.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'event: meta\ndata: {"seq":1}\n\nevent: error\ndata: {"seq":2,"code":"PROVIDER_TIMEOUT","message":"超时","retryable":true,"request_id":"r1"}\n\n',
              ),
            )
            controller.close()
          },
        }),
        { status: 200 },
      ),
    )
    const errorEvents: ChatSseEvent[] = []
    await expect(
      streamChatRequest({
        path: '/v1/chat/stream',
        body: { content: 'error-terminal' },
        idempotencyKey: 'idem-test-error-event',
        onEvent: (event) => errorEvents.push(event),
      }),
    ).resolves.toBeUndefined()
    expect(errorEvents.map((event) => event.event)).toEqual(['meta', 'error'])
  })

  it('maps mid-stream read failures and aborts without masking AbortError', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new Error('socket reset'))
          },
        }),
        { status: 200 },
      ),
    )
    await expect(
      streamChatRequest({
        path: '/v1/chat/stream',
        body: { content: 'reset' },
        idempotencyKey: 'idem-test-reset',
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({
      name: 'ChatStreamError',
      chatError: { status: 0, code: 'NETWORK_ERROR', message: '连接中断，请检查网络后重试' },
    })

    const abortError = new DOMException('aborted', 'AbortError')
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(abortError)
          },
        }),
        { status: 200 },
      ),
    )
    await expect(
      streamChatRequest({
        path: '/v1/chat/stream',
        body: { content: 'abort' },
        idempotencyKey: 'idem-test-abort',
        onEvent: () => undefined,
      }),
    ).rejects.toBe(abortError)
  })

  it('falls back to Retry-After header or HTTP_ERROR for non-JSON errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('upstream unavailable', { status: 429, headers: { 'Retry-After': '7' } }),
    )
    await expect(
      streamChatRequest({
        path: '/v1/chat/stream',
        body: { content: 'plain-error' },
        idempotencyKey: 'idem-test-plain-error',
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({
      name: 'ChatStreamError',
      chatError: {
        status: 429,
        code: 'HTTP_ERROR',
        message: '请求失败，请稍后重试',
        retryAfterSeconds: 7,
      },
    })

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: 'RATE_LIMITED',
            message: '操作太频繁，请稍后再试。',
            details: { retry_after: 42 },
            request_id: 'req-header-wins',
          },
        }),
        { status: 429, headers: { 'content-type': 'application/json', 'Retry-After': '5' } },
      ),
    )
    await expect(
      streamChatRequest({
        path: '/v1/chat/stream',
        body: { content: 'header-precedence' },
        idempotencyKey: 'idem-test-header-wins',
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({
      chatError: { retryAfterSeconds: 5, requestId: 'req-header-wins' },
    })
  })
})
