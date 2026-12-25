import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { kbApi, modelsApi, type KBFolder, type KnowledgeBase } from '../../api/endpoints'
import { ShellPlaceholder } from '../../components/layout/app_shell'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { Icon } from '../../components/ui/icon'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { formatDateTime, formatNumber } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { CreateKbModal } from './create_kb_modal'
import { FolderDialog } from './folder_dialog'
import {
  kbErrorText,
  kbStatusLabel,
  modelName,
  readKbCreateDraft,
  saveKbCreateDraft,
  type KbCreateDraft,
} from './knowledge_utils'
import { ICON_SIZE } from '../../lib/icon_size'

type KbSort = 'updated_at:desc' | 'updated_at:asc' | 'created_at:desc'

const SORT_LABELS: Record<KbSort, string> = {
  'updated_at:desc': '最近更新',
  'updated_at:asc': '最早更新',
  'created_at:desc': '最新创建',
}

function initialOf(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? '知'
}

function asSort(value: string | null): KbSort {
  return value === 'updated_at:asc' || value === 'created_at:desc' ? value : 'updated_at:desc'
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
  const activeFolderLabel =
    activeFolder === null
      ? '全部'
      : activeFolder === 'root'
        ? '根目录'
        : (activeFolderObject?.name ?? '文件夹')

  useEffect(() => {
    if (!activeFolder || activeFolder === 'root' || !foldersQuery.isSuccess) return
    if (!folders.some((folder) => folder.id === activeFolder)) setActiveFolder(null)
  }, [activeFolder, folders, foldersQuery.isSuccess])

  const modelsQuery = useQuery({
    queryKey: ['models'],
    queryFn: () => modelsApi.listModels(),
    enabled: createOpen || items.length > 0,
  })
  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: () => modelsApi.listProviders(),
    enabled: createOpen || items.length > 0,
  })
  const models = useMemo(() => modelsQuery.data?.items ?? [], [modelsQuery.data])
  const providers = useMemo(() => providersQuery.data?.items ?? [], [providersQuery.data])
  const modelsLoading = modelsQuery.isPending || providersQuery.isPending
  const modelsError = modelsQuery.isError
    ? kbErrorText(modelsQuery.error, '加载模型列表失败')
    : providersQuery.isError
      ? kbErrorText(providersQuery.error, '加载供应商列表失败')
      : null

  const updateSort = (next: KbSort) => {
    const params = new URLSearchParams(searchParams)
    if (next === 'updated_at:desc') params.delete('sort')
    else params.set('sort', next)
    setSearchParams(params, { replace: true })
  }

  const openCreate = () => {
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

  const filteredEmpty = items.length === 0 && debouncedQ.trim().length > 0
  const folderEmpty =
    items.length === 0 && !filteredEmpty && !kbQuery.isLoading && activeFolder !== null
  const createButton = (
    <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={openCreate}>
      <Icon name="plus" size={ICON_SIZE.md} />
      新建知识库
    </button>
  )

  return (
    <ShellPlaceholder
      title="知识库"
      description="上传文档并构建可检索、可引用的个人知识库"
      actions={createButton}
    >
      <div className={styles.page}>
        <div className={styles.folderSection}>
          <div className={styles.folderHead}>
            <span className={styles.folderTitle}>文件夹</span>
            <div className={styles.folderActions}>
              {activeFolderObject && (
                <>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                    onClick={() => setFolderDialog({ mode: 'edit', folder: activeFolderObject })}
                  >
                    <Icon name="edit" size={ICON_SIZE.sm} />
                    编辑文件夹
                  </button>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm, ui.btnDangerLink)}
                    onClick={() => setDeleteFolderTarget(activeFolderObject)}
                  >
                    <Icon name="trash" size={ICON_SIZE.sm} />
                    删除文件夹
                  </button>
                </>
              )}
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                onClick={() => setFolderDialog({ mode: 'create' })}
              >
                <Icon name="plus" size={ICON_SIZE.sm} />
                新建文件夹
              </button>
            </div>
          </div>
          {foldersQuery.isError ? (
            <div className={styles.bannerError} role="alert">
              <span className={styles.bannerBody}>
                文件夹加载失败：{kbErrorText(foldersQuery.error, '请检查网络后重试')}
              </span>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                onClick={() => void foldersQuery.refetch()}
              >
                重试
              </button>
            </div>
          ) : (
            <div className={styles.folderTabs} role="navigation" aria-label="知识库文件夹">
              <button
                type="button"
                className={cn(styles.folderTab, activeFolder === null && styles.folderTabActive)}
                aria-pressed={activeFolder === null}
                onClick={() => setActiveFolder(null)}
              >
                全部
              </button>
              <button
                type="button"
                className={cn(styles.folderTab, activeFolder === 'root' && styles.folderTabActive)}
                aria-pressed={activeFolder === 'root'}
                onClick={() => setActiveFolder('root')}
              >
                根目录
              </button>
              {foldersQuery.isLoading && (
                <span className={styles.folderLoading} role="status">
                  正在加载文件夹…
                </span>
              )}
              {folders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  className={cn(
                    styles.folderTab,
                    activeFolder === folder.id && styles.folderTabActive,
                  )}
                  aria-pressed={activeFolder === folder.id}
                  onClick={() => setActiveFolder(folder.id)}
                >
                  {folder.name}
                  <span className={styles.folderCount}>{folder.kb_count ?? 0}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className={styles.toolbar}>
          <div className={styles.searchBox}>
            <Icon name="search" size={ICON_SIZE.md} className={styles.searchIcon} />
            <input
              type="search"
              className={cn(ui.input, styles.searchInput)}
              value={q}
              placeholder="搜索知识库名称"
              aria-label="搜索知识库"
              onChange={(event) => setQ(event.target.value)}
            />
            {q && (
              <button
                type="button"
                className={styles.clearBtn}
                aria-label="清空搜索"
                onClick={() => setQ('')}
              >
                <Icon name="x" size={ICON_SIZE.sm} />
              </button>
            )}
          </div>
          <select
            className={cn(ui.select, styles.sortSelect)}
            value={sort}
            aria-label="知识库排序"
            onChange={(event) => updateSort(asSort(event.target.value))}
          >
            {(Object.keys(SORT_LABELS) as KbSort[]).map((value) => (
              <option key={value} value={value}>
                {SORT_LABELS[value]}
              </option>
            ))}
          </select>
          <span className={styles.toolbarCount} role="status">
            {kbQuery.data ? `共 ${formatNumber(items.length)} 个知识库` : '正在加载…'}
          </span>
        </div>

        {kbQuery.isLoading ? (
          <div className={styles.stateCard} role="status" aria-busy="true">
            <span className={ui.spinner} aria-hidden="true" />
            <span>正在加载知识库…</span>
          </div>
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
        ) : items.length === 0 ? (
          <div className={styles.stateCard}>
            <span className={styles.stateIcon} aria-hidden="true">
              <Icon name={filteredEmpty ? 'search' : 'knowledge'} size={ICON_SIZE.xl} />
            </span>
            <h2>
              {filteredEmpty
                ? '没有找到匹配的知识库'
                : folderEmpty
                  ? activeFolder === 'root'
                    ? '根目录还没有知识库'
                    : `文件夹「${activeFolderLabel}」还没有知识库`
                  : '还没有知识库'}
            </h2>
            <p>
              {filteredEmpty
                ? `没有找到与「${debouncedQ.trim()}」匹配的知识库，请调整关键词或清空搜索`
                : folderEmpty
                  ? '新建知识库时可以选择当前文件夹；也可以在文件夹中切换或查看全部知识库'
                  : '新建一个知识库，上传 PDF、Word、Markdown、CSV 等文档，解析并建立索引后即可用于检索与对话引用'}
            </p>
            <div className={styles.stateActions}>
              {filteredEmpty ? (
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnOutline)}
                  onClick={() => setQ('')}
                >
                  清空搜索
                </button>
              ) : folderEmpty ? (
                <>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnOutline)}
                    onClick={() => setActiveFolder(null)}
                  >
                    查看全部知识库
                  </button>
                  <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={openCreate}>
                    <Icon name="plus" size={ICON_SIZE.md} />
                    新建知识库
                  </button>
                </>
              ) : (
                <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={openCreate}>
                  <Icon name="plus" size={ICON_SIZE.md} />
                  新建知识库
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            <div className={styles.grid}>
              {items.map((kb) => (
                <article key={kb.id} className={styles.kbCard}>
                  <Link to={`/knowledge/${kb.id}`} className={styles.kbCardLink}>
                    <span className="sr-only">打开知识库 </span>
                    <div className={styles.cardTop}>
                      <span
                        className={styles.cardIcon}
                        aria-hidden="true"
                        data-initial={initialOf(kb.name)}
                      />
                      <h2 className={styles.cardName}>{kb.name}</h2>
                      <span
                        className={cn(
                          styles.badge,
                          kb.status === 'ready' ? styles.badgeGreen : styles.badgeAmber,
                        )}
                      >
                        {kbStatusLabel(kb.status)}
                      </span>
                    </div>
                    <p className={styles.cardDesc}>
                      {kb.description?.trim() || '这个知识库还没有介绍'}
                    </p>
                    <div className={styles.cardFooter}>
                      <span className={styles.cardMeta}>
                        {formatNumber(kb.document_count)} 个文档 · {formatNumber(kb.chunk_count)}{' '}
                        个分段 · 更新于 {formatDateTime(kb.updated_at)}
                      </span>
                      <span className={styles.cardModel} title="索引模型">
                        {modelName(models, kb.embedding_model_id)}
                      </span>
                    </div>
                  </Link>
                </article>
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
    </ShellPlaceholder>
  )
}
