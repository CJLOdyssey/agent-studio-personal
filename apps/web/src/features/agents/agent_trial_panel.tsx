import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Icon } from '../../components/ui/icon'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { isApiError } from '../../lib/errors'
import { CitationList } from '../chat/citation_list'
import { MarkdownContent } from '../chat/markdown_content'
import styles from './agent_trial_panel.module.css'
import {
  useAgentTrial,
  type TrialError,
  type TrialExchange,
  type TrialToolSummary,
  type TrialUsage,
} from './use_agent_trial'

function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—'
  if (ms < 1000) return `${ms} ms`
  return `${(ms / 1000).toFixed(1)} 秒`
}

function formatTokens(usage: TrialUsage): string {
  return `${usage.input_tokens + usage.output_tokens} tokens${usage.usage_estimated ? '（估算）' : ''}`
}

function ToolSummaryList({ calls }: { calls: TrialToolSummary[] }) {
  if (calls.length === 0) return null
  return (
    <section className={styles.toolSummary} aria-label="工具调用摘要">
      <h4>工具调用 · {calls.length} 次</h4>
      <ul>
        {calls.map((call) => (
          <li key={call.callId}>
            <span className={styles.toolName}>{call.toolName}</span>
            {call.riskLevel && (
              <span className={styles.toolChip}>
                {call.riskLevel === 'side_effect' ? '有副作用' : '只读'}
              </span>
            )}
            <span className={styles.toolChip}>{call.status}</span>
            {call.durationMs !== undefined && <span>{formatDuration(call.durationMs)}</span>}
            {call.errorCode && <span className={styles.toolError}>{call.errorCode}</span>}
            {call.summary && <p>{call.summary}</p>}
          </li>
        ))}
      </ul>
    </section>
  )
}

function ExchangeError({ error }: { error: TrialError }) {
  return (
    <div className={styles.errorBox} role="alert">
      <Icon name="alert" size={15} />
      <span>
        {error.message}
        {error.requestId ? `（请求 ${error.requestId.slice(0, 8)}）` : ''}
      </span>
    </div>
  )
}

function AssistantBody({
  content,
  status,
  error,
  modelName,
  runSteps,
  citations,
  toolCalls,
  usage,
  durationMs,
}: {
  content: string
  status: 'done' | 'failed' | 'stopped' | 'connecting' | 'streaming'
  error: TrialError | null
  modelName: string | null
  runSteps: string[]
  citations: TrialExchange['citations']
  toolCalls: TrialToolSummary[]
  usage: TrialUsage | null
  durationMs: number | null
}) {
  return (
    <>
      <div className={styles.assistantMeta}>
        <span className={styles.assistantAvatar} aria-hidden="true">
          <Icon name="spark" size={14} />
        </span>
        <span>{modelName ?? '真实模型'}</span>
        {status === 'done' && durationMs !== null && <span>耗时 {formatDuration(durationMs)}</span>}
        {status === 'stopped' && <span>已停止</span>}
      </div>
      {runSteps.length > 0 && (
        <details className={styles.runSteps}>
          <summary>执行步骤（{runSteps.length}）</summary>
          <ol>
            {runSteps.map((step, index) => (
              <li key={`${step}-${index}`}>{step}</li>
            ))}
          </ol>
        </details>
      )}
      {content.length > 0 && (
        <div className={styles.assistantMarkdown}>
          <MarkdownContent content={content} />
        </div>
      )}
      {(status === 'connecting' || (status === 'streaming' && content.length === 0)) && (
        <div className={styles.generating} role="status">
          <span className={styles.dots} aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          {status === 'connecting' ? '正在连接模型…' : '正在生成…'}
        </div>
      )}
      {status === 'streaming' && content.length > 0 && (
        <span className={styles.cursor} aria-label="正在生成回复" />
      )}
      {status === 'stopped' && (
        <p className={styles.stoppedNote}>
          已停止生成{content.length === 0 ? '，未产生内容' : '，以上为已生成内容（未写入用量账本）'}
          。
        </p>
      )}
      {status === 'failed' && error && <ExchangeError error={error} />}
      <ToolSummaryList calls={toolCalls} />
      {citations.length > 0 && (
        <CitationList
          citations={citations}
          conversationId={null}
          messageId={null}
          detailEnabled={false}
        />
      )}
      {usage && status === 'done' && <p className={styles.usage}>{formatTokens(usage)}</p>}
    </>
  )
}

export function AgentTrialPanel({ agentId, agentName }: { agentId: string; agentName: string }) {
  const { toast } = useToast()
  const { items, live, submitError, clearing, send, stop, clearHistory, clearSubmitError } =
    useAgentTrial(agentId)
  const [input, setInput] = useState('')
  const [mobileOpen, setMobileOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const node = listRef.current
    if (!node) return
    node.scrollTop = node.scrollHeight
  }, [items.length, live?.assistantContent, live?.runSteps.length])

  const streaming = live?.status === 'connecting' || live?.status === 'streaming'

  function submit(event?: FormEvent) {
    event?.preventDefault()
    const message = input.trim()
    if (!message || streaming) return
    setInput('')
    clearSubmitError()
    void send(message)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }

  async function handleClear() {
    try {
      await clearHistory()
      toast('已清空浏览器中的试运行记录；用量账本与审计记录保留', 'success')
    } catch (error) {
      const message = isApiError(error) ? error.message : '清空试运行记录失败，请稍后重试'
      toast(message, 'error')
    }
  }

  return (
    <>
      <button
        type="button"
        className={styles.fab}
        onClick={() => setMobileOpen(true)}
        aria-expanded={mobileOpen}
        aria-controls="agent-trial-panel"
      >
        <Icon name="spark" size={16} />
        试运行
      </button>
      {mobileOpen && (
        <div className={styles.scrim} role="presentation" onClick={() => setMobileOpen(false)} />
      )}
      <section
        id="agent-trial-panel"
        className={cn(styles.panel, mobileOpen && styles.panelOpen)}
        aria-label="试运行"
        data-testid="agent-trial-panel"
      >
        <header className={styles.head}>
          <div className={styles.headTitle}>
            <span className={styles.headIcon} aria-hidden="true">
              <Icon name="spark" size={16} />
            </span>
            <div>
              <h2>试运行</h2>
              <p>用已保存配置真实调用，不创建正式对话</p>
            </div>
          </div>
          <div className={styles.headActions}>
            <button
              type="button"
              className={styles.clearBtn}
              onClick={() => void handleClear()}
              disabled={clearing || (items.length === 0 && !live)}
            >
              {clearing ? '清空中…' : '清空记录'}
            </button>
            <button
              type="button"
              className={styles.closeMobile}
              aria-label="关闭试运行面板"
              onClick={() => setMobileOpen(false)}
            >
              <Icon name="x" size={16} />
            </button>
          </div>
        </header>
        <p className={styles.notice}>
          使用已保存的模型、系统提示词、技能与知识库；记录仅保存在当前浏览器标签页的
          sessionStorage， 清空不会删除用量账本与审计记录。
        </p>

        <div className={styles.messages} ref={listRef} aria-live="polite">
          {items.length === 0 && !live && !submitError && (
            <div className={styles.empty}>
              <span className={styles.emptyIcon} aria-hidden="true">
                <Icon name="spark" size={20} />
              </span>
              <b>试试 {agentName || '这个智能体'}</b>
              <p>输入一条消息，验证真实模型输出、知识库引用、耗时与 Token 用量。</p>
            </div>
          )}
          {items.map((item) => (
            <article key={item.id} className={styles.exchange} data-trial-exchange={item.id}>
              <div className={styles.userBubble}>
                <p>{item.user}</p>
              </div>
              <div className={styles.assistantBlock} data-status={item.status}>
                <AssistantBody
                  content={item.assistantContent}
                  status={item.status}
                  error={item.error}
                  modelName={item.modelName}
                  runSteps={item.runSteps}
                  citations={item.citations}
                  toolCalls={item.toolCalls}
                  usage={item.usage}
                  durationMs={item.durationMs}
                />
              </div>
            </article>
          ))}
          {live && (
            <article className={styles.exchange} data-trial-live="true">
              <div className={styles.userBubble}>
                <p>{live.user}</p>
              </div>
              <div className={styles.assistantBlock} data-status={live.status}>
                <AssistantBody
                  content={live.assistantContent}
                  status={live.status}
                  error={live.error}
                  modelName={live.modelName}
                  runSteps={live.runSteps}
                  citations={live.citations}
                  toolCalls={live.toolCalls}
                  usage={live.usage}
                  durationMs={live.durationMs}
                />
              </div>
            </article>
          )}
        </div>

        {submitError && (
          <div className={styles.submitError} role="alert">
            <span>{submitError.message}</span>
            <button type="button" onClick={clearSubmitError} aria-label="关闭错误提示">
              <Icon name="x" size={13} />
            </button>
          </div>
        )}

        <form className={styles.composer} onSubmit={submit}>
          <label htmlFor="agent-trial-input" className={styles.srOnly}>
            试运行消息
          </label>
          <textarea
            id="agent-trial-input"
            className={styles.textarea}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              streaming ? '正在生成回复…' : '输入试运行消息，Enter 发送，Shift+Enter 换行'
            }
            maxLength={20_000}
            rows={3}
            disabled={streaming}
          />
          <div className={styles.composerFoot}>
            <span className={styles.counter}>{Array.from(input).length}/20000</span>
            {streaming ? (
              <button type="button" className={styles.stopBtn} onClick={stop}>
                <Icon name="stop" size={14} />
                停止
              </button>
            ) : (
              <button type="submit" className={styles.sendBtn} disabled={!input.trim() || clearing}>
                <Icon name="send" size={14} />
                发送
              </button>
            )}
          </div>
        </form>
      </section>
    </>
  )
}
