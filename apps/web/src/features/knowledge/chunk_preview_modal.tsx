import { useEffect, useState } from 'react'
import { kbApi, type KbChunk, type KbDocument } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { Icon } from '../../components/ui/icon'
import { cn } from '../../lib/cn'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { formatBytes, kbErrorText } from './knowledge_utils'
import { ICON_SIZE } from '../../lib/icon_size'

interface ChunkPreviewModalProps {
  document: KbDocument
  onClose: () => void
}

function metaLabel(chunk: KbChunk): string {
  const meta = chunk.metadata
  if (!meta) return ''
  const parts: string[] = []
  if (typeof meta.page === 'number') parts.push(`第 ${meta.page} 页`)
  if (typeof meta.page_no === 'number') parts.push(`第 ${meta.page_no} 页`)
  if (typeof meta.heading === 'string' && meta.heading.trim()) parts.push(meta.heading.trim())
  if (typeof meta.sheet === 'string' && meta.sheet.trim()) parts.push(meta.sheet.trim())
  if (typeof meta.row_start === 'number') {
    parts.push(
      typeof meta.row_end === 'number'
        ? `第 ${meta.row_start}～${meta.row_end} 行`
        : `第 ${meta.row_start} 行`,
    )
  }
  return parts.join(' · ')
}

export function ChunkPreviewModal({ document, onClose }: ChunkPreviewModalProps) {
  const [chunks, setChunks] = useState<KbChunk[]>([])
  const [cursor, setCursor] = useState<string | null | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const loadPage = async (nextCursor?: string) => {
    setLoading(true)
    setError(null)
    try {
      const response = await kbApi.listChunks(document.id, {
        limit: 20,
        ...(nextCursor ? { cursor: nextCursor } : {}),
      })
      setChunks((prev) => (nextCursor ? [...prev, ...response.items] : response.items))
      setCursor(response.next_cursor ?? null)
    } catch (err) {
      setError(kbErrorText(err, '加载分段失败，请稍后重试'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      setLoading(true)
      setError(null)
      try {
        const response = await kbApi.listChunks(document.id, { limit: 20 })
        if (cancelled) return
        setChunks(response.items)
        setCursor(response.next_cursor ?? null)
      } catch (err) {
        if (cancelled) return
        setError(kbErrorText(err, '加载分段失败，请稍后重试'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [document.id])

  return (
    <Modal
      open
      title="文档分段预览"
      description={`${document.name} · 共 ${document.chunk_count} 个分段 · ${formatBytes(document.size_bytes)}`}
      size="lg"
      onClose={onClose}
      footer={
        <button type="button" className={cn(ui.btn, ui.btnOutline)} onClick={onClose}>
          关闭
        </button>
      }
    >
      {loading && chunks.length === 0 ? (
        <div className={styles.stateCard} role="status" aria-busy="true">
          <span className={ui.spinner} aria-hidden="true" />
          <span>正在加载分段…</span>
        </div>
      ) : error && chunks.length === 0 ? (
        <div className={styles.bannerError} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <div className={styles.bannerBody}>
            <span>{error}</span>
            <div className={styles.bannerActions}>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                onClick={() => void loadPage()}
              >
                重试
              </button>
            </div>
          </div>
        </div>
      ) : chunks.length === 0 ? (
        <div className={styles.emptyDocs}>
          <b>暂无分段</b>
          <span>该文档尚未生成分段，可能仍在解析或解析失败</span>
        </div>
      ) : (
        <div className={styles.chunkList}>
          {chunks.map((chunk) => {
            const label = metaLabel(chunk)
            return (
              <article key={chunk.id} className={styles.chunkItem}>
                <header className={styles.chunkHead}>
                  <span className={styles.chunkSeq}>分段 #{chunk.seq + 1}</span>
                  <span className={styles.chunkMeta}>
                    {chunk.token_count != null
                      ? `约 ${chunk.token_count} tokens`
                      : '未记录 token 数'}
                    {chunk.enabled === false ? ' · 已停用' : ''}
                    {label ? ` · ${label}` : ''}
                  </span>
                </header>
                <p className={styles.chunkContent}>{chunk.content}</p>
              </article>
            )
          })}
          {error && (
            <div className={styles.bannerError} role="alert">
              <Icon name="alert" size={ICON_SIZE.md} />
              <span>{error}</span>
            </div>
          )}
          {cursor && (
            <div className={styles.chunkLoadMore}>
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline)}
                disabled={loading}
                onClick={() => void loadPage(cursor)}
              >
                {loading ? '加载中…' : '加载更多分段'}
              </button>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}
