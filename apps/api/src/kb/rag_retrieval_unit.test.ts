import { describe, expect, it, vi } from 'vitest'
import type { Pool } from 'pg'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import type { KbEmbeddingService } from './kb_embedding.js'
import type { KbRerankService } from './kb_rerank.js'
import { KbRetrievalService, type SearchableKnowledgeBase } from './kb_retrieval.js'
import { DEFAULT_SEARCH_CONFIG, type SearchConfigData } from './search_config.js'

interface CandidateRow {
  chunk_id: string
  doc_id: string
  doc_name: string
  seq: number
  content: string
  token_count: number
  score: number
}

const VECTOR_ROW: CandidateRow = {
  chunk_id: 'chunk-a',
  doc_id: 'doc-a',
  doc_name: 'manual.md',
  seq: 1,
  content: 'Alpha manual content',
  token_count: 12,
  score: 0.9,
}
const VECTOR_ROW_TWO: CandidateRow = {
  chunk_id: 'chunk-b',
  doc_id: 'doc-b',
  doc_name: 'policy.md',
  seq: 2,
  content: 'Beta policy content',
  token_count: 12,
  score: 0.6,
}
const VECTOR_ROW_THREE: CandidateRow = {
  chunk_id: 'chunk-c',
  doc_id: 'doc-c',
  doc_name: 'pricing.md',
  seq: 3,
  content: 'Gamma pricing content',
  token_count: 12,
  score: 0.3,
}

function kbWith(
  config: Partial<SearchConfigData> = {},
  name = 'RAG 单元知识库',
): SearchableKnowledgeBase {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    name,
    status: 'ready',
    embedding_model_id: '22222222-2222-4222-8222-222222222222',
    rerank_model_name: 'rerank-model',
    search_config: { ...DEFAULT_SEARCH_CONFIG, ...config },
  }
}

function createHarness(input: {
  kbRows?: Array<{
    id: string
    embedding_model_id: string
    config?: Partial<SearchConfigData>
    rerank_model_name?: string | null
  }>
  vectorRows?: CandidateRow[]
  fullTextRows?: CandidateRow[]
  hasChunks?: boolean
  embeddingDim?: number
  rerankImpl?: () => Promise<never>
  embedImpl?: () => Promise<{
    vectors: number[][]
    connection: { embeddingDim: number; modelId: string; modelName: string }
  }>
}) {
  const calls: Array<{ sql: string; params: unknown[] | undefined }> = []
  const client = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      calls.push({ sql, params })
      if (sql.includes('SELECT EXISTS(')) {
        return { rows: [{ has: input.hasChunks ?? true }], rowCount: 1 }
      }
      if (sql.includes('FROM knowledge_bases kb')) {
        if (input.kbRows) {
          return {
            rows: input.kbRows.map((row) => ({
              id: row.id,
              name: `knowledge-base-${row.id.slice(0, 8)}`,
              status: 'ready',
              embedding_model_id: row.embedding_model_id,
              search_config: { ...DEFAULT_SEARCH_CONFIG, ...row.config },
              rerank_model_name: row.rerank_model_name ?? null,
            })),
            rowCount: input.kbRows.length,
          }
        }
        const kb = kbWith()
        return {
          rows: [
            {
              id: kb.id,
              name: kb.name,
              status: kb.status,
              embedding_model_id: kb.embedding_model_id,
              search_config: kb.search_config,
              rerank_model_name: kb.rerank_model_name,
            },
          ],
          rowCount: 1,
        }
      }
      if (sql.includes('ts_rank_cd')) {
        return { rows: input.fullTextRows ?? [], rowCount: (input.fullTextRows ?? []).length }
      }
      if (sql.includes('1 - (')) {
        return { rows: input.vectorRows ?? [], rowCount: (input.vectorRows ?? []).length }
      }
      return { rows: [], rowCount: 0 }
    }),
    release: vi.fn(),
  }
  const pool = {
    connect: vi.fn(async () => client),
  } as unknown as Pool
  const embeddingDim = input.embeddingDim ?? 4
  const queryVector = Array.from({ length: embeddingDim }, (_, index) => (index === 1 ? 1 : 0))
  const embedTexts = vi.fn(
    input.embedImpl ??
      (async () => ({
        vectors: [queryVector],
        connection: { embeddingDim, modelId: 'emb-1', modelName: 'embed-model' },
      })),
  )
  const rerank = vi.fn(
    input.rerankImpl ??
      (async () => {
        throw new Error('rerank should not be called')
      }),
  )
  const auditLog = vi.fn(async (_input: unknown) => undefined)
  const service = new KbRetrievalService({
    pool,
    embedding: { embedTexts } as unknown as KbEmbeddingService,
    rerank: { rerank } as unknown as KbRerankService,
    audit: { log: auditLog } as unknown as AuditService,
  })
  return { service, embedTexts, rerank, auditLog, calls }
}

const CONTEXT = { requestId: 'req-rag-unit', ip: '203.0.113.10', userAgent: 'vitest' }
const USER_ID = '33333333-3333-4333-8333-333333333333'
const RERANK_MODEL_ID = '44444444-4444-4444-8444-444444444444'

describe('RAG retrieval unit boundaries', () => {
  it('filters disabled documents/chunks and generation mismatch in both recall queries', async () => {
    const harness = createHarness({ vectorRows: [VECTOR_ROW], fullTextRows: [VECTOR_ROW] })
    const outcome = await harness.service.searchSingleKb({
      userId: USER_ID,
      kb: kbWith({ using_rerank: false }),
      query: 'manual',
      context: CONTEXT,
    })
    expect(outcome.rows.map((row) => row.chunk_id)).toEqual(['chunk-a'])
    expect(harness.rerank).not.toHaveBeenCalled()
    const recallSql = harness.calls
      .map((call) => call.sql)
      .filter((sql) => sql.includes('c.id AS chunk_id'))
    expect(recallSql).toHaveLength(2)
    for (const sql of recallSql) {
      expect(sql).toContain("c.enabled AND d.enabled AND d.status = 'indexed'")
      expect(sql).toContain('d.generation = c.generation')
    }
  })

  it('passes the 1 - similarity upper bound to embedding recall as a threshold filter', async () => {
    const harness = createHarness({ vectorRows: [VECTOR_ROW] })
    await harness.service.searchSingleKb({
      userId: USER_ID,
      kb: kbWith({ search_mode: 'embedding', using_rerank: false, similarity: 0.7 }),
      query: 'manual',
      context: CONTEXT,
    })
    const vectorCall = harness.calls.find((call) => call.sql.includes('<=>'))
    expect(vectorCall).toBeDefined()
    expect(vectorCall!.sql).toContain('<= $7')
    expect(vectorCall!.params).toHaveLength(7)
    expect(Number(vectorCall!.params![6])).toBeCloseTo(0.3, 12)
  })

  it('falls back to recall rows and audits when rerank fails', async () => {
    const harness = createHarness({
      vectorRows: [VECTOR_ROW, VECTOR_ROW_TWO, VECTOR_ROW_THREE],
      rerankImpl: async () => {
        throw new AppError(503, 'PROVIDER_UNAVAILABLE', 'rerank upstream down')
      },
    })
    const outcome = await harness.service.searchSingleKb({
      userId: USER_ID,
      kb: kbWith({ using_rerank: true, rerank_model_id: RERANK_MODEL_ID }),
      query: 'manual',
      context: CONTEXT,
    })
    expect(outcome.rows.map((row) => row.chunk_id)).toEqual(['chunk-a', 'chunk-b', 'chunk-c'])
    expect(outcome.rerankStatus).toMatchObject({
      status: 'failed',
      degraded: true,
      model_id: RERANK_MODEL_ID,
      model_name: 'rerank-model',
      candidate_count: 3,
      applied_count: 0,
      error_code: 'PROVIDER_UNAVAILABLE',
    })
    expect(harness.rerank).toHaveBeenCalledTimes(1)
    expect(harness.auditLog).toHaveBeenCalledTimes(1)
    expect(harness.auditLog.mock.calls[0]![0]).toMatchObject({
      userId: USER_ID,
      action: 'kb.rerank.degraded',
      result: 'failed',
      requestId: CONTEXT.requestId,
      target: kbWith().id,
      metadata: {
        kb_id: kbWith().id,
        model_id: RERANK_MODEL_ID,
        error_code: 'PROVIDER_UNAVAILABLE',
        candidate_count: 3,
      },
    })
  })

  it('degrades with MODEL_UNAVAILABLE without calling rerank when model id is missing', async () => {
    const harness = createHarness({ vectorRows: [VECTOR_ROW, VECTOR_ROW_TWO] })
    const outcome = await harness.service.searchSingleKb({
      userId: USER_ID,
      kb: kbWith({ using_rerank: true, rerank_model_id: null }),
      query: 'manual',
      context: CONTEXT,
    })
    expect(outcome.rows.map((row) => row.chunk_id)).toEqual(['chunk-a', 'chunk-b'])
    expect(outcome.rerankStatus).toMatchObject({
      status: 'failed',
      degraded: true,
      model_id: null,
      candidate_count: 2,
      applied_count: 0,
      error_code: 'MODEL_UNAVAILABLE',
    })
    expect(harness.rerank).not.toHaveBeenCalled()
    // The API validation rejects using_rerank=true without a model; this defensive branch
    // must still degrade cleanly without calling the provider or pretending rerank ran.
    expect(harness.auditLog).not.toHaveBeenCalled()
  })

  it('skips rerank without audit when recall has no candidates', async () => {
    const harness = createHarness({ vectorRows: [], fullTextRows: [] })
    const outcome = await harness.service.searchSingleKb({
      userId: USER_ID,
      kb: kbWith({ using_rerank: true }),
      query: 'no-match',
      context: CONTEXT,
    })
    expect(outcome.hasChunks).toBe(true)
    expect(outcome.rows).toEqual([])
    expect(outcome.rerankStatus).toMatchObject({
      status: 'skipped',
      degraded: false,
      candidate_count: 0,
      applied_count: 0,
    })
    expect(harness.rerank).not.toHaveBeenCalled()
    expect(harness.auditLog).not.toHaveBeenCalled()
  })
  it('shortlists binary HNSW candidates and reranks with exact cosine for 4096-dimensional embeddings', async () => {
    const harness = createHarness({
      vectorRows: [VECTOR_ROW, VECTOR_ROW_TWO],
      embeddingDim: 4096,
    })
    const outcome = await harness.service.searchSingleKb({
      userId: USER_ID,
      kb: kbWith({ search_mode: 'embedding', using_rerank: false, similarity: 0.7 }),
      query: 'manual',
      context: CONTEXT,
    })
    expect(outcome.rows.map((row) => row.chunk_id)).toEqual(['chunk-a', 'chunk-b'])
    const vectorCall = harness.calls.find((call) => call.sql.includes('binary_quantize'))
    expect(vectorCall).toBeDefined()
    const sql = vectorCall!.sql
    expect(sql).toContain('WITH candidates AS MATERIALIZED')
    expect(sql).toContain(
      '(binary_quantize(c.embedding)::bit(4096)) <~> (binary_quantize($1::vector)::bit(4096)) ASC',
    )
    expect(sql).toContain('1 - ((c.embedding::vector(4096)) <=> ($1::vector(4096))) AS score')
    expect(sql).toContain('$7::double precision IS NULL')
    expect(sql).toContain('LIMIT $8')
    expect(sql).toContain('c.enabled AND d.enabled')
    expect(sql).toContain('d.generation = c.generation')
    expect(vectorCall!.params).toHaveLength(8)
    expect(vectorCall!.params![4]).toBe(4096)
    expect(vectorCall!.params![5]).toBe(400)
    expect(Number(vectorCall!.params![6])).toBeCloseTo(0.3, 12)
    expect(vectorCall!.params![7]).toBe(50)
    expect(harness.rerank).not.toHaveBeenCalled()
  })

  it('reranks binary candidates without a similarity bound when the threshold is disabled', async () => {
    const harness = createHarness({ vectorRows: [VECTOR_ROW], embeddingDim: 4096 })
    await harness.service.searchSingleKb({
      userId: USER_ID,
      kb: kbWith({ using_rerank: false }),
      query: 'manual',
      context: CONTEXT,
    })
    const vectorCall = harness.calls.find((call) => call.sql.includes('binary_quantize'))
    expect(vectorCall).toBeDefined()
    expect(vectorCall!.params![6]).toBeNull()
    expect(vectorCall!.params![7]).toBe(50)
  })

  it('records a failed retrieval step and error code when chat query embedding fails', async () => {
    const harness = createHarness({
      embedImpl: async () => {
        throw new AppError(502, 'EMBEDDING_FAILED', '文本向量化失败，请稍后重试')
      },
    })
    const result = await harness.service.searchForChat({
      userId: USER_ID,
      kbIds: [kbWith().id],
      query: 'manual',
      context: CONTEXT,
    })
    expect(result).toMatchObject({
      attempted: true,
      requestedKbCount: 1,
      effectiveKbCount: 1,
      hitCount: 0,
      citations: [],
      contextText: null,
      skippedKbCount: 0,
      failedKbCount: 1,
      failureCode: 'EMBEDDING_FAILED',
    })
    expect(result.runSteps).toEqual([
      expect.objectContaining({
        step: 'retrieve_knowledge',
        status: 'failed',
        hit_count: 0,
        failed_kb_count: 1,
        error_code: 'EMBEDDING_FAILED',
      }),
    ])
  })

  it('keeps a skipped no-evidence retrieval distinct from a failed retrieval', async () => {
    const noChunks = createHarness({ hasChunks: false })
    const result = await noChunks.service.searchForChat({
      userId: USER_ID,
      kbIds: [kbWith().id],
      query: 'manual',
      context: CONTEXT,
    })
    expect(result).toMatchObject({
      attempted: true,
      effectiveKbCount: 1,
      hitCount: 0,
      failedKbCount: 0,
      failureCode: null,
      skippedKbCount: 1,
    })
    expect(result.runSteps[0]).toMatchObject({
      step: 'retrieve_knowledge',
      status: 'skipped',
      failed_kb_count: 0,
    })
    expect(result.runSteps[0]?.error_code).toBeUndefined()
    expect(noChunks.embedTexts).not.toHaveBeenCalled()
  })

  it('refuses to merge knowledge bases that use different embedding models without rerank', async () => {
    const harness = createHarness({
      kbRows: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          embedding_model_id: '22222222-2222-4222-8222-222222222222',
        },
        {
          id: '55555555-5555-4555-8555-555555555555',
          embedding_model_id: '66666666-6666-4666-8666-666666666666',
        },
      ],
      vectorRows: [VECTOR_ROW, VECTOR_ROW_TWO],
    })
    const result = await harness.service.searchForChat({
      userId: USER_ID,
      kbIds: ['11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-555555555555'],
      query: 'manual',
      context: CONTEXT,
    })
    expect(result).toMatchObject({
      attempted: true,
      effectiveKbCount: 2,
      hitCount: 0,
      citations: [],
      failureCode: 'KB_CROSS_EMBEDDING_REQUIRES_RERANK',
    })
    expect(result.runSteps[0]).toMatchObject({
      step: 'retrieve_knowledge',
      status: 'failed',
      error_code: 'KB_CROSS_EMBEDDING_REQUIRES_RERANK',
    })
    expect(harness.embedTexts).not.toHaveBeenCalled()
  })

  it('merges knowledge bases with different embedding models once any of them enables rerank', async () => {
    const harness = createHarness({
      kbRows: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          embedding_model_id: '22222222-2222-4222-8222-222222222222',
        },
        {
          id: '55555555-5555-4555-8555-555555555555',
          embedding_model_id: '66666666-6666-4666-8666-666666666666',
          config: {
            using_rerank: true,
            rerank_model_id: RERANK_MODEL_ID,
          },
          rerank_model_name: 'rerank-model',
        },
      ],
      vectorRows: [VECTOR_ROW, VECTOR_ROW_TWO],
      fullTextRows: [VECTOR_ROW, VECTOR_ROW_TWO],
      rerankImpl: async () => [null, null] as never,
    })
    const result = await harness.service.searchForChat({
      userId: USER_ID,
      kbIds: ['11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-555555555555'],
      query: 'manual',
      context: CONTEXT,
    })
    expect(result.attempted).toBe(true)
    expect(result.effectiveKbCount).toBe(2)
    expect(result.failureCode).not.toBe('KB_CROSS_EMBEDDING_REQUIRES_RERANK')
  })
})
