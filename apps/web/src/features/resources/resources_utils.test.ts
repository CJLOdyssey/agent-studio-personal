import { describe, expect, it } from 'vitest'
import { ApiError } from '../../auth_store'
import type { ResourceItem } from '../../api/endpoints'
import {
  hasFormErrors,
  isVersionConflict,
  mcpConnectionLabel,
  promptVariables,
  resourceAvatarText,
  resourceFieldError,
  resourceLabel,
  resourceMatchesQuery,
  resourceMeta,
  resourceTabByKey,
  resourceTabByType,
  toolAuthLabel,
  validateResourceForm,
} from './resources_utils'

const item = (value: Record<string, unknown>) => value as unknown as ResourceItem
const form = (name: string, description: string, content: string) => ({
  name,
  description,
  content,
  status: 'enabled' as const,
})

describe('resource form validation', () => {
  it('validates names, descriptions and content limits for skills and prompts', () => {
    expect(validateResourceForm('skill', form('  ', '', '步骤'))).toEqual({
      name: '请输入资源名称',
    })
    expect(validateResourceForm('skill', form('a'.repeat(31), 'x'.repeat(201), ' '))).toEqual({
      name: '名称不能超过 30 个字符',
      description: '说明不能超过 200 个字符',
      content: '请输入技能内容',
    })
    expect(validateResourceForm('skill', form('bad\u0007name', '', 'ok'))).toEqual({
      name: '名称不能包含控制字符',
    })
    expect(validateResourceForm('skill', form('ok', '', 'x'.repeat(20001)))).toEqual({
      content: '技能内容不能超过 20000 个字符',
    })
    expect(validateResourceForm('prompt', form('ok', '', 'x'.repeat(8001)))).toEqual({
      content: '提示词内容不能超过 8000 个字符',
    })
  })

  it('validates prompt placeholders while allowing plain skill content', () => {
    expect(
      validateResourceForm('prompt', form('周报', '', '请围绕 {{topic}} 输出 {{ audience }} 提纲')),
    ).toEqual({})
    expect(validateResourceForm('prompt', form('周报', '', '未闭合 {{topic'))).toEqual({
      content: expect.stringContaining('缺少闭合'),
    })
    expect(validateResourceForm('prompt', form('周报', '', '重复 {{x}}'.repeat(21)))).toEqual({
      content: expect.stringContaining('超过单个变量最多出现 20 次'),
    })
    expect(validateResourceForm('skill', form('ok', '', '{{ broken'))).toEqual({})
  })

  it('exposes variable stats and form error helpers', () => {
    expect(promptVariables('{{topic}} / {{ topic }} / {{audience}}')).toEqual([
      { name: 'topic', count: 2 },
      { name: 'audience', count: 1 },
    ])
    expect(promptVariables('{{bad-name}}')).toEqual([])
    expect(hasFormErrors({})).toBe(false)
    expect(hasFormErrors({ content: 'x' })).toBe(true)
  })
})

describe('resource tabs and metadata labels', () => {
  it('maps tabs by type/key and falls back safely to the first tab', () => {
    expect(resourceTabByType('skill').key).toBe('skills')
    expect(resourceTabByType('mcp').key).toBe('mcp')
    expect(resourceTabByKey('prompts').type).toBe('prompt')
    expect(resourceTabByKey(null).key).toBe('skills')
    expect(resourceTabByKey('unknown').key).toBe('skills')
    expect(resourceLabel('tool')).toBe('工具')
    expect(resourceLabel('mcp')).toBe('MCP 服务')
  })

  it('describes skill, prompt, tool and MCP cards including missing nested data', () => {
    expect(resourceMeta(item({ type: 'skill' }))).toBe('技能包 · SKILL.md')
    expect(resourceMeta(item({ type: 'prompt', content: '{{a}} {{b}}' }))).toBe(
      '系统提示词 · 2 个变量',
    )
    expect(resourceMeta(item({ type: 'prompt', content: 'plain' }))).toBe('系统提示词')
    expect(resourceMeta(item({ type: 'tool', tool: null }))).toBe('工具配置缺失')
    expect(resourceMeta(item({ type: 'mcp', mcp: null }))).toBe('MCP 配置缺失')
    const tool = {
      tool_kind: 'custom',
      tool_definitions: [{ name: 'a' }],
      auth_type: 'api_key',
      credential_configured: false,
    }
    expect(resourceMeta(item({ type: 'tool', tool }))).toBe(
      '自定义工具 · 1 个工具 · API Key 未配置',
    )
    expect(
      resourceMeta(item({ type: 'mcp', mcp: { connection_status: 'pending', tools: [] } })),
    ).toBe('MCP · 待连接 · 0 个工具')
    expect(mcpConnectionLabel('connected')).toBe('已连接')
    expect(mcpConnectionLabel('error')).toBe('连接异常')
    expect(mcpConnectionLabel('pending')).toBe('待连接')
  })

  it('labels tool auth states for none, API key and bearer credentials', () => {
    expect(toolAuthLabel({ auth_type: 'none' } as never)).toBe('无需鉴权')
    expect(toolAuthLabel({ auth_type: 'api_key', credential_configured: true } as never)).toBe(
      'API Key 已配置',
    )
    expect(toolAuthLabel({ auth_type: 'api_key', credential_configured: false } as never)).toBe(
      'API Key 未配置',
    )
    expect(toolAuthLabel({ auth_type: 'bearer', credential_configured: true } as never)).toBe(
      'Bearer 已配置',
    )
    expect(toolAuthLabel({ auth_type: 'bearer', credential_configured: false } as never)).toBe(
      'Bearer 未配置',
    )
  })
})

describe('resource search and error mapping', () => {
  it('searches names, descriptions, tool definitions and MCP tool metadata case-insensitively', () => {
    const resource = item({
      type: 'tool',
      name: 'CRM 查询',
      description: '客服工具',
      content: null,
      tool: {
        tool_kind: 'custom',
        base_url: 'https://api.example.test',
        source_url: null,
        credential_configured: true,
        auth_type: 'none',
        tool_definitions: [{ name: 'lookup_order', description: '查询订单', path: '/orders' }],
      },
    })
    expect(resourceMatchesQuery(resource, '')).toBe(true)
    expect(resourceMatchesQuery(resource, '  crm ')).toBe(true)
    expect(resourceMatchesQuery(resource, 'LOOKUP_ORDER')).toBe(true)
    expect(resourceMatchesQuery(resource, '/orders')).toBe(true)
    expect(resourceMatchesQuery(resource, 'api.example.test')).toBe(true)
    expect(resourceMatchesQuery(resource, '不存在')).toBe(false)

    const mcp = item({
      type: 'mcp',
      name: '知识工具',
      description: null,
      content: null,
      mcp: {
        url: 'https://mcp.example.test/mcp',
        server_name: 'kb-server',
        connection_status: 'connected',
        tools: [{ name: 'search_docs', description: '搜索文档' }],
      },
    })
    expect(resourceMatchesQuery(mcp, 'search_docs')).toBe(true)
    expect(resourceMatchesQuery(mcp, 'kb-server')).toBe(true)
  })

  it('derives avatar text using Unicode code points', () => {
    expect(resourceAvatarText('😀技能')).toBe('😀')
    expect(resourceAvatarText('  知识')).toBe('知')
    expect(resourceAvatarText('   ')).toBe('资')
  })

  it('extracts field errors with backend messages and stable fallbacks', () => {
    expect(resourceFieldError(new Error('x'), 'name')).toBeNull()
    expect(resourceFieldError(new ApiError(400, 'BAD', 'x', undefined, []), 'name')).toBeNull()
    expect(
      resourceFieldError(
        new ApiError(409, 'CONFLICT', '重复', undefined, [
          { field: 'name', reason: 'duplicate', message: '  名称冲突  ' },
        ]),
        'name',
      ),
    ).toBe('  名称冲突  ')
    expect(
      resourceFieldError(
        new ApiError(409, 'CONFLICT', '重复', undefined, [{ field: 'name', reason: 'duplicate' }]),
        'name',
      ),
    ).toBe('同类资源中已存在同名项，请更换名称')
    expect(
      resourceFieldError(
        new ApiError(400, 'BAD', 'x', undefined, [{ field: 'name', reason: 'unknown' }]),
        'name',
      ),
    ).toBeNull()
  })

  it('recognizes resource version conflicts', () => {
    expect(
      isVersionConflict(new ApiError(409, 'CONFLICT', '版本冲突', undefined, { field: 'version' })),
    ).toBe(true)
    expect(
      isVersionConflict(new ApiError(409, 'CONFLICT', '重复', undefined, { field: 'name' })),
    ).toBe(false)
    expect(isVersionConflict(new Error('x'))).toBe(false)
  })
})
