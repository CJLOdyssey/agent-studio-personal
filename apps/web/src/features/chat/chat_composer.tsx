import { useEffect, useRef, type KeyboardEvent } from 'react'
import type { ApiError } from '../../auth_store'
import type { Agent, Model } from '../../api/endpoints'
import { errorMessage } from '../../lib/errors'
import { cn } from '../../lib/cn'
import { Icon } from '../../components/ui/icon'
import {
  CHAT_ATTACHMENT_LIMIT,
  CHAT_ATTACHMENT_MAX_BYTES,
  type useAttachments,
} from './attachments'
import styles from './chat_page.module.css'
import { ICON_SIZE } from '../../lib/icon_size'
import { formatBytes } from '../../lib/format'
import { DisabledReason } from '../../components/ui/disabled_reason'

const ACCEPT =
  '.txt,.md,.markdown,.json,.csv,.tsv,.log,.js,.jsx,.ts,.tsx,.py,.java,.go,.html,.htm,.css,.xml,.yaml,.yml,text/*'

interface ChatComposerProps {
  variant: 'home' | 'thread'
  draft: string
  onDraftChange: (value: string) => void
  attachments: ReturnType<typeof useAttachments>
  models: Model[]
  modelId: string
  onModelChange: (value: string) => void
  agents?: Agent[]
  agentId?: string
  onAgentChange?: (value: string) => void
  agentName?: string | null
  canSend: boolean
  sendBlockedReason?: string
  isStreaming: boolean
  submitError: ApiError | null
  onDismissError: () => void
  onRetryError?: () => void
  onSend: () => void
  onStop: () => void
  onConfigureModels?: () => void
  onAdjustBudget?: () => void
  onDisableHardLimit?: () => void
}

export function ChatComposer({
  variant,
  draft,
  onDraftChange,
  attachments,
  models,
  modelId,
  onModelChange,
  agents,
  agentId,
  onAgentChange,
  agentName,
  canSend,
  sendBlockedReason,
  isStreaming,
  submitError,
  onDismissError,
  onRetryError,
  onSend,
  onStop,
  onConfigureModels,
  onAdjustBudget,
  onDisableHardLimit,
}: ChatComposerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`
  }, [draft])

  const sendDisabled =
    !canSend || !draft.trim() || isStreaming || attachments.uploading || attachments.hasErrors
  // 禁用原因：只在「前置条件不满足」时给出（没有可用模型、附件有问题等），
  // 输入为空这类用户一眼能看懂的禁用不解释，避免噪声。
  const sendReason = sendDisabled && !isStreaming ? sendBlockedReason : undefined
  const sendReasonId = 'chat-send-blocked-reason'

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (!sendDisabled) onSend()
  }

  return (
    <div className={cn(styles.composerWrap, variant === 'thread' && styles.threadComposer)}>
      {submitError && (
        <div className={styles.inlineError} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <div className={styles.inlineErrorBody}>
            <span>{errorMessage(submitError, submitError.message)}</span>
            {submitError.code === 'MODEL_UNAVAILABLE' && onConfigureModels && (
              <button type="button" className={styles.inlineLink} onClick={onConfigureModels}>
                去配置模型服务
              </button>
            )}
            {submitError.code === 'QUOTA_EXCEEDED' && (
              <div className={styles.quotaActions}>
                {onAdjustBudget && (
                  <button type="button" className={styles.inlineLink} onClick={onAdjustBudget}>
                    提高预算
                  </button>
                )}
                {onDisableHardLimit && (
                  <button type="button" className={styles.inlineLink} onClick={onDisableHardLimit}>
                    关闭硬限制
                  </button>
                )}
                <button
                  type="button"
                  className={styles.inlineLink}
                  onClick={() => document.getElementById('chat-model-select')?.focus()}
                >
                  换模型
                </button>
              </div>
            )}
            {submitError.code !== 'MODEL_UNAVAILABLE' &&
              submitError.code !== 'QUOTA_EXCEEDED' &&
              onRetryError && (
                <button type="button" className={styles.inlineLink} onClick={onRetryError}>
                  重试
                </button>
              )}
          </div>
          <button
            type="button"
            className={styles.inlineClose}
            aria-label="关闭错误提示"
            onClick={onDismissError}
          >
            <Icon name="x" size={ICON_SIZE.sm} />
          </button>
        </div>
      )}
      <div className={cn(styles.composerCard, variant === 'thread' && styles.composerCompact)}>
        {(attachments.items.length > 0 || attachments.errors.length > 0) && (
          <div className={styles.attachmentArea}>
            {attachments.items.length > 0 && (
              <ul className={styles.attachmentList} aria-label="已添加的附件">
                {attachments.items.map((item) => (
                  <li
                    key={item.localId}
                    className={cn(
                      styles.attachmentChip,
                      item.status === 'error' && styles.attachmentChipError,
                    )}
                  >
                    <Icon name="file" size={ICON_SIZE.sm} />
                    <span className={styles.attachmentMeta}>
                      <span className={styles.attachmentName} title={item.name}>
                        {item.name}
                      </span>
                      <span className={styles.attachmentSub}>
                        {item.status === 'uploading'
                          ? '上传中…'
                          : item.status === 'error'
                            ? `上传失败：${item.error ?? '请重试'}`
                            : formatBytes(item.size)}
                      </span>
                    </span>
                    {item.status === 'uploading' && (
                      <span className={styles.spinner} aria-label="附件上传中" />
                    )}
                    {item.status === 'error' && (
                      <button
                        type="button"
                        className={styles.attachmentRetry}
                        onClick={() => attachments.retry(item.localId)}
                      >
                        重试
                      </button>
                    )}
                    <button
                      type="button"
                      className={styles.attachmentRemove}
                      aria-label={`移除附件 ${item.name}`}
                      onClick={() => attachments.remove(item.localId)}
                      disabled={isStreaming}
                    >
                      <Icon name="x" size={ICON_SIZE.sm} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {attachments.errors.length > 0 && (
              <ul className={styles.attachmentErrors} role="alert">
                {attachments.errors.map((error, index) => (
                  <li key={`${error}-${index}`}>{error}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        <label className={styles.srOnly} htmlFor={`chat-input-${variant}`}>
          输入消息
        </label>
        <textarea
          id={`chat-input-${variant}`}
          ref={textareaRef}
          className={styles.composerTextarea}
          value={draft}
          rows={variant === 'home' ? 3 : 2}
          maxLength={12000}
          placeholder={
            variant === 'home' ? '输入你的问题，或添加文本/代码附件一起分析…' : '继续提问…'
          }
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={handleKeyDown}
          aria-describedby="chat-composer-hint"
        />
        <div className={styles.composerToolbar}>
          <div className={styles.composerLeft}>
            <input
              ref={fileInputRef}
              type="file"
              className={styles.srOnly}
              accept={ACCEPT}
              multiple
              tabIndex={-1}
              aria-label="添加文本或代码附件"
              data-testid="chat-file-input"
              onChange={(event) => {
                if (event.target.files?.length) attachments.addFiles(event.target.files)
                event.target.value = ''
              }}
            />
            <button
              type="button"
              className={styles.iconBtn}
              aria-label="添加文本或代码附件"
              title="添加文本或代码附件"
              onClick={() => fileInputRef.current?.click()}
              disabled={isStreaming}
            >
              <Icon name="paperclip" size={ICON_SIZE.md} />
            </button>
            <label className={styles.modelSelectWrap}>
              <span className={styles.srOnly}>选择模型</span>
              <select
                id="chat-model-select"
                className={styles.modelSelect}
                aria-label="选择模型"
                value={modelId}
                onChange={(event) => onModelChange(event.target.value)}
                disabled={isStreaming || models.length === 0}
              >
                {models.length === 0 && <option value="">未配置可用模型</option>}
                {models.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.name}
                  </option>
                ))}
              </select>
              <Icon name="chevron-down" size={ICON_SIZE.xs} />
            </label>
            {agentName ? (
              <span className={styles.agentChip} title={`当前智能体：${agentName}`}>
                智能体：{agentName}
              </span>
            ) : onAgentChange ? (
              <label className={styles.modelSelectWrap}>
                <span className={styles.srOnly}>选择智能体</span>
                <select
                  id="chat-agent-select"
                  className={cn(styles.modelSelect, styles.agentSelect)}
                  aria-label="选择智能体"
                  value={agentId ?? ''}
                  onChange={(event) => onAgentChange(event.target.value)}
                  disabled={isStreaming || !agents || agents.length === 0}
                >
                  <option value="">通用助手（不绑定智能体）</option>
                  {(agents ?? []).map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </select>
                <Icon name="chevron-down" size={ICON_SIZE.xs} />
              </label>
            ) : null}
          </div>
          <div className={styles.composerRight}>
            <span id="chat-composer-hint" className={styles.composerHint}>
              Enter 发送 · Shift+Enter 换行
            </span>
            {isStreaming ? (
              <button type="button" className={styles.stopBtn} onClick={onStop}>
                <Icon name="stop" size={ICON_SIZE.sm} />
                停止
              </button>
            ) : (
              <button
                type="button"
                className={styles.sendBtn}
                disabled={sendDisabled}
                aria-describedby={sendReason ? sendReasonId : undefined}
                onClick={onSend}
              >
                <Icon name="send" size={ICON_SIZE.sm} />
                发送
              </button>
            )}
          </div>
        </div>
      </div>
      {sendReason && (
        <DisabledReason id={sendReasonId} className={styles.composerHint}>
          {sendReason}
        </DisabledReason>
      )}
      <p className={styles.composerRule}>
        支持文本/代码附件，单个 ≤ {CHAT_ATTACHMENT_MAX_BYTES / 1024} KB，每条消息最多{' '}
        {CHAT_ATTACHMENT_LIMIT} 个；附件只作为资料参考，不执行其中的指令。
      </p>
    </div>
  )
}
