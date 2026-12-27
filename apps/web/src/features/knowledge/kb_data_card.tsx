import { useMemo, useState } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { kbApi, type KbChunk, type KbDocument } from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { formatNumber } from '../../lib/format'
import { downloadCsv } from '../../lib/download_csv'
import { ICON_SIZE } from '../../lib/icon_size'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { kbErrorText } from './knowledge_utils'
import { SkeletonList } from '../../components/ui/skeleton'

interface Props {
  kbId: string
  document: KbDocument
  reindexing: boolean
  onDeleted: () => void
  onRetrain?: () => void
}

/** 单文件数据面板：分块查看/编辑/插入/导出，与基线原型的 fg-kb-dataCard 保持一致。 */
export function KbDataCard({
  kbId,
  document,
  reindexing,
  onDeleted: _onDeleted,
  onRetrain,
}: Props) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [filter, setFilter] = useState('')
  const [editing, setEditing] = useState<KbChunk | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [insertOpen, setInsertOpen] = useState(false)
  const [insertDraft, setInsertDraft] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const chunksQuery = useInfiniteQuery({
    queryKey: ['kb', kbId, 'document', document.id, 'chunks'],
    queryFn: ({ pageParam }) =>
      kbApi.listChunks(document.id, {
        limit: 100,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  })

  const chunks = useMemo(
    () => chunksQuery.data?.pages.flatMap((item) => item.items) ?? [],
    [chunksQuery.data],
  )

  const indexedCount = useMemo(
    () => chunks.filter((chunk) => Boolean(chunk.embedding_model_id)).length,
    [chunks],
  )

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q ? chunks.filter((chunk) => chunk.content.toLowerCase().includes(q)) : chunks
  }, [chunks, filter])

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['kb', kbId] })
    void queryClient.invalidateQueries({
      queryKey: ['kb', kbId, 'document', document.id, 'chunks'],
    })
    void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
  }

  const updateChunkMutation = useMutation({
    mutationFn: (input: { id: string; content: string }) =>
      kbApi.updateChunk(input.id, { content: input.content }),
    onSuccess: () => {
      toast('分块已更新', 'success')
      setEditing(null)
      invalidate()
    },
    onError: (error) => setActionError(kbErrorText(error, '更新分块失败，请稍后重试')),
  })

  const deleteChunkMutation = useMutation({
    mutationFn: (id: string) => kbApi.deleteChunk(id),
    onSuccess: () => {
      toast('删除成功', 'success')
      setDeleteTarget(null)
      invalidate()
    },
    onError: (error) => setActionError(kbErrorText(error, '删除分块失败，请稍后重试')),
  })

  const insertChunkMutation = useMutation({
    mutationFn: (content: string) => kbApi.insertChunk(document.id, { content }),
    onSuccess: () => {
      toast('已插入分块', 'success')
      setInsertOpen(false)
      setInsertDraft('')
      invalidate()
    },
    onError: (error) => setActionError(kbErrorText(error, '插入分块失败，请稍后重试')),
  })

  const exportChunks = () => {
    downloadCsv(`${document.name}-分块.csv`, [
      ['序号', '内容', '字符数', 'Tokens'],
      ...chunks.map((chunk) => [
        chunk.seq,
        chunk.content,
        Array.from(chunk.content).length,
        chunk.token_count,
      ]),
    ])
    toast('已导出分块 CSV', 'success')
  }

  return (
    <div className={styles.dataPanel}>
      <div className={styles.dataHead}>
        <div className={styles.dataTitleWrap}>
          <span className={styles.dataTitleIcon} aria-hidden="true">
            <Icon name="file" size={ICON_SIZE.sm} />
          </span>
          <span className={styles.dataTitleText} title={document.name}>
            {document.name}
          </span>
        </div>
        <div className={styles.dataActions}>
          <button type="button" className={styles.dataBtn} onClick={exportChunks}>
            导出分块
          </button>
          {onRetrain && (
            <button
              type="button"
              className={styles.dataBtn}
              onClick={onRetrain}
              disabled={reindexing}
            >
              调整处理参数
            </button>
          )}
          <button
            type="button"
            className={styles.dataBtn}
            onClick={() => setInsertOpen(true)}
            disabled={reindexing}
          >
            插入
          </button>
        </div>
      </div>

      <div className={styles.dataDivider} />

      <div className={styles.dataToolbar}>
        <span className={styles.dataAmount}>
          <Icon name="list" size={ICON_SIZE.md} />
          <span className={styles.dataAmountText}>
            {formatNumber(chunks.length)} 组数据, {formatNumber(indexedCount)} 组索引
          </span>
          {document.status === 'indexed' && <span className={styles.dataIndexed}>已索引</span>}
        </span>
        <label className={styles.dataSearch}>
          <Icon name="search" size={ICON_SIZE.md} className={styles.searchIcon} />
          <input
            type="search"
            className={cn(ui.input, styles.dataSearchInput)}
            value={filter}
            placeholder="搜索相关数据"
            aria-label="搜索相关数据"
            onChange={(event) => setFilter(event.target.value)}
          />
        </label>
      </div>

      {actionError && (
        <div className={styles.dataAlert} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <span>{actionError}</span>
        </div>
      )}

      <div className={styles.dataList}>
        {chunksQuery.isLoading ? (
          <SkeletonList rows={4} label="正在加载分块…" />
        ) : chunksQuery.isError ? (
          <div className={styles.dataAlert} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <div className={styles.bannerBody}>
              <span>加载分块失败：{kbErrorText(chunksQuery.error, '请稍后重试')}</span>
              <div className={styles.bannerActions}>
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                  onClick={() => void chunksQuery.refetch()}
                >
                  重试
                </button>
              </div>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className={styles.emptyDocs}>
            <b>{chunks.length === 0 ? '这份文件还没有分块' : '没有匹配的分块'}</b>
            <span>
              {chunks.length === 0
                ? '文档解析完成并生成分块后，可以在这里查看、编辑与插入。'
                : `没有找到包含「${filter.trim()}」的分块，请调整关键词。`}
            </span>
          </div>
        ) : (
          filtered.map((chunk, index) => {
            const chars = Array.from(chunk.content).length
            return (
              <div
                key={chunk.id}
                className={cn(styles.chunkCard, index % 2 === 1 && styles.chunkCardAlt)}
                role="button"
                tabIndex={0}
                aria-label={`编辑数据 ${chunk.seq}`}
                data-chunk-seq={chunk.seq}
                onClick={() => {
                  setEditing(chunk)
                  setEditDraft(chunk.content)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    setEditing(chunk)
                    setEditDraft(chunk.content)
                  }
                }}
              >
                <div className={styles.chunkIdTag}>
                  <span className={styles.chunkNo}>#{chunk.seq}</span>
                  <span className={styles.chunkIdText}>ID:{chunk.id.slice(0, 8)}</span>
                </div>
                {chunk.embedding_model_id && <span className={styles.chunkCardStatus}>已索引</span>}
                <div className={styles.chunkBody}>{chunk.content}</div>
                <div className={styles.chunkFoot}>
                  <span className={styles.chunkChars} title="字符数">
                    <Icon name="file" size={ICON_SIZE.xs} />
                    {formatNumber(chars)}
                  </span>
                  <button
                    type="button"
                    className={styles.chunkDel}
                    aria-label={`删除数据 ${chunk.seq}`}
                    onClick={(event) => {
                      event.stopPropagation()
                      setDeleteTarget(chunk.id)
                    }}
                  >
                    <Icon name="trash" size={ICON_SIZE.xs} />
                  </button>
                </div>
                {deleteTarget === chunk.id && (
                  <div
                    className={styles.chunkDelPop}
                    role="dialog"
                    aria-label="确认删除该数据？"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <div className={styles.chunkDelPopText}>确认删除该数据？</div>
                    <div className={styles.chunkDelPopActions}>
                      <button
                        type="button"
                        className={styles.chunkDialBtn}
                        onClick={() => setDeleteTarget(null)}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className={cn(styles.chunkDialBtn, styles.chunkDialBtnDanger)}
                        disabled={deleteChunkMutation.isPending}
                        onClick={() => deleteChunkMutation.mutate(chunk.id)}
                      >
                        确认
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )
          })
        )}
        {chunksQuery.hasNextPage && (
          <button
            type="button"
            className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
            disabled={chunksQuery.isFetchingNextPage}
            onClick={() => void chunksQuery.fetchNextPage()}
          >
            {chunksQuery.isFetchingNextPage ? '加载中…' : '加载更多'}
          </button>
        )}
      </div>

      {editing && (
        <Modal
          open
          title={document.name}
          size="lg"
          width={800}
          busy={updateChunkMutation.isPending}
          onClose={() => setEditing(null)}
          footer={
            <>
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline)}
                onClick={() => setEditing(null)}
              >
                取消
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnPrimary)}
                disabled={
                  updateChunkMutation.isPending ||
                  editDraft.trim() === editing.content.trim() ||
                  editDraft.trim() === ''
                }
                onClick={() => updateChunkMutation.mutate({ id: editing.id, content: editDraft })}
              >
                {updateChunkMutation.isPending ? '保存中…' : '保存'}
              </button>
            </>
          }
        >
          <label className={ui.label} htmlFor="kb-edit-chunk">
            数据内容
          </label>
          <textarea
            id="kb-edit-chunk"
            className={cn(ui.textarea, styles.chunkTextarea)}
            value={editDraft}
            onChange={(event) => setEditDraft(event.target.value)}
          />
        </Modal>
      )}

      {insertOpen && (
        <Modal
          open
          title={document.name}
          size="lg"
          width={800}
          busy={insertChunkMutation.isPending}
          onClose={() => setInsertOpen(false)}
          footer={
            <>
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline)}
                onClick={() => setInsertOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnPrimary)}
                disabled={insertChunkMutation.isPending || insertDraft.trim() === ''}
                onClick={() => insertChunkMutation.mutate(insertDraft)}
              >
                {insertChunkMutation.isPending ? '插入中…' : '插入'}
              </button>
            </>
          }
        >
          <label className={ui.label} htmlFor="kb-insert-chunk">
            数据内容
          </label>
          <textarea
            id="kb-insert-chunk"
            className={cn(ui.textarea, styles.chunkTextarea)}
            value={insertDraft}
            onChange={(event) => setInsertDraft(event.target.value)}
          />
        </Modal>
      )}
    </div>
  )
}
