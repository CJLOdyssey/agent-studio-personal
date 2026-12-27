import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { kbApi, type KbDocument } from '../../api/endpoints'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { Icon } from '../../components/ui/icon'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { formatDateTime, formatNumber, formatShortDateTime } from '../../lib/format'
import { ICON_SIZE } from '../../lib/icon_size'
import { SkeletonList } from '../../components/ui/skeleton'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { KbCheck, KbMenu, KbSwitch } from './kb_controls'
import { docStatusLabel, docStatusTone, kbErrorText } from './knowledge_utils'
import { downloadCsv } from '../../lib/download_csv'
import { DocMoveDialog } from './doc_move_dialog'

const PAGE_SIZES = [20, 50, 100] as const

type SortKey = 'name' | 'time'

/** 处理模式列：与基线 html 的 kbDocModeLabel 一致，只区分分块存储与问答对提取。 */
function modeLabel(mode: string | undefined): string {
  return mode === 'qa' ? '问答对提取' : '分块存储'
}

function statusLabel(doc: KbDocument): string {
  if (doc.status === 'failed') return '解析失败'
  if (doc.status === 'indexed' && doc.enabled === false) return '已停用'
  return docStatusLabel(doc.status)
}

function statusClass(doc: KbDocument): string | undefined {
  if (doc.status === 'failed') return styles.statusBadgeFailed
  const tone = docStatusTone(doc.status)
  if (tone === 'green') return styles.statusBadgeReady
  return styles.statusBadgePending
}

interface Props {
  kbId: string
  docs: KbDocument[]
  totalCount: number
  isLoading: boolean
  isError: boolean
  error: unknown
  reindexing: boolean
  hasNextPage: boolean
  isFetchingNextPage: boolean
  query: string
  onRetry: () => void
  onLoadMore: () => void
  onOpenData: (doc: KbDocument) => void
  onChanged: () => void
}

/** 文件表格：勾选、名称、处理模式、分块数、创建/更新时间、状态、启用、行末菜单。 */
export function KbDocumentsTab({
  kbId,
  docs,
  isLoading,
  isError,
  error,
  reindexing,
  hasNextPage,
  isFetchingNextPage,
  query,
  onRetry,
  onLoadMore,
  onOpenData,
  onChanged,
}: Props) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [pageSize, setPageSize] = useState<number>(20)
  const [page, setPage] = useState(1)
  const [sortKey, setSortKey] = useState<SortKey>('time')
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc')
  const [selected, setSelected] = useState<string[]>([])
  const [deleteTarget, setDeleteTarget] = useState<KbDocument | null>(null)
  const [moveTarget, setMoveTarget] = useState<KbDocument | null>(null)
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [renameTarget, setRenameTarget] = useState<KbDocument | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [actionError, setActionError] = useState<string | null>(null)

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    const list = keyword
      ? docs.filter((doc) => doc.name.toLowerCase().includes(keyword))
      : [...docs]
    const factor = sortOrder === 'asc' ? 1 : -1
    list.sort((a, b) => {
      if (sortKey === 'name') return factor * a.name.localeCompare(b.name, 'zh-Hans-CN')
      const left = a.updated_at ?? a.created_at ?? ''
      const right = b.updated_at ?? b.created_at ?? ''
      return factor * left.localeCompare(right)
    })
    return list
  }, [docs, query, sortKey, sortOrder])

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, pageCount)
  const visible = useMemo(
    () => filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [filtered, currentPage, pageSize],
  )

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['kb', kbId] })
    void queryClient.invalidateQueries({ queryKey: ['kb', kbId, 'documents'] })
    void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
    onChanged()
  }

  const toggleMutation = useMutation({
    mutationFn: (doc: KbDocument) =>
      kbApi.updateDocument(doc.id, { enabled: doc.enabled === false }),
    onMutate: () => setActionError(null),
    onSuccess: (updated) => {
      toast(
        updated.enabled === false ? '文件已停用，不再参与检索' : '文件已启用，可被检索命中',
        'success',
      )
      invalidate()
    },
    onError: (err) => setActionError(kbErrorText(err, '更新文件状态失败，请稍后重试')),
  })

  const renameMutation = useMutation({
    mutationFn: (input: { id: string; name: string }) =>
      kbApi.updateDocument(input.id, { name: input.name }),
    onMutate: () => setActionError(null),
    onSuccess: () => {
      toast('文件已重命名', 'success')
      setRenameTarget(null)
      invalidate()
    },
    onError: (err) => setActionError(kbErrorText(err, '重命名失败，请稍后重试')),
  })

  const removeMutation = useMutation({
    mutationFn: (docId: string) => kbApi.deleteDocument(docId),
    onMutate: () => setActionError(null),
    onSuccess: () => {
      toast('文件已删除', 'success')
      setSelected((ids) => ids.filter((id) => id !== removeMutation.variables))
      invalidate()
    },
    onError: (err) => setActionError(kbErrorText(err, '删除文件失败，请稍后重试')),
  })

  const exportMutation = useMutation({
    mutationFn: async (doc: KbDocument) => {
      const rows: Array<Array<string | number | null | undefined>> = [
        ['序号', '内容', '字符数', 'Tokens'],
      ]
      let cursor: string | undefined
      for (let guard = 0; guard < 1000; guard += 1) {
        const page = await kbApi.listChunks(doc.id, { limit: 100, cursor })
        for (const chunk of page.items) {
          rows.push([chunk.seq, chunk.content, Array.from(chunk.content).length, chunk.token_count])
        }
        if (!page.next_cursor) break
        cursor = page.next_cursor
      }
      return { filename: `${doc.name}-分块.csv`, rows }
    },
    onMutate: () => setActionError(null),
    onSuccess: ({ filename, rows }) => {
      downloadCsv(filename, rows)
      toast('已导出分块 CSV', 'success')
    },
    onError: (err) => setActionError(kbErrorText(err, '导出分块失败，请稍后重试')),
  })

  const allVisibleSelected = visible.length > 0 && visible.every((doc) => selected.includes(doc.id))
  const someVisibleSelected = visible.some((doc) => selected.includes(doc.id))

  const toggleAllVisible = (next: boolean) => {
    const ids = visible.map((doc) => doc.id)
    setSelected((current) =>
      next ? Array.from(new Set([...current, ...ids])) : current.filter((id) => !ids.includes(id)),
    )
  }

  const toggleDoc = (doc: KbDocument, next: boolean) => {
    setSelected((current) => (next ? [...current, doc.id] : current.filter((id) => id !== doc.id)))
  }

  const handleRowClick = (doc: KbDocument) => {
    if (selected.length > 0) {
      toggleDoc(doc, !selected.includes(doc.id))
      return
    }
    onOpenData(doc)
  }

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortOrder((order) => (order === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(key)
      setSortOrder(key === 'name' ? 'asc' : 'desc')
    }
    setPage(1)
  }

  const batchDelete = async () => {
    const targets = filtered.filter((doc) => selected.includes(doc.id))
    for (const doc of targets) {
      await removeMutation.mutateAsync(doc.id)
    }
    setSelected([])
    setBatchDeleteOpen(false)
    toast(`已删除 ${formatNumber(targets.length)} 个文件`, 'success')
  }

  const goNextPage = () => {
    if (currentPage < pageCount) {
      setPage(currentPage + 1)
      return
    }
    if (hasNextPage) onLoadMore()
  }

  const sortArrow = (key: SortKey) => (sortKey === key ? (sortOrder === 'asc' ? ' ↑' : ' ↓') : '')

  const needsPager = filtered.length > pageSize || pageCount > 1

  if (isLoading) {
    return <SkeletonList rows={6} variant="table" label="正在加载文件列表…" />
  }

  if (isError) {
    return (
      <div className={styles.bannerError} role="alert">
        <Icon name="alert" size={ICON_SIZE.md} />
        <div className={styles.bannerBody}>
          <span>加载文件列表失败：{kbErrorText(error, '请稍后重试')}</span>
          <div className={styles.bannerActions}>
            <button type="button" className={cn(ui.btn, ui.btnSm, ui.btnOutline)} onClick={onRetry}>
              重试
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (docs.length === 0) {
    return <div className={styles.emptyDocs}>还没有文件，点击右上角「导入文件」开始上传</div>
  }

  if (filtered.length === 0) {
    return <div className={styles.emptyDocs}>没有找到匹配的文件</div>
  }

  return (
    <>
      {actionError && (
        <div className={styles.bannerError} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <span>{actionError}</span>
        </div>
      )}

      <div
        className={styles.tableScroll}
        role="region"
        aria-label="知识库文件列表，可横向滚动"
        tabIndex={0}
      >
        <table className={styles.docTable} aria-label="知识库文件列表">
          <thead>
            <tr>
              <th scope="col" className={styles.docCheck}>
                <KbCheck
                  checked={allVisibleSelected}
                  indeterminate={someVisibleSelected && !allVisibleSelected}
                  label="全选当前页文件"
                  onChange={toggleAllVisible}
                />
              </th>
              <th scope="col">
                <button type="button" className={styles.colSort} onClick={() => toggleSort('name')}>
                  名称{sortArrow('name')}
                </button>
              </th>
              <th scope="col">处理模式</th>
              <th scope="col">分块数</th>
              <th scope="col">
                <button type="button" className={styles.colSort} onClick={() => toggleSort('time')}>
                  创建/更新时间{sortArrow('time')}
                </button>
              </th>
              <th scope="col">状态</th>
              <th scope="col">启用</th>
              <th scope="col" aria-label="操作" />
            </tr>
          </thead>
          <tbody data-long-list="table">
            {visible.map((doc) => {
              const checked = selected.includes(doc.id)
              const ready = doc.status === 'indexed'
              return (
                <tr
                  key={doc.id}
                  data-selected={checked ? 'true' : undefined}
                  onClick={() => handleRowClick(doc)}
                >
                  <td className={styles.docCheck}>
                    <KbCheck
                      checked={checked}
                      label={`选择文件 ${doc.name}`}
                      onChange={(next) => toggleDoc(doc, next)}
                    />
                  </td>
                  <td>
                    <div className={styles.docNameCell}>
                      <span className={styles.docIcon} aria-hidden="true">
                        <Icon name="file" size={ICON_SIZE.md} />
                      </span>
                      <button
                        type="button"
                        className={styles.docNameBtn}
                        title={doc.name}
                        onClick={(event) => {
                          event.stopPropagation()
                          onOpenData(doc)
                        }}
                      >
                        {doc.name}
                      </button>
                    </div>
                  </td>
                  <td>{modeLabel(doc.chunk_mode)}</td>
                  <td>{ready ? formatNumber(doc.chunk_count) : '-'}</td>
                  <td>
                    <div className={styles.docTime}>
                      <span title={formatDateTime(doc.created_at)}>
                        {formatShortDateTime(doc.created_at)}
                      </span>
                      <span title={formatDateTime(doc.updated_at)}>
                        {formatShortDateTime(doc.updated_at ?? doc.created_at)}
                      </span>
                    </div>
                  </td>
                  <td>
                    <span className={cn(styles.statusBadge, statusClass(doc))}>
                      <i className={styles.statusBadgeDot} aria-hidden="true" />
                      {statusLabel(doc)}
                    </span>
                  </td>
                  <td onClick={(event) => event.stopPropagation()}>
                    <KbSwitch
                      checked={doc.enabled !== false}
                      label={`${doc.enabled === false ? '启用' : '停用'}文件 ${doc.name}`}
                      disabled={!ready || reindexing || toggleMutation.isPending}
                      onChange={() => toggleMutation.mutate(doc)}
                    />
                  </td>
                  <td className={styles.docMore} onClick={(event) => event.stopPropagation()}>
                    <KbMenu
                      label={`文件操作 ${doc.name}`}
                      items={[
                        {
                          key: 'rename',
                          label: '重命名',
                          onSelect: () => {
                            setRenameTarget(doc)
                            setRenameValue(doc.name)
                          },
                        },
                        {
                          key: 'export',
                          label: '导出分块',
                          onSelect: () => exportMutation.mutate(doc),
                        },
                        {
                          key: 'move',
                          label: '移动',
                          onSelect: () => setMoveTarget(doc),
                        },
                        {
                          key: 'delete',
                          label: '删除',
                          danger: true,
                          onSelect: () => setDeleteTarget(doc),
                        },
                      ]}
                    />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {(selected.length > 0 || needsPager) && (
        <div className={styles.docFooter}>
          {selected.length > 0 && (
            <span className={styles.docSelection}>
              已选 <b>{formatNumber(selected.length)}</b> 项
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnDanger)}
                disabled={removeMutation.isPending}
                onClick={() => setBatchDeleteOpen(true)}
              >
                批量删除
              </button>
            </span>
          )}
          {needsPager && (
            <div className={styles.docPager}>
              <span>总数: {formatNumber(filtered.length)}</span>
              <button
                type="button"
                className={styles.pagerBtn}
                title="首页"
                disabled={currentPage <= 1}
                onClick={() => setPage(1)}
              >
                |&lt;
              </button>
              <button
                type="button"
                className={styles.pagerBtn}
                title="上一页"
                disabled={currentPage <= 1}
                onClick={() => setPage(currentPage - 1)}
              >
                ‹
              </button>
              <span>
                {currentPage} / {pageCount}
              </span>
              <button
                type="button"
                className={styles.pagerBtn}
                title="下一页"
                disabled={currentPage >= pageCount && !hasNextPage}
                onClick={goNextPage}
              >
                {isFetchingNextPage ? '…' : '›'}
              </button>
              <button
                type="button"
                className={styles.pagerBtn}
                title="末页"
                disabled={currentPage >= pageCount}
                onClick={() => setPage(pageCount)}
              >
                ›|
              </button>
              <select
                className={styles.pagerSize}
                value={pageSize}
                aria-label="每页数量"
                onChange={(event) => {
                  setPageSize(Number(event.target.value))
                  setPage(1)
                }}
              >
                {PAGE_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size} / 页
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {renameTarget && (
        <Modal
          open
          title="重命名"
          busy={renameMutation.isPending}
          onClose={() => setRenameTarget(null)}
          footer={
            <>
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline)}
                onClick={() => setRenameTarget(null)}
              >
                取消
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnPrimary)}
                disabled={renameMutation.isPending || renameValue.trim() === ''}
                onClick={() =>
                  void renameMutation.mutateAsync({
                    id: renameTarget.id,
                    name: renameValue.trim(),
                  })
                }
              >
                确认
              </button>
            </>
          }
        >
          <label className={ui.label} htmlFor="kb-doc-rename">
            文件名称
          </label>
          <input
            id="kb-doc-rename"
            className={ui.input}
            value={renameValue}
            onChange={(event) => setRenameValue(event.target.value)}
          />
        </Modal>
      )}

      <DocMoveDialog
        open={moveTarget !== null}
        document={moveTarget}
        onClose={() => setMoveTarget(null)}
        onMoved={() => {
          toast('文件已移动', 'success')
          invalidate()
        }}
      />

      {deleteTarget && (
        <ConfirmDialog
          open
          title="删除文件"
          confirmLabel="确认删除"
          danger
          onClose={() => setDeleteTarget(null)}
          onConfirm={async () => {
            await removeMutation.mutateAsync(deleteTarget.id)
            setDeleteTarget(null)
          }}
        >
          <p>
            确定删除文件「{deleteTarget.name}」吗？该文件的 {formatNumber(deleteTarget.chunk_count)}{' '}
            个分块与索引将一并清除，且不可恢复。
          </p>
        </ConfirmDialog>
      )}

      {batchDeleteOpen && (
        <ConfirmDialog
          open
          title={`删除已选 ${formatNumber(selected.length)} 个文件`}
          confirmLabel="确认删除"
          danger
          onClose={() => setBatchDeleteOpen(false)}
          onConfirm={batchDelete}
        >
          <p>已选文件的全部内容与索引会一并清除，且不可恢复。</p>
        </ConfirmDialog>
      )}
    </>
  )
}
