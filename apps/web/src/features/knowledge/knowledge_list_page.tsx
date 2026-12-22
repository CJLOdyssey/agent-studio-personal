import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { kbApi, modelsApi, type KnowledgeBase } from '../../api/endpoints'
import { ShellPlaceholder } from '../../components/layout/app_shell'
import { Icon } from '../../components/ui/icon'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { formatDateTime, formatNumber } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { CreateKbModal } from './create_kb_modal'
import {
  kbErrorText,
  kbStatusLabel,
  modelName,
  readKbCreateDraft,
  saveKbCreateDraft,
  type KbCreateDraft,
} from './knowledge_utils'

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
    queryKey: ['knowledge-bases', debouncedQ, sort],
    queryFn: ({ pageParam }) =>
      kbApi.list({
        sort,
        limit: 50,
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
    toast(`知识库「${kb.name}」已创建`, 'success')
    closeCreate()
    navigate(`/knowledge/${kb.id}`)
  }

  const handleGoAddEmbedding = (draft: KbCreateDraft) => {
    saveKbCreateDraft(draft)
    navigate('/models?type=embedding&from=kb-create')
  }

  const filteredEmpty = items.length === 0 && debouncedQ.trim().length > 0
  const createButton = (
    <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={openCreate}>
      <Icon name="plus" size={16} />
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
        <div className={styles.toolbar}>
          <div className={styles.searchBox}>
            <Icon name="search" size={15} className={styles.searchIcon} />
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
                <Icon name="x" size={14} />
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
              <Icon name="alert" size={22} />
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
              <Icon name={filteredEmpty ? 'search' : 'knowledge'} size={22} />
            </span>
            <h2>{filteredEmpty ? '没有找到匹配的知识库' : '还没有知识库'}</h2>
            <p>
              {filteredEmpty
                ? `没有找到与「${debouncedQ.trim()}」匹配的知识库，请调整关键词或清空搜索`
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
              ) : (
                <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={openCreate}>
                  <Icon name="plus" size={15} />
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
                  <Link
                    to={`/knowledge/${kb.id}`}
                    className={styles.kbCardLink}
                    aria-label={`打开知识库 ${kb.name}`}
                  >
                    <div className={styles.cardTop}>
                      <span className={styles.cardIcon} aria-hidden="true">
                        {initialOf(kb.name)}
                      </span>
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
    </ShellPlaceholder>
  )
}
