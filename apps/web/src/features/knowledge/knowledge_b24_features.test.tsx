// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { ToastProvider } from '../../components/ui/toast'
import {
  kbApi,
  modelsApi,
  type KbDocument,
  type KnowledgeBase,
  type Model,
  type Provider,
  type SearchConfig,
} from '../../api/endpoints'
import { KnowledgeDetailPage } from './knowledge_detail_page'
import { activeProvider } from '../../test/test_fixtures'
import { resetEndpointsMock } from '../../test/endpoints_double'
import { resetAuthDouble } from '../../test/auth_context_double'

vi.mock('../../api/endpoints', async () => {
  const { endpointsMock } = await import('../../test/endpoints_double')
  return endpointsMock
})

const provider: Provider = activeProvider
const embeddingModel: Model = {
  id: 'model-embed-1',
  provider_id: provider.id,
  name: 'bge-large-zh',
  model_key: 'bge-large-zh',
  type: 'embedding',
  capabilities: {},
  status: 'enabled',
}
const textModel: Model = {
  id: 'model-chat-1',
  provider_id: provider.id,
  name: 'DeepSeek Chat',
  model_key: 'deepseek-chat',
  type: 'chat',
  capabilities: { supports_vision: false },
  status: 'enabled',
}
const baseKb: KnowledgeBase = {
  id: 'kb-1',
  name: '产品手册',
  description: '售前与售后文档',
  folder_id: null,
  qa_prompt: null,
  embedding_model_id: embeddingModel.id,
  agent_model_id: textModel.id,
  vlm_model_id: null,
  status: 'ready',
  document_count: 1,
  chunk_count: 3,
  agent_count: 0,
  created_at: '2026-12-20T08:00:00.000Z',
  updated_at: '2026-12-21T09:30:00.000Z',
}
const indexedDoc: KbDocument = {
  id: 'doc-1',
  kb_id: baseKb.id,
  folder_id: null,
  name: '退款政策.md',
  file_id: 'file-1',
  size_bytes: 2048,
  source_type: 'upload',
  status: 'indexed',
  enabled: true,
  chunk_mode: 'auto',
  chunk_count: 3,
  created_at: '2026-12-21T08:00:00.000Z',
  updated_at: '2026-12-21T09:00:00.000Z',
}
const searchConfig: SearchConfig = {
  search_mode: 'mixed',
  using_rerank: false,
  limit: 5,
  similarity: 0.4,
}

function renderAt(initialEntry: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <ToastProvider>
          <Routes>
            <Route path="/knowledge/:id" element={<KnowledgeDetailPage />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  resetEndpointsMock()
  resetAuthDouble()
  vi.clearAllMocks()
  vi.mocked(modelsApi.listModels).mockResolvedValue({ items: [embeddingModel, textModel] })
  vi.mocked(modelsApi.listProviders).mockResolvedValue({ items: [provider] })
  vi.mocked(kbApi.get).mockResolvedValue(baseKb)
  vi.mocked(kbApi.listDocuments).mockResolvedValue({ items: [indexedDoc], next_cursor: null })
  vi.mocked(kbApi.listDocFolders).mockResolvedValue({ items: [] })
  vi.mocked(kbApi.listFolders).mockResolvedValue({ items: [] })
  vi.mocked(kbApi.listAgents).mockResolvedValue({ items: [] })
  vi.mocked(kbApi.getSearchConfig).mockResolvedValue(searchConfig)
  vi.mocked(kbApi.updateSearchConfig).mockResolvedValue({
    ...searchConfig,
    query_extension: true,
    query_extension_model_id: textModel.id,
    query_extension_prompt: '我是客服',
  })
  vi.mocked(kbApi.testHistory).mockResolvedValue({ items: [] })
  vi.mocked(kbApi.searchTest).mockResolvedValue({ duration_ms: 20, items: [] })
  vi.mocked(kbApi.listWebsites).mockResolvedValue({ items: [] })
})

afterEach(() => cleanup())

async function openTemplateDialog(user: ReturnType<typeof userEvent.setup>) {
  renderAt('/knowledge/kb-1')
  await screen.findByText('全部文件(1)')
  await user.click(screen.getByRole('button', { name: '新建/导入' }))
  await user.click(await screen.findByRole('menuitem', { name: '模版导入' }))
  return screen.findByRole('dialog')
}

async function openSyncDialog(user: ReturnType<typeof userEvent.setup>) {
  renderAt('/knowledge/kb-1')
  await screen.findByText('全部文件(1)')
  await user.click(screen.getByRole('button', { name: '新建/导入' }))
  await user.click(await screen.findByRole('menuitem', { name: '本地文件' }))
  await user.click(await screen.findByRole('button', { name: /网页链接/ }))
  await user.click(await screen.findByRole('button', { name: '确认' }))
  const dialog = await screen.findByRole('dialog')
  await user.type(within(dialog).getByLabelText('网站地址'), 'https://docs.example.com/guide')
  await user.type(within(dialog).getByLabelText('网页选择器'), '#content')
  await user.click(within(dialog).getByRole('button', { name: '开始同步' }))
  return screen.findByRole('dialog')
}

describe('B24 模板下载真实入口', () => {
  it('点击下载 XLSX 模板触发真实下载并显示成功态', async () => {
    const user = userEvent.setup()
    vi.mocked(kbApi.downloadQaTemplate).mockResolvedValue({
      blob: new Blob(['xlsx']),
      filename: '问答对导入模板.xlsx',
    })
    const createObjectUrl = vi.fn(() => 'blob:mock-template')
    const revokeObjectUrl = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectUrl, configurable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectUrl, configurable: true })
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined)

    const dialog = await openTemplateDialog(user)
    expect(within(dialog).queryByText(/暂未开放/)).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: /点击下载 XLSX 模板/ }))
    await waitFor(() => expect(kbApi.downloadQaTemplate).toHaveBeenCalledTimes(1))
    expect(
      await within(dialog).findByText(/模板已下载，请按表头「问题 \| 答案 \| 来源」填写后上传/),
    ).toBeInTheDocument()
    expect(createObjectUrl).toHaveBeenCalled()
    expect(clickSpy).toHaveBeenCalled()
    clickSpy.mockRestore()
  })

  it('下载失败显示失败原因并可重试', async () => {
    const user = userEvent.setup()
    vi.mocked(kbApi.downloadQaTemplate)
      .mockRejectedValueOnce(new Error('网络不可用'))
      .mockResolvedValueOnce({ blob: new Blob(['xlsx']), filename: null })
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => 'blob:mock-template'),
      configurable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true })
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined)

    const dialog = await openTemplateDialog(user)
    await user.click(within(dialog).getByRole('button', { name: /点击下载 XLSX 模板/ }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/模板下载失败/)
    await user.click(within(dialog).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(kbApi.downloadQaTemplate).toHaveBeenCalledTimes(2))
    expect(
      await within(dialog).findByText(/模板已下载，请按表头「问题 \| 答案 \| 来源」填写后上传/),
    ).toBeInTheDocument()
    clickSpy.mockRestore()
  })
})

describe('B24 网站抓取同步真实入口', () => {
  it('确认同步调用真实接口并按站点展示成功态', async () => {
    const user = userEvent.setup()
    vi.mocked(kbApi.syncWebsites).mockResolvedValue({
      items: [
        {
          url: 'https://docs.example.com/guide',
          normalized_url: 'https://docs.example.com/guide',
          status: 'synced',
          document_id: 'doc-web-1',
          content_hash: 'a'.repeat(64),
          title: '产品指南',
          message: null,
          error_code: null,
          retryable: false,
        },
      ],
    })
    const dialog = await openSyncDialog(user)
    expect(within(dialog).queryByText(/暂未开放/)).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '确认同步' }))
    await waitFor(() =>
      expect(kbApi.syncWebsites).toHaveBeenCalledWith('kb-1', {
        url: 'https://docs.example.com/guide',
        selector: '#content',
      }),
    )
    expect(await within(dialog).findByTestId('sync-result')).toHaveTextContent(
      '同步完成：已创建或更新网站文档，后台正在重新训练分块。',
    )
    expect(within(dialog).getByRole('button', { name: '完成' })).toBeInTheDocument()
  })

  it('内容未变化时提示已跳过重新训练；空正文展示空态', async () => {
    const user = userEvent.setup()
    vi.mocked(kbApi.syncWebsites).mockResolvedValueOnce({
      items: [
        {
          url: 'https://docs.example.com/guide',
          normalized_url: 'https://docs.example.com/guide',
          status: 'unchanged',
          document_id: 'doc-web-1',
          content_hash: 'b'.repeat(64),
          title: null,
          message: null,
          error_code: null,
          retryable: false,
        },
      ],
    })
    const dialog = await openSyncDialog(user)
    await user.click(within(dialog).getByRole('button', { name: '确认同步' }))
    expect(await within(dialog).findByTestId('sync-result')).toHaveTextContent(
      '网站内容与上次同步一致，已跳过重新训练。',
    )
    cleanup()

    vi.mocked(kbApi.syncWebsites).mockResolvedValueOnce({
      items: [
        {
          url: 'https://docs.example.com/guide',
          normalized_url: 'https://docs.example.com/guide',
          status: 'empty',
          document_id: null,
          content_hash: null,
          title: null,
          message: '网页选择器未匹配到正文内容',
          error_code: 'EMPTY_CONTENT',
          retryable: true,
        },
      ],
    })
    const secondDialog = await openSyncDialog(user)
    await user.click(within(secondDialog).getByRole('button', { name: '确认同步' }))
    expect(await within(secondDialog).findByText(/未抓取到可用正文内容/)).toHaveTextContent(
      '网页选择器未匹配到正文内容（EMPTY_CONTENT）',
    )
  })

  it('站点级失败显示错误码与可重试，点击重试再次调用并成功', async () => {
    const user = userEvent.setup()
    vi.mocked(kbApi.syncWebsites)
      .mockResolvedValueOnce({
        items: [
          {
            url: 'https://docs.example.com/guide',
            normalized_url: 'https://docs.example.com/guide',
            status: 'failed',
            document_id: null,
            content_hash: null,
            title: null,
            message: '抓取超时，请稍后重试',
            error_code: 'FETCH_TIMEOUT',
            retryable: true,
          },
        ],
      })
      .mockResolvedValueOnce({
        items: [
          {
            url: 'https://docs.example.com/guide',
            normalized_url: 'https://docs.example.com/guide',
            status: 'unchanged',
            document_id: 'doc-web-1',
            content_hash: 'c'.repeat(64),
            title: null,
            message: null,
            error_code: null,
            retryable: false,
          },
        ],
      })
    const dialog = await openSyncDialog(user)
    await user.click(within(dialog).getByRole('button', { name: '确认同步' }))
    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent(
      '站点 https://docs.example.com/guide 同步失败：抓取超时，请稍后重试（FETCH_TIMEOUT），可重试',
    )
    await user.click(within(dialog).getByRole('button', { name: '重试' }))
    await waitFor(() => expect(kbApi.syncWebsites).toHaveBeenCalledTimes(2))
    expect(await within(dialog).findByTestId('sync-result')).toHaveTextContent(
      '网站内容与上次同步一致，已跳过重新训练。',
    )
  })
})

describe('B24 问题优化配置与检索来源标注', () => {
  it('问题优化页签加载可用对话模型并保存绑定与提示词', async () => {
    const user = userEvent.setup()
    renderAt('/knowledge/kb-1?tab=search')
    await user.click(await screen.findByRole('button', { name: '搜索配置' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('tab', { name: '问题优化' }))
    expect(within(dialog).queryByText(/暂未开放/)).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('switch', { name: '使用问题优化' }))
    const select = await within(dialog).findByLabelText('AI 模型')
    expect(within(select).getByRole('option', { name: 'DeepSeek Chat' })).toBeInTheDocument()
    expect(within(select).queryByRole('option', { name: 'bge-large-zh' })).not.toBeInTheDocument()
    await user.selectOptions(select, 'model-chat-1')
    await user.type(within(dialog).getByLabelText('对话背景描述'), '我是客服')
    await user.click(within(dialog).getByRole('button', { name: '完成' }))
    await waitFor(() =>
      expect(kbApi.updateSearchConfig).toHaveBeenCalledWith('kb-1', {
        search_mode: 'mixed',
        using_rerank: false,
        limit: 5,
        similarity: 0.4,
        query_extension: true,
        query_extension_model_id: 'model-chat-1',
        query_extension_prompt: '我是客服',
      }),
    )
  })

  it('开启问题优化时默认选中首个可用对话模型，无可用模型时拦截保存并提示', async () => {
    const user = userEvent.setup()
    vi.mocked(modelsApi.listModels).mockResolvedValue({ items: [embeddingModel] })
    renderAt('/knowledge/kb-1?tab=search')
    await user.click(await screen.findByRole('button', { name: '搜索配置' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('tab', { name: '问题优化' }))
    await user.click(within(dialog).getByRole('switch', { name: '使用问题优化' }))
    expect(await within(dialog).findByText(/暂无可用文本理解模型/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '完成' }))
    expect(
      await within(dialog).findByText('开启问题优化需选择一个可用的文本理解模型'),
    ).toBeInTheDocument()
    expect(kbApi.updateSearchConfig).not.toHaveBeenCalled()
  })

  it('开启问题优化时默认选中首个可用对话模型', async () => {
    const user = userEvent.setup()
    vi.mocked(modelsApi.listModels).mockResolvedValue({
      items: [embeddingModel, textModel],
    })
    renderAt('/knowledge/kb-1?tab=search')
    await user.click(await screen.findByRole('button', { name: '搜索配置' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('tab', { name: '问题优化' }))
    await user.click(within(dialog).getByRole('switch', { name: '使用问题优化' }))
    expect(await within(dialog).findByLabelText('AI 模型')).toHaveValue('model-chat-1')
  })

  it('模型列表为空与加载失败时给出对应状态', async () => {
    const user = userEvent.setup()
    vi.mocked(modelsApi.listModels).mockResolvedValue({ items: [embeddingModel] })
    renderAt('/knowledge/kb-1?tab=search')
    await user.click(await screen.findByRole('button', { name: '搜索配置' }))
    let dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('tab', { name: '问题优化' }))
    await user.click(within(dialog).getByRole('switch', { name: '使用问题优化' }))
    expect(await within(dialog).findByText(/暂无可用文本理解模型/)).toBeInTheDocument()
    cleanup()

    vi.mocked(modelsApi.listModels).mockRejectedValue(new Error('boom'))
    renderAt('/knowledge/kb-1?tab=search')
    await user.click(await screen.findByRole('button', { name: '搜索配置' }))
    dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('tab', { name: '问题优化' }))
    await user.click(within(dialog).getByRole('switch', { name: '使用问题优化' }))
    expect(await within(dialog).findByText(/模型列表加载失败/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '重试' })).toBeInTheDocument()
  })

  it('检索测试标出问题优化改写来源', async () => {
    const user = userEvent.setup()
    vi.mocked(kbApi.searchTest).mockResolvedValue({
      duration_ms: 18,
      items: [],
      query_rewritten: true,
      effective_query: '它支持哪些退款方式',
      query_rewrite_error_code: null,
      query_rewrite_model_id: 'model-chat-1',
    })
    renderAt('/knowledge/kb-1?tab=search')
    const input = await screen.findByLabelText('测试内容')
    await user.type(input, '它支持哪些退款方式')
    await user.click(screen.getByRole('button', { name: '测试' }))
    const source = await screen.findByTestId('kb-rewrite-source')
    expect(source).toHaveTextContent('检索查询来源：问题优化已改写为「它支持哪些退款方式」')
    expect(screen.getByRole('columnheader', { name: '问题优化' })).toBeInTheDocument()
    expect(screen.getByText('已改写')).toBeInTheDocument()
  })

  it('问题优化失败回落原始问题并在界面标注错误码', async () => {
    const user = userEvent.setup()
    vi.mocked(kbApi.getSearchConfig).mockResolvedValue({
      ...searchConfig,
      query_extension: true,
      query_extension_model_id: 'model-chat-1',
    })
    vi.mocked(kbApi.searchTest).mockResolvedValue({
      duration_ms: 12,
      items: [],
      query_rewritten: false,
      effective_query: '原问题',
      query_rewrite_error_code: 'QUERY_REWRITE_TIMEOUT',
      query_rewrite_model_id: 'model-chat-1',
    })
    renderAt('/knowledge/kb-1?tab=search')
    const input = await screen.findByLabelText('测试内容')
    await user.type(input, '原问题')
    await user.click(screen.getByRole('button', { name: '测试' }))
    const source = await screen.findByTestId('kb-rewrite-source')
    expect(source).toHaveTextContent('问题优化失败：QUERY_REWRITE_TIMEOUT')
    expect(screen.getByText('失败回落')).toBeInTheDocument()
  })
})
