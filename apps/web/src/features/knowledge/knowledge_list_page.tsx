import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { kbApi, modelsApi, type KBFolder, type KnowledgeBase } from '../../api/endpoints'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { FloatingPanel } from '../../components/ui/floating_panel'
import { Icon } from '../../components/ui/icon'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { downloadCsv } from '../../lib/download_csv'
import { formatDateTime, formatNumber } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { CreateKbModal } from './create_kb_modal'
import { FolderDialog } from './folder_dialog'
import { FolderCard, KbCard } from './kb_card'
import { KbBatchBar } from './kb_batch_bar'
import { KbEditDialog } from './kb_edit_dialog'
import { KbMoveDialog } from './kb_move_dialog'
import {
  docStatusLabel,
  kbErrorText,
  readKbCreateDraft,
  saveKbCreateDraft,
  type KbCreateDraft,
} from './knowledge_utils'
import { ICON_SIZE } from '../../lib/icon_size'
import { SkeletonList } from '../../components/ui/skeleton'

type KbSort = 'updated_at:desc' | 'created_at:desc' | 'created_at:asc'

const SORT_LABELS: Record<KbSort, string> = {
  'updated_at:desc': '最近修改',
  'created_at:desc': '最近创建',
  'created_at:asc': '最早创建',
}

const SORT_OPTIONS: KbSort[] = ['updated_at:desc', 'created_at:desc', 'created_at:asc']

function asSort(value: string | null): KbSort {
  return SORT_OPTIONS.includes(value as KbSort) ? (value as KbSort) : 'updated_at:desc'
}

interface MenuAnchor {
  kind: 'sort' | 'create'
}

export function KnowledgeListPage() {
  const navigate = useNavigate()
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()

  const [q, setQ] = useState('')
  const [debouncedQ, setDebouncedQ] = useState('')
  const sort = asSort(searchParams.get('sort'))
  const [activeFolder, setActiveFolder] = useState<string | null>(null)
  const [folderDialog, setFolderDialog] = useState<
    { mode: 'create' } | { mode: 'edit'; folder: KBFolder } | null
  >(null)
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<KBFolder | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [createDraft, setCreateDraft] = useState<Partial<KbCreateDraft> | null>(null)

  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [deleteTarget, setDeleteTarget] = useState<KnowledgeBase | null>(null)
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [deleteConfirmInput, setDeleteConfirmInput] = useState('')
  const [moveTarget, setMoveTarget] = useState<KnowledgeBase | null>(null)
  const [editTarget, setEditTarget] = useState<KnowledgeBase | null>(null)

  const [menu, setMenu] = useState<MenuAnchor['kind'] | null>(null)
  const sortBtnRef = useRef<HTMLButtonElement>(null)
  const sortPanelRef = useRef<HTMLDivElement>(null)
  const createBtnRef = useRef<HTMLButtonElement>(null)
  const createPanelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQ(q), 220)
    return () => window.clearTimeout(timer)
  }, [q])

  useEffect(() => {
    if (searchParams.get('create') !== '1') return
    setCreateDraft(readKbCreateDraft())
    setCreateOpen(true)
    const next = new URLSearchParams(searchParams)
    next.delete('create')
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])

  useEffect(() => {
    if (!menu) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (sortBtnRef.current?.contains(target) || sortPanelRef.current?.contains(target)) return
      if (createBtnRef.current?.contains(target) || createPanelRef.current?.contains(target)) return
      setMenu(null)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menu])

  const kbQuery = useInfiniteQuery({
    queryKey: ['knowledge-bases', debouncedQ, sort, activeFolder],
    queryFn: ({ pageParam }) =>
      kbApi.list({
        sort,
        limit: 50,
        ...(activeFolder ? { folder_id: activeFolder } : {}),
        ...(debouncedQ.trim() ? { q: debouncedQ.trim() } : {}),
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    refetchInterval: (query) => {
      const pages = query.state.data?.pages ?? []
      const reindexing = pages.some((page) =>
        page.items.some((item) => item.status === 'reindexing'),
      )
      return reindexing ? 2000 : false
    },
  })
  const items = useMemo(
    () => kbQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [kbQuery.data],
  )

  const foldersQuery = useQuery({
    queryKey: ['kb-folders'],
    queryFn: () => kbApi.listFolders(),
  })
  const folders = useMemo(() => foldersQuery.data?.items ?? [], [foldersQuery.data])
  const activeFolderObject =
    activeFolder && activeFolder !== 'root'
      ? (folders.find((folder) => folder.id === activeFolder) ?? null)
      : null

  useEffect(() => {
    if (!activeFolder || activeFolder === 'root' || !foldersQuery.isSuccess) return
    if (!folders.some((folder) => folder.id === activeFolder)) setActiveFolder(null)
  }, [activeFolder, folders, foldersQuery.isSuccess])

  const modelsQuery = useQuery({
    queryKey: ['models'],
    queryFn: () => modelsApi.listModels(),
    enabled: createOpen,
  })
  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: () => modelsApi.listProviders(),
    enabled: createOpen,
  })
  const models = useMemo(() => modelsQuery.data?.items ?? [], [modelsQuery.data])
  const providers = useMemo(() => providersQuery.data?.items ?? [], [providersQuery.data])
  const modelsLoading = modelsQuery.isPending || providersQuery.isPending
  const modelsError = modelsQuery.isError
    ? kbErrorText(modelsQuery.error, '加载模型列表失败')
    : providersQuery.isError
      ? kbErrorText(providersQuery.error, '加载供应商列表失败')
      : null

  const selectedSet = useMemo(() => new Set(selected), [selected])
  const visibleIds = useMemo(() => items.map((kb) => kb.id), [items])
  const allSelected = items.length > 0 && items.every((kb) => selectedSet.has(kb.id))
  const hasQuery = debouncedQ.trim().length > 0
  const showFolders = !activeFolder && !hasQuery && folders.length > 0

  const updateSort = (next: KbSort) => {
    setMenu(null)
    const params = new URLSearchParams(searchParams)
    if (next === 'updated_at:desc') params.delete('sort')
    else params.set('sort', next)
    setSearchParams(params, { replace: true })
  }

  const openCreate = () => {
    setMenu(null)
    setCreateDraft(null)
    setCreateOpen(true)
  }

  const closeCreate = () => {
    setCreateOpen(false)
    setCreateDraft(null)
  }

  const handleCreated = (kb: KnowledgeBase) => {
    void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
    void queryClient.invalidateQueries({ queryKey: ['kb-folders'] })
    toast(`知识库「${kb.name}」已创建`, 'success')
    closeCreate()
    navigate(`/knowledge/${kb.id}`)
  }

  const handleFolderSaved = (folder: KBFolder, mode: 'create' | 'edit') => {
    setFolderDialog(null)
    void queryClient.invalidateQueries({ queryKey: ['kb-folders'] })
    void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
    toast(mode === 'create' ? `文件夹「${folder.name}」已创建` : '文件夹已更新', 'success')
  }

  const handleDeleteFolder = async (folder: KBFolder) => {
    await kbApi.deleteFolder(folder.id)
    if (activeFolder === folder.id) setActiveFolder(null)
    void queryClient.invalidateQueries({ queryKey: ['kb-folders'] })
    void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
    toast(`文件夹「${folder.name}」已删除，内含知识库已移回根目录`, 'success')
  }

  const handleGoAddEmbedding = (draft: KbCreateDraft) => {
    saveKbCreateDraft(draft)
    navigate('/models?type=embedding&from=kb-create')
  }

  const toggleSelecting = () => {
    setSelecting((value) => !value)
    setSelected([])
  }

  const toggleSelected = (id: string) => {
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    )
  }

  const toggleAllVisible = (next: boolean) => {
    setSelected((current) => {
      if (next) return Array.from(new Set([...current, ...visibleIds]))
      return current.filter((id) => !visibleIds.includes(id))
    })
  }

  const exportKb = async (kb: KnowledgeBase) => {
    const docs = await kbApi.listDocuments(kb.id, { limit: 200 })
    const rows: Array<Array<string | number>> = [
      ['文件名称', '状态', '分块数', '创建时间', '更新时间'],
    ]
    for (const doc of docs.items) {
      rows.push([
        doc.name,
        doc.status === 'indexed' && doc.enabled === false ? '已停用' : docStatusLabel(doc.status),
        doc.chunk_count ?? 0,
        formatDateTime(doc.created_at),
        formatDateTime(doc.updated_at),
      ])
    }
    downloadCsv(`${kb.name}-文件清单.csv`, rows)
    toast(`已导出知识库「${kb.name}」的文件清单`, 'success')
  }

  const deleteSelected = async () => {
    const ids = [...selected]
    const names = items.filter((kb) => ids.includes(kb.id)).map((kb) => kb.name)
    for (const id of ids) await kbApi.remove(id)
    void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
    void queryClient.invalidateQueries({ queryKey: ['kb-folders'] })
    toast(
      names.length > 1 ? `已删除 ${names.length} 个知识库` : `知识库「${names[0]}」已删除`,
      'success',
    )
    setSelected([])
    setBatchDeleteOpen(false)
  }

  const singleDeleteConfirmed = deleteConfirmInput.trim() === (deleteTarget?.name ?? '').trim()
  const batchDeleteConfirmed = deleteConfirmInput.trim() === '删除' && selected.length > 0

  const headerTitle = activeFolderObject ? (
    <div className={styles.listCrumb}>
      <button
        type="button"
        className={styles.listCrumbLink}
        onClick={() => {
          setActiveFolder(null)
          setSelected([])
        }}
      >
        我的知识库
      </button>
      <span className={styles.listCrumbSep} aria-hidden="true">
        /
      </span>
      <span className={styles.listCrumbCurrent} title={activeFolderObject.name}>
        {activeFolderObject.name}
      </span>
    </div>
  ) : (
    <h2 className={styles.listTitle}>我的知识库</h2>
  )

  return (
    <>
      <div className={styles.page}>
        <div className={styles.listHead}>
          <div className={styles.listTitleBox}>{headerTitle}</div>
          <div className={styles.listFilters}>
            <label className={styles.listSearch}>
              <Icon name="search" size={ICON_SIZE.md} />
              <input
                type="text"
                value={q}
                placeholder="知识库名称"
                aria-label="搜索知识库名称"
                autoComplete="off"
                onChange={(event) => setQ(event.target.value)}
              />
              {q && (
                <button
                  type="button"
                  className={styles.listSearchClear}
                  aria-label="清空搜索"
                  onClick={() => setQ('')}
                >
                  ×
                </button>
              )}
            </label>
            <div className={styles.filterWrap}>
              <button
                type="button"
                ref={sortBtnRef}
                className={styles.filterBtn}
                aria-haspopup="menu"
                aria-expanded={menu === 'sort'}
                onClick={() => setMenu(menu === 'sort' ? null : 'sort')}
              >
                <span className={styles.filterTitle}>排序</span>
                <span className={styles.filterDiv} aria-hidden="true" />
                <span className={styles.filterValue}>{SORT_LABELS[sort]}</span>
                <Icon name="chevron-down" size={ICON_SIZE.sm} />
              </button>
              <FloatingPanel
                open={menu === 'sort'}
                anchorRef={sortBtnRef}
                panelRef={sortPanelRef}
                className={styles.menuPanel}
                align="start"
                gap={4}
                label="排序方式"
                onClose={() => setMenu(null)}
              >
                {SORT_OPTIONS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={sort === value}
                    className={cn(styles.menuItem, styles.menuItemRow)}
                    onClick={() => updateSort(value)}
                  >
                    <span>{SORT_LABELS[value]}</span>
                    {sort === value && <Icon name="check" size={ICON_SIZE.sm} />}
                  </button>
                ))}
              </FloatingPanel>
            </div>
          </div>
          <span className={styles.listSpacer} />
          <div className={styles.listActions}>
            {items.length > 0 && (
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline, selecting && styles.batchToggleOn)}
                aria-pressed={selecting}
                onClick={toggleSelecting}
              >
                <Icon name="check" size={ICON_SIZE.md} />
                批量管理
              </button>
            )}
            <div className={styles.createSplit}>
              <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={openCreate}>
                <Icon name="plus" size={ICON_SIZE.md} />
                新建知识库
              </button>
              <button
                type="button"
                ref={createBtnRef}
                className={cn(ui.btn, ui.btnPrimary, styles.createCaret)}
                aria-label="新建与导入选项"
                aria-haspopup="menu"
                aria-expanded={menu === 'create'}
                onClick={() => setMenu(menu === 'create' ? null : 'create')}
              >
                <Icon name="chevron-down" size={ICON_SIZE.sm} />
              </button>
              <FloatingPanel
                open={menu === 'create'}
                anchorRef={createBtnRef}
                panelRef={createPanelRef}
                className={styles.menuPanel}
                align="end"
                gap={4}
                label="新建与导入"
                onClose={() => setMenu(null)}
              >
                <button
                  type="button"
                  role="menuitem"
                  className={styles.menuItemStack}
                  onClick={() => {
                    setMenu(null)
                    setFolderDialog({ mode: 'create' })
                  }}
                >
                  <b>新建文件夹</b>
                  <small>创建知识库分组目录</small>
                </button>
              </FloatingPanel>
            </div>
          </div>
        </div>

        <div className={cn(styles.folderShell, activeFolderObject && styles.folderShellSplit)}>
          <div className={styles.listMain}>
            {kbQuery.isLoading ? (
              <SkeletonList rows={6} variant="grid" label="正在加载知识库…" />
            ) : kbQuery.isError ? (
              <div className={styles.stateCard} role="alert">
                <span className={styles.stateIcon} aria-hidden="true">
                  <Icon name="alert" size={ICON_SIZE.xl} />
                </span>
                <h2>知识库加载失败</h2>
                <p>{kbErrorText(kbQuery.error, '请检查网络后重试')}</p>
                <div className={styles.stateActions}>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnPrimary)}
                    onClick={() => void kbQuery.refetch()}
                  >
                    重试
                  </button>
                </div>
              </div>
            ) : items.length === 0 && !showFolders ? (
              <div className={styles.listEmpty}>
                <span className={styles.listEmptyIcon} aria-hidden="true">
                  <Icon name={hasQuery ? 'search' : 'file'} size={ICON_SIZE.xl} />
                </span>
                <b>
                  {hasQuery
                    ? '未找到匹配的知识库'
                    : activeFolderObject
                      ? '这个文件夹里还没有知识库'
                      : '还没有知识库'}
                </b>
                <span>
                  {hasQuery
                    ? `没有找到与「${debouncedQ.trim()}」相关的知识库，换个关键词或清空搜索。`
                    : activeFolderObject
                      ? '可以把已有知识库移动到这里，或直接新建一个知识库。'
                      : '创建知识库并上传文档，智能体对话时即可检索引用。'}
                </span>
                {hasQuery ? (
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                    onClick={() => setQ('')}
                  >
                    清空搜索
                  </button>
                ) : (
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm, ui.btnPrimary)}
                    onClick={openCreate}
                  >
                    新建知识库
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className={styles.kbGrid} data-long-list="grid">
                  {showFolders &&
                    folders.map((folder) => (
                      <FolderCard
                        key={folder.id}
                        name={folder.name}
                        description={folder.description}
                        updatedAt={folder.created_at}
                        kbCount={folder.kb_count ?? 0}
                        selecting={selecting}
                        menuItems={[
                          {
                            key: 'edit',
                            label: '编辑信息',
                            onSelect: () => setFolderDialog({ mode: 'edit', folder }),
                          },
                          {
                            key: 'delete',
                            label: '删除',
                            danger: true,
                            onSelect: () => setDeleteFolderTarget(folder),
                          },
                        ]}
                        onOpen={() => {
                          setActiveFolder(folder.id)
                          setSelected([])
                        }}
                      />
                    ))}
                  {items.map((kb) => (
                    <KbCard
                      key={kb.id}
                      kb={kb}
                      selecting={selecting}
                      selected={selectedSet.has(kb.id)}
                      menuItems={[
                        { key: 'edit', label: '编辑信息', onSelect: () => setEditTarget(kb) },
                        { key: 'move', label: '移动', onSelect: () => setMoveTarget(kb) },
                        { key: 'export', label: '导出', onSelect: () => void exportKb(kb) },
                        {
                          key: 'delete',
                          label: '删除',
                          danger: true,
                          onSelect: () => {
                            setDeleteConfirmInput('')
                            setDeleteTarget(kb)
                          },
                        },
                      ]}
                      onOpen={() => navigate(`/knowledge/${kb.id}`)}
                      onToggleSelect={() => toggleSelected(kb.id)}
                    />
                  ))}
                </div>
                {kbQuery.hasNextPage && (
                  <div className={styles.chunkLoadMore}>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnOutline)}
                      disabled={kbQuery.isFetchingNextPage}
                      onClick={() => void kbQuery.fetchNextPage()}
                    >
                      {kbQuery.isFetchingNextPage ? '加载中…' : '加载更多知识库'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          {activeFolderObject && (
            <aside className={styles.folderPanel} aria-label="文件夹信息">
              <div className={styles.folderPanelHead}>
                <Icon name="folder" size={ICON_SIZE.md} />
                <span className={styles.folderPanelName} title={activeFolderObject.name}>
                  {activeFolderObject.name}
                </span>
                <button
                  type="button"
                  className={styles.iconButton}
                  title="编辑信息"
                  aria-label="编辑信息"
                  onClick={() => setFolderDialog({ mode: 'edit', folder: activeFolderObject })}
                >
                  <Icon name="edit" size={ICON_SIZE.md} />
                </button>
              </div>
              <div className={styles.folderPanelIntro}>
                {activeFolderObject.description?.trim() || '这个文件夹还没有介绍'}
              </div>
              <div className={styles.folderPanelDiv} />
              <div className={styles.folderPanelLabel}>操作</div>
              <button
                type="button"
                className={styles.folderPanelDanger}
                onClick={() => setDeleteFolderTarget(activeFolderObject)}
              >
                <Icon name="trash" size={ICON_SIZE.md} />
                <span>删除文件夹</span>
              </button>
            </aside>
          )}
        </div>

        {selecting && (
          <KbBatchBar
            visibleCount={items.length}
            selectedCount={selected.length}
            allSelected={allSelected}
            onToggleAll={toggleAllVisible}
            onMove={() => {
              const first = items.find((kb) => selectedSet.has(kb.id))
              if (first) setMoveTarget(first)
            }}
            onDelete={() => {
              setDeleteConfirmInput('')
              setBatchDeleteOpen(true)
            }}
          />
        )}
      </div>

      {createOpen && (
        <CreateKbModal
          models={models}
          providers={providers}
          folders={folders}
          foldersLoading={foldersQuery.isLoading}
          defaultFolderId={activeFolderObject?.id ?? ''}
          modelsLoading={modelsLoading}
          modelsError={modelsError}
          initialDraft={createDraft}
          onClose={closeCreate}
          onCreated={handleCreated}
          onGoAddEmbedding={handleGoAddEmbedding}
          onRetryModels={() => {
            void modelsQuery.refetch()
            void providersQuery.refetch()
          }}
        />
      )}

      {folderDialog && (
        <FolderDialog
          key={folderDialog.mode === 'edit' ? folderDialog.folder.id : 'new-folder'}
          folder={folderDialog.mode === 'edit' ? folderDialog.folder : null}
          onClose={() => setFolderDialog(null)}
          onSaved={handleFolderSaved}
        />
      )}

      <KbEditDialog
        open={Boolean(editTarget)}
        kb={editTarget}
        onClose={() => setEditTarget(null)}
        onSaved={() => {
          void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
        }}
      />

      <KbMoveDialog
        open={Boolean(moveTarget)}
        kb={moveTarget}
        folders={folders}
        foldersLoading={foldersQuery.isLoading}
        onClose={() => setMoveTarget(null)}
        onSubmit={async (folderId) => {
          if (!moveTarget) return
          await kbApi.update(moveTarget.id, { folder_id: folderId ?? undefined })
          void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
          void queryClient.invalidateQueries({ queryKey: ['kb-folders'] })
          toast(
            folderId
              ? `已将「${moveTarget.name}」移动到文件夹`
              : `已将「${moveTarget.name}」移回根目录`,
            'success',
          )
          setMoveTarget(null)
          setSelected([])
        }}
      />

      <Modal
        open={Boolean(deleteTarget)}
        title="删除知识库"
        description="删除后知识库、其文档与索引一并移除，无法恢复"
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <button
              type="button"
              className={cn(ui.btn, ui.btnOutline)}
              onClick={() => setDeleteTarget(null)}
            >
              取消
            </button>
            <button
              type="button"
              className={cn(ui.btn, ui.btnDanger)}
              disabled={!singleDeleteConfirmed}
              onClick={() => {
                if (!deleteTarget) return
                void (async () => {
                  await kbApi.remove(deleteTarget.id)
                  void queryClient.invalidateQueries({ queryKey: ['knowledge-bases'] })
                  void queryClient.invalidateQueries({ queryKey: ['kb-folders'] })
                  toast(`知识库「${deleteTarget.name}」已删除`, 'success')
                  setDeleteTarget(null)
                })()
              }}
            >
              确认删除
            </button>
          </>
        }
      >
        <p className={styles.confirmHint}>请输入知识库名称「{deleteTarget?.name}」以确认删除：</p>
        <input
          type="text"
          className={ui.input}
          value={deleteConfirmInput}
          aria-label="输入知识库名称确认删除"
          onChange={(event) => setDeleteConfirmInput(event.target.value)}
        />
      </Modal>

      <Modal
        open={batchDeleteOpen}
        title={`删除 ${selected.length} 个知识库`}
        description="删除后这些知识库、其文档与索引一并移除，无法恢复"
        onClose={() => setBatchDeleteOpen(false)}
        footer={
          <>
            <button
              type="button"
              className={cn(ui.btn, ui.btnOutline)}
              onClick={() => setBatchDeleteOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className={cn(ui.btn, ui.btnDanger)}
              disabled={!batchDeleteConfirmed}
              onClick={() => void deleteSelected()}
            >
              确认删除
            </button>
          </>
        }
      >
        <p className={styles.confirmHint}>请输入「删除」以确认批量删除：</p>
        <input
          type="text"
          className={ui.input}
          value={deleteConfirmInput}
          aria-label="输入删除确认批量删除"
          onChange={(event) => setDeleteConfirmInput(event.target.value)}
        />
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteFolderTarget)}
        title="删除文件夹？"
        confirmLabel="确认删除"
        danger
        onClose={() => setDeleteFolderTarget(null)}
        onConfirm={async () => {
          if (deleteFolderTarget) await handleDeleteFolder(deleteFolderTarget)
        }}
      >
        {deleteFolderTarget && (
          <>
            删除文件夹「{deleteFolderTarget.name}」后，其中的{' '}
            {formatNumber(deleteFolderTarget.kb_count ?? 0)}{' '}
            个知识库会移回根目录，文档与索引不会删除。
          </>
        )}
      </ConfirmDialog>
    </>
  )
}
