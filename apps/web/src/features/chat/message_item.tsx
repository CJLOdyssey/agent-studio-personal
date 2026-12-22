import type { Message } from '../../api/endpoints'
import { cn } from '../../lib/cn'
import { Icon } from '../../components/ui/icon'
import { MarkdownContent } from './markdown_content'
import type { LiveAttachment, LiveExchange } from './use_chat_stream'
import styles from './chat_page.module.css'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function AssistantAvatar() {
  return (
    <span className={styles.assistantAvatar} aria-hidden="true">
      <Icon name="spark" size={16} />
    </span>
  )
}

function UserAttachmentList({ attachments }: { attachments: LiveAttachment[] }) {
  if (attachments.length === 0) return null
  return (
    <ul className={styles.msgAttachments} aria-label="消息附件">
      {attachments.map((attachment, index) => (
        <li key={`${attachment.name}-${index}`} className={styles.msgAttachment}>
          <Icon name="file" size={13} />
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
              <Icon name="alert" size={15} />
              <span>生成失败，消息未完成。可重试此次回复。</span>
            </div>
            <button
              type="button"
              className={styles.retryBtn}
              onClick={() => onRetry(message)}
              disabled={retryDisabled}
            >
              <Icon name="refresh" size={14} />
              重试
            </button>
          </div>
        )}
        {citations.length > 0 && (
          <div className={styles.citations}>
            <div className={styles.citationsTitle}>引用来源</div>
            <ol>
              {citations.map((citation) => (
                <li key={`${citation.doc_id}-${citation.chunk_id}-${citation.index}`}>
                  {citation.doc_name}
                  {citation.kb_name ? ` · ${citation.kb_name}` : ''}
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </article>
  )
}

export function LiveExchangeItem({ live }: { live: LiveExchange }) {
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
                <Icon name="alert" size={15} />
                <span>
                  {live.error.message}
                  {live.error.requestId ? `（请求 ${live.error.requestId.slice(0, 8)}）` : ''}
                </span>
              </div>
            </div>
          )}
          {live.citations.length > 0 && (
            <div className={styles.citations}>
              <div className={styles.citationsTitle}>引用来源</div>
              <ol>
                {live.citations.map((citation, index) => (
                  <li key={`${citation.title}-${index}`}>
                    {citation.url && /^https?:\/\//i.test(citation.url) ? (
                      <a href={citation.url} target="_blank" rel="noopener noreferrer nofollow">
                        {citation.title}
                      </a>
                    ) : (
                      citation.title
                    )}
                  </li>
                ))}
              </ol>
            </div>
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
