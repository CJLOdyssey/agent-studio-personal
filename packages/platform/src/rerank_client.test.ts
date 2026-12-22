import { describe, expect, it, vi } from 'vitest'
import { OutboundRequestError, type SafeHttpResponse } from './outbound_url.js'
import {
  normalizeRerankScores,
  RerankClientError,
  requestRerank,
  type RerankTransport,
} from './rerank_client.js'

function response(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): SafeHttpResponse {
  return {
    status,
    headers,
    body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8'),
  }
}

function transportReturning(value: SafeHttpResponse): RerankTransport {
  return vi.fn(async () => value)
}

async function expectRerankError(
  promise: Promise<unknown>,
  code: string,
): Promise<RerankClientError> {
  try {
    await promise
  } catch (err) {
    expect(err).toBeInstanceOf(RerankClientError)
    expect((err as RerankClientError).code).toBe(code)
    return err as RerankClientError
  }
  throw new Error(`expected RerankClientError ${code}`)
}

describe('rerank score normalization', () => {
  it('preserves scores already in the unit interval', () => {
    expect(normalizeRerankScores([0, 0.25, 1])).toEqual([0, 0.25, 1])
    expect(normalizeRerankScores([])).toEqual([])
  })

  it('maps raw logits monotonically into zero to one', () => {
    const [low, mid, high] = normalizeRerankScores([-2, 0, 2])
    expect(low).toBeGreaterThan(0)
    expect(low).toBeLessThan(mid!)
    expect(mid).toBeCloseTo(0.5, 12)
    expect(high).toBeGreaterThan(mid!)
    expect(high).toBeLessThan(1)
    const mixed = normalizeRerankScores([-2, 0.1])
    expect(mixed[0]!).toBeLessThan(mixed[1]!)
    expect(normalizeRerankScores([Number.NaN, Number.POSITIVE_INFINITY])).toEqual([0, 0])
  })
})

describe('requestRerank', () => {
  it('posts model, query, documents and top_n then parses scores and usage', async () => {
    const transport = transportReturning(
      response(200, {
        results: [
          { index: 1, relevance_score: 0.92 },
          { index: 0, relevance_score: 0.31 },
        ],
        usage: { prompt_tokens: 128 },
      }),
    )
    const result = await requestRerank({
      baseUrl: 'https://rerank.example.test/v1/',
      apiKey: 'secret-key',
      modelKey: 'bge-reranker',
      query: 'refund policy',
      documents: ['doc zero', 'doc one'],
      topN: 2,
      transport,
    })
    expect(result).toEqual({
      results: [
        { index: 1, score: 0.92 },
        { index: 0, score: 0.31 },
      ],
      promptTokens: 128,
      usageEstimated: false,
    })
    expect(transport).toHaveBeenCalledTimes(1)
    const [url, options] = (transport as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect(url).toBe('https://rerank.example.test/v1/rerank')
    expect(options.method).toBe('POST')
    expect(options.headers.authorization).toBe('Bearer secret-key')
    expect(JSON.parse(options.body)).toEqual({
      model: 'bge-reranker',
      query: 'refund policy',
      documents: ['doc zero', 'doc one'],
      top_n: 2,
    })
  })

  it('accepts data and nested output.results payloads with estimated usage', async () => {
    for (const payload of [
      { data: [{ index: 0, score: 3 }] },
      { output: { results: [{ index: 0, score: 3 }] } },
    ]) {
      const result = await requestRerank({
        baseUrl: 'https://rerank.example.test',
        apiKey: 'k',
        modelKey: 'm',
        query: 'q',
        documents: ['d'],
        transport: transportReturning(response(200, payload)),
      })
      expect(result.usageEstimated).toBe(true)
      expect(result.promptTokens).toBeNull()
      expect(result.results[0]!.index).toBe(0)
      expect(result.results[0]!.score).toBeGreaterThan(0.9)
    }
  })

  it('validates query, documents and top_n before calling the provider', async () => {
    const base = {
      baseUrl: 'https://rerank.example.test',
      apiKey: 'k',
      modelKey: 'm',
      query: 'q',
      documents: ['d'],
    }
    await expectRerankError(requestRerank({ ...base, query: '  ' }), 'VALIDATION')
    await expectRerankError(requestRerank({ ...base, documents: [] }), 'VALIDATION')
    await expectRerankError(requestRerank({ ...base, topN: 2 }), 'VALIDATION')
    await expectRerankError(requestRerank({ ...base, topN: 0 }), 'VALIDATION')
  })

  it('maps provider HTTP failures and retry-after headers', async () => {
    const base = {
      baseUrl: 'https://rerank.example.test',
      apiKey: 'k',
      modelKey: 'm',
      query: 'q',
      documents: ['d'],
    }
    await expectRerankError(
      requestRerank({ ...base, transport: transportReturning(response(401, { error: 'x' })) }),
      'AUTH_FAILED',
    )
    await expectRerankError(
      requestRerank({ ...base, transport: transportReturning(response(404, { error: 'x' })) }),
      'MODEL_UNAVAILABLE',
    )
    const limited = await expectRerankError(
      requestRerank({
        ...base,
        transport: transportReturning(response(429, { error: 'x' }, { 'retry-after': '12' })),
      }),
      'RATE_LIMITED',
    )
    expect(limited.options.retryAfterSeconds).toBe(12)
    await expectRerankError(
      requestRerank({ ...base, transport: transportReturning(response(504, { error: 'x' })) }),
      'TIMEOUT',
    )
    await expectRerankError(
      requestRerank({ ...base, transport: transportReturning(response(400, { error: 'x' })) }),
      'VALIDATION',
    )
    await expectRerankError(
      requestRerank({ ...base, transport: transportReturning(response(502, { error: 'x' })) }),
      'UNAVAILABLE',
    )
  })

  it('maps transport timeouts and unavailability to client error codes', async () => {
    const base = {
      baseUrl: 'https://rerank.example.test',
      apiKey: 'k',
      modelKey: 'm',
      query: 'q',
      documents: ['d'],
    }
    await expectRerankError(
      requestRerank({
        ...base,
        transport: async () => {
          throw new OutboundRequestError('TIMEOUT', 'timed out')
        },
      }),
      'TIMEOUT',
    )
    await expectRerankError(
      requestRerank({
        ...base,
        transport: async () => {
          throw new OutboundRequestError('NETWORK', 'dns')
        },
      }),
      'UNAVAILABLE',
    )
  })

  it('rejects malformed or untrustworthy provider responses', async () => {
    const base = {
      baseUrl: 'https://rerank.example.test',
      apiKey: 'k',
      modelKey: 'm',
      query: 'q',
      documents: ['a', 'b'],
    }
    const payloads = [
      'not json',
      { results: [] },
      { results: [{ index: 2, score: 0.5 }] },
      {
        results: [
          { index: 0, score: 0.5 },
          { index: 0, score: 0.4 },
        ],
      },
      { results: [{ index: 0, score: 'high' }] },
      { results: [{ index: 0.5, score: 0.5 }] },
      {
        results: [
          { index: 0, score: 0.5 },
          { index: 1, score: 0.4 },
          { index: 0, score: 0.3 },
        ],
      },
    ]
    for (const payload of payloads) {
      await expectRerankError(
        requestRerank({ ...base, transport: transportReturning(response(200, payload)) }),
        'INVALID_RESPONSE',
      )
    }
  })
})
