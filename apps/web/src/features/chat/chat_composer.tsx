import { useEffect, useRef, type KeyboardEvent } from 'react'
import type { ApiError } from '../../auth_store'
import type { Agent, Model } from '../../api/endpoints'
import { errorMessage } from '../../lib/errors'
import { cn } from '../../lib/cn'
import { Icon } from '../../components/ui/icon'
import { type useAttachments } from './attachments'
import { AttachmentCard } from './attachment_card'
import { AgentPicker, AttachMenu, ModelPicker, type KnowledgePickerData } from './composer_pickers'
import styles from './chat_page.module.css'
import { ICON_SIZE } from '../../lib/icon_size'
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
  modelLoading?: boolean
  defaultModelId?: string
  agents?: Agent[]
  agentId?: string
  onAgentChange?: (value: string) => void
  agentName?: string | null
  canSend: boolean
  sendBlockedReason?: string
  /** 调用方已在页面上用横幅说明了同一原因时，只做 aria-describedby 关联，不再重复渲染一行文字。 */
  blockedReasonLinkedId?: string
  isStreaming: boolean
  submitError: ApiError | null
  onDismissError: () => void
  onRetryError?: () => void
  onSend: () => void
  onStop: () => void
  onConfigureModels?: () => void
  onAdjustBudget?: () => void
  onDisableHardLimit?: () => void
  knowledge: KnowledgePickerData
  selectedKbIds: string[]
  onToggleKb: (id: string) => void
  onCreateKnowledge: () => void
  projectKbNote?: string | null
}

export function ChatComposer({
  variant,
  draft,
  onDraftChange,
  attachments,
  models,
  modelId,
  onModelChange,
  modelLoading,
  defaultModelId,
  agents,
  agentId,
  onAgentChange,
  agentName,
  canSend,
  sendBlockedReason,
  blockedReasonLinkedId,
  isStreaming,
  submitError,
  onDismissError,
  onRetryError,
  onSend,
  onStop,
  onConfigureModels,
  onAdjustBudget,
  onDisableHardLimit,
  knowledge,
  selectedKbIds,
  onToggleKb,
  onCreateKnowledge,
  projectKbNote,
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
  const sendReason =
    sendDisabled && !isStreaming && !blockedReasonLinkedId ? sendBlockedReason : undefined
  const sendReasonId = 'chat-send-blocked-reason'
  const sendDescribedBy = sendReason
    ? sendReasonId
    : sendDisabled && !isStreaming
      ? blockedReasonLinkedId
      : undefined

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (!sendDisabled) onSend()
  }

  const hasAttachmentBlock = attachments.items.length > 0 || attachments.errors.length > 0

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
                  onClick={() =>
                    document
                      .querySelector<HTMLButtonElement>('[data-testid="chat-model-select"]')
                      ?.focus()
                  }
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

      {hasAttachmentBlock && (
        <div className={styles.attachmentBlock}>
          {attachments.items.length > 0 && (
            <ul className={styles.attRail} aria-label="已添加的附件">
              {attachments.items.map((item) => (
                <AttachmentCard
                  key={item.localId}
                  item={item}
                  onRetry={attachments.retry}
                  onRemove={attachments.remove}
                  disabled={isStreaming}
                />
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

      <div className={cn(styles.composerCard, variant === 'thread' && styles.composerCompact)}>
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

            <AttachMenu
              disabled={isStreaming}
              knowledge={knowledge}
              selectedKbIds={selectedKbIds}
              onToggleKb={onToggleKb}
              onUpload={() => fileInputRef.current?.click()}
              onCreateKnowledge={onCreateKnowledge}
              projectKbNote={projectKbNote}
            />

            {agentName ? (
              <span className={styles.agentReadonly} title={`当前智能体：${agentName}`}>
                <span className={styles.pickerTriggerText}>{agentName}</span>
              </span>
            ) : onAgentChange && (agents?.length ?? 0) > 0 ? (
              <AgentPicker
                agents={agents ?? []}
                value={agentId ?? ''}
                onChange={onAgentChange}
                disabled={isStreaming}
              />
            ) : null}
          </div>

          <div className={styles.composerRight}>
            {/* 键位提示只留给读屏器：界面上不再占一行文字。 */}
            <span id="chat-composer-hint" className={styles.srOnly}>
              Enter 发送 · Shift+Enter 换行
            </span>
            <ModelPicker
              models={models}
              value={modelId}
              onChange={onModelChange}
              onConfigure={onConfigureModels ?? (() => {})}
              defaultModelId={defaultModelId}
              isLoading={modelLoading}
              disabled={isStreaming}
            />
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
                aria-describedby={sendDescribedBy}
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
    </div>
  )
}
