import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError } from '../../auth_store'
import { ChatStreamError, streamChatRequest, type ChatSseEvent } from '../../api/chat_stream'
import { chatApi, type Citation } from '../../api/endpoints'
import { formatRunStepLabel } from './chat_format'

export interface LiveAttachment {
  name: string
  size_bytes: number
  chars?: number
  excerpt?: string
}

export interface LiveError {
  code: string
  message: string
  retryable: boolean
  requestId?: string
}

export interface LiveExchange {
  kind: 'send' | 'retry'
  conversationId: string | null
  assistantMessageId: string | null
  user: { content: string; attachments: LiveAttachment[] } | null
  assistantContent: string
  status: 'connecting' | 'streaming' | 'done' | 'failed' | 'stopped'
  error: LiveError | null
  modelName: string | null
  runSteps: string[]
  citations: Citation[]
  usage: { input_tokens: number; output_tokens: number; usage_estimated: boolean } | null
}

export interface SendMessageInput {
  conversationId?: string
  projectId?: string
  modelId?: string
  content: string
  attachmentFileIds: string[]
  attachments?: LiveAttachment[]
}

interface UseChatStreamOptions {
  conversationId?: string
  onConversationCreated: (conversationId: string) => void
  onUserMessageCommitted: () => void
}

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `idem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function parseCitation(value: unknown): Citation | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const index = asNumber(record.index)
  const seq = asNumber(record.seq)
  const score = asNumber(record.score)
  const kbId = asString(record.kb_id)
  const kbName = asString(record.kb_name)
  const docId = asString(record.doc_id)
  const docName = asString(record.doc_name)
  const chunkId = asString(record.chunk_id)
  const excerpt = asString(record.excerpt)
  if (
    index === undefined ||
    !Number.isInteger(index) ||
    index < 1 ||
    index > 20 ||
    seq === undefined ||
    score === undefined ||
    !kbId ||
    !kbName ||
    !docId ||
    !docName ||
    !chunkId ||
    !excerpt
  ) {
    return null
  }
  const scoreKind =
    record.score_kind === 'relative' || record.score_kind === 'rerank'
      ? record.score_kind
      : undefined
  return {
    index,
    kb_id: kbId,
    kb_name: kbName,
    doc_id: docId,
    doc_name: docName,
    chunk_id: chunkId,
    seq,
    score,
    excerpt,
    ...(scoreKind ? { score_kind: scoreKind } : {}),
    ...(record.truncated === true ? { truncated: true } : {}),
  }
}

export function useChatStream(options: UseChatStreamOptions) {
  const queryClient = useQueryClient()
  const [live, setLive] = useState<LiveExchange | null>(null)
  const [submitError, setSubmitError] = useState<ApiError | null>(null)
  const liveRef = useRef<LiveExchange | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const stopRequestedRef = useRef(false)
  const sawErrorEventRef = useRef(false)
  const deltaBufferRef = useRef('')
  const flushTimerRef = useRef<number | null>(null)
  const optionsRef = useRef(options)
  optionsRef.current = options

  const updateLive = useCallback((updater: (current: LiveExchange) => LiveExchange) => {
    setLive((current) => {
      if (!current) return current
      const next = updater(current)
      liveRef.current = next
      return next
    })
  }, [])

  const flushDeltas = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current)
      flushTimerRef.current = null
    }
    const chunk = deltaBufferRef.current
    deltaBufferRef.current = ''
    if (!chunk) return
    updateLive((current) => ({
      ...current,
      assistantContent: current.assistantContent + chunk,
      status: current.status === 'connecting' ? 'streaming' : current.status,
    }))
  }, [updateLive])

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current !== null) return
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null
      flushDeltas()
    }, 50)
  }, [flushDeltas])

  const applyEvent = useCallback(
    (event: ChatSseEvent) => {
      flushDeltas()
      const data = event.data
      if (event.event === 'meta') {
        const cid = asString(data.conversation_id) ?? liveRef.current?.conversationId ?? null
        const mid = asString(data.message_id) ?? liveRef.current?.assistantMessageId ?? null
        const modelName = asString(data.model) ?? liveRef.current?.modelName ?? null
        const wasNewConversation =
          !liveRef.current?.conversationId && !optionsRef.current.conversationId
        updateLive((current) => ({
          ...current,
          conversationId: cid,
          assistantMessageId: mid,
          modelName,
        }))
        if (cid && wasNewConversation) optionsRef.current.onConversationCreated(cid)
        if (liveRef.current?.kind === 'send') optionsRef.current.onUserMessageCommitted()
        void queryClient.invalidateQueries({ queryKey: ['chat-conversations'] })
        return
      }
      if (event.event === 'delta') {
        const text = asString(data.text)
        if (!text) return
        deltaBufferRef.current += text
        scheduleFlush()
        return
      }
      if (event.event === 'run_step') {
        const label = formatRunStepLabel(data)
        if (label) {
          updateLive((current) => ({
            ...current,
            runSteps: [...current.runSteps, label],
            status: current.status === 'connecting' ? 'streaming' : current.status,
          }))
        }
        return
      }
      if (event.event === 'citations') {
        const raw = Array.isArray(data.citations)
          ? data.citations
          : Array.isArray(data.items)
            ? data.items
            : []
        const citations: Citation[] = []
        for (const item of raw) {
          const citation = parseCitation(item)
          if (citation) citations.push(citation)
        }
        updateLive((current) => ({ ...current, citations }))
        return
      }
      if (event.event === 'usage') {
        updateLive((current) => ({
          ...current,
          usage: {
            input_tokens: asNumber(data.input_tokens) ?? 0,
            output_tokens: asNumber(data.output_tokens) ?? 0,
            usage_estimated: Boolean(data.usage_estimated),
          },
        }))
        return
      }
      if (event.event === 'error') {
        sawErrorEventRef.current = true
        updateLive((current) => ({
          ...current,
          status: 'failed',
          error: {
            code: asString(data.code) ?? 'STREAM_ERROR',
            message: asString(data.message) ?? '生成中断，请重试。',
            retryable: data.retryable !== false,
            requestId: asString(data.request_id),
          },
        }))
        return
      }
      if (event.event === 'done') {
        flushDeltas()
        updateLive((current) => ({
          ...current,
          status: stopRequestedRef.current ? 'stopped' : 'done',
        }))
      }
    },
    [flushDeltas, queryClient, scheduleFlush, updateLive],
  )

  const finalize = useCallback(
    async (cid: string | null, assistantMessageId: string | null) => {
      flushDeltas()
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
      const invalidations: Array<Promise<unknown>> = [
        queryClient.invalidateQueries({ queryKey: ['chat-conversations'] }),
      ]
      if (cid) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: ['chat-messages', cid] }),
          queryClient.invalidateQueries({ queryKey: ['chat-conversation', cid] }),
          queryClient.invalidateQueries({ queryKey: ['chat-usage'] }),
        )
      }
      if (assistantMessageId) {
        invalidations.push(queryClient.invalidateQueries({ queryKey: ['usage-summary'] }))
      }
      await Promise.all(invalidations).catch(() => undefined)
      setLive(null)
      liveRef.current = null
    },
    [flushDeltas, queryClient],
  )

  const runStream = useCallback(
    async (path: string, body: unknown, initial: LiveExchange) => {
      const controller = new AbortController()
      abortRef.current = controller
      stopRequestedRef.current = false
      sawErrorEventRef.current = false
      deltaBufferRef.current = ''
      liveRef.current = initial
      setLive(initial)
      setSubmitError(null)
      let metaReceived = false
      try {
        await streamChatRequest({
          path,
          body,
          idempotencyKey: newIdempotencyKey(),
          signal: controller.signal,
          onEvent: (event) => {
            if (event.event === 'meta') metaReceived = true
            applyEvent(event)
          },
        })
        flushDeltas()
        const current = liveRef.current
        if (current && current.status !== 'failed' && !stopRequestedRef.current) {
          updateLive((entry) => ({ ...entry, status: 'done' }))
        }
        await finalize(current?.conversationId ?? null, current?.assistantMessageId ?? null)
      } catch (err) {
        const current = liveRef.current
        if (err instanceof DOMException && err.name === 'AbortError') {
          if (metaReceived && current) {
            if (!stopRequestedRef.current) {
              await chatApi
                .stopMessage(current.conversationId!, current.assistantMessageId!)
                .catch(() => undefined)
            }
            updateLive((entry) => ({ ...entry, status: 'stopped' }))
            await finalize(current.conversationId, current.assistantMessageId)
          } else {
            setLive(null)
            liveRef.current = null
          }
          return
        }
        const apiError =
          err instanceof ChatStreamError
            ? err.chatError
            : err instanceof ApiError
              ? err
              : new ApiError(0, 'NETWORK_ERROR', '网络异常，请检查网络后重试')
        if (!metaReceived && !sawErrorEventRef.current) {
          setLive(null)
          liveRef.current = null
          setSubmitError(apiError)
          return
        }
        if (!sawErrorEventRef.current) {
          updateLive((entry) => ({
            ...entry,
            status: 'failed',
            error: {
              code: apiError.code,
              message: apiError.message,
              retryable: true,
              requestId: apiError.requestId,
            },
          }))
        }
        await finalize(current?.conversationId ?? null, current?.assistantMessageId ?? null)
      } finally {
        if (abortRef.current === controller) abortRef.current = null
      }
    },
    [applyEvent, finalize, flushDeltas, updateLive],
  )

  const sendMessage = useCallback(
    async (input: SendMessageInput) => {
      if (liveRef.current) return
      if (input.attachmentFileIds.length > 5) {
        setSubmitError(new ApiError(400, 'VALIDATION_ERROR', '每条消息最多添加 5 个附件'))
        return
      }
      const body: Record<string, unknown> = { content: input.content }
      if (input.conversationId) body.conversation_id = input.conversationId
      if (input.projectId) body.project_id = input.projectId
      if (input.modelId) body.model_id = input.modelId
      if (input.attachmentFileIds.length > 0) body.attachment_file_ids = input.attachmentFileIds
      const initial: LiveExchange = {
        kind: 'send',
        conversationId: input.conversationId ?? null,
        assistantMessageId: null,
        user: { content: input.content, attachments: input.attachments ?? [] },
        assistantContent: '',
        status: 'connecting',
        error: null,
        modelName: null,
        runSteps: [],
        citations: [],
        usage: null,
      }
      await runStream('/v1/chat/stream', body, initial)
    },
    [runStream],
  )

  const retryMessage = useCallback(
    async (cid: string, messageId: string, modelName: string | null) => {
      if (liveRef.current) return
      const initial: LiveExchange = {
        kind: 'retry',
        conversationId: cid,
        assistantMessageId: messageId,
        user: null,
        assistantContent: '',
        status: 'connecting',
        error: null,
        modelName,
        runSteps: [],
        citations: [],
        usage: null,
      }
      await runStream(
        `/v1/conversations/${encodeURIComponent(cid)}/messages/${encodeURIComponent(messageId)}/retry`,
        undefined,
        initial,
      )
    },
    [runStream],
  )

  const stop = useCallback(async () => {
    const current = liveRef.current
    if (!current) return
    stopRequestedRef.current = true
    if (current.conversationId && current.assistantMessageId) {
      await chatApi
        .stopMessage(current.conversationId, current.assistantMessageId)
        .catch(() => undefined)
    }
    abortRef.current?.abort()
  }, [])

  const dismissSubmitError = useCallback(() => setSubmitError(null), [])

  const stopActive = useCallback(() => {
    const current = liveRef.current
    if (!current || !abortRef.current) return
    stopRequestedRef.current = true
    if (current.conversationId && current.assistantMessageId) {
      void chatApi
        .stopMessage(current.conversationId, current.assistantMessageId)
        .catch(() => undefined)
    }
    abortRef.current.abort()
  }, [])

  // Switching to a different conversation stops the stream owned by the previous one.
  const paramConversationId = options.conversationId
  useEffect(() => {
    const current = liveRef.current
    if (!current || !abortRef.current) return
    if (
      paramConversationId !== undefined &&
      current.conversationId !== null &&
      current.conversationId !== paramConversationId
    ) {
      stopActive()
    }
  }, [paramConversationId, stopActive])

  // Unmount stops any in-flight stream and persists partial content via stop endpoint.
  useEffect(() => {
    return () => {
      const current = liveRef.current
      if (!current || !abortRef.current) return
      if (current.conversationId && current.assistantMessageId) {
        void chatApi
          .stopMessage(current.conversationId, current.assistantMessageId)
          .catch(() => undefined)
      }
      abortRef.current.abort()
    }
  }, [])

  return {
    live,
    submitError,
    isStreaming:
      live !== null &&
      live.status !== 'failed' &&
      live.status !== 'done' &&
      live.status !== 'stopped',
    sendMessage,
    retryMessage,
    stop,
    dismissSubmitError,
  }
}
