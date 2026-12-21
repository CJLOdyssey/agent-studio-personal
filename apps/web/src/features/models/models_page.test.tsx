// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { ApiError } from '../../auth_store'
import { ToastProvider } from '../../components/ui/toast'
import { modelsApi, settingsApi, type Settings, type UsageSummary } from '../../api/endpoints'
import { ModelsPage } from './models_page'
import {
  activeProvider,
  chatModel,
  defaultSettings,
  disabledProvider,
  embeddingModel,
  makeUsage,
  qwenChatModel,
  qwenProvider,
  testUser,
} from '../../test/test_fixtures'

vi.mock('../../auth_context', () => ({
  useAuth: () => ({
    status: 'authenticated',
    user: testUser,
    completeLogin: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
  }),
}))

vi.mock('../../api/endpoints', () => ({
  modelsApi: {
    listProviders: vi.fn(),
    createProvider: vi.fn(),
    updateProvider: vi.fn(),
    deleteProvider: vi.fn(),
    updateCredential: vi.fn(),
    verifyProvider: vi.fn(),
    remoteModels: vi.fn(),
    listModels: vi.fn(),
    createModel: vi.fn(),
    updateModel: vi.fn(),
    deleteModel: vi.fn(),
    testModel: vi.fn(),
  },
  settingsApi: {
    get: vi.fn(),
    patch: vi.fn(),
    reset: vi.fn(),
    usageSummary: vi.fn(),
    unreadCount: vi.fn(),
  },
}))

const listProviders = vi.mocked(modelsApi.listProviders)
const listModels = vi.mocked(modelsApi.listModels)
const getSettings = vi.mocked(settingsApi.get)
const patchSettings = vi.mocked(settingsApi.patch)
const usageSummary = vi.mocked(settingsApi.usageSummary)

function renderModels() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/models']}>
          <ToastProvider>
            <Routes>
              <Route path="/models" element={<ModelsPage />} />
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  }
}

function mockBaseData(
  options: {
    providers?: (typeof activeProvider)[]
    models?: (typeof chatModel)[]
    settings?: Settings
    usage?: UsageSummary
  } = {},
) {
  listProviders.mockResolvedValue({ items: options.providers ?? [activeProvider] })
  listModels.mockResolvedValue({ items: options.models ?? [chatModel] })
  getSettings.mockResolvedValue(options.settings ?? defaultSettings)
  usageSummary.mockResolvedValue(options.usage ?? makeUsage())
}

beforeEach(() => {
  vi.clearAllMocks()
  mockBaseData()
})

afterEach(() => {
  cleanup()
})

describe('ModelsPage loading and error states', () => {
  it('shows a busy loading state and disables add-provider while initial data loads', async () => {
    let resolveProviders!: (value: { items: (typeof activeProvider)[] }) => void
    let resolveModels!: (value: { items: (typeof chatModel)[] }) => void
    listProviders.mockReturnValue(
      new Promise((resolve) => {
        resolveProviders = resolve
      }),
    )
    listModels.mockReturnValue(
      new Promise((resolve) => {
        resolveModels = resolve
      }),
    )

    renderModels()

    const loading = screen.getByRole('status', { name: '' })
    expect(loading).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('正在加载模型服务…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '添加供应商' })).toBeDisabled()

    await act(async () => {
      resolveProviders({ items: [activeProvider] })
      resolveModels({ items: [chatModel] })
    })

    expect(await screen.findByText('DeepSeek Chat')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '添加供应商' })).toBeEnabled()
  })

  it('shows an actionable error state and recovers on retry', async () => {
    const user = userEvent.setup()
    listProviders
      .mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', '服务暂时不可用，请稍后重试'))
      .mockResolvedValueOnce({ items: [activeProvider] })
    mockBaseData()

    renderModels()

    expect(await screen.findByText('模型服务加载失败')).toBeInTheDocument()
    expect(screen.getByText('服务暂时不可用，请稍后重试')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '重新加载' }))

    expect(await screen.findByText('DeepSeek Chat')).toBeInTheDocument()
    expect(screen.queryByText('模型服务加载失败')).not.toBeInTheDocument()
    expect(listProviders).toHaveBeenCalledTimes(2)
  })

  it('shows the budget card error with a retry button', async () => {
    const user = userEvent.setup()
    usageSummary
      .mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', '用量服务不可用'))
      .mockResolvedValueOnce(makeUsage())

    renderModels()

    expect(await screen.findByText(/预算信息加载失败/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText(/已用 25%/)).toBeInTheDocument()
  })
})

describe('ModelsPage empty states and navigation', () => {
  it('explains empty model and provider states and opens the provider wizard', async () => {
    const user = userEvent.setup()
    listProviders.mockResolvedValue({ items: [] })
    listModels.mockResolvedValue({ items: [] })
    getSettings.mockResolvedValue({
      ...defaultSettings,
      default_model_id: null,
      monthly_token_budget: 0,
      budget_hard_limit: false,
    })
    usageSummary.mockResolvedValue(
      makeUsage({
        monthly_token_budget: 0,
        used_tokens: 0,
        ratio: 0,
        status: 'normal',
        remaining_tokens: null,
        hard_limit: false,
      }),
    )

    renderModels()

    expect(
      await screen.findByText('还没有模型。请先在「供应商」页签添加供应商并配置密钥'),
    ).toBeInTheDocument()
    expect(await screen.findByText('未设置预算')).toBeInTheDocument()
    expect(screen.getByText('暂无可用对话模型')).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: /供应商/ }))
    expect(
      await screen.findByText('还没有供应商，点击右上角「添加供应商」开始配置'),
    ).toBeInTheDocument()

    const addButtons = screen.getAllByRole('button', { name: '添加供应商' })
    await user.click(addButtons[0]!)
    expect(await screen.findByRole('dialog', { name: '添加供应商' })).toBeInTheDocument()
    expect(screen.getByRole('list', { name: '添加供应商步骤' })).toBeInTheDocument()
    expect(screen.getByText('选择供应商')).toBeInTheDocument()
    expect(screen.queryByText(/演示/)).not.toBeInTheDocument()
  })

  it('filters models, handles no-match state and exposes disabled states', async () => {
    const user = userEvent.setup()
    mockBaseData({
      providers: [activeProvider, disabledProvider],
      models: [chatModel, embeddingModel],
    })

    renderModels()

    expect(await screen.findByText('DeepSeek Chat')).toBeInTheDocument()
    expect(screen.getByText('Embedding 3')).toBeInTheDocument()
    expect(await screen.findByRole('progressbar')).toHaveAttribute('aria-valuenow', '25')
    expect(screen.getByRole('combobox', { name: '默认对话模型' })).toHaveValue(
      'model-deepseek-chat',
    )

    const embeddingRow = screen.getByText('Embedding 3').closest('tr')!
    expect(within(embeddingRow).getByText('已停用')).toBeInTheDocument()
    expect(within(embeddingRow).getByRole('button', { name: '测试' })).toBeDisabled()
    const chatRow = screen.getByText('DeepSeek Chat').closest('tr')!
    expect(within(chatRow).getByText(/上下文 128K/)).toBeInTheDocument()
    expect(within(chatRow).getByText(/支持图片理解/)).toBeInTheDocument()
    expect(within(chatRow).getByRole('button', { name: '测试' })).toBeEnabled()

    await user.selectOptions(screen.getByLabelText('按模型类型筛选'), 'embedding')
    expect(screen.getByText('Embedding 3')).toBeInTheDocument()
    expect(screen.queryByText('DeepSeek Chat')).not.toBeInTheDocument()

    await user.type(screen.getByLabelText('搜索模型或供应商'), 'no-such-model')
    expect(await screen.findByText('未找到匹配项')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(await screen.findByText('DeepSeek Chat')).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: /供应商/ }))
    expect(await screen.findByText('sk-****abcd')).toBeInTheDocument()
    expect(screen.getByText('zp-****9999')).toBeInTheDocument()
    expect(screen.getByText('密钥已停用')).toBeInTheDocument()

    const disabledCard = screen
      .getByRole('heading', { name: '智谱 AI', level: 3 })
      .closest('article')!
    expect(within(disabledCard).getByRole('button', { name: '测试连接' })).toBeDisabled()
    const activeCard = screen
      .getByRole('heading', { name: 'DeepSeek', level: 3 })
      .closest('article')!
    expect(within(activeCard).getByRole('button', { name: '测试连接' })).toBeEnabled()
    expect(screen.queryByText(/sk-live|sk-proj|api_key=/)).not.toBeInTheDocument()
  })

  it('disables the default-model select while saving and applies the updated value', async () => {
    const user = userEvent.setup()
    mockBaseData({
      providers: [activeProvider, qwenProvider],
      models: [chatModel, qwenChatModel],
    })
    let resolvePatch!: (value: Settings) => void
    patchSettings.mockReturnValue(
      new Promise((resolve) => {
        resolvePatch = resolve
      }),
    )

    renderModels()

    const select = (await screen.findByRole('combobox', {
      name: '默认对话模型',
    })) as HTMLSelectElement
    expect(select).toHaveValue('model-deepseek-chat')
    const option = within(select).getByRole('option', { name: /Qwen Max/ }) as HTMLOptionElement
    await user.selectOptions(select, option.value)

    expect(patchSettings).toHaveBeenCalledWith({ default_model_id: 'model-qwen-chat' }, 4)
    await waitFor(() => expect(select).toBeDisabled())
    expect(screen.getByText('保存中…')).toBeInTheDocument()

    await act(async () => {
      resolvePatch({ ...defaultSettings, default_model_id: 'model-qwen-chat', version: 5 })
    })

    await waitFor(() => expect(select).toBeEnabled())
    expect(select).toHaveValue('model-qwen-chat')
    expect(await screen.findByText('默认对话模型已更新')).toBeInTheDocument()
  })
})
