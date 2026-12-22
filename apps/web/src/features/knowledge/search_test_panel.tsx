import { useState, type FormEvent } from 'react'
import { kbApi, type KnowledgeBase, type KbSearchTestResult } from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { cn } from '../../lib/cn'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { formatNumber } from '../../lib/format'
import { kbErrorText } from './knowledge_utils'

interface SearchTestPanelProps {
  kb: KnowledgeBase
}

export function SearchTestPanel({ kb }: SearchTestPanelProps) {
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<KbSearchTestResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [testedFor, setTestedFor] = useState<string | null>(null)

  const reindexing = kb.status === 'reindexing'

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
          <Icon name="refresh" size={16} />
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
          <span className={styles.searchMeta}>
            当前使用混合检索（全文 + 向量，RRF 融合）；检索参数配置与测试历史持久化将在 M3-07
            提供，此处仅展示本次真实请求结果。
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
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </div>
      )}

      {result && (
        <>
          <p className={styles.resultSummary} role="status">
            查询「{testedFor}」命中 {result.items.length} 个分段，耗时{' '}
            {formatNumber(result.duration_ms)} ms
          </p>
          {result.items.length === 0 ? (
            <div className={styles.emptyDocs}>
              <b>没有命中分段</b>
              <span>请确认文档已索引并包含与查询相关的内容</span>
            </div>
          ) : (
            <ol className={styles.resultList}>
              {result.items.map((item, index) => (
                <li
                  key={item.chunk_id ?? `${item.doc_id ?? 'doc'}-${item.seq ?? index}`}
                  className={styles.resultCard}
                >
                  <div className={styles.resultHead}>
                    <span className={styles.resultTitle}>
                      {index + 1}. {item.doc_name ?? '未知文档'}
                      {item.seq != null ? ` · 分段 #${item.seq + 1}` : ''}
                    </span>
                    {item.score != null && (
                      <span className={styles.resultScore}>得分 {item.score.toFixed(4)}</span>
                    )}
                  </div>
                  <p className={styles.resultContent}>{item.content ?? ''}</p>
                  {item.score_detail && Object.keys(item.score_detail).length > 0 && (
                    <span className={styles.scoreDetail}>
                      score_detail: {JSON.stringify(item.score_detail)}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  )
}
