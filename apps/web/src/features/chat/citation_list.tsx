import { useEffect, useState } from 'react'
import { chatApi, type Citation, type CitationDetail } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import styles from './chat_page.module.css'

export function CitationList({
  citations,
  conversationId,
  messageId,
  detailEnabled = true,
}: {
  citations: Citation[]
  conversationId: string | null
  messageId: string | null
  detailEnabled?: boolean
}) {
  const [active, setActive] = useState<Citation | null>(null)
  const [detail, setDetail] = useState<CitationDetail | null>(null)
  const [detailState, setDetailState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    setDetail(null)
    setCopyState('idle')
    if (!active) {
      setDetailState('idle')
      return
    }
    if (!conversationId || !messageId || !detailEnabled) {
      setDetailState('idle')
      return
    }
    let cancelled = false
    setDetailState('loading')
    chatApi
      .getCitationDetail(conversationId, messageId, active.index)
      .then((result) => {
        if (cancelled) return
        setDetail(result)
        setDetailState('ready')
      })
      .catch(() => {
        if (cancelled) return
        setDetailState('failed')
      })
    return () => {
      cancelled = true
    }
  }, [active, conversationId, messageId, detailEnabled])

  if (citations.length === 0) return null

  const content = detail?.content ?? active?.excerpt ?? ''
  const notice =
    detail?.content_source === 'modified'
      ? '分段内容在回答后已更新，当前展示最新原文；引用快照保留回答时片段。'
      : detail?.content_source === 'deleted'
        ? '原文文档或分段已删除，展示为回答时保存的引用快照。'
        : detailState === 'failed'
          ? '原文详情暂不可用，展示为回答时保存的引用快照。'
          : null

  async function copyContent() {
    if (!content) return
    try {
      await navigator.clipboard.writeText(content)
      setCopyState('copied')
    } catch {
      setCopyState('failed')
    }
  }

  return (
    <>
      <section className={styles.citations} aria-label="知识库引用">
        <div className={styles.citationsHeader}>
          <div className={styles.citationsTitle}>知识库引用 · {citations.length} 条</div>
          <span className={styles.citationsHint}>点击查看原文片段</span>
        </div>
        <ol className={styles.citationList}>
          {citations.map((citation) => {
            const scoreLabel = citation.score_kind === 'relative' ? '相对得分' : '相关度'
            return (
              <li key={`${citation.chunk_id}-${citation.index}`}>
                <button
                  type="button"
                  className={styles.citationCard}
                  onClick={() => setActive(citation)}
                  aria-label={`查看引用 ${citation.index}：${citation.doc_name} 第 ${citation.seq} 段`}
                >
                  <span className={styles.citationIndex} aria-hidden="true">
                    {citation.index}
                  </span>
                  <span className={styles.citationBody}>
                    <span className={styles.citationTitle}>
                      {citation.doc_name} · 第 {citation.seq} 段
                    </span>
                    <span className={styles.citationMetaRow}>
                      <span className={styles.citationKb}>{citation.kb_name}</span>
                      <span className={styles.citationScore}>
                        {scoreLabel} {citation.score.toFixed(2)}
                      </span>
                    </span>
                    <span className={styles.citationExcerpt}>{citation.excerpt}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
      </section>
      <Modal
        open={active !== null}
        title="引用详情"
        description={
          active ? `${active.kb_name} · ${active.doc_name} · 第 ${active.seq} 段` : undefined
        }
        onClose={() => setActive(null)}
        footer={
          active ? (
            <div className={styles.citationModalActions}>
              <span className={styles.citationCopyFeedback} role="status" aria-live="polite">
                {copyState === 'copied'
                  ? '已复制内容'
                  : copyState === 'failed'
                    ? '复制失败，请手动选择文本复制'
                    : ''}
              </span>
              <button
                type="button"
                className={styles.citationCloseBtn}
                onClick={() => setActive(null)}
              >
                关闭
              </button>
              <button type="button" className={styles.citationCopyBtn} onClick={copyContent}>
                复制内容
              </button>
            </div>
          ) : undefined
        }
      >
        {active && (
          <div className={styles.citationDetail}>
            <div className={styles.citationDetailMeta}>
              <span className={styles.citationMetaChip}>知识库：{active.kb_name}</span>
              <span className={styles.citationMetaChip}>文档：{active.doc_name}</span>
              <span className={styles.citationMetaChip}>分段：第 {active.seq} 段</span>
              <span className={styles.citationScore}>
                {active.score_kind === 'relative' ? '相对得分' : '相关度'} {active.score.toFixed(2)}
              </span>
            </div>
            {detailState === 'loading' && (
              <div className={styles.citationDetailLoading} role="status">
                正在读取分段原文…
              </div>
            )}
            {notice && (
              <p className={styles.citationDetailNotice} role="status">
                {notice}
              </p>
            )}
            {active.truncated && (
              <p className={styles.citationDetailNotice}>
                该分段超过上下文预算，模型仅收到前部内容；引用快照仍保留分段原文片段。
              </p>
            )}
            <div className={styles.citationDetailText} tabIndex={0} aria-label="引用原文">
              {content}
            </div>
          </div>
        )}
      </Modal>
    </>
  )
}
