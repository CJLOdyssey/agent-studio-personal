import { useEffect, useState } from 'react'
import type { Message, ToolCallSummary } from '../../api/endpoints'
import { cn } from '../../lib/cn'
import { Icon } from '../../components/ui/icon'
import { MarkdownContent } from './markdown_content'
import { CitationList } from './citation_list'
import { formatRunStepLabel } from './chat_format'
import type { LiveAttachment, LiveExchange, LiveToolCall } from './use_chat_stream'
import styles from './chat_page.module.css'
import ui from '../../components/ui/ui.module.css'
import { ICON_SIZE } from '../../lib/icon_size'
import { formatBytes } from '../../lib/format'

function AssistantAvatar() {
  return (
    <span className={styles.assistantAvatar} aria-hidden="true">
      <Icon name="spark" size={ICON_SIZE.md} />
    </span>
  )
}

/**
 * 助手消息动作行。目前只有「复制」具备真实能力：
 * 「重新生成」需要后端支持替换式重生成（现有 retry 仅接受 status=failed），
 * 「点赞」需要按消息落库；两者在有真实接口前不渲染，避免出现点了必失败的假入口。
 */
function MessageActions({ message }: { message: Message }) {
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.content)
      setCopyFailed(false)
      setCopied(true)
    } catch {
      setCopied(false)
      setCopyFailed(true)
    }
  }

  return (
    <div className={styles.msgActions} role="group" aria-label="回答操作">
      <button
        type="button"
        className={ui.btnIcon}
        aria-label={copied ? '已复制回答' : '复制回答'}
        onClick={() => void handleCopy()}
      >
        <Icon name={copied ? 'check' : 'copy'} size={ICON_SIZE.sm} />
      </button>
      <span className={styles.srOnly} aria-live="polite">
        {copied ? '已复制到剪贴板' : copyFailed ? '复制失败，请手动选择文本复制' : ''}
      </span>
    </div>
  )
}

function UserAttachmentList({ attachments }: { attachments: LiveAttachment[] }) {
  if (attachments.length === 0) return null
  return (
    <ul className={styles.msgAttachments} aria-label="消息附件">
      {attachments.map((attachment, index) => (
        <li key={`${attachment.name}-${index}`} className={styles.msgAttachment}>
          <Icon name="file" size={ICON_SIZE.sm} />
          <span className={styles.msgAttachmentName} title={attachment.name}>
            {attachment.name}
          </span>
          <span className={styles.msgAttachmentMeta}>
            {formatBytes(attachment.size_bytes)}
            {typeof attachment.chars === 'number' ? ` · ${attachment.chars} 字` : ''}
          </span>
        </li>
      ))}
    </ul>
  )
}

const TOOL_SOURCE_LABELS: Record<string, string> = {
  builtin: '内置工具',
  http_api: 'OpenAPI 工具',
  custom: '自定义工具',
  mcp: 'MCP 服务',
  sandbox: '沙箱工具',
}

const TOOL_STATUS_LABELS: Record<string, string> = {
  pending: '待确认',
  approved: '已允许',
  denied: '已拒绝',
  expired: '已超时',
  running: '执行中',
  succeeded: '执行成功',
  failed: '执行失败',
  blocked: '已阻断',
  canceled: '已取消',
}

type DisplayToolCall = LiveToolCall | ToolCallSummary

function isLiveToolCall(call: DisplayToolCall): call is LiveToolCall {
  return 'confirmationRequired' in call || 'expiresAt' in call || 'submitting' in call
}

function formatRemaining(seconds: number): string {
  const safe = Math.max(0, Math.min(120, seconds))
  const minutes = Math.floor(safe / 60)
  const rest = safe % 60
  return `${minutes}:${String(rest).padStart(2, '0')}`
}

function ToolCallCard({
  call,
  onConfirm,
}: {
  call: DisplayToolCall
  onConfirm?: (callId: string, decision: 'approve' | 'deny') => void
}) {
  const liveCall = isLiveToolCall(call) ? call : null
  const needsConfirmation =
    Boolean(onConfirm) &&
    liveCall?.risk_level === 'side_effect' &&
    liveCall.confirmationRequired === true &&
    !liveCall.decided &&
    !liveCall.localExpired &&
    !liveCall.conflict &&
    call.status === 'pending'
  const [remaining, setRemaining] = useState<number>(() => {
    if (!needsConfirmation) return 0
    const expiresAt = liveCall?.expiresAt
    if (!expiresAt) return 120
    const parsed = Date.parse(expiresAt)
    if (Number.isNaN(parsed)) return 120
    return Math.max(0, Math.min(120, Math.ceil((parsed - Date.now()) / 1000)))
  })
  useEffect(() => {
    if (!needsConfirmation) return
    const tick = () => {
      const expiresAt = liveCall?.expiresAt
      if (!expiresAt) {
        setRemaining((value) => Math.max(0, value - 1))
        return
      }
      const parsed = Date.parse(expiresAt)
      if (Number.isNaN(parsed)) return
      setRemaining(Math.max(0, Math.min(120, Math.ceil((parsed - Date.now()) / 1000))))
    }
    const timer = window.setInterval(tick, 500)
    return () => window.clearInterval(timer)
  }, [liveCall?.expiresAt, needsConfirmation])
  const expiredLocally = needsConfirmation && remaining <= 0
  const status = expiredLocally
    ? '已超时'
    : liveCall?.decided === 'approve' && call.status === 'pending'
      ? '已允许，等待执行'
      : (TOOL_STATUS_LABELS[call.status] ?? call.status)
  const sourceLabel = TOOL_SOURCE_LABELS[call.source] ?? '工具'
  const riskLabel = call.risk_level === 'side_effect' ? '需确认' : '只读'
  const submitting = liveCall?.submitting === true
  const errorText = liveCall?.confirmError
  return (
    <div
      className={styles.toolCard}
      data-testid="tool-confirm-card"
      data-tool-status={call.status}
      data-risk-level={call.risk_level}
    >
      <div className={styles.toolCardHead}>
        <span className={styles.toolCardName}>{call.tool_name}</span>
        <span className={styles.toolBadge}>{sourceLabel}</span>
        <span
          className={cn(
            styles.toolBadge,
            call.risk_level === 'side_effect' && styles.toolBadgeWarn,
          )}
        >
          {riskLabel}
        </span>
        <span className={styles.toolStatus}>{status}</span>
      </div>
      {call.arguments_summary && (
        <div className={styles.toolDetail}>
          <span className={styles.toolDetailLabel}>参数摘要</span>
          <span className={styles.toolDetailValue}>{call.arguments_summary}</span>
        </div>
      )}
      {call.result_summary && (
        <div className={styles.toolDetail}>
          <span className={styles.toolDetailLabel}>结果摘要</span>
          <span className={styles.toolDetailValue}>{call.result_summary}</span>
        </div>
      )}
      {(call.error_code || typeof call.duration_ms === 'number') && (
        <div className={styles.toolMeta}>
          {call.error_code && <span>错误码：{call.error_code}</span>}
          {typeof call.duration_ms === 'number' && <span>耗时 {call.duration_ms} ms</span>}
          {call.truncated && <span>结果已截断</span>}
        </div>
      )}
      {needsConfirmation && !expiredLocally && (
        <div className={styles.toolConfirmBox}>
          <p className={styles.toolConfirmHint}>
            此操作可能修改外部状态，确认后才会执行且仅执行一次。确认剩余{' '}
            {formatRemaining(remaining)}。
          </p>
          <div className={styles.toolConfirmActions}>
            <button
              type="button"
              className={styles.toolConfirmApprove}
              disabled={submitting || !onConfirm}
              onClick={() => onConfirm?.(call.id, 'approve')}
            >
              {submitting ? '提交中…' : '允许一次'}
            </button>
            <button
              type="button"
              className={styles.toolConfirmDeny}
              disabled={submitting || !onConfirm}
              onClick={() => onConfirm?.(call.id, 'deny')}
            >
              拒绝
            </button>
          </div>
        </div>
      )}
      {(expiredLocally || liveCall?.localExpired) && call.status !== 'succeeded' && (
        <div className={styles.toolConfirmNote}>确认已超时，工具调用不会执行。</div>
      )}
      {errorText && (
        <div className={styles.toolConfirmNote} role="alert">
          {errorText}
        </div>
      )}
    </div>
  )
}

export function ToolCallCards({
  calls,
  onConfirm,
}: {
  calls: DisplayToolCall[]
  onConfirm?: (callId: string, decision: 'approve' | 'deny') => void
}) {
  if (calls.length === 0) return null
  return (
    <div className={styles.toolCards} aria-label="工具调用">
      {calls.map((call) => (
        <ToolCallCard key={call.id} call={call} {...(onConfirm ? { onConfirm } : {})} />
      ))}
    </div>
  )
}

export function ServerMessageItem({
  message,
  onRetry,
  retryDisabled,
}: {
  message: Message
  onRetry: (message: Message) => void
  retryDisabled?: boolean
}) {
  if (message.role === 'user') {
    return (
      <article className={cn(styles.msg, styles.msgUser)} data-role="user">
        <div className={styles.userBubble}>
          {message.attachments && message.attachments.length > 0 && (
            <UserAttachmentList attachments={message.attachments} />
          )}
          <p className={styles.userText}>{message.content}</p>
        </div>
      </article>
    )
  }
  const failed = message.status === 'failed'
  const stopped = message.status === 'stopped'
  const streaming = message.status === 'streaming'
  const citations = message.citations ?? []
  const runStepLabels = (message.run_steps ?? [])
    .map((step) => formatRunStepLabel(step))
    .filter((label): label is string => label !== null)
  return (
    <article className={cn(styles.msg, styles.msgAssistant)} data-role="assistant">
      <AssistantAvatar />
      <div className={styles.msgMain}>
        {message.model_name_snapshot && (
          <div className={styles.msgMeta}>
            <span>{message.model_name_snapshot}</span>
            {typeof message.input_tokens === 'number' && (
              <span>
                {message.input_tokens + (message.output_tokens ?? 0)} tokens
                {message.usage_estimated ? '（估算）' : ''}
              </span>
            )}
          </div>
        )}
        {runStepLabels.length > 0 && (
          <details className={styles.runSteps}>
            <summary>执行步骤（{runStepLabels.length}）</summary>
            <ol>
              {runStepLabels.map((step, index) => (
                <li key={`${step}-${index}`}>{step}</li>
              ))}
            </ol>
          </details>
        )}
        <ToolCallCards calls={message.tool_calls ?? []} />
        {message.content && <MarkdownContent content={message.content} />}
        {streaming && message.content.length === 0 && (
          <div className={styles.generatingRow} role="status">
            <span className={styles.typingDots} aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            正在恢复生成…
          </div>
        )}
        {stopped && (
          <div className={styles.msgStatus} data-status="stopped">
            已停止生成
            {message.content.length === 0 ? '，未产生内容' : '，以上为已保存内容'}
          </div>
        )}
        {message.finish_reason === 'length' && message.status === 'complete' && (
          <div className={styles.msgStatus}>已达到单条消息长度上限</div>
        )}
        {failed && (
          <div className={styles.msgError} role="alert">
            <div className={styles.msgErrorText}>
              <Icon name="alert" size={ICON_SIZE.md} />
              <span>生成失败，消息未完成。可重试此次回复。</span>
            </div>
            <button
              type="button"
              className={styles.retryBtn}
              onClick={() => onRetry(message)}
              disabled={retryDisabled}
            >
              <Icon name="refresh" size={ICON_SIZE.sm} />
              重试
            </button>
          </div>
        )}
        {citations.length > 0 && (
          <CitationList
            citations={citations}
            conversationId={message.conversation_id}
            messageId={message.id}
          />
        )}
        {message.content.length > 0 && (message.status === 'complete' || stopped) && (
          <MessageActions message={message} />
        )}
      </div>
    </article>
  )
}

export function LiveExchangeItem({
  live,
  onConfirm,
  onRetry,
  retryDisabled = false,
}: {
  live: LiveExchange
  onConfirm?: (callId: string, decision: 'approve' | 'deny') => void
  onRetry?: () => void
  retryDisabled?: boolean
}) {
  return (
    <>
      {live.user && (
        <article className={cn(styles.msg, styles.msgUser)} data-role="user" data-live="true">
          <div className={styles.userBubble}>
            <UserAttachmentList attachments={live.user.attachments} />
            <p className={styles.userText}>{live.user.content}</p>
          </div>
        </article>
      )}
      <article
        className={cn(styles.msg, styles.msgAssistant)}
        data-role="assistant"
        data-live="true"
        aria-busy={live.status === 'connecting' || live.status === 'streaming'}
      >
        <AssistantAvatar />
        <div className={styles.msgMain}>
          {live.modelName && <div className={styles.msgMeta}>{live.modelName}</div>}
          {live.runSteps.length > 0 && (
            <details className={styles.runSteps}>
              <summary>执行步骤（{live.runSteps.length}）</summary>
              <ol>
                {live.runSteps.map((step, index) => (
                  <li key={`${step}-${index}`}>{step}</li>
                ))}
              </ol>
            </details>
          )}
          <ToolCallCards calls={live.toolCalls} {...(onConfirm ? { onConfirm } : {})} />
          {live.assistantContent.length > 0 && <MarkdownContent content={live.assistantContent} />}
          {live.status === 'connecting' && live.assistantContent.length === 0 && (
            <div className={styles.generatingRow} role="status">
              <span className={styles.typingDots} aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              正在连接模型…
            </div>
          )}
          {live.status === 'streaming' && (
            <span className={styles.streamingCursor} aria-label="正在生成回复" />
          )}
          {live.status === 'stopped' && (
            <div className={styles.msgStatus} data-status="stopped">
              已停止生成
              {live.assistantContent.length === 0 ? '，未产生内容' : '，以上为已保存内容'}
            </div>
          )}
          {live.status === 'failed' && live.error && (
            <div className={styles.msgError} role="alert">
              <div className={styles.msgErrorText}>
                <Icon name="alert" size={ICON_SIZE.md} />
                <span>
                  {live.error.message}
                  {live.error.retryable ? '。可重试此次回复，或在输入框重新发送。' : ''}
                </span>
              </div>
              {onRetry && (
                <button
                  type="button"
                  className={styles.retryBtn}
                  onClick={onRetry}
                  disabled={retryDisabled}
                >
                  <Icon name="refresh" size={ICON_SIZE.sm} />
                  重试
                </button>
              )}
            </div>
          )}
          {live.citations.length > 0 && (
            <CitationList
              citations={live.citations}
              conversationId={live.conversationId}
              messageId={live.assistantMessageId}
              detailEnabled={live.status === 'done' || live.status === 'stopped'}
            />
          )}
          {live.usage && live.status === 'done' && (
            <div className={styles.msgMeta}>
              <span>
                {live.usage.input_tokens + live.usage.output_tokens} tokens
                {live.usage.usage_estimated ? '（估算）' : ''}
              </span>
            </div>
          )}
        </div>
      </article>
    </>
  )
}
