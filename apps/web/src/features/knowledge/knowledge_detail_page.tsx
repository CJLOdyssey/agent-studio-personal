import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { jobsApi, kbApi, modelsApi, type KbDocument, type KnowledgeBase } from '../../api/endpoints'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { Icon } from '../../components/ui/icon'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { formatDateTime, formatNumber } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { ChunkPreviewModal } from './chunk_preview_modal'
import { SearchConfigModal } from './search_config_modal'
import { SearchTestPanel } from './search_test_panel'
import { UploadDocumentsModal } from './upload_documents_modal'
import {
  docProgress,
  docStatusLabel,
  docStatusTone,
  formatBytes,
  isUsableModel,
  kbErrorText,
  kbStatusLabel,
  modelName,
  searchModeLabel,
} from './knowledge_utils'
import { ICON_SIZE } from '../../lib/icon_size'

type DetailTab = 'files' | 'search' | 'settings'

const TAB_LABELS: Record<DetailTab, string> = {
  files: '文件',
  search: '搜索测试',
  settings: '设置',
}

function statusBadgeClass(tone: ReturnType<typeof docStatusTone>): string | undefined {
  switch (tone) {
    case 'green':
      return styles.badgeGreen
    case 'amber':
      return styles.badgeAmber
    case 'red':
      return styles.badgeRed
    case 'accent':
      return styles.badgeAccent
    default:
      return styles.badgeGray
  }
}

function initialOf(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? '知'
}

export function KnowledgeDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const tabParam = searchParams.get('tab')
  const tab: DetailTab = tabParam === 'search' || tabParam === 'settings' ? tabParam : 'files'

  const [uploadOpen, setUploadOpen] = useState(false)
  const [chunkDoc, setChunkDoc] = useState<KbDocument | null>(null)
  const [deleteDoc, setDeleteDoc] = useState<KbDocument | null>(null)
  const [deleteKbOpen, setDeleteKbOpen] = useState(false)
  const [docActionError, setDocActionError] = useState<string | null>(null)
  const [downloadingErrorDocId, setDownloadingErrorDocId] = useState<string | null>(null)
  const [docQuery, setDocQuery] = useState('')
  const [docSort, setDocSort] = useState<'updated' | 'name'>('updated')
  const [targetEmbedding, setTargetEmbedding] = useState('')
  const [confirmEmbedding, setConfirmEmbedding] = useState(false)
  const [retryingReindex, setRetryingReindex] = useState(false)
  const [reindexActionError, setReindexActionError] = useState<string | null>(null)
  const [searchConfigOpen, setSearchConfigOpen] = useState(false)

  const kbQuery = useQuery({
    queryKey: ['kb', id],
    queryFn: () => kbApi.get(id!),
    enabled: Boolean(id),
    refetchInterval: (query) => (query.state.data?.status === 'reindexing' ? 1500 : false),
  })
  const kb = kbQuery.data

  const searchConfigQuery = useQuery({
    queryKey: ['kb', id, 'search-config'],
    queryFn: () => kbApi.getSearchConfig(id!),
    enabled: Boolean(id),
  })
  const searchConfig = searchConfigQuery.data

  const modelsQuery = useQuery({
    queryKey: ['models'],
    queryFn: () => modelsApi.listModels(),
  })
  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: () => modelsApi.listProviders(),
  })
  const models = useMemo(() => modelsQuery.data?.items ?? [], [modelsQuery.data])
  const providers = useMemo(() => providersQuery.data?.items ?? [], [providersQuery.data])

  const reindexJobId = kb?.status === 'reindexing' ? (kb.reindex_job_id ?? null) : null
  const jobQuery = useQuery({
    queryKey: ['kb', 'job', reindexJobId],
    queryFn: () => jobsApi.get(reindexJobId!),
    enabled: Boolean(reindexJobId),
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'queued' || status === 'running' ? 1500 : false
    },
  })

  const docsQuery = useInfiniteQuery({
    queryKey: ['kb', id, 'documents'],
    queryFn: ({ pageParam }) =>
      kbApi.listDocuments(id!, {
        limit: 50,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    enabled: Boolean(id),
    refetchInterval: (query) => {
      const pages = query.state.data?.pages ?? []
      const active = pages.some((page) =>
        page.items.some((doc) => doc.status === 'pending' || doc.status === 'processing'),
      )
      return active ? 1500 : false
    },
  })
  const docs = useMemo(
    () => docsQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [docsQuery.data],
  )

  const filteredDocs = useMemo(() => {
    const q = docQuery.trim().toLowerCase()
    const list = q ? docs.filter((doc) => doc.name.toLowerCase().includes(q)) : [...docs]
    list.sort((a, b) => {
      if (docSort === 'name') return a.name.localeCompare(b.name, 'zh-CN')
      return (b.updated_at ?? b.created_at ?? '').localeCompare(a.updated_at ?? a.created_at ?? '')
    })
    return list
  }, [docs, docQuery, docSort])

  const previousStatus = useRef<KnowledgeBase['status'] | null>(null)
  useEffect(() => {
    if (!kb) return
    const previous = previousStatus.current
    if (previous === 'reindexing' && kb.status === 'ready') {
      toast('知识库索引重建完成', 'success')
      void queryClient.invalidateQueries({ queryKey: ['kb', id, 'documents'] })
    }
    previousStatus.current = kb.status
  }, [kb, id, queryClient, toast])

  const embeddingOptions = useMemo(() => {
    if (!kb) return []
    return models.filter(
      (model) =>
        model.type === 'embedding' &&
        model.id !== kb.embedding_model_id &&
        isUsableModel(model, providers),
    )
  }, [kb, models, providers])

  const retryDocMutation = useMutation({
    mutationFn: (docId: string) => kbApi.retryDocument(docId),
    onMutate: () => setDocActionError(null),
    onSuccess: () => {
      toast('已重新提交解析任务', 'success')
      void queryClient.invalidateQueries({ queryKey: ['kb', id] })
      void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
    },
    onError: (error) => setDocActionError(kbErrorText(error, '重试文档失败，请稍后重试')),
  })

  const toggleDocMutation = useMutation({
    mutationFn: (doc: KbDocument) =>
      kbApi.updateDocument(doc.id, { enabled: doc.enabled === false }),
    onMutate: () => setDocActionError(null),
    onSuccess: (updated) => {
      toast(
        updated.enabled === false ? '文档已停用，不再参与检索' : '文档已启用，可被检索命中',
        'success',
      )
      void queryClient.invalidateQueries({ queryKey: ['kb', id] })
      void queryClient.invalidateQueries({ queryKey: ['kb', id, 'documents'] })
      void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
    },
    onError: (error) => setDocActionError(kbErrorText(error, '更新文档状态失败，请稍后重试')),
  })

  const handleDownloadErrorReport = async (doc: KbDocument) => {
    if (downloadingErrorDocId) return
    setDocActionError(null)
    setDownloadingErrorDocId(doc.id)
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
    } catch (error) {
      setDocActionError(kbErrorText(error, '下载错误说明失败，请稍后重试'))
    } finally {
      setDownloadingErrorDocId(null)
    }
  }

  const handleConfirmReindex = async () => {
    if (!kb || !targetEmbedding) return
    setReindexActionError(null)
    const response = await kbApi.reindex(kb.id, {
      embedding_model_id: targetEmbedding,
      confirm: true,
    })
    if ('type' in response) {
      toast('已开始重建索引，重建期间搜索测试暂不可用', 'info')
    } else {
      toast('索引模型已更新', 'success')
    }
    setTargetEmbedding('')
    await queryClient.invalidateQueries({ queryKey: ['kb', id] })
    await queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
  }

  const retryReindex = async () => {
    if (!kb || retryingReindex) return
    setReindexActionError(null)
    setRetryingReindex(true)
    try {
      const response = await kbApi.reindex(kb.id, {
        embedding_model_id: kb.embedding_model_id,
        confirm: true,
      })
      if ('type' in response) {
        toast('已重新提交重建任务', 'info')
      } else {
        toast('索引重建完成', 'success')
      }
      await queryClient.invalidateQueries({ queryKey: ['kb', id] })
      await queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
    } catch (error) {
      setReindexActionError(kbErrorText(error, '重新提交重建任务失败'))
    } finally {
      setRetryingReindex(false)
    }
  }

  if (kbQuery.isLoading) {
    return (
      <div className={styles.page}>
        <div className={styles.stateCard} role="status" aria-busy="true">
          <span className={ui.spinner} aria-hidden="true" />
          <span>正在加载知识库…</span>
        </div>
      </div>
    )
  }

  if (kbQuery.isError || !kb) {
    return (
      <div className={styles.page}>
        <div className={styles.stateCard} role="alert">
          <span className={styles.stateIcon} aria-hidden="true">
            <Icon name="alert" size={ICON_SIZE.xl} />
          </span>
          <h2>知识库加载失败</h2>
          <p>{kbErrorText(kbQuery.error, '知识库不存在或已被删除')}</p>
          <div className={styles.stateActions}>
            <button
              type="button"
              className={cn(ui.btn, ui.btnOutline)}
              onClick={() => void kbQuery.refetch()}
            >
              重试
            </button>
            <button
              type="button"
              className={cn(ui.btn, ui.btnPrimary)}
              onClick={() => navigate('/knowledge')}
            >
              返回知识库列表
            </button>
          </div>
        </div>
      </div>
    )
  }

  const isReindexing = kb.status === 'reindexing'
  const job = jobQuery.data
  const jobFailed = isReindexing && (job?.status === 'failed' || job?.status === 'canceled')
  const jobProgress =
    job?.progress == null ? null : Math.max(0, Math.min(100, Math.round(job.progress)))
  const uploadDisabled = isReindexing

  const setTab = (next: DetailTab) => {
    const nextParams = new URLSearchParams(searchParams)
    if (next === 'files') nextParams.delete('tab')
    else nextParams.set('tab', next)
    setSearchParams(nextParams, { replace: true })
  }

  return (
    <div className={styles.page}>
      <div className={styles.detailHeader}>
        <button type="button" className={styles.backLink} onClick={() => navigate('/knowledge')}>
          <Icon name="arrow-left" size={ICON_SIZE.md} />
          返回知识库
        </button>
        <div className={styles.detailHero}>
          <div className={styles.heroMain}>
            <span className={styles.heroIcon} aria-hidden="true">
              {initialOf(kb.name)}
            </span>
            <div className={styles.heroText}>
              <div className={styles.heroTitleRow}>
                <h1 className={styles.heroTitle}>{kb.name}</h1>
                <span
                  className={cn(
                    styles.badge,
                    kb.status === 'ready' ? styles.badgeGreen : styles.badgeAmber,
                  )}
                >
                  {kbStatusLabel(kb.status)}
                </span>
              </div>
              <p className={styles.heroDesc}>{kb.description?.trim() || '这个知识库还没有介绍'}</p>
            </div>
          </div>
          <div className={styles.heroActions}>
            <button
              type="button"
              className={cn(ui.btn, ui.btnPrimary)}
              onClick={() => setUploadOpen(true)}
              disabled={uploadDisabled}
              title={uploadDisabled ? '知识库正在重建索引，完成后再上传文档' : undefined}
            >
              <Icon name="plus" size={ICON_SIZE.md} />
              上传文档
            </button>
          </div>
        </div>
        <div className={styles.statsRow}>
          <span className={styles.statChip}>
            文档 <b>{formatNumber(kb.document_count)}</b>
          </span>
          <span className={styles.statChip}>
            分段 <b>{formatNumber(kb.chunk_count)}</b>
          </span>
          <span className={styles.statChip}>
            索引模型 <b>{modelName(models, kb.embedding_model_id)}</b>
          </span>
          <span className={styles.statChip}>
            更新时间 <b>{formatDateTime(kb.updated_at)}</b>
          </span>
        </div>
      </div>

      {isReindexing && !jobFailed && (
        <div className={styles.banner} role="status" data-testid="kb-reindex-banner">
          <span className={ui.spinner} aria-hidden="true" />
          <div className={styles.bannerBody}>
            <span className={styles.bannerTitle}>正在重建索引</span>
            <span>
              已将索引模型切换为「{modelName(models, kb.embedding_model_id)}」，正在按新模型
              重新向量化全部文档；重建完成前搜索测试与分块编辑不可用。
              {jobProgress != null ? ` 当前进度 ${jobProgress}%。` : ''}
            </span>
          </div>
        </div>
      )}

      {jobFailed && (
        <div className={styles.bannerError} role="alert" data-testid="kb-reindex-error">
          <Icon name="alert" size={ICON_SIZE.md} />
          <div className={styles.bannerBody}>
            <span className={styles.bannerTitle}>重建索引失败</span>
            <span>
              原因：
              {job?.error_message ||
                (job?.status === 'canceled' ? '重建任务已取消' : 'Worker 未返回具体原因')}
              {job?.error_code ? `（错误码：${job.error_code}）` : ''}
              。原文档与分段仍然保留，可点击重试重新发起重建（不会重复扣费或丢失数据）。
            </span>
            <div className={styles.bannerActions}>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnPrimary)}
                onClick={() => void retryReindex()}
                disabled={retryingReindex}
              >
                {retryingReindex && <span className={ui.spinner} aria-hidden="true" />}
                {retryingReindex ? '提交中…' : '重试重建'}
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                onClick={() => void jobQuery.refetch()}
              >
                刷新任务状态
              </button>
            </div>
          </div>
        </div>
      )}

      {isReindexing && jobQuery.isError && (
        <div className={styles.bannerError} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <div className={styles.bannerBody}>
            <span>暂无法获取重建任务详情：{kbErrorText(jobQuery.error, '查询任务失败')}</span>
            <div className={styles.bannerActions}>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                onClick={() => void jobQuery.refetch()}
              >
                重试查询
              </button>
            </div>
          </div>
        </div>
      )}

      {reindexActionError && (
        <div className={styles.bannerError} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <span>重新提交重建任务失败：{reindexActionError}</span>
        </div>
      )}

      <div className={styles.detailLayout}>
        <section className={styles.mainCard} aria-label="知识库内容">
          <div className={styles.tabs} role="tablist" aria-label="知识库详情视图">
            {(Object.keys(TAB_LABELS) as DetailTab[]).map((item) => (
              <button
                key={item}
                type="button"
                role="tab"
                id={`kb-tab-${item}`}
                aria-selected={tab === item}
                aria-controls={`kb-panel-${item}`}
                tabIndex={tab === item ? 0 : -1}
                className={cn(styles.tab, tab === item && styles.tabActive)}
                onClick={() => setTab(item)}
              >
                {item === 'files'
                  ? `文件（${dbCountLabel(kb.document_count ?? 0, docs.length)}）`
                  : TAB_LABELS[item]}
              </button>
            ))}
          </div>

          {tab === 'files' && (
            <div
              id="kb-panel-files"
              className={styles.tabBody}
              role="tabpanel"
              aria-labelledby="kb-tab-files"
            >
              <div className={styles.sectionHead}>
                <h2 className={styles.sectionTitle}>
                  文件列表
                  <span className={styles.sectionCount}>
                    共 {formatNumber(kb.document_count)} 个文档
                  </span>
                </h2>
                <div className={styles.toolbar}>
                  <div className={styles.searchBox}>
                    <Icon name="search" size={ICON_SIZE.md} className={styles.searchIcon} />
                    <input
                      type="search"
                      className={cn(ui.input, styles.searchInput)}
                      value={docQuery}
                      placeholder="搜索文件名"
                      aria-label="搜索文件名"
                      onChange={(event) => setDocQuery(event.target.value)}
                    />
                  </div>
                  <select
                    className={cn(ui.select, styles.sortSelect)}
                    value={docSort}
                    aria-label="文档排序"
                    onChange={(event) =>
                      setDocSort(event.target.value === 'name' ? 'name' : 'updated')
                    }
                  >
                    <option value="updated">最近更新</option>
                    <option value="name">按名称</option>
                  </select>
                </div>
              </div>

              {docActionError && (
                <div className={styles.bannerError} role="alert">
                  <Icon name="alert" size={ICON_SIZE.md} />
                  <span>{docActionError}</span>
                </div>
              )}

              {docsQuery.isLoading ? (
                <div className={styles.emptyDocs} role="status" aria-busy="true">
                  <span className={ui.spinner} aria-hidden="true" />
                  <span>正在加载文件列表…</span>
                </div>
              ) : docsQuery.isError ? (
                <div className={styles.bannerError} role="alert">
                  <Icon name="alert" size={ICON_SIZE.md} />
                  <div className={styles.bannerBody}>
                    <span>加载文件列表失败：{kbErrorText(docsQuery.error, '请稍后重试')}</span>
                    <div className={styles.bannerActions}>
                      <button
                        type="button"
                        className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                        onClick={() => void docsQuery.refetch()}
                      >
                        重试
                      </button>
                    </div>
                  </div>
                </div>
              ) : docs.length === 0 ? (
                <div className={styles.emptyDocs}>
                  <span className={styles.stateIcon} aria-hidden="true">
                    <Icon name="file" size={ICON_SIZE.lg} />
                  </span>
                  <b>还没有文件</b>
                  <span>
                    {isReindexing
                      ? '知识库正在重建索引，完成后可上传文档'
                      : '点击右上角「上传文档」添加 PDF、Word、Markdown、CSV 等文件'}
                  </span>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnPrimary)}
                    onClick={() => setUploadOpen(true)}
                    disabled={uploadDisabled}
                  >
                    <Icon name="plus" size={ICON_SIZE.md} />
                    上传文档
                  </button>
                </div>
              ) : filteredDocs.length === 0 ? (
                <div className={styles.emptyDocs}>
                  <b>没有找到匹配的文件</b>
                  <span>没有找到与「{docQuery.trim()}」匹配的文件，请调整关键词</span>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnOutline)}
                    onClick={() => setDocQuery('')}
                  >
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
                        <th scope="col">文档</th>
                        <th scope="col">状态</th>
                        <th scope="col">分段数</th>
                        <th scope="col">字符数</th>
                        <th scope="col">更新时间</th>
                        <th scope="col">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredDocs.map((doc) => {
                        const progress = docProgress(doc)
                        const active = doc.status === 'pending' || doc.status === 'processing'
                        return (
                          <tr key={doc.id}>
                            <td>
                              <div className={styles.docNameCell}>
                                <span className={styles.docIcon} aria-hidden="true">
                                  <Icon name="file" size={ICON_SIZE.sm} />
                                </span>
                                <div>
                                  <button
                                    type="button"
                                    className={styles.docNameBtn}
                                    onClick={() => setChunkDoc(doc)}
                                    disabled={(doc.chunk_count ?? 0) <= 0}
                                    title={
                                      (doc.chunk_count ?? 0) > 0 ? '查看分段' : '暂无分段可预览'
                                    }
                                  >
                                    {doc.name}
                                  </button>
                                  <div className={styles.docSub}>
                                    {formatBytes(doc.size_bytes)} ·{' '}
                                    {doc.chunk_mode === 'custom'
                                      ? `自定义分段 ${doc.chunk_size}/${doc.chunk_overlap}`
                                      : doc.chunk_mode === 'qa'
                                        ? '问答对提取'
                                        : '自动分段'}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td>
                              <div className={styles.statusCell}>
                                <div className={styles.statusRow}>
                                  <span
                                    className={cn(
                                      styles.badge,
                                      doc.status === 'indexed' && doc.enabled === false
                                        ? styles.badgeGray
                                        : statusBadgeClass(docStatusTone(doc.status)),
                                    )}
                                  >
                                    {doc.status === 'indexed' && doc.enabled === false
                                      ? '已停用'
                                      : docStatusLabel(doc.status)}
                                  </span>
                                </div>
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
                            <td>{formatNumber(doc.chunk_count)}</td>
                            <td>{formatNumber(doc.char_count)}</td>
                            <td className={styles.cellMuted}>{formatDateTime(doc.updated_at)}</td>
                            <td>
                              <div className={styles.actionRow}>
                                <button
                                  type="button"
                                  className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                                  onClick={() => setChunkDoc(doc)}
                                  disabled={(doc.chunk_count ?? 0) <= 0}
                                >
                                  查看分段
                                </button>
                                {doc.status === 'failed' && (
                                  <>
                                    <button
                                      type="button"
                                      className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                                      onClick={() => void handleDownloadErrorReport(doc)}
                                      disabled={downloadingErrorDocId !== null}
                                    >
                                      {downloadingErrorDocId === doc.id
                                        ? '下载中…'
                                        : '下载错误说明'}
                                    </button>
                                    <button
                                      type="button"
                                      className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                                      onClick={() => retryDocMutation.mutate(doc.id)}
                                      disabled={retryDocMutation.isPending || isReindexing}
                                    >
                                      {retryDocMutation.isPending &&
                                      retryDocMutation.variables === doc.id
                                        ? '重试中…'
                                        : '重试'}
                                    </button>
                                  </>
                                )}
                                <button
                                  type="button"
                                  className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                                  onClick={() => toggleDocMutation.mutate(doc)}
                                  disabled={
                                    doc.status !== 'indexed' ||
                                    isReindexing ||
                                    toggleDocMutation.isPending
                                  }
                                  title={
                                    doc.status !== 'indexed'
                                      ? '仅已索引文档可启用或停用'
                                      : doc.enabled === false
                                        ? '启用后参与检索'
                                        : '停用后不参与检索'
                                  }
                                >
                                  {toggleDocMutation.isPending &&
                                  toggleDocMutation.variables?.id === doc.id
                                    ? doc.enabled === false
                                      ? '启用中…'
                                      : '停用中…'
                                    : doc.enabled === false
                                      ? '启用'
                                      : '停用'}
                                </button>
                                <button
                                  type="button"
                                  className={cn(ui.btn, ui.btnSm, ui.btnDangerLink)}
                                  onClick={() => {
                                    setDocActionError(null)
                                    setDeleteDoc(doc)
                                  }}
                                >
                                  删除
                                </button>
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {docsQuery.hasNextPage && (
                <div className={styles.chunkLoadMore}>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnOutline)}
                    disabled={docsQuery.isFetchingNextPage}
                    onClick={() => void docsQuery.fetchNextPage()}
                  >
                    {docsQuery.isFetchingNextPage ? '加载中…' : '加载更多文档'}
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === 'search' && (
            <div
              id="kb-panel-search"
              className={styles.tabBody}
              role="tabpanel"
              aria-labelledby="kb-tab-search"
            >
              <SearchTestPanel
                kb={kb}
                searchConfig={searchConfig}
                searchConfigLoading={searchConfigQuery.isLoading}
                searchConfigError={searchConfigQuery.isError}
                onOpenConfig={() => setSearchConfigOpen(true)}
                onRetryConfig={() => void searchConfigQuery.refetch()}
              />
            </div>
          )}

          {tab === 'settings' && (
            <div
              id="kb-panel-settings"
              className={styles.tabBody}
              role="tabpanel"
              aria-labelledby="kb-tab-settings"
            >
              <div className={styles.settingsStack}>
                <div className={styles.settingBlock}>
                  <h2 className={styles.settingTitle}>基本信息</h2>
                  <div className={styles.infoGrid}>
                    <div className={styles.infoItem}>
                      <span className={styles.infoLabel}>名称</span>
                      <span className={styles.infoValue}>{kb.name}</span>
                    </div>
                    <div className={styles.infoItem}>
                      <span className={styles.infoLabel}>知识库 ID</span>
                      <span className={cn(styles.infoValue, styles.sideId)}>{kb.id}</span>
                    </div>
                    <div className={styles.infoItem}>
                      <span className={styles.infoLabel}>描述</span>
                      <span className={styles.infoValue}>
                        {kb.description?.trim() || '未填写描述'}
                      </span>
                    </div>
                    <div className={styles.infoItem}>
                      <span className={styles.infoLabel}>创建时间</span>
                      <span className={styles.infoValue}>{formatDateTime(kb.created_at)}</span>
                    </div>
                    <div className={styles.infoItem}>
                      <span className={styles.infoLabel}>文本理解模型</span>
                      <span className={styles.infoValue}>
                        {modelName(models, kb.agent_model_id)}
                      </span>
                    </div>
                    <div className={styles.infoItem}>
                      <span className={styles.infoLabel}>图片理解模型</span>
                      <span className={styles.infoValue}>{modelName(models, kb.vlm_model_id)}</span>
                    </div>
                  </div>
                </div>

                <div className={styles.settingBlock}>
                  <h2 className={styles.settingTitle}>更换嵌入模型</h2>
                  <p className={styles.settingNote}>
                    当前索引模型：{modelName(models, kb.embedding_model_id)}。
                    更换后会创建真实重建任务，按新模型重新向量化全部文档；有文档时必须二次确认，
                    重建期间搜索测试与上传不可用，失败原因会在页面顶部展示并可重试。
                  </p>
                  {embeddingOptions.length === 0 ? (
                    <p className={styles.settingNote}>
                      暂无可更换的嵌入模型。请先在模型服务添加并启用嵌入模型，且确保供应商密钥校验通过。
                      <Link
                        to="/models?type=embedding&from=kb-settings"
                        className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                        style={{ marginLeft: 'var(--as-space-8)' }}
                      >
                        去模型服务添加
                      </Link>
                    </p>
                  ) : (
                    <div className={styles.reindexForm}>
                      <div className={cn(ui.field, styles.reindexSelect)}>
                        <label className={ui.label} htmlFor="kb-target-embedding">
                          新嵌入模型
                        </label>
                        <select
                          id="kb-target-embedding"
                          className={ui.select}
                          value={targetEmbedding}
                          disabled={isReindexing}
                          onChange={(event) => setTargetEmbedding(event.target.value)}
                        >
                          <option value="">请选择新的嵌入模型</option>
                          {embeddingOptions.map((model) => (
                            <option key={model.id} value={model.id}>
                              {model.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <button
                        type="button"
                        className={cn(ui.btn, ui.btnPrimary)}
                        disabled={!targetEmbedding || isReindexing}
                        onClick={() => setConfirmEmbedding(true)}
                      >
                        更换并重建索引
                      </button>
                    </div>
                  )}
                  {isReindexing && (
                    <p className={styles.settingNote}>
                      当前正在重建索引，完成或失败重试前不能再次更换模型。
                    </p>
                  )}
                </div>

                <div className={styles.settingBlock}>
                  <div className={styles.settingsHeaderRow}>
                    <div className={styles.settingsHeaderText}>
                      <h2 className={styles.settingTitle}>搜索配置</h2>
                      <p className={styles.settingNote}>
                        配置搜索方式、引用上限、结果重排与问题优化；保存后立即生效并在刷新后保持。
                      </p>
                    </div>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnOutline)}
                      onClick={() => setSearchConfigOpen(true)}
                      disabled={!searchConfig}
                    >
                      打开搜索配置
                    </button>
                  </div>
                  {searchConfigQuery.isLoading ? (
                    <div className={styles.banner} role="status">
                      <span className={ui.spinner} aria-hidden="true" />
                      <span>正在读取搜索配置…</span>
                    </div>
                  ) : searchConfigQuery.isError ? (
                    <div className={styles.bannerError} role="alert">
                      <Icon name="alert" size={ICON_SIZE.md} />
                      <div className={styles.bannerBody}>
                        <span>
                          搜索配置读取失败：{kbErrorText(searchConfigQuery.error, '请稍后重试')}
                        </span>
                        <div className={styles.bannerActions}>
                          <button
                            type="button"
                            className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                            onClick={() => void searchConfigQuery.refetch()}
                          >
                            重试
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : searchConfig ? (
                    <div className={styles.configSummary} data-testid="kb-search-config-summary">
                      <span className={styles.configSummaryChip}>
                        搜索方式 <b>{searchModeLabel(searchConfig.search_mode)}</b>
                      </span>
                      {searchConfig.search_mode === 'mixed' && (
                        <span className={styles.configSummaryChip}>
                          权重{' '}
                          <b>
                            向量 {(searchConfig.embedding_weight ?? 0.5).toFixed(2)} / 全文{' '}
                            {(1 - (searchConfig.embedding_weight ?? 0.5)).toFixed(2)}
                          </b>
                        </span>
                      )}
                      <span className={styles.configSummaryChip}>
                        结果重排 <b>{searchConfig.using_rerank ? '已开启' : '未开启'}</b>
                      </span>
                      <span className={styles.configSummaryChip}>
                        引用上限 <b>{formatNumber(searchConfig.limit ?? 5000)} tokens</b>
                      </span>
                      <span className={styles.configSummaryChip}>
                        最低相关度 <b>{Number(searchConfig.similarity ?? 0).toFixed(2)}</b>
                      </span>
                      <span className={styles.configSummaryChip}>
                        问题优化 <b>{searchConfig.query_extension ? '已开启' : '未开启'}</b>
                      </span>
                    </div>
                  ) : null}
                </div>

                <div className={styles.dangerZone}>
                  <div className={styles.dangerRow}>
                    <div>
                      <h2 className={styles.dangerTitle}>删除知识库</h2>
                      <p className={styles.dangerNote}>
                        将删除该知识库下的全部文档、分段与测试记录，并取消进行中的索引任务；操作不可恢复。
                      </p>
                    </div>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnDanger)}
                      onClick={() => setDeleteKbOpen(true)}
                    >
                      <Icon name="trash" size={ICON_SIZE.md} />
                      删除知识库
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>

        <aside className={styles.sideCard} aria-label="知识库信息">
          <div className={styles.sideHead}>
            <span className={styles.sideAvatar} aria-hidden="true">
              {initialOf(kb.name)}
            </span>
            <span className={styles.sideName} title={kb.name}>
              {kb.name}
            </span>
          </div>
          <p className={styles.sideDesc}>{kb.description?.trim() || '这个知识库还没有介绍'}</p>
          <div className={styles.divider} />
          <div className={styles.sideField}>
            <span className={styles.sideLabel}>知识库 ID</span>
            <span className={styles.sideId}>{kb.id}</span>
          </div>
          <div className={styles.sideField}>
            <span className={styles.sideLabel}>索引模型（嵌入模型）</span>
            <span className={styles.sideValue}>{modelName(models, kb.embedding_model_id)}</span>
          </div>
          <div className={styles.sideField}>
            <span className={styles.sideLabel}>文本理解模型（对话模型）</span>
            <span className={styles.sideValue}>{modelName(models, kb.agent_model_id)}</span>
          </div>
          <div className={styles.sideField}>
            <span className={styles.sideLabel}>图片理解模型（需视觉能力）</span>
            <span className={styles.sideValue}>{modelName(models, kb.vlm_model_id)}</span>
          </div>
          <div className={styles.divider} />
          <div className={styles.sideField}>
            <span className={styles.sideLabel}>文档 / 分段</span>
            <span className={styles.sideValue}>
              {formatNumber(kb.document_count)} / {formatNumber(kb.chunk_count)}
            </span>
          </div>
        </aside>
      </div>

      {searchConfigOpen && searchConfig && (
        <SearchConfigModal
          kbId={kb.id}
          config={searchConfig}
          models={models}
          providers={providers}
          onClose={() => setSearchConfigOpen(false)}
          onSaved={(updated) => {
            queryClient.setQueryData(['kb', id, 'search-config'], updated)
            void queryClient.invalidateQueries({ queryKey: ['kb', id, 'search-config'] })
            toast('搜索配置已保存', 'success')
            setSearchConfigOpen(false)
          }}
        />
      )}

      {uploadOpen && (
        <UploadDocumentsModal
          kbId={kb.id}
          kbName={kb.name}
          onClose={() => setUploadOpen(false)}
          onChanged={() => {
            void queryClient.invalidateQueries({ queryKey: ['kb', kb.id] })
            void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
          }}
        />
      )}

      {chunkDoc && <ChunkPreviewModal document={chunkDoc} onClose={() => setChunkDoc(null)} />}

      {deleteDoc && (
        <ConfirmDialog
          open
          title="删除文档"
          confirmLabel="确认删除"
          danger
          onClose={() => setDeleteDoc(null)}
          onConfirm={async () => {
            await kbApi.deleteDocument(deleteDoc.id)
            toast(`文档「${deleteDoc.name}」已删除`, 'success')
            await queryClient.invalidateQueries({ queryKey: ['kb', id] })
            await queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
          }}
        >
          <p>
            确定删除文档「{deleteDoc.name}」吗？该文档的 {formatNumber(deleteDoc.chunk_count)}{' '}
            个分段与索引将一并清除，且不可恢复。
          </p>
        </ConfirmDialog>
      )}

      {confirmEmbedding && (
        <ConfirmDialog
          open
          title="更换嵌入模型？"
          confirmLabel="确认更换"
          onClose={() => setConfirmEmbedding(false)}
          onConfirm={handleConfirmReindex}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--as-space-8)' }}>
            <p style={{ margin: 0 }}>
              将嵌入模型从「{modelName(models, kb.embedding_model_id)}」更换为「
              {modelName(models, targetEmbedding)}」。
            </p>
            <p style={{ margin: 0, color: 'var(--as-color-text-muted)' }}>
              {(kb.document_count ?? 0) > 0
                ? `该知识库有 ${formatNumber(kb.document_count)} 个文档，确认后会立即创建重建任务，按新模型重新向量化全部文档。重建期间搜索测试与上传不可用，失败时会展示原因并可重试。`
                : '当前知识库还没有文档，确认后会立即更新索引模型，不会创建重建任务。'}
            </p>
          </div>
        </ConfirmDialog>
      )}

      {deleteKbOpen && (
        <ConfirmDialog
          open
          title="删除知识库"
          confirmLabel="确认删除"
          danger
          onClose={() => setDeleteKbOpen(false)}
          onConfirm={async () => {
            await kbApi.remove(kb.id)
            toast(`知识库「${kb.name}」已删除`, 'success')
            await queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
            navigate('/knowledge', { replace: true })
          }}
        >
          <p>
            确定删除知识库「{kb.name}」吗？其中的 {formatNumber(kb.document_count)} 个文档与{' '}
            {formatNumber(kb.chunk_count)}{' '}
            个分段会一并删除，进行中的解析/重建任务会被取消，且不可恢复。
          </p>
        </ConfirmDialog>
      )}
    </div>
  )
}

function dbCountLabel(total: number, loaded: number): string {
  if (total === loaded) return formatNumber(total)
  return `${formatNumber(total)}${loaded > 0 && loaded < total ? `/${formatNumber(loaded)}` : ''}`
}
