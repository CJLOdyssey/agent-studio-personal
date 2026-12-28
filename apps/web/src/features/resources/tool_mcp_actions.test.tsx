// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resourcesApi, type ResourceItem } from '../../api/endpoints'
import { ToastProvider } from '../../components/ui/toast'
import { ToolEditorModal } from './tool_editor_modal'
import { McpEditorModal } from './mcp_editor_modal'
import { resetEndpointsMock } from '../../test/endpoints_double'
import { resetAuthDouble } from '../../test/auth_context_double'

vi.mock('../../api/endpoints', async () => {
  const { endpointsMock } = await import('../../test/endpoints_double')
  return endpointsMock
})

const testResource = vi.mocked(resourcesApi.test)
const testTool = vi.mocked(resourcesApi.testTool)
const refreshMcpTools = vi.mocked(resourcesApi.refreshMcpTools)
const startMcpOAuth = vi.mocked(resourcesApi.startMcpOAuth)

function toolResource(): ResourceItem {
  return {
    id: 'tool-1',
    type: 'tool',
    name: '项目写入工具',
    description: '写入项目记录',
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
      auth_type: 'none',
      auth_location: null,
      auth_key_name: null,
      credential_configured: false,
      credential_hint: null,
      tool_definitions: [
        {
          name: 'create_item',
          description: '创建记录',
          method: 'POST',
          path: '/items',
          risk_level: 'side_effect',
          parameters_schema: { type: 'object', properties: {} },
        },
      ],
      last_test_status: 'untested',
      last_tested_at: null,
      last_error_code: null,
    },
  }
}

function mcpResource(): ResourceItem {
  return {
    id: 'mcp-1',
    type: 'mcp',
    name: '知识检索服务',
    description: '内部 MCP',
    content: null,
    status: 'enabled',
    tool: null,
    reference_count: 0,
    version: 1,
    created_at: '2026-12-23T01:00:00.000Z',
    updated_at: '2026-12-23T02:00:00.000Z',
    mcp: {
      transport: 'streamable_http',
      url: 'https://mcp.example.com/mcp',
      auth_type: 'oauth2',
      auth_location: 'header',
      auth_key_name: 'Authorization',
      credential_configured: false,
      oauth_authorized: true,
      oauth_client_id: 'client-1',
      oauth_scopes: 'read',
      oauth_status: 'authorized',
      connection_status: 'connected',
      last_error_code: null,
      tools: [
        { name: 'kb_search', description: '检索', input_schema: { type: 'object' }, enabled: true },
      ],
    },
  }
}

beforeEach(() => {
  resetEndpointsMock()
  resetAuthDouble()
  vi.clearAllMocks()
})

afterEach(() => cleanup())

describe('tool and MCP test actions', () => {
  it('runs real connection and tool call tests from the tool modal', async () => {
    testResource.mockResolvedValue({
      ok: true,
      duration_ms: 12,
      tools_count: 1,
      summary: '配置校验通过',
    })
    testTool.mockResolvedValue({
      ok: true,
      duration_ms: 18,
      tools_count: 1,
      summary: '{"ok":true}',
      truncated: false,
    })
    const user = userEvent.setup()
    render(
      <ToastProvider>
        <ToolEditorModal
          open
          mode="edit"
          resource={toolResource()}
          onClose={() => undefined}
          onSaved={() => undefined}
        />
      </ToastProvider>,
    )
    await user.click(screen.getByRole('button', { name: '测试连接' }))
    await waitFor(() => expect(testTool).toHaveBeenCalledWith('tool-1', {}))
    expect(testResource).not.toHaveBeenCalled()
    expect(await screen.findByText(/测试通过 · 18 ms/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '测试调用' }))
    await waitFor(() =>
      expect(testTool).toHaveBeenCalledWith('tool-1', { tool_name: 'create_item', arguments: {} }),
    )
    expect(await screen.findByText(/测试通过 · 18 ms/)).toBeInTheDocument()
  })

  it('refreshes MCP tools and exposes OAuth authorization entry', async () => {
    testResource.mockResolvedValue({ ok: true, duration_ms: 25, tools_count: 2, server_name: 'kb' })
    refreshMcpTools.mockResolvedValue(mcpResource())
    startMcpOAuth.mockResolvedValue({
      authorization_url: 'https://auth.example.com/oauth',
      expires_at: '2026-12-23T08:00:00.000Z',
    })
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })
    const user = userEvent.setup()
    render(
      <ToastProvider>
        <McpEditorModal
          open
          mode="edit"
          resource={mcpResource()}
          onClose={() => undefined}
          onSaved={() => undefined}
        />
      </ToastProvider>,
    )
    await user.click(screen.getByRole('button', { name: '测试连接' }))
    await waitFor(() => expect(testResource).toHaveBeenCalledWith('mcp-1'))
    expect(await screen.findByText(/连接测试通过 · 25 ms · 服务：kb/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '刷新工具' }))
    await waitFor(() => expect(refreshMcpTools).toHaveBeenCalledWith('mcp-1'))
    expect(await screen.findByText(/已刷新工具列表，共发现 1 个工具/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'OAuth 授权' }))
    await waitFor(() => expect(startMcpOAuth).toHaveBeenCalledWith('mcp-1'))
    expect(await screen.findByText(/已生成 OAuth 授权链接/)).toBeInTheDocument()
    vi.unstubAllGlobals()
  })
})
