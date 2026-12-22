import { describe, expect, it } from 'vitest'
import type { EmbeddingTransport } from '@agentstudio/platform'
import { KbEmbeddingError, createEmbeddingClient } from './kb_embedding.js'

const connection = {
  modelId: 'model-1',
  modelName: 'Embedding',
  modelKey: 'embed',
  embeddingDim: 2,
  providerId: 'provider-1',
  providerName: 'Provider',
  baseUrl: 'https://api.example.com',
  apiKey: 'sk-test',
}

function jsonResponse(status: number, payload: unknown) {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(payload), 'utf8'),
  }
}

describe('createEmbeddingClient', () => {
  it('returns validated vectors and maps provider usage', async () => {
    const transport: EmbeddingTransport = async () =>
      jsonResponse(200, {
        data: [{ index: 0, embedding: [1, 0] }],
        usage: { prompt_tokens: 5 },
      })
    const embed = createEmbeddingClient({ transport })
    const result = await embed({ connection, texts: ['hello'], timeoutMs: 5000 })
    expect(result).toEqual({
      vectors: [[1, 0]],
      promptTokens: 5,
      usageEstimated: false,
    })
  })

  it('maps auth and model errors to EMBEDDING_MODEL_UNAVAILABLE with provider hints', async () => {
    const authTransport: EmbeddingTransport = async () => jsonResponse(401, {})
    await expect(
      createEmbeddingClient({ transport: authTransport })({
        connection,
        texts: ['a'],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({
      name: 'KbEmbeddingError',
      code: 'EMBEDDING_MODEL_UNAVAILABLE',
      options: { providerInvalid: true, providerId: 'provider-1' },
    })

    const missingTransport: EmbeddingTransport = async () => jsonResponse(404, {})
    await expect(
      createEmbeddingClient({ transport: missingTransport })({
        connection,
        texts: ['a'],
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({
      code: 'EMBEDDING_MODEL_UNAVAILABLE',
      options: { providerId: 'provider-1' },
    })
  })

  it('maps upstream failures and malformed responses to EMBEDDING_FAILED', async () => {
    for (const response of [
      jsonResponse(500, {}),
      jsonResponse(200, { data: [{ index: 0, embedding: [0, 0] }] }),
    ]) {
      const transport: EmbeddingTransport = async () => response
      try {
        await createEmbeddingClient({ transport })({
          connection,
          texts: ['a'],
          timeoutMs: 5000,
        })
        throw new Error('expected failure')
      } catch (err) {
        expect(err).toBeInstanceOf(KbEmbeddingError)
        expect((err as KbEmbeddingError).code).toBe('EMBEDDING_FAILED')
      }
    }
  })
})
