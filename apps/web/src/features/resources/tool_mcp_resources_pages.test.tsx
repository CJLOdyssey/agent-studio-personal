// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router'
import { ToastProvider } from '../../components/ui/toast'
import { resourcesApi, type ResourceItem } from '../../api/endpoints'
import { ResourcesPage } from './resources_page'
import { resetEndpointsMock } from '../../test/endpoints_double'
import { resetAuthDouble } from '../../test/auth_context_double'

vi.mock('../../api/endpoints', async () => {
  const { endpointsMock } = await import('../../test/endpoints_double')
  return endpointsMock
})

const listResources = vi.mocked(resourcesApi.list)
const createResource = vi.mocked(resourcesApi.create)
const updateResource = vi.mocked(resourcesApi.update)
const bulkResources = vi.mocked(resourcesApi.bulk)

function makeTool(overrides: Partial<ResourceItem> = {}): ResourceItem {
  return {
    id: 'tool-1',
    type: 'tool',
    name: '天气查询',
    description: '查询城市天气',
    content: null,
    status: 'enabled',
    mcp: null,
    reference_count: 1,
    version: 2,
    created_at: '2026-12-23T01:00:00.000Z',
    updated_at: '2026-12-23T02:00:00.000Z',
    tool: {
      tool_kind: 'custom',
      source_type: 'manual',
      source_url: null,
      base_url: 'https://api.example.com',
      openapi_schema: null,
      builtin_adapter: null,
      auth_type: 'api_key',
      auth_location: 'header',
      auth_key_name: 'X-API-Key',
      credential_configured: true,
      credential_hint: '••••1234',
      tool_definitions: [
        {
          name: 'get_weather',
          description: '查询指定城市天气',
          method: 'GET',
          path: '/weather',
          risk_level: 'read_only',
          parameters_schema: { type: 'object', properties: {} },
        },
      ],
      last_test_status: 'untested',
      last_tested_at: null,
      last_error_code: null,
    },
    ...overrides,
  }
}

function makeMcp(overrides: Partial<ResourceItem> = {}): ResourceItem {
  return {
    id: 'mcp-1',
    type: 'mcp',
    name: '知识检索服务',
    description: '内部 MCP 服务',
    content: null,
    status: 'enabled',
    tool: null,
    reference_count: 0,
    version: 1,
    created_at: '2026-12-23T03:00:00.000Z',
    updated_at: '2026-12-23T04:00:00.000Z',
    mcp: {
      transport: 'streamable_http',
      url: 'https://mcp.example.com/mcp',
      auth_type: 'api_key',
      auth_location: 'header',
      auth_key_name: 'Authorization',
      credential_configured: true,
      credential_hint: '••••9876',
      oauth_client_id: null,
      oauth_scopes: null,
      oauth_authorized: false,
      connection_status: 'pending',
      oauth_status: 'not_required',
      server_name: null,
      server_protocol_version: null,
      last_connected_at: null,
      last_error_code: null,
      tools: [
        {
          name: 'search_docs',
          description: '检索内部文档',
          input_schema: { type: 'object' },
          enabled: true,
        },
      ],
      tools_cached_at: null,
    },
    ...overrides,
  }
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
            <Route path="/resources" element={<ResourcesPage />} />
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
  listResources.mockResolvedValue({ items: [makeTool(), makeMcp()] } as never)
})

afterEach(() => {
  cleanup()
})

describe('ResourcesPage tools and MCP', () => {
  it('lists tools with real metadata, searches by endpoint and creates a custom tool', async () => {
    const user = userEvent.setup()
    createResource.mockResolvedValueOnce(
      makeTool({
        id: 'tool-new',
        name: '发货查询',
        description: null,
        tool: {
          ...makeTool().tool!,
          base_url: 'https://logistics.example.com',
          auth_type: 'none',
          auth_location: null,
          auth_key_name: null,
          credential_configured: false,
          credential_hint: null,
          tool_definitions: [
            {
              name: 'track_order',
              description: '查询物流轨迹',
              method: 'GET',
              path: '/track',
              risk_level: 'read_only',
              parameters_schema: { type: 'object', properties: {} },
            },
          ],
        },
      }) as never,
    )
    renderAt('/resources?tab=tools')
    await screen.findByText('天气查询')
    expect(screen.getByRole('tab', { name: /^工具/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('自定义工具 · 1 个工具 · API Key 已配置')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '新建工具' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('工具名称'), '发货查询')
    await user.click(within(dialog).getByRole('radio', { name: /自定义工具/ }))
    await user.type(within(dialog).getByLabelText('工具 Base URL'), 'https://logistics.example.com')
    await user.type(within(dialog).getByLabelText('工具 1 名称'), 'track_order')
    await user.type(within(dialog).getByLabelText('工具 1 说明'), '查询物流轨迹')
    await user.clear(within(dialog).getByLabelText('工具 1 路径'))
    await user.type(within(dialog).getByLabelText('工具 1 路径'), '/track')
    await user.click(within(dialog).getByRole('button', { name: '创建工具' }))

    await waitFor(() => {
      expect(createResource).toHaveBeenCalledWith({
        type: 'tool',
        name: '发货查询',
        description: null,
        tool_kind: 'custom',
        auth: { type: 'none' },
        source_type: 'manual',
        base_url: 'https://logistics.example.com',
        tools: [
          {
            name: 'track_order',
            description: '查询物流轨迹',
            method: 'GET',
            path: '/track',
            parameters_schema: { type: 'object', properties: {} },
          },
        ],
      })
    })
    expect(await screen.findByText('已创建工具「发货查询」')).toBeInTheDocument()
  })

  it('creates an OpenAPI tool from pasted YAML and validates missing schema inline', async () => {
    const user = userEvent.setup()
    const created = makeTool({ id: 'tool-openapi', name: '搜索接口' })
    createResource.mockResolvedValueOnce(created as never)
    renderAt('/resources?tab=tools')
    await screen.findByText('天气查询')
    await user.click(screen.getByRole('button', { name: '新建工具' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('工具名称'), '搜索接口')
    await user.click(within(dialog).getByRole('radio', { name: /OpenAPI 工具/ }))
    await user.selectOptions(within(dialog).getByLabelText('工具鉴权方式'), 'none')
    await user.click(within(dialog).getByRole('button', { name: '创建工具' }))
    expect(within(dialog).getByText('请粘贴 OpenAPI / Swagger 文档内容')).toBeInTheDocument()
    expect(createResource).not.toHaveBeenCalled()

    const yaml =
      'openapi: 3.0.3\ninfo:\n  title: Search\n  version: 1.0.0\npaths:\n  /search:\n    get:\n      operationId: search\n      responses:\n        "200":\n          description: ok\n'
    await user.click(within(dialog).getByLabelText('OpenAPI 文档内容'))
    await user.paste(yaml)
    await user.click(within(dialog).getByRole('button', { name: '创建工具' }))
    await waitFor(() => {
      expect(createResource).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'tool',
          name: '搜索接口',
          tool_kind: 'http_api',
          source_type: 'openapi_paste',
          schema_text: yaml,
          auth: { type: 'none' },
        }),
      )
    })
  })

  it('edits a tool with optimistic locking and keeps existing credentials when value is blank', async () => {
    const user = userEvent.setup()
    updateResource.mockResolvedValueOnce(makeTool({ name: '天气查询 Pro', version: 3 }) as never)
    renderAt('/resources?tab=tools')
    await screen.findByText('天气查询')
    await user.click(screen.getByRole('button', { name: /编辑工具.*天气查询/ }))
    const dialog = await screen.findByRole('dialog')
    const name = within(dialog).getByLabelText('工具名称')
    await user.clear(name)
    await user.type(name, '天气查询 Pro')
    expect(within(dialog).getByLabelText('工具凭据')).toHaveValue('')
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }))
    await waitFor(() => {
      expect(updateResource).toHaveBeenCalledWith(
        'tool-1',
        expect.objectContaining({
          name: '天气查询 Pro',
          status: 'enabled',
          tool: expect.objectContaining({
            base_url: 'https://api.example.com',
            auth: { type: 'api_key', location: 'header', key_name: 'X-API-Key' },
          }),
        }),
        2,
      )
    })
  })

  it('renders MCP pending state, blocks MCP batch status actions and creates an MCP service', async () => {
    const user = userEvent.setup()
    const created = makeMcp({
      id: 'mcp-new',
      name: '工单服务',
      description: null,
      version: 1,
      mcp: { ...makeMcp().mcp!, tools: [], credential_configured: true },
    })
    createResource.mockResolvedValueOnce(created as never)
    renderAt('/resources?tab=mcp')
    await screen.findByText('知识检索服务')
    expect(screen.getByText('待连接')).toBeInTheDocument()
    expect(screen.getByText('MCP · 待连接 · 1 个工具')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '批量管理' }))
    await user.click(screen.getByLabelText('全选当前列表'))
    expect(screen.getByRole('button', { name: '批量启用' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '批量停用' })).toBeDisabled()
    expect(screen.getByText('MCP 连接状态由真实连接维护，不支持批量启停')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '退出批量管理' }))

    await user.click(screen.getByRole('button', { name: '新建MCP 服务' }))
    const dialog = await screen.findByRole('dialog')
    const mcpUrlInput = within(dialog).getByLabelText('MCP 服务地址')
    expect(mcpUrlInput).toHaveValue('')
    expect(mcpUrlInput).toHaveAttribute('placeholder', '请输入 MCP 服务地址（HTTPS）')
    expect(mcpUrlInput.getAttribute('placeholder')).not.toContain('example.com')
    await user.type(within(dialog).getByLabelText('MCP 服务名称'), '工单服务')
    await user.type(mcpUrlInput, 'https://mcp.example.com/mcp')
    await user.selectOptions(within(dialog).getByLabelText('MCP 鉴权方式'), 'api_key')
    await user.type(within(dialog).getByLabelText('MCP API Key'), 'mcp-secret')
    await user.click(within(dialog).getByRole('button', { name: '创建 MCP 服务' }))
    await waitFor(() => {
      expect(createResource).toHaveBeenCalledWith({
        type: 'mcp',
        name: '工单服务',
        description: null,
        transport: 'streamable_http',
        url: 'https://mcp.example.com/mcp',
        auth: {
          type: 'api_key',
          location: 'header',
          key_name: 'Authorization',
          value: 'mcp-secret',
        },
      })
    })
  })

  it('edits an MCP service, shows pending notice and toggles cached tool availability', async () => {
    const user = userEvent.setup()
    updateResource.mockResolvedValueOnce(makeMcp({ version: 2 }) as never)
    renderAt('/resources?tab=mcp')
    await screen.findByText('知识检索服务')
    await user.click(screen.getByRole('button', { name: /编辑MCP 服务.*知识检索服务/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/连接状态：待连接/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('checkbox'))
    await user.click(within(dialog).getByRole('button', { name: '保存修改' }))
    await waitFor(() => {
      expect(updateResource).toHaveBeenCalledWith(
        'mcp-1',
        expect.objectContaining({
          name: '知识检索服务',
          mcp: expect.objectContaining({
            transport: 'streamable_http',
            url: 'https://mcp.example.com/mcp',
            auth: { type: 'api_key', location: 'header', key_name: 'Authorization' },
            tools: [{ name: 'search_docs', enabled: false }],
          }),
        }),
        1,
      )
    })
  })

  it('shows MCP validation errors from bulk status or creation without faking success', async () => {
    const user = userEvent.setup()
    bulkResources.mockRejectedValueOnce(new Error('MCP 不支持批量启停'))
    listResources.mockResolvedValue({ items: [makeMcp()] } as never)
    renderAt('/resources?tab=mcp')
    await screen.findByText('知识检索服务')
    await user.click(screen.getByRole('button', { name: '新建MCP 服务' }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText('MCP 服务名称'), '无地址服务')
    await user.click(within(dialog).getByRole('button', { name: '创建 MCP 服务' }))
    expect(within(dialog).getByText('请填写 MCP 服务 HTTPS 地址')).toBeInTheDocument()
    expect(createResource).not.toHaveBeenCalled()
  })
})
