import { useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { resourcesApi, type ResourceItem, type ResourceReference } from '../../api/endpoints'
import { ShellPlaceholder } from '../../components/layout/app_shell'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { Icon } from '../../components/ui/icon'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { errorMessage } from '../../lib/errors'
import { formatDateTime } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import { ResourceEditorModal } from './resource_editor_modal'
import { ToolEditorModal } from './tool_editor_modal'
import { McpEditorModal } from './mcp_editor_modal'
import styles from './resources.module.css'
import {
  RESOURCE_TABS,
  mcpConnectionLabel,
  resourceAvatarText,
  resourceLabel,
  resourceMatchesQuery,
  resourceMeta,
  resourceTabByKey,
  type ContentResourceType,
  type ResourceTabKey,
  type ResourceType,
} from './resources_utils'
import { ICON_SIZE } from '../../lib/icon_size'

type SupportedResource = ResourceItem & { type: ResourceType }

interface EditorState {
  key: number
  mode: 'create' | 'edit'
  resourceType: ResourceType
  resource: ResourceItem | null
}

function isSupportedResource(resource: ResourceItem): resource is SupportedResource {
  return (
    resource.type === 'skill' ||
    resource.type === 'prompt' ||
    resource.type === 'tool' ||
    resource.type === 'mcp'
  )
}

function resourceNameList(resources: ResourceItem[]): string {
  const names = resources.slice(0, 3).map((item) => `「${item.name}」`)
  return `${names.join('、')}${resources.length > 3 ? ` 等 ${resources.length} 项` : ''}`
}

export function ResourcesPage() {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const activeTab = resourceTabByKey(searchParams.get('tab'))
  const [search, setSearch] = useState('')
  const [batchMode, setBatchMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [bulkPending, setBulkPending] = useState(false)
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const [editorState, setEditorState] = useState<EditorState | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ResourceItem | null>(null)
  const [referenceTarget, setReferenceTarget] = useState<ResourceItem | null>(null)
  const editorSequence = useRef(0)

  const resourcesQuery = useQuery({
    queryKey: ['resources'],
    queryFn: async () => (await resourcesApi.list()).items,
  })
  const referencesQuery = useQuery({
    queryKey: ['resource-references', referenceTarget?.id],
    queryFn: async () => (await resourcesApi.references(referenceTarget!.id)).items,
    enabled: referenceTarget !== null,
  })

  const resources = useMemo(
    () => (resourcesQuery.data ?? []).filter(isSupportedResource),
    [resourcesQuery.data],
  )
  const activeResources = useMemo(
    () => resources.filter((resource) => resource.type === activeTab.type),
    [resources, activeTab.type],
  )
  const filtered = useMemo(
    () => activeResources.filter((resource) => resourceMatchesQuery(resource, search)),
    [activeResources, search],
  )
  const tabCounts = useMemo<Record<ResourceTabKey, number>>(
    () => ({
      skills: resources.filter(
        (resource) => resource.type === 'skill' && resourceMatchesQuery(resource, search),
      ).length,
      prompts: resources.filter(
        (resource) => resource.type === 'prompt' && resourceMatchesQuery(resource, search),
      ).length,
      tools: resources.filter(
        (resource) => resource.type === 'tool' && resourceMatchesQuery(resource, search),
      ).length,
      mcp: resources.filter(
        (resource) => resource.type === 'mcp' && resourceMatchesQuery(resource, search),
      ).length,
    }),
    [resources, search],
  )
  const selectedResources = useMemo(
    () => activeResources.filter((resource) => selectedIds.has(resource.id)),
    [activeResources, selectedIds],
  )
  const selectedVisibleResources = useMemo(
    () => filtered.filter((resource) => selectedIds.has(resource.id)),
    [filtered, selectedIds],
  )
  const allVisibleSelected =
    filtered.length > 0 && selectedVisibleResources.length === filtered.length
  const selectedReferenceCount = selectedResources.reduce(
    (sum, resource) => sum + resource.reference_count,
    0,
  )
  const selectedReferencedResources = selectedResources.filter(
    (resource) => resource.reference_count > 0,
  ).length

  const invalidateResources = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['resources'] }),
      queryClient.invalidateQueries({ queryKey: ['resource-references'] }),
      queryClient.invalidateQueries({ queryKey: ['agents'] }),
    ])
  }

  const switchTab = (key: ResourceTabKey) => {
    if (key === activeTab.key) return
    const next = new URLSearchParams(searchParams)
    if (key === 'skills') next.delete('tab')
    else next.set('tab', key)
    setSearchParams(next, { replace: true })
    setSelectedIds(new Set())
    setBatchMode(false)
  }

  const openCreate = () => {
    editorSequence.current += 1
    setEditorState({
      key: editorSequence.current,
      mode: 'create',
      resourceType: activeTab.type,
      resource: null,
    })
  }

  const openEdit = (resource: SupportedResource) => {
    editorSequence.current += 1
    setEditorState({
      key: editorSequence.current,
      mode: 'edit',
      resourceType: resource.type,
      resource,
    })
  }

  const handleSaved = (saved: ResourceItem) => {
    const mode = editorState?.mode
    setEditorState(null)
    void invalidateResources()
    toast(
      mode === 'create'
        ? `已创建${resourceLabel(saved.type as ResourceType)}「${saved.name}」`
        : `已保存${resourceLabel(saved.type as ResourceType)}「${saved.name}」`,
      'success',
    )
  }

  const toggleBatchMode = () => {
    setSelectedIds(new Set())
    setBatchMode((value) => !value)
  }

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAll = () => {
    setSelectedIds((prev) => {
      if (allVisibleSelected) {
        const next = new Set(prev)
        for (const resource of filtered) next.delete(resource.id)
        return next
      }
      const next = new Set(prev)
      for (const resource of filtered) next.add(resource.id)
      return next
    })
  }

  const handleBulkStatus = async (action: 'enable' | 'disable') => {
    const ids = Array.from(selectedIds)
    if (ids.length === 0 || bulkPending) return
    setBulkPending(true)
    try {
      const result = await resourcesApi.bulk({ action, ids })
      await invalidateResources()
      toast(
        `已${action === 'enable' ? '启用' : '停用'} ${result.affected} 项${activeTab.singular}`,
        'success',
      )
      setSelectedIds(new Set())
      setBatchMode(false)
    } catch (error) {
      toast(errorMessage(error, '批量操作失败，请稍后重试'), 'error')
    } finally {
      setBulkPending(false)
    }
  }

  const handleBulkDelete = async () => {
    const ids = selectedResources.map((resource) => resource.id)
    try {
      const result = await resourcesApi.bulk({ action: 'delete', ids })
      await invalidateResources()
      toast(`已删除 ${result.affected} 项${activeTab.singular}`, 'success')
      setSelectedIds(new Set())
      setBatchMode(false)
    } catch (error) {
      toast(errorMessage(error, '批量删除失败，请稍后重试'), 'error')
      throw error
    }
  }

  const handleDelete = async (resource: ResourceItem) => {
    try {
      await resourcesApi.remove(resource.id)
      await invalidateResources()
      toast(`已删除${resourceLabel(resource.type as ResourceType)}「${resource.name}」`, 'success')
    } catch (error) {
      toast(errorMessage(error, '删除失败，请稍后重试'), 'error')
      throw error
    }
  }

  const clearSearch = () => {
    setSearch('')
    setSelectedIds(new Set())
  }

  const headerActions = (
    <div className={styles.headerActions}>
      <label className={styles.searchBox}>
        <span className={styles.srOnly}>搜索{activeTab.label}</span>
        <Icon name="search" size={ICON_SIZE.md} className={styles.searchIcon} />
        <input
          type="search"
          className={cn(ui.input, styles.searchInput)}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            setSelectedIds(new Set())
          }}
          placeholder={`搜索${activeTab.label}`}
          aria-label={`搜索${activeTab.label}`}
        />
        {search.length > 0 && (
          <button
            type="button"
            className={styles.searchClear}
            aria-label="清除搜索关键词"
            onClick={clearSearch}
          >
            <Icon name="x" size={ICON_SIZE.sm} />
          </button>
        )}
      </label>
      {activeResources.length > 0 && (
        <button
          type="button"
          className={cn(ui.btn, ui.btnOutline)}
          aria-pressed={batchMode}
          onClick={toggleBatchMode}
        >
          {batchMode ? '退出批量管理' : '批量管理'}
        </button>
      )}
      <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={openCreate}>
        <Icon name="plus" size={ICON_SIZE.md} />
        新建{activeTab.singular}
      </button>
    </div>
  )

  return (
    <ShellPlaceholder
      title="资源库"
      description="管理可复用的技能、提示词、工具与 MCP 服务，在智能体中按需引用"
      actions={headerActions}
    >
      <div className={styles.page}>
        <div className={styles.tabs} role="tablist" aria-label="资源类型">
          {RESOURCE_TABS.map((tab) => {
            const active = tab.key === activeTab.key
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                id={`resource-tab-${tab.key}`}
                aria-selected={active}
                aria-controls="resource-panel"
                tabIndex={active ? 0 : -1}
                className={cn(styles.tab, active && styles.tabActive)}
                onClick={() => switchTab(tab.key)}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                  event.preventDefault()
                  const index = RESOURCE_TABS.findIndex((item) => item.key === tab.key)
                  const offset = event.key === 'ArrowRight' ? 1 : -1
                  const nextTab =
                    RESOURCE_TABS[(index + offset + RESOURCE_TABS.length) % RESOURCE_TABS.length]!
                  switchTab(nextTab.key)
                  window.setTimeout(() => {
                    document.getElementById(`resource-tab-${nextTab.key}`)?.focus()
                  }, 0)
                }}
              >
                {tab.label}
                <span className={styles.tabCount} aria-label={`${tabCounts[tab.key]} 项`}>
                  {tabCounts[tab.key]}
                </span>
              </button>
            )
          })}
        </div>

        <div
          id="resource-panel"
          role="tabpanel"
          aria-labelledby={`resource-tab-${activeTab.key}`}
          className={styles.panel}
        >
          <div className={styles.listMetaRow}>
            <span className={styles.listCount} aria-live="polite">
              {resourcesQuery.isSuccess
                ? search.trim()
                  ? `找到 ${filtered.length} 项 · 共 ${activeResources.length} 项${activeTab.label}`
                  : `共 ${activeResources.length} 项${activeTab.label}`
                : '正在加载…'}
            </span>
          </div>

          {resourcesQuery.isError ? (
            <div className={styles.bannerError} role="alert">
              <span className={styles.bannerBody}>
                资源加载失败：{errorMessage(resourcesQuery.error, '请检查网络后重试')}
              </span>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                onClick={() => void resourcesQuery.refetch()}
              >
                重试
              </button>
            </div>
          ) : resourcesQuery.isPending ? (
            <div className={styles.stateCard} role="status">
              <span className={ui.spinner} aria-hidden="true" />
              正在加载资源…
            </div>
          ) : activeResources.length === 0 ? (
            <div className={styles.stateCard}>
              <div className={styles.stateIcon} aria-hidden="true">
                <Icon name="resources" size={ICON_SIZE.xl} />
              </div>
              <h2 className={styles.stateTitle}>{activeTab.emptyTitle}</h2>
              <p className={styles.stateText}>{activeTab.emptyDescription}</p>
              <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={openCreate}>
                <Icon name="plus" size={ICON_SIZE.md} />
                新建{activeTab.singular}
              </button>
            </div>
          ) : filtered.length === 0 ? (
            <div className={styles.stateCard}>
              <div className={styles.stateIcon} aria-hidden="true">
                <Icon name="search" size={ICON_SIZE.xl} />
              </div>
              <h2 className={styles.stateTitle}>没有找到匹配的{activeTab.label}</h2>
              <p className={styles.stateText}>尝试换一个关键词，或清空搜索条件。</p>
              <button type="button" className={cn(ui.btn, ui.btnOutline)} onClick={clearSearch}>
                清空搜索
              </button>
            </div>
          ) : (
            <>
              {batchMode && (
                <div className={styles.batchBar} role="region" aria-label="批量操作">
                  <label className={styles.selectAllLabel}>
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAll}
                      disabled={bulkPending}
                    />
                    全选当前列表
                  </label>
                  <span className={styles.batchCount} aria-live="polite">
                    已选 {selectedResources.length} 项
                  </span>
                  <div className={styles.batchActions}>
                    {activeTab.type === 'mcp' && (
                      <span className={ui.hint}>MCP 连接状态由真实连接维护，不支持批量启停</span>
                    )}
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                      disabled={
                        selectedResources.length === 0 || bulkPending || activeTab.type === 'mcp'
                      }
                      onClick={() => void handleBulkStatus('enable')}
                    >
                      批量启用
                    </button>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                      disabled={
                        selectedResources.length === 0 || bulkPending || activeTab.type === 'mcp'
                      }
                      onClick={() => void handleBulkStatus('disable')}
                    >
                      批量停用
                    </button>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnSm, ui.btnDanger)}
                      disabled={selectedResources.length === 0 || bulkPending}
                      onClick={() => setBulkDeleteOpen(true)}
                    >
                      批量删除
                    </button>
                  </div>
                </div>
              )}

              <div className={styles.grid}>
                {filtered.map((resource) => {
                  const selected = selectedIds.has(resource.id)
                  const label = resourceLabel(resource.type)
                  return (
                    <article
                      key={resource.id}
                      className={cn(
                        styles.resourceCard,
                        batchMode && styles.resourceCardBatch,
                        selected && styles.resourceCardSelected,
                      )}
                    >
                      <button
                        type="button"
                        className={styles.cardMain}
                        onClick={() => (batchMode ? toggleSelect(resource.id) : openEdit(resource))}
                        aria-pressed={batchMode ? selected : undefined}
                      >
                        <span className="sr-only">
                          {batchMode
                            ? `${selected ? '取消选择' : '选择'}${label} `
                            : `编辑${label} `}
                        </span>
                        <span className={styles.cardTop}>
                          <span
                            className={styles.cardAvatar}
                            aria-hidden="true"
                            data-avatar={resourceAvatarText(resource.name)}
                          />
                          <span className={styles.cardName}>{resource.name}</span>
                          {batchMode ? (
                            <span
                              className={cn(
                                styles.checkboxVisual,
                                selected && styles.checkboxChecked,
                              )}
                              aria-hidden="true"
                            >
                              {selected && <Icon name="check" size={ICON_SIZE.sm} />}
                            </span>
                          ) : resource.type === 'mcp' ? (
                            <span
                              className={cn(
                                styles.statusBadge,
                                resource.mcp?.connection_status === 'connected'
                                  ? undefined
                                  : resource.mcp?.connection_status === 'error'
                                    ? styles.statusError
                                    : styles.statusDisabled,
                              )}
                            >
                              {mcpConnectionLabel(resource.mcp?.connection_status ?? 'pending')}
                            </span>
                          ) : (
                            <span
                              className={cn(
                                styles.statusBadge,
                                resource.status === 'disabled' && styles.statusDisabled,
                              )}
                            >
                              {resource.status === 'enabled' ? '已启用' : '已停用'}
                            </span>
                          )}
                        </span>
                        <span className={styles.cardDesc}>
                          {resource.description?.trim() || '暂无说明'}
                        </span>
                      </button>
                      <div className={styles.cardFooter}>
                        <span
                          className={styles.cardMeta}
                          title={`更新于 ${formatDateTime(resource.updated_at)}`}
                        >
                          {resourceMeta(resource)}
                        </span>
                        {!batchMode && (
                          <div className={styles.cardActions}>
                            <button
                              type="button"
                              className={styles.refButton}
                              onClick={() => setReferenceTarget(resource)}
                            >
                              <span className="sr-only">
                                查看{label} {resource.name} 的引用智能体（{resource.reference_count}
                                ）{' '}
                              </span>
                              引用 {resource.reference_count}
                            </button>
                            <button
                              type="button"
                              className={styles.cardAction}
                              onClick={() => openEdit(resource)}
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              className={cn(styles.cardAction, styles.cardActionDanger)}
                              onClick={() => setDeleteTarget(resource)}
                              aria-label={`删除${label} ${resource.name}`}
                            >
                              删除
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {editorState &&
        (editorState.resourceType === 'tool' ? (
          <ToolEditorModal
            key={editorState.key}
            open
            mode={editorState.mode}
            resource={editorState.resource}
            onClose={() => setEditorState(null)}
            onSaved={handleSaved}
            onChanged={() => void invalidateResources()}
          />
        ) : editorState.resourceType === 'mcp' ? (
          <McpEditorModal
            key={editorState.key}
            open
            mode={editorState.mode}
            resource={editorState.resource}
            onClose={() => setEditorState(null)}
            onSaved={handleSaved}
            onChanged={() => void invalidateResources()}
          />
        ) : (
          <ResourceEditorModal
            key={editorState.key}
            open
            mode={editorState.mode}
            resourceType={editorState.resourceType as ContentResourceType}
            resource={editorState.resource}
            onClose={() => setEditorState(null)}
            onSaved={handleSaved}
          />
        ))}

      <ConfirmDialog
        open={deleteTarget !== null}
        title={
          deleteTarget
            ? `删除${resourceLabel(deleteTarget.type as ResourceType)}「${deleteTarget.name}」`
            : '删除资源'
        }
        confirmLabel={
          deleteTarget ? `删除${resourceLabel(deleteTarget.type as ResourceType)}` : '删除'
        }
        danger
        onConfirm={async () => {
          if (deleteTarget) await handleDelete(deleteTarget)
        }}
        onClose={() => setDeleteTarget(null)}
      >
        {deleteTarget && (
          <div className={styles.confirmBody}>
            {deleteTarget.reference_count > 0 ? (
              <p>
                当前有 <strong>{deleteTarget.reference_count}</strong> 个智能体引用该
                {resourceLabel(deleteTarget.type as ResourceType)}
                ，删除后将自动解除关联并更新这些智能体的版本。
              </p>
            ) : (
              <p>当前没有智能体引用该{resourceLabel(deleteTarget.type as ResourceType)}。</p>
            )}
            <p>删除后不可恢复。</p>
          </div>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={bulkDeleteOpen}
        title={`批量删除 ${selectedResources.length} 项${activeTab.singular}`}
        confirmLabel="确认删除"
        danger
        onConfirm={handleBulkDelete}
        onClose={() => setBulkDeleteOpen(false)}
      >
        <div className={styles.confirmBody}>
          <p>将删除：{resourceNameList(selectedResources)}。</p>
          {selectedReferencedResources > 0 ? (
            <p>
              其中 <strong>{selectedReferencedResources}</strong> 项资源共有{' '}
              <strong>{selectedReferenceCount}</strong>{' '}
              处智能体引用，删除后将自动解除关联并更新相关智能体版本。
            </p>
          ) : (
            <p>所选资源当前没有智能体引用。</p>
          )}
          <p>删除后不可恢复。</p>
        </div>
      </ConfirmDialog>

      <Modal
        open={referenceTarget !== null}
        title={referenceTarget ? `引用「${referenceTarget.name}」的智能体` : '引用该资源的智能体'}
        description={
          referenceTarget
            ? `${resourceLabel(referenceTarget.type as ResourceType)} · ${referencesQuery.data?.length ?? referenceTarget.reference_count} 个智能体正在引用`
            : undefined
        }
        onClose={() => setReferenceTarget(null)}
        footer={
          <button
            type="button"
            className={cn(ui.btn, ui.btnOutline)}
            onClick={() => setReferenceTarget(null)}
          >
            关闭
          </button>
        }
      >
        {referencesQuery.isPending ? (
          <div className={styles.referenceState} role="status">
            <span className={ui.spinner} aria-hidden="true" />
            正在加载引用智能体…
          </div>
        ) : referencesQuery.isError ? (
          <div className={styles.bannerError} role="alert">
            <span className={styles.bannerBody}>
              引用列表加载失败：{errorMessage(referencesQuery.error, '请稍后重试')}
            </span>
            <button
              type="button"
              className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
              onClick={() => void referencesQuery.refetch()}
            >
              重试
            </button>
          </div>
        ) : (referencesQuery.data ?? []).length === 0 ? (
          <div className={styles.referenceState}>
            暂无智能体引用该
            {referenceTarget ? resourceLabel(referenceTarget.type as ResourceType) : '资源'}。
          </div>
        ) : (
          <ul className={styles.referenceList}>
            {(referencesQuery.data ?? []).map((agent: ResourceReference) => (
              <li key={agent.id} className={styles.referenceItem}>
                <span className={styles.referenceAvatar} aria-hidden="true">
                  {agent.icon?.trim() || resourceAvatarText(agent.name)}
                </span>
                <span className={styles.referenceBody}>
                  <span className={styles.referenceName}>{agent.name}</span>
                  <span className={styles.referenceDesc}>
                    {agent.description?.trim() || '暂无说明'}
                  </span>
                </span>
                <Link
                  to={`/agents/${agent.id}`}
                  className={styles.referenceLink}
                  onClick={() => setReferenceTarget(null)}
                >
                  查看智能体
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </ShellPlaceholder>
  )
}
