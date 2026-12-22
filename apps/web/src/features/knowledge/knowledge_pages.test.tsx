// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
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
  type KbDocument,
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
    list: vi.fn(),
    create: vi.fn(),
    get: vi.fn(),
    remove: vi.fn(),
    reindex: vi.fn(),
    searchTest: vi.fn(),
    listDocuments: vi.fn(),
    createDocument: vi.fn(),
    getDocument: vi.fn(),
    retryDocument: vi.fn(),
    deleteDocument: vi.fn(),
    listChunks: vi.fn(),
  },
  jobsApi: { get: vi.fn() },
  modelsApi: { listModels: vi.fn(), listProviders: vi.fn() },
}))

const listKb = vi.mocked(kbApi.list)
const createKb = vi.mocked(kbApi.create)
const getKb = vi.mocked(kbApi.get)
const removeKb = vi.mocked(kbApi.remove)
const reindexKb = vi.mocked(kbApi.reindex)
const listDocuments = vi.mocked(kbApi.listDocuments)
const createDocument = vi.mocked(kbApi.createDocument)
const listModels = vi.mocked(modelsApi.listModels)
const listProviders = vi.mocked(modelsApi.listProviders)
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

const baseKb: KnowledgeBase = {
  id: 'kb-1',
  name: '产品手册',
  description: '售前与售后文档',
  embedding_model_id: embeddingModel.id,
  agent_model_id: visionModel.id,
  vlm_model_id: null,
  status: 'ready',
  reindex_job_id: null,
  reindex_from_model_id: null,
  document_count: 1,
  chunk_count: 3,
  created_at: '2026-12-20T08:00:00.000Z',
  updated_at: '2026-12-21T09:30:00.000Z',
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
  listModels.mockResolvedValue({ items: [embeddingModel, visionModel, textOnlyModel] })
  listProviders.mockResolvedValue({ items: [provider, qwenProvider] })
  listKb.mockResolvedValue({ items: [baseKb], next_cursor: null })
  listDocuments.mockResolvedValue({ items: [indexedDoc], next_cursor: null })
})

afterEach(() => {
  cleanup()
})

describe('KnowledgeListPage', () => {
  it('rejects empty name and duplicate name, and filters vision models by capability', async () => {
    const user = userEvent.setup()
    renderAt('/knowledge')
    await screen.findByRole('heading', { name: '产品手册' })

    await user.click(screen.getByRole('button', { name: /新建知识库/ }))
    const dialog = await screen.findByRole('dialog', { name: '新建知识库' })

    const agentSelect = within(dialog).getByLabelText('文本理解模型（选填）')
    await waitFor(() =>
      expect(
        within(agentSelect).getByRole('option', { name: 'DeepSeek Vision' }),
      ).toBeInTheDocument(),
    )
    expect(within(agentSelect).getByRole('option', { name: 'Qwen Max' })).toBeInTheDocument()

    const vlmSelect = within(dialog).getByLabelText('图片理解模型（选填）')
    expect(within(vlmSelect).getByRole('option', { name: 'DeepSeek Vision' })).toBeInTheDocument()
    expect(within(vlmSelect).queryByRole('option', { name: 'Qwen Max' })).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '创建知识库' }))
    expect(await within(dialog).findByText('请输入知识库名称')).toBeInTheDocument()
    expect(createKb).not.toHaveBeenCalled()

    await user.type(within(dialog).getByLabelText('名称'), '产品手册')
    await user.selectOptions(
      within(dialog).getByLabelText('索引模型（嵌入模型）'),
      embeddingModel.id,
    )
    createKb.mockRejectedValueOnce(
      new ApiError(409, 'CONFLICT', '知识库名称已存在', undefined, [
        { field: 'name', reason: 'duplicate' },
      ]),
    )
    await user.click(within(dialog).getByRole('button', { name: '创建知识库' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      '知识库名称已存在，请更换后重试',
    )
  })

  it('guides to model service without embedding models and restores draft on return', async () => {
    listModels.mockResolvedValue({ items: [visionModel, textOnlyModel] })
    listKb.mockResolvedValue({ items: [], next_cursor: null })
    const user = userEvent.setup()
    const view = renderAt('/knowledge')
    await screen.findByText('还没有知识库')

    await user.click(screen.getAllByRole('button', { name: /新建知识库/ })[0]!)
    const dialog = await screen.findByRole('dialog', { name: '新建知识库' })
    expect(await within(dialog).findByText('还没有可用的嵌入模型')).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('名称'), '待恢复知识库')
    await user.type(within(dialog).getByLabelText('描述'), '保留这段描述')

    await user.click(within(dialog).getAllByRole('button', { name: '去添加嵌入模型' })[0]!)
    expect(await screen.findByTestId('location-probe')).toHaveTextContent(
      '/models?type=embedding&from=kb-create',
    )
    const saved = JSON.parse(window.sessionStorage.getItem(KB_CREATE_DRAFT_KEY) ?? '{}') as {
      name?: string
      description?: string
    }
    expect(saved.name).toBe('待恢复知识库')
    expect(saved.description).toBe('保留这段描述')

    view.unmount()
    renderAt('/knowledge?create=1')
    const restored = await screen.findByRole('dialog', { name: '新建知识库' })
    await waitFor(() => expect(within(restored).getByLabelText('名称')).toHaveValue('待恢复知识库'))
    expect(within(restored).getByLabelText('描述')).toHaveValue('保留这段描述')
  })
})

describe('UploadDocumentsModal', () => {
  it('rejects unsupported files immediately without calling the upload API', async () => {
    const user = userEvent.setup({ applyAccept: false })
    render(
      <UploadDocumentsModal
        kbId={baseKb.id}
        kbName={baseKb.name}
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />,
    )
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
    render(
      <UploadDocumentsModal
        kbId={baseKb.id}
        kbName={baseKb.name}
        onClose={vi.fn()}
        onChanged={onChanged}
      />,
    )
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
  it('requires confirmation to change embedding model, surfaces failed reindex and retries', async () => {
    getKb.mockResolvedValueOnce(baseKb)
    listModels.mockResolvedValue({
      items: [embeddingModel, alternativeEmbeddingModel, visionModel],
    })
    reindexKb.mockResolvedValueOnce({
      id: 'job-1',
      type: 'kb_reindex',
      status: 'queued',
    })
    const user = userEvent.setup()
    renderAt(`/knowledge/${baseKb.id}`)

    expect(await screen.findByRole('heading', { name: '产品手册', level: 1 })).toBeInTheDocument()
    expect(await screen.findByText('退款政策.md')).toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: '设置' }))
    await user.selectOptions(screen.getByLabelText('新嵌入模型'), alternativeEmbeddingModel.id)
    await user.click(screen.getByRole('button', { name: '更换并重建索引' }))

    const confirmDialog = await screen.findByRole('dialog', { name: '更换嵌入模型？' })
    expect(confirmDialog).toHaveTextContent('bge-large-zh')
    expect(confirmDialog).toHaveTextContent('text-embedding-3-small')
    expect(confirmDialog).toHaveTextContent('1 个文档')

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
    expect(screen.getByText('知识库正在重建索引，重建完成前无法执行搜索测试。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '测试搜索' })).toBeDisabled()

    await user.click(screen.getByRole('tab', { name: '文件（1）' }))
    expect(await screen.findByRole('button', { name: '重试重建' })).toBeInTheDocument()
    reindexKb.mockResolvedValueOnce({
      id: 'job-2',
      type: 'kb_reindex',
      status: 'queued',
    })
    await user.click(screen.getByRole('button', { name: '重试重建' }))
    await waitFor(() =>
      expect(reindexKb).toHaveBeenLastCalledWith(baseKb.id, {
        embedding_model_id: alternativeEmbeddingModel.id,
        confirm: true,
      }),
    )
  })

  it('deletes a knowledge base after confirmation and returns to the list', async () => {
    getKb.mockResolvedValue(baseKb)
    removeKb.mockResolvedValue(undefined)
    const user = userEvent.setup()
    renderAt(`/knowledge/${baseKb.id}`, <Route path="/" element={<div>首页</div>} />)
    await screen.findByRole('heading', { name: '产品手册', level: 1 })

    await user.click(screen.getByRole('tab', { name: '设置' }))
    await user.click(screen.getByRole('button', { name: '删除知识库' }))
    const dialog = await screen.findByRole('dialog', { name: '删除知识库' })
    expect(dialog).toHaveTextContent('1 个文档与 3 个分段')
    await user.click(within(dialog).getByRole('button', { name: '确认删除' }))

    await waitFor(() => expect(removeKb).toHaveBeenCalledWith(baseKb.id))
    expect(await screen.findByRole('button', { name: /新建知识库/ })).toBeInTheDocument()
    expect(listKb).toHaveBeenCalled()
  })
})
