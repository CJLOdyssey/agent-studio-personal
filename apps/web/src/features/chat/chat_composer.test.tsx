// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../auth_store'
import type { AttachmentItem, useAttachments } from './attachments'
import type { KnowledgePickerData } from './composer_pickers'
import { ChatComposer } from './chat_composer'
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

afterEach(cleanup)

type Attachments = ReturnType<typeof useAttachments>

function makeAttachment(overrides: Partial<AttachmentItem> = {}): AttachmentItem {
  const file = new File(['const x = 1'], overrides.name ?? 'snippet.ts', {
    type: 'text/typescript',
  })
  return {
    localId: 'att-1',
    file,
    name: 'snippet.ts',
    size: 12,
    status: 'ready',
    id: 'file-1',
    ...overrides,
  }
}

function makeAttachments(overrides: Partial<Attachments> = {}): Attachments {
  return {
    items: [],
    errors: [],
    uploading: false,
    hasErrors: false,
    readyIds: [],
    addFiles: vi.fn(),
    retry: vi.fn(),
    remove: vi.fn(),
    clear: vi.fn(),
    ...overrides,
  } as unknown as Attachments
}

const emptyKnowledge: KnowledgePickerData = {
  items: [],
  isLoading: false,
  isError: false,
  hasMore: false,
  isLoadingMore: false,
  onLoadMore: vi.fn(),
  onRetry: vi.fn(),
}

function renderComposer(
  error: ApiError | null = null,
  overrides: Partial<Parameters<typeof ChatComposer>[0]> = {},
) {
  const onAdjustBudget = vi.fn()
  const onDisableHardLimit = vi.fn()
  const onModelChange = vi.fn()
  const onAgentChange = vi.fn()
  const onToggleKb = vi.fn()
  const onCreateKnowledge = vi.fn()
  const onConfigureModels = vi.fn()
  const onSend = vi.fn()
  const attachments = overrides.attachments ?? makeAttachments()

  const result = render(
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
        {
          id: 'm2',
          provider_id: 'p1',
          name: '模型二',
          model_key: 'm2',
          type: 'chat',
          embedding_dim: null,
          capabilities: {},
          status: 'enabled',
          tested_at: null,
        },
      ]}
      modelId="m1"
      onModelChange={onModelChange}
      canSend
      isStreaming={false}
      submitError={error}
      onDismissError={vi.fn()}
      onSend={onSend}
      onStop={vi.fn()}
      onConfigureModels={onConfigureModels}
      onAdjustBudget={onAdjustBudget}
      onDisableHardLimit={onDisableHardLimit}
      knowledge={emptyKnowledge}
      selectedKbIds={[]}
      onToggleKb={onToggleKb}
      onCreateKnowledge={onCreateKnowledge}
      {...overrides}
    />,
  )

  return {
    ...result,
    onAdjustBudget,
    onDisableHardLimit,
    onModelChange,
    onAgentChange,
    onToggleKb,
    onCreateKnowledge,
    onConfigureModels,
    onSend,
    attachments,
  }
}

beforeEach(() => {
  resetEndpointsMock()
  resetAuthDouble()
})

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

describe('ChatComposer model picker', () => {
  it('opens the custom dropdown and reports the selected model', async () => {
    const user = userEvent.setup()
    const { onModelChange } = renderComposer()
    await user.click(screen.getByRole('combobox', { name: '选择模型' }))
    const option = screen.getByRole('option', { name: /模型二/ })
    await user.click(option)
    expect(onModelChange).toHaveBeenCalledWith('m2')
    expect(screen.queryByRole('option', { name: /模型二/ })).not.toBeInTheDocument()
  })

  it('shows a loading state while models are being fetched', async () => {
    const user = userEvent.setup()
    renderComposer(null, { modelLoading: true })
    await user.click(screen.getByRole('combobox', { name: '选择模型' }))
    expect(screen.getByText('正在加载模型…')).toBeInTheDocument()
  })

  it('renders the empty state and routes to model configuration when no model exists', async () => {
    const user = userEvent.setup()
    const { onConfigureModels } = renderComposer(null, { models: [], modelId: '' })
    await user.click(screen.getByRole('combobox', { name: '选择模型' }))
    expect(screen.getByText('还没有可用模型')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '去配置模型服务' }))
    expect(onConfigureModels).toHaveBeenCalledTimes(1)
  })

  it('exposes an add-model action in the dropdown footer', async () => {
    const user = userEvent.setup()
    const { onConfigureModels } = renderComposer()
    await user.click(screen.getByRole('combobox', { name: '选择模型' }))
    await user.click(screen.getByRole('button', { name: /添加模型/ }))
    expect(onConfigureModels).toHaveBeenCalledTimes(1)
  })

  it('renders the trigger pill with only the model name, no leading icon or default tag', () => {
    renderComposer(null, { defaultModelId: 'm1' })
    const trigger = screen.getByRole('combobox', { name: '选择模型' })
    expect(trigger).toHaveTextContent('模型一')
    expect(trigger).not.toHaveTextContent('默认')
    const svgs = trigger.querySelectorAll('svg')
    expect(svgs).toHaveLength(1)
    const firstSvg = svgs[0]
    expect(firstSvg).toBeDefined()
    expect(firstSvg!.getAttribute('class')).toMatch(/pickerChevron/)
  })

  it('keeps the selected row marked only by the check, with no filled row highlight', async () => {
    const user = userEvent.setup()
    renderComposer()
    await user.click(screen.getByRole('combobox', { name: '选择模型' }))
    const selected = screen.getByRole('option', { name: /模型一/ })
    expect(selected.querySelector('svg')).toBeInTheDocument()
    expect(selected.className).not.toMatch(/Active|Checked/)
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
    await user.click(screen.getByRole('combobox', { name: '选择智能体' }))
    await user.click(screen.getByRole('option', { name: /工具验收助手/ }))
    expect(onAgentChange).toHaveBeenCalledWith('agent-1')
  })

  it('hides the agent selector when there is no agent to pick', () => {
    renderComposer(null, { agents: [], onAgentChange: vi.fn() })
    expect(screen.queryByRole('combobox', { name: '选择智能体' })).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择模型' })).toBeInTheDocument()
  })

  it('keeps the keyboard hint for screen readers without a visible text row', () => {
    renderComposer()
    const hint = document.getElementById('chat-composer-hint')
    expect(hint).not.toBeNull()
    expect(hint?.className).toMatch(/srOnly/)
    expect(screen.getByRole('textbox')).toHaveAttribute('aria-describedby', 'chat-composer-hint')
  })

  it('shows a read-only agent chip inside an existing thread', () => {
    renderComposer(null, { agentName: '工具验收助手', onAgentChange: vi.fn() })
    expect(screen.getByText('工具验收助手')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择智能体' })).not.toBeInTheDocument()
  })
})

describe('ChatComposer attachment cards', () => {
  it('renders a ready file with type badge, size and remove action', () => {
    const remove = vi.fn()
    const attachments = makeAttachments({
      items: [makeAttachment({ localId: 'a1', name: 'report.csv', size: 2048 })],
      remove,
    })
    renderComposer(null, { attachments })
    expect(screen.getByText('report.csv')).toBeInTheDocument()
    expect(screen.getByText(/CSV · 2 KB · 已上传/)).toBeInTheDocument()
    const removeBtn = screen.getByRole('button', { name: '移除附件 report.csv' })
    expect(removeBtn).toBeEnabled()
    removeBtn.click()
    expect(remove).toHaveBeenCalledWith('a1')
  })

  it('shows an indeterminate progress state for uploading files without a fake percentage', () => {
    const attachments = makeAttachments({
      items: [makeAttachment({ localId: 'a2', status: 'uploading', size: 512 })],
      uploading: true,
    })
    renderComposer(null, { attachments })
    expect(screen.getByText(/上传中 · 512 B/)).toBeInTheDocument()
    expect(screen.queryByText(/%/)).not.toBeInTheDocument()
    expect(
      document.querySelector('[data-status="uploading"] [class*="attProgress"]'),
    ).toBeInTheDocument()
  })

  it('offers a retry action for failed uploads and reports the error', async () => {
    const user = userEvent.setup()
    const retry = vi.fn()
    const attachments = makeAttachments({
      items: [
        makeAttachment({
          localId: 'a3',
          status: 'error',
          error: '文件超过大小限制',
        }),
      ],
      hasErrors: true,
      errors: ['文件超过大小限制'],
      retry,
    })
    renderComposer(null, { attachments })
    expect(screen.getByText('文件超过大小限制')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /上传失败 · 点此重试/ }))
    expect(retry).toHaveBeenCalledWith('a3')
  })

  it('disables sending while uploading or when attachment errors exist', () => {
    const uploading = makeAttachments({
      items: [makeAttachment({ status: 'uploading' })],
      uploading: true,
    })
    const { rerender } = renderComposer(null, { attachments: uploading })
    expect(screen.getByRole('button', { name: '发送' })).toBeDisabled()

    const failed = makeAttachments({
      items: [makeAttachment({ status: 'error' })],
      hasErrors: true,
      errors: ['不支持的类型'],
    })
    rerender(
      <ChatComposer
        variant="home"
        draft="继续发送"
        onDraftChange={vi.fn()}
        attachments={failed}
        models={[]}
        modelId=""
        onModelChange={vi.fn()}
        canSend
        isStreaming={false}
        submitError={null}
        onDismissError={vi.fn()}
        onSend={vi.fn()}
        onStop={vi.fn()}
        knowledge={emptyKnowledge}
        selectedKbIds={[]}
        onToggleKb={vi.fn()}
        onCreateKnowledge={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: '发送' })).toBeDisabled()
  })
})

describe('ChatComposer attachment menu and knowledge picker', () => {
  it('opens the upload entry and triggers the hidden file input', async () => {
    const user = userEvent.setup()
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    renderComposer()
    await user.click(screen.getByRole('button', { name: '添加附件或知识库' }))
    await user.click(screen.getByTestId('composer-upload-action'))
    expect(clickSpy).toHaveBeenCalled()
    clickSpy.mockRestore()
  })

  it('toggles knowledge selection and shows the selected count', async () => {
    const user = userEvent.setup()
    const onToggleKb = vi.fn()
    const knowledge: KnowledgePickerData = {
      ...emptyKnowledge,
      items: [
        { id: 'kb-1', name: '产品手册', status: 'ready', document_count: 12 },
        { id: 'kb-2', name: '技术文档', status: 'reindexing', document_count: 3 },
      ],
    }
    renderComposer(null, { knowledge, selectedKbIds: [], onToggleKb })
    await user.click(screen.getByRole('button', { name: '添加附件或知识库' }))
    await user.click(screen.getByTestId('composer-kb-entry'))

    expect(screen.getByText('选择知识库')).toBeInTheDocument()
    expect(screen.getByText(/已选 0 个 · 最多 10 个/)).toBeInTheDocument()
    expect(screen.getByText('可检索 · 12 篇文档')).toBeInTheDocument()
    expect(screen.getByText('索引中 · 3 篇文档')).toBeInTheDocument()

    const kb1 = document.querySelector('[data-kb-id="kb-1"]') as HTMLButtonElement
    expect(kb1).not.toBeNull()
    await user.click(kb1)
    expect(onToggleKb).toHaveBeenCalledWith('kb-1')
    await user.click(screen.getByTestId('composer-kb-done'))
    expect(screen.queryByText('选择知识库')).not.toBeInTheDocument()
  })

  it('enforces the ten-knowledge limit for unselected options', async () => {
    const user = userEvent.setup()
    const items = Array.from({ length: 11 }, (_, index) => ({
      id: `kb-${index + 1}`,
      name: `知识库 ${index + 1}`,
      status: 'ready' as const,
    }))
    const selectedKbIds = items.slice(0, 10).map((item) => item.id)
    const knowledge: KnowledgePickerData = { ...emptyKnowledge, items }
    renderComposer(null, { knowledge, selectedKbIds })
    await user.click(screen.getByRole('button', { name: '添加附件或知识库' }))
    await user.click(screen.getByTestId('composer-kb-entry'))

    const last = document.querySelector('[data-kb-id="kb-11"]') as HTMLButtonElement
    expect(last).toBeDisabled()
    const selected = document.querySelector('[data-kb-id="kb-1"]') as HTMLButtonElement
    expect(selected).toBeEnabled()
    expect(screen.getByText(/已选 10 个 · 最多 10 个/)).toBeInTheDocument()
  })

  it('shows the knowledge empty state with a create action', async () => {
    const user = userEvent.setup()
    const { onCreateKnowledge } = renderComposer()
    await user.click(screen.getByRole('button', { name: '添加附件或知识库' }))
    await user.click(screen.getByTestId('composer-kb-entry'))
    expect(screen.getByText('还没有知识库')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '去创建知识库' }))
    expect(onCreateKnowledge).toHaveBeenCalledTimes(1)
  })

  it('shows a retry action when knowledge loading fails', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    const knowledge: KnowledgePickerData = {
      ...emptyKnowledge,
      isError: true,
      onRetry,
    }
    renderComposer(null, { knowledge })
    await user.click(screen.getByRole('button', { name: '添加附件或知识库' }))
    await user.click(screen.getByTestId('composer-kb-entry'))
    expect(screen.getByText('知识库加载失败，请稍后重试。')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重新加载' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('shows a loading indicator and supports returning to the main menu', async () => {
    const user = userEvent.setup()
    const knowledge: KnowledgePickerData = { ...emptyKnowledge, isLoading: true }
    renderComposer(null, { knowledge })
    await user.click(screen.getByRole('button', { name: '添加附件或知识库' }))
    await user.click(screen.getByTestId('composer-kb-entry'))
    expect(screen.getByText('正在加载知识库…')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '返回添加菜单' }))
    expect(screen.getByTestId('composer-upload-action')).toBeInTheDocument()
  })

  it('surfaces the project-bound knowledge note', async () => {
    const user = userEvent.setup()
    renderComposer(null, { projectKbNote: '项目关联的知识库会在发送时自动并入，无需重复勾选。' })
    await user.click(screen.getByRole('button', { name: '添加附件或知识库' }))
    await user.click(screen.getByTestId('composer-kb-entry'))
    expect(
      screen.getByText('项目关联的知识库会在发送时自动并入，无需重复勾选。'),
    ).toBeInTheDocument()
  })
})

describe('ChatComposer send eligibility', () => {
  it('disables send for an empty draft and reports typed changes', async () => {
    const user = userEvent.setup()
    const onDraftChange = vi.fn()
    renderComposer(null, { draft: '', onDraftChange })
    expect(screen.getByRole('button', { name: '发送' })).toBeDisabled()

    const textarea = screen.getByLabelText('输入消息')
    await user.type(textarea, '补充问题')
    expect(onDraftChange).toHaveBeenCalled()
  })

  it('sends on Enter and does not send on Shift+Enter', async () => {
    const user = userEvent.setup()
    const { onSend } = renderComposer()
    const textarea = screen.getByLabelText('输入消息')
    await user.click(textarea)
    await user.keyboard('{Enter}')
    expect(onSend).toHaveBeenCalledTimes(1)
    await user.keyboard('{Shift>}{Enter}{/Shift}')
    expect(onSend).toHaveBeenCalledTimes(1)
  })
})
