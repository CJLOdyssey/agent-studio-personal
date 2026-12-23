import type { Pool, PoolClient } from 'pg'
import type { Logger } from 'pino'
import type { AuditService, AuditCategory, AuditResult } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import { parseWith } from '../chat/chat_validation.js'
import { mapBudgetSnapshot, type BudgetSnapshot } from '../usage/budget.js'
import {
  DEFAULT_AUTO_CLEANUP_DAYS,
  DEFAULT_AUTO_CLEANUP_ENABLED,
  DEFAULT_GLOBAL_INSTRUCTIONS,
  DEFAULT_MEMORY_ENABLED,
  DEFAULT_SENSITIVE_FILTER_ENABLED,
  DEFAULT_THEME,
} from './settings_defaults.js'
import {
  parseIfMatchVersion,
  settingsPatchSchema,
  usageEventsQuerySchema,
  usageSummaryQuerySchema,
  type SettingsPatchInput,
  type UsageEventsQuery,
  type UsageSummaryQuery,
} from './settings_validation.js'

export interface SettingsView {
  theme: 'light' | 'dark' | 'system'
  default_model_id: string | null
  global_instructions: string
  memory_enabled: boolean
  sensitive_filter_enabled: boolean
  auto_cleanup_enabled: boolean
  auto_cleanup_days: 90 | 180 | 365
  monthly_token_budget: number
  budget_hard_limit: boolean
  audit_retention_days: 90 | 180 | 365
  version: number
  updated_at: string
}

interface SettingsRow {
  theme: 'light' | 'dark' | 'system'
  default_model_id: string | null
  global_instructions: string
  memory_enabled: boolean
  sensitive_filter_enabled: boolean
  auto_cleanup_enabled: boolean
  auto_cleanup_days: number
  monthly_token_budget: string
  budget_hard_limit: boolean
  audit_retention_days: number
  version: number
  updated_at: Date
}

export interface SettingsContext {
  requestId: string
  ip?: string
  userAgent?: string
}

export interface UsageTotals {
  calls: number
  input_tokens: number
  output_tokens: number
  cost_estimate: number
  estimated_calls: number
}

export interface UsageSummaryView {
  totals: UsageTotals
  by_model: Array<UsageTotals & { model_name: string }>
  by_day: Array<UsageTotals & { date: string }>
  budget: BudgetSnapshot
}

export interface UsageEventView {
  id: string
  ts: string
  model_id: string | null
  model_name: string
  provider_name: string
  source: string
  agent_id: string | null
  task_id: string | null
  conversation_id: string | null
  input_tokens: number
  output_tokens: number
  calls: number
  usage_estimated: boolean
  cost_estimate: number
  status: string
}

export interface UsageEventsView {
  items: UsageEventView[]
  next_cursor: string | null
}

const SETTINGS_COLUMNS = `theme, default_model_id, global_instructions, memory_enabled,
  sensitive_filter_enabled, auto_cleanup_enabled, auto_cleanup_days, monthly_token_budget,
  budget_hard_limit, audit_retention_days, version, updated_at`

const MONTH_EXPR = `to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM')`
const MONTH_START_EXPR = `(date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')`

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function mapSettings(row: SettingsRow): SettingsView {
  return {
    theme: row.theme,
    default_model_id: row.default_model_id,
    global_instructions: row.global_instructions,
    memory_enabled: row.memory_enabled,
    sensitive_filter_enabled: row.sensitive_filter_enabled,
    auto_cleanup_enabled: row.auto_cleanup_enabled,
    auto_cleanup_days: row.auto_cleanup_days as 90 | 180 | 365,
    monthly_token_budget: Number(row.monthly_token_budget),
    budget_hard_limit: row.budget_hard_limit,
    audit_retention_days: row.audit_retention_days as 90 | 180 | 365,
    version: row.version,
    updated_at: iso(row.updated_at),
  }
}

export interface SettingsServiceDeps {
  pool: Pool
  audit: AuditService
  logger?: Logger
}

interface AuditDraft {
  category: AuditCategory
  action: string
  result: AuditResult
  metadata?: Record<string, unknown>
}

export class SettingsService {
  private readonly pool: Pool
  private readonly audit: AuditService

  constructor(deps: SettingsServiceDeps) {
    this.pool = deps.pool
    this.audit = deps.audit
  }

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

  private async ensureSettings(client: PoolClient, userId: string): Promise<SettingsRow> {
    await client.query(
      `INSERT INTO user_settings (user_id, global_instructions) VALUES ($1, $2)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId, DEFAULT_GLOBAL_INSTRUCTIONS],
    )
    const res = await client.query<SettingsRow>(
      `SELECT ${SETTINGS_COLUMNS} FROM user_settings WHERE user_id = $1`,
      [userId],
    )
    return res.rows[0]!
  }

  async getSettings(userId: string): Promise<SettingsView> {
    return this.withUserContext(userId, async (client) => {
      const row = await this.ensureSettings(client, userId)
      return mapSettings(row)
    })
  }

  async updateSettings(
    userId: string,
    rawBody: unknown,
    ifMatchRaw: string | undefined,
    context: SettingsContext,
  ): Promise<SettingsView> {
    const input = parseWith(settingsPatchSchema, rawBody) as SettingsPatchInput
    const ifMatch = parseIfMatchVersion(ifMatchRaw)
    if (Number.isNaN(ifMatch)) {
      throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
        { field: 'If-Match', reason: 'invalid_version' },
      ])
    }

    const result = await this.withUserContext(userId, async (client) => {
      const currentRow = await client.query<SettingsRow>(
        `SELECT ${SETTINGS_COLUMNS} FROM user_settings WHERE user_id = $1 FOR UPDATE`,
        [userId],
      )
      let current = currentRow.rows[0]
      if (!current) {
        await this.ensureSettings(client, userId)
        const inserted = await client.query<SettingsRow>(
          `SELECT ${SETTINGS_COLUMNS} FROM user_settings WHERE user_id = $1 FOR UPDATE`,
          [userId],
        )
        current = inserted.rows[0]!
      }
      if (ifMatch !== null && current.version !== ifMatch) {
        throw new AppError(409, 'CONFLICT', '设置已被修改，请刷新后重试', {
          field: 'version',
          current_version: current.version,
        })
      }

      const currentBudget = Number(current.monthly_token_budget)
      const currentHardLimit = current.budget_hard_limit
      const nextBudget =
        input.monthly_token_budget !== undefined ? input.monthly_token_budget : currentBudget
      if (input.budget_hard_limit === true && nextBudget === 0) {
        throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
          { field: 'budget_hard_limit', reason: 'budget_required' },
        ])
      }
      let nextHardLimit: boolean
      if (input.budget_hard_limit !== undefined) {
        nextHardLimit = input.budget_hard_limit
      } else if (nextBudget === 0) {
        nextHardLimit = false
      } else if (currentBudget === 0) {
        // Setting a budget for the first time defaults the hard limit to on.
        nextHardLimit = true
      } else {
        nextHardLimit = currentHardLimit
      }
      if (nextBudget === 0) nextHardLimit = false

      const budgetChanged = nextBudget !== currentBudget || nextHardLimit !== currentHardLimit
      if (budgetChanged && input.confirm !== true) {
        throw new AppError(
          400,
          'CONFIRMATION_REQUIRED',
          '修改预算或预算硬限制需要二次确认（confirm=true）',
          { field: 'confirm', reason: 'required' },
        )
      }

      let nextDefaultModelId = current.default_model_id
      if (input.default_model_id !== undefined) {
        const modelRes = await client.query<{
          id: string
          type: string
          status: string
        }>('SELECT id, type, status FROM models WHERE id = $1 AND user_id = $2', [
          input.default_model_id,
          userId,
        ])
        const model = modelRes.rows[0]
        if (!model) throw new AppError(404, 'NOT_FOUND', '模型不存在')
        if (model.type !== 'chat') {
          throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
            { field: 'default_model_id', reason: 'not_chat' },
          ])
        }
        if (model.status !== 'enabled') {
          throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
            { field: 'default_model_id', reason: 'model_disabled' },
          ])
        }
        nextDefaultModelId = model.id
      }

      const next = {
        theme: input.theme ?? current.theme,
        default_model_id: nextDefaultModelId,
        global_instructions: input.global_instructions ?? current.global_instructions,
        memory_enabled: input.memory_enabled ?? current.memory_enabled,
        sensitive_filter_enabled:
          input.sensitive_filter_enabled ?? current.sensitive_filter_enabled,
        auto_cleanup_enabled: input.auto_cleanup_enabled ?? current.auto_cleanup_enabled,
        auto_cleanup_days: input.auto_cleanup_days ?? current.auto_cleanup_days,
        monthly_token_budget: nextBudget,
        budget_hard_limit: nextHardLimit,
        audit_retention_days: input.audit_retention_days ?? current.audit_retention_days,
      }

      const changedFields: string[] = []
      if (next.theme !== current.theme) changedFields.push('theme')
      if (next.default_model_id !== current.default_model_id) changedFields.push('default_model_id')
      if (next.global_instructions !== current.global_instructions)
        changedFields.push('global_instructions')
      if (next.memory_enabled !== current.memory_enabled) changedFields.push('memory_enabled')
      if (next.sensitive_filter_enabled !== current.sensitive_filter_enabled)
        changedFields.push('sensitive_filter_enabled')
      if (next.auto_cleanup_enabled !== current.auto_cleanup_enabled)
        changedFields.push('auto_cleanup_enabled')
      if (next.auto_cleanup_days !== current.auto_cleanup_days)
        changedFields.push('auto_cleanup_days')
      if (nextBudget !== currentBudget) changedFields.push('monthly_token_budget')
      if (nextHardLimit !== currentHardLimit) changedFields.push('budget_hard_limit')
      if (next.audit_retention_days !== current.audit_retention_days)
        changedFields.push('audit_retention_days')

      if (changedFields.length === 0) {
        return { view: mapSettings(current), audits: [] as AuditDraft[] }
      }

      const updated = await client.query<SettingsRow>(
        `UPDATE user_settings
            SET theme = $2,
                default_model_id = $3,
                global_instructions = $4,
                memory_enabled = $5,
                sensitive_filter_enabled = $6,
                auto_cleanup_enabled = $7,
                auto_cleanup_days = $8,
                monthly_token_budget = $9,
                budget_hard_limit = $10,
                audit_retention_days = $11,
                version = version + 1,
                updated_at = now()
          WHERE user_id = $1
          RETURNING ${SETTINGS_COLUMNS}`,
        [
          userId,
          next.theme,
          next.default_model_id,
          next.global_instructions,
          next.memory_enabled,
          next.sensitive_filter_enabled,
          next.auto_cleanup_enabled,
          next.auto_cleanup_days,
          nextBudget,
          nextHardLimit,
          next.audit_retention_days,
        ],
      )

      const audits: AuditDraft[] = []
      if (budgetChanged) {
        audits.push({
          category: '用量统计',
          action: 'budget_updated',
          result: 'success',
          metadata: {
            changed_fields: changedFields.filter(
              (field) => field === 'monthly_token_budget' || field === 'budget_hard_limit',
            ),
            monthly_token_budget: nextBudget,
            budget_hard_limit: nextHardLimit,
            hard_limit_disabled: currentHardLimit && !nextHardLimit,
            previous_monthly_token_budget: currentBudget,
            previous_budget_hard_limit: currentHardLimit,
          },
        })
      }
      if (next.sensitive_filter_enabled !== current.sensitive_filter_enabled) {
        audits.push({
          category: '安全',
          action: next.sensitive_filter_enabled
            ? 'sensitive_filter_enabled'
            : 'sensitive_filter_disabled',
          result: 'success',
          metadata: {
            sensitive_filter_enabled: next.sensitive_filter_enabled,
            surface: 'input_attachment_output',
          },
        })
      }
      const otherChanged = changedFields.filter(
        (field) =>
          !['monthly_token_budget', 'budget_hard_limit', 'sensitive_filter_enabled'].includes(
            field,
          ),
      )
      if (otherChanged.length > 0) {
        audits.push({
          category: '系统',
          action: 'settings_updated',
          result: 'success',
          metadata: { changed_fields: otherChanged },
        })
      }
      return { view: mapSettings(updated.rows[0]!), audits }
    })

    for (const draft of result.audits) {
      await this.audit.log({
        userId,
        category: draft.category,
        action: draft.action,
        result: draft.result,
        requestId: context.requestId,
        target: 'settings',
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: draft.metadata ?? null,
      })
    }
    return result.view
  }

  async getCleanupPreview(userId: string): Promise<{
    eligible_count: number
    auto_cleanup_days: number
    auto_cleanup_enabled: boolean
  }> {
    return this.withUserContext(userId, async (client) => {
      const settings = await this.ensureSettings(client, userId)
      const res = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM conversations
          WHERE user_id = $1 AND status <> 'replying'
            AND updated_at < now() - make_interval(days => $2)`,
        [userId, settings.auto_cleanup_days],
      )
      return {
        eligible_count: res.rows[0]?.count ?? 0,
        auto_cleanup_days: settings.auto_cleanup_days,
        auto_cleanup_enabled: settings.auto_cleanup_enabled,
      }
    })
  }

  async runConversationCleanup(
    userId: string,
    context: SettingsContext,
  ): Promise<{ deleted_count: number; auto_cleanup_days: number }> {
    const result = await this.withUserContext(userId, async (client) => {
      const settings = await this.ensureSettings(client, userId)
      const due = await client.query<{ id: string }>(
        `SELECT id FROM conversations
          WHERE user_id = $1 AND status <> 'replying'
            AND updated_at < now() - make_interval(days => $2)
          FOR UPDATE`,
        [userId, settings.auto_cleanup_days],
      )
      const ids = due.rows.map((row) => row.id)
      if (ids.length === 0) return { deleted_count: 0, days: settings.auto_cleanup_days }
      await client.query(
        `UPDATE notifications
            SET link = jsonb_set(link, '{conversation_id}', 'null'::jsonb, true)
          WHERE user_id = $1
            AND link IS NOT NULL
            AND link->>'conversation_id' = ANY($2::text[])
            AND link->>'conversation_id' IS DISTINCT FROM 'null'`,
        [userId, ids],
      )
      const deleted = await client.query(
        `DELETE FROM conversations
          WHERE user_id = $1 AND id = ANY($2::uuid[]) AND status <> 'replying'`,
        [userId, ids],
      )
      return { deleted_count: deleted.rowCount ?? 0, days: settings.auto_cleanup_days }
    })
    await this.audit.log({
      userId,
      category: '助手',
      action: 'conversations_cleaned',
      result: 'success',
      requestId: context.requestId,
      target: 'conversations',
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        deleted_count: result.deleted_count,
        retention_days: result.days,
        mode: 'manual',
      },
    })
    return { deleted_count: result.deleted_count, auto_cleanup_days: result.days }
  }

  async resetSettings(userId: string, context: SettingsContext): Promise<SettingsView> {
    const result = await this.withUserContext(userId, async (client) => {
      const current = await this.ensureSettings(client, userId)
      const locked = await client.query<SettingsRow>(
        `SELECT ${SETTINGS_COLUMNS} FROM user_settings WHERE user_id = $1 FOR UPDATE`,
        [userId],
      )
      const row = locked.rows[0] ?? current
      const changedFields: string[] = []
      if (row.theme !== DEFAULT_THEME) changedFields.push('theme')
      if (row.global_instructions !== DEFAULT_GLOBAL_INSTRUCTIONS)
        changedFields.push('global_instructions')
      if (row.memory_enabled !== DEFAULT_MEMORY_ENABLED) changedFields.push('memory_enabled')
      if (row.sensitive_filter_enabled !== DEFAULT_SENSITIVE_FILTER_ENABLED)
        changedFields.push('sensitive_filter_enabled')
      if (row.auto_cleanup_enabled !== DEFAULT_AUTO_CLEANUP_ENABLED)
        changedFields.push('auto_cleanup_enabled')
      if (row.auto_cleanup_days !== DEFAULT_AUTO_CLEANUP_DAYS)
        changedFields.push('auto_cleanup_days')

      const memories = await client.query('DELETE FROM assistant_memories WHERE user_id = $1', [
        userId,
      ])
      let view: SettingsView
      if (changedFields.length === 0) {
        view = mapSettings(row)
      } else {
        const updated = await client.query<SettingsRow>(
          `UPDATE user_settings
              SET theme = $2,
                  global_instructions = $3,
                  memory_enabled = $4,
                  sensitive_filter_enabled = $5,
                  auto_cleanup_enabled = $6,
                  auto_cleanup_days = $7,
                  version = version + 1,
                  updated_at = now()
            WHERE user_id = $1
            RETURNING ${SETTINGS_COLUMNS}`,
          [
            userId,
            DEFAULT_THEME,
            DEFAULT_GLOBAL_INSTRUCTIONS,
            DEFAULT_MEMORY_ENABLED,
            DEFAULT_SENSITIVE_FILTER_ENABLED,
            DEFAULT_AUTO_CLEANUP_ENABLED,
            DEFAULT_AUTO_CLEANUP_DAYS,
          ],
        )
        view = mapSettings(updated.rows[0]!)
      }
      const audits: AuditDraft[] = []
      if (!row.sensitive_filter_enabled && DEFAULT_SENSITIVE_FILTER_ENABLED) {
        audits.push({
          category: '安全',
          action: 'sensitive_filter_enabled',
          result: 'success',
          metadata: {
            sensitive_filter_enabled: true,
            surface: 'input_attachment_output',
          },
        })
      }
      audits.push({
        category: '系统',
        action: 'settings_reset',
        result: 'success',
        metadata: {
          changed_fields: changedFields,
          memories_deleted: memories.rowCount ?? 0,
        },
      })
      return { view, audits }
    })
    for (const draft of result.audits) {
      await this.audit.log({
        userId,
        category: draft.category,
        action: draft.action,
        result: draft.result,
        requestId: context.requestId,
        target: 'settings',
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: draft.metadata ?? null,
      })
    }
    return result.view
  }

  async getUsageSummary(userId: string, rawQuery: unknown): Promise<UsageSummaryView> {
    const query = parseWith(usageSummaryQuerySchema, rawQuery) as UsageSummaryQuery
    return this.withUserContext(userId, async (client) => {
      const settings = await this.ensureSettings(client, userId)
      const conditions = ['user_id = $1']
      const params: unknown[] = [userId]
      if (query.range === 'month') {
        conditions.push(`ts >= ${MONTH_START_EXPR}`)
      } else if (query.range === '7d') {
        conditions.push(`ts >= now() - interval '7 days'`)
      } else {
        conditions.push(`ts >= now() - interval '30 days'`)
      }
      if (query.model) {
        params.push(query.model)
        conditions.push(`(model_id::text = $${params.length} OR model_name = $${params.length})`)
      }
      if (query.source) {
        params.push(query.source)
        conditions.push(`source = $${params.length}::usage_source`)
      }
      const where = conditions.join(' AND ')

      const totalsRes = await client.query<{
        calls: string
        input_tokens: string
        output_tokens: string
        cost_estimate: number
        estimated_calls: string
      }>(
        `SELECT COALESCE(sum(calls), 0)::bigint AS calls,
                COALESCE(sum(input_tokens), 0)::bigint AS input_tokens,
                COALESCE(sum(output_tokens), 0)::bigint AS output_tokens,
                COALESCE(sum(cost_estimate), 0)::float8 AS cost_estimate,
                COALESCE(sum(calls) FILTER (WHERE usage_estimated), 0)::bigint AS estimated_calls
           FROM usage_events
          WHERE ${where}`,
        params,
      )
      const totals = mapUsageTotals(totalsRes.rows[0]!)

      const byModelRes = await client.query<{
        model_name: string
        calls: string
        input_tokens: string
        output_tokens: string
        cost_estimate: number
        estimated_calls: string
      }>(
        `SELECT model_name,
                COALESCE(sum(calls), 0)::bigint AS calls,
                COALESCE(sum(input_tokens), 0)::bigint AS input_tokens,
                COALESCE(sum(output_tokens), 0)::bigint AS output_tokens,
                COALESCE(sum(cost_estimate), 0)::float8 AS cost_estimate,
                COALESCE(sum(calls) FILTER (WHERE usage_estimated), 0)::bigint AS estimated_calls
           FROM usage_events
          WHERE ${where}
          GROUP BY model_name
          ORDER BY (sum(input_tokens) + sum(output_tokens)) DESC, model_name ASC`,
        params,
      )

      const byDayRes = await client.query<{
        date: string
        calls: string
        input_tokens: string
        output_tokens: string
        cost_estimate: number
        estimated_calls: string
      }>(
        `SELECT to_char(ts AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD') AS date,
                COALESCE(sum(calls), 0)::bigint AS calls,
                COALESCE(sum(input_tokens), 0)::bigint AS input_tokens,
                COALESCE(sum(output_tokens), 0)::bigint AS output_tokens,
                COALESCE(sum(cost_estimate), 0)::float8 AS cost_estimate,
                COALESCE(sum(calls) FILTER (WHERE usage_estimated), 0)::bigint AS estimated_calls
           FROM usage_events
          WHERE ${where}
          GROUP BY 1
          ORDER BY 1 ASC`,
        params,
      )

      const monthUsedRes = await client.query<{ used_tokens: string }>(
        `SELECT GREATEST(
           COALESCE((
             SELECT tokens_used FROM usage_monthly_budget_counters
              WHERE user_id = $1 AND month = ${MONTH_EXPR}
           ), 0),
           COALESCE((
             SELECT sum(input_tokens + output_tokens) FROM usage_events
              WHERE user_id = $1 AND ts >= ${MONTH_START_EXPR}
           ), 0)
         )::bigint AS used_tokens`,
        [userId],
      )
      const budget = mapBudgetSnapshot(
        Number(settings.monthly_token_budget),
        Number(monthUsedRes.rows[0]?.used_tokens ?? 0),
        settings.budget_hard_limit,
      )
      return {
        totals,
        by_model: byModelRes.rows.map((row) => ({
          model_name: row.model_name,
          ...mapUsageTotals(row),
        })),
        by_day: byDayRes.rows.map((row) => ({
          date: row.date,
          ...mapUsageTotals(row),
        })),
        budget,
      }
    })
  }

  async listUsageEvents(userId: string, rawQuery: unknown): Promise<UsageEventsView> {
    const query = parseWith(usageEventsQuerySchema, rawQuery) as UsageEventsQuery
    const conditions = ['user_id = $1']
    const params: unknown[] = [userId]
    if (query.range === 'month') {
      conditions.push(`ts >= ${MONTH_START_EXPR}`)
    } else if (query.range === '7d') {
      conditions.push(`ts >= now() - interval '7 days'`)
    } else {
      conditions.push(`ts >= now() - interval '30 days'`)
    }
    if (query.model) {
      params.push(query.model)
      conditions.push(`(model_id::text = $${params.length} OR model_name = $${params.length})`)
    }
    if (query.source) {
      params.push(query.source)
      conditions.push(`source = $${params.length}::usage_source`)
    }
    if (query.cursor) {
      let cursor: { ts: string; id: string }
      try {
        const decoded = JSON.parse(
          Buffer.from(query.cursor, 'base64url').toString('utf8'),
        ) as unknown
        if (
          typeof decoded !== 'object' ||
          decoded === null ||
          typeof (decoded as { ts?: unknown }).ts !== 'string' ||
          typeof (decoded as { id?: unknown }).id !== 'string' ||
          Number.isNaN(Date.parse((decoded as { ts: string }).ts)) ||
          !/^[0-9a-f-]{36}$/i.test((decoded as { id: string }).id)
        ) {
          throw new Error('invalid cursor')
        }
        cursor = decoded as { ts: string; id: string }
      } catch {
        throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
          { field: 'cursor', reason: 'invalid' },
        ])
      }
      params.push(cursor.ts, cursor.id)
      conditions.push(`(ts, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`)
    }
    params.push(query.limit + 1)
    const limitParam = `$${params.length}`
    return this.withUserContext(userId, async (client) => {
      const res = await client.query<{
        id: string
        ts: Date
        model_id: string | null
        model_name: string
        provider_name: string
        source: string
        agent_id: string | null
        task_id: string | null
        conversation_id: string | null
        input_tokens: string
        output_tokens: string
        calls: number
        usage_estimated: boolean
        cost_estimate: number
        status: string
      }>(
        `SELECT id, ts, model_id, model_name, provider_name, source, agent_id, task_id,
                conversation_id, input_tokens, output_tokens, calls, usage_estimated,
                cost_estimate, status
           FROM usage_events
          WHERE ${conditions.join(' AND ')}
          ORDER BY ts DESC, id DESC
          LIMIT ${limitParam}`,
        params,
      )
      const hasMore = res.rows.length > query.limit
      const rows = hasMore ? res.rows.slice(0, query.limit) : res.rows
      const last = rows.at(-1)
      return {
        items: rows.map((row) => ({
          id: row.id,
          ts: iso(row.ts),
          model_id: row.model_id,
          model_name: row.model_name,
          provider_name: row.provider_name,
          source: row.source,
          agent_id: row.agent_id,
          task_id: row.task_id,
          conversation_id: row.conversation_id,
          input_tokens: Number(row.input_tokens),
          output_tokens: Number(row.output_tokens),
          calls: Number(row.calls),
          usage_estimated: row.usage_estimated,
          cost_estimate: Number(row.cost_estimate),
          status: row.status,
        })),
        next_cursor:
          hasMore && last
            ? Buffer.from(JSON.stringify({ ts: iso(last.ts), id: last.id }), 'utf8').toString(
                'base64url',
              )
            : null,
      }
    })
  }
}

function mapUsageTotals(row: {
  calls: string | number
  input_tokens: string | number
  output_tokens: string | number
  cost_estimate: string | number
  estimated_calls: string | number
}): UsageTotals {
  return {
    calls: Number(row.calls ?? 0),
    input_tokens: Number(row.input_tokens ?? 0),
    output_tokens: Number(row.output_tokens ?? 0),
    cost_estimate: Number(row.cost_estimate ?? 0),
    estimated_calls: Number(row.estimated_calls ?? 0),
  }
}
