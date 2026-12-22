import { afterEach, describe, expect, it, vi } from 'vitest'

const authMocks = vi.hoisted(() => ({
  getAccessToken: vi.fn(),
  refreshAccessToken: vi.fn(),
}))

vi.mock('../auth_store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth_store')>()
  return {
    ...actual,
    getAccessToken: authMocks.getAccessToken,
    refreshAccessToken: authMocks.refreshAccessToken,
  }
})

import { ChatStreamError, streamChatRequest, type ChatSseEvent } from './chat_stream'

function sseOkBody(): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode('event: meta\ndata: {"seq":1}\n\nevent: done\ndata: {"seq":2}\n\n'),
      )
      controller.close()
    },
  })
}

describe('streamChatRequest access-token refresh', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    authMocks.getAccessToken.mockReset()
    authMocks.refreshAccessToken.mockReset()
  })

  it('refreshes once on 401 and retries with the new access token', async () => {
    authMocks.getAccessToken.mockReturnValueOnce('expired-token').mockReturnValueOnce('fresh-token')
    authMocks.refreshAccessToken.mockResolvedValue(true)
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: 'UNAUTHENTICATED', message: '未登录或令牌过期', request_id: 'req-401' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(sseOkBody(), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      )

    const events: ChatSseEvent[] = []
    await streamChatRequest({
      path: '/v1/chat/stream',
      body: { content: 'refresh-me' },
      idempotencyKey: 'idem-refresh-1',
      onEvent: (event) => events.push(event),
    })

    expect(authMocks.refreshAccessToken).toHaveBeenCalledTimes(1)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    const firstHeaders = fetchSpy.mock.calls[0]?.[1]?.headers as Record<string, string>
    const secondHeaders = fetchSpy.mock.calls[1]?.[1]?.headers as Record<string, string>
    expect(firstHeaders.Authorization).toBe('Bearer expired-token')
    expect(secondHeaders.Authorization).toBe('Bearer fresh-token')
    expect(events.map((event) => event.event)).toEqual(['meta', 'done'])
  })

  it('surfaces the original 401 envelope when refresh fails without making a second request', async () => {
    authMocks.getAccessToken.mockReturnValue('expired-token')
    authMocks.refreshAccessToken.mockResolvedValue(false)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'UNAUTHENTICATED',
            message: '未登录或令牌过期',
            request_id: 'req-401-fail',
          },
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    )

    await expect(
      streamChatRequest({
        path: '/v1/chat/stream',
        body: { content: 'no-refresh' },
        idempotencyKey: 'idem-refresh-2',
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({
      name: 'ChatStreamError',
      chatError: {
        status: 401,
        code: 'UNAUTHENTICATED',
        message: '未登录或令牌过期',
        requestId: 'req-401-fail',
      },
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    await expect(
      streamChatRequest({
        path: '/v1/chat/stream',
        body: { content: 'no-refresh-again' },
        idempotencyKey: 'idem-refresh-3',
        onEvent: () => undefined,
      }),
    ).rejects.toBeInstanceOf(ChatStreamError)
  })
})
