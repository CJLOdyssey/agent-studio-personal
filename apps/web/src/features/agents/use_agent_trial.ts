import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../../auth_store'
import { ChatStreamError, streamChatRequest, type ChatSseEvent } from '../../api/chat_stream'
import { agentsApi, chatApi, type Citation } from '../../api/endpoints'
import { formatRunStepLabel } from '../chat/chat_format'
import type { LiveToolCall } from '../chat/use_chat_stream'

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

export type TrialToolSummary = LiveToolCall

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
  const source = asString(data.source) ?? 'custom'
  const riskLevel = data.risk_level === 'side_effect' ? 'side_effect' : 'read_only'
  return {
    id: callId,
    tool_name: toolName,
    source,
    risk_level: riskLevel,
    status: 'succeeded',
    confirmation_status: 'not_required',
    ...(asString(data.result_summary) ? { result_summary: asString(data.result_summary) } : {}),
    ...(asNumber(data.duration_ms) !== undefined
      ? { duration_ms: asNumber(data.duration_ms) }
      : {}),
    ...(asString(data.error_code) ? { error_code: asString(data.error_code) } : {}),
  }
}

function normalizePersistedToolCalls(raw: unknown): TrialToolSummary[] {
  if (!Array.isArray(raw)) return []
  const calls: TrialToolSummary[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const id = asString(record.id) ?? asString(record.callId)
    const toolName = asString(record.tool_name) ?? asString(record.toolName)
    if (!id || !toolName) continue
    const riskLevel = record.risk_level === 'side_effect' ? 'side_effect' : 'read_only'
    calls.push({
      id,
      tool_name: toolName,
      source: asString(record.source) ?? 'custom',
      risk_level: riskLevel,
      status: asString(record.status) ?? 'succeeded',
      confirmation_status: asString(record.confirmation_status) ?? 'not_required',
      ...((asString(record.arguments_summary) ?? asString(record.argumentsSummary))
        ? {
            arguments_summary:
              asString(record.arguments_summary) ?? asString(record.argumentsSummary),
          }
        : {}),
      ...((asString(record.result_summary) ?? asString(record.summary))
        ? { result_summary: asString(record.result_summary) ?? asString(record.summary) }
        : {}),
      ...(record.truncated === true ? { truncated: true } : {}),
      ...((asString(record.error_code) ?? asString(record.errorCode))
        ? { error_code: asString(record.error_code) ?? asString(record.errorCode) }
        : {}),
      ...(asNumber(record.duration_ms) !== undefined
        ? { duration_ms: asNumber(record.duration_ms) }
        : asNumber(record.durationMs) !== undefined
          ? { duration_ms: asNumber(record.durationMs) }
          : {}),
      ...(asString(record.expires_at) ? { expiresAt: asString(record.expires_at) } : {}),
      confirmationRequired: false,
      submitting: false,
      decided:
        record.decided === 'approve' || record.decided === 'deny' ? record.decided : undefined,
      confirmError: null,
      localExpired: false,
      conflict: false,
    })
  }
  return calls
}

function loadHistory(agentId: string): TrialExchange[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.sessionStorage.getItem(storageKey(agentId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as { items?: unknown }
    if (!Array.isArray(parsed.items)) return []
    return parsed.items
      .filter(
        (item): item is TrialExchange =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as TrialExchange).id === 'string' &&
          typeof (item as TrialExchange).user === 'string' &&
          typeof (item as TrialExchange).assistantContent === 'string',
      )
      .map((item) => ({
        ...item,
        toolCalls: normalizePersistedToolCalls(
          (item as unknown as Record<string, unknown>).toolCalls,
        ),
      }))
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
      if (event.event === 'tool_call_pending') {
        const id = asString(data.call_id)
        if (!id) return
        const toolName = asString(data.tool_name) ?? '未知工具'
        const riskLevel = data.risk_level === 'side_effect' ? 'side_effect' : 'read_only'
        const pendingCall: TrialToolSummary = {
          id,
          tool_name: toolName,
          source: asString(data.source) ?? 'custom',
          risk_level: riskLevel,
          status: 'pending',
          confirmation_status: 'not_required',
          arguments_summary: asString(data.arguments_summary) ?? null,
          confirmationRequired: data.confirmation_required === true,
          expiresAt: asString(data.expires_at) ?? null,
          created_at: new Date().toISOString(),
          submitting: false,
          decided: undefined,
          confirmError: null,
          localExpired: false,
          conflict: false,
        }
        updateLive((current) => {
          const existing = current.toolCalls.findIndex((item) => item.id === id)
          const toolCalls =
            existing >= 0
              ? current.toolCalls.map((item, index) =>
                  index === existing ? { ...item, ...pendingCall } : item,
                )
              : [...current.toolCalls, pendingCall]
          return { ...current, toolCalls }
        })
        return
      }
      if (event.event === 'tool_call_started') {
        const id = asString(data.call_id)
        if (!id) return
        updateLive((current) => ({
          ...current,
          toolCalls: current.toolCalls.map((item) =>
            item.id === id
              ? {
                  ...item,
                  status: 'running',
                  confirmationRequired: false,
                  submitting: false,
                  decided:
                    item.decided ?? (item.risk_level === 'side_effect' ? 'approve' : undefined),
                }
              : item,
          ),
        }))
        return
      }
      if (event.event === 'tool_call_result') {
        const id = asString(data.call_id)
        if (!id) return
        updateLive((current) => {
          const existing = current.toolCalls.find((item) => item.id === id)
          const nextStatus = asString(data.status) ?? existing?.status ?? 'failed'
          const next: TrialToolSummary = {
            id,
            tool_name: asString(data.tool_name) ?? existing?.tool_name ?? '未知工具',
            source: existing?.source ?? 'custom',
            risk_level: existing?.risk_level ?? 'read_only',
            status: nextStatus,
            confirmation_status:
              asString(data.confirmation_status) ??
              (nextStatus === 'denied'
                ? 'denied'
                : nextStatus === 'expired'
                  ? 'expired'
                  : nextStatus === 'succeeded' || nextStatus === 'failed'
                    ? 'approved'
                    : (existing?.confirmation_status ?? 'not_required')),
            arguments_summary: existing?.arguments_summary ?? null,
            result_summary: asString(data.result_summary) ?? existing?.result_summary ?? null,
            truncated: data.truncated === true ? true : (existing?.truncated ?? false),
            error_code: asString(data.error_code) ?? existing?.error_code ?? null,
            duration_ms: asNumber(data.duration_ms) ?? existing?.duration_ms ?? null,
            created_at: existing?.created_at,
            confirmationRequired: false,
            expiresAt: existing?.expiresAt ?? null,
            submitting: false,
            decided: existing?.decided,
            confirmError: null,
            localExpired: nextStatus === 'expired',
            conflict: false,
          }
          const toolCalls = existing
            ? current.toolCalls.map((item) => (item.id === id ? next : item))
            : [...current.toolCalls, next]
          return { ...current, toolCalls }
        })
        return
      }
      if (event.event === 'tool_call') {
        const toolCall = parseToolCallEvent(data)
        if (!toolCall) return
        updateLive((current) => {
          const existing = current.toolCalls.findIndex((item) => item.id === toolCall.id)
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
      const toolCalls =
        finalStatus === 'done'
          ? current.toolCalls
          : current.toolCalls.map((item) =>
              ['pending', 'approved', 'running'].includes(item.status)
                ? {
                    ...item,
                    status: 'canceled',
                    confirmation_status:
                      item.confirmation_status === 'approved' ? 'approved' : 'not_required',
                    confirmationRequired: false,
                    submitting: false,
                    error_code: item.error_code ?? 'TOOL_CANCELED',
                  }
                : item,
            )
      const exchange: TrialExchange = {
        id: randomKey('trial'),
        user: current.user,
        assistantContent: current.assistantContent,
        status: finalStatus,
        error: current.error,
        modelName: current.modelName,
        runSteps: current.runSteps,
        citations: current.citations,
        toolCalls,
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

  const confirmToolCall = useCallback(
    async (callId: string, decision: 'approve' | 'deny') => {
      const current = liveRef.current
      const target = current?.toolCalls.find((item) => item.id === callId)
      if (!current || !target || target.submitting) return
      if (target.status !== 'pending' || !target.confirmationRequired) return
      if (target.localExpired || target.decided) return
      updateLive((entry) => ({
        ...entry,
        toolCalls: entry.toolCalls.map((item) =>
          item.id === callId ? { ...item, submitting: true, confirmError: null } : item,
        ),
      }))
      try {
        await chatApi.confirmToolCall(callId, decision)
        updateLive((entry) => ({
          ...entry,
          toolCalls: entry.toolCalls.map((item) =>
            item.id === callId
              ? {
                  ...item,
                  submitting: false,
                  decided: decision,
                  confirmationRequired: false,
                  confirmation_status: decision === 'approve' ? 'approved' : 'denied',
                  confirmError: null,
                }
              : item,
          ),
        }))
      } catch (err) {
        const apiError =
          err instanceof ApiError ? err : new ApiError(0, 'NETWORK_ERROR', '网络异常，请稍后重试')
        const isConflict = apiError.status === 409
        const expired =
          apiError.code === 'TOOL_CONFIRM_EXPIRED' || apiError.code === 'TOOL_CONFIRM_TIMEOUT'
        updateLive((entry) => ({
          ...entry,
          toolCalls: entry.toolCalls.map((item) =>
            item.id === callId
              ? {
                  ...item,
                  submitting: false,
                  confirmationRequired: false,
                  localExpired: expired ? true : item.localExpired,
                  status: expired ? 'expired' : item.status,
                  conflict: isConflict,
                  confirmError: isConflict
                    ? expired
                      ? '确认已超时，工具调用不会执行'
                      : '该工具调用已处理，请等待试运行刷新'
                    : apiError.message,
                }
              : item,
          ),
        }))
      }
    },
    [updateLive],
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
    confirmToolCall,
    clearHistory,
    clearSubmitError: () => setSubmitError(null),
  }
}
