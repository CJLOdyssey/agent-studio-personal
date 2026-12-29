// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { ToastProvider } from '../../components/ui/toast'
import {
  filesApi,
  jobsApi,
  kbApi,
  modelsApi,
  type KbDocFolder,
  type KbDocument,
  type KBFolder,
  type KnowledgeBase,
  type Model,
  type Provider,
  type SearchConfig,
} from '../../api/endpoints'
import { KnowledgeListPage } from './knowledge_list_page'
import { KnowledgeDetailPage } from './knowledge_detail_page'
import { activeProvider } from '../../test/test_fixtures'
import { resetEndpointsMock } from '../../test/endpoints_double'
import { resetAuthDouble } from '../../test/auth_context_double'

vi.mock('../../api/endpoints', async () => {
  const { endpointsMock } = await import('../../test/endpoints_double')
  return endpointsMock
})

const listFolders = vi.mocked(kbApi.listFolders)
const createFolder = vi.mocked(kbApi.createFolder)
const listKb = vi.mocked(kbApi.list)
const createKb = vi.mocked(kbApi.create)
const getKb = vi.mocked(kbApi.get)
const removeKb = vi.mocked(kbApi.remove)
const updateKb = vi.mocked(kbApi.update)
const reindexKb = vi.mocked(kbApi.reindex)
const listDocuments = vi.mocked(kbApi.listDocuments)
const updateDocument = vi.mocked(kbApi.updateDocument)
const deleteDocument = vi.mocked(kbApi.deleteDocument)
const listDocFolders = vi.mocked(kbApi.listDocFolders)
const getSearchConfig = vi.mocked(kbApi.getSearchConfig)
const updateSearchConfig = vi.mocked(kbApi.updateSearchConfig)
const listTestHistory = vi.mocked(kbApi.testHistory)
const searchTest = vi.mocked(kbApi.searchTest)
const listModels = vi.mocked(modelsApi.listModels)
const listProviders = vi.mocked(modelsApi.listProviders)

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
const alternativeEmbeddingModel: Model = {
  ...embeddingModel,
  id: 'model-embed-2',
  name: 'text-embedding-3-large',
  model_key: 'text-embedding-3-large',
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
  agent_count: 2,
  created_at: '2026-12-20T08:00:00.000Z',
  updated_at: '2026-12-21T09:30:00.000Z',
}

const productFolder: KBFolder = {
  id: 'folder-1',
  name: '产品资料',
  description: '产品与方案资料',
  kb_count: 1,
  created_at: '2026-12-21T08:00:00.000Z',
}

const docFolder: KbDocFolder = {
  id: 'df-1',
  name: '合同',
  doc_count: 0,
  created_at: '2026-12-21T08:00:00.000Z',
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

const failedDoc: KbDocument = {
  ...indexedDoc,
  id: 'doc-2',
  name: '损坏文档.pdf',
  status: 'failed',
  error_message: '解析失败：文件内容损坏',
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
            <Route path="/knowledge" element={<KnowledgeListPage />} />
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
  listModels.mockResolvedValue({ items: [embeddingModel, alternativeEmbeddingModel, textModel] })
  listProviders.mockResolvedValue({ items: [provider] })
  listFolders.mockResolvedValue({ items: [] })
  createFolder.mockResolvedValue(productFolder)
  listKb.mockResolvedValue({ items: [baseKb], next_cursor: null })
  createKb.mockResolvedValue(baseKb)
  getKb.mockResolvedValue(baseKb)
  removeKb.mockResolvedValue(undefined)
  updateKb.mockResolvedValue(baseKb)
  reindexKb.mockResolvedValue(baseKb)
  listDocuments.mockResolvedValue({ items: [indexedDoc], next_cursor: null })
  updateDocument.mockResolvedValue(indexedDoc)
  deleteDocument.mockResolvedValue(undefined)
  listDocFolders.mockResolvedValue({ items: [] })
  getSearchConfig.mockResolvedValue(searchConfig)
  updateSearchConfig.mockResolvedValue({ ...searchConfig, search_mode: 'embedding' })
  listTestHistory.mockResolvedValue({ items: [] })
  searchTest.mockResolvedValue({ duration_ms: 42, items: [] })
})

afterEach(() => cleanup())

describe('KnowledgeListPage', () => {
  it('shows knowledge cards and folders, and filters via search', async () => {
    listFolders.mockResolvedValue({ items: [productFolder] })
    const user = userEvent.setup()
    renderAt('/knowledge')
    expect(await screen.findByText('产品手册')).toBeInTheDocument()
    expect(screen.getByText('产品资料')).toBeInTheDocument()
    expect(screen.getByText('1 份资料')).toBeInTheDocument()
    const search = screen.getByLabelText('搜索知识库')
    await user.type(search, '不存在')
    expect(screen.getByText('没有找到匹配的知识库')).toBeInTheDocument()
  })

  it('shows empty and error states with retry', async () => {
    listKb.mockResolvedValueOnce({ items: [], next_cursor: null })
    renderAt('/knowledge')
    expect(await screen.findByText('还没有知识库')).toBeInTheDocument()
    cleanup()
    listKb.mockRejectedValueOnce(new Error('网络不可用'))
    renderAt('/knowledge')
    expect(await screen.findByText('知识库加载失败')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重新加载' })).toBeInTheDocument()
  })

  it('supports batch selection, move and delete confirmation flows', async () => {
    const user = userEvent.setup()
    renderAt('/knowledge')
    await screen.findByText('产品手册')
    await user.click(screen.getByRole('button', { name: '批量管理' }))
    await user.click(screen.getByRole('checkbox', { name: '选择知识库 产品手册' }))
    expect(screen.getByRole('checkbox', { name: '选择知识库 产品手册' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    await user.click(screen.getByRole('button', { name: /批量删除/ }))
    expect(await screen.findByText(/确定要删除选中的 1 个知识库/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '删除' }))
    await waitFor(() => expect(removeKb).toHaveBeenCalledWith('kb-1'))
  })

  it('requires typing the knowledge base name before deleting', async () => {
    const user = userEvent.setup()
    renderAt('/knowledge')
    await screen.findByText('产品手册')
    await user.click(screen.getByRole('button', { name: '更多操作 产品手册' }))
    await user.click(screen.getByRole('menuitem', { name: /删除/ }))
    const delBtn = await screen.findByRole('button', { name: '删除' })
    expect(delBtn).toBeDisabled()
    await user.type(screen.getByLabelText('确认删除的知识库名称'), '产品手册')
    expect(delBtn).toBeEnabled()
    await user.click(delBtn)
    await waitFor(() => expect(removeKb).toHaveBeenCalledWith('kb-1'))
  })

  it('opens create dialog from query and validates embedding model', async () => {
    const user = userEvent.setup()
    renderAt('/knowledge?create=1')
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('创建通用知识库')).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('知识库名称'), '测试库')
    await user.click(within(dialog).getByRole('button', { name: '创建' }))
    expect(within(dialog).getByText('请选择索引模型')).toBeInTheDocument()
    const pickers = within(dialog).getAllByRole('button', { name: /未配置/ })
    await user.click(pickers[0]!)
    await user.click(await within(dialog).findByRole('button', { name: /bge-large-zh/ }))
    await user.click(within(dialog).getByRole('button', { name: '创建' }))
    await waitFor(() =>
      expect(createKb).toHaveBeenCalledWith(
        expect.objectContaining({ name: '测试库', embedding_model_id: 'model-embed-1' }),
      ),
    )
  })

  it('creates a folder from the new menu', async () => {
    const user = userEvent.setup()
    renderAt('/knowledge')
    await screen.findByText('产品手册')
    await user.click(screen.getByRole('button', { name: '新建' }))
    await user.click(screen.getByRole('menuitem', { name: /新建文件夹/ }))
    await user.type(await screen.findByLabelText('文件夹名称'), '新目录')
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() =>
      expect(createFolder).toHaveBeenCalledWith({ name: '新目录', description: null }),
    )
  })
})

describe('KnowledgeDetailPage', () => {
  it('renders info aside and dataset rows with loading/error states', async () => {
    renderAt('/knowledge/kb-1')
    expect(await screen.findByText('全部文件(1)')).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: '知识库信息' })).toBeInTheDocument()
    expect(screen.getByText('退款政策.md')).toBeInTheDocument()
    expect(screen.getByText('已就绪')).toBeInTheDocument()
    expect(screen.getByText('bge-large-zh')).toBeInTheDocument()
  })

  it('shows error and permission states for missing knowledge base', async () => {
    getKb.mockRejectedValueOnce(new Error('知识库不存在或无权访问'))
    renderAt('/knowledge/kb-404')
    expect(await screen.findByText('知识库不存在或无权访问')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '返回知识库' })).toBeInTheDocument()
  })

  it('toggles document enabled state and opens training error list', async () => {
    listDocuments.mockResolvedValue({ items: [indexedDoc, failedDoc], next_cursor: null })
    const user = userEvent.setup()
    renderAt('/knowledge/kb-1')
    await screen.findByText('损坏文档.pdf')
    expect(screen.getByRole('button', { name: '训练异常（1）' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '排队情况（0）' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '训练异常（1）' }))
    expect(await screen.findByText('解析失败：文件内容损坏')).toBeInTheDocument()
    cleanup()
    listDocuments.mockResolvedValue({ items: [indexedDoc], next_cursor: null })
    renderAt('/knowledge/kb-1')
    await screen.findByText('退款政策.md')
    await user.click(screen.getByRole('switch', { name: '禁用 退款政策.md' }))
    await waitFor(() => expect(updateDocument).toHaveBeenCalledWith('doc-1', { enabled: false }))
  })

  it('shows folder rows and document folders list', async () => {
    listDocFolders.mockResolvedValue({ items: [docFolder] })
    renderAt('/knowledge/kb-1')
    expect(await screen.findByText('合同')).toBeInTheDocument()
    expect(screen.getByText('全部文件(2)')).toBeInTheDocument()
  })

  it('renders search tab and runs a search test', async () => {
    searchTest.mockResolvedValue({
      duration_ms: 42,
      items: [
        {
          chunk_id: 'c1',
          doc_id: 'doc-1',
          doc_name: '退款政策.md',
          seq: 0,
          score: 0.9,
          content: '退款申请需在 7 天内提交',
        },
      ],
    })
    const user = userEvent.setup()
    renderAt('/knowledge/kb-1?tab=search')
    expect(await screen.findByText('输入测试内容')).toBeInTheDocument()
    await user.type(screen.getByLabelText('测试内容'), '怎么退款')
    await user.click(screen.getByRole('button', { name: /测试$/ }))
    expect(await screen.findByText('退款申请需在 7 天内提交')).toBeInTheDocument()
    expect(screen.getByText('相关度 0.9000')).toBeInTheDocument()
    await waitFor(() => expect(searchTest).toHaveBeenCalledWith('kb-1', '怎么退款'))
  })

  it('shows mobile config tab and moves the info card into it', async () => {
    const previous = window.matchMedia
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === '(max-width: 440px)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
    try {
      const user = userEvent.setup()
      renderAt('/knowledge/kb-1')
      await screen.findByText('全部文件(1)')
      expect(screen.queryByRole('complementary', { name: '知识库信息' })).not.toBeInTheDocument()
      const tabs = screen.getByRole('tablist', { name: '知识库页签' })
      await user.click(within(tabs).getByRole('tab', { name: '配置' }))
      expect(await screen.findByRole('complementary', { name: '知识库信息' })).toBeInTheDocument()
      expect(screen.getByText('bge-large-zh')).toBeInTheDocument()
    } finally {
      window.matchMedia = previous
    }
  })

  it('opens search config modal and saves allowed fields', async () => {
    const user = userEvent.setup()
    renderAt('/knowledge/kb-1?tab=search')
    await user.click(await screen.findByRole('button', { name: '搜索配置' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('tab', { name: '搜索过滤' }))
    await user.click(within(dialog).getByRole('button', { name: '完成' }))
    await waitFor(() =>
      expect(updateSearchConfig).toHaveBeenCalledWith('kb-1', {
        search_mode: 'mixed',
        using_rerank: false,
        limit: 5,
        similarity: 0.4,
        query_extension: false,
        query_extension_model_id: null,
        query_extension_prompt: null,
      }),
    )
  })

  it('confirms embedding model switch before reindex', async () => {
    const user = userEvent.setup()
    renderAt('/knowledge/kb-1')
    await screen.findByText('全部文件(1)')
    await user.click(screen.getByRole('button', { name: 'bge-large-zh' }))
    await user.click(await screen.findByRole('button', { name: /text-embedding-3-large/ }))
    expect(await screen.findByText('确认为知识库切换索引？')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() =>
      expect(reindexKb).toHaveBeenCalledWith('kb-1', {
        embedding_model_id: 'model-embed-2',
        confirm: true,
      }),
    )
  })

  it('renames and deletes documents from the row menu', async () => {
    const user = userEvent.setup()
    renderAt('/knowledge/kb-1')
    await screen.findByText('退款政策.md')
    await user.click(screen.getByRole('button', { name: '更多操作 退款政策.md' }))
    await user.click(screen.getByRole('menuitem', { name: /重命名/ }))
    const input = await screen.findByLabelText('名称')
    await user.clear(input)
    await user.type(input, '新退款政策.md')
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(updateDocument).toHaveBeenCalledWith('doc-1', { name: '新退款政策.md' }),
    )
  })
})

describe('Knowledge base image dataset & export flows', () => {
  it('opens export dialog from list card menu and reflects real progress then download', async () => {
    const user = userEvent.setup()
    vi.mocked(kbApi.exportKnowledgeBase).mockResolvedValue({
      id: 'job-exp-1',
      type: 'kb_export',
      status: 'queued',
      progress: 0,
    })
    let polls = 0
    vi.mocked(jobsApi.get).mockImplementation(async () => {
      polls += 1
      if (polls === 1) {
        return { id: 'job-exp-1', type: 'kb_export', status: 'running', progress: 42 }
      }
      return {
        id: 'job-exp-1',
        type: 'kb_export',
        status: 'succeeded',
        progress: 100,
        result: {
          download_url: 'https://files.example/exp.xlsx',
          file_name: '产品手册-导出.xlsx',
          doc_count: 1,
          chunk_count: 3,
          expired: false,
        },
      }
    })
    renderAt('/knowledge')
    await screen.findByText('产品手册')
    await user.click(screen.getByRole('button', { name: '更多操作 产品手册' }))
    await user.click(screen.getByRole('menuitem', { name: /导出/ }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '开始导出' }))
    await waitFor(() =>
      expect(kbApi.exportKnowledgeBase).toHaveBeenCalledWith(
        'kb-1',
        { contents: ['chunks', 'original'] },
        'idem-key',
      ),
    )
    expect(await screen.findByText(/导出生成中… 42%/)).toBeInTheDocument()
    const link = await screen.findByRole('link', { name: /下载文件/ }, { timeout: 6000 })
    expect(link).toHaveAttribute('href', 'https://files.example/exp.xlsx')
  }, 12_000)

  it('shows export failure with reason and retries with a fresh request', async () => {
    const user = userEvent.setup()
    vi.mocked(kbApi.exportKnowledgeBase).mockResolvedValue({
      id: 'job-exp-2',
      type: 'kb_export',
      status: 'queued',
      progress: 0,
    })
    vi.mocked(jobsApi.get).mockResolvedValue({
      id: 'job-exp-2',
      type: 'kb_export',
      status: 'failed',
      progress: 30,
      error_code: 'KB_EXPORT_INVALID_PAYLOAD',
      error_message: '导出失败：知识库内容暂时不可读',
    })
    renderAt('/knowledge')
    await screen.findByText('产品手册')
    await user.click(screen.getByRole('button', { name: '更多操作 产品手册' }))
    await user.click(screen.getByRole('menuitem', { name: /导出/ }))
    await user.click(await screen.findByRole('button', { name: '开始导出' }))
    expect(await screen.findByText('导出失败：知识库内容暂时不可读')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(kbApi.exportKnowledgeBase).toHaveBeenCalledTimes(2))
  }, 12_000)

  it('opens export dialog from detail header', async () => {
    const user = userEvent.setup()
    renderAt('/knowledge/kb-1')
    await screen.findByText('退款政策.md')
    await user.click(screen.getByRole('button', { name: '导出' }))
    expect(await screen.findByText('导出知识库')).toBeInTheDocument()
    expect(screen.getByText(/分块数据/)).toBeInTheDocument()
  })

  it('uploads images, shows parsing then failure and supports retry', async () => {
    const user = userEvent.setup()
    const png = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      '门店陈列.png',
      { type: 'image/png' },
    )
    vi.mocked(filesApi.uploadKbDocument).mockResolvedValue({
      id: 'file-img-1',
      purpose: 'kb_document',
      name: '门店陈列.png',
      mime: 'image/png',
      size: png.size,
    })
    const imageDoc: KbDocument = {
      ...indexedDoc,
      id: 'doc-img-1',
      name: '门店陈列.png',
      file_id: 'file-img-1',
      status: 'pending',
      progress: 0,
      error_code: null,
      error_message: null,
    }
    vi.mocked(kbApi.createImageDataset).mockResolvedValue({ items: [imageDoc] })
    vi.mocked(kbApi.getDocument)
      .mockResolvedValueOnce({ ...imageDoc, status: 'processing', progress: 35 })
      .mockResolvedValue({
        ...imageDoc,
        status: 'failed',
        error_code: 'VLM_FAILED',
        error_message: '图片理解失败，请稍后重试',
      })
    vi.mocked(kbApi.retryDocument).mockResolvedValue({
      ...imageDoc,
      status: 'processing',
      progress: 0,
    })
    renderAt('/knowledge/kb-1')
    await screen.findByText('退款政策.md')
    await user.click(screen.getByRole('button', { name: '新建/导入' }))
    await user.click(await screen.findByRole('menuitem', { name: /图片数据集/ }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(screen.getByText(/当前知识库尚未配置图片理解模型/)).toBeInTheDocument()
    await user.upload(screen.getByLabelText('选择图片文件'), png)
    await user.click(screen.getByRole('button', { name: '开始导入' }))
    await waitFor(() => expect(filesApi.uploadKbDocument).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(kbApi.createImageDataset).toHaveBeenCalledWith(
        'kb-1',
        { file_ids: ['file-img-1'] },
        'idem-key',
      ),
    )
    expect(await screen.findByText(/解析中 35%/, undefined, { timeout: 6000 })).toBeInTheDocument()
    expect(
      await screen.findByText('图片理解失败，请稍后重试', undefined, { timeout: 8000 }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重试' }))
    await waitFor(() => expect(kbApi.retryDocument).toHaveBeenCalledWith('doc-img-1'))
  }, 20_000)
})
