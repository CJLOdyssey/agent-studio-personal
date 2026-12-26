import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { kbApi, type KbDocument } from '../../api/endpoints'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { Icon } from '../../components/ui/icon'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { formatDateTime, formatNumber, formatShortDateTime } from '../../lib/format'
import { ICON_SIZE } from '../../lib/icon_size'
import { SkeletonList } from '../../components/ui/skeleton'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { KbCheck, KbMenu, KbSwitch } from './kb_controls'
import {
  docProgress,
  docStatusLabel,
  docStatusTone,
  formatBytes,
  kbErrorText,
} from './knowledge_utils'
import { formatLocale } from '../../i18n'

const PAGE_SIZES = [20, 50, 100] as const

function chunkModeLabel(mode: string | undefined): string {
  if (mode === 'custom') return '自定义分段'
  if (mode === 'qa') return '问答对提取'
  return '自动分段'
}

function sourceLabel(source: string): string {
  if (source === 'blank') return '自定义文本'
  if (source === 'csv_import') return '模板导入'
  if (source === 'backup_import') return '备份导入'
  return '本地上传'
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
  onRetry: () => void
  onLoadMore: () => void
  onOpenData: (doc: KbDocument) => void
  onChanged: () => void
}

/** 文件 tab：勾选批量、9 列表格、分页与行内菜单。 */
export function KbDocumentsTab({
  kbId,
  docs,
  totalCount,
  isLoading,
  isError,
  error,
  reindexing,
  hasNextPage,
  isFetchingNextPage,
  onRetry,
  onLoadMore,
  onOpenData,
  onChanged,
}: Props) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [query, setQuery] = useState('')
  const [pageSize, setPageSize] = useState<number>(20)
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string[]>([])
  const [deleteTarget, setDeleteTarget] = useState<KbDocument | null>(null)
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = q ? docs.filter((doc) => doc.name.toLowerCase().includes(q)) : [...docs]
    list.sort((a, b) =>
      (b.updated_at ?? b.created_at ?? '').localeCompare(
        a.updated_at ?? a.created_at ?? '',
        formatLocale(),
      ),
    )
    return list
  }, [docs, query])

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

  const retryMutation = useMutation({
    mutationFn: (docId: string) => kbApi.retryDocument(docId),
    onMutate: () => setActionError(null),
    onSuccess: () => {
      toast('已重新提交解析任务', 'success')
      invalidate()
    },
    onError: (err) => setActionError(kbErrorText(err, '重试文件失败，请稍后重试')),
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

  const handleDownloadReport = async (doc: KbDocument) => {
    if (downloadingId) return
    setActionError(null)
    setDownloadingId(doc.id)
    try {
      const report = await kbApi.documentErrorReport(doc.id)
      const blob = new Blob([report.text], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = report.filename ?? `document-error-${doc.id}.md`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
    } catch (err) {
      setActionError(kbErrorText(err, '下载错误说明失败，请稍后重试'))
    } finally {
      setDownloadingId(null)
    }
  }

  const allVisibleSelected = visible.length > 0 && visible.every((doc) => selected.includes(doc.id))

  const toggleAllVisible = (next: boolean) => {
    const ids = visible.map((doc) => doc.id)
    setSelected((current) =>
      next ? Array.from(new Set([...current, ...ids])) : current.filter((id) => !ids.includes(id)),
    )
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

  return (
    <div className={styles.tabBody}>
      <div className={styles.tableToolbar}>
        <div className={styles.searchBox}>
          <Icon name="search" size={ICON_SIZE.md} className={styles.searchIcon} />
          <input
            type="search"
            className={cn(ui.input, styles.searchInput)}
            value={query}
            placeholder="搜索文件名称"
            aria-label="搜索文件名称"
            onChange={(event) => {
              setQuery(event.target.value)
              setPage(1)
            }}
          />
        </div>
        <span className={styles.tableCount}>共 {formatNumber(totalCount)} 个文件</span>
      </div>

      {actionError && (
        <div className={styles.bannerError} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <span>{actionError}</span>
        </div>
      )}

      {isLoading ? (
        <SkeletonList rows={6} variant="table" label="正在加载文件列表…" />
      ) : isError ? (
        <div className={styles.bannerError} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <div className={styles.bannerBody}>
            <span>加载文件列表失败：{kbErrorText(error, '请稍后重试')}</span>
            <div className={styles.bannerActions}>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                onClick={onRetry}
              >
                重试
              </button>
            </div>
          </div>
        </div>
      ) : docs.length === 0 ? (
        <div className={styles.emptyDocs}>
          <b>暂无文件</b>
          <span>点击右上角「导入文件」添加 PDF、Word、Markdown、CSV 等文件。</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className={styles.emptyDocs}>
          <b>没有找到匹配的文件</b>
          <span>没有找到与「{query.trim()}」匹配的文件，请调整关键词。</span>
          <button type="button" className={cn(ui.btn, ui.btnOutline)} onClick={() => setQuery('')}>
            清除搜索
          </button>
        </div>
      ) : (
        <div
          className={styles.tableScroll}
          role="region"
          aria-label="知识库文件列表，可横向滚动"
          tabIndex={0}
        >
          <table className={styles.docTable} aria-label="知识库文件列表">
            <thead>
              <tr>
                <th scope="col" className={styles.checkCol}>
                  <KbCheck
                    checked={allVisibleSelected}
                    label="全选当前页文件"
                    onChange={toggleAllVisible}
                  />
                </th>
                <th scope="col">文件名称</th>
                <th scope="col">处理模式</th>
                <th scope="col">分块数</th>
                <th scope="col">创建时间</th>
                <th scope="col">更新时间</th>
                <th scope="col">状态</th>
                <th scope="col">启用</th>
                <th scope="col" className={styles.actionCol}>
                  操作
                </th>
              </tr>
            </thead>
            <tbody data-long-list="table">
              {visible.map((doc) => {
                const progress = docProgress(doc)
                const active = doc.status === 'pending' || doc.status === 'processing'
                const checked = selected.includes(doc.id)
                return (
                  <tr key={doc.id} className={checked ? styles.rowSelected : undefined}>
                    <td className={styles.checkCol}>
                      <KbCheck
                        checked={checked}
                        label={`选择文件 ${doc.name}`}
                        onChange={(next) =>
                          setSelected((current) =>
                            next ? [...current, doc.id] : current.filter((id) => id !== doc.id),
                          )
                        }
                      />
                    </td>
                    <td>
                      <div className={styles.docNameCell}>
                        <span className={styles.docIcon} aria-hidden="true">
                          <Icon name="file" size={ICON_SIZE.sm} />
                        </span>
                        <div>
                          <button
                            type="button"
                            className={styles.docNameBtn}
                            onClick={() => onOpenData(doc)}
                          >
                            {doc.name}
                          </button>
                          <div className={styles.docSub}>
                            {sourceLabel(doc.source_type ?? 'upload')} ·{' '}
                            {formatBytes(doc.size_bytes)}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className={styles.cellMuted}>{chunkModeLabel(doc.chunk_mode)}</td>
                    <td>{formatNumber(doc.chunk_count)}</td>
                    <td className={styles.cellMuted} title={formatDateTime(doc.created_at)}>
                      {formatShortDateTime(doc.created_at)}
                    </td>
                    <td className={styles.cellMuted} title={formatDateTime(doc.updated_at)}>
                      {formatShortDateTime(doc.updated_at)}
                    </td>
                    <td>
                      <div className={styles.statusCell}>
                        <span
                          className={cn(
                            styles.statusDot,
                            docStatusTone(doc.status) === 'green' && styles.statusDotGreen,
                            docStatusTone(doc.status) === 'amber' && styles.statusDotAmber,
                            docStatusTone(doc.status) === 'red' && styles.statusDotRed,
                          )}
                          aria-hidden="true"
                        />
                        <span className={styles.statusText}>
                          {doc.status === 'indexed' && doc.enabled === false
                            ? '已停用'
                            : docStatusLabel(doc.status)}
                        </span>
                        {active && (
                          <div className={styles.progressWrap}>
                            <span className={styles.progressBar} aria-hidden="true">
                              <span
                                className={styles.progressFill}
                                style={{ width: `${Math.max(3, progress)}%` }}
                              />
                            </span>
                            <span className={styles.progressText}>{progress}%</span>
                          </div>
                        )}
                        {doc.status === 'failed' && (
                          <span className={styles.errorDetail} role="alert">
                            {doc.error_message || '解析失败'}
                            {doc.error_code ? `（${doc.error_code}）` : ''}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <KbSwitch
                        checked={doc.enabled !== false}
                        label={`${doc.enabled === false ? '启用' : '停用'}文件 ${doc.name}`}
                        disabled={
                          doc.status !== 'indexed' || reindexing || toggleMutation.isPending
                        }
                        onChange={() => toggleMutation.mutate(doc)}
                      />
                    </td>
                    <td className={styles.actionCol}>
                      <KbMenu
                        label={`文件操作 ${doc.name}`}
                        items={[
                          {
                            key: 'data',
                            label: '查看数据',
                            onSelect: () => onOpenData(doc),
                          },
                          {
                            key: 'retry',
                            label: '重新解析',
                            disabled: reindexing || active,
                            disabledReason: reindexing ? '知识库正在重建索引' : '解析进行中',
                            onSelect: () => retryMutation.mutate(doc.id),
                          },
                          {
                            key: 'report',
                            label: '下载错误说明',
                            disabled: doc.status !== 'failed',
                            disabledReason: '仅解析失败的文件可下载错误说明',
                            onSelect: () => void handleDownloadReport(doc),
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
      )}

      {docs.length > 0 && (
        <div className={styles.pager}>
          {selected.length > 0 ? (
            <span className={styles.selectBar}>
              已选 {formatNumber(selected.length)} 项
              <button
                type="button"
                className={styles.selectBarLink}
                onClick={() => setSelected([])}
              >
                取消选择
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnDanger)}
                disabled={removeMutation.isPending}
                onClick={() => setBatchDeleteOpen(true)}
              >
                删除
              </button>
            </span>
          ) : (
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
          )}
          <div className={styles.pagerButtons}>
            {hasNextPage && (
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                disabled={isFetchingNextPage}
                onClick={onLoadMore}
              >
                {isFetchingNextPage ? '加载中…' : '加载更多'}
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
      )}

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
    </div>
  )
}
