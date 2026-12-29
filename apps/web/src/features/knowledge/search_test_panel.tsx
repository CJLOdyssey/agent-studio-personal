import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { kbApi, type KnowledgeBase, type SearchConfig } from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { SkeletonList } from '../../components/ui/skeleton'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import { kbErrorText } from './knowledge_utils'
import styles from './knowledge.module.css'

type TestResult = Awaited<ReturnType<typeof kbApi.searchTest>>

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

const MODE_TEXT: Record<string, string> = {
  embedding: '语义检索',
  full_text: '全文检索',
  mixed: '混合检索',
}

function fmtTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}

export function SearchTestPanel({
  kb,
  searchConfig = null,
  onOpenConfig,
}: {
  kb: KnowledgeBase
  searchConfig?: SearchConfig | null
  onOpenConfig: () => void
}) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<TestResult | null>(null)
  const [testedQuery, setTestedQuery] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const historyQuery = useQuery({
    queryKey: ['kb', kb.id, 'test-history'],
    queryFn: () => kbApi.testHistory(kb.id),
  })
  const history = useMemo(
    () => parseHistory(historyQuery.data?.items as Array<Record<string, unknown>> | undefined),
    [historyQuery.data],
  )

  const run = async (text?: string) => {
    const q = (text ?? query).trim()
    if (!q) {
      setError('请输入测试内容')
      return
    }
    setError(null)
    setLoading(true)
    try {
      const res = await kbApi.searchTest(kb.id, q)
      setResult(res)
      setTestedQuery(q)
      setQuery(q)
      void historyQuery.refetch()
    } catch (err) {
      setError(kbErrorText(err, '测试失败，请稍后重试'))
    } finally {
      setLoading(false)
    }
  }

  const mode = searchConfig?.search_mode ?? 'embedding'
  const rewriteError = result?.query_rewrite_error_code ?? null
  const rewritten =
    result?.query_rewritten === true &&
    typeof result.effective_query === 'string' &&
    result.effective_query.trim().length > 0
  const optimizeCell = rewritten
    ? '已改写'
    : rewriteError
      ? '失败回落'
      : searchConfig?.query_extension
        ? '未改写'
        : '未开启'
  return (
    <div className={styles.test} id="kb-panel-search">
      <div className={styles.testLeft}>
        <div className={styles.testTitleRow}>
          <span className={styles.testTitle}>输入测试内容</span>
          <button type="button" className={styles.cfgBtn} onClick={onOpenConfig}>
            <Icon name="sliders" size={ICON_SIZE.sm} />
            <span>搜索配置</span>
          </button>
        </div>
        <div className={styles.testInputBox}>
          <textarea
            value={query}
            placeholder="输入你要测试的内容"
            aria-label="测试内容"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') void run()
            }}
          />
        </div>
        <button
          type="button"
          className={styles.testRun}
          disabled={loading || !query.trim()}
          onClick={() => void run()}
        >
          {loading ? <span className={styles.spinner} /> : <Icon name="play" size={ICON_SIZE.sm} />}
          <span>{loading ? '测试中…' : '测试'}</span>
        </button>
        {error && (
          <div className={cn(styles.stateText, styles.errorBox)} role="alert">
            {error}
          </div>
        )}
        <div className={styles.testHistoryTitle}>测试历史</div>
        <div className={styles.testHistory}>
          {historyQuery.isLoading ? (
            <SkeletonList rows={3} label="正在加载测试历史…" />
          ) : historyQuery.isError ? (
            <div className={cn(styles.stateText, styles.errorBox)}>测试历史加载失败</div>
          ) : history.length === 0 ? (
            <div className={styles.stateText}>暂无测试历史</div>
          ) : (
            history.slice(0, 10).map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={cn(
                  styles.historyItem,
                  testedQuery === entry.query && result && styles.active,
                )}
                onClick={() => void run(entry.query)}
              >
                <span className={styles.hq}>{entry.query}</span>
                <span className={styles.htime}>{fmtTime(entry.createdAt)}</span>
              </button>
            ))
          )}
        </div>
      </div>
      <div className={styles.testRight}>
        {!result ? (
          <div className={styles.testEmpty}>
            <Icon name="search" size={ICON_SIZE.xl} />
            <span>测试结果将在这里展示</span>
          </div>
        ) : (
          <div>
            <div className={styles.resultHead}>
              <span>检索结果</span>
              <span className={styles.dur}>{result.duration_ms} ms</span>
            </div>
            <div
              className={cn(
                styles.rewriteSource,
                rewriteError && !rewritten && styles.rewriteSourceWarn,
              )}
              data-testid="kb-rewrite-source"
              role="status"
            >
              <Icon name={rewritten ? 'sparkles' : 'info'} size={ICON_SIZE.xs} />
              {rewritten ? (
                <span>
                  检索查询来源：问题优化已改写为「{result.effective_query}」（原问题：{testedQuery}
                  ）
                </span>
              ) : rewriteError ? (
                <span>
                  检索查询来源：原始问题「{testedQuery}」（问题优化失败：{rewriteError}
                  ，已回落原始问题）
                </span>
              ) : searchConfig?.query_extension ? (
                <span>检索查询来源：原始问题「{testedQuery}」（问题优化未产生改写）</span>
              ) : (
                <span>检索查询来源：原始问题「{testedQuery}」（未开启问题优化）</span>
              )}
            </div>
            {result.items.length === 0 ? (
              <div className={styles.collEmpty}>
                <Icon name="inbox" size={ICON_SIZE.lg} />
                <b>未检索到相关内容</b>
                <span>尝试调整测试内容或搜索配置后重试</span>
              </div>
            ) : (
              result.items.map((item, index) => (
                <article key={item.chunk_id ?? index} className={styles.resultCard}>
                  <span className={styles.resultChip}>
                    相关度 {typeof item.score === 'number' ? item.score.toFixed(4) : '0.0000'}
                  </span>
                  <div className={styles.resultText}>{item.content ?? ''}</div>
                  <div className={styles.resultFoot}>
                    <span>来源文件：</span>
                    <span className={styles.resultFile} title={item.doc_name ?? ''}>
                      <Icon name="file-text" size={ICON_SIZE.xs} />
                      <span>{item.doc_name ?? '未知文件'}</span>
                    </span>
                    <span>· 分块序号：{(item.seq ?? index) + 1}</span>
                  </div>
                </article>
              ))
            )}
            <div className={styles.paramsTitle}>搜索参数</div>
            <div className={styles.paramsCard}>
              <table className={styles.paramsTable} aria-label="本次搜索使用的参数">
                <thead>
                  <tr>
                    <th scope="col">搜索模式</th>
                    <th scope="col">最低相关度</th>
                    <th scope="col">引用上限</th>
                    <th scope="col">结果重排</th>
                    <th scope="col">问题优化</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{MODE_TEXT[mode] ?? mode}</td>
                    <td>{searchConfig?.similarity ?? 0.4}</td>
                    <td>{searchConfig?.limit ?? 5}</td>
                    <td>{searchConfig?.using_rerank ? '已开启' : '未开启'}</td>
                    <td
                      title={
                        rewritten
                          ? `已改写为：${result?.effective_query ?? ''}`
                          : rewriteError
                            ? `已回落原始问题：${testedQuery}（${rewriteError}）`
                            : testedQuery
                      }
                    >
                      {optimizeCell}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
