import type { Pool, PoolClient } from 'pg'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import {
  assertRawResourceTypeSupported,
  ensureSupportedResourceType,
  issueError,
  normalizeResourceDescription,
  parseResourceListQuery,
  parseResourceVersionHeader,
  resourceBulkSchema,
  resourceCreateSchema,
  resourceUpdateSchema,
  validateResourceContent,
  validateResourceName,
  validationError,
  zodError,
  type ResourceStatus,
  type SupportedResourceType,
} from './resources_validation.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ResourceRequestContext {
  requestId: string
  ip?: string
  userAgent?: string
}

export interface ResourceView {
  id: string
  type: SupportedResourceType | 'tool' | 'mcp'
  name: string
  description: string | null
  content: string | null
  status: ResourceStatus
  tool: null
  mcp: null
  reference_count: number
  version: number
  created_at: string
  updated_at: string
}

export interface AgentReferenceView {
  id: string
  name: string
  description: string | null
  icon: string | null
}

interface BaseResourceRow {
  id: string
  type: SupportedResourceType | 'tool' | 'mcp'
  name: string
  description: string | null
  content: string | null
  status: ResourceStatus
  version: number
  created_at: Date | string
  updated_at: Date | string
}

interface ResourceRow extends BaseResourceRow {
  reference_count: number
}

const BASE_COLUMNS = `r.id, r.type::text AS type, r.name, r.description, r.content,
  r.status::text AS status, r.version, r.created_at, r.updated_at`

const REFERENCE_COUNT_SQL = `CASE
  WHEN r.type = 'skill' THEN (
    SELECT count(*)::int FROM agents a
    WHERE a.user_id = r.user_id AND r.id = ANY(a.skill_ids)
  )
  WHEN r.type = 'prompt' THEN (
    SELECT count(*)::int FROM agents a
    WHERE a.user_id = r.user_id AND a.prompt_id = r.id
  )
  ELSE 0
END`

const VIEW_COLUMNS = `${BASE_COLUMNS}, ${REFERENCE_COUNT_SQL} AS reference_count`

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505'
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

function notFoundError(): AppError {
  return new AppError(404, 'NOT_FOUND', '资源不存在或无权访问')
}

function duplicateNameError(type: SupportedResourceType): AppError {
  const label = type === 'skill' ? '技能' : '提示词'
  return new AppError(409, 'CONFLICT', `${label}名称已存在`, [
    { field: 'name', reason: 'duplicate' },
  ])
}

function mapResource(row: ResourceRow): ResourceView {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    description: row.description,
    content: row.content,
    status: row.status,
    tool: null,
    mcp: null,
    reference_count: Number(row.reference_count ?? 0),
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

export class ResourcesService {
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

  async listResources(
    userId: string,
    rawQuery: { type?: unknown; status?: unknown; q?: unknown },
  ): Promise<{ items: ResourceView[] }> {
    const query = parseResourceListQuery(rawQuery)
    const conditions = ['r.user_id = $1']
    const params: unknown[] = [userId]
    if (query.type) {
      params.push(query.type)
      conditions.push(`r.type = $${params.length}::resource_type`)
    } else {
      conditions.push(`r.type IN ('skill', 'prompt')`)
    }
    if (query.status) {
      params.push(query.status)
      conditions.push(`r.status = $${params.length}::resource_status`)
    }
    if (query.q) {
      params.push(escapeLike(query.q))
      const placeholder = `$${params.length}`
      conditions.push(
        `(r.name ILIKE '%' || ${placeholder} || '%'
          OR COALESCE(r.description, '') ILIKE '%' || ${placeholder} || '%'
          OR COALESCE(r.content, '') ILIKE '%' || ${placeholder} || '%')`,
      )
    }
    const rows = await this.withUserContext(userId, async (client) => {
      const result = await client.query<ResourceRow>(
        `SELECT ${VIEW_COLUMNS}
         FROM resources r
         WHERE ${conditions.join(' AND ')}
         ORDER BY r.updated_at DESC, r.id DESC`,
        params,
      )
      return result.rows
    })
    return { items: rows.map(mapResource) }
  }

  async getResource(userId: string, resourceId: string): Promise<ResourceView> {
    if (!isUuid(resourceId)) throw notFoundError()
    const row = await this.withUserContext(userId, async (client) => {
      const result = await client.query<ResourceRow>(
        `SELECT ${VIEW_COLUMNS} FROM resources r WHERE r.id = $1 AND r.user_id = $2`,
        [resourceId, userId],
      )
      return result.rows[0] ?? null
    })
    if (!row) throw notFoundError()
    ensureSupportedResourceType(row.type)
    return mapResource(row)
  }

  async createResource(
    userId: string,
    rawBody: unknown,
    context: ResourceRequestContext,
  ): Promise<ResourceView> {
    assertRawResourceTypeSupported(rawBody)
    const parsed = resourceCreateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const type = ensureSupportedResourceType(parsed.data.type)
    const nameResult = validateResourceName(parsed.data.name)
    if (!nameResult.ok) throw issueError(nameResult.issue)
    const descriptionResult = normalizeResourceDescription(parsed.data.description)
    if (!descriptionResult.ok) throw issueError(descriptionResult.issue)
    const contentResult = validateResourceContent(type, parsed.data.content)
    if (!contentResult.ok) throw issueError(contentResult.issue)
    const name = nameResult.value
    const description = descriptionResult.value
    const content = contentResult.value
    const status: ResourceStatus = parsed.data.status ?? 'enabled'

    let row: ResourceRow
    try {
      row = await this.withUserContext(userId, async (client) => {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO resources (user_id, type, name, description, content, status)
           VALUES ($1, $2::resource_type, $3, $4, $5, $6::resource_status)
           RETURNING id`,
          [userId, type, name, description, content, status],
        )
        const created = await client.query<ResourceRow>(
          `SELECT ${VIEW_COLUMNS} FROM resources r WHERE r.id = $1 AND r.user_id = $2`,
          [inserted.rows[0]!.id, userId],
        )
        return created.rows[0]!
      })
    } catch (err) {
      if (isUniqueViolation(err)) throw duplicateNameError(type)
      throw err
    }

    const resource = mapResource(row)
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'resource.create',
      result: 'success',
      requestId: context.requestId,
      target: resource.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { resource_id: resource.id, resource_type: resource.type },
    })
    return resource
  }

  async updateResource(
    userId: string,
    resourceId: string,
    rawBody: unknown,
    ifMatch: string | undefined,
    context: ResourceRequestContext,
  ): Promise<ResourceView> {
    if (!isUuid(resourceId)) throw notFoundError()
    const parsed = resourceUpdateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    if (input.type !== undefined) {
      throw validationError('type', 'immutable', '资源类型创建后不可修改')
    }
    if (input.tool !== undefined) {
      throw validationError('tool', 'unsupported_field', '技能与提示词不支持工具专属配置')
    }
    if (input.mcp !== undefined) {
      throw validationError('mcp', 'unsupported_field', '技能与提示词不支持外部服务专属配置')
    }
    const changedFields = (['name', 'description', 'content', 'status'] as const).filter(
      (key) => input[key] !== undefined,
    )
    if (changedFields.length === 0) {
      throw validationError('body', 'empty', '至少提供一个可更新字段')
    }
    const headerVersion = parseResourceVersionHeader(ifMatch)
    if (input.version !== undefined && headerVersion !== null && input.version !== headerVersion) {
      throw validationError('version', 'mismatch', '版本参数不一致')
    }
    const expectedVersion = headerVersion ?? input.version ?? null

    const updatedRow = await this.withUserContext(userId, async (client) => {
      const currentRes = await client.query<BaseResourceRow>(
        `SELECT ${BASE_COLUMNS}
         FROM resources r
         WHERE r.id = $1 AND r.user_id = $2
         FOR UPDATE`,
        [resourceId, userId],
      )
      const current = currentRes.rows[0]
      if (!current) throw notFoundError()
      const type = ensureSupportedResourceType(current.type)
      if (expectedVersion !== null && current.version !== expectedVersion) {
        throw new AppError(409, 'CONFLICT', '资源已被其他操作修改，请刷新后重试', {
          field: 'version',
          current: current.version,
        })
      }

      let nextName = current.name
      if (input.name !== undefined) {
        const nameResult = validateResourceName(input.name)
        if (!nameResult.ok) throw issueError(nameResult.issue)
        nextName = nameResult.value
      }

      let nextDescription = current.description
      if (input.description !== undefined) {
        const descriptionResult = normalizeResourceDescription(input.description)
        if (!descriptionResult.ok) throw issueError(descriptionResult.issue)
        nextDescription = descriptionResult.value
      }

      let nextContent = current.content
      if (input.content !== undefined) {
        const contentResult = validateResourceContent(type, input.content)
        if (!contentResult.ok) throw issueError(contentResult.issue)
        nextContent = contentResult.value
      }

      const nextStatus = input.status ?? current.status
      const sets: string[] = []
      const values: unknown[] = []
      const add = (column: string, value: unknown, cast = ''): void => {
        values.push(value)
        sets.push(`${column} = $${values.length}${cast}`)
      }
      if (input.name !== undefined) add('name', nextName)
      if (input.description !== undefined) add('description', nextDescription)
      if (input.content !== undefined) add('content', nextContent)
      if (input.status !== undefined) add('status', nextStatus, '::resource_status')
      values.push(resourceId, userId)
      const idPlaceholder = `$${values.length - 1}`
      const userPlaceholder = `$${values.length}`
      try {
        await client.query(
          `UPDATE resources
           SET ${sets.join(', ')}, version = version + 1, updated_at = now()
           WHERE id = ${idPlaceholder} AND user_id = ${userPlaceholder}`,
          values,
        )
      } catch (err) {
        if (isUniqueViolation(err)) throw duplicateNameError(type)
        throw err
      }
      const refreshed = await client.query<ResourceRow>(
        `SELECT ${VIEW_COLUMNS} FROM resources r WHERE r.id = $1 AND r.user_id = $2`,
        [resourceId, userId],
      )
      return refreshed.rows[0]!
    })

    const resource = mapResource(updatedRow)
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'resource.update',
      result: 'success',
      requestId: context.requestId,
      target: resource.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        resource_id: resource.id,
        resource_type: resource.type,
        changed_fields: changedFields,
      },
    })
    return resource
  }

  async deleteResource(
    userId: string,
    resourceId: string,
    context: ResourceRequestContext,
  ): Promise<void> {
    if (!isUuid(resourceId)) throw notFoundError()
    const result = await this.withUserContext(userId, async (client) => {
      const currentRes = await client.query<BaseResourceRow>(
        `SELECT ${BASE_COLUMNS}
         FROM resources r
         WHERE r.id = $1 AND r.user_id = $2
         FOR UPDATE`,
        [resourceId, userId],
      )
      const current = currentRes.rows[0]
      if (!current) throw notFoundError()
      const type = ensureSupportedResourceType(current.type)

      let unbound = 0
      if (type === 'skill') {
        const refs = await client.query<{ id: string }>(
          `SELECT id FROM agents
           WHERE user_id = $1 AND $2::uuid = ANY(skill_ids)
           ORDER BY id
           FOR UPDATE`,
          [userId, resourceId],
        )
        if (refs.rows.length > 0) {
          await client.query(
            `UPDATE agents
             SET skill_ids = array_remove(skill_ids, $1::uuid),
                 version = version + 1,
                 updated_at = now()
             WHERE user_id = $2 AND $1::uuid = ANY(skill_ids)`,
            [resourceId, userId],
          )
        }
        unbound = refs.rows.length
      } else {
        const refs = await client.query<{ id: string }>(
          `SELECT id FROM agents
           WHERE user_id = $1 AND prompt_id = $2
           ORDER BY id
           FOR UPDATE`,
          [userId, resourceId],
        )
        if (refs.rows.length > 0) {
          await client.query(
            `UPDATE agents
             SET prompt_id = NULL,
                 version = version + 1,
                 updated_at = now()
             WHERE user_id = $1 AND prompt_id = $2`,
            [userId, resourceId],
          )
        }
        unbound = refs.rows.length
      }

      await client.query(`DELETE FROM resources WHERE id = $1 AND user_id = $2`, [
        resourceId,
        userId,
      ])
      return { current, unbound }
    })

    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'resource.delete',
      result: 'success',
      requestId: context.requestId,
      target: result.current.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        resource_id: result.current.id,
        resource_type: result.current.type,
        unbound_agent_count: result.unbound,
      },
    })
  }

  async listReferences(
    userId: string,
    resourceId: string,
  ): Promise<{ items: AgentReferenceView[] }> {
    if (!isUuid(resourceId)) throw notFoundError()
    const result = await this.withUserContext(userId, async (client) => {
      const currentRes = await client.query<Pick<BaseResourceRow, 'id' | 'type'>>(
        `SELECT id, type::text AS type FROM resources WHERE id = $1 AND user_id = $2`,
        [resourceId, userId],
      )
      const current = currentRes.rows[0]
      if (!current) throw notFoundError()
      const type = ensureSupportedResourceType(current.type)
      const agents = await client.query<AgentReferenceView>(
        type === 'skill'
          ? `SELECT id, name, description, icon FROM agents
             WHERE user_id = $1 AND $2::uuid = ANY(skill_ids)
             ORDER BY updated_at DESC, id DESC`
          : `SELECT id, name, description, icon FROM agents
             WHERE user_id = $1 AND prompt_id = $2
             ORDER BY updated_at DESC, id DESC`,
        [userId, resourceId],
      )
      return agents.rows
    })
    return { items: result }
  }

  async bulkResources(
    userId: string,
    rawBody: unknown,
    context: ResourceRequestContext,
  ): Promise<{ affected: number }> {
    const parsed = resourceBulkSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const ids = Array.from(new Set(parsed.data.ids))
    const action = parsed.data.action

    const result = await this.withUserContext(userId, async (client) => {
      const locked = await client.query<BaseResourceRow>(
        `SELECT ${BASE_COLUMNS}
         FROM resources r
         WHERE r.user_id = $1 AND r.id = ANY($2::uuid[])
         ORDER BY r.id
         FOR UPDATE`,
        [userId, ids],
      )
      if (locked.rows.length !== ids.length) throw notFoundError()
      for (const row of locked.rows) ensureSupportedResourceType(row.type)

      let unbound = 0
      if (action === 'enable' || action === 'disable') {
        const status: ResourceStatus = action === 'enable' ? 'enabled' : 'disabled'
        await client.query(
          `UPDATE resources
           SET status = $1::resource_status, version = version + 1, updated_at = now()
           WHERE user_id = $2 AND id = ANY($3::uuid[])`,
          [status, userId, ids],
        )
      } else {
        const skillIds = locked.rows.filter((row) => row.type === 'skill').map((row) => row.id)
        const promptIds = locked.rows.filter((row) => row.type === 'prompt').map((row) => row.id)
        const affectedAgents = await client.query<{
          id: string
          skill_ids: string[]
          prompt_id: string | null
        }>(
          `SELECT id, skill_ids, prompt_id
           FROM agents
           WHERE user_id = $1
             AND (
               (cardinality($2::uuid[]) > 0 AND skill_ids && $2::uuid[])
               OR (cardinality($3::uuid[]) > 0 AND prompt_id = ANY($3::uuid[]))
             )
           ORDER BY id
           FOR UPDATE`,
          [userId, skillIds, promptIds],
        )
        const skillSet = new Set(skillIds)
        const promptSet = new Set(promptIds)
        for (const agent of affectedAgents.rows) {
          const currentSkills = agent.skill_ids ?? []
          const nextSkills = currentSkills.filter((id) => !skillSet.has(id))
          const nextPromptId =
            agent.prompt_id !== null && promptSet.has(agent.prompt_id) ? null : agent.prompt_id
          if (nextSkills.length !== currentSkills.length || nextPromptId !== agent.prompt_id) {
            await client.query(
              `UPDATE agents
               SET skill_ids = $1::uuid[],
                   prompt_id = $2,
                   version = version + 1,
                   updated_at = now()
               WHERE id = $3 AND user_id = $4`,
              [nextSkills, nextPromptId, agent.id, userId],
            )
            unbound += 1
          }
        }
        await client.query(`DELETE FROM resources WHERE user_id = $1 AND id = ANY($2::uuid[])`, [
          userId,
          ids,
        ])
      }
      return {
        affected: locked.rows.length,
        unbound,
        types: Array.from(new Set(locked.rows.map((row) => row.type))),
      }
    })

    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: `resource.bulk_${action}`,
      result: 'success',
      requestId: context.requestId,
      target: `${result.affected} 项资源`,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        resource_ids: ids,
        resource_types: result.types,
        affected: result.affected,
        ...(action === 'delete' ? { unbound_agent_count: result.unbound } : {}),
      },
    })
    return { affected: result.affected }
  }
}
