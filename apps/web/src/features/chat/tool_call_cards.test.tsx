// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToolCallCards } from './message_item'
import type { LiveToolCall } from './use_chat_stream'
import { resetEndpointsMock } from '../../test/endpoints_double'
import { resetAuthDouble } from '../../test/auth_context_double'

// chat 目录统一走共享替身，避免关隔离运行下“先求值真实模块”让同目录其它文件的 mock 失效。
vi.mock('../../api/endpoints', async () => {
  const { endpointsMock } = await import('../../test/endpoints_double')
  return endpointsMock
})

vi.mock('../../auth_context', async () => {
  const { authDouble } = await import('../../test/auth_context_double')
  return { useAuth: () => authDouble }
})

afterEach(() => cleanup())

function liveCall(overrides: Partial<LiveToolCall> = {}): LiveToolCall {
  return {
    id: 'call-1',
    tool_name: 'create_item',
    source: 'custom',
    risk_level: 'side_effect',
    status: 'pending',
    confirmation_status: 'pending',
    arguments_summary: '{"title":"季度总结"}',
    confirmationRequired: true,
    expiresAt: new Date(Date.now() + 90_000).toISOString(),
    ...overrides,
  }
}

beforeEach(() => {
  resetEndpointsMock()
  resetAuthDouble()
})

describe('tool call confirmation card', () => {
  it('shows tool name, source, redacted arguments and countdown, then submits approve or deny', async () => {
    const onConfirm = vi.fn()
    const user = userEvent.setup()
    render(<ToolCallCards calls={[liveCall()]} onConfirm={onConfirm} />)
    const card = screen.getByTestId('tool-confirm-card')
    expect(card).toHaveAttribute('data-risk-level', 'side_effect')
    expect(screen.getByText('create_item')).toBeInTheDocument()
    expect(screen.getByText('自定义工具')).toBeInTheDocument()
    expect(screen.getByText('需确认')).toBeInTheDocument()
    expect(screen.getByText('{"title":"季度总结"}')).toBeInTheDocument()
    expect(screen.getByText(/确认剩余 1:\d{2}/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '允许一次' }))
    expect(onConfirm).toHaveBeenCalledWith('call-1', 'approve')
    await user.click(screen.getByRole('button', { name: '拒绝' }))
    expect(onConfirm).toHaveBeenCalledWith('call-1', 'deny')
  })

  it('hides actions when confirmation expired locally and renders settled results without buttons', () => {
    render(
      <ToolCallCards
        calls={[
          liveCall({ id: 'call-expired', localExpired: true }),
          {
            id: 'call-done',
            tool_name: 'read_status',
            source: 'custom',
            risk_level: 'read_only',
            status: 'succeeded',
            confirmation_status: 'not_required',
            result_summary: '{"ok":true}',
            duration_ms: 42,
          },
        ]}
      />,
    )
    expect(screen.getByText('确认已超时，工具调用不会执行。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '允许一次' })).toBeNull()
    expect(screen.getByText('执行成功')).toBeInTheDocument()
    expect(screen.getByText('{"ok":true}')).toBeInTheDocument()
    expect(screen.getByText('耗时 42 ms')).toBeInTheDocument()
  })

  it('hides confirmation actions for historical stopped exchanges and renders canceled state', () => {
    render(
      <ToolCallCards
        calls={[
          liveCall({ status: 'pending', confirmationRequired: true }),
          liveCall({
            id: 'call-canceled',
            status: 'canceled',
            confirmation_status: 'not_required',
            confirmationRequired: false,
            error_code: 'TOOL_CANCELED',
            result_summary: '用户停止或连接断开，未执行',
          }),
        ]}
      />,
    )
    expect(screen.queryByRole('button', { name: '允许一次' })).toBeNull()
    expect(screen.queryByRole('button', { name: '拒绝' })).toBeNull()
    expect(screen.getByText('已取消')).toBeInTheDocument()
    expect(screen.getByText('错误码：TOOL_CANCELED')).toBeInTheDocument()
  })
})
