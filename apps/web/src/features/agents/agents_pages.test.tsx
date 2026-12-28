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
  agentsApi,
  kbApi,
  modelsApi,
  resourcesApi,
  type Agent,
  type KnowledgeBase,
  type Model,
} from '../../api/endpoints'
import { AgentsListPage } from './agents_list_page'
import { AgentDetailPage } from './agent_detail_page'
import { resetEndpointsMock } from '../../test/endpoints_double'
import { resetAuthDouble } from '../../test/auth_context_double'

vi.mock('../../api/endpoints', async () => {
  const { endpointsMock } = await import('../../test/endpoints_double')
  return endpointsMock
})

const listAgents = vi.mocked(agentsApi.list)
const getAgent = vi.mocked(agentsApi.get)
const createAgent = vi.mocked(agentsApi.create)
const updateAgent = vi.mocked(agentsApi.update)
const removeAgent = vi.mocked(agentsApi.remove)
const listKbs = vi.mocked(kbApi.list)
const listModels = vi.mocked(modelsApi.listModels)
const listResources = vi.mocked(resourcesApi.list)
const listVersions = vi.mocked(resourcesApi.listVersions)
const getVersion = vi.mocked(resourcesApi.getVersion)
const upgradePrompt = vi.mocked(agentsApi.upgradePrompt)

const richModel: Model = {
  id: 'model-rich',
  provider_id: 'provider-1',
  name: 'Rich Chat',
  model_key: 'rich-chat',
  type: 'chat',
  embedding_dim: null,
  capabilities: {
    supports_temperature: true,
    temperature_min: 0,
    temperature_max: 1.2,
    temperature_step: 0.1,
    max_output_tokens: 2048,
    supports_reasoning: true,
    reasoning_levels: [
      { value: 'low', label: '快速' },
      { value: 'high', label: '深度思考' },
    ],
    context_tiers: [
      { value: '32k', label: '32K', tokens: 32000 },
      { value: '128k', label: '128K', tokens: 128000 },
    ],
    supports_tools: false,
  },
  status: 'enabled',
}

const noTempModel: Model = {
  id: 'model-no-temp',
  provider_id: 'provider-1',
  name: 'No Temp Chat',
  model_key: 'no-temp-chat',
  type: 'chat',
  embedding_dim: null,
  capabilities: {
    supports_temperature: false,
    max_output_tokens: 4096,
    supports_tools: true,
  },
  status: 'enabled',
}

const disabledModel: Model = {
  ...richModel,
  id: 'model-disabled',
  name: 'Disabled Chat',
  status: 'disabled',
}

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-1',
    name: '需求分析助手',
    description: '整理需求要点',
    icon: '需',
    system_prompt: '你是需求分析助手。',
    model_id: richModel.id,
    model_params: { temperature: 0.5, max_tokens: 1024 },
    history_turns: 6,
    kb_ids: [],
    skill_ids: [],
    tool_ids: [],
    mcp_ids: [],
    prompt_id: null,
    prompt_version: null,
    prompt_latest_version: null,
    version: 2,
    created_at: '2026-12-20T08:00:00.000Z',
    updated_at: '2026-12-21T09:00:00.000Z',
    warnings: [],
    ...overrides,
  }
}

function makeKb(index: number): KnowledgeBase {
  return {
    id: `kb-${index}`,
    name: `知识库 ${index}`,
    description: `说明 ${index}`,
    folder_id: null,
    embedding_model_id: 'embed-1',
    agent_model_id: null,
    vlm_model_id: null,
    status: 'ready',
    reindex_job_id: null,
    reindex_from_model_id: null,
    document_count: 1,
    chunk_count: 4,
    created_at: '2026-12-20T08:00:00.000Z',
    updated_at: '2026-12-21T08:00:00.000Z',
  }
}

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location-probe">{location.pathname}</div>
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
            <Route path="/agents" element={<AgentsListPage />} />
            <Route path="/agents/:id" element={<AgentDetailPage />} />
            <Route path="/knowledge" element={<LocationProbe />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  resetEndpointsMock()
  resetAuthDouble()
  vi.clearAllMocks()
  listModels.mockResolvedValue({
    items: [richModel, noTempModel, disabledModel],
    next_cursor: null,
  } as never)
  listKbs.mockResolvedValue({ items: [makeKb(1), makeKb(2)], next_cursor: null } as never)
  listResources.mockImplementation(async (query) => {
    if (query?.type === 'skill') {
      return {
        items: [
          {
            id: 'skill-1',
            type: 'skill',
            name: '验收技能',
            description: '按清单检查',
            status: 'enabled',
            reference_count: 0,
            version: 1,
            created_at: '2026-12-20T08:00:00.000Z',
            updated_at: '2026-12-21T08:00:00.000Z',
          },
        ],
        next_cursor: null,
      } as never
    }
    if (query?.type === 'tool') {
      return {
        items: [
          {
            id: 'tool-1',
            type: 'tool',
            name: '服务状态工具',
            description: null,
            status: 'enabled',
            reference_count: 0,
            version: 1,
            created_at: '2026-12-20T08:00:00.000Z',
            updated_at: '2026-12-21T08:00:00.000Z',
            tool: {
              tool_kind: 'custom',
              source_type: 'manual',
              auth_type: 'none',
              credential_configured: false,
              tool_definitions: [
                {
                  name: 'read_status',
                  description: '查询',
                  method: 'GET',
                  path: '/status',
                  parameters_schema: {},
                },
              ],
              last_test_status: 'succeeded',
            },
          },
        ],
        next_cursor: null,
      } as never
    }
    if (query?.type === 'prompt') {
      return {
        items: [
          {
            id: 'prompt-1',
            type: 'prompt',
            name: '周报模板',
            description: '按主题生成周报',
            content: '请围绕 {{topic}} 输出周报。',
            status: 'enabled',
            reference_count: 1,
            version: 5,
            created_at: '2026-12-20T08:00:00.000Z',
            updated_at: '2026-12-22T08:00:00.000Z',
          },
        ],
        next_cursor: null,
      } as never
    }
    if (query?.type === 'mcp') {
      return {
        items: [
          {
            id: 'mcp-1',
            type: 'mcp',
            name: '本地 MCP',
            description: null,
            status: 'enabled',
            reference_count: 0,
            version: 1,
            created_at: '2026-12-20T08:00:00.000Z',
            updated_at: '2026-12-21T08:00:00.000Z',
            mcp: {
              transport: 'streamable_http',
              url: 'https://mcp.example.test/mcp',
              auth_type: 'none',
              credential_configured: false,
              oauth_authorized: false,
              connection_status: 'connected',
              oauth_status: 'not_required',
              tools: [{ name: 'echo', description: 'Echo', input_schema: {}, enabled: true }],
            },
          },
        ],
        next_cursor: null,
      } as never
    }
    return { items: [], next_cursor: null } as never
  })
  listAgents.mockResolvedValue({
    items: [
      makeAgent(),
      makeAgent({
        id: 'agent-2',
        name: '客服质检助手',
        description: '检查客服话术',
        icon: '客',
        model_id: null,
        kb_ids: ['kb-1'],
        version: 1,
      }),
    ],
    next_cursor: null,
  } as never)
})

afterEach(() => {
  cleanup()
})

describe('AgentsListPage and creation', () => {
  it('validates agent name inline and creates a trimmed agent before navigating to detail', async () => {
    const user = userEvent.setup()
    const created = makeAgent({ id: 'agent-new', name: '方案助手', description: '写方案' })
    createAgent.mockResolvedValue(created)
    getAgent.mockResolvedValue(created)
    renderAt('/agents')
    await screen.findByRole('heading', { name: '需求分析助手' })

    await user.click(screen.getByRole('button', { name: /新建智能体/ }))
    await screen.findByRole('dialog')
    const dialog = screen.getByRole('dialog')
    const nameInput = within(dialog).getByLabelText('智能体名称')
    const submit = within(dialog).getByRole('button', { name: '创建智能体' })

    await user.type(nameInput, 'A<bad')
    expect(
      within(dialog).getByText('名称不能包含引号、尖括号、反引号或控制字符'),
    ).toBeInTheDocument()
    await user.click(submit)
    expect(createAgent).not.toHaveBeenCalled()

    fireEvent.change(nameInput, { target: { value: '名'.repeat(31) } })
    expect(within(dialog).getByText('名称不能超过 30 个字符')).toBeInTheDocument()

    fireEvent.change(nameInput, { target: { value: '' } })
    expect(within(dialog).getByText('请输入智能体名称')).toBeInTheDocument()

    await user.clear(nameInput)
    await user.type(nameInput, '  方案助手  ')
    await user.type(within(dialog).getByLabelText('智能体说明'), '写方案')
    await user.click(submit)

    await waitFor(() =>
      expect(createAgent).toHaveBeenCalledWith({ name: '方案助手', description: '写方案' }),
    )
    await waitFor(() => expect(getAgent).toHaveBeenCalledWith('agent-new'))
    expect(await screen.findByRole('heading', { name: '方案助手' })).toBeInTheDocument()
    expect(screen.getByText('智能体「方案助手」已创建')).toBeInTheDocument()
  })

  it('keeps the creation dialog open and shows a field error on duplicate name conflict', async () => {
    const user = userEvent.setup()
    createAgent.mockRejectedValue(
      new ApiError(409, 'CONFLICT', '智能体名称已存在', undefined, [
        { field: 'name', reason: 'duplicate' },
      ]),
    )
    renderAt('/agents')
    await screen.findByRole('heading', { name: '需求分析助手' })
    await user.click(screen.getByRole('button', { name: /新建智能体/ }))
    await screen.findByRole('dialog')
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByLabelText('智能体名称'), '需求分析助手')
    await user.click(within(dialog).getByRole('button', { name: '创建智能体' }))

    expect(await within(dialog).findByText('智能体名称已存在，请更换后重试')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(createAgent).toHaveBeenCalledTimes(1)
    expect(within(dialog).getByLabelText('智能体名称')).toHaveValue('需求分析助手')
  })

  it('filters agents, clears empty search state, and confirms deletion', async () => {
    const user = userEvent.setup()
    removeAgent.mockResolvedValue(undefined as never)
    renderAt('/agents')
    await screen.findByRole('heading', { name: '需求分析助手' })

    const search = screen.getByLabelText('搜索智能体')
    await user.type(search, '客服')
    expect(screen.getByRole('heading', { name: '客服质检助手' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '需求分析助手' })).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, '不存在的助手')
    expect(screen.getByText('没有找到匹配的智能体')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '清空搜索' }))
    expect(screen.getByRole('heading', { name: '需求分析助手' })).toBeInTheDocument()

    const firstCard = screen.getByRole('heading', { name: '需求分析助手' }).closest('article')!
    await user.click(within(firstCard).getByRole('button', { name: /删除/ }))
    await screen.findByRole('dialog')
    const dialog = screen.getByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(removeAgent).toHaveBeenCalledWith('agent-1'))
    expect(await screen.findByText('智能体「需求分析助手」已删除')).toBeInTheDocument()
  })

  it('shows empty state and retry banner when loading fails', async () => {
    const user = userEvent.setup()
    listAgents.mockResolvedValueOnce({ items: [], next_cursor: null } as never)
    const view = renderAt('/agents')
    expect(await screen.findByText('还没有智能体')).toBeInTheDocument()

    cleanup()
    listAgents.mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', '服务暂不可用'))
    renderAt('/agents')
    expect(await screen.findByText(/智能体加载失败/)).toBeInTheDocument()
    listAgents.mockResolvedValueOnce({ items: [makeAgent()], next_cursor: null } as never)
    await user.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('heading', { name: '需求分析助手' })).toBeInTheDocument()
    view.unmount()
  })
})

describe('AgentDetailPage', () => {
  beforeEach(() => {
    getAgent.mockResolvedValue(makeAgent())
  })

  it('blocks autosave on invalid history turns, prompt length and system prompt', async () => {
    renderAt('/agents/agent-1')
    expect(await screen.findByRole('heading', { name: '需求分析助手' })).toBeInTheDocument()
    const historyInput = screen.getByLabelText('记忆轮数')
    fireEvent.change(historyInput, { target: { value: '51' } })
    expect(screen.getByText('记忆轮数需为 0–50 的整数')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /请修正错误/ })).toBeDisabled()

    await new Promise((resolve) => setTimeout(resolve, 560))
    expect(updateAgent).not.toHaveBeenCalled()

    fireEvent.change(historyInput, { target: { value: '1.5' } })
    expect(screen.getByText('记忆轮数需为 0–50 的整数')).toBeInTheDocument()
    fireEvent.change(historyInput, { target: { value: '-1' } })
    expect(screen.getByText('记忆轮数需为 0–50 的整数')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 480))
    expect(updateAgent).not.toHaveBeenCalled()

    fireEvent.change(historyInput, { target: { value: '8' } })
    const promptInput = screen.getByLabelText('系统提示词')
    fireEvent.change(promptInput, { target: { value: '提'.repeat(8001) } })
    expect(screen.getByText('系统提示词不能超过 8000 个字符')).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 480))
    expect(updateAgent).not.toHaveBeenCalled()
  })

  it('autosaves with current version, shows backend warnings, and applies normalized values', async () => {
    const updated = makeAgent({
      version: 3,
      model_params: { temperature: 1.2, max_tokens: 2048 },
      updated_at: '2026-12-21T10:00:00.000Z',
      warnings: [
        {
          field: 'model_params.temperature',
          code: 'temperature_clamped',
          message: '温度超出模型范围，已调整为 1.2',
        },
        {
          field: 'model_params.max_tokens',
          code: 'max_tokens_clamped',
          message: '回复上限已裁剪为 2048',
        },
      ],
    })
    updateAgent.mockResolvedValue(updated)
    renderAt('/agents/agent-1')
    expect(await screen.findByRole('heading', { name: '需求分析助手' })).toBeInTheDocument()
    expect(screen.getByText('已保存')).toBeInTheDocument()

    const temperatureInput = screen.getByLabelText('温度')
    expect(temperatureInput).toHaveValue(0.5)
    fireEvent.change(temperatureInput, { target: { value: '1.55' } })
    const maxTokensInput = screen.getByLabelText('回复上限')
    fireEvent.change(maxTokensInput, { target: { value: '5000' } })
    expect(screen.getByText(/裁剪为 2048/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '待保存' })).toBeInTheDocument()

    await waitFor(() => expect(updateAgent).toHaveBeenCalledTimes(1), { timeout: 2000 })
    expect(updateAgent).toHaveBeenCalledWith(
      'agent-1',
      expect.objectContaining({
        name: '需求分析助手',
        model_id: 'model-rich',
        model_params: expect.objectContaining({ temperature: 1.55, max_tokens: 5000 }),
        history_turns: 6,
        kb_ids: [],
      }),
      2,
    )
    expect(await screen.findByText('温度超出模型范围，已调整为 1.2')).toBeInTheDocument()
    expect(screen.getByText('回复上限已裁剪为 2048')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('温度')).toHaveValue(1.2))
    expect(screen.getByLabelText('回复上限')).toHaveValue(2048)
    expect(screen.getByRole('button', { name: '已保存' })).toBeInTheDocument()
    expect(updateAgent).toHaveBeenCalledTimes(1)
  })

  it('hides temperature for a model without temperature support and prunes it when switching models', async () => {
    const user = userEvent.setup()
    const updated = makeAgent({
      version: 3,
      model_id: noTempModel.id,
      model_params: { max_tokens: 1024 },
      warnings: [],
    })
    updateAgent.mockResolvedValue(updated)
    renderAt('/agents/agent-1')
    expect(await screen.findByRole('heading', { name: '需求分析助手' })).toBeInTheDocument()
    expect(screen.getByLabelText('温度')).toHaveValue(0.5)
    expect(screen.getByLabelText('思考强度')).toBeInTheDocument()
    expect(screen.getByLabelText('上下文长度')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('对话模型'), noTempModel.id)
    expect(screen.queryByLabelText('温度')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('思考强度')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('上下文长度')).not.toBeInTheDocument()
    expect(screen.getByText('当前模型不支持温度')).toBeInTheDocument()

    await waitFor(() => expect(updateAgent).toHaveBeenCalledTimes(1), { timeout: 2000 })
    const firstCall = updateAgent.mock.calls[0]!
    const payload = firstCall[1]
    expect(firstCall[2]).toBe(2)
    expect(payload.model_id).toBe(noTempModel.id)
    expect(payload.model_params).toEqual({ max_tokens: 1024 })
  })

  it('stops autosave on version conflict and reloads the latest configuration on demand', async () => {
    const user = userEvent.setup()
    updateAgent.mockRejectedValueOnce(
      new ApiError(409, 'CONFLICT', '智能体版本已变化', undefined, {
        field: 'version',
        current: 3,
      }),
    )
    renderAt('/agents/agent-1')
    expect(await screen.findByRole('heading', { name: '需求分析助手' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('智能体说明'), { target: { value: '本地修改' } })

    expect(
      await screen.findByText('配置已在其他页面更新', {}, { timeout: 2000 }),
    ).toBeInTheDocument()
    expect(updateAgent).toHaveBeenCalledTimes(1)
    await new Promise((resolve) => setTimeout(resolve, 560))
    expect(updateAgent).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: '版本冲突' })).toBeDisabled()

    getAgent.mockResolvedValueOnce(
      makeAgent({ name: '服务端最新名称', description: '服务端说明', version: 3 }),
    )
    await user.click(screen.getByRole('button', { name: '加载最新配置' }))
    await waitFor(() => expect(screen.getByLabelText('智能体名称')).toHaveValue('服务端最新名称'))
    expect(screen.queryByText('配置已在其他页面更新')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '已保存' })).toBeInTheDocument()
  })

  it('enforces at most ten knowledge bases and saves the selected bindings', async () => {
    const elevenKbs = Array.from({ length: 11 }, (_, index) => makeKb(index + 1))
    listKbs.mockResolvedValue({ items: elevenKbs, next_cursor: null } as never)
    getAgent.mockResolvedValue(
      makeAgent({
        kb_ids: elevenKbs.slice(0, 9).map((kb) => kb.id),
      }),
    )
    updateAgent.mockImplementation(async (_id, _body, version) =>
      makeAgent({
        kb_ids: elevenKbs.slice(0, 10).map((kb) => kb.id),
        version: (version ?? 2) + 1,
      }),
    )
    const user = userEvent.setup()
    renderAt('/agents/agent-1')
    expect(await screen.findByRole('heading', { name: '需求分析助手' })).toBeInTheDocument()
    expect(await screen.findByText('已选 9/10')).toBeInTheDocument()
    const tenth = await screen.findByRole('checkbox', { name: /知识库 10/ })
    const eleventh = screen.getByRole('checkbox', { name: /知识库 11/ })
    expect(eleventh).not.toBeDisabled()

    await user.click(tenth)
    expect(screen.getByText('已选 10/10')).toBeInTheDocument()
    expect(eleventh).toBeDisabled()
    expect(within(screen.getByLabelText('已选知识库')).getByText('知识库 10')).toBeInTheDocument()

    await waitFor(() => expect(updateAgent).toHaveBeenCalledTimes(1), { timeout: 2000 })
    const payload = updateAgent.mock.calls[0]![1]
    expect(payload.kb_ids).toHaveLength(10)
    expect(payload.kb_ids).toContain('kb-10')
    expect(payload.kb_ids).not.toContain('kb-11')

    await user.click(screen.getByRole('button', { name: '移除知识库 知识库 1' }))
    expect(screen.getByText('已选 9/10')).toBeInTheDocument()
    expect(eleventh).not.toBeDisabled()
  })

  it('binds a skill, tool and MCP service through the agent detail UI', async () => {
    const user = userEvent.setup()
    getAgent.mockResolvedValue(makeAgent({ model_id: noTempModel.id }))
    updateAgent.mockImplementation(async (_id, body, version) =>
      makeAgent({
        model_id: noTempModel.id,
        skill_ids: body.skill_ids ?? [],
        tool_ids: body.tool_ids ?? [],
        mcp_ids: body.mcp_ids ?? [],
        version: (version ?? 2) + 1,
      }),
    )
    renderAt('/agents/agent-1')
    expect(await screen.findByRole('heading', { name: '需求分析助手' })).toBeInTheDocument()
    await user.click(await screen.findByRole('checkbox', { name: '绑定技能 验收技能' }))
    await user.click(screen.getByRole('checkbox', { name: '绑定工具 服务状态工具' }))
    await user.click(screen.getByRole('checkbox', { name: '绑定 MCP 本地 MCP' }))
    await waitFor(() => expect(updateAgent).toHaveBeenCalled(), { timeout: 2000 })
    const payload = updateAgent.mock.calls.at(-1)![1]
    expect(payload.skill_ids).toEqual(['skill-1'])
    expect(payload.tool_ids).toEqual(['tool-1'])
    expect(payload.mcp_ids).toEqual(['mcp-1'])
  })

  it('deletes the agent after confirmation and returns to the list', async () => {
    const user = userEvent.setup()
    removeAgent.mockResolvedValue(undefined as never)
    listAgents.mockResolvedValue({ items: [], next_cursor: null } as never)
    renderAt('/agents/agent-1')
    expect(await screen.findByRole('heading', { name: '需求分析助手' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /删除智能体/ }))
    await screen.findByRole('dialog')
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(/历史对话与成果会保留原智能体名称快照/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(removeAgent).toHaveBeenCalledWith('agent-1'))
    expect(await screen.findByText('智能体「需求分析助手」已删除')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: '我的智能体' })).toBeInTheDocument(),
    )
  })

  it('shows an error state for a missing agent', async () => {
    getAgent.mockRejectedValueOnce(new ApiError(404, 'NOT_FOUND', '智能体不存在或无权访问'))
    renderAt('/agents/missing')
    expect(await screen.findByText(/智能体不存在或无权访问/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '返回我的智能体' })).toHaveAttribute('href', '/agents')
  })

  it('keeps edits made while a save is in flight dirty and schedules a follow-up save', async () => {
    const pending = deferred<Agent>()
    updateAgent.mockImplementationOnce(() => pending.promise)
    updateAgent.mockResolvedValueOnce(
      makeAgent({ description: '第二次修改', version: 4, warnings: [] }),
    )
    renderAt('/agents/agent-1')
    expect(await screen.findByRole('heading', { name: '需求分析助手' })).toBeInTheDocument()
    const desc = screen.getByLabelText('智能体说明')
    fireEvent.change(desc, { target: { value: '第一次修改' } })
    await waitFor(() => expect(updateAgent).toHaveBeenCalledTimes(1), { timeout: 2000 })

    fireEvent.change(desc, { target: { value: '第二次修改' } })
    expect(screen.getByRole('button', { name: /保存中/ })).toBeDisabled()
    pending.resolve(makeAgent({ description: '第一次修改', version: 3, warnings: [] }))
    await waitFor(() => expect(updateAgent).toHaveBeenCalledTimes(2), { timeout: 2500 })
    expect(screen.getByLabelText('智能体说明')).toHaveValue('第二次修改')
    expect(updateAgent.mock.calls[1]![2]).toBe(3)
    await waitFor(() => expect(screen.getByRole('button', { name: '已保存' })).toBeInTheDocument())
  })
})

describe('AgentDetailPage prompt template binding', () => {
  const versionItems = [
    {
      version: 5,
      created_at: '2026-12-22T08:00:00.000Z',
      is_current: true,
      name: '周报模板',
      preview: '请围绕 {{topic}} 输出周报（v5）。',
    },
    {
      version: 3,
      created_at: '2026-12-21T08:00:00.000Z',
      is_current: false,
      name: '周报模板',
      preview: '请围绕 {{topic}} 输出周报（v3）。',
    },
  ]

  it('binds an enabled prompt template with its latest version and shows version history', async () => {
    const user = userEvent.setup()
    const bound = makeAgent({
      prompt_id: 'prompt-1',
      prompt_version: 5,
      prompt_latest_version: 5,
      version: 3,
    })
    listVersions.mockResolvedValue({ items: versionItems, next_cursor: null } as never)
    getVersion.mockResolvedValue({
      version: 5,
      created_at: '2026-12-22T08:00:00.000Z',
      is_current: true,
      name: '周报模板',
      description: '按主题生成周报',
      content: '请围绕 {{topic}} 输出周报（v5 完整正文）。',
    } as never)
    updateAgent.mockResolvedValue(bound)
    getAgent.mockResolvedValue(makeAgent())
    renderAt('/agents/agent-1')
    expect(await screen.findByRole('heading', { name: '需求分析助手' })).toBeInTheDocument()

    const select = await screen.findByLabelText('提示词模板')
    expect(select).toHaveValue('')
    await user.selectOptions(select, 'prompt-1')

    await waitFor(() =>
      expect(updateAgent).toHaveBeenCalledWith(
        'agent-1',
        { prompt_id: 'prompt-1', prompt_version: 5 },
        2,
      ),
    )
    expect(await screen.findByText(/已绑定 v5 · 模板现有 v5/)).toBeInTheDocument()
    expect(screen.getByText('已是最新版本')).toBeInTheDocument()
    expect(listVersions).toHaveBeenCalledWith('prompt-1')
    expect(getVersion).toHaveBeenCalledWith('prompt-1', 5)
    expect(
      within(await screen.findByLabelText('提示词模板版本列表')).getByText('当前版本'),
    ).toBeInTheDocument()
    expect(
      await screen.findByText('请围绕 {{topic}} 输出周报（v5 完整正文）。'),
    ).toBeInTheDocument()
  })

  it('shows the stale prompt version and upgrades explicitly after confirmation', async () => {
    const user = userEvent.setup()
    const stale = makeAgent({
      prompt_id: 'prompt-1',
      prompt_version: 3,
      prompt_latest_version: 5,
      version: 4,
    })
    const upgraded = makeAgent({
      prompt_id: 'prompt-1',
      prompt_version: 5,
      prompt_latest_version: 5,
      version: 5,
    })
    getAgent.mockResolvedValueOnce(stale).mockResolvedValue(upgraded)
    listVersions.mockResolvedValue({ items: versionItems, next_cursor: null } as never)
    getVersion.mockResolvedValue({
      version: 3,
      created_at: '2026-12-21T08:00:00.000Z',
      is_current: false,
      name: '周报模板',
      description: '按主题生成周报',
      content: '请围绕 {{topic}} 输出周报（v3）。',
    } as never)
    upgradePrompt.mockResolvedValue({ from: 3, to: 5 })

    renderAt('/agents/agent-1')
    expect(await screen.findByText(/已绑定 v3 · 模板现有 v5/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '升级到 v5' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/从 v3 升级到 v5/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '升级到 v5' }))

    await waitFor(() => expect(upgradePrompt).toHaveBeenCalledWith('agent-1'))
    expect(await screen.findByText('已升级到 v5')).toBeInTheDocument()
    expect(await screen.findByText(/已绑定 v5 · 模板现有 v5/)).toBeInTheDocument()
    expect(screen.getByText('已是最新版本')).toBeInTheDocument()
  })

  it('unbinds the prompt template and reports binding failures inline', async () => {
    const user = userEvent.setup()
    getAgent.mockResolvedValue(
      makeAgent({
        prompt_id: 'prompt-1',
        prompt_version: 5,
        prompt_latest_version: 5,
      }),
    )
    listVersions.mockResolvedValue({ items: versionItems, next_cursor: null } as never)
    getVersion.mockResolvedValue({
      version: 5,
      created_at: '2026-12-22T08:00:00.000Z',
      is_current: true,
      name: '周报模板',
      description: '按主题生成周报',
      content: '请围绕 {{topic}} 输出周报（v5）。',
    } as never)
    updateAgent.mockRejectedValueOnce(new ApiError(404, 'NOT_FOUND', '提示词模板不存在或不可用'))
    renderAt('/agents/agent-1')
    expect(await screen.findByTestId('prompt-binding-status')).toHaveTextContent('已绑定 v5')
    const select = await screen.findByLabelText('提示词模板')
    await user.selectOptions(select, '')
    expect(await screen.findByText('提示词模板不存在或不可用')).toBeInTheDocument()
    expect(updateAgent).toHaveBeenCalledWith(
      'agent-1',
      { prompt_id: null, prompt_version: null },
      2,
    )
  })
})
