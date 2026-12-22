import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../../auth_store'
import { ChatStreamError, streamChatRequest, type ChatSseEvent } from '../../api/chat_stream'
import { agentsApi, type Citation } from '../../api/endpoints'
import { formatRunStepLabel } from '../chat/chat_format'

export interface TrialError {
  code: string
  message: string
  retryable: boolean
  requestId?: string
}

export interface TrialUsage {
  input_tokens: number
  output_tokens: number
  usage_estimated: boolean
}

export interface TrialToolSummary {
  callId: string
  toolName: string
  status: string
  riskLevel?: string
  summary?: string
  durationMs?: number
  errorCode?: string
}

export interface TrialExchange {
  id: string
  user: string
  assistantContent: string
  status: 'done' | 'failed' | 'stopped'
  error: TrialError | null
  modelName: string | null
  runSteps: string[]
  citations: Citation[]
  toolCalls: TrialToolSummary[]
  usage: TrialUsage | null
  durationMs: number | null
  createdAt: string
}

export interface TrialLive {
  user: string
  assistantContent: string
  status: 'connecting' | 'streaming' | 'done' | 'failed' | 'stopped'
  error: TrialError | null
  modelName: string | null
  runSteps: string[]
  citations: Citation[]
  toolCalls: TrialToolSummary[]
  usage: TrialUsage | null
  durationMs: number | null
}

const STORAGE_PREFIX = 'agentstudio:agent-trial:v1:'
const MAX_TRIAL_ITEMS = 30

function storageKey(agentId: string): string {
  return `${STORAGE_PREFIX}${agentId}`
}

function randomKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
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

function parseToolCallEvent(data: Record<string, unknown>): TrialToolSummary | null {
  const toolName = asString(data.tool_name) ?? asString(data.name)
  if (!toolName) return null
  const callId = asString(data.call_id) ?? asString(data.id) ?? randomKey('call')
  return {
    callId,
    toolName,
    status: asString(data.status) ?? 'done',
    ...(asString(data.risk_level) ? { riskLevel: asString(data.risk_level) } : {}),
    ...(asString(data.result_summary)
      ? { summary: asString(data.result_summary) }
      : asString(data.summary)
        ? { summary: asString(data.summary) }
        : {}),
    ...(asNumber(data.duration_ms) !== undefined ? { durationMs: asNumber(data.duration_ms) } : {}),
    ...(asString(data.error_code) ? { errorCode: asString(data.error_code) } : {}),
  }
}

function loadHistory(agentId: string): TrialExchange[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.sessionStorage.getItem(storageKey(agentId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as { items?: unknown }
    if (!Array.isArray(parsed.items)) return []
    return parsed.items.filter(
      (item): item is TrialExchange =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as TrialExchange).id === 'string' &&
        typeof (item as TrialExchange).user === 'string' &&
        typeof (item as TrialExchange).assistantContent === 'string',
    )
  } catch {
    return []
  }
}

function saveHistory(agentId: string, items: TrialExchange[]): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(storageKey(agentId), JSON.stringify({ items }))
  } catch {
    // Session storage can be unavailable or full; in-memory trial still works.
  }
}

export function useAgentTrial(agentId: string) {
  const [items, setItems] = useState<TrialExchange[]>(() => loadHistory(agentId))
  const [live, setLive] = useState<TrialLive | null>(null)
  const [submitError, setSubmitError] = useState<ApiError | null>(null)
  const [clearing, setClearing] = useState(false)
  const liveRef = useRef<TrialLive | null>(null)
  const itemsRef = useRef<TrialExchange[]>(items)
  const abortRef = useRef<AbortController | null>(null)
  const stopRequestedRef = useRef(false)
  const clearRequestedRef = useRef(false)
  const sawErrorEventRef = useRef(false)
  const deltaBufferRef = useRef('')
  const flushTimerRef = useRef<number | null>(null)

  useEffect(() => {
    abortRef.current?.abort()
    setItems(loadHistory(agentId))
    itemsRef.current = loadHistory(agentId)
    setLive(null)
    liveRef.current = null
    setSubmitError(null)
  }, [agentId])

  useEffect(
    () => () => {
      abortRef.current?.abort()
      if (flushTimerRef.current !== null) window.clearTimeout(flushTimerRef.current)
    },
    [],
  )

  const updateLive = useCallback((updater: (current: TrialLive) => TrialLive) => {
    const current = liveRef.current
    if (!current) return
    const next = updater(current)
    liveRef.current = next
    setLive(next)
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
    }, 40)
  }, [flushDeltas])

  const persistExchange = useCallback(
    (exchange: TrialExchange) => {
      const next = [...itemsRef.current, exchange].slice(-MAX_TRIAL_ITEMS)
      itemsRef.current = next
      setItems(next)
      saveHistory(agentId, next)
    },
    [agentId],
  )

  const applyEvent = useCallback(
    (event: ChatSseEvent) => {
      flushDeltas()
      const data = event.data
      if (event.event === 'meta') {
        updateLive((current) => ({
          ...current,
          modelName: asString(data.model) ?? current.modelName,
        }))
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
        for (const entry of raw) {
          const citation = parseCitation(entry)
          if (citation) citations.push(citation)
        }
        updateLive((current) => ({ ...current, citations }))
        return
      }
      if (event.event === 'tool_call') {
        const toolCall = parseToolCallEvent(data)
        if (!toolCall) return
        updateLive((current) => {
          const existing = current.toolCalls.findIndex((item) => item.callId === toolCall.callId)
          if (existing < 0) return { ...current, toolCalls: [...current.toolCalls, toolCall] }
          const next = [...current.toolCalls]
          next[existing] = toolCall
          return { ...current, toolCalls: next }
        })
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
            message: asString(data.message) ?? '试运行生成失败，请重试。',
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
          durationMs: asNumber(data.duration_ms) ?? current.durationMs,
        }))
      }
    },
    [flushDeltas, scheduleFlush, updateLive],
  )

  const finalize = useCallback(
    (outcomeStatus?: TrialLive['status']) => {
      flushDeltas()
      const current = liveRef.current
      if (!current) return
      const status =
        outcomeStatus ??
        (current.status === 'done' || current.status === 'failed' || current.status === 'stopped'
          ? current.status
          : 'failed')
      const finalStatus: TrialExchange['status'] =
        status === 'done' || status === 'stopped' ? status : 'failed'
      const exchange: TrialExchange = {
        id: randomKey('trial'),
        user: current.user,
        assistantContent: current.assistantContent,
        status: finalStatus,
        error: current.error,
        modelName: current.modelName,
        runSteps: current.runSteps,
        citations: current.citations,
        toolCalls: current.toolCalls,
        usage: current.usage,
        durationMs: current.durationMs,
        createdAt: new Date().toISOString(),
      }
      if (exchange.user || exchange.assistantContent || exchange.error) persistExchange(exchange)
      setLive(null)
      liveRef.current = null
    },
    [flushDeltas, persistExchange],
  )

  const send = useCallback(
    async (rawMessage: string) => {
      const message = rawMessage.trim()
      if (!message || liveRef.current) return
      const controller = new AbortController()
      abortRef.current = controller
      stopRequestedRef.current = false
      clearRequestedRef.current = false
      sawErrorEventRef.current = false
      deltaBufferRef.current = ''
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current)
        flushTimerRef.current = null
      }
      const initial: TrialLive = {
        user: message,
        assistantContent: '',
        status: 'connecting',
        error: null,
        modelName: null,
        runSteps: [],
        citations: [],
        toolCalls: [],
        usage: null,
        durationMs: null,
      }
      liveRef.current = initial
      setLive(initial)
      setSubmitError(null)
      let metaReceived = false
      try {
        await streamChatRequest({
          path: `/v1/agents/${encodeURIComponent(agentId)}/trial`,
          body: { message },
          idempotencyKey: randomKey('trial_idem'),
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
        if (!clearRequestedRef.current) {
          finalize(
            stopRequestedRef.current ? 'stopped' : current?.status === 'failed' ? 'failed' : 'done',
          )
        }
      } catch (err) {
        if (clearRequestedRef.current) return
        const current = liveRef.current
        if (err instanceof DOMException && err.name === 'AbortError') {
          if (stopRequestedRef.current) {
            updateLive((entry) => ({ ...entry, status: 'stopped' }))
            finalize('stopped')
          } else if (!metaReceived || !current) {
            setLive(null)
            liveRef.current = null
          } else {
            finalize('failed')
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
        finalize('failed')
      } finally {
        if (abortRef.current === controller) abortRef.current = null
      }
    },
    [agentId, applyEvent, finalize, flushDeltas, updateLive],
  )

  const stop = useCallback(() => {
    if (!liveRef.current || !abortRef.current) return
    stopRequestedRef.current = true
    abortRef.current.abort()
  }, [])

  const clearHistory = useCallback(async () => {
    setClearing(true)
    try {
      await agentsApi.clearTrial(agentId)
      clearRequestedRef.current = true
      abortRef.current?.abort()
      abortRef.current = null
      setLive(null)
      liveRef.current = null
      setSubmitError(null)
      itemsRef.current = []
      setItems([])
      try {
        window.sessionStorage.removeItem(storageKey(agentId))
      } catch {
        // ignore storage access failure
      }
    } finally {
      setClearing(false)
    }
  }, [agentId])

  return {
    items,
    live,
    submitError,
    clearing,
    send,
    stop,
    clearHistory,
    clearSubmitError: () => setSubmitError(null),
  }
}
