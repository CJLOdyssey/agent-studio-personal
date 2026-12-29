import { useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { kbApi, modelsApi, type KnowledgeBase } from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { SkeletonList } from '../../components/ui/skeleton'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import { useToast } from '../../components/ui/toast'
import { useMediaQuery } from '../../lib/use_media_query'
import { kbErrorText } from './knowledge_utils'
import styles from './knowledge.module.css'
import { KbInfoCard } from './kb_info_card'
import { KbDocumentsTab } from './kb_documents_tab'
import { SearchTestPanel } from './search_test_panel'
import { SearchConfigModal } from './search_config_modal'
import { KbEditDialog } from './kb_edit_dialog'
import { EmbedConfirmDialog, PickModelDialog, QaPromptDialog, type ModelField } from './kb_dialogs'
import { KbExportDialog } from './kb_dataset_export_dialogs'

export function KnowledgeDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { toast } = useToast()
  const qc = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const isMobile = useMediaQuery('(max-width: 440px)')
  const rawTab = searchParams.get('tab')
  const tab =
    rawTab === 'search' || rawTab === 'test'
      ? 'test'
      : rawTab === 'config' && isMobile
        ? 'config'
        : 'datasets'
  const [modal, setModal] = useState<
    | { type: 'edit' }
    | { type: 'qaPrompt' }
    | { type: 'searchConfig' }
    | { type: 'pickModel'; field: ModelField }
    | { type: 'embedConfirm'; modelId: string }
    | { type: 'exportKb' }
    | null
  >(null)

  const kbQuery = useQuery({
    queryKey: ['kb', 'detail', id],
    queryFn: () => kbApi.get(id!),
    enabled: Boolean(id),
    retry: false,
    refetchInterval: (query) => (query.state.data?.status === 'reindexing' ? 1500 : false),
  })
  const kb = kbQuery.data

  const docsQuery = useQuery({
    queryKey: ['kb', id, 'documents'],
    queryFn: () => kbApi.listDocuments(id!, { limit: 100 }),
    enabled: Boolean(id && kb),
    refetchInterval: (query) =>
      (query.state.data?.items ?? []).some(
        (d) => d.status === 'pending' || d.status === 'processing',
      )
        ? 2500
        : false,
  })
  const foldersQuery = useQuery({
    queryKey: ['kb', id, 'docFolders'],
    queryFn: () => kbApi.listDocFolders(id!),
    enabled: Boolean(id && kb),
  })
  const configQuery = useQuery({
    queryKey: ['kb', id, 'search-config'],
    queryFn: () => kbApi.getSearchConfig(id!),
    enabled: Boolean(id && kb),
  })
  const modelsQuery = useQuery({
    queryKey: ['kb', 'models'],
    queryFn: () => modelsApi.listModels(),
  })

  const modelNames = useMemo(() => {
    const models = modelsQuery.data?.items ?? []
    const byId = (mid: string | null | undefined) =>
      mid ? (models.find((m) => m.id === mid)?.name ?? mid) : null
    return {
      embed: byId(kb?.embedding_model_id),
      text: byId(kb?.agent_model_id),
      image: byId(kb?.vlm_model_id),
    } as Record<ModelField, string | null>
  }, [kb, modelsQuery.data])

  const invalidateKb = () => {
    void qc.invalidateQueries({ queryKey: ['kb', 'detail', id] })
    void qc.invalidateQueries({ queryKey: ['kb', 'list'] })
  }

  const updateModel = useMutation({
    mutationFn: ({ field, modelId }: { field: 'text' | 'image'; modelId: string }) =>
      kbApi.update(id!, field === 'text' ? { agent_model_id: modelId } : { vlm_model_id: modelId }),
    onSuccess: () => {
      toast('模型已更新')
      invalidateKb()
    },
    onError: (err) => toast(kbErrorText(err, '更新模型失败'), 'error'),
  })

  const reindex = useMutation({
    mutationFn: (modelId: string) =>
      kbApi.reindex(id!, { embedding_model_id: modelId, confirm: true }),
    onSuccess: () => {
      toast('已提交重新索引，请等待索引完成')
      invalidateKb()
    },
    onError: (err) => toast(kbErrorText(err, '切换索引模型失败'), 'error'),
  })

  const showSearchTab = () => {
    const next = new URLSearchParams(searchParams)
    next.set('tab', 'search')
    setSearchParams(next, { replace: true })
  }
  const showDatasetsTab = () => {
    const next = new URLSearchParams(searchParams)
    next.delete('tab')
    setSearchParams(next, { replace: true })
  }
  const showConfigTab = () => {
    const next = new URLSearchParams(searchParams)
    next.set('tab', 'config')
    setSearchParams(next, { replace: true })
  }

  if (kbQuery.isLoading) {
    return (
      <div className={styles.page}>
        <SkeletonList rows={4} variant="detail" label="正在加载知识库…" />
      </div>
    )
  }

  if (kbQuery.isError || !kb) {
    const errStatus = (kbQuery.error as { status?: number } | null)?.status
    const rawMessage = kbQuery.error instanceof Error ? kbQuery.error.message : ''
    const notFound =
      errStatus === 404 ||
      errStatus === 403 ||
      /404|不存在|无权/.test(`${kbErrorText(kbQuery.error, '')} ${rawMessage}`)
    return (
      <div className={styles.page}>
        <div className={styles.stateBox} role="alert">
          <Icon name={notFound ? 'lock' : 'warning'} size={ICON_SIZE.xl} />
          <b>{notFound ? '知识库不存在或无权访问' : '知识库加载失败'}</b>
          <span>
            {notFound
              ? '请确认链接是否正确，或联系知识库管理员。'
              : kbErrorText(kbQuery.error, '请稍后重试')}
          </span>
          <button
            type="button"
            className={styles.btnDefault}
            onClick={() => navigate('/knowledge')}
          >
            返回知识库
          </button>
          {!notFound && (
            <button
              type="button"
              className={styles.btnPrimary}
              onClick={() => void kbQuery.refetch()}
            >
              重试
            </button>
          )}
        </div>
      </div>
    )
  }

  const docs = docsQuery.data?.items ?? []
  const folders = foldersQuery.data?.items ?? []

  const renderModelDialog = () => {
    if (modal?.type === 'pickModel') {
      return (
        <PickModelDialog
          kb={kb}
          field={modal.field}
          onClose={() => setModal(null)}
          onPick={(modelId) => {
            const field = modal.field
            setModal(null)
            if (field === 'embed') {
              if (modelId === kb.embedding_model_id) {
                toast('当前已使用该索引模型')
                return
              }
              setModal({ type: 'embedConfirm', modelId })
            } else {
              updateModel.mutate({ field, modelId })
            }
          }}
        />
      )
    }
    if (modal?.type === 'embedConfirm') {
      const target =
        modelsQuery.data?.items.find((m) => m.id === modal.modelId)?.name ?? modal.modelId
      return (
        <EmbedConfirmDialog
          oldName={modelNames.embed || '未配置'}
          newName={target}
          onClose={() => setModal(null)}
          onConfirm={async () => {
            await reindex.mutateAsync(modal.modelId)
          }}
        />
      )
    }
    return null
  }

  return (
    <div className={styles.page}>
      <div className={styles.detail}>
        <div className={styles.mainCol}>
          <div className={styles.nav}>
            <div className={styles.navLeft}>
              <span className={styles.crumb}>
                <button
                  type="button"
                  className={styles.crumbBtn}
                  onClick={() => navigate('/knowledge')}
                >
                  知识库
                </button>
                <span className={styles.crumbSep}>
                  <Icon name="chevron-right" size={ICON_SIZE.sm} />
                </span>
                <span className={styles.crumbCurrent} title={kb.name}>
                  {kb.name}
                </span>
              </span>
            </div>
            <div className={styles.tabs} role="tablist" aria-label="知识库页签">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'datasets'}
                className={cn(styles.tab, tab === 'datasets' && styles.active)}
                onClick={showDatasetsTab}
              >
                数据集
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'test'}
                className={cn(styles.tab, tab === 'test' && styles.active)}
                onClick={showSearchTab}
              >
                搜索测试
              </button>
              {isMobile && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'config'}
                  className={cn(styles.tab, tab === 'config' && styles.active)}
                  onClick={showConfigTab}
                >
                  配置
                </button>
              )}
            </div>
            <div className={styles.navRight}>
              <button
                type="button"
                className={styles.link}
                onClick={() => setModal({ type: 'exportKb' })}
              >
                <Icon name="download" size={ICON_SIZE.sm} />
                <span>导出</span>
              </button>
            </div>
          </div>
          {kb.status === 'reindexing' && (
            <div className={styles.tplTip} role="status" style={{ margin: 12 }}>
              <span className={styles.spinner} />
              <span>索引模型切换中，正在重建全量向量索引，搜索与训练结果可能短暂不可用。</span>
            </div>
          )}
          <div className={styles.mainBody}>
            {tab === 'datasets' ? (
              <KbDocumentsTab
                kb={kb}
                docs={docs}
                folders={folders}
                loading={docsQuery.isLoading || foldersQuery.isLoading}
                error={
                  docsQuery.isError
                    ? kbErrorText(docsQuery.error, '资料列表加载失败，请稍后重试')
                    : foldersQuery.isError
                      ? kbErrorText(foldersQuery.error, '文件夹加载失败，请稍后重试')
                      : null
                }
                onReload={() => {
                  void docsQuery.refetch()
                  void foldersQuery.refetch()
                }}
              />
            ) : tab === 'test' ? (
              <SearchTestPanel
                kb={kb}
                searchConfig={configQuery.data ?? null}
                onOpenConfig={() => setModal({ type: 'searchConfig' })}
              />
            ) : (
              <div className={styles.mobileConfig}>
                <KbInfoCard
                  kb={kb}
                  modelNames={modelNames}
                  onEdit={() => setModal({ type: 'edit' })}
                  onPickModel={(field) => setModal({ type: 'pickModel', field })}
                  onQaPrompt={() => setModal({ type: 'qaPrompt' })}
                />
              </div>
            )}
          </div>
        </div>
        {!isMobile && (
          <KbInfoCard
            kb={kb}
            modelNames={modelNames}
            onEdit={() => setModal({ type: 'edit' })}
            onPickModel={(field) => setModal({ type: 'pickModel', field })}
            onQaPrompt={() => setModal({ type: 'qaPrompt' })}
          />
        )}
      </div>

      {renderModelDialog()}
      {modal?.type === 'edit' && (
        <KbEditDialog
          kb={kb}
          onClose={() => setModal(null)}
          onSaved={() => {
            toast('已保存知识库信息')
            setModal(null)
            invalidateKb()
          }}
        />
      )}
      {modal?.type === 'exportKb' && <KbExportDialog kb={kb} onClose={() => setModal(null)} />}
      {modal?.type === 'qaPrompt' && (
        <QaPromptDialog kb={kb} onClose={() => setModal(null)} onSaved={invalidateKb} />
      )}
      {modal?.type === 'searchConfig' && (
        <SearchConfigModal
          kbId={kb.id}
          onClose={() => setModal(null)}
          onSaved={() => void configQuery.refetch()}
        />
      )}
    </div>
  )
}
