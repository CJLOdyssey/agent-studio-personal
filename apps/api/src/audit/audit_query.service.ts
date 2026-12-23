import type { Pool } from 'pg'
import { AUDIT_DEFAULT_RETENTION_DAYS } from '@agentstudio/contracts'
import { buildAuditListSql, encodeAuditCursor, type AuditListQuery } from './audit_filter.js'

interface AuditRow {
  id: string
  ts: Date
  category: string
  action: string
  target: string | null
  result: 'success' | 'blocked' | 'failed'
  request_id: string
  metadata: Record<string, unknown> | null
}

export interface AuditLogItem {
  id: string
  ts: string
  category: string
  action: string
  target: string | null
  result: 'success' | 'blocked' | 'failed'
  request_id: string
  metadata: Record<string, unknown> | null
}

export interface AuditListResult {
  items: AuditLogItem[]
  next_cursor: string | null
}

function toItem(row: AuditRow): AuditLogItem {
  return {
    id: row.id,
    ts: new Date(row.ts).toISOString(),
    category: row.category,
    action: row.action,
    target: row.target,
    result: row.result,
    request_id: row.request_id,
    metadata: row.metadata,
  }
}

/** Read-only audit queries scoped by RLS `app.user_id`; no update/delete methods exist. */
export class AuditQueryService {
  constructor(private readonly pool: Pool) {}

  async getRetentionDays(userId: string): Promise<number> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId])
      const res = await client.query<{ audit_retention_days: number }>(
        'SELECT audit_retention_days FROM user_settings WHERE user_id = $1',
        [userId],
      )
      await client.query('COMMIT')
      return res.rows[0]?.audit_retention_days ?? AUDIT_DEFAULT_RETENTION_DAYS
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  async list(userId: string, query: AuditListQuery): Promise<AuditListResult> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId])
      const sql = buildAuditListSql({
        userId,
        filter: query.filter,
        cursor: query.cursor,
        limit: query.limit,
      })
      const res = await client.query<AuditRow>(sql.text, sql.values)
      await client.query('COMMIT')
      const rows = res.rows.slice(0, query.limit)
      const hasMore = res.rows.length > query.limit
      const last = rows[rows.length - 1]
      return {
        items: rows.map(toItem),
        next_cursor:
          hasMore && last ? encodeAuditCursor(new Date(last.ts).toISOString(), last.id) : null,
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }
}
