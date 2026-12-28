// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LiveExchangeItem, ServerMessageItem } from './message_item'
import type { Message } from '../../api/endpoints'
import type { LiveExchange } from './use_chat_stream'

afterEach(() => {
  cleanup()
})

function failedLive(overrides: Partial<LiveExchange> = {}): LiveExchange {
  return {
    kind: 'send',
    conversationId: 'conv-1',
    assistantMessageId: null,
    user: { content: '帮我总结今天的待办', attachments: [] },
    assistantContent: '',
    status: 'failed',
    error: {
      code: 'UPSTREAM_ERROR',
      message: '模型服务暂时不可用',
      retryable: true,
      requestId: 'req_8f3c1a2b4d5e',
    },
    modelName: 'test-model',
    runSteps: [],
    citations: [],
    usage: null,
    toolCalls: [],
    ...overrides,
  }
}

describe('LiveExchangeItem failed state', () => {
  it('never shows the request id in the user-facing message', () => {
    render(<LiveExchangeItem live={failedLive()} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('模型服务暂时不可用')
    expect(alert).toHaveTextContent('可重试此次回复，或在输入框重新发送。')
    expect(alert.textContent).not.toContain('req_8f3c')
    expect(alert.textContent).not.toContain('请求')
  })

  it('offers an inline retry action that calls back once', () => {
    const onRetry = vi.fn()
    render(<LiveExchangeItem live={failedLive()} onRetry={onRetry} />)
    fireEvent.click(screen.getByRole('button', { name: /重试/ }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('disables retry while another stream is running', () => {
    render(<LiveExchangeItem live={failedLive()} onRetry={vi.fn()} retryDisabled />)
    expect(screen.getByRole('button', { name: /重试/ })).toBeDisabled()
  })

  it('does not promise a retry when the failure is not retryable', () => {
    render(
      <LiveExchangeItem
        live={failedLive({
          error: { code: 'FORBIDDEN', message: '没有访问该对话的权限', retryable: false },
        })}
      />,
    )
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('没有访问该对话的权限')
    expect(alert).not.toHaveTextContent('可重试此次回复')
  })
})

function completeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 'msg-1',
    conversation_id: 'conv-1',
    role: 'assistant',
    content: '今天的待办有三项：评审、复盘、发布。',
    status: 'complete',
    finish_reason: 'stop',
    model_name_snapshot: 'test-model',
    input_tokens: 12,
    output_tokens: 20,
    usage_estimated: false,
    created_at: '2026-12-26T08:00:00.000Z',
    ...overrides,
  } as Message
}

describe('ServerMessageItem answer actions', () => {
  it('copies the answer body and announces the result', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    // 用 defineProperty 而不是 Object.assign：同 worker 内其它测试已把 clipboard 定义成
    // 只读 getter，直接赋值会抛 “Cannot set property clipboard”。
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    render(<ServerMessageItem message={completeMessage()} onRetry={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: '复制回答' }))
    expect(writeText).toHaveBeenCalledWith('今天的待办有三项：评审、复盘、发布。')
    expect(await screen.findByRole('button', { name: '已复制回答' })).toBeInTheDocument()
    expect(screen.getByText('已复制到剪贴板')).toBeInTheDocument()
  })

  it('reports a copy failure instead of pretending it worked', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    // 用 defineProperty 而不是 Object.assign：同 worker 内其它测试已把 clipboard 定义成
    // 只读 getter，直接赋值会抛 “Cannot set property clipboard”。
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    render(<ServerMessageItem message={completeMessage()} onRetry={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: '复制回答' }))
    expect(await screen.findByText('复制失败，请手动选择文本复制')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '复制回答' })).toBeInTheDocument()
  })

  it('offers no action row while the answer is still streaming', () => {
    render(
      <ServerMessageItem message={completeMessage({ status: 'streaming' })} onRetry={vi.fn()} />,
    )
    expect(screen.queryByRole('group', { name: '回答操作' })).not.toBeInTheDocument()
  })

  it('does not render a regenerate or thumbs control without a real endpoint behind it', () => {
    render(<ServerMessageItem message={completeMessage()} onRetry={vi.fn()} />)
    expect(screen.queryByRole('button', { name: '重新生成' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /有帮助|没帮助/ })).not.toBeInTheDocument()
  })
})
