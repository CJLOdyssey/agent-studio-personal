// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { ApiError } from '../../auth_store'
import { ToastProvider } from '../../components/ui/toast'
import { modelsApi, settingsApi, type Model, type Provider } from '../../api/endpoints'
import { ModelsPage } from './models_page'
import {
  activeProvider,
  chatModel,
  defaultSettings,
  disabledProvider,
  embeddingModel,
  makeUsage,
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
const createProvider = vi.mocked(modelsApi.createProvider)
const updateCredential = vi.mocked(modelsApi.updateCredential)
const verifyProvider = vi.mocked(modelsApi.verifyProvider)
const remoteModels = vi.mocked(modelsApi.remoteModels)
const createModel = vi.mocked(modelsApi.createModel)
const deleteModel = vi.mocked(modelsApi.deleteModel)
const getSettings = vi.mocked(settingsApi.get)
const usageSummary = vi.mocked(settingsApi.usageSummary)

function renderModels() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/models']}>
        <ToastProvider>
          <Routes>
            <Route path="/models" element={<ModelsPage />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function mockBaseData(
  providers: Provider[] = [activeProvider, disabledProvider],
  models: Model[] = [chatModel, embeddingModel],
) {
  listProviders.mockResolvedValue({ items: providers })
  listModels.mockResolvedValue({ items: models })
  getSettings.mockResolvedValue(defaultSettings)
  usageSummary.mockResolvedValue(makeUsage())
}

beforeEach(() => {
  vi.clearAllMocks()
  mockBaseData()
})

afterEach(() => {
  cleanup()
})

describe('ProviderWizard', () => {
  it('validates each step, keeps secret masked and saves a custom provider without verification', async () => {
    const user = userEvent.setup()
    const created: Provider = {
      id: 'provider-custom',
      name: '自建网关',
      vendor_option: 'custom_openai_compatible',
      alias: '自建网关',
      base_url: 'https://gateway.example.com/v1',
      key_hint: 'sk-****2345',
      key_status: 'invalid',
      verified_at: null,
      last_error_code: null,
      model_count: 0,
      version: 1,
    }
    let resolveCreate!: (provider: Provider) => void
    createProvider.mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve
      }),
    )

    renderModels()
    await screen.findByText('DeepSeek Flash')
    await user.click(screen.getByRole('button', { name: '添加供应商' }))

    const dialog = await screen.findByRole('dialog', { name: '添加供应商' })
    expect(within(dialog).getByText('选择供应商')).toBeInTheDocument()
    expect(within(dialog).getByRole('radio', { name: /DeepSeek/ })).toBeDisabled()
    expect(within(dialog).getByRole('radio', { name: /智谱 AI/ })).toBeDisabled()

    await user.click(within(dialog).getByRole('button', { name: '下一步' }))
    expect(within(dialog).getByText('请选择供应商')).toBeInTheDocument()

    await user.click(within(dialog).getByRole('radio', { name: /自定义/ }))
    await user.click(within(dialog).getByRole('button', { name: '下一步' }))

    expect(within(dialog).getByText('配置密钥')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '下一步' }))
    expect(within(dialog).getByText('请填写供应商别名')).toBeInTheDocument()
    expect(within(dialog).getByText('请填写 Base URL')).toBeInTheDocument()
    expect(within(dialog).getByText('请填写 API Key')).toBeInTheDocument()

    await user.type(within(dialog).getByLabelText(/供应商别名/), '自建网关')
    await user.type(within(dialog).getByLabelText(/Base URL/), 'not-a-url')
    await user.type(within(dialog).getByLabelText(/^API Key/), 'sk-custom-secret-12345')
    await user.click(within(dialog).getByRole('button', { name: '下一步' }))
    expect(within(dialog).getByText('请输入合法的 http(s) 地址')).toBeInTheDocument()

    const baseUrlInput = within(dialog).getByLabelText(/Base URL/)
    await user.clear(baseUrlInput)
    await user.type(baseUrlInput, 'https://gateway.example.com/v1')
    await user.click(within(dialog).getByRole('button', { name: '下一步' }))

    expect(within(dialog).getByText('添加模型（可选）')).toBeInTheDocument()
    expect(within(dialog).queryByText(/演示/)).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '仅保存不校验' }))
    expect(createProvider).toHaveBeenCalledTimes(1)
    const [body, idempotencyKey] = createProvider.mock.calls[0]!
    expect(body).toEqual({
      vendor_option: 'custom_openai_compatible',
      alias: '自建网关',
      base_url: 'https://gateway.example.com/v1',
      api_key: 'sk-custom-secret-12345',
      verify: false,
    })
    expect(typeof idempotencyKey).toBe('string')
    expect(idempotencyKey.length).toBeGreaterThan(10)

    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /保存中…/ })).toBeDisabled(),
    )
    expect(within(dialog).getByRole('button', { name: '校验并保存' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeDisabled()

    await act(async () => {
      resolveCreate(created)
    })

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '添加供应商' })).not.toBeInTheDocument(),
    )
    expect(await screen.findByText(/供应商「自建网关」已保存（待验证）/)).toBeInTheDocument()
  })

  it('verifies a preset provider with a real key and an optional chat model', async () => {
    const user = userEvent.setup()
    createProvider.mockResolvedValue({
      ...activeProvider,
      id: 'provider-qwen-new',
      name: '通义千问（百炼兼容）',
      vendor_option: 'qwen',
      key_hint: 'sk-****9876',
      key_status: 'active',
      model_count: 1,
      verified_at: '2026-12-22T02:00:00.000Z',
    })

    renderModels()
    await screen.findByText('DeepSeek Flash')
    await user.click(screen.getByRole('button', { name: '添加供应商' }))
    const dialog = await screen.findByRole('dialog', { name: '添加供应商' })

    await user.click(within(dialog).getByRole('radio', { name: /通义千问/ }))
    await user.click(within(dialog).getByRole('button', { name: '下一步' }))
    await user.type(within(dialog).getByLabelText(/^API Key/), 'sk-qwen-real-12345678')
    expect(within(dialog).queryByLabelText(/供应商别名/)).not.toBeInTheDocument()
    expect(within(dialog).queryByLabelText(/Base URL/)).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '下一步' }))

    await user.type(within(dialog).getByLabelText('模型名称'), '通义千问 Max')
    await user.type(within(dialog).getByLabelText(/模型标识/), 'qwen-max')
    await user.click(within(dialog).getByRole('button', { name: '校验并保存' }))

    await waitFor(() => expect(createProvider).toHaveBeenCalledTimes(1))
    expect(createProvider.mock.calls[0]![0]).toEqual({
      vendor_option: 'qwen',
      api_key: 'sk-qwen-real-12345678',
      verify: true,
      model: { name: '通义千问 Max', model_key: 'qwen-max', type: 'chat' },
    })
    expect(
      await screen.findByText(/供应商「通义千问（百炼兼容）」校验通过并已添加模型/),
    ).toBeInTheDocument()
  })
})

describe('ProviderKeyModal', () => {
  it('never prefills a full key, validates temporary key, then saves with disabled pending state', async () => {
    const user = userEvent.setup()
    const newKey = 'sk-new-secret-value-12345'
    verifyProvider
      .mockResolvedValueOnce({
        ok: false,
        key_status: 'invalid',
        error_code: 'PROVIDER_AUTH_FAILED',
      })
      .mockResolvedValueOnce({ ok: true, key_status: 'active' })
    let resolveCredential!: (provider: Provider) => void
    updateCredential.mockReturnValue(
      new Promise((resolve) => {
        resolveCredential = resolve
      }),
    )

    renderModels()
    await screen.findByText('DeepSeek Flash')
    await user.click(screen.getByRole('tab', { name: /供应商/ }))
    const activeCard = (await screen.findByRole('heading', { name: 'DeepSeek', level: 3 })).closest(
      'article',
    )!
    await user.click(within(activeCard).getByRole('button', { name: '更新密钥' }))

    const dialog = await screen.findByRole('dialog', { name: '更新密钥 · DeepSeek' })
    expect(within(dialog).getByText('sk-****abcd')).toBeInTheDocument()
    const keyInput = within(dialog).getByLabelText('API Key') as HTMLInputElement
    expect(keyInput).toHaveAttribute('type', 'password')
    expect(keyInput).toHaveValue('')
    expect(within(dialog).getByText(/完整密钥不会回传或显示/)).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '保存密钥' }))
    expect(within(dialog).getByText('没有需要保存的修改')).toBeInTheDocument()
    expect(updateCredential).not.toHaveBeenCalled()

    await user.type(keyInput, newKey)
    await user.click(within(dialog).getByRole('button', { name: '测试连接' }))
    expect(verifyProvider).toHaveBeenCalledWith(activeProvider.id, { api_key: newKey })
    expect(
      await within(dialog).findByText('连接测试失败：API Key 未通过供应商校验'),
    ).toBeInTheDocument()
    expect(updateCredential).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: '测试连接' }))
    expect(
      await within(dialog).findByText(
        '该 API Key 校验通过；点击「保存密钥」后才会更新已保存的密钥',
      ),
    ).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '保存密钥' }))
    expect(updateCredential).toHaveBeenCalledWith(activeProvider.id, { api_key: newKey })
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /保存中…/ })).toBeDisabled(),
    )
    expect(keyInput).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeDisabled()

    await act(async () => {
      resolveCredential({ ...activeProvider, key_hint: 'sk-****2345', version: 3 })
    })

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '更新密钥 · DeepSeek' })).not.toBeInTheDocument(),
    )
    expect(await screen.findByText('供应商密钥与配置已保存')).toBeInTheDocument()
  })

  it('enables a disabled provider key without requiring a new secret', async () => {
    const user = userEvent.setup()
    updateCredential.mockResolvedValue({
      ...disabledProvider,
      key_status: 'active',
      version: 4,
    })

    renderModels()
    await screen.findByText('DeepSeek Flash')
    await user.click(screen.getByRole('tab', { name: /供应商/ }))
    const disabledCard = (
      await screen.findByRole('heading', { name: '智谱 AI', level: 3 })
    ).closest('article')!
    await user.click(within(disabledCard).getByRole('button', { name: '更新密钥' }))

    const dialog = await screen.findByRole('dialog', { name: '更新密钥 · 智谱 AI' })
    expect(within(dialog).getByRole('radio', { name: '停用' })).toBeChecked()
    await user.click(within(dialog).getByRole('radio', { name: '启用' }))
    await user.click(within(dialog).getByRole('button', { name: '保存密钥' }))

    await waitFor(() =>
      expect(updateCredential).toHaveBeenCalledWith(disabledProvider.id, { key_status: 'active' }),
    )
    expect(await screen.findByText('已启用供应商密钥')).toBeInTheDocument()
  })
})

describe('ModelFormModal and deletes', () => {
  it('fetches remote models with retry, fills the form and creates an embedding model', async () => {
    const user = userEvent.setup()
    remoteModels
      .mockRejectedValueOnce(new ApiError(502, 'PROVIDER_UNAVAILABLE', '供应商服务暂不可用'))
      .mockResolvedValueOnce({
        items: [
          {
            model_key: 'deepseek-flash',
            display_name: 'DeepSeek Flash',
            suggested_type: 'chat',
            embedding_dim: null,
          },
          {
            model_key: 'bge-m3',
            display_name: 'BGE M3',
            suggested_type: 'embedding',
            embedding_dim: 1536,
          },
        ],
      })
    const created: Model = {
      id: 'model-bge',
      provider_id: activeProvider.id,
      name: 'BGE M3',
      model_key: 'bge-m3',
      type: 'embedding',
      embedding_dim: 1536,
      capabilities: {},
      status: 'enabled',
    }
    let resolveCreate!: (model: Model) => void
    createModel.mockReturnValue(
      new Promise((resolve) => {
        resolveCreate = resolve
      }),
    )

    renderModels()
    await screen.findByText('DeepSeek Flash')
    await user.click(screen.getByRole('button', { name: '添加模型' }))

    const picker = await screen.findByRole('dialog', { name: '选择供应商' })
    await user.click(within(picker).getByRole('button', { name: /DeepSeek/ }))

    const dialog = await screen.findByRole('dialog', { name: '添加模型 · DeepSeek' })
    await user.click(within(dialog).getByRole('button', { name: '获取' }))
    expect(await within(dialog).findByText(/获取失败：供应商服务暂不可用/)).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '重试' }))
    const remoteSelect = within(dialog).getByLabelText('从供应商选择')
    await waitFor(() => expect(remoteSelect).toBeEnabled())
    await user.selectOptions(remoteSelect, 'bge-m3')
    expect(within(dialog).queryByRole('button', { name: '填入表单' })).toBeNull()
    expect(within(dialog).queryAllByLabelText('从供应商选择')).toHaveLength(1)

    expect(within(dialog).getByLabelText(/模型名称/)).toHaveValue('BGE M3')
    expect(within(dialog).getByLabelText(/模型标识/)).toHaveValue('bge-m3')
    expect(within(dialog).getByLabelText('模型类型')).toHaveValue('embedding')
    expect(within(dialog).getByLabelText(/向量维度/)).toHaveValue(1536)

    await user.click(within(dialog).getByRole('button', { name: '添加模型' }))
    await waitFor(() => expect(createModel).toHaveBeenCalledTimes(1))
    const [body, idempotencyKey] = createModel.mock.calls[0]!
    expect(body).toEqual({
      provider_id: activeProvider.id,
      name: 'BGE M3',
      model_key: 'bge-m3',
      type: 'embedding',
      embedding_dim: 1536,
      status: 'enabled',
    })
    expect(typeof idempotencyKey).toBe('string')
    expect(within(dialog).getByRole('button', { name: /保存中…/ })).toBeDisabled()

    await act(async () => {
      resolveCreate(created)
    })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '添加模型 · DeepSeek' })).not.toBeInTheDocument(),
    )
    expect(await screen.findByText('模型「BGE M3」已添加')).toBeInTheDocument()
  })

  it('keeps the delete dialog open and shows server rejection when a model is in use', async () => {
    const user = userEvent.setup()
    deleteModel
      .mockRejectedValueOnce(new ApiError(409, 'MODEL_IN_USE', '该模型正被知识库使用，无法删除'))
      .mockResolvedValueOnce(undefined)

    renderModels()
    await screen.findByText('DeepSeek Flash')
    const row = screen.getByText('DeepSeek Flash').closest('tr')!
    await user.click(within(row).getByRole('button', { name: '删除' }))

    const dialog = await screen.findByRole('dialog', { name: '删除模型' })
    await user.click(within(dialog).getByRole('button', { name: '删除模型' }))
    expect(await within(dialog).findByText('该模型正被知识库使用，无法删除')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '删除模型' })).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '删除模型' }))
    await waitFor(() => expect(deleteModel).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('已删除模型「DeepSeek Flash」')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '删除模型' })).not.toBeInTheDocument()
  })

  it('reports a duplicate name under the field only, without repeating it at dialog level', async () => {
    const user = userEvent.setup()
    createModel.mockRejectedValueOnce(
      new ApiError(409, 'CONFLICT', '模型名称已存在', undefined, [
        { field: 'model.name', reason: 'duplicate' },
      ]),
    )

    renderModels()
    await screen.findByText('DeepSeek Flash')
    await user.click(screen.getByRole('button', { name: '添加模型' }))
    const picker = await screen.findByRole('dialog', { name: '选择供应商' })
    await user.click(within(picker).getByRole('button', { name: /DeepSeek/ }))

    const dialog = await screen.findByRole('dialog', { name: '添加模型 · DeepSeek' })
    await user.type(within(dialog).getByLabelText(/模型名称/), 'DeepSeek Flash')
    await user.type(within(dialog).getByLabelText(/模型标识/), 'deepseek-flash')
    await user.click(within(dialog).getByRole('button', { name: '添加模型' }))

    expect(await within(dialog).findByText('名称已存在，请更换后重试')).toBeInTheDocument()
    expect(within(dialog).getByLabelText(/模型名称/)).toHaveAttribute('aria-invalid', 'true')
    expect(dialog.querySelector('[aria-live="assertive"]')).toBeNull()
  })

  it('reports a server block without field target once at dialog level only', async () => {
    const user = userEvent.setup()
    vi.mocked(modelsApi.updateModel).mockRejectedValueOnce(
      new ApiError(409, 'LAST_CHAT_MODEL_REQUIRED', '至少保留一个可用对话模型'),
    )

    renderModels()
    const row = (await screen.findByText('DeepSeek Flash')).closest('tr')!
    await user.click(within(row).getByRole('button', { name: '编辑' }))
    const dialog = await screen.findByRole('dialog', { name: /编辑模型/ })
    await user.click(within(dialog).getByRole('button', { name: /保存/ }))

    const alert = await within(dialog).findByText('至少保留一个可用对话模型')
    expect(alert).toBeInTheDocument()
    expect(dialog.querySelector('span[id$="-error"]')).toBeNull()
  })

  it('disables the batch token budget until a batch size is entered', async () => {
    const user = userEvent.setup()

    renderModels()
    await screen.findByText('DeepSeek Flash')
    await user.click(screen.getByRole('button', { name: '添加模型' }))
    const picker = await screen.findByRole('dialog', { name: '选择供应商' })
    await user.click(within(picker).getByRole('button', { name: /DeepSeek/ }))

    const dialog = await screen.findByRole('dialog', { name: '添加模型 · DeepSeek' })
    await user.selectOptions(within(dialog).getByLabelText('模型类型'), 'embedding')

    const batchTokens = within(dialog).getByLabelText(/单请求合计 Tokens/)
    expect(batchTokens).toBeDisabled()
    expect(batchTokens).toHaveAttribute('placeholder', '先填条数')

    await user.type(within(dialog).getByLabelText(/单请求最多条数/), '64')
    expect(batchTokens).toBeEnabled()
  })

  it('keeps the model form free of inline standing hints', async () => {
    const user = userEvent.setup()

    renderModels()
    await screen.findByText('DeepSeek Flash')
    await user.click(screen.getByRole('button', { name: '添加模型' }))
    const picker = await screen.findByRole('dialog', { name: '选择供应商' })
    await user.click(within(picker).getByRole('button', { name: /DeepSeek/ }))

    const dialog = await screen.findByRole('dialog', { name: '添加模型 · DeepSeek' })
    await user.click(within(dialog).getByText('模型能力（可选）'))

    for (const stale of [
      '同一用户下唯一',
      '与供应商模型标识一致',
      '留空即未配置',
      '留空按',
      '仅填入表单，不写库',
      '不支持时一次性返回',
    ]) {
      expect(within(dialog).queryByText(stale)).toBeNull()
    }
    expect(dialog.querySelectorAll('span[class*="hint"]').length).toBe(0)
  })
})
