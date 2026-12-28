import type { Pool, PoolClient } from 'pg'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import { incrementPromptMetric } from '../infra/prompt_metrics.js'
import {
  AGENT_DEFAULT_HISTORY_TURNS,
  AGENT_KB_MAX,
  AGENT_MCP_MAX,
  AGENT_TOOL_MAX,
  agentCreateSchema,
  agentUpdateSchema,
  dedupeIds,
  normalizeAgentDescription,
  parseVersionHeader,
  sanitizeModelParams,
  validateAgentName,
  validateAgentSystemPrompt,
  validationError,
  zodError,
  type AgentModelParams,
  type AgentWarning,
  type ModelCapabilities,
} from './agents_validation.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface RequestContext {
  requestId: string
  ip?: string
  userAgent?: string
}

export interface AgentView {
  id: string
  name: string
  description: string | null
  icon: string | null
  system_prompt: string
  model_id: string | null
  model_params: AgentModelParams
  history_turns: number
  kb_ids: string[]
  skill_ids: string[]
  tool_ids: string[]
  mcp_ids: string[]
  prompt_id: string | null
  prompt_version: number | null
  prompt_latest_version: number | null
  version: number
  created_at: string
  updated_at: string
}

export interface AgentUpdateView extends AgentView {
  warnings: AgentWarning[]
}

interface AgentRow {
  id: string
  name: string
  description: string | null
  icon: string | null
  system_prompt: string
  model_id: string | null
  model_params: Record<string, unknown>
  history_turns: number
  kb_ids: string[]
  skill_ids: string[]
  tool_ids: string[]
  mcp_ids: string[]
  prompt_id: string | null
  prompt_version: number | null
  prompt_latest_version?: number | null
  version: number
  created_at: Date | string
  updated_at: Date | string
}

interface ModelRow {
  id: string
  type: string
  status: string
  key_status: string
  capabilities: Record<string, unknown>
}

const AGENT_COLUMNS = `id, name, description, icon, system_prompt, model_id, model_params,
  history_turns, kb_ids, skill_ids, tool_ids, mcp_ids, prompt_id, prompt_version, version,
  created_at, updated_at`

const AGENT_SELECT_COLUMNS = `${AGENT_COLUMNS},
  (SELECT r.version FROM resources r
    WHERE r.id = agents.prompt_id AND r.user_id = agents.user_id AND r.type = 'prompt')
    AS prompt_latest_version`

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505'
}

function mapAgent(row: AgentRow): AgentView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    icon: row.icon,
    system_prompt: row.system_prompt,
    model_id: row.model_id,
    model_params: (row.model_params ?? {}) as AgentModelParams,
    history_turns: row.history_turns,
    kb_ids: row.kb_ids ?? [],
    skill_ids: row.skill_ids ?? [],
    tool_ids: row.tool_ids ?? [],
    mcp_ids: row.mcp_ids ?? [],
    prompt_id: row.prompt_id,
    prompt_version: row.prompt_version ?? null,
    prompt_latest_version: row.prompt_latest_version ?? null,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

function duplicateNameError(): AppError {
  return new AppError(409, 'CONFLICT', '智能体名称已存在', [{ field: 'name', reason: 'duplicate' }])
}

export class AgentsService {
  constructor(
    private readonly pool: Pool,
    private readonly audit: AuditService,
  ) {}

  private async withUserContext<T>(
    userId: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId])
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  async listAgents(userId: string): Promise<{ items: AgentView[] }> {
    const rows = await this.withUserContext(userId, async (client) => {
      const res = await client.query<AgentRow>(
        `SELECT ${AGENT_SELECT_COLUMNS}
         FROM agents
         WHERE user_id = $1
         ORDER BY updated_at DESC, id DESC`,
        [userId],
      )
      return res.rows
    })
    return { items: rows.map(mapAgent) }
  }

  async getAgent(userId: string, agentId: string): Promise<AgentView> {
    if (!isUuid(agentId)) throw new AppError(404, 'NOT_FOUND', '智能体不存在或无权访问')
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<AgentRow>(
        `SELECT ${AGENT_SELECT_COLUMNS} FROM agents WHERE id = $1 AND user_id = $2`,
        [agentId, userId],
      )
      return res.rows[0] ?? null
    })
    if (!row) throw new AppError(404, 'NOT_FOUND', '智能体不存在或无权访问')
    const latestVersion = row.prompt_latest_version ?? null
    if (
      row.prompt_id !== null &&
      latestVersion !== null &&
      latestVersion > (row.prompt_version ?? 0)
    ) {
      incrementPromptMetric('prompt_binding_stale_total')
    }
    return mapAgent(row)
  }

  async createAgent(userId: string, rawBody: unknown, context: RequestContext): Promise<AgentView> {
    const parsed = agentCreateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const nameResult = validateAgentName(parsed.data.name)
    if (!nameResult.ok) throw validationError('name', nameResult.reason, nameResult.message)
    const descriptionResult = normalizeAgentDescription(parsed.data.description)
    if (!descriptionResult.ok) {
      throw validationError('description', descriptionResult.reason, descriptionResult.message)
    }
    const name = nameResult.value
    const description = descriptionResult.value
    const promptId = parsed.data.prompt_id ?? null

    let created: { row: AgentRow; promptLatestVersion: number | null }
    try {
      created = await this.withUserContext(userId, async (client) => {
        let promptLatestVersion: number | null = null
        if (promptId !== null) {
          promptLatestVersion = (await this.validatePrompt(client, userId, promptId)).version
        }
        const inserted = await client.query<AgentRow>(
          `INSERT INTO agents
             (user_id, name, description, icon, system_prompt, model_params, history_turns,
              kb_ids, skill_ids, tool_ids, mcp_ids, prompt_id, prompt_version)
           VALUES ($1, $2, $3, $4, '', '{}'::jsonb, $5, '{}'::uuid[], '{}'::uuid[], '{}'::uuid[],
                   '{}'::uuid[], $6, $7)
           RETURNING ${AGENT_COLUMNS}`,
          [
            userId,
            name,
            description,
            Array.from(name)[0] ?? null,
            AGENT_DEFAULT_HISTORY_TURNS,
            promptId,
            promptLatestVersion,
          ],
        )
        return { row: inserted.rows[0]!, promptLatestVersion }
      })
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateNameError()
      throw err
    }
    const agent = mapAgent({ ...created.row, prompt_latest_version: created.promptLatestVersion })
    await this.audit.log({
      userId,
      category: '智能体',
      action: 'agent.create',
      result: 'success',
      requestId: context.requestId,
      target: agent.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { agent_id: agent.id },
    })
    return agent
  }

  async updateAgent(
    userId: string,
    agentId: string,
    rawBody: unknown,
    ifMatch: string | undefined,
    context: RequestContext,
  ): Promise<AgentUpdateView> {
    if (!isUuid(agentId)) throw new AppError(404, 'NOT_FOUND', '智能体不存在或无权访问')
    const parsed = agentUpdateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const { version: bodyVersion, ...input } = parsed.data
    const changedFields = Object.keys(input).filter(
      (key) => input[key as keyof typeof input] !== undefined,
    )
    if (changedFields.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', '至少提供一个可更新字段', [
        { field: 'body', reason: 'empty' },
      ])
    }
    const headerVersion = parseVersionHeader(ifMatch)
    if (bodyVersion !== undefined && headerVersion !== null && bodyVersion !== headerVersion) {
      throw validationError('version', 'mismatch', '版本参数不一致')
    }
    const expectedVersion = headerVersion ?? bodyVersion ?? null

    const result = await this.withUserContext(userId, async (client) => {
      const currentRes = await client.query<AgentRow>(
        `SELECT ${AGENT_COLUMNS}
         FROM agents
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [agentId, userId],
      )
      const current = currentRes.rows[0]
      if (!current) throw new AppError(404, 'NOT_FOUND', '智能体不存在或无权访问')
      if (expectedVersion !== null && current.version !== expectedVersion) {
        throw new AppError(409, 'CONFLICT', '智能体已被其他操作修改，请刷新后重试', {
          field: 'version',
          current: current.version,
        })
      }

      let nextName = current.name
      if (input.name !== undefined) {
        const nameResult = validateAgentName(input.name)
        if (!nameResult.ok) throw validationError('name', nameResult.reason, nameResult.message)
        nextName = nameResult.value
        if (nextName.toLowerCase() !== current.name.trim().toLowerCase()) {
          const duplicate = await client.query<{ id: string }>(
            `SELECT id FROM agents
             WHERE user_id = $1 AND lower(btrim(name)) = lower(btrim($2)) AND id <> $3`,
            [userId, nextName, agentId],
          )
          if (duplicate.rows.length > 0) throw duplicateNameError()
        }
      }

      let nextDescription = current.description
      if (input.description !== undefined) {
        const descriptionResult = normalizeAgentDescription(input.description)
        if (!descriptionResult.ok) {
          throw validationError('description', descriptionResult.reason, descriptionResult.message)
        }
        nextDescription = descriptionResult.value
      }

      let nextSystemPrompt = current.system_prompt
      if (input.system_prompt !== undefined) {
        const promptResult = validateAgentSystemPrompt(input.system_prompt)
        if (!promptResult.ok) {
          throw validationError('system_prompt', promptResult.reason, promptResult.message)
        }
        nextSystemPrompt = promptResult.value
      }

      let nextModelId = current.model_id
      if (input.model_id !== undefined) {
        if (input.model_id === null) {
          nextModelId = null
        } else {
          const model = await client.query<ModelRow>(
            `SELECT m.id, m.type::text AS type, m.status::text AS status, p.key_status,
                    m.capabilities
             FROM models m
             JOIN providers p ON p.id = m.provider_id AND p.user_id = m.user_id
             WHERE m.id = $1 AND m.user_id = $2`,
            [input.model_id, userId],
          )
          const row = model.rows[0]
          const preserveUnavailable = input.model_id === current.model_id
          if (
            !row ||
            row.type !== 'chat' ||
            (!preserveUnavailable && (row.status !== 'enabled' || row.key_status !== 'active'))
          ) {
            throw validationError('model_id', 'invalid_chat_model', '所选对话模型不可用')
          }
          nextModelId = input.model_id
        }
      }

      const effectiveModel = await this.resolveEffectiveModel(client, userId, nextModelId)
      const rawParams =
        input.model_params !== undefined
          ? input.model_params
          : ((current.model_params ?? {}) as Record<string, unknown>)
      const sanitized = sanitizeModelParams(
        rawParams,
        (effectiveModel?.capabilities ?? null) as ModelCapabilities | null,
      )
      if (sanitized.issues.length > 0) {
        throw new AppError(400, 'VALIDATION_ERROR', '模型参数不正确', sanitized.issues)
      }
      const nextModelParams = sanitized.params

      let nextKbIds = current.kb_ids ?? []
      if (input.kb_ids !== undefined) {
        nextKbIds = dedupeIds(input.kb_ids)
        if (nextKbIds.length > AGENT_KB_MAX) {
          throw validationError('kb_ids', 'too_many', `最多绑定 ${AGENT_KB_MAX} 个知识库`)
        }
        if (nextKbIds.length > 0) {
          const found = await client.query<{ id: string }>(
            `SELECT id FROM knowledge_bases WHERE user_id = $1 AND id = ANY($2::uuid[])`,
            [userId, nextKbIds],
          )
          if (found.rows.length !== nextKbIds.length) {
            throw validationError('kb_ids', 'invalid_kb_id', '所选知识库不存在或无权访问')
          }
        }
      }

      let nextSkillIds = current.skill_ids ?? []
      if (input.skill_ids !== undefined) {
        nextSkillIds = dedupeIds(input.skill_ids)
        await this.validateResources(client, userId, 'skill', nextSkillIds, 'skill_ids')
      }

      let nextPromptId = current.prompt_id
      let nextPromptVersion = current.prompt_version
      if (input.prompt_id !== undefined) {
        if (input.prompt_id === null) {
          nextPromptId = null
          nextPromptVersion = null
        } else if (input.prompt_version !== undefined && input.prompt_version !== null) {
          await this.validatePromptVersionPair(
            client,
            userId,
            input.prompt_id,
            input.prompt_version,
          )
          await this.validatePrompt(client, userId, input.prompt_id)
          nextPromptId = input.prompt_id
          nextPromptVersion = input.prompt_version
        } else if (input.prompt_id !== current.prompt_id) {
          const prompt = await this.validatePrompt(client, userId, input.prompt_id)
          nextPromptId = input.prompt_id
          nextPromptVersion = prompt.version
        } else {
          const prompt = await this.validatePrompt(client, userId, input.prompt_id)
          nextPromptId = input.prompt_id
          nextPromptVersion = current.prompt_version ?? prompt.version
        }
      } else if (input.prompt_version !== undefined) {
        if (input.prompt_version === null) {
          nextPromptVersion = null
        } else if (current.prompt_id === null) {
          throw new AppError(422, 'VALIDATION_ERROR', '提示词模板版本不存在或无权访问', [
            { field: 'prompt_version', reason: 'invalid_prompt_version' },
          ])
        } else {
          await this.validatePromptVersionPair(
            client,
            userId,
            current.prompt_id,
            input.prompt_version,
          )
          nextPromptVersion = input.prompt_version
        }
      }

      let nextToolIds = current.tool_ids ?? []
      if (input.tool_ids !== undefined) {
        nextToolIds = dedupeIds(input.tool_ids)
        if (nextToolIds.length > AGENT_TOOL_MAX) {
          throw validationError('tool_ids', 'too_many', `最多绑定 ${AGENT_TOOL_MAX} 个工具`)
        }
        await this.validateResources(client, userId, 'tool', nextToolIds, 'tool_ids')
      }

      let nextMcpIds = current.mcp_ids ?? []
      if (input.mcp_ids !== undefined) {
        nextMcpIds = dedupeIds(input.mcp_ids)
        if (nextMcpIds.length > AGENT_MCP_MAX) {
          throw validationError('mcp_ids', 'too_many', `最多绑定 ${AGENT_MCP_MAX} 个 MCP 服务`)
        }
        if (nextMcpIds.length > 0) {
          const hasMcp = await client.query<{ table_name: string | null }>(
            `SELECT to_regclass('public.mcp_servers')::text AS table_name`,
          )
          if (!hasMcp.rows[0]?.table_name) {
            throw validationError('mcp_ids', 'invalid_mcp_id', 'MCP 服务尚不可用或无权访问')
          }
          await this.validateResources(client, userId, 'mcp', nextMcpIds, 'mcp_ids')
        }
      }

      if (nextToolIds.length > 0 || nextMcpIds.length > 0) {
        const caps = (effectiveModel?.capabilities ?? null) as ModelCapabilities | null
        if (caps?.supports_tools !== true) {
          throw new AppError(
            400,
            'MODEL_TOOL_UNSUPPORTED',
            '当前模型不支持工具调用，请更换支持工具调用的模型或移除工具',
            [{ field: 'model_id', reason: 'model_tool_unsupported' }],
          )
        }
      }

      const sets: string[] = []
      const values: unknown[] = []
      const add = (column: string, value: unknown, cast = ''): void => {
        values.push(value)
        sets.push(`${column} = $${values.length}${cast}`)
      }
      if (input.name !== undefined) add('name', nextName)
      if (input.description !== undefined) add('description', nextDescription)
      if (input.system_prompt !== undefined) add('system_prompt', nextSystemPrompt)
      if (input.model_id !== undefined) add('model_id', nextModelId)
      add('model_params', JSON.stringify(nextModelParams), '::jsonb')
      if (input.history_turns !== undefined) add('history_turns', input.history_turns)
      if (input.kb_ids !== undefined) add('kb_ids', nextKbIds, '::uuid[]')
      if (input.skill_ids !== undefined) add('skill_ids', nextSkillIds, '::uuid[]')
      if (input.tool_ids !== undefined) add('tool_ids', nextToolIds, '::uuid[]')
      if (input.mcp_ids !== undefined) add('mcp_ids', nextMcpIds, '::uuid[]')
      if (input.prompt_id !== undefined) add('prompt_id', nextPromptId)
      if (input.prompt_id !== undefined || input.prompt_version !== undefined) {
        add('prompt_version', nextPromptVersion)
      }

      values.push(agentId, userId)
      const idPlaceholder = `$${values.length - 1}`
      const userPlaceholder = `$${values.length}`
      const updated = await client.query<AgentRow>(
        `UPDATE agents
         SET ${sets.join(', ')}, version = version + 1, updated_at = now()
         WHERE id = ${idPlaceholder} AND user_id = ${userPlaceholder}
         RETURNING ${AGENT_COLUMNS}`,
        values,
      )
      const promptLatestVersion = await this.fetchPromptLatestVersion(client, userId, nextPromptId)
      return {
        row: updated.rows[0]!,
        promptLatestVersion,
        warnings: sanitized.warnings,
        changedFields,
      }
    }).catch((err: unknown) => {
      if (isUniqueViolation(err)) throw duplicateNameError()
      throw err
    })

    const agent = mapAgent({
      ...result.row,
      prompt_latest_version: result.promptLatestVersion,
    })
    await this.audit.log({
      userId,
      category: '智能体',
      action: 'agent.update',
      result: 'success',
      requestId: context.requestId,
      target: agent.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        agent_id: agent.id,
        changed_fields: result.changedFields,
        warning_count: result.warnings.length,
      },
    })
    return { ...agent, warnings: result.warnings }
  }

  async upgradePrompt(
    userId: string,
    agentId: string,
    context: RequestContext,
  ): Promise<{ from: number | null; to: number }> {
    if (!isUuid(agentId)) throw new AppError(404, 'NOT_FOUND', '智能体不存在或无权访问')
    const result = await this.withUserContext(userId, async (client) => {
      const currentRes = await client.query<{
        id: string
        name: string
        prompt_id: string | null
        prompt_version: number | null
      }>(
        `SELECT id, name, prompt_id, prompt_version
         FROM agents
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [agentId, userId],
      )
      const current = currentRes.rows[0]
      if (!current) throw new AppError(404, 'NOT_FOUND', '智能体不存在或无权访问')
      if (current.prompt_id === null) {
        throw new AppError(409, 'CONFLICT', '智能体未绑定提示词模板', [
          { field: 'prompt_id', reason: 'not_bound' },
        ])
      }
      const promptRes = await client.query<{ version: number; status: string }>(
        `SELECT version, status::text AS status FROM resources
         WHERE id = $1 AND user_id = $2 AND type = 'prompt'`,
        [current.prompt_id, userId],
      )
      const prompt = promptRes.rows[0]
      if (!prompt || prompt.status !== 'enabled') {
        throw new AppError(409, 'CONFLICT', '提示词模板已停用或删除', [
          { field: 'prompt_id', reason: 'invalid_prompt' },
        ])
      }
      const from = current.prompt_version
      const to = prompt.version
      if (from !== to) {
        await client.query(
          `UPDATE agents
           SET prompt_version = $1, version = version + 1, updated_at = now()
           WHERE id = $2 AND user_id = $3`,
          [to, agentId, userId],
        )
      }
      return { name: current.name, promptId: current.prompt_id, from, to, changed: from !== to }
    })
    if (result.changed) incrementPromptMetric('prompt_upgrade_total')
    await this.audit.log({
      userId,
      category: '智能体',
      action: 'agent.prompt_upgrade',
      result: 'success',
      requestId: context.requestId,
      target: result.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        agent_id: agentId,
        prompt_id: result.promptId,
        from: result.from,
        to: result.to,
      },
    })
    return { from: result.from, to: result.to }
  }

  async deleteAgent(userId: string, agentId: string, context: RequestContext): Promise<void> {
    if (!isUuid(agentId)) throw new AppError(404, 'NOT_FOUND', '智能体不存在或无权访问')
    const agent = await this.withUserContext(userId, async (client) => {
      const current = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM agents WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [agentId, userId],
      )
      const row = current.rows[0]
      if (!row) throw new AppError(404, 'NOT_FOUND', '智能体不存在或无权访问')
      await client.query(`DELETE FROM agents WHERE id = $1 AND user_id = $2`, [agentId, userId])
      return row
    })
    await this.audit.log({
      userId,
      category: '智能体',
      action: 'agent.delete',
      result: 'success',
      requestId: context.requestId,
      target: agent.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { agent_id: agent.id },
    })
  }

  private async validatePrompt(
    client: PoolClient,
    userId: string,
    promptId: string,
  ): Promise<{ version: number }> {
    const found = await client.query<{ version: number }>(
      `SELECT version FROM resources
       WHERE id = $1 AND user_id = $2 AND type = 'prompt' AND status = 'enabled'`,
      [promptId, userId],
    )
    const row = found.rows[0]
    if (!row) {
      throw validationError('prompt_id', 'invalid_prompt', '所选提示词模板不存在或不可用')
    }
    return { version: row.version }
  }

  private async validatePromptVersionPair(
    client: PoolClient,
    userId: string,
    promptId: string,
    promptVersion: number,
  ): Promise<void> {
    const found = await client.query<{ version: number }>(
      `SELECT version FROM resource_versions
       WHERE resource_id = $1 AND user_id = $2 AND version = $3`,
      [promptId, userId, promptVersion],
    )
    if (found.rows.length === 0) {
      throw new AppError(422, 'VALIDATION_ERROR', '提示词模板版本不存在或无权访问', [
        { field: 'prompt_version', reason: 'invalid_prompt_version' },
      ])
    }
  }

  private async fetchPromptLatestVersion(
    client: PoolClient,
    userId: string,
    promptId: string | null,
  ): Promise<number | null> {
    if (promptId === null) return null
    const res = await client.query<{ version: number }>(
      `SELECT version FROM resources
       WHERE id = $1 AND user_id = $2 AND type = 'prompt'`,
      [promptId, userId],
    )
    return res.rows[0]?.version ?? null
  }

  private async validateResources(
    client: PoolClient,
    userId: string,
    type: 'skill' | 'tool' | 'mcp',
    ids: string[],
    field: string,
  ): Promise<void> {
    if (ids.length === 0) return
    let found: { rows: Array<{ id: string }> }
    if (type === 'tool') {
      found = await client.query<{ id: string }>(
        `SELECT r.id FROM resources r
         JOIN tools t ON t.resource_id = r.id AND t.user_id = r.user_id
         WHERE r.user_id = $1 AND r.type = 'tool' AND r.status = 'enabled'
           AND r.id = ANY($2::uuid[])
           AND (
             t.auth_type = 'none'
             OR EXISTS (
               SELECT 1 FROM integration_credentials c
               WHERE c.user_id = r.user_id AND c.resource_id = r.id
                 AND c.kind = 'tool_api_key' AND c.status = 'active'
             )
           )`,
        [userId, ids],
      )
    } else if (type === 'mcp') {
      found = await client.query<{ id: string }>(
        `SELECT r.id FROM resources r
         JOIN mcp_servers m ON m.resource_id = r.id AND m.user_id = r.user_id
         WHERE r.user_id = $1 AND r.type = 'mcp' AND r.status = 'enabled'
           AND m.connection_status = 'connected'
           AND m.tools_cached_at IS NOT NULL
           AND m.tools_cached_at > now() - interval '1 hour'
           AND r.id = ANY($2::uuid[])`,
        [userId, ids],
      )
    } else {
      found = await client.query<{ id: string }>(
        `SELECT id FROM resources
         WHERE user_id = $1 AND type = $2::resource_type AND status = 'enabled'
           AND id = ANY($3::uuid[])`,
        [userId, type, ids],
      )
    }
    if (found.rows.length !== ids.length) {
      const labels: Record<typeof type, string> = { skill: '技能', tool: '工具', mcp: 'MCP 服务' }
      throw validationError(field, `invalid_${type}_id`, `所选${labels[type]}不存在或不可用`)
    }
  }

  private async resolveEffectiveModel(
    client: PoolClient,
    userId: string,
    selectedModelId: string | null,
  ): Promise<ModelRow | null> {
    const queryModel = async (modelId: string): Promise<ModelRow | null> => {
      const res = await client.query<ModelRow>(
        `SELECT m.id, m.type::text AS type, m.status::text AS status, p.key_status, m.capabilities
         FROM models m
         JOIN providers p ON p.id = m.provider_id AND p.user_id = m.user_id
         WHERE m.id = $1 AND m.user_id = $2`,
        [modelId, userId],
      )
      return res.rows[0] ?? null
    }
    if (selectedModelId !== null) {
      return queryModel(selectedModelId)
    }
    const settings = await client.query<{ default_model_id: string | null }>(
      `SELECT default_model_id FROM user_settings WHERE user_id = $1`,
      [userId],
    )
    const defaultId = settings.rows[0]?.default_model_id ?? null
    if (defaultId) {
      const model = await queryModel(defaultId)
      if (model) return model
    }
    const fallback = await client.query<ModelRow>(
      `SELECT m.id, m.type::text AS type, m.status::text AS status, p.key_status, m.capabilities
       FROM models m
       JOIN providers p ON p.id = m.provider_id AND p.user_id = m.user_id
       WHERE m.user_id = $1 AND m.type = 'chat' AND m.status = 'enabled' AND p.key_status = 'active'
       ORDER BY m.created_at ASC, m.id ASC
       LIMIT 1`,
      [userId],
    )
    return fallback.rows[0] ?? null
  }
}
