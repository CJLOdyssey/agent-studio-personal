// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LiveExchangeItem } from './message_item'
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
