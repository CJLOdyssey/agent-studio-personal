import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useAuth } from '../../auth_context'
import {
  agentsApi,
  chatApi,
  kbApi,
  modelsApi,
  projectsApi,
  settingsApi,
  type Model,
} from '../../api/endpoints'
import type { KnowledgeBase } from '../../api/api_types'
import { errorMessage } from '../../lib/errors'
import { BRAND_MARK_SIZES } from '../../lib/brand'
import { BrandMark } from '../../components/ui/brand_mark'
import { Icon } from '../../components/ui/icon'
import { cn } from '../../lib/cn'
import { ChatComposer } from './chat_composer'
import { useAttachments } from './attachments'
import { KB_SELECTION_LIMIT } from './composer_utils'
import type { KnowledgeOption } from './composer_pickers'
import { LiveExchangeItem, ServerMessageItem } from './message_item'
import { useChatStream } from './use_chat_stream'
import styles from './chat_page.module.css'
import { ICON_SIZE } from '../../lib/icon_size'
import { SkeletonList } from '../../components/ui/skeleton'

function greeting(): string {
  const hour = new Date().getHours()
  if (hour < 6) return '夜深了，想做点什么？'
  if (hour < 12) return '上午好，想做点什么？'
  if (hour < 18) return '下午好，想做点什么？'
  return '晚上好，想做点什么？'
}

export function ChatPage() {
  const params = useParams<{ conversationId?: string }>()
  const conversationId = params.conversationId
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const projectContextId = searchParams.get('project') ?? ''
  const initialAgentId = searchParams.get('agent') ?? ''
  const { user } = useAuth()
  const [draft, setDraft] = useState('')
  const [tempModelId, setTempModelId] = useState('')
  const [selectedAgentId, setSelectedAgentId] = useState(initialAgentId)
  // null 表示未手动改动，跟随会话已保存的 kb_ids；一旦用户勾选即为数组（含空数组）。
  const [tempKbIds, setTempKbIds] = useState<string[] | null>(null)
  const attachments = useAttachments()
  const scrollRef = useRef<HTMLDivElement>(null)

  const providersQuery = useQuery({
    queryKey: ['providers', user?.id],
    queryFn: modelsApi.listProviders,
    enabled: Boolean(user),
    staleTime: 20_000,
  })
  const modelsQuery = useQuery({
    queryKey: ['models', user?.id],
    queryFn: () => modelsApi.listModels(),
    enabled: Boolean(user),
    staleTime: 20_000,
  })
  const agentsQuery = useQuery({
    queryKey: ['agents', user?.id],
    queryFn: async () => (await agentsApi.list()).items,
    enabled: Boolean(user),
    staleTime: 20_000,
  })
  const settingsQuery = useQuery({
    queryKey: ['settings', user?.id],
    queryFn: settingsApi.get,
    enabled: Boolean(user),
    staleTime: 20_000,
  })
  const projectContextQuery = useQuery({
    queryKey: ['project', projectContextId],
    queryFn: () => projectsApi.get(projectContextId),
    enabled: Boolean(user && projectContextId && !conversationId),
    retry: false,
  })
  const projectContext = projectContextQuery.data
  const projectArchived = projectContext?.status === 'archived'

  const conversationQuery = useQuery({
    queryKey: ['chat-conversation', conversationId],
    queryFn: () => chatApi.getConversation(conversationId!),
    enabled: Boolean(user && conversationId),
    retry: false,
  })
  const messagesQuery = useQuery({
    queryKey: ['chat-messages', conversationId],
    queryFn: () => chatApi.listMessages(conversationId!, { limit: 100 }),
    enabled: Boolean(user && conversationId),
    staleTime: 0,
  })
  const kbInfinite = useInfiniteQuery({
    queryKey: ['chat-knowledge-bases', user?.id],
    queryFn: ({ pageParam }) => kbApi.list({ limit: 100, cursor: pageParam ?? undefined }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: Boolean(user),
    staleTime: 30_000,
  })
  const knowledgeItems = useMemo<KnowledgeOption[]>(
    () =>
      (kbInfinite.data?.pages.flatMap((page) => page.items) ?? []).map((kb: KnowledgeBase) => ({
        id: kb.id,
        name: kb.name,
        status: kb.status,
        document_count: kb.document_count ?? null,
        description: kb.description ?? null,
      })),
    [kbInfinite.data],
  )

  // 切换会话时放弃未提交的临时选择，重新以会话保存值为准。
  useEffect(() => {
    setTempKbIds(null)
  }, [conversationId])

  const conversationKbIds = useMemo(
    () => conversationQuery.data?.kb_ids ?? [],
    [conversationQuery.data],
  )
  const selectedKbIds = tempKbIds ?? conversationKbIds
  const toggleKb = (id: string) => {
    const base = tempKbIds ?? conversationKbIds
    if (base.includes(id)) {
      setTempKbIds(base.filter((kbId) => kbId !== id))
    } else if (base.length < KB_SELECTION_LIMIT) {
      setTempKbIds([...base, id])
    }
  }
  const projectKbNote =
    projectContextId && projectContext && !projectArchived
      ? '项目关联的知识库会在发送时自动并入，无需重复勾选。'
      : null

  const availableModels = useMemo<Model[]>(() => {
    const providers = providersQuery.data?.items ?? []
    const activeProviders = new Set(
      providers
        .filter((provider) => provider.key_status === 'active')
        .map((provider) => provider.id),
    )
    return (modelsQuery.data?.items ?? []).filter(
      (model) =>
        model.type === 'chat' &&
        model.status === 'enabled' &&
        activeProviders.has(model.provider_id),
    )
  }, [modelsQuery.data, providersQuery.data])

  const defaultModelId = settingsQuery.data?.default_model_id ?? ''
  const conversationModelId = conversationQuery.data?.model_id ?? ''
  const effectiveModelId = useMemo(() => {
    const exists = (id: string) => availableModels.some((model) => model.id === id)
    if (tempModelId && exists(tempModelId)) return tempModelId
    if (conversationModelId && exists(conversationModelId)) return conversationModelId
    if (defaultModelId && exists(defaultModelId)) return defaultModelId
    return availableModels[0]?.id ?? ''
  }, [availableModels, conversationModelId, defaultModelId, tempModelId])

  const availableAgents = useMemo(
    () => (agentsQuery.data ?? []).filter((agent) => agent.id && agent.name),
    [agentsQuery.data],
  )
  const effectiveAgentId = availableAgents.some((agent) => agent.id === selectedAgentId)
    ? selectedAgentId
    : ''

  const stream = useChatStream({
    conversationId,
    onConversationCreated: (cid) => {
      navigate(`/chat/${encodeURIComponent(cid)}`)
    },
    onUserMessageCommitted: () => {
      setDraft('')
      setTempModelId('')
      attachments.clear()
    },
  })
  const { live, submitError, isStreaming, confirmToolCall, retryLastRun } = stream

  const inThread = Boolean(conversationId || live)
  const serverMessages = messagesQuery.data?.items ?? []
  const visibleMessages = useMemo(() => {
    if (!live) return serverMessages
    const latestUser = [...serverMessages].reverse().find((message) => message.role === 'user')
    const liveUserPersisted =
      live.kind === 'send' &&
      Boolean(live.user) &&
      latestUser?.content === live.user?.content &&
      latestUser?.status === 'complete'
    return serverMessages.filter((message) => {
      if (live.assistantMessageId && message.id === live.assistantMessageId) return false
      if (liveUserPersisted && message.id === latestUser?.id) return false
      return true
    })
  }, [live, serverMessages])

  const scrollKey = `${visibleMessages.length}:${live?.assistantContent.length ?? 0}:${live?.status ?? ''}`
  useEffect(() => {
    const container = scrollRef.current
    if (!container || !inThread) return
    const frame = window.requestAnimationFrame(() => {
      container.scrollTop = container.scrollHeight
    })
    return () => window.cancelAnimationFrame(frame)
  }, [scrollKey, inThread])

  const handleSend = () => {
    if (isStreaming) return
    const content = draft.trim()
    if (!content || attachments.uploading || attachments.hasErrors) return
    if (!effectiveModelId || availableModels.length === 0) return
    if (projectContextId && (!projectContext || projectArchived)) return
    const readyItems = attachments.items.filter((item) => item.status === 'ready' && item.id)
    void stream.sendMessage({
      conversationId,
      ...(projectContextId ? { projectId: projectContextId } : {}),
      ...(!conversationId && effectiveAgentId ? { agentId: effectiveAgentId } : {}),
      modelId: effectiveModelId,
      content,
      attachmentFileIds: attachments.readyIds,
      kbIds: selectedKbIds,
      attachments: readyItems.map((item) => ({
        name: item.name,
        size_bytes: item.size,
      })),
    })
  }

  const handleRetry = (messageId: string, modelName: string | null) => {
    if (!conversationId || isStreaming) return
    void stream.retryMessage(conversationId, messageId, modelName)
  }

  const handleStop = () => {
    void stream.stop()
  }

  const loadingModels = providersQuery.isLoading || modelsQuery.isLoading || settingsQuery.isLoading
  const noModels = !loadingModels && availableModels.length === 0
  const conversationMissing = Boolean(conversationId && conversationQuery.isError && !live)

  return (
    <div className={styles.chatPage}>
      {!inThread && (
        <section className={styles.home} aria-labelledby="chat-home-title">
          <div className={styles.homeInner}>
            <div className={styles.homeText}>
              {/* 空态用正式品牌图形标，不再用一枚与品牌无关的星形装饰图标。 */}
              <span className={styles.homeLogo} aria-hidden="true">
                <BrandMark variant="glyph" size={BRAND_MARK_SIZES.hero} />
              </span>
              <h1 id="chat-home-title" className={styles.greeting}>
                {greeting()}
              </h1>
              <p className={styles.homeSubtitle}>
                向 AgentStudio 提问，或添加文本/代码附件一起分析。回复由你配置的模型供应商实时生成。
              </p>
            </div>
            {projectContextId && (
              <div
                className={cn(
                  styles.projectContextBanner,
                  projectArchived && styles.projectContextBannerBlocked,
                )}
                role={projectArchived || projectContextQuery.isError ? 'alert' : 'status'}
              >
                <Icon
                  name={projectArchived || projectContextQuery.isError ? 'alert' : 'folder'}
                  size={ICON_SIZE.md}
                />
                <span>
                  {projectContextQuery.isLoading
                    ? '正在加载项目上下文…'
                    : projectContextQuery.isError
                      ? '项目不存在或已删除，无法在此项目中开始对话。'
                      : projectArchived
                        ? `项目「${projectContext?.name ?? ''}」已归档，请先恢复项目后再开始对话。`
                        : `正在项目「${projectContext?.name ?? ''}」中对话，项目指令、资料、记忆与关联知识库会自动带入。`}
                </span>
                <button
                  type="button"
                  className={styles.bannerBtn}
                  onClick={() => navigate('/chat')}
                >
                  退出项目上下文
                </button>
              </div>
            )}
            {noModels && (
              <div className={styles.modelBanner} role="status">
                <div className={styles.modelBannerText}>
                  <Icon name="info" size={ICON_SIZE.md} />
                  <span>还没有可用的对话模型。请先在「模型服务」添加供应商并启用对话模型。</span>
                </div>
                <button
                  type="button"
                  className={styles.bannerBtn}
                  onClick={() => navigate('/models')}
                >
                  去配置模型服务
                </button>
              </div>
            )}
            <ChatComposer
              variant="home"
              draft={draft}
              onDraftChange={setDraft}
              attachments={attachments}
              models={availableModels}
              modelId={effectiveModelId}
              onModelChange={setTempModelId}
              agents={availableAgents}
              agentId={effectiveAgentId}
              onAgentChange={(value) => {
                setSelectedAgentId(value)
                const agent = availableAgents.find((item) => item.id === value)
                if (
                  agent?.model_id &&
                  availableModels.some((model) => model.id === agent.model_id)
                ) {
                  setTempModelId(agent.model_id)
                }
              }}
              canSend={
                !noModels &&
                !loadingModels &&
                (!projectContextId || Boolean(projectContext && !projectArchived))
              }
              sendBlockedReason={
                loadingModels
                  ? '正在加载可用模型…'
                  : noModels
                    ? '还没有可用模型，请先在「模型服务」中配置并启用一个模型'
                    : undefined
              }
              isStreaming={isStreaming}
              submitError={submitError}
              onDismissError={stream.dismissSubmitError}
              onRetryError={() => {
                stream.dismissSubmitError()
                void retryLastRun()
              }}
              onSend={handleSend}
              onStop={handleStop}
              onConfigureModels={() => navigate('/models')}
              onAdjustBudget={() => navigate('/models?budget=adjust')}
              onDisableHardLimit={() => navigate('/models?budget=soft')}
              modelLoading={loadingModels}
              defaultModelId={defaultModelId}
              knowledge={{
                items: knowledgeItems,
                isLoading: kbInfinite.isLoading,
                isError: kbInfinite.isError,
                hasMore: kbInfinite.hasNextPage,
                isLoadingMore: kbInfinite.isFetchingNextPage,
                onLoadMore: () => void kbInfinite.fetchNextPage(),
                onRetry: () => void kbInfinite.refetch(),
              }}
              selectedKbIds={selectedKbIds}
              onToggleKb={toggleKb}
              onCreateKnowledge={() => navigate('/knowledge')}
              projectKbNote={projectKbNote}
            />
          </div>
        </section>
      )}

      {inThread && (
        <section className={styles.thread} aria-labelledby="chat-thread-title">
          <h1 id="chat-thread-title" className={styles.srOnly}>
            对话
          </h1>
          {conversationMissing ? (
            <div className={styles.stateBox} role="alert">
              <Icon name="alert" size={ICON_SIZE.xl} />
              <h2>无法打开该对话</h2>
              <p>{errorMessage(conversationQuery.error, '对话不存在或已被删除')}</p>
              <button type="button" className={styles.bannerBtn} onClick={() => navigate('/chat')}>
                新建对话
              </button>
            </div>
          ) : (
            <>
              <div ref={scrollRef} className={styles.threadScroll}>
                <div
                  className={styles.threadInner}
                  role="log"
                  aria-label="对话消息"
                  aria-live="polite"
                >
                  {conversationId && messagesQuery.isLoading && (
                    <SkeletonList rows={4} variant="detail" label="正在加载消息…" />
                  )}
                  {conversationId && messagesQuery.isError && !live && (
                    <div className={styles.stateBox} role="alert">
                      <h2>消息加载失败</h2>
                      <p>{errorMessage(messagesQuery.error)}</p>
                      <button
                        type="button"
                        className={styles.bannerBtn}
                        onClick={() => void messagesQuery.refetch()}
                      >
                        重试
                      </button>
                    </div>
                  )}
                  {conversationId &&
                    !messagesQuery.isLoading &&
                    !messagesQuery.isError &&
                    visibleMessages.length === 0 &&
                    !live && <p className={styles.loadingHint}>这个对话还没有消息。</p>}
                  {visibleMessages.map((message) => (
                    <ServerMessageItem
                      key={message.id}
                      message={message}
                      onRetry={(target) =>
                        handleRetry(target.id, target.model_name_snapshot ?? null)
                      }
                      retryDisabled={isStreaming}
                    />
                  ))}
                  {live && (
                    <LiveExchangeItem
                      live={live}
                      onConfirm={confirmToolCall}
                      onRetry={() => void retryLastRun()}
                      retryDisabled={isStreaming}
                    />
                  )}
                </div>
              </div>
              {noModels && (
                <div className={cn(styles.modelBanner, styles.modelBannerThread)} role="status">
                  <div className={styles.modelBannerText}>
                    <Icon name="info" size={ICON_SIZE.md} />
                    <span>当前没有可用的对话模型，请先启用模型或更换其他模型。</span>
                  </div>
                  <button
                    type="button"
                    className={styles.bannerBtn}
                    onClick={() => navigate('/models')}
                  >
                    去配置模型服务
                  </button>
                </div>
              )}
              <ChatComposer
                variant="thread"
                draft={draft}
                onDraftChange={setDraft}
                attachments={attachments}
                models={availableModels}
                modelId={effectiveModelId}
                onModelChange={setTempModelId}
                agentName={conversationQuery.data?.agent_name_snapshot ?? null}
                canSend={!noModels && !loadingModels}
                sendBlockedReason={
                  loadingModels
                    ? '正在加载可用模型…'
                    : noModels
                      ? '还没有可用模型，请先在「模型服务」中配置并启用一个模型'
                      : undefined
                }
                isStreaming={isStreaming}
                submitError={submitError}
                onDismissError={stream.dismissSubmitError}
                onRetryError={() => {
                  stream.dismissSubmitError()
                  void retryLastRun()
                }}
                onSend={handleSend}
                onStop={handleStop}
                onConfigureModels={() => navigate('/models')}
                onAdjustBudget={() => navigate('/models?budget=adjust')}
                onDisableHardLimit={() => navigate('/models?budget=soft')}
                modelLoading={loadingModels}
                defaultModelId={defaultModelId}
                knowledge={{
                  items: knowledgeItems,
                  isLoading: kbInfinite.isLoading,
                  isError: kbInfinite.isError,
                  hasMore: kbInfinite.hasNextPage,
                  isLoadingMore: kbInfinite.isFetchingNextPage,
                  onLoadMore: () => void kbInfinite.fetchNextPage(),
                  onRetry: () => void kbInfinite.refetch(),
                }}
                selectedKbIds={selectedKbIds}
                onToggleKb={toggleKb}
                onCreateKnowledge={() => navigate('/knowledge')}
                projectKbNote={projectKbNote}
              />
            </>
          )}
        </section>
      )}
    </div>
  )
}
