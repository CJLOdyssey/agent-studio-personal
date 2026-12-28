import type { Logger } from 'pino'
import type { Pool, PoolClient } from 'pg'
import {
  applyWeightedRerank,
  assembleKbContext,
  buildReferencesBlock,
  buildSearchTsqueryText,
  embeddingIndexSpec,
  fuseWeightedRrf,
  mergeNormalizedKbCandidates,
  type KbCitationSnapshot,
} from '@agentstudio/platform'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import type { RequestContext } from '../chat/chat.service.js'
import type { KbEmbeddingService } from './kb_embedding.js'
import type { KbRerankService } from './kb_rerank.js'
import type { QueryRewriteHistoryItem, QueryRewriteService } from './query_rewrite.js'
import {
  normalizeSearchConfig,
  resolveCandidateLimit,
  type SearchConfigData,
} from './search_config.js'

export function vectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`
}

export interface SearchTestRerankStatus {
  status: 'done' | 'failed' | 'skipped'
  degraded: boolean
  model_id: string | null
  model_name: string | null
  duration_ms: number
  candidate_count: number
  applied_count: number
  error_code?: string
}

export interface CandidateRow {
  chunk_id: string
  doc_id: string
  doc_name: string
  seq: number
  content: string
  token_count: number
  score: number | string
}

export interface RankedKnowledgeCandidate {
  kb_id: string
  kb_name: string
  chunk_id: string
  doc_id: string
  doc_name: string
  seq: number
  content: string
  token_count: number
  score: number
  score_detail: Record<string, unknown>
  kb_search_mode: SearchConfigData['search_mode']
  kb_similarity: number
  kb_rank: number
  score_norm: number
}

export interface SearchableKnowledgeBase {
  id: string
  name: string
  status: string
  embedding_model_id: string
  search_config: SearchConfigData
  rerank_model_name: string | null
}

export interface SingleKbSearchOutcome {
  hasChunks: boolean
  rows: RankedKnowledgeCandidate[]
  rerankStatus?: SearchTestRerankStatus
  embeddingDim?: number
  queryRewritten?: boolean
  effectiveQuery?: string
  queryRewriteErrorCode?: string | null
  queryRewriteModelId?: string | null
}

export interface KnowledgeRetrievalRunStep {
  step: 'retrieve_knowledge' | 'rerank' | 'context_trim'
  /** `context_trim` 无检索语义，可不带状态与耗时。 */
  status?: 'done' | 'skipped' | 'failed'
  duration_ms?: number
  /** 直接展示用文案（如「已裁剪 N 条历史」），存在时优先于结构化拼装。 */
  label?: string
  kb_names?: string[]
  hit_count?: number
  skipped_kb_count?: number
  failed_kb_count?: number
  model_name?: string | null
  error_code?: string
}

export interface KnowledgeRetrievalResult {
  attempted: boolean
  requestedKbCount: number
  effectiveKbCount: number
  hitCount: number
  citations: KbCitationSnapshot[]
  contextText: string | null
  runSteps: KnowledgeRetrievalRunStep[]
  rerankDegraded: boolean
  skippedKbCount: number
  failedKbCount: number
  failureCode: string | null
  truncatedCount: number
  queryRewritten: boolean
  effectiveQuery: string | null
  queryRewriteErrorCode: string | null
  queryRewriteModelId: string | null
}

interface KnowledgeBaseSearchRow {
  id: string
  name: string
  status: string
  embedding_model_id: string
  search_config: unknown
  rerank_model_name: string | null
}

export class KbRetrievalService {
  private readonly pool: Pool
  private readonly embedding: KbEmbeddingService
  private readonly rerank: KbRerankService
  private readonly audit: AuditService
  private readonly logger?: Logger
  private readonly rewrite?: QueryRewriteService

  constructor(deps: {
    pool: Pool
    embedding: KbEmbeddingService
    rerank: KbRerankService
    audit: AuditService
    logger?: Logger
    rewrite?: QueryRewriteService
  }) {
    this.pool = deps.pool
    this.embedding = deps.embedding
    this.rerank = deps.rerank
    this.audit = deps.audit
    this.logger = deps.logger
    this.rewrite = deps.rewrite
  }

  private async withUserContext<T>(
    userId: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId])
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  async loadSearchableKb(
    userId: string,
    kbId: string,
  ): Promise<SearchableKnowledgeBase | undefined> {
    const rows = await this.withUserContext(userId, async (client) => {
      const res = await client.query<KnowledgeBaseSearchRow>(
        `SELECT kb.id, kb.name, kb.status::text AS status, kb.embedding_model_id,
                kb.search_config, rm.name AS rerank_model_name
         FROM knowledge_bases kb
         LEFT JOIN models rm
           ON rm.user_id = kb.user_id
          AND rm.id::text = kb.search_config->>'rerank_model_id'
         WHERE kb.id = $1 AND kb.user_id = $2`,
        [kbId, userId],
      )
      return res.rows
    })
    const row = rows[0]
    if (!row) return undefined
    return {
      id: row.id,
      name: row.name,
      status: row.status,
      embedding_model_id: row.embedding_model_id,
      search_config: normalizeSearchConfig(row.search_config),
      rerank_model_name: row.rerank_model_name,
    }
  }

  private async hasSearchableChunks(userId: string, kbId: string): Promise<boolean> {
    return this.withUserContext(userId, async (client) => {
      const res = await client.query<{ has: boolean }>(
        `SELECT EXISTS(
           SELECT 1
           FROM kb_chunks c
           JOIN kb_documents d ON d.id = c.document_id AND d.user_id = c.user_id
           WHERE c.user_id = $1 AND c.kb_id = $2
             AND c.enabled AND d.enabled AND d.status = 'indexed'
             AND d.generation = c.generation
         ) AS has`,
        [userId, kbId],
      )
      return Boolean(res.rows[0]?.has)
    })
  }

  private async queryVectorCandidates(input: {
    userId: string
    kbId: string
    modelId: string
    vector: number[]
    dim: number
    candidateLimit: number
    similarity: number | null
  }): Promise<CandidateRow[]> {
    const spec = embeddingIndexSpec(input.dim)
    const expr = spec.expression.replace(/\bembedding\b/g, 'c.embedding')
    const vectorParam = vectorLiteral(input.vector)
    if (spec.strategy === 'binary_quantize_rerank' && spec.exactExpression && spec.exactQueryCast) {
      const exactExpr = spec.exactExpression.replace(/\bembedding\b/g, 'c.embedding')
      const exactQuery = spec.exactQueryCast
      const threshold =
        input.similarity === null ? null : Math.max(0, Math.min(1, 1 - input.similarity))
      const candidatePoolLimit = input.candidateLimit * spec.candidateOversample
      return this.withUserContext(input.userId, async (client) => {
        const res = await client.query<CandidateRow>(
          `WITH candidates AS MATERIALIZED (
             SELECT c.id AS chunk_id, c.document_id AS doc_id, d.name AS doc_name, c.seq,
                    c.content, c.token_count, c.embedding
             FROM kb_chunks c
             JOIN kb_documents d ON d.id = c.document_id AND d.user_id = c.user_id
             WHERE c.user_id = $2 AND c.kb_id = $3
               AND c.embedding_model_id = $4 AND c.embedding_dim = $5
               AND c.enabled AND d.enabled AND d.status = 'indexed'
               AND d.generation = c.generation
             ORDER BY ${expr} ${spec.distanceOperator} ${spec.queryCast} ASC, c.seq ASC, c.id ASC
             LIMIT $6
           )
           SELECT c.chunk_id, c.doc_id, c.doc_name, c.seq, c.content, c.token_count,
                  1 - (${exactExpr} <=> ${exactQuery}) AS score
           FROM candidates c
           WHERE $7::double precision IS NULL
              OR (${exactExpr} <=> ${exactQuery}) <= $7::double precision
           ORDER BY score DESC, seq ASC, chunk_id ASC
           LIMIT $8`,
          [
            vectorParam,
            input.userId,
            input.kbId,
            input.modelId,
            input.dim,
            candidatePoolLimit,
            threshold,
            input.candidateLimit,
          ],
        )
        return res.rows
      })
    }
    const distanceExpr = `${expr} ${spec.distanceOperator} ${spec.queryCast}`
    const filterSql = input.similarity === null ? '' : `AND (${distanceExpr}) <= $7`
    const params: unknown[] = [
      vectorParam,
      input.userId,
      input.kbId,
      input.modelId,
      input.dim,
      input.candidateLimit,
    ]
    if (input.similarity !== null) {
      params.push(Math.max(0, Math.min(1, 1 - input.similarity)))
    }
    return this.withUserContext(input.userId, async (client) => {
      const res = await client.query<CandidateRow>(
        `SELECT c.id AS chunk_id, c.document_id AS doc_id, d.name AS doc_name, c.seq,
                c.content, c.token_count,
                1 - (${distanceExpr}) AS score
         FROM kb_chunks c
         JOIN kb_documents d ON d.id = c.document_id AND d.user_id = c.user_id
         WHERE c.user_id = $2 AND c.kb_id = $3
           AND c.embedding_model_id = $4 AND c.embedding_dim = $5
           AND c.enabled AND d.enabled AND d.status = 'indexed'
           AND d.generation = c.generation
           ${filterSql}
         ORDER BY ${distanceExpr} ASC, c.seq ASC, c.id ASC
         LIMIT $6`,
        params,
      )
      return res.rows
    })
  }

  private async queryFullTextCandidates(
    userId: string,
    kbId: string,
    tsquery: string,
    candidateLimit: number,
  ): Promise<CandidateRow[]> {
    return this.withUserContext(userId, async (client) => {
      const res = await client.query<CandidateRow>(
        `SELECT c.id AS chunk_id, c.document_id AS doc_id, d.name AS doc_name, c.seq,
                c.content, c.token_count,
                ts_rank_cd(c.search_tsv, q.query) AS score
         FROM kb_chunks c
         JOIN kb_documents d ON d.id = c.document_id AND d.user_id = c.user_id
         CROSS JOIN (SELECT to_tsquery('simple', $1) AS query) q
         WHERE c.user_id = $2 AND c.kb_id = $3
           AND c.search_tsv @@ q.query
           AND c.enabled AND d.enabled AND d.status = 'indexed'
           AND d.generation = c.generation
         ORDER BY score DESC, c.seq ASC, c.id ASC
         LIMIT $4`,
        [tsquery, userId, kbId, candidateLimit],
      )
      return res.rows
    })
  }

  /**
   * Runs real recall against one KB using its own embedding model/index/config. Rerank is not
   * applied here; callers choose single-KB rerank or cross-KB unified rerank explicitly.
   */
  async recallSingleKb(input: {
    userId: string
    kb: SearchableKnowledgeBase
    query: string
    context: RequestContext
  }): Promise<{
    hasChunks: boolean
    rows: RankedKnowledgeCandidate[]
    embeddingDim?: number
  }> {
    const { userId, kb, query, context } = input
    const config = kb.search_config
    const hasChunks = await this.hasSearchableChunks(userId, kb.id)
    if (!hasChunks) return { hasChunks: false, rows: [] }
    const candidateLimit = resolveCandidateLimit(config)
    let embeddingResult: Awaited<ReturnType<KbEmbeddingService['embedTexts']>> | null = null
    if (config.search_mode !== 'full_text') {
      embeddingResult = await this.embedding.embedTexts({
        userId,
        modelId: kb.embedding_model_id,
        texts: [query],
        source: 'kb_query_embedding',
        requestId: context.requestId,
      })
    }
    const vectorSimilarity =
      config.search_mode === 'embedding' && !config.using_rerank ? config.similarity : null
    const vectorRows =
      config.search_mode === 'full_text' || !embeddingResult
        ? []
        : await this.queryVectorCandidates({
            userId,
            kbId: kb.id,
            modelId: kb.embedding_model_id,
            vector: embeddingResult.vectors[0]!,
            dim: embeddingResult.connection.embeddingDim,
            candidateLimit,
            similarity: vectorSimilarity,
          })
    const tsq = buildSearchTsqueryText(query)
    const fullTextRows =
      config.search_mode === 'embedding' || !tsq
        ? []
        : await this.queryFullTextCandidates(userId, kb.id, tsq, candidateLimit)

    type RankedRow = Omit<CandidateRow, 'score'> & {
      score: number
      score_detail: Record<string, unknown>
    }
    let rankedRows: RankedRow[]
    if (config.search_mode === 'embedding') {
      rankedRows = vectorRows.map((row) => ({
        ...row,
        score: Number(row.score),
        score_detail: { vector: Number(row.score) },
      }))
    } else if (config.search_mode === 'full_text') {
      rankedRows = fullTextRows.map((row) => ({
        ...row,
        score: Number(row.score),
        score_detail: { full_text: Number(row.score) },
      }))
    } else {
      const fused = fuseWeightedRrf<CandidateRow>(
        vectorRows.map((row) => ({
          id: row.chunk_id,
          score: Number(row.score),
          order: row.seq,
          item: row,
        })),
        fullTextRows.map((row) => ({
          id: row.chunk_id,
          score: Number(row.score),
          order: row.seq,
          item: row,
        })),
        config.embedding_weight,
      )
      rankedRows = fused.map((entry) => {
        const row = entry.item!
        return {
          ...row,
          score: Number(entry.score),
          score_detail: {
            rrf: entry.rrf,
            vector_rank: entry.vectorRank,
            full_text_rank: entry.fullTextRank,
            vector_score: entry.vectorScore,
            full_text_score: entry.fullTextScore,
          },
        }
      })
    }
    return {
      hasChunks: true,
      rows: rankedRows.map((row, index) => ({
        ...row,
        kb_id: kb.id,
        kb_name: kb.name,
        score: Number(row.score),
        kb_search_mode: config.search_mode,
        kb_similarity: config.similarity,
        kb_rank: index + 1,
        score_norm: 0,
      })),
      ...(embeddingResult ? { embeddingDim: embeddingResult.connection.embeddingDim } : {}),
    }
  }

  private async rerankCandidates(input: {
    userId: string
    kbId: string
    kbIds?: string[]
    config: SearchConfigData
    rerankModelName: string | null
    query: string
    candidates: RankedKnowledgeCandidate[]
    fallbackRows: RankedKnowledgeCandidate[]
    context: RequestContext
  }): Promise<{ rows: RankedKnowledgeCandidate[]; status: SearchTestRerankStatus }> {
    const { userId, kbId, config, query, candidates, fallbackRows, context } = input
    if (candidates.length === 0) {
      return {
        rows: fallbackRows,
        status: {
          status: 'skipped',
          degraded: false,
          model_id: config.rerank_model_id,
          model_name: input.rerankModelName,
          duration_ms: 0,
          candidate_count: 0,
          applied_count: 0,
        },
      }
    }
    if (!config.rerank_model_id) {
      return {
        rows: fallbackRows,
        status: {
          status: 'failed',
          degraded: true,
          model_id: null,
          model_name: null,
          duration_ms: 0,
          candidate_count: candidates.length,
          applied_count: 0,
          error_code: 'MODEL_UNAVAILABLE',
        },
      }
    }
    const rerankStarted = Date.now()
    try {
      const rerankResult = await this.rerank.rerank({
        userId,
        modelId: config.rerank_model_id,
        query,
        documents: candidates.map((row) => row.content),
        requestId: context.requestId,
      })
      const reranked = applyWeightedRerank(
        candidates.map((row) => ({
          id: row.chunk_id,
          score: row.score,
          order: row.seq,
          item: row,
        })),
        rerankResult.results,
        { rerankWeight: config.rerank_weight, similarity: config.similarity },
      )
      const rows = reranked.map((entry) => {
        const row = entry.item!
        return {
          ...row,
          score: entry.score,
          score_detail: {
            ...row.score_detail,
            recall_score: entry.recallScore,
            recall_norm: entry.recallNorm,
            rerank_score: entry.rerankScore,
            rerank_weight: config.rerank_weight,
            final_score: entry.score,
          },
        }
      })
      const rerankDuration = Date.now() - rerankStarted
      const status: SearchTestRerankStatus = {
        status: 'done',
        degraded: false,
        model_id: rerankResult.connection.modelId,
        model_name: rerankResult.connection.modelName,
        duration_ms: rerankDuration,
        candidate_count: candidates.length,
        applied_count: rows.length,
      }
      this.logger?.info(
        {
          event: 'kb_rerank_completed',
          step: 'rerank',
          status: 'done',
          kb_id: kbId,
          ...(input.kbIds ? { kb_ids: input.kbIds } : {}),
          model_id: rerankResult.connection.modelId,
          duration_ms: rerankDuration,
          candidate_count: candidates.length,
          applied_count: rows.length,
          request_id: context.requestId,
        },
        'knowledge rerank completed',
      )
      return { rows, status }
    } catch (err) {
      const errorCode = err instanceof AppError ? err.code : 'PROVIDER_UNAVAILABLE'
      const rerankDuration = Date.now() - rerankStarted
      const status: SearchTestRerankStatus = {
        status: 'failed',
        degraded: true,
        model_id: config.rerank_model_id,
        model_name: input.rerankModelName,
        duration_ms: rerankDuration,
        candidate_count: candidates.length,
        applied_count: 0,
        error_code: errorCode,
      }
      this.logger?.warn(
        {
          event: 'kb_rerank_degraded',
          step: 'rerank',
          status: 'failed',
          kb_id: kbId,
          ...(input.kbIds ? { kb_ids: input.kbIds } : {}),
          model_id: config.rerank_model_id,
          error_code: errorCode,
          duration_ms: rerankDuration,
          candidate_count: candidates.length,
          request_id: context.requestId,
        },
        'knowledge rerank failed; using recall results',
      )
      await this.audit.log({
        userId,
        category: '知识库与资源',
        action: 'kb.rerank.degraded',
        result: 'failed',
        requestId: context.requestId,
        target: kbId,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: {
          kb_id: kbId,
          ...(input.kbIds ? { kb_ids: input.kbIds } : {}),
          model_id: config.rerank_model_id,
          error_code: errorCode,
          duration_ms: rerankDuration,
          candidate_count: candidates.length,
        },
      })
      return { rows: fallbackRows, status }
    }
  }

  /** 问题优化用量：写入 `kb_query_optimize` 事件与当月预算计数；记账失败不影响检索。 */
  private async recordQueryOptimizeUsage(input: {
    userId: string
    modelId: string
    requestId: string
    estimatedTokens: number
  }): Promise<void> {
    if (input.estimatedTokens <= 0) return
    try {
      await this.withUserContext(input.userId, async (client) => {
        const found = await client.query<{ model_name: string; provider_name: string }>(
          `SELECT m.name AS model_name, p.name AS provider_name
           FROM models m
           JOIN providers p ON p.id = m.provider_id AND p.user_id = m.user_id
           WHERE m.id = $1 AND m.user_id = $2`,
          [input.modelId, input.userId],
        )
        const row = found.rows[0]
        if (!row) return
        await client.query(
          `INSERT INTO usage_events
             (user_id, request_id, model_id, model_name, provider_name, source,
              input_tokens, output_tokens, calls, usage_estimated, cost_estimate, status)
           VALUES ($1, $2, $3, $4, $5, 'kb_query_optimize', $6, 0, 1, true, 0, 'succeeded')`,
          [
            input.userId,
            input.requestId ? input.requestId.slice(0, 64) : null,
            input.modelId,
            row.model_name.slice(0, 100),
            row.provider_name.slice(0, 40),
            input.estimatedTokens,
          ],
        )
        await client.query(
          `INSERT INTO usage_monthly_budget_counters (user_id, month, tokens_used)
           VALUES ($1, to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM'), $2)
           ON CONFLICT (user_id, month) DO UPDATE
           SET tokens_used = usage_monthly_budget_counters.tokens_used + EXCLUDED.tokens_used,
               updated_at = now()`,
          [input.userId, input.estimatedTokens],
        )
      })
    } catch (err) {
      this.logger?.warn(
        {
          event: 'kb_query_optimize_usage_failed',
          error: err instanceof Error ? err.message : String(err),
          request_id: input.requestId || undefined,
        },
        'failed to record query optimize usage',
      )
    }
  }

  /**
   * Applies "问题优化" (query extension) once per search call when the KB enables it. Any failure
   * degrades to the original query: retrieval must never fail because the optional step failed.
   */
  private async resolveEffectiveQuery(input: {
    userId: string
    kb: SearchableKnowledgeBase
    query: string
    history?: ReadonlyArray<QueryRewriteHistoryItem>
  }): Promise<{
    query: string
    rewritten: boolean
    errorCode: string | null
    modelId: string | null
  }> {
    const config = input.kb.search_config
    if (!config.query_extension || !config.query_extension_model_id || !this.rewrite) {
      return { query: input.query, rewritten: false, errorCode: null, modelId: null }
    }
    const outcome = await this.rewrite.rewrite({
      userId: input.userId,
      modelId: config.query_extension_model_id,
      query: input.query,
      background: config.query_extension_prompt,
      history: input.history,
    })
    if (outcome.rewritten) {
      // 问题优化是一次真实的上游 LLM 调用，必须记进用量；估算口径与聊天一致（4 字符≈1 token）。
      const estimatedTokens = Math.max(
        1,
        Math.ceil((input.query.length + (config.query_extension_prompt?.length ?? 0)) / 4),
      )
      await this.recordQueryOptimizeUsage({
        userId: input.userId,
        modelId: config.query_extension_model_id,
        requestId: '',
        estimatedTokens,
      })
    }
    return {
      query: outcome.query,
      rewritten: outcome.rewritten,
      errorCode: outcome.rewritten ? null : outcome.errorCode,
      modelId: config.query_extension_model_id,
    }
  }

  /** Shared pipeline used by search-test and chat retrieval for a single KB. */
  async searchSingleKb(input: {
    userId: string
    kb: SearchableKnowledgeBase
    query: string
    context: RequestContext
    history?: ReadonlyArray<QueryRewriteHistoryItem>
  }): Promise<SingleKbSearchOutcome> {
    const { userId, kb, context } = input
    const config = kb.search_config
    const rewrite = await this.resolveEffectiveQuery(input)
    const query = rewrite.query
    const rewriteFields = {
      queryRewritten: rewrite.rewritten,
      effectiveQuery: rewrite.query,
      queryRewriteErrorCode: rewrite.errorCode,
      queryRewriteModelId: rewrite.modelId,
    }
    const recall = await this.recallSingleKb({ userId, kb, query, context })
    if (!recall.hasChunks) {
      const skippedRerank: SearchTestRerankStatus | undefined = config.using_rerank
        ? {
            status: 'skipped',
            degraded: false,
            model_id: config.rerank_model_id,
            model_name: kb.rerank_model_name,
            duration_ms: 0,
            candidate_count: 0,
            applied_count: 0,
          }
        : undefined
      return {
        hasChunks: false,
        rows: [],
        ...rewriteFields,
        ...(skippedRerank ? { rerankStatus: skippedRerank } : {}),
      }
    }
    if (!config.using_rerank) {
      return {
        hasChunks: true,
        rows: recall.rows,
        ...rewriteFields,
        ...(recall.embeddingDim ? { embeddingDim: recall.embeddingDim } : {}),
      }
    }
    const candidates = recall.rows.slice(0, config.rerank_candidate_num)
    const fallbackRows =
      config.search_mode === 'embedding' && config.similarity > 0
        ? recall.rows.filter((row) => row.score >= config.similarity)
        : recall.rows
    const reranked = await this.rerankCandidates({
      userId,
      kbId: kb.id,
      config,
      rerankModelName: kb.rerank_model_name,
      query,
      candidates,
      fallbackRows,
      context,
    })
    return {
      hasChunks: true,
      rows: reranked.rows,
      rerankStatus: reranked.status,
      ...rewriteFields,
      ...(recall.embeddingDim ? { embeddingDim: recall.embeddingDim } : {}),
    }
  }

  private async loadEffectiveKbs(
    userId: string,
    kbIds: string[],
  ): Promise<{ effective: SearchableKnowledgeBase[]; skippedCount: number }> {
    const unique = [...new Set(kbIds)]
    const limited = unique.slice(0, 10)
    let skippedCount = unique.length - limited.length
    const rows = await this.withUserContext(userId, async (client) => {
      if (limited.length === 0) return []
      const res = await client.query<KnowledgeBaseSearchRow>(
        `SELECT kb.id, kb.name, kb.status::text AS status, kb.embedding_model_id,
                kb.search_config, rm.name AS rerank_model_name
         FROM knowledge_bases kb
         LEFT JOIN models rm
           ON rm.user_id = kb.user_id
          AND rm.id::text = kb.search_config->>'rerank_model_id'
         WHERE kb.user_id = $1 AND kb.id = ANY($2::uuid[])`,
        [userId, limited],
      )
      return res.rows
    })
    const byId = new Map(rows.map((row) => [row.id, row]))
    const effective: SearchableKnowledgeBase[] = []
    for (const id of limited) {
      const row = byId.get(id)
      if (!row || row.status !== 'ready') {
        skippedCount += 1
        continue
      }
      effective.push({
        id: row.id,
        name: row.name,
        status: row.status,
        embedding_model_id: row.embedding_model_id,
        search_config: normalizeSearchConfig(row.search_config),
        rerank_model_name: row.rerank_model_name,
      })
    }
    return { effective, skippedCount }
  }

  /**
   * Retrieves across the conversation's effective KBs, merges normalized scores, applies a
   * unified rerank when any KB enables it, trims to the configured token budget, and returns
   * traceable citation snapshots plus prompt context.
   */
  async searchForChat(input: {
    userId: string
    kbIds: string[]
    query: string
    context: RequestContext
    history?: ReadonlyArray<QueryRewriteHistoryItem>
  }): Promise<KnowledgeRetrievalResult> {
    const { userId, kbIds, query, context } = input
    if (kbIds.length === 0) {
      return {
        attempted: false,
        requestedKbCount: 0,
        effectiveKbCount: 0,
        hitCount: 0,
        citations: [],
        contextText: null,
        runSteps: [],
        rerankDegraded: false,
        skippedKbCount: 0,
        failedKbCount: 0,
        failureCode: null,
        truncatedCount: 0,
        queryRewritten: false,
        effectiveQuery: null,
        queryRewriteErrorCode: null,
        queryRewriteModelId: null,
      }
    }
    const retrieveStarted = Date.now()
    const loaded = await this.loadEffectiveKbs(userId, kbIds)
    // 对齐 FastGPT：不同嵌入模型的知识库不能直接混算相似度，必须靠重排归一；
    // 未启用重排时直接失败，避免出现「同一问题多个库但分数不可比」的静默错果。
    const embeddingModels = new Set(loaded.effective.map((kb) => kb.embedding_model_id))
    const hasRerank = loaded.effective.some((kb) => kb.search_config.using_rerank)
    if (embeddingModels.size > 1 && !hasRerank) {
      this.logger?.warn(
        {
          event: 'kb_chat_retrieve_blocked',
          error_code: 'KB_CROSS_EMBEDDING_REQUIRES_RERANK',
          kb_count: loaded.effective.length,
          request_id: context.requestId,
        },
        'cross-embedding knowledge bases require rerank',
      )
      return {
        attempted: true,
        requestedKbCount: loaded.effective.length + loaded.skippedCount,
        effectiveKbCount: loaded.effective.length,
        hitCount: 0,
        citations: [],
        contextText: null,
        runSteps: [
          {
            step: 'retrieve_knowledge',
            status: 'failed',
            duration_ms: Date.now() - retrieveStarted,
            kb_names: loaded.effective.map((kb) => kb.name),
            hit_count: 0,
            skipped_kb_count: loaded.skippedCount,
            failed_kb_count: 0,
            error_code: 'KB_CROSS_EMBEDDING_REQUIRES_RERANK',
          },
        ],
        rerankDegraded: false,
        skippedKbCount: loaded.skippedCount,
        failedKbCount: 0,
        failureCode: 'KB_CROSS_EMBEDDING_REQUIRES_RERANK',
        truncatedCount: 0,
        queryRewritten: false,
        effectiveQuery: null,
        queryRewriteErrorCode: null,
        queryRewriteModelId: null,
      }
    }
    // One rewrite per search call. The first KB with "问题优化" enabled owns the model and the
    // background text, and every KB recalls with the same rewritten query — N KBs must not mean
    // N upstream calls for the same question.
    const rewriteKb = loaded.effective.find(
      (kb) => kb.search_config.query_extension && kb.search_config.query_extension_model_id,
    )
    const rewriteOutcome = rewriteKb
      ? await this.resolveEffectiveQuery({ userId, kb: rewriteKb, query, history: input.history })
      : { query, rewritten: false, errorCode: null, modelId: null }
    const effectiveQuery = rewriteOutcome.query
    const recalled: Array<{
      kb: SearchableKnowledgeBase
      rows: RankedKnowledgeCandidate[]
    }> = []
    let failedKbCount = 0
    let failureCode: string | null = null
    let skippedKbCount = loaded.skippedCount
    for (const kb of loaded.effective) {
      try {
        const outcome = await this.recallSingleKb({ userId, kb, query: effectiveQuery, context })
        if (!outcome.hasChunks || outcome.rows.length === 0) {
          skippedKbCount += 1
          continue
        }
        recalled.push({ kb, rows: outcome.rows })
      } catch (err) {
        failedKbCount += 1
        const code = err instanceof AppError ? err.code : 'RETRIEVAL_FAILED'
        if (failureCode === null) failureCode = code
        this.logger?.warn(
          {
            event: 'kb_chat_retrieve_skipped',
            kb_id: kb.id,
            error_code: code,
            request_id: context.requestId,
          },
          'knowledge base retrieval skipped during chat',
        )
      }
    }

    const retrieveDuration = Date.now() - retrieveStarted
    const rerankKb = loaded.effective.find((kb) => kb.search_config.using_rerank)
    const merged = mergeNormalizedKbCandidates(
      recalled.map((entry, kbOrder) => ({
        kbOrder,
        items: entry.rows.map((row) => ({
          chunkId: row.chunk_id,
          score: row.score,
          order: row.seq,
          row,
        })),
      })),
    )
    const candidateLimit = rerankKb
      ? Math.max(50, rerankKb.search_config.rerank_candidate_num * 2)
      : 50
    const mergedRows: RankedKnowledgeCandidate[] = merged.slice(0, candidateLimit).map((entry) => ({
      ...entry.item.row,
      kb_rank: entry.kbRank,
      score_norm: entry.scoreNorm,
      score: entry.scoreNorm,
      score_detail: {
        ...entry.item.row.score_detail,
        relative_score: entry.scoreNorm,
      },
    }))

    let finalRows = mergedRows
    let rerankStatus: SearchTestRerankStatus | undefined
    let rerankDegraded = false
    if (rerankKb) {
      const config = rerankKb.search_config
      const fallbackRows = mergedRows.filter((row) => {
        if (row.kb_search_mode !== 'embedding' || row.kb_similarity <= 0) return true
        const vectorScore = Number(row.score_detail.vector ?? 0)
        return Number.isFinite(vectorScore) && vectorScore >= row.kb_similarity
      })
      const reranked = await this.rerankCandidates({
        userId,
        kbId: rerankKb.id,
        kbIds: loaded.effective.map((kb) => kb.id),
        config,
        rerankModelName: rerankKb.rerank_model_name,
        query: effectiveQuery,
        candidates: mergedRows,
        fallbackRows,
        context,
      })
      finalRows = reranked.rows
      rerankStatus = reranked.status
      rerankDegraded = reranked.status.degraded
    }

    const budgetKb = recalled[0]?.kb ?? loaded.effective[0]
    const tokenLimit = budgetKb?.search_config.limit ?? 5000
    const scoreKind: 'relative' | 'rerank' = rerankStatus?.status === 'done' ? 'rerank' : 'relative'
    const assembled = assembleKbContext(
      finalRows.map((row) => ({
        chunkId: row.chunk_id,
        kbId: row.kb_id,
        kbName: row.kb_name,
        docId: row.doc_id,
        docName: row.doc_name,
        seq: row.seq,
        content: row.content,
        tokenCount: row.token_count,
        score: row.score,
        scoreKind,
      })),
      { tokenLimit, maxCitations: 20, excerptChars: 500 },
    )
    const runSteps: KnowledgeRetrievalRunStep[] = [
      {
        step: 'retrieve_knowledge',
        status:
          failedKbCount > 0 && assembled.citations.length === 0
            ? 'failed'
            : assembled.citations.length > 0
              ? 'done'
              : 'skipped',
        duration_ms: retrieveDuration,
        kb_names: loaded.effective.map((kb) => kb.name),
        hit_count: assembled.citations.length,
        skipped_kb_count: skippedKbCount,
        failed_kb_count: failedKbCount,
        ...(failedKbCount > 0 ? { error_code: failureCode ?? 'RETRIEVAL_FAILED' } : {}),
      },
    ]
    if (rerankStatus) {
      runSteps.push({
        step: 'rerank',
        status: rerankStatus.status,
        duration_ms: rerankStatus.duration_ms,
        model_name: rerankStatus.model_name,
        ...(rerankStatus.error_code ? { error_code: rerankStatus.error_code } : {}),
      })
    }
    return {
      attempted: true,
      requestedKbCount: kbIds.length,
      effectiveKbCount: loaded.effective.length,
      hitCount: assembled.citations.length,
      citations: assembled.citations,
      contextText: assembled.items.length > 0 ? buildReferencesBlock(assembled.items) : null,
      runSteps,
      rerankDegraded,
      skippedKbCount,
      failedKbCount,
      failureCode,
      truncatedCount: assembled.truncatedCount,
      queryRewritten: rewriteOutcome.rewritten,
      effectiveQuery: rewriteOutcome.query,
      queryRewriteErrorCode: rewriteOutcome.errorCode,
      queryRewriteModelId: rewriteOutcome.modelId,
    }
  }
}
