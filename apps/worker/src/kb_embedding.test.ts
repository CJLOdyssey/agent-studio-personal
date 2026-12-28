import { describe, expect, it } from 'vitest'
import type { EmbeddingTransport } from '@agentstudio/platform'
import {
  EMBED_BATCH_HARD_MAX,
  KbEmbeddingError,
  createEmbeddingClient,
  embeddingIndexErrorFields,
  planEmbedBatches,
  readPositiveIntCapability,
  resolveEmbedBatchCount,
} from './kb_embedding.js'

const connection = {
  modelId: 'model-1',
  modelName: 'Embedding',
  modelKey: 'embed',
  embeddingDim: 2,
  providerId: 'provider-1',
  providerName: 'Provider',
  baseUrl: 'https://api.example.com',
  apiKey: 'sk-test',
  maxTokens: null,
  maxBatchSize: null,
  maxBatchTokens: null,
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

describe('embeddingIndexErrorFields', () => {
  it('preserves database error name, code, message and detail with safe truncation', () => {
    const fields = embeddingIndexErrorFields({
      name: 'error',
      code: '54000',
      message: 'sparsevec cannot have more than 1000 non-zero elements for hnsw index',
      detail: 'detail',
    })
    expect(fields).toEqual({
      error_name: 'error',
      error_code: '54000',
      error_message: 'sparsevec cannot have more than 1000 non-zero elements for hnsw index',
      error_detail: 'detail',
    })
    expect(embeddingIndexErrorFields('boom')).toEqual({ error_name: 'boom' })
    expect(embeddingIndexErrorFields(null)).toEqual({ error_name: 'unknown' })
    expect(embeddingIndexErrorFields({ message: 'x'.repeat(600) }).error_message).toHaveLength(500)
  })
})

describe('嵌入批预算', () => {
  it('条数上限优先取模型配置，未配置回落 32 且不超过硬上限', () => {
    expect(resolveEmbedBatchCount(null, undefined)).toBe(32)
    expect(resolveEmbedBatchCount(10, undefined)).toBe(10)
    expect(resolveEmbedBatchCount(10, 64)).toBe(10)
    expect(resolveEmbedBatchCount(5000, 100)).toBe(100)
    expect(resolveEmbedBatchCount(null, 5000)).toBe(EMBED_BATCH_HARD_MAX)
  })

  it('按条数拆批，剩余不足一批时单独成批', () => {
    const batches = planEmbedBatches(['a', 'b', 'c', 'd', 'e'], 2, null)
    expect(batches.map((batch) => batch.length)).toEqual([2, 2, 1])
  })

  it('按合计 token 提前拆批，单条超预算时独占一批', () => {
    const longText = 'x'.repeat(60)
    // 'a'/'b' 各 1 token，longText 15 tokens；预算 16 时前两条成批、longText+'c' 恰好一批
    const batches = planEmbedBatches(['a', 'b', longText, 'c'], 10, 16)
    expect(batches).toHaveLength(2)
    expect(batches[0]).toEqual(['a', 'b'])
    expect(batches[1]).toEqual([longText, 'c'])
  })

  it('能力读取拒绝非正数与超出硬上限的值', () => {
    expect(readPositiveIntCapability({ max_batch_size: 10 }, 'max_batch_size', 2048)).toBe(10)
    expect(readPositiveIntCapability({ max_batch_size: 0 }, 'max_batch_size', 2048)).toBeNull()
    expect(readPositiveIntCapability({ max_batch_size: 'x' }, 'max_batch_size', 2048)).toBeNull()
    expect(readPositiveIntCapability({ max_batch_size: 9000 }, 'max_batch_size', 2048)).toBe(2048)
    expect(readPositiveIntCapability(null, 'max_batch_size', 2048)).toBeNull()
  })
})
