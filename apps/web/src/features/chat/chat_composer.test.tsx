// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../auth_store'
import { ChatComposer } from './chat_composer'

afterEach(cleanup)

const attachments = {
  items: [],
  errors: [],
  uploading: false,
  hasErrors: false,
  readyIds: [],
  addFiles: vi.fn(),
  retry: vi.fn(),
  remove: vi.fn(),
  clear: vi.fn(),
} as unknown as Parameters<typeof ChatComposer>[0]['attachments']

function renderComposer(
  error: ApiError | null,
  overrides: Partial<Parameters<typeof ChatComposer>[0]> = {},
) {
  const onAdjustBudget = vi.fn()
  const onDisableHardLimit = vi.fn()
  render(
    <ChatComposer
      variant="home"
      draft="继续发送"
      onDraftChange={vi.fn()}
      attachments={attachments}
      models={[
        {
          id: 'm1',
          provider_id: 'p1',
          name: '模型一',
          model_key: 'm1',
          type: 'chat',
          embedding_dim: null,
          capabilities: {},
          status: 'enabled',
          tested_at: null,
        },
      ]}
      modelId="m1"
      onModelChange={vi.fn()}
      canSend
      isStreaming={false}
      submitError={error}
      onDismissError={vi.fn()}
      onSend={vi.fn()}
      onStop={vi.fn()}
      onConfigureModels={vi.fn()}
      onAdjustBudget={onAdjustBudget}
      onDisableHardLimit={onDisableHardLimit}
      {...overrides}
    />,
  )
  return { onAdjustBudget, onDisableHardLimit }
}

describe('ChatComposer quota actions', () => {
  it('offers raise-budget, disable-hard-limit and switch-model entries on QUOTA_EXCEEDED', async () => {
    const user = userEvent.setup()
    const { onAdjustBudget, onDisableHardLimit } = renderComposer(
      new ApiError(429, 'QUOTA_EXCEEDED', '本月 Token 预算已用完'),
    )
    expect(screen.getByText('本月 Token 预算已用完')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '提高预算' }))
    expect(onAdjustBudget).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: '关闭硬限制' }))
    expect(onDisableHardLimit).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: '换模型' }))
    expect(screen.getByRole('combobox', { name: '选择模型' })).toHaveFocus()
  })

  it('does not render quota actions for unrelated submit errors', () => {
    renderComposer(new ApiError(400, 'SENSITIVE_CONTENT_BLOCKED', '已拦截'))
    expect(screen.queryByRole('button', { name: '提高预算' })).not.toBeInTheDocument()
  })
})

describe('ChatComposer agent selector', () => {
  it('offers the agent selector on a new conversation and reports changes', async () => {
    const user = userEvent.setup()
    const onAgentChange = vi.fn()
    renderComposer(null, {
      agents: [{ id: 'agent-1', name: '工具验收助手' }] as never,
      onAgentChange,
    })
    const select = screen.getByRole('combobox', { name: '选择智能体' })
    expect(select).toHaveValue('')
    await user.selectOptions(select, 'agent-1')
    expect(onAgentChange).toHaveBeenCalledWith('agent-1')
  })

  it('shows a read-only agent chip inside an existing thread', () => {
    renderComposer(null, { agentName: '工具验收助手', onAgentChange: vi.fn() })
    expect(screen.getByText('智能体：工具验收助手')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择智能体' })).not.toBeInTheDocument()
  })
})
