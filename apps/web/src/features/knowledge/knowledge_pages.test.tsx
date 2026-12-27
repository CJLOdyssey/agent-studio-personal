// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { ApiError } from '../../auth_store'
import { ToastProvider } from '../../components/ui/toast'
import {
  filesApi,
  jobsApi,
  kbApi,
  modelsApi,
  type KbJob,
  type KbChunk,
  type KbDocument,
  type KBFolder,
  type SearchConfig,
  type KnowledgeBase,
  type Model,
  type Provider,
} from '../../api/endpoints'
import { KnowledgeListPage } from './knowledge_list_page'
import { KnowledgeDetailPage } from './knowledge_detail_page'
import { UploadDocumentsModal } from './upload_documents_modal'
import { KB_CREATE_DRAFT_KEY } from './knowledge_utils'
import { activeProvider } from '../../test/test_fixtures'

vi.mock('../../api/endpoints', () => ({
  filesApi: { uploadKbDocument: vi.fn() },
  kbApi: {
    listFolders: vi.fn(),
    updateFolder: vi.fn(),
    deleteFolder: vi.fn(),
    list: vi.fn(),
    create: vi.fn(),
    get: vi.fn(),
    remove: vi.fn(),
    reindex: vi.fn(),
    getSearchConfig: vi.fn(),
    updateSearchConfig: vi.fn(),
    searchTest: vi.fn(),
    listDocuments: vi.fn(),
    createDocument: vi.fn(),
    getDocument: vi.fn(),
    retryDocument: vi.fn(),
    documentErrorReport: vi.fn(),
    updateDocument: vi.fn(),
    deleteDocument: vi.fn(),
    listChunks: vi.fn(),
    insertChunk: vi.fn(),
    updateChunk: vi.fn(),
    deleteChunk: vi.fn(),
    update: vi.fn(),
    testHistory: vi.fn(),
    listAgents: vi.fn(),
  },
  jobsApi: { get: vi.fn() },
  modelsApi: { listModels: vi.fn(), listProviders: vi.fn() },
}))

const listFolders = vi.mocked(kbApi.listFolders)
const updateFolder = vi.mocked(kbApi.updateFolder)
const deleteFolder = vi.mocked(kbApi.deleteFolder)
const listKb = vi.mocked(kbApi.list)
const createKb = vi.mocked(kbApi.create)
const getKb = vi.mocked(kbApi.get)
const removeKb = vi.mocked(kbApi.remove)
const updateKb = vi.mocked(kbApi.update)
const reindexKb = vi.mocked(kbApi.reindex)
const listDocuments = vi.mocked(kbApi.listDocuments)
const getSearchConfig = vi.mocked(kbApi.getSearchConfig)
const updateSearchConfig = vi.mocked(kbApi.updateSearchConfig)
const updateDocument = vi.mocked(kbApi.updateDocument)
const createDocument = vi.mocked(kbApi.createDocument)
const listModels = vi.mocked(modelsApi.listModels)
const listProviders = vi.mocked(modelsApi.listProviders)
const listTestHistory = vi.mocked(kbApi.testHistory)
const listAgents = vi.mocked(kbApi.listAgents)
const listChunks = vi.mocked(kbApi.listChunks)
const updateChunk = vi.mocked(kbApi.updateChunk)
const insertChunk = vi.mocked(kbApi.insertChunk)
const getJob = vi.mocked(jobsApi.get)
const uploadKbDocument = vi.mocked(filesApi.uploadKbDocument)

const provider: Provider = activeProvider
const qwenProvider: Provider = {
  ...activeProvider,
  id: 'provider-qwen',
  name: '通义千问',
  vendor_option: 'qwen',
}

const embeddingModel: Model = {
  id: 'model-embed-1',
  provider_id: provider.id,
  name: 'bge-large-zh',
  model_key: 'bge-large-zh',
  type: 'embedding',
  embedding_dim: 1024,
  capabilities: {},
  status: 'enabled',
}

const alternativeEmbeddingModel: Model = {
  ...embeddingModel,
  id: 'model-embed-2',
  name: 'text-embedding-3-small',
  model_key: 'text-embedding-3-small',
}

const visionModel: Model = {
  id: 'model-chat-vision',
  provider_id: provider.id,
  name: 'DeepSeek Vision',
  model_key: 'deepseek-vision',
  type: 'chat',
  capabilities: { supports_vision: true },
  status: 'enabled',
}

const textOnlyModel: Model = {
  id: 'model-chat-text',
  provider_id: qwenProvider.id,
  name: 'Qwen Max',
  model_key: 'qwen-max',
  type: 'chat',
  capabilities: { supports_vision: false },
  status: 'enabled',
}

const rerankModel: Model = {
  id: 'model-rerank-1',
  provider_id: provider.id,
  name: 'bge-reranker-v2',
  model_key: 'bge-reranker-v2',
  type: 'rerank',
  capabilities: {},
  status: 'enabled',
}

const defaultSearchConfig: SearchConfig = {
  search_mode: 'mixed',
  embedding_weight: 0.5,
  using_rerank: false,
  rerank_model_id: null,
  rerank_candidate_num: 30,
  rerank_weight: 0.5,
  limit: 5000,
  similarity: 0,
  query_extension: false,
  query_extension_model_id: null,
  query_extension_prompt: null,
  updated_at: '2026-12-21T09:00:00.000Z',
}

const baseKb: KnowledgeBase = {
  id: 'kb-1',
  name: '产品手册',
  description: '售前与售后文档',
  folder_id: null,
  embedding_model_id: embeddingModel.id,
  agent_model_id: visionModel.id,
  vlm_model_id: null,
  status: 'ready',
  reindex_job_id: null,
  reindex_from_model_id: null,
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
  kb_count: 2,
  created_at: '2026-12-21T08:00:00.000Z',
}

const customerFolder: KBFolder = {
  id: 'folder-2',
  name: '客户案例',
  description: null,
  kb_count: 0,
  created_at: '2026-12-21T08:10:00.000Z',
}

const indexedDoc: KbDocument = {
  id: 'doc-1',
  kb_id: baseKb.id,
  name: '退款政策.md',
  file_id: 'file-1',
  size_bytes: 2048,
  source_type: 'upload',
  status: 'indexed',
  progress: 100,
  enabled: true,
  chunk_mode: 'auto',
  chunk_count: 3,
  char_count: 1200,
  created_at: '2026-12-21T08:00:00.000Z',
  updated_at: '2026-12-21T09:00:00.000Z',
}

const sampleChunk: KbChunk = {
  id: 'chunk-1',
  document_id: 'doc-1',
  seq: 1,
  content: '退款申请需在签收后 7 天内提交。',
  token_count: 18,
  enabled: true,
  embedding_model_id: 'model-embed-1',
  embedding_dim: 1024,
  metadata: {},
  created_at: '2026-12-21T08:05:00.000Z',
  updated_at: '2026-12-21T08:05:00.000Z',
}

const failedJob: KbJob = {
  id: 'job-1',
  type: 'kb_reindex',
  status: 'failed',
  error_code: 'EMBEDDING_FAILED',
  error_message: 'Embedding API 401',
}

function renderAt(initialEntry: string, extraRoutes?: React.ReactNode) {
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
            <Route path="/models" element={<LocationProbe />} />
            {extraRoutes}
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location-probe">{`${location.pathname}${location.search}`}</div>
}

beforeEach(() => {
  window.sessionStorage.clear()
  vi.clearAllMocks()
  listModels.mockResolvedValue({ items: [embeddingModel, rerankModel, visionModel, textOnlyModel] })
  listProviders.mockResolvedValue({ items: [provider, qwenProvider] })
  listFolders.mockResolvedValue({ items: [] })
  listKb.mockResolvedValue({ items: [baseKb], next_cursor: null })
  getKb.mockImplementation(async (id: string) => ({
    ...baseKb,
    id,
    name: id === 'kb-2' ? '客户手册' : baseKb.name,
    folder_id: id === 'kb-2' ? customerFolder.id : null,
  }))
  listDocuments.mockResolvedValue({ items: [indexedDoc], next_cursor: null })
  getSearchConfig.mockResolvedValue(defaultSearchConfig)
  listTestHistory.mockResolvedValue({ items: [] })
  listAgents.mockResolvedValue({ items: [] })
  listChunks.mockResolvedValue({ items: [sampleChunk], next_cursor: null })
})

afterEach(() => {
  cleanup()
})

describe('KnowledgeListPage', () => {
  it('rejects empty name and duplicate name, and filters vision models by capability', async () => {
    const user = userEvent.setup()
    renderAt('/knowledge')
    await screen.findByText('产品手册')
    expect(screen.getByText('应用 2')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /新建知识库/ }))
    const dialog = await screen.findByRole('dialog', { name: '创建知识库' })

    const agentSelect = within(dialog).getByLabelText('文本理解模型')
    await waitFor(() =>
      expect(
        within(agentSelect).getByRole('option', { name: 'DeepSeek Vision' }),
      ).toBeInTheDocument(),
    )
    expect(within(agentSelect).getByRole('option', { name: 'Qwen Max' })).toBeInTheDocument()

    const vlmSelect = within(dialog).getByLabelText('图片理解模型')
    expect(within(vlmSelect).getByRole('option', { name: 'DeepSeek Vision' })).toBeInTheDocument()
    expect(within(vlmSelect).queryByRole('option', { name: 'Qwen Max' })).not.toBeInTheDocument()

    // 守卫：三个模型选择器默认都是空值，收起态由样式置透明不显示文案，空选项文案只在下拉展开后可见
    const embeddingSelect = within(dialog).getByLabelText('索引模型')
    expect(embeddingSelect).toHaveValue('')
    expect(embeddingSelect).toHaveClass(/createModelSelectEmpty/)
    expect(
      within(embeddingSelect).getByRole('option', { name: '请选择嵌入模型' }),
    ).toBeInTheDocument()
    expect(agentSelect).toHaveValue('')
    expect(agentSelect).toHaveClass(/createModelSelectEmpty/)
    expect(within(agentSelect).getByRole('option', { name: '不设置' })).toBeInTheDocument()
    expect(vlmSelect).toHaveValue('')
    expect(vlmSelect).toHaveClass(/createModelSelectEmpty/)
    expect(within(vlmSelect).getByRole('option', { name: '不设置' })).toBeInTheDocument()
    await user.selectOptions(agentSelect, 'DeepSeek Vision')
    expect(agentSelect).not.toHaveClass(/createModelSelectEmpty/)

    // 守卫：有可用模型时，收起态与下拉里都不出现「暂无…」提示
    expect(within(dialog).queryByText('暂无可用嵌入模型')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('暂无支持图片理解的对话模型')).not.toBeInTheDocument()

    // 守卫：底部只保留合规提示，角色映射说明段已移除
    expect(
      within(dialog).queryByText(/索引模型使用嵌入模型；文本理解模型使用对话模型/),
    ).not.toBeInTheDocument()
    expect(within(dialog).getByText(/请确保您的内容严格遵守相关法律法规/)).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '创建' }))
    expect(await within(dialog).findByText('请输入知识库名称')).toBeInTheDocument()
    expect(createKb).not.toHaveBeenCalled()

    await user.type(within(dialog).getByLabelText('头像 & 名称'), '产品手册')
    await user.selectOptions(within(dialog).getByLabelText('索引模型'), embeddingModel.id)
    createKb.mockRejectedValueOnce(
      new ApiError(409, 'CONFLICT', '知识库名称已存在', undefined, [
        { field: 'name', reason: 'duplicate' },
      ]),
    )
    await user.click(within(dialog).getByRole('button', { name: '创建' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      '知识库名称已存在，请更换后重试',
    )
  })

  it('navigates folders, renames and deletes them, and no longer offers folder creation', async () => {
    const updatedFolder = { ...productFolder, name: '产品资料库' }
    listFolders
      .mockResolvedValueOnce({ items: [productFolder] })
      .mockResolvedValue({ items: [updatedFolder] })
    updateFolder.mockResolvedValueOnce(updatedFolder)
    deleteFolder.mockResolvedValueOnce(undefined)
    const user = userEvent.setup()
    renderAt('/knowledge')
    await screen.findByText('产品手册')
    await screen.findByRole('button', { name: '打开文件夹 产品资料' })

    listKb.mockClear()
    await user.click(screen.getByRole('button', { name: '打开文件夹 产品资料' }))
    await waitFor(() =>
      expect(listKb).toHaveBeenCalledWith(expect.objectContaining({ folder_id: productFolder.id })),
    )
    expect(await screen.findByRole('complementary', { name: '文件夹信息' })).toHaveTextContent(
      '产品与方案资料',
    )

    await user.click(screen.getByRole('button', { name: '编辑信息' }))
    const editDialog = await screen.findByRole('dialog', { name: '编辑文件夹' })
    expect(within(editDialog).getByLabelText('取个名字')).toHaveValue('产品资料')
    await user.clear(within(editDialog).getByLabelText('取个名字'))
    await user.type(within(editDialog).getByLabelText('取个名字'), '产品资料库')
    await user.click(within(editDialog).getByRole('button', { name: '确认' }))
    await waitFor(() =>
      expect(updateFolder).toHaveBeenCalledWith(productFolder.id, {
        name: '产品资料库',
        description: '产品与方案资料',
      }),
    )
    expect(await screen.findByText('文件夹「产品资料库」已更新')).toBeInTheDocument()

    // 守卫：分裂下拉按钮与新建文件夹入口已移除
    expect(screen.queryByRole('button', { name: '新建与导入选项' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /新建文件夹/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '创建文件夹' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '删除文件夹' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '删除文件夹？' })
    expect(confirmDialog).toHaveTextContent('其中的 2 个知识库会移回根目录')
    await user.click(within(confirmDialog).getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(deleteFolder).toHaveBeenCalledWith(productFolder.id))
    expect(await screen.findByRole('heading', { name: '我的知识库' })).toBeInTheDocument()
    await waitFor(() =>
      expect(listKb).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ folder_id: 'folder-1' }),
      ),
    )
  })

  it('sorts and batch deletes knowledge bases from the prototype toolbar', async () => {
    const user = userEvent.setup()
    renderAt('/knowledge')
    await screen.findByText('产品手册')
    expect(screen.getByText('应用 2')).toBeInTheDocument()

    listKb.mockClear()
    await user.click(screen.getByRole('button', { name: /排序/ }))
    await user.click(await screen.findByRole('menuitemradio', { name: '最早创建' }))
    await waitFor(() =>
      expect(listKb).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'created_at:asc' })),
    )

    await user.click(screen.getByRole('button', { name: '批量管理' }))
    const bar = await screen.findByRole('region', { name: '批量管理操作栏' })
    expect(within(bar).getByText('批量删除')).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: '选择知识库 产品手册' }))
    expect(within(bar).getByText(/已选/)).toHaveTextContent('已选 1 项')
    expect(within(bar).getByText('批量删除')).toBeEnabled()

    await user.click(within(bar).getByText('批量删除'))
    const confirmDialog = await screen.findByRole('dialog', { name: '删除 1 个知识库' })
    const confirmButton = within(confirmDialog).getByRole('button', { name: '确认删除' })
    expect(confirmButton).toBeDisabled()
    await user.type(within(confirmDialog).getByLabelText('输入删除确认批量删除'), '删除')
    expect(confirmButton).toBeEnabled()
    await user.click(confirmButton)
    await waitFor(() => expect(removeKb).toHaveBeenCalledWith('kb-1'))
    expect(await screen.findByText('知识库「产品手册」已删除')).toBeInTheDocument()
  })

  it('edits knowledge base info from the card menu', async () => {
    updateKb.mockResolvedValueOnce({ ...baseKb, name: '产品手册库' })
    const user = userEvent.setup()
    renderAt('/knowledge')
    await screen.findByText('产品手册')

    await user.click(screen.getByRole('button', { name: '更多操作 产品手册' }))
    await user.click(await screen.findByRole('menuitem', { name: '编辑信息' }))
    const dialog = await screen.findByRole('dialog', { name: '编辑信息' })
    expect(within(dialog).getByLabelText('头像 & 名称')).toHaveValue('产品手册')
    await user.clear(within(dialog).getByLabelText('头像 & 名称'))
    await user.type(within(dialog).getByLabelText('头像 & 名称'), '产品手册库')
    await user.click(within(dialog).getByRole('button', { name: '确认' }))
    await waitFor(() =>
      expect(updateKb).toHaveBeenCalledWith('kb-1', {
        name: '产品手册库',
        description: '售前与售后文档',
      }),
    )
    expect(await screen.findByText('知识库信息已更新')).toBeInTheDocument()
  })

  it('creates a knowledge base inside the folder being viewed', async () => {
    listFolders.mockResolvedValue({ items: [productFolder, customerFolder] })
    const created = { ...baseKb, id: 'kb-folder', name: '客户手册', folder_id: productFolder.id }
    createKb.mockResolvedValueOnce({
      id: created.id,
      name: created.name,
      status: 'ready',
      embedding_model_id: embeddingModel.id,
      document_count: 0,
      created_at: created.created_at,
      updated_at: created.updated_at,
    })
    const user = userEvent.setup()
    renderAt('/knowledge')
    await screen.findByRole('button', { name: '打开文件夹 产品资料' })
    await user.click(screen.getByRole('button', { name: '打开文件夹 产品资料' }))
    await screen.findByRole('complementary', { name: '文件夹信息' })

    await user.click(screen.getAllByRole('button', { name: /新建知识库/ })[0]!)
    const dialog = await screen.findByRole('dialog', { name: '创建知识库' })
    await user.type(within(dialog).getByLabelText('头像 & 名称'), '客户手册')
    await user.selectOptions(within(dialog).getByLabelText('索引模型'), embeddingModel.id)
    await user.click(within(dialog).getByRole('button', { name: '创建' }))
    await waitFor(() =>
      expect(createKb).toHaveBeenCalledWith(
        expect.objectContaining({
          name: '客户手册',
          embedding_model_id: embeddingModel.id,
          folder_id: productFolder.id,
        }),
      ),
    )
  })

  it('guides to model service without embedding models and restores draft on return', async () => {
    listModels.mockResolvedValue({ items: [visionModel, textOnlyModel] })
    listFolders.mockResolvedValue({ items: [productFolder] })
    listKb.mockResolvedValue({ items: [], next_cursor: null })
    const user = userEvent.setup()
    const view = renderAt('/knowledge')
    await screen.findByRole('button', { name: '打开文件夹 产品资料' })
    expect(screen.queryByText('还没有知识库')).not.toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: /新建知识库/ })[0]!)
    const dialog = await screen.findByRole('dialog', { name: '创建知识库' })
    expect(await within(dialog).findByText('还没有可用的嵌入模型')).toBeInTheDocument()
    // 守卫：无可用模型时选择器仍可展开，收起态空白（透明），「暂无…」只在下拉展开后才看得到
    const embedSelect = within(dialog).getByLabelText('索引模型')
    expect(embedSelect).toHaveValue('')
    expect(embedSelect).not.toBeDisabled()
    expect(embedSelect).toHaveClass(/createModelSelectEmpty/)
    expect(
      within(embedSelect).getByRole('option', { name: '暂无可用嵌入模型' }),
    ).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('头像 & 名称'), '待恢复知识库')

    await user.click(within(dialog).getAllByRole('button', { name: '去添加嵌入模型' })[0]!)
    expect(await screen.findByTestId('location-probe')).toHaveTextContent(
      '/models?type=embedding&from=kb-create',
    )
    const saved = JSON.parse(window.sessionStorage.getItem(KB_CREATE_DRAFT_KEY) ?? '{}') as {
      name?: string
    }
    expect(saved.name).toBe('待恢复知识库')

    view.unmount()
    renderAt('/knowledge?create=1')
    const restored = await screen.findByRole('dialog', { name: '创建知识库' })
    await waitFor(() =>
      expect(within(restored).getByLabelText('头像 & 名称')).toHaveValue('待恢复知识库'),
    )
  })

  it('keeps the image-understanding selector expandable to reveal its empty hint', async () => {
    listModels.mockResolvedValue({ items: [embeddingModel, textOnlyModel] })
    const user = userEvent.setup()
    renderAt('/knowledge')
    await screen.findByText('产品手册')
    await user.click(screen.getByRole('button', { name: /新建知识库/ }))
    const dialog = await screen.findByRole('dialog', { name: '创建知识库' })
    const vlmSelect = within(dialog).getByLabelText('图片理解模型')
    await waitFor(() => expect(within(dialog).getByLabelText('索引模型')).toHaveValue(''))
    expect(vlmSelect).toHaveValue('')
    expect(vlmSelect).not.toBeDisabled()
    expect(vlmSelect).toHaveClass(/createModelSelectEmpty/)
    expect(
      within(vlmSelect).getByRole('option', { name: '暂无支持图片理解的对话模型' }),
    ).toBeInTheDocument()
  })
})

describe('UploadDocumentsModal', () => {
  it('rejects unsupported files immediately without calling the upload API', async () => {
    const user = userEvent.setup({ applyAccept: false })
    render(<UploadDocumentsModal kbId={baseKb.id} onClose={vi.fn()} onChanged={vi.fn()} />)
    await user.upload(
      screen.getByLabelText('选择上传文件'),
      new File(['bad'], 'payload.exe', { type: 'application/octet-stream' }),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('已拒绝 1 个文件（未上传）')
    expect(screen.getByText(/不支持的文件类型/)).toBeInTheDocument()
    expect(uploadKbDocument).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /开始上传/ })).toBeDisabled()
  })

  it('uploads a valid file and shows its real indexed result', async () => {
    uploadKbDocument.mockResolvedValueOnce({
      id: 'file-9',
      name: '指南.md',
      purpose: 'kb_document',
      size: 20,
    })
    createDocument.mockResolvedValueOnce({
      ...indexedDoc,
      id: 'doc-9',
      name: '指南.md',
      chunk_count: 2,
      status: 'indexed',
      progress: 100,
    })
    const user = userEvent.setup()
    const onChanged = vi.fn()
    render(<UploadDocumentsModal kbId={baseKb.id} onClose={vi.fn()} onChanged={onChanged} />)
    const file = new File(['# 指南\n退款政策说明'], '指南.md', { type: 'text/markdown' })
    await user.upload(screen.getByLabelText('选择上传文件'), file)
    expect(screen.getByText('待上传')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '开始上传（1）' }))

    await waitFor(() =>
      expect(uploadKbDocument).toHaveBeenCalledWith(expect.objectContaining({ name: '指南.md' })),
    )
    await waitFor(() =>
      expect(createDocument).toHaveBeenCalledWith(
        baseKb.id,
        expect.objectContaining({ file_id: 'file-9', name: '指南.md', chunk_mode: 'auto' }),
        expect.any(String),
      ),
    )
    expect(await screen.findByText('已索引 · 2 个分段')).toBeInTheDocument()
    expect(onChanged).toHaveBeenCalled()
  })
})

describe('KnowledgeDetailPage', () => {
  it('lists only vision-capable chat models in the info card image-understanding selector', async () => {
    renderAt(`/knowledge/${baseKb.id}`)
    expect(await screen.findByRole('heading', { name: '产品手册' })).toBeInTheDocument()
    const vlmSelect = await screen.findByLabelText(/图片理解模型/)
    await waitFor(() =>
      expect(
        within(vlmSelect).getByRole('option', { name: 'DeepSeek Vision' }),
      ).toBeInTheDocument(),
    )
    expect(within(vlmSelect).getByRole('option', { name: '不设置' })).toBeInTheDocument()
    expect(within(vlmSelect).queryByRole('option', { name: 'Qwen Max' })).not.toBeInTheDocument()
  })

  it('requires confirmation to change embedding model, surfaces failed reindex and retries', async () => {
    getKb.mockResolvedValueOnce(baseKb)
    listModels.mockResolvedValue({
      items: [embeddingModel, alternativeEmbeddingModel, visionModel],
    })
    reindexKb.mockResolvedValueOnce({ id: 'job-1', type: 'kb_reindex', status: 'queued' })
    const user = userEvent.setup()
    renderAt(`/knowledge/${baseKb.id}`)

    expect(await screen.findByRole('heading', { name: '产品手册' })).toBeInTheDocument()
    expect(await screen.findByText('退款政策.md')).toBeInTheDocument()

    const embeddingSelect = await screen.findByLabelText(/索引模型/)
    await waitFor(() => expect(embeddingSelect).toBeEnabled())
    await user.selectOptions(embeddingSelect, alternativeEmbeddingModel.id)

    const confirmDialog = await screen.findByRole('dialog', { name: '更换索引模型？' })
    expect(confirmDialog).toHaveTextContent('bge-large-zh')
    expect(confirmDialog).toHaveTextContent('text-embedding-3-small')
    expect(confirmDialog).toHaveTextContent('1 个文件')

    getKb.mockResolvedValue({
      ...baseKb,
      status: 'reindexing',
      embedding_model_id: alternativeEmbeddingModel.id,
      reindex_from_model_id: embeddingModel.id,
      reindex_job_id: 'job-1',
    })
    getJob.mockResolvedValue(failedJob)

    await user.click(within(confirmDialog).getByRole('button', { name: '确认更换' }))
    await waitFor(() =>
      expect(reindexKb).toHaveBeenCalledWith(baseKb.id, {
        embedding_model_id: alternativeEmbeddingModel.id,
        confirm: true,
      }),
    )

    expect(await screen.findByText('重建索引失败')).toBeInTheDocument()
    expect(screen.getByText(/Embedding API 401/)).toBeInTheDocument()
    expect(screen.getByText(/EMBEDDING_FAILED/)).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: '搜索测试' }))
    expect(screen.getByText('知识库正在重建索引，重建完成前无法执行测试。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '测试' })).toBeDisabled()

    await user.click(screen.getByRole('tab', { name: '文件' }))
    expect(await screen.findByRole('button', { name: '重试重建' })).toBeInTheDocument()
    reindexKb.mockResolvedValueOnce({ id: 'job-2', type: 'kb_reindex', status: 'queued' })
    await user.click(screen.getByRole('button', { name: '重试重建' }))
    await waitFor(() =>
      expect(reindexKb).toHaveBeenLastCalledWith(baseKb.id, {
        embedding_model_id: alternativeEmbeddingModel.id,
        confirm: true,
      }),
    )
  })

  it('edits search configuration through the modal and keeps it after reload', async () => {
    getKb.mockResolvedValue(baseKb)
    const updatedConfig: SearchConfig = {
      ...defaultSearchConfig,
      search_mode: 'mixed',
      embedding_weight: 0.7,
      using_rerank: true,
      rerank_model_id: rerankModel.id,
      rerank_candidate_num: 50,
      rerank_weight: 0.8,
      limit: 1200,
      query_extension_prompt: null,
      updated_at: '2026-12-22T03:00:00.000Z',
    }
    getSearchConfig.mockResolvedValueOnce(defaultSearchConfig)
    updateSearchConfig.mockResolvedValueOnce(updatedConfig)
    const user = userEvent.setup()
    renderAt(`/knowledge/${baseKb.id}?tab=search`)
    await screen.findByRole('heading', { name: '产品手册' })
    const openButton = await screen.findByRole('button', { name: '搜索配置' })
    await waitFor(() => expect(openButton).toBeEnabled())
    await user.click(openButton)
    const dialog = await screen.findByRole('dialog', { name: '知识库搜索配置' })

    await user.click(within(dialog).getByRole('radio', { name: '全文检索' }))
    await user.click(within(dialog).getByRole('tab', { name: '搜索过滤' }))
    expect(within(dialog).getByText(/仅使用结果重排或语义检索时/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('tab', { name: '搜索方式' }))
    await user.click(within(dialog).getByRole('checkbox', { name: '结果重排' }))
    expect(within(dialog).getByLabelText('重排模型')).toHaveValue(rerankModel.id)
    fireEvent.change(within(dialog).getByLabelText('重排候选数'), { target: { value: '50' } })
    fireEvent.blur(within(dialog).getByLabelText('重排候选数'))
    await user.click(within(dialog).getByRole('tab', { name: '搜索过滤' }))
    fireEvent.change(within(dialog).getByLabelText('引用上限（tokens）'), {
      target: { value: '1200' },
    })
    fireEvent.blur(within(dialog).getByLabelText('引用上限（tokens）'))
    await user.click(within(dialog).getByRole('tab', { name: '搜索方式' }))
    await user.click(within(dialog).getByRole('radio', { name: '混合检索' }))
    fireEvent.change(within(dialog).getByLabelText('语义检索权重数值'), {
      target: { value: '0.7' },
    })
    fireEvent.blur(within(dialog).getByLabelText('语义检索权重数值'))
    await user.click(within(dialog).getByRole('tab', { name: '搜索过滤' }))
    expect(within(dialog).getByLabelText('最低相关度数值')).toHaveValue(0)

    getSearchConfig.mockResolvedValue(updatedConfig)
    await user.click(within(dialog).getByRole('button', { name: '完成' }))
    await waitFor(() =>
      expect(updateSearchConfig).toHaveBeenCalledWith(
        baseKb.id,
        expect.objectContaining({
          search_mode: 'mixed',
          embedding_weight: 0.7,
          using_rerank: true,
          rerank_model_id: rerankModel.id,
          rerank_candidate_num: 50,
          limit: 1200,
        }),
      ),
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '知识库搜索配置' })).not.toBeInTheDocument(),
    )

    const reopen = screen.getByRole('button', { name: '搜索配置' })
    await waitFor(() => expect(reopen).toBeEnabled())
    await user.click(reopen)
    const persisted = await screen.findByRole('dialog', { name: '知识库搜索配置' })
    await user.click(within(persisted).getByRole('tab', { name: '搜索过滤' }))
    await waitFor(() =>
      expect(within(persisted).getByLabelText('引用上限（tokens）')).toHaveValue(1200),
    )
  })

  it('disables and re-enables indexed documents from the file table', async () => {
    getKb.mockResolvedValue(baseKb)
    const disabledDoc = { ...indexedDoc, enabled: false }
    updateDocument.mockResolvedValueOnce(disabledDoc)
    listDocuments.mockResolvedValueOnce({ items: [indexedDoc], next_cursor: null })
    const user = userEvent.setup()
    renderAt(`/knowledge/${baseKb.id}`)
    await screen.findByText('退款政策.md')
    listDocuments.mockResolvedValue({ items: [disabledDoc], next_cursor: null })
    await user.click(screen.getByRole('switch', { name: '停用文件 退款政策.md' }))
    await waitFor(() =>
      expect(updateDocument).toHaveBeenCalledWith(indexedDoc.id, { enabled: false }),
    )
    expect(await screen.findByText('已停用')).toBeInTheDocument()

    updateDocument.mockResolvedValueOnce({ ...indexedDoc, enabled: true })
    listDocuments.mockResolvedValue({ items: [indexedDoc], next_cursor: null })
    await user.click(screen.getByRole('switch', { name: '启用文件 退款政策.md' }))
    await waitFor(() =>
      expect(updateDocument).toHaveBeenLastCalledWith(indexedDoc.id, { enabled: true }),
    )
  })

  it('keeps rename, export, move and delete in the file row menu', async () => {
    getKb.mockResolvedValue(baseKb)
    listDocuments.mockResolvedValue({ items: [indexedDoc], next_cursor: null })
    const user = userEvent.setup()
    renderAt(`/knowledge/${baseKb.id}`)

    expect(await screen.findByText('退款政策.md')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '文件操作 退款政策.md' }))
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual(['重命名', '导出分块', '移动', '删除'])
  })

  it('opens the move dialog without header and footer rules and offers only other ready bases', async () => {
    const targetKb: KnowledgeBase = { ...baseKb, id: 'kb-2', name: '客户知识库' }
    getKb.mockResolvedValue(baseKb)
    listDocuments.mockResolvedValue({ items: [indexedDoc], next_cursor: null })
    listKb.mockResolvedValue({ items: [baseKb, targetKb], next_cursor: null })
    const user = userEvent.setup()
    renderAt(`/knowledge/${baseKb.id}`)

    await screen.findByText('退款政策.md')
    await user.click(screen.getByRole('button', { name: '文件操作 退款政策.md' }))
    await user.click(screen.getByRole('menuitem', { name: '移动' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.querySelector('[data-dividers="false"]')).not.toBeNull()
    expect(await within(dialog).findByText('客户知识库')).toBeInTheDocument()
    expect(within(dialog).queryByText('产品手册')).not.toBeInTheDocument()
  })

  it('has no knowledge-base action menu and returns to the list from the breadcrumb', async () => {
    getKb.mockResolvedValue(baseKb)
    const user = userEvent.setup()
    renderAt(`/knowledge/${baseKb.id}`)
    await screen.findByRole('heading', { name: '产品手册' })

    expect(screen.queryByRole('button', { name: '知识库操作' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '返回知识库列表' }))
    expect(await screen.findByRole('button', { name: /新建知识库/ })).toBeInTheDocument()
  })

  it('shows hit summary, score and chunk provenance in search test', async () => {
    getKb.mockResolvedValue(baseKb)
    getSearchConfig.mockResolvedValue({
      ...defaultSearchConfig,
      using_rerank: true,
      rerank_model_id: rerankModel.id,
      rerank_candidate_num: 30,
      rerank_weight: 0.7,
    })
    vi.mocked(kbApi.searchTest).mockResolvedValueOnce({
      duration_ms: 86,
      items: [
        {
          chunk_id: 'abcd1234-ef56-7890-abcd-ef1234567890',
          doc_id: indexedDoc.id,
          doc_name: '退款政策.md',
          seq: 1,
          score: 0.86,
          score_detail: { rrf: 0.0123, rerank_score: 0.92 },
          content: '退款申请需在签收后 7 天内提交。',
        },
      ],
      rerank: {
        status: 'done',
        degraded: false,
        model_id: rerankModel.id,
        model_name: rerankModel.name,
        duration_ms: 42,
        candidate_count: 3,
        applied_count: 1,
      },
    })
    const user = userEvent.setup()
    renderAt(`/knowledge/${baseKb.id}?tab=search`)
    await screen.findByRole('heading', { name: '产品手册' })
    expect(screen.getByText('测试结果将在这里展示')).toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: '输入测试内容' }), '退款多久到账')
    await user.click(screen.getByRole('button', { name: '测试' }))

    expect(await screen.findByText(/命中 1 条，耗时 86 ms/)).toBeInTheDocument()
    expect(screen.getByText('得分 0.8600')).toBeInTheDocument()
    expect(screen.getByText('来源：退款政策.md · 分块 #2')).toBeInTheDocument()
    expect(screen.queryByText(/score_detail/)).not.toBeInTheDocument()
  })

  it('shows degraded rerank warning and omits rerank scores after timeout', async () => {
    getKb.mockResolvedValue(baseKb)
    getSearchConfig.mockResolvedValue({
      ...defaultSearchConfig,
      search_mode: 'embedding',
      using_rerank: true,
      rerank_model_id: rerankModel.id,
      similarity: 0.3,
    })
    vi.mocked(kbApi.searchTest).mockResolvedValueOnce({
      duration_ms: 1200,
      items: [
        {
          chunk_id: 'chunk-fallback-1',
          doc_id: indexedDoc.id,
          doc_name: '退款政策.md',
          seq: 0,
          score: 0.66,
          score_detail: { vector: 0.66, vector_rank: 1 },
          content: '退款通常原路退回。',
        },
      ],
      rerank: {
        status: 'failed',
        degraded: true,
        model_id: rerankModel.id,
        model_name: rerankModel.name,
        duration_ms: 10000,
        candidate_count: 2,
        applied_count: 0,
        error_code: 'TIMEOUT',
      },
    })
    const user = userEvent.setup()
    renderAt(`/knowledge/${baseKb.id}?tab=search`)
    await screen.findByRole('heading', { name: '产品手册' })
    await user.type(screen.getByRole('textbox', { name: '输入测试内容' }), '退款原路退回')
    await user.click(screen.getByRole('button', { name: '测试' }))

    const banner = await screen.findByTestId('kb-rerank-status')
    expect(banner).toHaveAttribute('role', 'alert')
    expect(banner).toHaveTextContent('结果重排失败，已降级为未重排结果。')
    expect(screen.getByText('得分 0.6600')).toBeInTheDocument()
    expect(screen.queryByText(/重排分/)).not.toBeInTheDocument()
    expect(screen.getByText('来源：退款政策.md · 分块 #1')).toBeInTheDocument()
  })

  it('opens the data card, renders chunks with metadata and edits a chunk', async () => {
    getKb.mockResolvedValue(baseKb)
    vi.mocked(kbApi.getDocument).mockResolvedValue(indexedDoc)
    listChunks.mockResolvedValue({
      items: [
        sampleChunk,
        { ...sampleChunk, id: 'chunk-2', seq: 2, content: '超时未处理可申请平台介入。' },
      ],
      next_cursor: null,
    })
    updateChunk.mockResolvedValueOnce({
      ...sampleChunk,
      content: '退款申请需在签收后 7 天内提交（更新）。',
    })
    const user = userEvent.setup()
    renderAt(`/knowledge/${baseKb.id}`)
    await screen.findByText('退款政策.md')

    await user.click(screen.getByRole('button', { name: '退款政策.md' }))
    expect(await screen.findByText('2 组数据, 2 组索引')).toBeInTheDocument()
    expect(screen.getByLabelText('元数据')).toBeInTheDocument()
    expect(screen.getByText('#1')).toBeInTheDocument()
    expect(screen.getByText('本地上传')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '编辑数据 1' }))
    const editor = screen.getByRole('textbox', { name: '数据内容' })
    await user.clear(editor)
    await user.type(editor, '退款申请需在签收后 7 天内提交（更新）。')
    await user.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(updateChunk).toHaveBeenCalledWith('chunk-1', {
        content: '退款申请需在签收后 7 天内提交（更新）。',
      }),
    )

    await user.click(screen.getByRole('button', { name: '插入' }))
    const insertDialog = await screen.findByRole('dialog', { name: '退款政策.md' })
    await user.type(within(insertDialog).getByLabelText('数据内容'), '新增的补充说明。')
    await user.click(within(insertDialog).getByRole('button', { name: '插入' }))
    await waitFor(() =>
      expect(insertChunk).toHaveBeenCalledWith('doc-1', { content: '新增的补充说明。' }),
    )
  })
})
