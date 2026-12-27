import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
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
import { formatNumber, formatRelativeTime } from '../../lib/format'
import { kbErrorText } from './knowledge_utils'
import { ICON_SIZE } from '../../lib/icon_size'

interface SearchTestPanelProps {
  kb: KnowledgeBase
  searchConfig?: SearchConfig | null
  searchConfigLoading?: boolean
  searchConfigError?: boolean
  onOpenConfig?: () => void
  onRetryConfig?: () => void
}

interface HistoryEntry {
  id: string
  query: string
  createdAt: string
}

function parseHistory(items: Array<Record<string, unknown>> | undefined): HistoryEntry[] {
  if (!items) return []
  return items.flatMap((item) => {
    const id = typeof item.id === 'string' ? item.id : null
    const query = typeof item.query === 'string' ? item.query : null
    const createdAt = typeof item.created_at === 'string' ? item.created_at : null
    return id && query && createdAt ? [{ id, query, createdAt }] : []
  })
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

  const historyQuery = useQuery({
    queryKey: ['kb', kb.id, 'test-history'],
    queryFn: () => kbApi.testHistory(kb.id),
    enabled: !reindexing,
  })
  const history = useMemo(
    () => parseHistory(historyQuery.data?.items as Array<Record<string, unknown>> | undefined),
    [historyQuery.data],
  )

  useEffect(() => {
    if (!searchConfig?.updated_at) return
    setResult(null)
    setTestedFor(null)
    setError(null)
  }, [searchConfig?.updated_at])

  const runTest = async (value: string) => {
    if (loading || reindexing) return
    const trimmed = value.trim()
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
      void historyQuery.refetch()
    } catch (err) {
      setResult(null)
      setTestedFor(null)
      setError(kbErrorText(err, '搜索测试失败，请稍后重试'))
    } finally {
      setLoading(false)
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void runTest(query)
  }

  return (
    <div className={styles.testLayout}>
      <div className={styles.testLeft}>
        <form onSubmit={submit}>
          <div className={styles.testHead}>
            <label className={styles.testTitle} htmlFor="kb-search-test-query">
              输入测试内容
            </label>
            {onOpenConfig && (
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline, ui.btnSm)}
                disabled={!searchConfig}
                onClick={onOpenConfig}
              >
                <Icon name="settings" size={ICON_SIZE.sm} />
                搜索配置
              </button>
            )}
          </div>
          <textarea
            id="kb-search-test-query"
            className={cn(ui.textarea, styles.searchTextarea)}
            value={query}
            maxLength={512}
            rows={5}
            placeholder="输入需要测试的内容"
            disabled={reindexing || loading}
            onChange={(event) => {
              setQuery(event.target.value)
              if (error) setError(null)
            }}
          />
          <div className={styles.testActions}>
            <button
              type="submit"
              className={cn(ui.btn, ui.btnPrimary)}
              disabled={reindexing || loading}
            >
              {loading && <span className={ui.spinner} aria-hidden="true" />}
              {loading ? '测试中…' : '测试'}
            </button>
          </div>
        </form>

        {reindexing && (
          <div className={styles.banner} role="status">
            <Icon name="refresh" size={ICON_SIZE.md} />
            <span>知识库正在重建索引，重建完成前无法执行测试。</span>
          </div>
        )}

        {searchConfigError && onRetryConfig && (
          <div className={styles.bannerError} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <div className={styles.bannerBody}>
              <span>搜索配置读取失败，测试仍会按服务端当前配置执行。</span>
              <div className={styles.bannerActions}>
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                  onClick={onRetryConfig}
                >
                  重试
                </button>
              </div>
            </div>
          </div>
        )}

        <div className={styles.historyBlock}>
          <h3 className={styles.historyTitle}>测试历史</h3>
          {historyQuery.isLoading ? (
            <p className={styles.historyEmpty}>正在读取…</p>
          ) : history.length === 0 ? null : (
            <ul className={styles.historyList}>
              {history.slice(0, 10).map((entry) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    className={styles.historyItem}
                    title={entry.query}
                    disabled={reindexing || loading}
                    onClick={() => {
                      setQuery(entry.query)
                      void runTest(entry.query)
                    }}
                  >
                    <span className={styles.historyQuery}>{entry.query}</span>
                    <span className={styles.historyTime}>
                      {formatRelativeTime(entry.createdAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {searchConfigLoading && <p className={styles.historyEmpty}>正在读取搜索配置…</p>}
      </div>

      <div className={styles.testRight} aria-live="polite">
        {error ? (
          <div className={styles.bannerError} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>{error}</span>
          </div>
        ) : result ? (
          <>
            <p className={styles.resultSummary} role="status">
              查询「{testedFor}」命中 {formatNumber(result.items.length)} 条，耗时{' '}
              {formatNumber(result.duration_ms)} ms
            </p>
            {result.rerank && (result.rerank.status === 'failed' || result.rerank.degraded) && (
              <div
                className={cn(styles.rerankBanner, styles.rerankBannerFailed)}
                role="alert"
                data-testid="kb-rerank-status"
              >
                <Icon name="alert" size={ICON_SIZE.md} />
                <span>结果重排失败，已降级为未重排结果。</span>
              </div>
            )}
            {result.items.length === 0 ? (
              <div className={styles.testEmpty}>
                <Icon name="search" size={ICON_SIZE.xl} />
                <span>没有命中内容，请调整测试内容或确认文件已索引。</span>
              </div>
            ) : (
              <ol className={styles.resultList}>
                {result.items.map((item, index) => (
                  <li
                    key={item.chunk_id ?? `${item.doc_id ?? 'doc'}-${item.seq ?? index}`}
                    className={styles.resultCard}
                  >
                    <div className={styles.resultHead}>
                      <span className={styles.resultTitle}>#{index + 1}</span>
                      {item.score != null && (
                        <span className={styles.resultScore}>得分 {item.score.toFixed(4)}</span>
                      )}
                    </div>
                    <p className={styles.resultContent}>{item.content ?? ''}</p>
                    <div className={styles.resultFoot}>
                      <span>
                        来源：{item.doc_name ?? '未知文件'}
                        {item.seq != null ? ` · 分块 #${item.seq + 1}` : ''}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </>
        ) : (
          <div className={styles.testEmpty}>
            <Icon name="search" size={ICON_SIZE.xl} />
            <span>测试结果将在这里展示</span>
          </div>
        )}
      </div>
    </div>
  )
}
