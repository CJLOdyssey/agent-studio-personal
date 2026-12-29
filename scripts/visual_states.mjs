#!/usr/bin/env node
/**
 * 页面关键态（状态）的触发与采集。
 *
 * 默认屏只截「进入路由后的初态」，弹窗、深色主题、有数据的列表、视图切换这些
 * 需要额外入口才能到达的画面靠这里触发：注册表（screens.json）里每个关键态写一条，
 * `entry` 描述怎么进入；本脚本负责解释 entry、装夹具、逐步操作并记录失败。
 *
 * entry 字段（全部可选，组合使用）：
 *   local_storage  加载前写入的 localStorage 键值
 *   fixture        本脚本 STATE_FIXTURES 里的夹具名，按接口路径覆盖默认桩
 *   stub           内联覆盖的接口应答（按路径名精确匹配，优先于 fixture）
 *   steps          加载后的操作序列：{ click } / { wait_for } / { wait }
 *   ready          操作完成后等待出现的元素，用来确认真的进入了目标态
 *
 * 选择器写法：CSS 字符串，或 { role, name, exact? }（按可访问角色 + 名称定位，默认精确匹配）。
 * 触发失败不抛出中断整轮采集，而是写入该态的 errors，由调用方汇总判红。
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { BASE_URL, REGISTRY, preparePage } from './visual_screens.mjs'

const STEP_TIMEOUT_MS = 5000
export const ENTRY_KEYS = ['local_storage', 'fixture', 'stub', 'steps', 'ready']
export const STEP_KEYS = ['click', 'click_if_present', 'scroll_to', 'fill', 'wait_for', 'wait']

/**
 * 大体积数据夹具：放脚本里而不是 screens.json，避免注册表被样例数据淹没。
 * 形状与生成的接口类型一致，时间固定以保证两次采集字节一致。
 */
const STATE_PROVIDER = {
  id: 'provider-deepseek',
  name: 'DeepSeek',
  vendor_option: 'deepseek',
  alias: null,
  base_url: null,
  key_hint: 'sk-***',
  key_status: 'active',
  verified_at: '2026-12-02T00:00:00.000Z',
  model_count: 2,
  version: 1,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-02T00:00:00.000Z',
  affected_count: 0,
  default_model_id: 'm1',
}

const STATE_MODELS = [
  {
    id: 'm1',
    name: 'deepseek-chat',
    model_key: 'deepseek-chat',
    provider_id: 'provider-deepseek',
    type: 'chat',
    embedding_dim: null,
    capabilities: { context_window: 128000, max_output_tokens: 8192 },
    status: 'enabled',
    tested_at: '2026-12-02T00:00:00.000Z',
    created_at: '2026-12-02T00:00:00.000Z',
    updated_at: '2026-12-02T00:00:00.000Z',
  },
  {
    id: 'm2',
    name: 'qwen3-embedding',
    model_key: 'qwen3-embedding',
    provider_id: 'provider-deepseek',
    type: 'embedding',
    embedding_dim: 4096,
    capabilities: { max_tokens: 8192 },
    status: 'enabled',
    tested_at: '2026-12-03T00:00:00.000Z',
    created_at: '2026-12-03T00:00:00.000Z',
    updated_at: '2026-12-03T00:00:00.000Z',
  },
]

const STATE_SETTINGS = {
  theme: 'light',
  default_model_id: 'm1',
  global_instructions: '',
  memory_enabled: true,
  sensitive_filter_enabled: true,
  auto_cleanup_enabled: false,
  auto_cleanup_days: 180,
  monthly_token_budget: 1000000,
  budget_hard_limit: false,
  audit_retention_days: 180,
  version: 1,
  updated_at: '2026-12-02T00:00:00.000Z',
}

const CONFIGURED_MODEL_STUBS = {
  '/v1/providers': { items: [STATE_PROVIDER], next_cursor: null },
  '/v1/models': { items: STATE_MODELS, next_cursor: null },
  '/v1/settings': STATE_SETTINGS,
}

const RESOURCE_TOOL_DETAIL = {
  tool_kind: 'http_api',
  source_type: 'openapi_url',
  source_url: 'https://docs.example.com/openapi.json',
  base_url: 'https://api.example.com',
  openapi_schema: null,
  builtin_adapter: null,
  auth_type: 'api_key',
  auth_location: 'header',
  auth_key_name: 'X-API-Key',
  credential_configured: true,
  credential_hint: 'sk-***',
  tool_definitions: [
    {
      name: 'search_docs',
      description: '按关键词检索内部文档',
      method: 'GET',
      path: '/docs/search',
      risk_level: 'read_only',
      parameters_schema: { type: 'object' },
    },
  ],
  last_test_status: 'succeeded',
  last_tested_at: '2026-12-05T00:00:00.000Z',
  last_error_code: null,
}

const PROMPT_TEMPLATE_RESOURCE = {
  id: 'r-prompt-1',
  type: 'prompt',
  name: '周报生成模板',
  status: 'enabled',
  description: '按主题与读者整理周报结构，先给结论再列进展与风险。',
  content: '请围绕 {{topic}} 为 {{audience}} 输出一份结构清晰的周报。',
  reference_count: 1,
  version: 5,
  created_at: '2026-12-01T08:00:00.000Z',
  updated_at: '2026-12-05T08:00:00.000Z',
}

const PROMPT_VERSIONS = {
  items: [
    {
      version: 5,
      created_at: '2026-12-05T08:00:00.000Z',
      is_current: true,
      name: '周报生成模板',
      preview:
        '请围绕 {{topic}} 为 {{audience}} 输出一份结构清晰的周报，先给结论再列进展、风险与下周计划。',
    },
    {
      version: 4,
      created_at: '2026-12-04T08:00:00.000Z',
      is_current: false,
      name: '周报生成模板',
      preview: '请围绕 {{topic}} 输出周报，按进展、风险、下周计划三部分组织内容。',
    },
    {
      version: 3,
      created_at: '2026-12-03T08:00:00.000Z',
      is_current: false,
      name: '周报生成模板',
      preview: '请围绕 {{topic}} 输出周报，控制在三条要点以内。',
    },
  ],
  next_cursor: null,
}

const PROMPT_VERSION_5 = {
  version: 5,
  created_at: '2026-12-05T08:00:00.000Z',
  is_current: true,
  name: '周报生成模板',
  description: '按主题与读者整理周报结构，先给结论再列进展与风险。',
  content:
    '请围绕 {{topic}} 为 {{audience}} 输出一份结构清晰的周报，先给结论再列进展、风险与下周计划。',
}

const PROMPT_VERSION_3 = {
  version: 3,
  created_at: '2026-12-03T08:00:00.000Z',
  is_current: false,
  name: '周报生成模板',
  description: '按主题与读者整理周报结构，先给结论再列进展与风险。',
  content: '请围绕 {{topic}} 输出周报，控制在三条要点以内。',
}

const AGENT_PROMPT_BASE = {
  id: 'a1',
  name: '资料整理助手',
  description: '整理会议纪要并生成待办',
  status: 'active',
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-06T00:00:00.000Z',
  system_prompt: '你是资料整理助手，负责把会议纪要整理成结构化待办，并标注负责人和截止时间。',
  model_id: 'm1',
  model_params: {
    thinking_level: null,
    temperature: 0.7,
    max_tokens: 2048,
    context_tier: null,
  },
  history_turns: 6,
  kb_ids: ['kb1'],
  skill_ids: [],
  tool_ids: [],
  mcp_ids: [],
  version: 3,
  warnings: [],
}

const PROMPT_BINDING_STUBS = {
  '/v1/resources?type=prompt&status=enabled': {
    items: [PROMPT_TEMPLATE_RESOURCE],
    next_cursor: null,
  },
  '/v1/resources/r-prompt-1/versions': PROMPT_VERSIONS,
  '/v1/resources/r-prompt-1/versions/5': PROMPT_VERSION_5,
  '/v1/resources/r-prompt-1/versions/3': PROMPT_VERSION_3,
}

const STATE_FIXTURES = {
  agent_prompt_bound: {
    '/v1/agents/a1': {
      ...AGENT_PROMPT_BASE,
      prompt_id: 'r-prompt-1',
      prompt_version: 5,
      prompt_latest_version: 5,
    },
    ...PROMPT_BINDING_STUBS,
  },
  agent_prompt_upgrade: {
    '/v1/agents/a1': {
      ...AGENT_PROMPT_BASE,
      prompt_id: 'r-prompt-1',
      prompt_version: 3,
      prompt_latest_version: 5,
    },
    ...PROMPT_BINDING_STUBS,
  },
  notifications_populated: {
    '/v1/notifications': {
      items: [
        {
          id: 'n1',
          type: 'success',
          title: '周报已生成',
          body: '定时任务「客户成功周报」运行成功，可前往成果查看。',
          read_at: null,
          link: { view: 'workspace', tab: 'artifacts', artifact_id: 'a1' },
          target_status: 'available',
          created_at: '2026-12-06T09:30:00.000Z',
        },
        {
          id: 'n2',
          type: 'warning',
          title: '本月预算已使用 82%',
          body: '已达到 80% 提醒阈值，请留意后续用量或调整预算。',
          read_at: null,
          link: { view: 'usage' },
          target_status: 'available',
          created_at: '2026-12-06T08:10:00.000Z',
        },
        {
          id: 'n3',
          type: 'info',
          title: '知识库解析完成',
          body: '「产品手册」的新增文件已完成解析与索引。',
          read_at: '2026-12-05T10:15:00.000Z',
          link: { view: 'knowledge', kb_id: 'kb1' },
          target_status: 'available',
          created_at: '2026-12-05T09:20:00.000Z',
        },
        {
          id: 'n4',
          type: 'danger',
          title: '定时任务运行失败',
          body: '「客户续费周报」执行超时，已保留上次成功结果。',
          read_at: '2026-12-04T12:05:00.000Z',
          link: { view: 'workspace', tab: 'scheduled', task_id: 'st1' },
          target_status: 'deleted',
          created_at: '2026-12-04T11:40:00.000Z',
        },
      ],
      next_cursor: null,
    },
    '/v1/notifications/unread-count': { unread_count: 2 },
  },
  configured_models: CONFIGURED_MODEL_STUBS,
  chat_thread_populated: {
    ...CONFIGURED_MODEL_STUBS,
    '/v1/conversations/c1': {
      id: 'c1',
      title: '季度复盘要点',
      status: 'replied',
      message_count: 2,
      model_id: 'm1',
      kb_ids: [],
      version: 1,
      created_at: '2026-12-05T00:00:00.000Z',
      updated_at: '2026-12-06T00:00:00.000Z',
      last_message_at: '2026-12-06T09:00:05.000Z',
    },
    '/v1/conversations/c1/messages': {
      items: [
        {
          id: 'msg1',
          conversation_id: 'c1',
          role: 'user',
          status: 'complete',
          content: '帮我总结一下本季度的主要进展。',
          created_at: '2026-12-06T09:00:00.000Z',
        },
        {
          id: 'msg2',
          conversation_id: 'c1',
          role: 'assistant',
          status: 'complete',
          content:
            '## 本季度主要进展\n\n- 完成知识库首次上线，支持 2 个知识库、17 份文档。\n- 智能体支持绑定模型与知识库，对话可引用来源。\n- 用量统计支持按时间、模型与来源筛选。',
          model_name_snapshot: 'deepseek-chat',
          citations: [
            {
              index: 1,
              kb_id: 'kb1',
              kb_name: '产品手册',
              doc_id: 'd1',
              doc_name: '产品介绍.pdf',
              chunk_id: 'chunk-1',
              seq: 1,
              score: 0.92,
              excerpt: '知识库首次上线已覆盖产品手册与客服话术库。',
            },
          ],
          input_tokens: 128,
          output_tokens: 96,
          created_at: '2026-12-06T09:00:05.000Z',
        },
      ],
      next_cursor: null,
    },
  },
  knowledge_detail: {
    ...CONFIGURED_MODEL_STUBS,
    '/v1/knowledge-bases/kb1': {
      id: 'kb1',
      name: '产品手册',
      description: '对外发布的产品说明与常见问题',
      embedding_model_id: 'm2',
      status: 'ready',
      document_count: 2,
      chunk_count: 60,
      agent_count: 0,
      created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-05T00:00:00.000Z',
    },
    '/v1/knowledge-bases/kb1/search-config': {
      search_mode: 'mixed',
      embedding_weight: 0.7,
      using_rerank: false,
      rerank_candidate_num: 20,
      rerank_weight: 0.3,
      limit: 10,
      similarity: 0.3,
      query_extension: false,
      updated_at: '2026-12-05T00:00:00.000Z',
    },
    '/v1/knowledge-bases/kb1/documents': {
      items: [
        {
          id: 'd1',
          kb_id: 'kb1',
          name: '产品介绍.pdf',
          size_bytes: 182340,
          source_type: 'upload',
          status: 'indexed',
          enabled: true,
          chunk_count: 42,
          created_at: '2026-12-02T00:00:00.000Z',
          updated_at: '2026-12-02T00:00:00.000Z',
        },
        {
          id: 'd2',
          kb_id: 'kb1',
          name: '常见问题.md',
          size_bytes: 12800,
          source_type: 'upload',
          status: 'indexed',
          enabled: true,
          chunk_count: 18,
          created_at: '2026-12-03T00:00:00.000Z',
          updated_at: '2026-12-03T00:00:00.000Z',
        },
      ],
      next_cursor: null,
    },
    '/v1/knowledge-bases/kb1/test-history': {
      items: [
        { id: 'h1', query: '如何申请退款', created_at: '2026-12-05T08:00:00.000Z' },
        { id: 'h2', query: '会员权益说明', created_at: '2026-12-04T08:00:00.000Z' },
      ],
      next_cursor: null,
    },
    '/v1/knowledge-bases/kb1/agents': { items: [], next_cursor: null },
  },
  resources_populated: {
    '/v1/resources': {
      items: [
        {
          id: 'r-skill-1',
          type: 'skill',
          name: '需求拆解',
          description: '把需求拆解为可执行步骤',
          content: '步骤一：读取输入\n步骤二：输出结果',
          status: 'enabled',
          tool: null,
          mcp: null,
          reference_count: 2,
          version: 3,
          created_at: '2026-12-21T08:00:00.000Z',
          updated_at: '2026-12-22T08:00:00.000Z',
        },
        {
          id: 'r-prompt-1',
          type: 'prompt',
          name: '周报生成',
          description: '按主题整理周报',
          content: '请围绕 {{topic}} 为 {{audience}} 输出周报。',
          status: 'enabled',
          tool: null,
          mcp: null,
          reference_count: 1,
          version: 4,
          created_at: '2026-12-21T09:00:00.000Z',
          updated_at: '2026-12-22T09:00:00.000Z',
        },
        {
          id: 'r-tool-1',
          type: 'tool',
          name: '内部检索工具',
          description: '按关键词检索内部文档',
          content: null,
          status: 'enabled',
          tool: RESOURCE_TOOL_DETAIL,
          mcp: null,
          reference_count: 2,
          version: 2,
          created_at: '2026-12-02T00:00:00.000Z',
          updated_at: '2026-12-05T00:00:00.000Z',
        },
        {
          id: 'r-tool-2',
          type: 'tool',
          name: '工单查询工具',
          description: '按工单号读取处理进度',
          content: null,
          status: 'disabled',
          tool: {
            ...RESOURCE_TOOL_DETAIL,
            auth_type: 'none',
            auth_key_name: null,
            credential_hint: null,
            tool_definitions: [
              {
                name: 'get_ticket',
                description: '按工单号读取处理进度',
                method: 'GET',
                path: '/tickets/{id}',
                risk_level: 'read_only',
                parameters_schema: { type: 'object' },
              },
            ],
          },
          mcp: null,
          reference_count: 0,
          version: 1,
          created_at: '2026-12-03T00:00:00.000Z',
          updated_at: '2026-12-04T00:00:00.000Z',
        },
        {
          id: 'r-mcp-1',
          type: 'mcp',
          name: '文档检索服务',
          description: '连接内部文档检索 MCP 服务',
          content: null,
          status: 'enabled',
          tool: null,
          mcp: {
            transport: 'streamable_http',
            url: 'https://mcp.example.com/sse',
            auth_type: 'none',
            credential_configured: true,
            oauth_authorized: true,
            connection_status: 'connected',
            oauth_status: 'not_required',
            tools: [
              {
                name: 'search',
                description: '检索内部文档',
                input_schema: { type: 'object' },
                enabled: true,
              },
            ],
            last_connected_at: '2026-12-05T00:00:00.000Z',
          },
          reference_count: 1,
          version: 1,
          created_at: '2026-12-03T00:00:00.000Z',
          updated_at: '2026-12-05T00:00:00.000Z',
        },
      ],
      next_cursor: null,
    },
  },
  usage_export_succeeded: {
    '/v1/usage/export': {
      id: 'job-usage-1',
      type: 'usage_export',
      status: 'queued',
      progress: 0,
      attempt: 0,
      max_attempts: 3,
      created_at: '2026-12-06T09:30:00.000Z',
      updated_at: '2026-12-06T09:30:00.000Z',
    },
    '/v1/jobs/job-usage-1': {
      id: 'job-usage-1',
      type: 'usage_export',
      status: 'succeeded',
      progress: 100,
      attempt: 1,
      max_attempts: 3,
      result: { download_url: '/v1/files/export-usage-1', row_count: 12 },
      created_at: '2026-12-06T09:30:00.000Z',
      updated_at: '2026-12-06T09:30:05.000Z',
    },
  },
  audit_logs_populated: {
    '/v1/audit-logs': {
      items: [
        {
          id: 'al1',
          ts: '2026-12-06T09:30:00.000Z',
          category: '账号',
          action: 'auth.login',
          target: 't***@example.com',
          result: 'success',
          request_id: 'req-1',
          metadata: {},
        },
        {
          id: 'al2',
          ts: '2026-12-06T08:10:00.000Z',
          category: '模型服务',
          action: 'model_updated',
          target: 'deepseek-chat',
          result: 'success',
          request_id: 'req-2',
          metadata: { provider: 'DeepSeek' },
        },
        {
          id: 'al3',
          ts: '2026-12-05T10:15:00.000Z',
          category: '系统',
          action: 'settings.updated',
          target: '外观与偏好',
          result: 'success',
          request_id: 'req-3',
          metadata: { theme: 'light' },
        },
        {
          id: 'al4',
          ts: '2026-12-05T09:20:00.000Z',
          category: '安全',
          action: 'login_failed',
          target: 't***@example.com',
          result: 'blocked',
          request_id: 'req-4',
          metadata: {},
        },
        {
          id: 'al5',
          ts: '2026-12-04T11:40:00.000Z',
          category: '系统',
          action: 'audit_export_completed',
          target: '操作记录',
          result: 'success',
          request_id: 'req-5',
          metadata: { rows: 128 },
        },
      ],
      next_cursor: null,
    },
  },
}

function selectorProblem(spec, label, problems) {
  if (typeof spec === 'string') {
    if (!spec.trim()) problems.push(`${label} 选择器为空`)
    return
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    problems.push(`${label} 必须是 CSS 字符串或 { role, name } 对象`)
    return
  }
  const keys = Object.keys(spec)
  const allowed = ['role', 'name', 'exact']
  for (const key of keys) {
    if (!allowed.includes(key)) problems.push(`${label} 含未知字段 ${key}`)
  }
  if (typeof spec.role !== 'string' || !spec.role) problems.push(`${label} 缺少 role`)
  if (typeof spec.name !== 'string' || !spec.name) problems.push(`${label} 缺少 name`)
  if (spec.exact !== undefined && typeof spec.exact !== 'boolean') {
    problems.push(`${label} 的 exact 必须是布尔值`)
  }
}

/** 返回 entry 的全部问题；空数组表示合法。守卫与采集端共用同一套校验。 */
export function validateStateEntry(state) {
  const problems = []
  const entry = state?.entry
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return ['entry 必须是对象']
  }
  for (const key of Object.keys(entry)) {
    if (!ENTRY_KEYS.includes(key)) problems.push(`entry 含未知字段 ${key}`)
  }
  if (entry.local_storage !== undefined) {
    if (
      !entry.local_storage ||
      typeof entry.local_storage !== 'object' ||
      Array.isArray(entry.local_storage)
    ) {
      problems.push('local_storage 必须是键值对象')
    } else {
      for (const [key, value] of Object.entries(entry.local_storage)) {
        if (typeof value !== 'string') problems.push(`local_storage.${key} 必须是字符串`)
      }
    }
  }
  if (entry.fixture !== undefined && !Object.hasOwn(STATE_FIXTURES, entry.fixture)) {
    problems.push(`fixture 未定义：${entry.fixture}`)
  }
  if (
    entry.stub !== undefined &&
    (!entry.stub || typeof entry.stub !== 'object' || Array.isArray(entry.stub))
  ) {
    problems.push('stub 必须是 路径 → 应答体 的对象')
  }
  if (entry.steps !== undefined) {
    if (!Array.isArray(entry.steps)) {
      problems.push('steps 必须是数组')
    } else {
      entry.steps.forEach((step, index) => {
        if (!step || typeof step !== 'object' || Array.isArray(step)) {
          problems.push(`steps[${index}] 必须是对象`)
          return
        }
        const keys = Object.keys(step)
        if (keys.length !== 1) {
          problems.push(`steps[${index}] 必须且只能含一个动作`)
          return
        }
        const action = keys[0]
        if (!STEP_KEYS.includes(action)) {
          problems.push(`steps[${index}] 动作非法：${action}`)
          return
        }
        if (action === 'wait') {
          if (typeof step.wait !== 'number' || !Number.isFinite(step.wait) || step.wait < 0) {
            problems.push(`steps[${index}].wait 必须是非负数`)
          }
        } else if (action === 'fill') {
          const fill = step.fill
          if (!fill || typeof fill !== 'object' || Array.isArray(fill)) {
            problems.push(`steps[${index}].fill 必须是 { target, value } 对象`)
          } else {
            const fillKeys = Object.keys(fill)
            for (const key of fillKeys) {
              if (key !== 'target' && key !== 'value') {
                problems.push(`steps[${index}].fill 含未知字段 ${key}`)
              }
            }
            selectorProblem(fill.target, `steps[${index}].fill.target`, problems)
            if (typeof fill.value !== 'string' || fill.value.length === 0) {
              problems.push(`steps[${index}].fill.value 必须是非空字符串`)
            }
          }
        } else {
          selectorProblem(step[action], `steps[${index}].${action}`, problems)
        }
      })
    }
  }
  if (entry.ready !== undefined) selectorProblem(entry.ready, 'ready', problems)
  return problems
}

function resolveStubs(entry) {
  const fixture = entry.fixture ? STATE_FIXTURES[entry.fixture] : undefined
  return { ...(fixture ?? {}), ...(entry.stub ?? {}) }
}

function toLocator(page, spec) {
  if (typeof spec === 'string') return page.locator(spec).first()
  return page.getByRole(spec.role, { name: spec.name, exact: spec.exact ?? true }).first()
}

async function waitFor(page, spec) {
  await toLocator(page, spec).waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
}

/** 在已加载的页面上执行 entry 的操作序列并确认就绪；每步失败都记入 errors 后继续后续步骤。 */
export async function applyStateEntry(page, entry, errors) {
  for (const [index, step] of (entry.steps ?? []).entries()) {
    try {
      if (step.click !== undefined) {
        await toLocator(page, step.click).click({ timeout: STEP_TIMEOUT_MS })
      } else if (step.click_if_present !== undefined) {
        const locator = toLocator(page, step.click_if_present)
        if ((await locator.count()) > 0 && (await locator.isVisible().catch(() => false))) {
          await locator.click({ timeout: STEP_TIMEOUT_MS })
        }
      } else if (step.scroll_to !== undefined) {
        await toLocator(page, step.scroll_to).scrollIntoViewIfNeeded({ timeout: STEP_TIMEOUT_MS })
        await page.evaluate(() => window.scrollBy({ top: -12, left: 0 }))
      } else if (step.fill !== undefined) {
        await toLocator(page, step.fill.target).fill(step.fill.value, {
          timeout: STEP_TIMEOUT_MS,
        })
      } else if (step.wait_for !== undefined) {
        await waitFor(page, step.wait_for)
      } else if (step.wait !== undefined) {
        await page.waitForTimeout(step.wait)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message.split('\n')[0] : String(error)
      errors.push(`step ${index + 1} 失败：${message}`)
      return
    }
  }
  if (entry.ready !== undefined) {
    try {
      await waitFor(page, entry.ready)
    } catch (error) {
      const message = error instanceof Error ? error.message.split('\n')[0] : String(error)
      errors.push(`未进入目标态：${message}`)
    }
  }
}

/**
 * 采集一个关键态的一张图。失败不抛出，统一落进 errors，便于一轮里把多个态的问题一次看全。
 */
export async function captureState(browser, state, width, height, filePath) {
  const errors = []
  const entry = state.entry && typeof state.entry === 'object' ? state.entry : {}
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(String(error)))
  let layout = { scrollWidth: width, innerWidth: width, text: '' }
  try {
    const problems = validateStateEntry(state)
    if (problems.length) throw new Error(`entry 配置不合法：${problems.join('；')}`)
    await preparePage(page, {
      local_storage: entry.local_storage ?? {},
      stubs: resolveStubs(entry),
    })
    await page.goto(`${BASE_URL()}${state.route}`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(400)
    await applyStateEntry(page, entry, errors)
    await page.waitForTimeout(300)
    layout = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      text: document.body.innerText.slice(0, 200),
    }))
    await page.screenshot({ path: filePath, fullPage: false, animations: 'disabled' })
  } catch (error) {
    const message = error instanceof Error ? error.message.split('\n')[0] : String(error)
    errors.push(`采集失败：${message}`)
  } finally {
    await context.close()
  }
  return { layout, errors }
}

// 供守卫调用：`node scripts/visual_states.mjs --validate` 打印注册表里全部关键态 entry 的校验结果。
// 校验逻辑只在这里实现一次，守卫与采集端不会各判一套。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--validate')) {
    const registry = JSON.parse(readFileSync(REGISTRY, 'utf8'))
    const problems = []
    for (const state of registry.states ?? []) {
      if (!state.name) problems.push('关键态缺少 name')
      for (const problem of validateStateEntry(state)) {
        problems.push(`${state.name ?? '(未命名)'}：${problem}`)
      }
    }
    console.log(JSON.stringify({ states: (registry.states ?? []).length, problems }))
    process.exit(problems.length ? 1 : 0)
  }
}
