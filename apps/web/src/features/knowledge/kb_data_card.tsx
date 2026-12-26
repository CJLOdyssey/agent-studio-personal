import { useMemo, useState } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { kbApi, type KbChunk, type KbDocument } from '../../api/endpoints'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { Icon } from '../../components/ui/icon'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { formatDateTime, formatNumber } from '../../lib/format'
import { ICON_SIZE } from '../../lib/icon_size'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { KbMenu } from './kb_controls'
import { docStatusLabel, docStatusTone, formatBytes, kbErrorText } from './knowledge_utils'
import { SkeletonList } from '../../components/ui/skeleton'

const PAGE_SIZES = [20, 50, 100] as const

const SOURCE_LABELS: Record<string, string> = {
  upload: '本地上传',
  blank: '自定义文本',
  csv_import: '模板导入',
  backup_import: '备份导入',
}

function chunkModeLabel(mode: string | undefined): string {
  if (mode === 'custom') return '自定义分段'
  if (mode === 'qa') return '问答对提取'
  return '自动分段'
}

function csvCell(value: string | number | null | undefined): string {
  const text = value == null ? '' : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function downloadCsv(filename: string, rows: Array<Array<string | number | null | undefined>>) {
  const body = rows.map((row) => row.map(csvCell).join(',')).join('\r\n')
  const blob = new Blob([`\uFEFF${body}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

interface Props {
  kbId: string
  kbName: string
  document: KbDocument
  reindexing: boolean
  onBack: () => void
  onDeleted: () => void
}

/** 单文件整页数据详情：分块增删改、导出、元数据。 */
export function KbDataCard({ kbId, kbName, document, reindexing, onBack, onDeleted }: Props) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [pageSize, setPageSize] = useState<number>(20)
  const [page, setPage] = useState(1)
  const [filter, setFilter] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [insertOpen, setInsertOpen] = useState(false)
  const [insertDraft, setInsertDraft] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<KbChunk | null>(null)
  const [removeDocOpen, setRemoveDocOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameDraft, setRenameDraft] = useState(document.name)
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

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, pageCount)
  const visible = useMemo(
    () => filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [filtered, currentPage, pageSize],
  )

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
      setEditingId(null)
      invalidate()
    },
    onError: (error) => setActionError(kbErrorText(error, '更新分块失败，请稍后重试')),
  })

  const deleteChunkMutation = useMutation({
    mutationFn: (id: string) => kbApi.deleteChunk(id),
    onSuccess: () => {
      toast('分块已删除', 'success')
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

  const renameMutation = useMutation({
    mutationFn: (name: string) => kbApi.updateDocument(document.id, { name }),
    onSuccess: () => {
      toast('文件已重命名', 'success')
      setRenameOpen(false)
      invalidate()
    },
    onError: (error) => setActionError(kbErrorText(error, '重命名失败，请稍后重试')),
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

  const metaRows: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: '集合 ID', value: document.kb_id, mono: true },
    { label: '来源', value: SOURCE_LABELS[document.source_type ?? 'upload'] ?? '未知' },
    { label: '文件名称', value: document.name },
    { label: '来源大小', value: formatBytes(document.size_bytes) },
    { label: '创建时间', value: formatDateTime(document.created_at) },
    { label: '更新时间', value: formatDateTime(document.updated_at) },
    { label: 'PDF 增强解析', value: '未记录' },
    {
      label: '原文长度',
      value: `${formatNumber(document.char_count)} 字符`,
    },
    { label: '处理模式', value: chunkModeLabel(document.chunk_mode) },
    { label: '将标题加入索引', value: '未记录' },
    {
      label: '分块大小',
      value:
        document.chunk_mode === 'custom'
          ? `${formatNumber(document.chunk_size)} / 重叠 ${formatNumber(document.chunk_overlap)}`
          : '自动',
    },
    {
      label: '索引大小',
      value: chunks[0]?.embedding_dim
        ? `${formatNumber(chunks[0].embedding_dim)} 维 × ${formatNumber(indexedCount)}`
        : '未记录',
    },
  ]

  const statusTone = docStatusTone(document.status)

  return (
    <div className={styles.dataPage}>
      <div className={styles.dataHeader}>
        <button type="button" className={styles.backLink} onClick={onBack}>
          <Icon name="arrow-left" size={ICON_SIZE.md} />
          返回
        </button>
        <nav className={styles.breadcrumb} aria-label="面包屑">
          <span className={styles.breadcrumbMuted}>{kbName}</span>
          <span className={styles.breadcrumbSep}>/</span>
          <span className={styles.breadcrumbCurrent}>{document.name}</span>
        </nav>
      </div>

      <div className={styles.dataLayout}>
        <section className={styles.dataMain} aria-label="文档分块数据">
          <div className={styles.dataTitleRow}>
            <span
              className={cn(
                styles.statusDot,
                statusTone === 'green' && styles.statusDotGreen,
                statusTone === 'amber' && styles.statusDotAmber,
                statusTone === 'red' && styles.statusDotRed,
              )}
              aria-hidden="true"
            />
            <h1 className={styles.dataTitle}>{document.name}</h1>
            <span className={styles.dataStatus}>{docStatusLabel(document.status)}</span>
            <div className={styles.dataTools}>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                onClick={exportChunks}
              >
                导出分块
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                onClick={() => setInsertOpen(true)}
                disabled={reindexing}
              >
                插入
              </button>
              <KbMenu
                label="更多文档操作"
                items={[
                  {
                    key: 'rename',
                    label: '重命名文件',
                    disabled: reindexing,
                    disabledReason: '知识库正在重建索引',
                    onSelect: () => {
                      setRenameDraft(document.name)
                      setRenameOpen(true)
                    },
                  },
                  {
                    key: 'retry',
                    label: '重新解析',
                    disabled: reindexing,
                    disabledReason: '知识库正在重建索引',
                    onSelect: () => {
                      void kbApi.retryDocument(document.id).then(invalidate)
                    },
                  },
                  {
                    key: 'delete',
                    label: '删除文件',
                    danger: true,
                    onSelect: () => setRemoveDocOpen(true),
                  },
                ]}
              />
            </div>
          </div>

          <div className={styles.dataCountRow}>
            <span>
              {formatNumber(chunks.length)} 组数据，{formatNumber(indexedCount)} 组索引
            </span>
            <div className={styles.searchBox}>
              <Icon name="search" size={ICON_SIZE.md} className={styles.searchIcon} />
              <input
                type="search"
                className={cn(ui.input, styles.searchInput)}
                value={filter}
                placeholder="搜索相关数据"
                aria-label="搜索相关数据"
                onChange={(event) => {
                  setFilter(event.target.value)
                  setPage(1)
                }}
              />
            </div>
          </div>

          {actionError && (
            <div className={styles.bannerError} role="alert">
              <Icon name="alert" size={ICON_SIZE.md} />
              <span>{actionError}</span>
            </div>
          )}

          {chunksQuery.isLoading ? (
            <SkeletonList rows={4} label="正在加载分块…" />
          ) : chunksQuery.isError ? (
            <div className={styles.bannerError} role="alert">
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
            <>
              <ul className={styles.chunkList}>
                {visible.map((chunk) => (
                  <li key={chunk.id} className={styles.chunkItem}>
                    <div className={styles.chunkHead}>
                      <span className={styles.chunkSeq}>#{chunk.seq}</span>
                      <span className={styles.chunkToken}>
                        {formatNumber(chunk.token_count)} tokens
                      </span>
                      {chunk.embedding_model_id && (
                        <span className={styles.chunkIndexed}>已索引</span>
                      )}
                      <span className={styles.chunkActions}>
                        <button
                          type="button"
                          className={styles.iconButton}
                          aria-label={`编辑分块 ${chunk.seq}`}
                          title="编辑"
                          disabled={reindexing}
                          onClick={() => {
                            setEditingId(chunk.id)
                            setEditDraft(chunk.content)
                          }}
                        >
                          <Icon name="edit" size={ICON_SIZE.sm} />
                        </button>
                        <button
                          type="button"
                          className={cn(styles.iconButton, styles.iconButtonDanger)}
                          aria-label={`删除分块 ${chunk.seq}`}
                          title="删除"
                          disabled={reindexing}
                          onClick={() => setDeleteTarget(chunk)}
                        >
                          <Icon name="trash" size={ICON_SIZE.sm} />
                        </button>
                      </span>
                    </div>
                    {editingId === chunk.id ? (
                      <div className={styles.chunkEditor}>
                        <textarea
                          className={cn(ui.textarea, styles.chunkTextarea)}
                          value={editDraft}
                          aria-label={`编辑分块 ${chunk.seq} 内容`}
                          onChange={(event) => setEditDraft(event.target.value)}
                        />
                        <div className={styles.chunkEditorActions}>
                          <button
                            type="button"
                            className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                            onClick={() => setEditingId(null)}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className={cn(ui.btn, ui.btnSm, ui.btnPrimary)}
                            disabled={
                              updateChunkMutation.isPending ||
                              editDraft.trim() === chunk.content.trim() ||
                              editDraft.trim() === ''
                            }
                            onClick={() =>
                              updateChunkMutation.mutate({ id: chunk.id, content: editDraft })
                            }
                          >
                            {updateChunkMutation.isPending ? '保存中…' : '保存'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className={styles.chunkText}>{chunk.content}</p>
                    )}
                  </li>
                ))}
              </ul>

              <div className={styles.pager}>
                <span className={styles.pagerInfo}>
                  共 {formatNumber(filtered.length)} 条 · 每页
                  <select
                    className={cn(ui.select, styles.pageSizeSelect)}
                    value={pageSize}
                    aria-label="每页条数"
                    onChange={(event) => {
                      setPageSize(Number(event.target.value))
                      setPage(1)
                    }}
                  >
                    {PAGE_SIZES.map((size) => (
                      <option key={size} value={size}>
                        {size}
                      </option>
                    ))}
                  </select>
                </span>
                <div className={styles.pagerButtons}>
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
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                    disabled={currentPage <= 1}
                    onClick={() => setPage(currentPage - 1)}
                  >
                    上一页
                  </button>
                  <span className={styles.pagerPage}>
                    {currentPage} / {pageCount}
                  </span>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                    disabled={currentPage >= pageCount}
                    onClick={() => setPage(currentPage + 1)}
                  >
                    下一页
                  </button>
                </div>
              </div>
            </>
          )}
        </section>

        <aside className={styles.metaCard} aria-label="元数据">
          <h2 className={styles.metaTitle}>元数据</h2>
          <dl className={styles.metaList}>
            {metaRows.map((row) => (
              <div key={row.label} className={styles.metaRow}>
                <dt className={styles.metaLabel}>{row.label}</dt>
                <dd className={cn(styles.metaValue, row.mono && styles.metaMono)}>{row.value}</dd>
              </div>
            ))}
          </dl>
        </aside>
      </div>

      {insertOpen && (
        <Modal
          open
          title="插入分块"
          description="新分块会追加到文档末尾，并进入索引队列。"
          size="lg"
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
            分块内容
          </label>
          <textarea
            id="kb-insert-chunk"
            className={cn(ui.textarea, styles.chunkTextarea)}
            value={insertDraft}
            onChange={(event) => setInsertDraft(event.target.value)}
          />
        </Modal>
      )}

      {renameOpen && (
        <Modal
          open
          title="重命名文件"
          description="重命名只影响展示名称，已生成的分块与索引保持不变。"
          busy={renameMutation.isPending}
          onClose={() => setRenameOpen(false)}
          footer={
            <>
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline)}
                onClick={() => setRenameOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnPrimary)}
                disabled={
                  renameMutation.isPending ||
                  renameDraft.trim() === '' ||
                  renameDraft.trim() === document.name
                }
                onClick={() => renameMutation.mutate(renameDraft.trim())}
              >
                {renameMutation.isPending ? '保存中…' : '保存'}
              </button>
            </>
          }
        >
          <label className={ui.label} htmlFor="kb-rename-doc">
            文件名称
          </label>
          <input
            id="kb-rename-doc"
            className={ui.input}
            value={renameDraft}
            onChange={(event) => setRenameDraft(event.target.value)}
          />
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          open
          title="删除分块"
          confirmLabel="确认删除"
          danger
          onClose={() => setDeleteTarget(null)}
          onConfirm={async () => {
            await deleteChunkMutation.mutateAsync(deleteTarget.id)
            setDeleteTarget(null)
          }}
        >
          <p>确定删除分块 #{deleteTarget.seq} 吗？删除后该段内容不再参与检索，且不可恢复。</p>
        </ConfirmDialog>
      )}

      {removeDocOpen && (
        <ConfirmDialog
          open
          title="删除文件"
          confirmLabel="确认删除"
          danger
          onClose={() => setRemoveDocOpen(false)}
          onConfirm={async () => {
            await kbApi.deleteDocument(document.id)
            toast(`文件「${document.name}」已删除`, 'success')
            invalidate()
            setRemoveDocOpen(false)
            onDeleted()
          }}
        >
          <p>
            确定删除文件「{document.name}」吗？该文件的 {formatNumber(document.chunk_count)}{' '}
            个分块与索引将一并清除，且不可恢复。
          </p>
        </ConfirmDialog>
      )}
    </div>
  )
}
