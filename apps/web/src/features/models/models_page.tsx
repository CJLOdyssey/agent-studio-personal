import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../../auth_context'
import {
  modelsApi,
  settingsApi,
  type Model,
  type Provider,
  type ProviderVerifyResponse,
} from '../../api/endpoints'
import { ShellPlaceholder } from '../../components/layout/app_shell'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { Icon } from '../../components/ui/icon'
import { ApiError } from '../../auth_store'
import { errorMessage, isApiError } from '../../lib/errors'
import { formatDateTime } from '../../lib/format'
import { cn } from '../../lib/cn'
import ui from '../../components/ui/ui.module.css'
import styles from './models_page.module.css'
import { BudgetCard, BudgetTopBanner } from './budget_card'
import { ProviderWizard } from './provider_wizard'
import { ProviderKeyModal } from './provider_key_modal'
import { ModelFormModal } from './model_form_modal'
import {
  MODEL_TYPE_LABELS,
  keyStatusBadge,
  modelSpecText,
  modelStatusBadge,
  providerAvatar,
  providerDisplayName,
  typeBadgeTone,
  vendorLabel,
} from './constants'
import { ICON_SIZE } from '../../lib/icon_size'
import { SkeletonList } from '../../components/ui/skeleton'
import { DisabledReason, disabledReasonId } from '../../components/ui/disabled_reason'

type ModelTypeFilter = 'all' | Model['type']

function isModelTypeFilter(value: string | null): value is Exclude<ModelTypeFilter, 'all'> {
  return value === 'chat' || value === 'embedding' || value === 'rerank'
}

function providerVerifyFailure(result: ProviderVerifyResponse): string {
  if (result.error_code === 'PROVIDER_AUTH_FAILED') return 'API Key 未通过供应商校验'
  if (result.error_code === 'PROVIDER_TIMEOUT') return '供应商响应超时'
  if (result.error_code === 'PROVIDER_RATE_LIMITED') return '供应商限流，请稍后重试'
  if (result.key_status === 'disabled' || result.error_code === 'MODEL_UNAVAILABLE') {
    return '密钥已停用，请先启用'
  }
  return result.error_code ?? '供应商暂不可用'
}

const badgeToneClass = {
  green: styles.badgeGreen,
  amber: styles.badgeWarn,
  red: styles.badgeDanger,
  gray: styles.badgeGray,
  accent: styles.badgeAccent,
} as const

export function ModelsPage() {
  const { user } = useAuth()
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const tab: 'models' | 'providers' =
    searchParams.get('tab') === 'providers' ? 'providers' : 'models'
  const providerFilter = searchParams.get('provider') ?? ''
  const q = searchParams.get('q') ?? ''
  const typeParam = searchParams.get('type')
  const typeFilter: ModelTypeFilter = isModelTypeFilter(typeParam) ? typeParam : 'all'

  const [wizardOpen, setWizardOpen] = useState(false)
  const [keyProvider, setKeyProvider] = useState<Provider | null>(null)
  const [modelModal, setModelModal] = useState<{
    mode: 'create' | 'edit'
    provider: Provider
    model?: Model
  } | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [deleteProvider, setDeleteProvider] = useState<Provider | null>(null)
  const [deleteModel, setDeleteModel] = useState<Model | null>(null)
  const [defaultModelError, setDefaultModelError] = useState<string | null>(null)
  const [budgetOpen, setBudgetOpen] = useState(false)
  const [budgetSoftIntent, setBudgetSoftIntent] = useState(false)
  const budgetParam = searchParams.get('budget')
  const fromParam = searchParams.get('from')

  useEffect(() => {
    if (budgetParam !== 'adjust' && budgetParam !== 'soft') return
    const next = new URLSearchParams(searchParams)
    next.delete('budget')
    next.delete('tab')
    setSearchParams(next, { replace: true })
    setBudgetSoftIntent(budgetParam === 'soft')
    setBudgetOpen(true)
  }, [budgetParam, searchParams, setSearchParams])

  const providersQuery = useQuery({
    queryKey: ['providers', user?.id],
    queryFn: modelsApi.listProviders,
    enabled: Boolean(user),
  })
  const modelsQuery = useQuery({
    queryKey: ['models', user?.id],
    queryFn: () => modelsApi.listModels(),
    enabled: Boolean(user),
  })
  const settingsQuery = useQuery({
    queryKey: ['settings', user?.id],
    queryFn: settingsApi.get,
    enabled: Boolean(user),
  })

  const providers = useMemo(() => providersQuery.data?.items ?? [], [providersQuery.data])
  const models = useMemo(() => modelsQuery.data?.items ?? [], [modelsQuery.data])
  const providerById = useMemo(
    () => new Map(providers.map((provider) => [provider.id, provider])),
    [providers],
  )

  const updateParams = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams)
    for (const [key, value] of Object.entries(patch)) {
      if (
        value === null ||
        value === '' ||
        value === 'all' ||
        (key === 'tab' && value === 'models')
      ) {
        next.delete(key)
      } else {
        next.set(key, value)
      }
    }
    setSearchParams(next, { replace: true })
  }

  const selectTab = (nextTab: 'models' | 'providers') => {
    updateParams({ tab: nextTab === 'providers' ? 'providers' : null })
  }

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    const nextTab = tab === 'models' ? 'providers' : 'models'
    selectTab(nextTab)
    window.requestAnimationFrame(() => {
      document.getElementById(`models-tab-${nextTab}`)?.focus()
    })
  }

  const invalidateAll = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['providers'] }),
      queryClient.invalidateQueries({ queryKey: ['models'] }),
      queryClient.invalidateQueries({ queryKey: ['settings'] }),
      queryClient.invalidateQueries({ queryKey: ['usage'] }),
    ])
  }

  const refetchCore = () => {
    void providersQuery.refetch()
    void modelsQuery.refetch()
  }

  const testModelMutation = useMutation({
    mutationFn: (model: Model) => modelsApi.testModel(model.id),
    onSuccess: (result, model) => {
      if (result.ok) {
        toast(`模型「${model.name}」连接测试通过，耗时 ${result.duration_ms} ms`)
      } else {
        toast(
          `模型「${model.name}」连接测试失败：${result.error_code ?? '未知错误'}（耗时 ${result.duration_ms} ms）`,
          'error',
        )
      }
      void invalidateAll()
    },
    onError: (err) => {
      toast(errorMessage(err), 'error')
    },
  })

  const verifyProviderMutation = useMutation({
    mutationFn: (provider: Provider) => modelsApi.verifyProvider(provider.id, {}),
    onSuccess: (result, provider) => {
      if (result.ok) {
        toast(`供应商「${providerDisplayName(provider)}」连接测试通过`)
      } else {
        toast(
          `供应商「${providerDisplayName(provider)}」连接测试失败：${providerVerifyFailure(result)}`,
          'error',
        )
      }
      void invalidateAll()
    },
    onError: (err) => {
      toast(errorMessage(err), 'error')
    },
  })

  const defaultModelMutation = useMutation({
    mutationFn: (modelId: string) => {
      const version = settingsQuery.data?.version
      if (version === undefined) throw new Error('设置尚未加载完成，请稍后重试')
      return settingsApi.patch({ default_model_id: modelId }, version)
    },
    onMutate: () => setDefaultModelError(null),
    onSuccess: (updated) => {
      queryClient.setQueryData(['settings', user?.id], updated)
      toast('默认对话模型已更新')
    },
    onError: (err) => {
      if (err instanceof ApiError) setDefaultModelError(errorMessage(err))
      else setDefaultModelError(err instanceof Error ? err.message : '保存失败，请稍后重试')
      if (isApiError(err) && err.status === 409) void settingsQuery.refetch()
    },
  })

  const chatModels = useMemo(() => models.filter((model) => model.type === 'chat'), [models])

  const filteredModels = useMemo(() => {
    const keyword = q.trim().toLowerCase()
    return models.filter((model) => {
      if (providerFilter && model.provider_id !== providerFilter) return false
      if (typeFilter !== 'all' && model.type !== typeFilter) return false
      if (!keyword) return true
      const provider = providerById.get(model.provider_id)
      const haystack = [
        model.name,
        model.model_key,
        provider ? providerDisplayName(provider) : '',
        provider ? vendorLabel(provider.vendor_option) : '',
        MODEL_TYPE_LABELS[model.type],
      ]
        .join('\n')
        .toLowerCase()
      return haystack.includes(keyword)
    })
  }, [models, providerFilter, providerById, q, typeFilter])

  const loading = providersQuery.isLoading || modelsQuery.isLoading
  const fatalError =
    !loading &&
    ((providersQuery.isError && !providersQuery.data) || (modelsQuery.isError && !modelsQuery.data))
      ? (providersQuery.error ?? modelsQuery.error)
      : null
  const backgroundError =
    !fatalError && (providersQuery.isError || modelsQuery.isError)
      ? (providersQuery.error ?? modelsQuery.error)
      : null

  const openModelCreate = (preferred?: Provider) => {
    if (preferred) {
      setModelModal({ mode: 'create', provider: preferred })
      return
    }
    if (providers.length === 0) {
      setWizardOpen(true)
      toast('请先添加供应商并配置密钥', 'info')
      return
    }
    if (providers.length === 1) {
      const only = providers[0]
      if (only) setModelModal({ mode: 'create', provider: only })
      return
    }
    setPickerOpen(true)
  }

  const openModelEdit = (model: Model) => {
    const provider = providerById.get(model.provider_id)
    if (!provider) {
      toast('未找到该模型所属的供应商，请刷新后重试', 'error')
      return
    }
    setModelModal({ mode: 'edit', provider, model })
  }

  const confirmDeleteProvider = async () => {
    if (!deleteProvider) return
    const target = deleteProvider
    const result = await modelsApi.deleteProvider(target.id)
    await invalidateAll()
    const affected =
      result && typeof result.affected_count === 'number' && result.affected_count > 0
        ? `，${result.affected_count} 个智能体已回退到默认模型`
        : ''
    toast(`已删除供应商「${providerDisplayName(target)}」${affected}`)
    if (providerFilter === target.id) updateParams({ provider: null, type: null, q: null })
    setDeleteProvider(null)
  }

  const confirmDeleteModel = async () => {
    if (!deleteModel) return
    const target = deleteModel
    await modelsApi.deleteModel(target.id)
    await invalidateAll()
    toast(`已删除模型「${target.name}」`)
    setDeleteModel(null)
  }

  const handleWizardCreated = (provider: Provider, addedModel: boolean, verified: boolean) => {
    setWizardOpen(false)
    void invalidateAll()
    const name = providerDisplayName(provider)
    if (addedModel) {
      toast(
        verified
          ? `供应商「${name}」校验通过并已添加模型`
          : `供应商「${name}」已保存（待验证）并已添加模型`,
      )
      updateParams({ tab: null, provider: provider.id, q: null, type: null })
    } else {
      toast(verified ? `供应商「${name}」校验通过并已保存` : `供应商「${name}」已保存（待验证）`)
      selectTab('providers')
    }
  }

  const selectedFilterProvider = providerFilter ? providerById.get(providerFilter) : undefined
  const providerModelsTotal = providerFilter
    ? models.filter((model) => model.provider_id === providerFilter).length
    : models.length

  const clearFilters = () => updateParams({ q: null, type: null, provider: null })

  const defaultModelId = settingsQuery.data?.default_model_id ?? ''
  const defaultSelectDisabled =
    settingsQuery.isLoading ||
    settingsQuery.isError ||
    defaultModelMutation.isPending ||
    settingsQuery.data?.version === undefined ||
    chatModels.length === 0

  const addProviderButton = (
    <button
      type="button"
      className={cn(ui.btn, ui.btnPrimary)}
      onClick={() => setWizardOpen(true)}
      disabled={loading}
    >
      <Icon name="plus" size={ICON_SIZE.md} />
      添加供应商
    </button>
  )

  return (
    <ShellPlaceholder
      title="模型服务"
      description="管理模型与供应商连接、密钥，供主页输入框和知识库选用"
      actions={addProviderButton}
    >
      {(fromParam === 'kb-create' || fromParam === 'kb-settings') && (
        <div className={styles.kbReturnBanner} role="status">
          <div className={styles.kbReturnText}>
            <strong>从知识库跳转而来</strong>
            <span>
              请添加并启用「嵌入」模型，并确保所属供应商密钥校验通过；完成后返回知识库
              {fromParam === 'kb-create' ? '，已填写的名称和描述会自动恢复。' : '继续操作。'}
            </span>
          </div>
          {fromParam === 'kb-create' ? (
            <Link to="/knowledge?create=1" className={cn(ui.btn, ui.btnPrimary, ui.btnSm)}>
              返回知识库继续创建
            </Link>
          ) : (
            <Link to="/knowledge" className={cn(ui.btn, ui.btnOutline, ui.btnSm)}>
              返回知识库
            </Link>
          )}
        </div>
      )}

      {backgroundError && !loading && (
        <div className={cn(ui.formError, styles.inlineBanner)} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <span>刷新模型服务数据失败：{errorMessage(backgroundError)}</span>
          <button type="button" className={cn(ui.btn, ui.btnSm, ui.btnGhost)} onClick={refetchCore}>
            重试
          </button>
        </div>
      )}

      {!loading && (
        <BudgetTopBanner
          onAdjust={() => {
            updateParams({ tab: null })
            setBudgetSoftIntent(false)
            setBudgetOpen(true)
          }}
        />
      )}

      <div
        className={styles.tabs}
        role="tablist"
        aria-label="模型服务视图"
        onKeyDown={onTabKeyDown}
      >
        <button
          type="button"
          role="tab"
          id="models-tab-models"
          aria-selected={tab === 'models'}
          aria-controls="models-panel-models"
          tabIndex={tab === 'models' ? 0 : -1}
          className={cn(styles.tab, tab === 'models' && styles.tabActive)}
          onClick={() => selectTab('models')}
        >
          模型列表
          <span className={styles.tabCount}>{modelsQuery.data ? models.length : '—'}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="models-tab-providers"
          aria-selected={tab === 'providers'}
          aria-controls="models-panel-providers"
          tabIndex={tab === 'providers' ? 0 : -1}
          className={cn(styles.tab, tab === 'providers' && styles.tabActive)}
          onClick={() => selectTab('providers')}
        >
          供应商
          <span className={styles.tabCount}>{providersQuery.data ? providers.length : '—'}</span>
        </button>
      </div>

      {loading ? (
        <SkeletonList rows={4} variant="grid" label="正在加载模型服务…" />
      ) : fatalError ? (
        <div className={styles.stateCard} role="alert">
          <span className={styles.stateIcon} aria-hidden="true">
            <Icon name="alert" size={ICON_SIZE.xl} />
          </span>
          <h2>模型服务加载失败</h2>
          <p>{errorMessage(fatalError)}</p>
          <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={refetchCore}>
            重新加载
          </button>
        </div>
      ) : tab === 'models' ? (
        <div
          role="tabpanel"
          id="models-panel-models"
          aria-labelledby="models-tab-models"
          className={styles.panel}
        >
          <BudgetCard
            open={budgetOpen}
            initialHardLimitOff={budgetSoftIntent}
            onOpenChange={(nextOpen) => {
              setBudgetOpen(nextOpen)
              if (!nextOpen) setBudgetSoftIntent(false)
            }}
          />
          <DefaultModelCard
            chatModels={chatModels}
            providers={providerById}
            value={defaultModelId}
            loading={settingsQuery.isLoading}
            error={settingsQuery.isError ? errorMessage(settingsQuery.error) : null}
            mutationError={defaultModelError}
            disabled={defaultSelectDisabled}
            pending={defaultModelMutation.isPending}
            onRetry={() => void settingsQuery.refetch()}
            onChange={(modelId) => {
              setDefaultModelError(null)
              defaultModelMutation.mutate(modelId)
            }}
          />

          <section className={styles.card} aria-labelledby="model-list-title">
            <div className={styles.cardHead}>
              <div>
                <h2 id="model-list-title" className={styles.cardTitle}>
                  模型列表
                </h2>
                <p className={styles.cardDesc}>
                  所有供应商下的模型，可按类型或关键词筛选；「图片理解」是对话模型的能力，不是独立模型类型
                </p>
              </div>
              <button
                type="button"
                className={cn(ui.btn, ui.btnPrimary, ui.btnSm)}
                onClick={() => openModelCreate(selectedFilterProvider)}
              >
                <Icon name="plus" size={ICON_SIZE.md} />
                添加模型
              </button>
            </div>

            <div className={styles.toolbar}>
              <div className={styles.searchBox}>
                <span className={styles.searchIcon} aria-hidden="true">
                  <Icon name="search" size={ICON_SIZE.md} />
                </span>
                <label className="sr-only" htmlFor="model-search">
                  搜索模型或供应商
                </label>
                <input
                  id="model-search"
                  className={cn(ui.input, styles.searchInput)}
                  type="search"
                  value={q}
                  placeholder="搜索模型或供应商"
                  onChange={(event) => updateParams({ q: event.target.value || null })}
                />
                {q && (
                  <button
                    type="button"
                    className={styles.searchClear}
                    aria-label="清空搜索关键词"
                    onClick={() => updateParams({ q: null })}
                  >
                    <Icon name="x" size={ICON_SIZE.sm} />
                  </button>
                )}
              </div>

              <label className="sr-only" htmlFor="model-type-filter">
                按模型类型筛选
              </label>
              <select
                id="model-type-filter"
                className={cn(ui.select, styles.typeSelect)}
                value={typeFilter}
                onChange={(event) =>
                  updateParams({ type: event.target.value === 'all' ? null : event.target.value })
                }
              >
                <option value="all">全部模型</option>
                <option value="chat">对话模型</option>
                <option value="embedding">嵌入模型</option>
                <option value="rerank">重排模型</option>
              </select>

              {selectedFilterProvider && (
                <button
                  type="button"
                  className={styles.filterChip}
                  onClick={() => updateParams({ provider: null })}
                  aria-label={`移除供应商筛选 ${providerDisplayName(selectedFilterProvider)}`}
                >
                  供应商：{providerDisplayName(selectedFilterProvider)}
                  <Icon name="x" size={ICON_SIZE.sm} />
                </button>
              )}

              <span className={styles.filterSummary} role="status">
                共 {filteredModels.length} 个
              </span>
            </div>

            {models.length === 0 ? (
              <div className={styles.emptyState}>
                <span className={styles.stateIcon} aria-hidden="true">
                  <Icon name="models" size={ICON_SIZE.xl} />
                </span>
                {providers.length === 0 ? (
                  <>
                    <h3>还没有模型</h3>
                    <p>还没有模型。请先在「供应商」页签添加供应商并配置密钥</p>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnPrimary)}
                      onClick={() => selectTab('providers')}
                    >
                      去添加供应商
                    </button>
                  </>
                ) : (
                  <>
                    <h3>还没有模型</h3>
                    <p>还没有模型，点击「添加模型」开始配置</p>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnPrimary)}
                      onClick={() => openModelCreate()}
                    >
                      <Icon name="plus" size={ICON_SIZE.md} />
                      添加模型
                    </button>
                  </>
                )}
              </div>
            ) : filteredModels.length === 0 ? (
              <div className={styles.emptyState}>
                <span className={styles.stateIcon} aria-hidden="true">
                  <Icon name="search" size={ICON_SIZE.xl} />
                </span>
                {q.trim() && !providerFilter && typeFilter === 'all' ? (
                  <>
                    <h3>未找到匹配项</h3>
                    <p>没有找到与「{q.trim()}」匹配的模型，请调整关键词或清除筛选</p>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnOutline)}
                      onClick={clearFilters}
                    >
                      清除筛选
                    </button>
                  </>
                ) : providerFilter && providerModelsTotal === 0 && typeFilter === 'all' ? (
                  <>
                    <h3>暂无模型</h3>
                    <p>
                      「
                      {selectedFilterProvider
                        ? providerDisplayName(selectedFilterProvider)
                        : '该供应商'}
                      」下还没有模型，点击「添加模型」开始配置
                    </p>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnPrimary)}
                      onClick={() => openModelCreate(selectedFilterProvider)}
                    >
                      <Icon name="plus" size={ICON_SIZE.md} />
                      添加模型
                    </button>
                  </>
                ) : typeFilter !== 'all' && !q.trim() ? (
                  <>
                    <h3>还没有{MODEL_TYPE_LABELS[typeFilter]}</h3>
                    <p>还没有{MODEL_TYPE_LABELS[typeFilter]}，点击「添加模型」开始配置</p>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnPrimary)}
                      onClick={() => openModelCreate(selectedFilterProvider)}
                    >
                      <Icon name="plus" size={ICON_SIZE.md} />
                      添加模型
                    </button>
                  </>
                ) : (
                  <>
                    <h3>未找到匹配项</h3>
                    <p>没有符合当前搜索或筛选条件的模型</p>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnOutline)}
                      onClick={clearFilters}
                    >
                      清除筛选
                    </button>
                  </>
                )}
              </div>
            ) : (
              <div
                className={styles.tableWrap}
                role="region"
                aria-label="模型列表，可横向滚动"
                tabIndex={0}
              >
                <table className={styles.table} aria-label="模型列表">
                  <thead>
                    <tr>
                      <th scope="col">模型名称</th>
                      <th scope="col">类型</th>
                      <th scope="col">供应商</th>
                      <th scope="col">规格</th>
                      <th scope="col">状态</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredModels.map((model) => {
                      const provider = providerById.get(model.provider_id)
                      const statusBadge = modelStatusBadge(model, provider)
                      const testPending =
                        testModelMutation.isPending && testModelMutation.variables?.id === model.id
                      const testDisabledReason =
                        model.status === 'disabled'
                          ? '模型已停用，请先启用'
                          : provider && provider.key_status === 'disabled'
                            ? '供应商密钥已停用，请先启用'
                            : undefined
                      return (
                        <tr key={model.id}>
                          <td data-label="模型名称">
                            <div className={styles.modelNameCell}>
                              <strong>{model.name}</strong>
                              <span className={cn(ui.mono, styles.modelKey)}>
                                {model.model_key}
                              </span>
                            </div>
                          </td>
                          <td data-label="类型">
                            <span
                              className={cn(
                                styles.typeBadge,
                                badgeToneClass[typeBadgeTone(model.type)],
                              )}
                            >
                              {MODEL_TYPE_LABELS[model.type]}
                            </span>
                          </td>
                          <td data-label="供应商">
                            {provider ? providerDisplayName(provider) : '—'}
                          </td>
                          <td data-label="规格" className={styles.specCell}>
                            {modelSpecText(model)}
                          </td>
                          <td data-label="状态">
                            <span
                              className={cn(styles.statusBadge, badgeToneClass[statusBadge.tone])}
                            >
                              {statusBadge.label}
                            </span>
                          </td>
                          <td data-label="操作">
                            <div className={styles.rowActions}>
                              <button
                                type="button"
                                className={styles.linkBtn}
                                title={testDisabledReason}
                                aria-describedby={
                                  testDisabledReason
                                    ? disabledReasonId('model-test', model.id)
                                    : undefined
                                }
                                disabled={
                                  testDisabledReason !== undefined || testModelMutation.isPending
                                }
                                onClick={() => testModelMutation.mutate(model)}
                              >
                                {testPending ? '测试中…' : '测试'}
                              </button>
                              <DisabledReason
                                id={disabledReasonId('model-test', model.id)}
                                className={styles.linkHint}
                              >
                                {testDisabledReason}
                              </DisabledReason>
                              <button
                                type="button"
                                className={styles.linkBtn}
                                onClick={() => openModelEdit(model)}
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                className={cn(styles.linkBtn, styles.linkBtnDanger)}
                                onClick={() => setDeleteModel(model)}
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
          </section>
        </div>
      ) : (
        <div
          role="tabpanel"
          id="models-panel-providers"
          aria-labelledby="models-tab-providers"
          className={styles.panel}
        >
          <section className={styles.card} aria-labelledby="provider-list-title">
            <div className={styles.cardHead}>
              <div>
                <h2 id="provider-list-title" className={styles.cardTitle}>
                  供应商
                </h2>
                <p className={styles.cardDesc}>模型与密钥归属供应商，模型自动继承其连接方式</p>
              </div>
            </div>

            {providers.length === 0 ? (
              <div className={styles.emptyState}>
                <span className={styles.stateIcon} aria-hidden="true">
                  <Icon name="models" size={ICON_SIZE.xl} />
                </span>
                <h3>还没有供应商</h3>
                <p>还没有供应商，点击右上角「添加供应商」开始配置</p>
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnPrimary)}
                  onClick={() => setWizardOpen(true)}
                >
                  <Icon name="plus" size={ICON_SIZE.md} />
                  添加供应商
                </button>
              </div>
            ) : (
              <div className={styles.providerGrid}>
                {providers.map((provider) => {
                  const badge = keyStatusBadge(provider)
                  const name = providerDisplayName(provider)
                  const verifyPending =
                    verifyProviderMutation.isPending &&
                    verifyProviderMutation.variables?.id === provider.id
                  const verifyDisabled = provider.key_status === 'disabled'
                  return (
                    <article
                      key={provider.id}
                      className={styles.providerCard}
                      aria-labelledby={`provider-name-${provider.id}`}
                    >
                      <div className={styles.providerHead}>
                        <span className={styles.providerAvatar} aria-hidden="true">
                          {providerAvatar(provider)}
                        </span>
                        <div className={styles.providerTitle}>
                          <h3 id={`provider-name-${provider.id}`}>{name}</h3>
                          <span className={styles.providerVendor}>
                            {provider.vendor_option === 'custom_openai_compatible'
                              ? '自定义 OpenAI 兼容'
                              : vendorLabel(provider.vendor_option)}
                          </span>
                        </div>
                        <span className={cn(styles.statusBadge, badgeToneClass[badge.tone])}>
                          {badge.label}
                        </span>
                      </div>

                      <dl className={styles.providerMeta}>
                        <div>
                          <dt>密钥</dt>
                          <dd>
                            <code className={styles.keyHint}>{provider.key_hint || '未保存'}</code>
                          </dd>
                        </div>
                        <div>
                          <dt>最近校验</dt>
                          <dd>
                            {provider.verified_at
                              ? formatDateTime(provider.verified_at)
                              : '尚未通过校验'}
                          </dd>
                        </div>
                        {provider.vendor_option === 'custom_openai_compatible' &&
                          provider.base_url && (
                            <div>
                              <dt>Base URL</dt>
                              <dd className={styles.baseUrl} title={provider.base_url}>
                                {provider.base_url}
                              </dd>
                            </div>
                          )}
                        {provider.key_status === 'invalid' && provider.last_error_code && (
                          <div>
                            <dt>最近错误</dt>
                            <dd className={styles.providerErrorCode}>{provider.last_error_code}</dd>
                          </div>
                        )}
                        {provider.key_status === 'disabled' &&
                          typeof provider.affected_count === 'number' &&
                          provider.affected_count > 0 && (
                            <div>
                              <dt>受影响</dt>
                              <dd>{provider.affected_count} 个智能体已回退默认模型</dd>
                            </div>
                          )}
                      </dl>

                      <div className={styles.providerFoot}>
                        <button
                          type="button"
                          className={styles.modelCountLink}
                          onClick={() =>
                            updateParams({
                              tab: null,
                              provider: provider.id,
                              q: null,
                              type: null,
                            })
                          }
                        >
                          {provider.model_count} 个模型
                        </button>
                        <div className={styles.providerActions}>
                          <button
                            type="button"
                            className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                            title={verifyDisabled ? '密钥已停用，请先更新或启用密钥' : undefined}
                            aria-describedby={
                              verifyDisabled
                                ? disabledReasonId('provider-verify', provider.id)
                                : undefined
                            }
                            disabled={verifyDisabled || verifyProviderMutation.isPending}
                            onClick={() => verifyProviderMutation.mutate(provider)}
                          >
                            {verifyPending ? (
                              <>
                                <span className={ui.spinner} aria-hidden="true" /> 测试中…
                              </>
                            ) : (
                              '测试连接'
                            )}
                          </button>
                          <DisabledReason
                            id={disabledReasonId('provider-verify', provider.id)}
                            className={styles.linkHint}
                          >
                            {verifyDisabled ? '密钥已停用，请先更新或启用密钥' : null}
                          </DisabledReason>
                          <button
                            type="button"
                            className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                            onClick={() => setKeyProvider(provider)}
                          >
                            更新密钥
                          </button>
                          <button
                            type="button"
                            className={cn(ui.btn, ui.btnSm, ui.btnGhost, styles.dangerTextBtn)}
                            onClick={() => setDeleteProvider(provider)}
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {wizardOpen && (
        <ProviderWizard
          providers={providers}
          onClose={() => setWizardOpen(false)}
          onCreated={handleWizardCreated}
        />
      )}

      {keyProvider && (
        <ProviderKeyModal
          provider={keyProvider}
          onClose={() => setKeyProvider(null)}
          onSaved={() => setKeyProvider(null)}
        />
      )}

      {modelModal && (
        <ModelFormModal
          mode={modelModal.mode}
          provider={modelModal.provider}
          model={modelModal.model}
          defaultType={
            fromParam === 'kb-create' && typeFilter === 'embedding' ? 'embedding' : undefined
          }
          onClose={() => setModelModal(null)}
          onSaved={() => setModelModal(null)}
        />
      )}

      {pickerOpen && (
        <Modal
          open
          onClose={() => setPickerOpen(false)}
          title="选择供应商"
          description="选择要在哪个供应商下添加模型；模型会自动继承该供应商的连接方式与密钥"
          size="md"
        >
          <ul className={styles.pickerList}>
            {providers.map((provider) => {
              const badge = keyStatusBadge(provider)
              return (
                <li key={provider.id}>
                  <button
                    type="button"
                    className={styles.pickerItem}
                    onClick={() => {
                      setPickerOpen(false)
                      setModelModal({ mode: 'create', provider })
                    }}
                  >
                    <span className={styles.providerAvatar} aria-hidden="true">
                      {providerAvatar(provider)}
                    </span>
                    <span className={styles.pickerInfo}>
                      <strong>{providerDisplayName(provider)}</strong>
                      <span>
                        {provider.model_count} 个模型 · 密钥 {provider.key_hint || '未保存'}
                      </span>
                    </span>
                    <span className={cn(styles.statusBadge, badgeToneClass[badge.tone])}>
                      {badge.label}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          <div className={styles.modalActions}>
            <button
              type="button"
              className={cn(ui.btn, ui.btnGhost)}
              onClick={() => setPickerOpen(false)}
            >
              取消
            </button>
          </div>
        </Modal>
      )}

      {deleteProvider && (
        <ConfirmDialog
          open
          title="删除供应商"
          confirmLabel="删除供应商"
          danger
          onClose={() => setDeleteProvider(null)}
          onConfirm={confirmDeleteProvider}
        >
          <div className={styles.confirmBody}>
            <p>
              确定要删除供应商「<strong>{providerDisplayName(deleteProvider)}</strong>
              」吗？删除后不可恢复，将同时删除：
            </p>
            <ul>
              <li>该供应商下的 {deleteProvider.model_count} 个模型</li>
              <li>已配置的密钥（{deleteProvider.key_hint || '—'}）</li>
            </ul>
            <p>
              相关智能体会回退到默认模型，知识库中的文本/图片理解模型引用会被清空；被知识库使用的嵌入模型无法删除，后端会拒绝并说明原因。
            </p>
          </div>
        </ConfirmDialog>
      )}

      {deleteModel && (
        <ConfirmDialog
          open
          title="删除模型"
          confirmLabel="删除模型"
          danger
          onClose={() => setDeleteModel(null)}
          onConfirm={confirmDeleteModel}
        >
          <div className={styles.confirmBody}>
            <p>
              确定要删除模型「<strong>{deleteModel.name}</strong>」（
              <code className={ui.mono}>{deleteModel.model_key}</code>）吗？删除后不可恢复。
            </p>
            <p>
              若该模型正被设为默认对话模型或被知识库引用，后端会拒绝删除并返回影响范围；请先切换引用后再试。
            </p>
          </div>
        </ConfirmDialog>
      )}
    </ShellPlaceholder>
  )
}

interface DefaultModelCardProps {
  chatModels: Model[]
  providers: Map<string, Provider>
  value: string
  loading: boolean
  error: string | null
  mutationError: string | null
  disabled: boolean
  pending: boolean
  onRetry: () => void
  onChange: (modelId: string) => void
}

function DefaultModelCard({
  chatModels,
  providers,
  value,
  loading,
  error,
  mutationError,
  disabled,
  pending,
  onRetry,
  onChange,
}: DefaultModelCardProps) {
  const hasCurrent = value !== '' && chatModels.some((model) => model.id === value)
  return (
    <section className={styles.defaultCard} aria-labelledby="default-model-title">
      <span className={styles.defaultIcon} aria-hidden="true">
        <Icon name="spark" size={ICON_SIZE.lg} />
      </span>
      <div className={styles.defaultInfo}>
        <h2 id="default-model-title">默认对话模型</h2>
        <p>新对话默认使用该模型，可在输入框临时切换</p>
        {error && (
          <div className={ui.formError} role="alert">
            <span>设置加载失败：{error}</span>
            <button type="button" className={cn(ui.btn, ui.btnSm, ui.btnGhost)} onClick={onRetry}>
              重试
            </button>
          </div>
        )}
        {mutationError && (
          <p className={styles.inlineError} role="alert">
            {mutationError}
          </p>
        )}
      </div>
      <div className={styles.defaultControl}>
        <label className="sr-only" htmlFor="default-model-select">
          默认对话模型
        </label>
        <select
          id="default-model-select"
          className={cn(ui.select, styles.defaultSelect)}
          value={hasCurrent ? value : ''}
          disabled={disabled}
          aria-busy={pending || loading}
          onChange={(event) => {
            const nextId = event.target.value
            if (nextId && nextId !== value) onChange(nextId)
          }}
        >
          {!hasCurrent && (
            <option value="" disabled>
              {loading
                ? '正在加载设置…'
                : chatModels.length === 0
                  ? '暂无可用对话模型'
                  : '请选择默认对话模型'}
            </option>
          )}
          {chatModels.map((model) => {
            const provider = providers.get(model.provider_id)
            const unusable =
              model.status !== 'enabled' || !provider || provider.key_status !== 'active'
            const reason =
              model.status !== 'enabled'
                ? '已停用'
                : !provider
                  ? '供应商缺失'
                  : provider.key_status === 'invalid'
                    ? '密钥无效'
                    : provider.key_status === 'disabled'
                      ? '密钥已停用'
                      : ''
            return (
              <option key={model.id} value={model.id} disabled={unusable}>
                {model.name}
                {provider ? ` · ${providerDisplayName(provider)}` : ''}
                {reason ? `（${reason}）` : ''}
              </option>
            )
          })}
        </select>
        {pending && (
          <span className={styles.defaultPending} role="status">
            <span className={ui.spinner} aria-hidden="true" /> 保存中…
          </span>
        )}
        {!loading && !error && chatModels.length === 0 && (
          <span className={ui.hint}>请先在下方模型列表添加对话模型</span>
        )}
      </div>
    </section>
  )
}
