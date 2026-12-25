import {
  analyzePromptTemplate,
  PROMPT_CONTENT_MAX_CHARS,
  RESOURCE_DESCRIPTION_MAX_CHARS,
  RESOURCE_NAME_MAX_CHARS,
  SKILL_CONTENT_MAX_CHARS,
  type PromptVariableStat,
} from '@agentstudio/contracts'
import { ApiError } from '../../auth_store'
import type { ResourceItem } from '../../api/endpoints'

export type ContentResourceType = 'skill' | 'prompt'
export type ResourceType = 'skill' | 'prompt' | 'tool' | 'mcp'
export type ResourceTabKey = 'skills' | 'prompts' | 'tools' | 'mcp'
export type ResourceStatus = 'enabled' | 'disabled'

export interface ResourceTab {
  key: ResourceTabKey
  type: ResourceType
  label: string
  singular: string
  title: string
  description: string
  emptyTitle: string
  emptyDescription: string
  contentLabel: string
  contentPlaceholder: string
}

export const RESOURCE_TABS: ResourceTab[] = [
  {
    key: 'skills',
    type: 'skill',
    label: '技能',
    singular: '技能',
    title: '资源库',
    description: '管理可复用的技能、提示词、工具与 MCP 服务，在智能体中按需引用。',
    emptyTitle: '还没有技能',
    emptyDescription: '把处理步骤沉淀为可复用的技能，供智能体在对话中引用。',
    contentLabel: '技能内容',
    contentPlaceholder: '描述技能的执行步骤、输入输出约定与注意事项…',
  },
  {
    key: 'prompts',
    type: 'prompt',
    label: '提示词',
    singular: '提示词',
    title: '资源库',
    description: '管理可复用的技能、提示词、工具与 MCP 服务，在智能体中按需引用。',
    emptyTitle: '还没有提示词',
    emptyDescription: '沉淀可复用的系统提示词，使用 {{变量}} 标记每次使用时需要填写的内容。',
    contentLabel: '提示词内容',
    contentPlaceholder: '例如：请围绕 {{topic}} 为 {{audience}} 输出一份结构清晰的提纲。',
  },
  {
    key: 'tools',
    type: 'tool',
    label: '工具',
    singular: '工具',
    title: '资源库',
    description: '管理可复用的技能、提示词、工具与 MCP 服务，在智能体中按需引用。',
    emptyTitle: '还没有工具',
    emptyDescription: '接入内置工具、代码沙箱、OpenAPI 或自定义 HTTP 工具，供智能体按需调用。',
    contentLabel: '',
    contentPlaceholder: '',
  },
  {
    key: 'mcp',
    type: 'mcp',
    label: 'MCP 服务',
    singular: 'MCP 服务',
    title: '资源库',
    description: '管理可复用的技能、提示词、工具与 MCP 服务，在智能体中按需引用。',
    emptyTitle: '还没有 MCP 服务',
    emptyDescription: '登记外部 MCP 服务端点与鉴权配置，待连接测试通过后可绑定到智能体。',
    contentLabel: '',
    contentPlaceholder: '',
  },
]

export function resourceTabByType(type: ResourceType): ResourceTab {
  return RESOURCE_TABS.find((tab) => tab.type === type) ?? RESOURCE_TABS[0]!
}

export function resourceTabByKey(key: string | null): ResourceTab {
  return RESOURCE_TABS.find((tab) => tab.key === key) ?? RESOURCE_TABS[0]!
}

export function resourceLabel(type: ResourceType): string {
  if (type === 'skill') return '技能'
  if (type === 'prompt') return '提示词'
  if (type === 'tool') return '工具'
  return 'MCP 服务'
}

export interface ResourceFormValues {
  name: string
  description: string
  content: string
  status: ResourceStatus
}

export interface ResourceFormErrors {
  name?: string
  description?: string
  content?: string
}

function charLength(value: string): number {
  return Array.from(value).length
}

function hasControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function validateResourceForm(
  type: ContentResourceType,
  values: ResourceFormValues,
): ResourceFormErrors {
  const errors: ResourceFormErrors = {}
  const name = values.name.normalize('NFC').trim()
  if (name.length === 0) {
    errors.name = '请输入资源名称'
  } else if (charLength(name) > RESOURCE_NAME_MAX_CHARS) {
    errors.name = `名称不能超过 ${RESOURCE_NAME_MAX_CHARS} 个字符`
  } else if (hasControlChar(name)) {
    errors.name = '名称不能包含控制字符'
  }

  const description = values.description.trim()
  if (charLength(description) > RESOURCE_DESCRIPTION_MAX_CHARS) {
    errors.description = `说明不能超过 ${RESOURCE_DESCRIPTION_MAX_CHARS} 个字符`
  }

  const label = type === 'skill' ? '技能内容' : '提示词内容'
  const max = type === 'skill' ? SKILL_CONTENT_MAX_CHARS : PROMPT_CONTENT_MAX_CHARS
  if (values.content.trim().length === 0) {
    errors.content = `请输入${label}`
  } else if (charLength(values.content) > max) {
    errors.content = `${label}不能超过 ${max} 个字符`
  } else if (type === 'prompt') {
    const analysis = analyzePromptTemplate(values.content)
    if (!analysis.ok) errors.content = analysis.issue.message
  }
  return errors
}

export function hasFormErrors(errors: ResourceFormErrors): boolean {
  return Boolean(errors.name || errors.description || errors.content)
}

export function promptVariables(content: string): PromptVariableStat[] {
  const analysis = analyzePromptTemplate(content)
  return analysis.ok ? analysis.variables : []
}

export const TOOL_KIND_LABELS: Record<string, string> = {
  builtin: '内置工具',
  sandbox: '沙箱工具',
  http_api: 'OpenAPI 工具',
  custom: '自定义工具',
}

export function toolAuthLabel(tool: NonNullable<ResourceItem['tool']>): string {
  if (tool.auth_type === 'none') return '无需鉴权'
  if (tool.auth_type === 'api_key') {
    return tool.credential_configured ? 'API Key 已配置' : 'API Key 未配置'
  }
  return tool.credential_configured ? 'Bearer 已配置' : 'Bearer 未配置'
}

export function mcpConnectionLabel(status: string): string {
  if (status === 'connected') return '已连接'
  if (status === 'error') return '连接异常'
  return '待连接'
}

export function resourceMeta(resource: ResourceItem): string {
  if (resource.type === 'skill') return '技能包 · SKILL.md'
  if (resource.type === 'prompt') {
    const variables = promptVariables(resource.content ?? '')
    return variables.length > 0 ? `系统提示词 · ${variables.length} 个变量` : '系统提示词'
  }
  if (resource.type === 'tool') {
    const tool = resource.tool
    if (!tool) return '工具配置缺失'
    const kindLabel = TOOL_KIND_LABELS[tool.tool_kind] ?? '工具'
    return `${kindLabel} · ${tool.tool_definitions.length} 个工具 · ${toolAuthLabel(tool)}`
  }
  const mcp = resource.mcp
  if (!mcp) return 'MCP 配置缺失'
  return `MCP · ${mcpConnectionLabel(mcp.connection_status)} · ${mcp.tools.length} 个工具`
}

export function resourceMatchesQuery(resource: ResourceItem, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return true
  const parts: Array<string | null | undefined> = [
    resource.name,
    resource.description,
    resource.content,
  ]
  if (resource.tool) {
    parts.push(
      resource.tool.tool_kind,
      resource.tool.base_url,
      resource.tool.source_url,
      ...resource.tool.tool_definitions.flatMap((item) => [item.name, item.description, item.path]),
    )
  }
  if (resource.mcp) {
    parts.push(
      resource.mcp.url,
      resource.mcp.server_name,
      ...resource.mcp.tools.flatMap((item) => [item.name, item.description]),
    )
  }
  return parts.join('\n').toLowerCase().includes(query)
}

export function resourceAvatarText(name: string): string {
  return Array.from(name.trim())[0] ?? '资'
}

const RESOURCE_ERROR_FALLBACKS: Record<string, string> = {
  duplicate: '同类资源中已存在同名项，请更换名称',
  required: '此项为必填',
  too_long: '内容超出长度限制',
  invalid_chars: '包含非法字符',
  invalid_value: '取值不正确',
  unsupported_type: '不支持的资源类型',
  unsupported_field: '该资源类型不支持此配置项',
  immutable: '资源类型创建后不可修改',
  mismatch: '版本参数不一致',
  empty: '至少提供一个可更新字段',
}

export function resourceFieldError(error: unknown, field: string): string | null {
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) return null
  const issue = error.details.find(
    (item): item is { field: string; reason: string; message?: unknown } =>
      typeof item === 'object' &&
      item !== null &&
      'field' in item &&
      'reason' in item &&
      (item as { field?: unknown }).field === field &&
      typeof (item as { reason?: unknown }).reason === 'string',
  )
  if (!issue) return null
  if (typeof issue.message === 'string' && issue.message.trim().length > 0) return issue.message
  return RESOURCE_ERROR_FALLBACKS[issue.reason] ?? null
}

export function isVersionConflict(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    typeof error.details === 'object' &&
    error.details !== null &&
    (error.details as { field?: unknown }).field === 'version'
  )
}

export function sortResourcesForDisplay(items: ResourceItem[]): ResourceItem[] {
  return [...items].sort((a, b) => {
    const timeCompare = new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
    if (timeCompare !== 0 && Number.isFinite(timeCompare)) return timeCompare
    return b.id.localeCompare(a.id)
  })
}
