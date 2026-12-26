import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  jobsApi,
  kbApi,
  modelsApi,
  type KBFolder,
  type KbDocument,
  type KnowledgeBase,
} from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { formatNumber } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { SearchConfigModal } from './search_config_modal'
import { SearchTestPanel } from './search_test_panel'
import { UploadDocumentsModal } from './upload_documents_modal'
import { KbDocumentsTab } from './kb_documents_tab'
import { KbInfoCard } from './kb_info_card'
import { KbMenu } from './kb_controls'
import { KbDataCard } from './kb_data_card'
import {
  docStatusLabel,
  isUsableModel,
  kbErrorText,
  kbStatusLabel,
  modelName,
} from './knowledge_utils'
import { ICON_SIZE } from '../../lib/icon_size'
import { SkeletonList } from '../../components/ui/skeleton'

type DetailTab = 'files' | 'search'

function initialOf(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? '知'
}

export function KnowledgeDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const tab: DetailTab = searchParams.get('tab') === 'search' ? 'search' : 'files'
  const dataDocId = searchParams.get('doc')

  const [uploadOpen, setUploadOpen] = useState(false)
  const [searchConfigOpen, setSearchConfigOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [moveOpen, setMoveOpen] = useState(false)
  const [moveTarget, setMoveTarget] = useState<string>('root')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const [targetEmbedding, setTargetEmbedding] = useState('')
  const [confirmEmbedding, setConfirmEmbedding] = useState(false)
  const [retryingReindex, setRetryingReindex] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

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

  const modelsQuery = useQuery({ queryKey: ['models'], queryFn: () => modelsApi.listModels() })
  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: () => modelsApi.listProviders(),
  })
  const models = useMemo(() => modelsQuery.data?.items ?? [], [modelsQuery.data])
  const providers = useMemo(() => providersQuery.data?.items ?? [], [providersQuery.data])

  const agentsQuery = useQuery({
    queryKey: ['kb', id, 'agents'],
    queryFn: () => kbApi.listAgents(id!),
    enabled: Boolean(id),
  })
  const agentNames = useMemo(
    () => (agentsQuery.data?.items ?? []).map((item) => item.name ?? '未命名应用'),
    [agentsQuery.data],
  )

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
      kbApi.listDocuments(id!, { limit: 50, ...(pageParam ? { cursor: pageParam } : {}) }),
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

  const dataDocQuery = useQuery({
    queryKey: ['kb', id, 'document', dataDocId],
    queryFn: () => kbApi.getDocument(dataDocId!),
    enabled: Boolean(dataDocId),
  })

  const foldersQuery = useQuery({
    queryKey: ['kb-folders'],
    queryFn: () => kbApi.listFolders(),
    enabled: moveOpen,
  })

  const invalidateKb = () => {
    void queryClient.invalidateQueries({ queryKey: ['kb', id] })
    void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
  }

  const patchKbMutation = useMutation({
    mutationFn: (body: Parameters<typeof kbApi.update>[1]) => kbApi.update(id!, body),
    onMutate: () => setActionError(null),
    onSuccess: (updated) => {
      queryClient.setQueryData(['kb', id], updated)
      invalidateKb()
    },
    onError: (error) => setActionError(kbErrorText(error, '更新知识库失败，请稍后重试')),
  })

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

  const setParam = (mutate: (params: URLSearchParams) => void) => {
    const next = new URLSearchParams(searchParams)
    mutate(next)
    setSearchParams(next, { replace: true })
  }

  const handleConfirmReindex = async () => {
    if (!kb || !targetEmbedding) return
    setActionError(null)
    const response = await kbApi.reindex(kb.id, {
      embedding_model_id: targetEmbedding,
      confirm: true,
    })
    if ('type' in response) {
      toast('已开始重建索引，重建期间测试与导入暂不可用', 'info')
    } else {
      toast('索引模型已更新', 'success')
    }
    setTargetEmbedding('')
    setConfirmEmbedding(false)
    invalidateKb()
  }

  const retryReindex = async () => {
    if (!kb || retryingReindex) return
    setActionError(null)
    setRetryingReindex(true)
    try {
      const response = await kbApi.reindex(kb.id, {
        embedding_model_id: kb.embedding_model_id,
        confirm: true,
      })
      if ('type' in response) toast('已重新提交重建任务', 'info')
      else toast('索引重建完成', 'success')
      invalidateKb()
    } catch (error) {
      setActionError(kbErrorText(error, '重新提交重建任务失败'))
    } finally {
      setRetryingReindex(false)
    }
  }

  if (kbQuery.isLoading) {
    return (
      <div className={styles.page}>
        <SkeletonList rows={4} variant="detail" label="正在加载知识库…" />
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
  const folders: KBFolder[] = foldersQuery.data?.items ?? []

  if (dataDocId && dataDocQuery.data) {
    return (
      <div className={styles.page}>
        <KbDataCard
          kbId={kb.id}
          kbName={kb.name}
          document={dataDocQuery.data}
          reindexing={isReindexing}
          onBack={() => setParam((params) => params.delete('doc'))}
          onDeleted={() => setParam((params) => params.delete('doc'))}
        />
      </div>
    )
  }

  const exportDocList = () => {
    const rows: string[][] = [['文件名称', '状态', '分块数', '创建时间', '更新时间']]
    for (const doc of docs) {
      rows.push([
        doc.name,
        doc.status === 'indexed' && doc.enabled === false ? '已停用' : docStatusLabel(doc.status),
        String(doc.chunk_count ?? 0),
        doc.created_at ?? '',
        doc.updated_at ?? '',
      ])
    }
    const body = rows
      .map((row) =>
        row.map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(','),
      )
      .join('\r\n')
    const blob = new Blob([`\uFEFF${body}`], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${kb.name}-文件清单.csv`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(url)
    toast('已导出文件清单', 'success')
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
                    styles.statusDot,
                    kb.status === 'ready' ? styles.statusDotGreen : styles.statusDotAmber,
                  )}
                  aria-hidden="true"
                />
                <span className={styles.heroStatus}>{kbStatusLabel(kb.status)}</span>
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
              title={uploadDisabled ? '知识库正在重建索引，完成后再导入文件' : undefined}
            >
              <Icon name="plus" size={ICON_SIZE.md} />
              导入文件
            </button>
            <KbMenu
              label="知识库操作"
              items={[
                {
                  key: 'edit',
                  label: '编辑信息',
                  onSelect: () => {
                    setEditName(kb.name)
                    setEditDesc(kb.description ?? '')
                    setEditOpen(true)
                  },
                },
                {
                  key: 'move',
                  label: '移动到文件夹',
                  onSelect: () => {
                    setMoveTarget(kb.folder_id ?? 'root')
                    setMoveOpen(true)
                  },
                },
                { key: 'export', label: '导出文件清单', onSelect: exportDocList },
                {
                  key: 'delete',
                  label: '删除知识库',
                  danger: true,
                  onSelect: () => {
                    setDeleteConfirmText('')
                    setDeleteOpen(true)
                  },
                },
              ]}
            />
          </div>
        </div>
      </div>

      {isReindexing && !jobFailed && (
        <div className={styles.banner} role="status" data-testid="kb-reindex-banner">
          <span className={ui.spinner} aria-hidden="true" />
          <div className={styles.bannerBody}>
            <span className={styles.bannerTitle}>正在重建索引</span>
            <span>
              索引模型为「{modelName(models, kb.embedding_model_id)}」，正在重新向量化全部文件。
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
            </span>
            <div className={styles.bannerActions}>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnPrimary)}
                onClick={() => void retryReindex()}
                disabled={retryingReindex}
              >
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

      {actionError && (
        <div className={styles.bannerError} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <span>{actionError}</span>
        </div>
      )}

      <div className={styles.detailLayout}>
        <section className={styles.mainCard} aria-label="知识库内容">
          <div className={styles.tabs} role="tablist" aria-label="知识库详情视图">
            {(['files', 'search'] as DetailTab[]).map((item) => (
              <button
                key={item}
                type="button"
                role="tab"
                id={`kb-tab-${item}`}
                aria-selected={tab === item}
                aria-controls={`kb-panel-${item}`}
                tabIndex={tab === item ? 0 : -1}
                className={cn(styles.tab, tab === item && styles.tabActive)}
                onClick={() =>
                  setParam((params) =>
                    item === 'files' ? params.delete('tab') : params.set('tab', item),
                  )
                }
              >
                {item === 'files' ? `文件（${formatNumber(kb.document_count)}）` : '测试'}
              </button>
            ))}
          </div>

          {tab === 'files' ? (
            <div id="kb-panel-files" role="tabpanel" aria-labelledby="kb-tab-files">
              <KbDocumentsTab
                kbId={kb.id}
                docs={docs}
                totalCount={kb.document_count ?? docs.length}
                isLoading={docsQuery.isLoading}
                isError={docsQuery.isError}
                error={docsQuery.error}
                reindexing={isReindexing}
                hasNextPage={Boolean(docsQuery.hasNextPage)}
                isFetchingNextPage={docsQuery.isFetchingNextPage}
                onRetry={() => void docsQuery.refetch()}
                onLoadMore={() => void docsQuery.fetchNextPage()}
                onOpenData={(doc: KbDocument) => setParam((params) => params.set('doc', doc.id))}
                onChanged={invalidateKb}
              />
            </div>
          ) : (
            <div id="kb-panel-search" role="tabpanel" aria-labelledby="kb-tab-search">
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
        </section>

        <KbInfoCard
          kb={kb}
          models={models}
          providers={providers}
          agentNames={agentNames}
          agentsLoading={agentsQuery.isLoading}
          embeddingOptions={embeddingOptions}
          reindexing={isReindexing}
          onEditInfo={() => {
            setEditName(kb.name)
            setEditDesc(kb.description ?? '')
            setEditOpen(true)
          }}
          onChangeEmbedding={(modelId) => {
            setTargetEmbedding(modelId)
            setConfirmEmbedding(true)
          }}
          onChangeAgentModel={(modelId) =>
            patchKbMutation.mutate({ agent_model_id: modelId ?? undefined })
          }
          onChangeVlmModel={(modelId) =>
            patchKbMutation.mutate({ vlm_model_id: modelId ?? undefined })
          }
        />
      </div>

      {editOpen && (
        <Modal
          open
          title="编辑信息"
          description="名称在同一账号内唯一，描述最多 200 字。"
          busy={patchKbMutation.isPending}
          onClose={() => setEditOpen(false)}
          footer={
            <>
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline)}
                onClick={() => setEditOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnPrimary)}
                disabled={patchKbMutation.isPending || editName.trim() === ''}
                onClick={async () => {
                  await patchKbMutation.mutateAsync({
                    name: editName.trim(),
                    description: editDesc.trim(),
                  })
                  toast('知识库信息已更新', 'success')
                  setEditOpen(false)
                }}
              >
                保存
              </button>
            </>
          }
        >
          <label className={ui.label} htmlFor="kb-edit-name">
            名称
          </label>
          <input
            id="kb-edit-name"
            className={ui.input}
            value={editName}
            onChange={(event) => setEditName(event.target.value)}
          />
          <label className={ui.label} htmlFor="kb-edit-desc">
            描述
          </label>
          <textarea
            id="kb-edit-desc"
            className={ui.textarea}
            value={editDesc}
            onChange={(event) => setEditDesc(event.target.value)}
          />
        </Modal>
      )}

      {moveOpen && (
        <Modal
          open
          title="移动到文件夹"
          busy={patchKbMutation.isPending}
          onClose={() => setMoveOpen(false)}
          footer={
            <>
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline)}
                onClick={() => setMoveOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnPrimary)}
                disabled={patchKbMutation.isPending}
                onClick={async () => {
                  await patchKbMutation.mutateAsync({
                    folder_id: moveTarget === 'root' ? undefined : moveTarget,
                  })
                  toast('已移动知识库', 'success')
                  setMoveOpen(false)
                }}
              >
                移动
              </button>
            </>
          }
        >
          {foldersQuery.isLoading ? (
            <SkeletonList rows={3} label="正在读取文件夹…" />
          ) : folders.length === 0 ? (
            <p className={styles.settingNote}>还没有文件夹，可先到列表页新建文件夹。</p>
          ) : (
            <div className={styles.folderPickList} role="radiogroup" aria-label="选择目标文件夹">
              {[{ id: 'root', name: '根目录' }, ...folders].map((folder) => (
                <label key={folder.id} className={styles.folderPickItem}>
                  <input
                    type="radio"
                    name="kb-move-folder"
                    value={folder.id}
                    checked={moveTarget === folder.id}
                    onChange={() => setMoveTarget(folder.id)}
                  />
                  <span>{folder.name}</span>
                </label>
              ))}
            </div>
          )}
        </Modal>
      )}

      {deleteOpen && (
        <Modal
          open
          title="删除知识库"
          description="删除后全部文件、分块与测试记录会一并清除，且不可恢复。"
          onClose={() => setDeleteOpen(false)}
          footer={
            <>
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline)}
                onClick={() => setDeleteOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnDanger)}
                disabled={deleteConfirmText.trim() !== kb.name}
                onClick={async () => {
                  await kbApi.remove(kb.id)
                  toast(`知识库「${kb.name}」已删除`, 'success')
                  await queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
                  navigate('/knowledge', { replace: true })
                }}
              >
                确认删除
              </button>
            </>
          }
        >
          <p className={styles.settingNote}>请输入知识库名称「{kb.name}」以确认删除。</p>
          <label className={ui.label} htmlFor="kb-delete-confirm">
            知识库名称
          </label>
          <input
            id="kb-delete-confirm"
            className={ui.input}
            value={deleteConfirmText}
            onChange={(event) => setDeleteConfirmText(event.target.value)}
          />
        </Modal>
      )}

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
          onChanged={invalidateKb}
        />
      )}

      {confirmEmbedding && (
        <Modal
          open
          title="更换索引模型？"
          onClose={() => setConfirmEmbedding(false)}
          footer={
            <>
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline)}
                onClick={() => setConfirmEmbedding(false)}
              >
                取消
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnPrimary)}
                onClick={() => void handleConfirmReindex()}
              >
                确认更换
              </button>
            </>
          }
        >
          <p>
            将索引模型从「{modelName(models, kb.embedding_model_id)}」更换为「
            {modelName(models, targetEmbedding)}」。
          </p>
          <p className={styles.settingNote}>
            {(kb.document_count ?? 0) > 0
              ? `该知识库有 ${formatNumber(kb.document_count)} 个文件，确认后会创建重建任务并重新向量化全部文件；重建期间测试与导入不可用。`
              : '当前知识库还没有文件，确认后只会更新索引模型。'}
          </p>
        </Modal>
      )}
    </div>
  )
}
