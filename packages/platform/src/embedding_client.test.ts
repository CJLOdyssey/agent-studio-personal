import { describe, expect, it } from 'vitest'
import {
  EmbeddingClientError,
  requestEmbeddings,
  type EmbeddingTransport,
} from './embedding_client.js'
import { OutboundRequestError } from './outbound_url.js'

interface CapturedRequest {
  url: string
  headers: Record<string, string> | undefined
  body: string | undefined
}

function jsonResponse(
  status: number,
  payload: unknown,
  headers: Record<string, string> = {},
): { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer } {
  return {
    status,
    headers: { 'content-type': 'application/json', ...headers },
    body: Buffer.from(JSON.stringify(payload), 'utf8'),
  }
}

describe('requestEmbeddings', () => {
  it('posts an OpenAI-compatible embeddings request and reorders vectors by index', async () => {
    const captured: CapturedRequest[] = []
    const transport: EmbeddingTransport = async (url, options) => {
      captured.push({ url, headers: options.headers, body: options.body })
      return jsonResponse(200, {
        object: 'list',
        data: [
          { index: 1, embedding: [0, 1, 0] },
          { index: 0, embedding: [1, 0, 0] },
        ],
        usage: { prompt_tokens: 7, total_tokens: 7 },
      })
    }
    const result = await requestEmbeddings({
      baseUrl: 'https://api.example.com/v1/',
      apiKey: 'sk-test',
      modelKey: 'embed-model',
      input: ['first', 'second'],
      expectedDim: 3,
      transport,
    })
    expect(captured).toHaveLength(1)
    expect(captured[0]?.url).toBe('https://api.example.com/v1/embeddings')
    expect(captured[0]?.headers?.authorization).toBe('Bearer sk-test')
    expect(JSON.parse(captured[0]?.body ?? '{}')).toEqual({
      model: 'embed-model',
      input: ['first', 'second'],
    })
    expect(result).toEqual({
      vectors: [
        [1, 0, 0],
        [0, 1, 0],
      ],
      promptTokens: 7,
      usageEstimated: false,
    })
  })

  it('estimates usage when the provider omits usage', async () => {
    const transport: EmbeddingTransport = async () =>
      jsonResponse(200, { data: [{ index: 0, embedding: [0.5, 0.5] }] })
    const result = await requestEmbeddings({
      baseUrl: 'https://api.example.com',
      apiKey: 'sk-test',
      modelKey: 'embed-model',
      input: ['hello'],
      expectedDim: 2,
      transport,
    })
    expect(result.promptTokens).toBeNull()
    expect(result.usageEstimated).toBe(true)
  })

  it('maps auth/model/rate-limit/validation statuses to stable error codes', async () => {
    const cases: Array<[number, string, Record<string, string>?]> = [
      [401, 'AUTH_FAILED'],
      [403, 'AUTH_FAILED'],
      [404, 'MODEL_UNAVAILABLE'],
      [429, 'RATE_LIMITED', { 'retry-after': '12' }],
      [408, 'TIMEOUT'],
      [504, 'TIMEOUT'],
      [400, 'VALIDATION'],
      [422, 'VALIDATION'],
      [500, 'UNAVAILABLE'],
      [503, 'UNAVAILABLE'],
    ]
    for (const [status, code, headers] of cases) {
      const transport: EmbeddingTransport = async () =>
        jsonResponse(status, { error: { message: 'failed' } }, headers)
      try {
        await requestEmbeddings({
          baseUrl: 'https://api.example.com',
          apiKey: 'sk-test',
          modelKey: 'embed-model',
          input: ['text'],
          expectedDim: 2,
          transport,
        })
        throw new Error(`expected ${status} to fail`)
      } catch (err) {
        expect(err).toBeInstanceOf(EmbeddingClientError)
        const error = err as EmbeddingClientError
        expect(error.code).toBe(code)
        expect(error.options.status).toBe(status)
        if (status === 429) expect(error.options.retryAfterSeconds).toBe(12)
      }
    }
  })

  it('rejects invalid vectors: wrong count, wrong dimension, non-finite, all-zero and duplicate index', async () => {
    const payloads = [
      { data: [{ index: 0, embedding: [1, 0, 0] }] },
      {
        data: [
          { index: 0, embedding: [1, 0] },
          { index: 1, embedding: [0, 1, 0] },
        ],
      },
      {
        data: [
          { index: 0, embedding: [1, 0, 'x'] },
          { index: 1, embedding: [0, 1, 0] },
        ],
      },
      {
        data: [
          { index: 0, embedding: [0, 0, 0] },
          { index: 1, embedding: [0, 1, 0] },
        ],
      },
      {
        data: [
          { index: 0, embedding: [1, 0, 0] },
          { index: 0, embedding: [0, 1, 0] },
        ],
      },
      {
        data: [
          { index: 0, embedding: [1, 0, 0] },
          { index: 5, embedding: [0, 1, 0] },
        ],
      },
    ]
    for (const payload of payloads) {
      const transport: EmbeddingTransport = async () => jsonResponse(200, payload)
      await expect(
        requestEmbeddings({
          baseUrl: 'https://api.example.com',
          apiKey: 'sk-test',
          modelKey: 'embed-model',
          input: ['a', 'b'],
          expectedDim: 3,
          transport,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    }
  })

  it('maps outbound timeout and network errors', async () => {
    const timeoutTransport: EmbeddingTransport = async () => {
      throw new OutboundRequestError('TIMEOUT', 'timeout')
    }
    await expect(
      requestEmbeddings({
        baseUrl: 'https://api.example.com',
        apiKey: 'sk-test',
        modelKey: 'embed-model',
        input: ['a'],
        expectedDim: 2,
        transport: timeoutTransport,
      }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' })
    const networkTransport: EmbeddingTransport = async () => {
      throw new OutboundRequestError('NETWORK', 'network down')
    }
    await expect(
      requestEmbeddings({
        baseUrl: 'https://api.example.com',
        apiKey: 'sk-test',
        modelKey: 'embed-model',
        input: ['a'],
        expectedDim: 2,
        transport: networkTransport,
      }),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE' })
  })
})
