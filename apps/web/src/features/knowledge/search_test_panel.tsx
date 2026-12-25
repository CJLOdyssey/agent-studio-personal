import { useEffect, useState, type FormEvent } from 'react'
import {
  kbApi,
  type KbSearchTestResult,
  type KnowledgeBase,
  type SearchConfig,
} from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { cn } from '../../lib/cn'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { formatNumber } from '../../lib/format'
import { kbErrorText, searchModeLabel } from './knowledge_utils'
import { ICON_SIZE } from '../../lib/icon_size'

interface SearchTestPanelProps {
  kb: KnowledgeBase
  searchConfig?: SearchConfig | null
  searchConfigLoading?: boolean
  searchConfigError?: boolean
  onOpenConfig?: () => void
  onRetryConfig?: () => void
}

function configMetaText(config: SearchConfig): string {
  const mode = config.search_mode ?? 'mixed'
  if (mode === 'mixed') {
    const weight = config.embedding_weight ?? 0.5
    const fullTextWeight = Math.round((1 - weight) * 100) / 100
    const parts = [`语义 ${weight.toFixed(2)} / 全文 ${fullTextWeight.toFixed(2)}，RRF 融合`]
    if (config.using_rerank) parts.push('结果重排已开启')
    parts.push(`引用上限 ${config.limit ?? 5000} tokens`)
    if (config.query_extension) parts.push('问题优化已开启')
    return `当前使用${searchModeLabel(mode)}（${parts.join('，')}），此处仅展示本次请求的真实检索结果。`
  }
  const parts: string[] = []
  if (mode === 'embedding') parts.push(`最低相关度 ${Number(config.similarity ?? 0).toFixed(2)}`)
  if (config.using_rerank) parts.push('结果重排已开启')
  parts.push(`引用上限 ${config.limit ?? 5000} tokens`)
  if (config.query_extension) parts.push('问题优化已开启')
  return `当前使用${searchModeLabel(mode)}（${parts.join('，')}），此处仅展示本次请求的真实检索结果。`
}

function detailNumber(detail: Record<string, unknown> | undefined, key: string): number | null {
  const value = detail?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function scoreText(value: number): string {
  return value.toFixed(4)
}

function rerankStatusText(rerank: NonNullable<KbSearchTestResult['rerank']>): string {
  if (rerank.status === 'skipped') {
    return '已开启结果重排，但本次没有可重排的候选分段。'
  }
  const model = rerank.model_name ?? '重排模型'
  if (rerank.status === 'failed' || rerank.degraded) {
    return `结果重排失败，已降级为未重排结果（${model}，错误码 ${rerank.error_code ?? 'PROVIDER_UNAVAILABLE'}，耗时 ${formatNumber(rerank.duration_ms)} ms）。`
  }
  return `结果重排完成（${model}，候选 ${formatNumber(rerank.candidate_count)} 条，保留 ${formatNumber(rerank.applied_count)} 条，耗时 ${formatNumber(rerank.duration_ms)} ms）。`
}

export function SearchTestPanel({
  kb,
  searchConfig = null,
  searchConfigLoading = false,
  searchConfigError = false,
  onOpenConfig,
  onRetryConfig,
}: SearchTestPanelProps) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<KbSearchTestResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [testedFor, setTestedFor] = useState<string | null>(null)

  const reindexing = kb.status === 'reindexing'

  useEffect(() => {
    if (!searchConfig?.updated_at) return
    setResult(null)
    setTestedFor(null)
    setError(null)
  }, [searchConfig?.updated_at])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (loading || reindexing) return
    const trimmed = query.trim()
    if (!trimmed) {
      setError('请输入要测试的搜索内容')
      return
    }
    if (Array.from(trimmed).length > 512) {
      setError('搜索内容不能超过 512 个字符')
      return
    }
    setLoading(true)
    setError(null)
    try {
      const response = await kbApi.searchTest(kb.id, trimmed)
      setResult(response)
      setTestedFor(trimmed)
    } catch (err) {
      setResult(null)
      setTestedFor(null)
      setError(kbErrorText(err, '搜索测试失败，请稍后重试'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className={styles.searchPanel}>
      {reindexing && (
        <div className={styles.banner} role="status">
          <Icon name="refresh" size={ICON_SIZE.md} />
          <span>知识库正在重建索引，重建完成前无法执行搜索测试。</span>
        </div>
      )}
      <form className={styles.searchPanel} onSubmit={submit}>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="kb-search-test-query">
            搜索测试
          </label>
          <textarea
            id="kb-search-test-query"
            className={cn(ui.textarea, styles.searchTextarea)}
            value={query}
            maxLength={512}
            rows={3}
            placeholder="输入问题或关键词，例如：退款政策是什么？"
            disabled={reindexing || loading}
            onChange={(event) => {
              setQuery(event.target.value)
              if (error) setError(null)
            }}
          />
        </div>
        <div className={styles.searchActions}>
          <span className={styles.searchMeta} data-testid="kb-search-config-summary">
            {searchConfigLoading
              ? '正在读取搜索配置…'
              : searchConfig
                ? configMetaText(searchConfig)
                : searchConfigError
                  ? '搜索配置读取失败，搜索测试仍会按服务端当前配置执行。'
                  : '正在读取搜索配置…'}
            {searchConfigError && onRetryConfig && (
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                onClick={onRetryConfig}
                style={{ marginLeft: 'var(--as-space-4)' }}
              >
                重新读取
              </button>
            )}
            {onOpenConfig && (
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                onClick={onOpenConfig}
                style={{ marginLeft: 'var(--as-space-6)' }}
              >
                搜索配置
              </button>
            )}
          </span>
          <button
            type="submit"
            className={cn(ui.btn, ui.btnPrimary)}
            disabled={reindexing || loading}
          >
            {loading && <span className={ui.spinner} aria-hidden="true" />}
            {loading ? '测试中…' : '测试搜索'}
          </button>
        </div>
      </form>

      {error && (
        <div className={styles.bannerError} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <span>{error}</span>
        </div>
      )}

      {result && (
        <>
          <p className={styles.resultSummary} role="status">
            查询「{testedFor}」命中 {result.items.length} 个分段，耗时{' '}
            {formatNumber(result.duration_ms)} ms
          </p>
          {result.rerank && (
            <div
              className={cn(
                styles.rerankBanner,
                result.rerank.status === 'failed' || result.rerank.degraded
                  ? styles.rerankBannerFailed
                  : styles.rerankBannerDone,
              )}
              role={result.rerank.degraded ? 'alert' : 'status'}
              data-testid="kb-rerank-status"
            >
              <Icon
                name={
                  result.rerank.status === 'failed' || result.rerank.degraded
                    ? 'alert'
                    : result.rerank.status === 'skipped'
                      ? 'info'
                      : 'check'
                }
                size={ICON_SIZE.md}
              />
              <span>{rerankStatusText(result.rerank)}</span>
            </div>
          )}
          {result.items.length === 0 ? (
            <div className={styles.emptyDocs}>
              <b>没有命中分段</b>
              <span>请确认文档已索引并包含与查询相关的内容</span>
            </div>
          ) : (
            <ol className={styles.resultList}>
              {result.items.map((item, index) => {
                const detail = item.score_detail as Record<string, unknown> | undefined
                const rerankScore = detailNumber(detail, 'rerank_score')
                const recallNorm = detailNumber(detail, 'recall_norm')
                const rerankWeight = detailNumber(detail, 'rerank_weight')
                const rrf = detailNumber(detail, 'rrf')
                const vector = detailNumber(detail, 'vector')
                const vectorRank = detailNumber(detail, 'vector_rank')
                const fullText = detailNumber(detail, 'full_text')
                const fullTextRank = detailNumber(detail, 'full_text_rank')
                const hasKnownDetail =
                  rerankScore !== null || rrf !== null || vector !== null || fullText !== null
                const chunkShort = item.chunk_id ? item.chunk_id.slice(0, 8) : null
                return (
                  <li
                    key={item.chunk_id ?? `${item.doc_id ?? 'doc'}-${item.seq ?? index}`}
                    className={styles.resultCard}
                  >
                    <div className={styles.resultHead}>
                      <span className={styles.resultTitle}>第 {index + 1} 条命中</span>
                      {item.score != null && (
                        <span className={styles.resultScore}>
                          {rerankScore !== null ? '综合得分' : '得分'} {scoreText(item.score)}
                        </span>
                      )}
                    </div>
                    {hasKnownDetail && (
                      <div className={styles.scoreChipRow} aria-label="得分明细">
                        {rerankScore !== null && (
                          <span className={cn(styles.scoreChip, styles.scoreChipStrong)}>
                            重排分 {scoreText(rerankScore)}
                          </span>
                        )}
                        {recallNorm !== null && (
                          <span className={styles.scoreChip}>召回分 {scoreText(recallNorm)}</span>
                        )}
                        {rerankWeight !== null && (
                          <span className={styles.scoreChip}>
                            重排权重 {scoreText(rerankWeight)}
                          </span>
                        )}
                        {rrf !== null && (
                          <span className={styles.scoreChip}>RRF {scoreText(rrf)}</span>
                        )}
                        {vector !== null && (
                          <span className={styles.scoreChip}>
                            语义 {scoreText(vector)}
                            {vectorRank !== null ? ` · #${vectorRank}` : ''}
                          </span>
                        )}
                        {fullText !== null && (
                          <span className={styles.scoreChip}>
                            全文 {scoreText(fullText)}
                            {fullTextRank !== null ? ` · #${fullTextRank}` : ''}
                          </span>
                        )}
                      </div>
                    )}
                    <p className={styles.resultContent}>{item.content ?? ''}</p>
                    <div className={styles.resultFoot}>
                      <span>
                        来源：{item.doc_name ?? '未知文档'}
                        {item.seq != null ? ` · 分段 #${item.seq + 1}` : ''}
                      </span>
                      {item.chunk_id && (
                        <span className={styles.sourceId} title={item.chunk_id}>
                          分段 ID {chunkShort}…
                        </span>
                      )}
                    </div>
                    {!hasKnownDetail && detail && Object.keys(detail).length > 0 && (
                      <span className={styles.scoreDetail}>{JSON.stringify(detail)}</span>
                    )}
                  </li>
                )
              })}
            </ol>
          )}
        </>
      )}
    </div>
  )
}
