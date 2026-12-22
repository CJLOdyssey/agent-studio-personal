import type { Pool } from 'pg'
import { AppError } from '../errors.js'
import {
  decodeChatCursor,
  encodeChatCursor,
  parseWith,
  requireUuidParam,
} from '../chat/chat_validation.js'
import { z } from 'zod'

export interface NotificationView {
  id: string
  type: 'success' | 'info' | 'warning' | 'danger'
  title: string
  body: string | null
  read_at: string | null
  link: Record<string, unknown> | null
  target_status: 'available' | 'deleted'
  created_at: string
}

interface NotificationRow {
  id: string
  type: NotificationView['type']
  title: string
  body: string | null
  read_at: Date | null
  link: Record<string, unknown> | null
  created_at: Date
  cursor_ts?: string
}

const notificationFilterSchema = z.enum(['all', 'unread', 'success', 'info', 'warning', 'danger'])
const notificationListQuerySchema = z
  .object({
    filter: notificationFilterSchema.default('all'),
    cursor: z.string().max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export type NotificationListQuery = z.infer<typeof notificationListQuerySchema>

const TARGET_TABLES = {
  conversation_id: 'conversations',
  task_id: 'scheduled_tasks',
  artifact_id: 'artifacts',
  todo_id: 'todos',
  project_id: 'projects',
  kb_id: 'knowledge_bases',
} as const

type TargetField = keyof typeof TARGET_TABLES

function linkString(link: Record<string, unknown> | null, field: string): string | null {
  const value = link?.[field]
  return typeof value === 'string' && value.length > 0 ? value : null
}

function primaryTargetField(link: Record<string, unknown> | null): TargetField | null {
  if (!link) return null
  const view = linkString(link, 'view')
  const tab = linkString(link, 'tab')
  if (view === 'chat') return 'conversation_id'
  if (view === 'workspace') {
    if (tab === 'scheduled') return 'task_id'
    if (tab === 'artifacts') return 'artifact_id'
    if (tab === 'projects') return 'project_id'
    if (tab === 'tasks' || tab === 'todos') return 'todo_id'
    for (const field of ['task_id', 'artifact_id', 'todo_id', 'project_id', 'kb_id'] as const) {
      if (linkString(link, field)) return field
    }
    return null
  }
  if (view === 'project') return 'project_id'
  if (view === 'knowledge' || view === 'kb') return 'kb_id'
  return null
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

export class NotificationsService {
  constructor(private readonly pool: Pool) {}

  private async withUserContext<T>(
    userId: string,
    fn: (client: import('pg').PoolClient) => Promise<T>,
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

  async list(
    userId: string,
    rawQuery: unknown,
  ): Promise<{ items: NotificationView[]; next_cursor: string | null }> {
    const query = parseWith(notificationListQuerySchema, rawQuery) as NotificationListQuery
    const cursor = decodeChatCursor(query.cursor)
    return this.withUserContext(userId, async (client) => {
      const conditions = ['user_id = $1']
      const params: unknown[] = [userId]
      if (query.filter === 'unread') {
        conditions.push('read_at IS NULL')
      } else if (query.filter !== 'all') {
        params.push(query.filter)
        conditions.push(`type = $${params.length}::notification_type`)
      }
      if (cursor) {
        params.push(cursor.ts, cursor.id)
        conditions.push(
          `(created_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        )
      }
      params.push(query.limit + 1)
      const res = await client.query<NotificationRow>(
        `SELECT id, type::text AS type, title, body, read_at, link, created_at,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_ts
           FROM notifications
          WHERE ${conditions.join(' AND ')}
          ORDER BY created_at DESC, id DESC
          LIMIT $${params.length}`,
        params,
      )
      const rows = res.rows
      const hasMore = rows.length > query.limit
      const page = hasMore ? rows.slice(0, query.limit) : rows
      const last = page[page.length - 1]
      const existence = new Map<TargetField, Set<string>>()
      const wanted = new Map<TargetField, Set<string>>()
      for (const row of page) {
        const field = primaryTargetField(row.link)
        const id = field ? linkString(row.link, field) : null
        if (!field || !id) continue
        const bucket = wanted.get(field) ?? new Set<string>()
        bucket.add(id)
        wanted.set(field, bucket)
      }
      for (const [field, ids] of wanted) {
        const table = TARGET_TABLES[field]
        const found = await client.query<{ id: string }>(
          `SELECT id::text AS id FROM ${table} WHERE user_id = $1 AND id = ANY($2::uuid[])`,
          [userId, [...ids]],
        )
        existence.set(field, new Set(found.rows.map((item) => item.id)))
      }
      const targetStatus = (link: Record<string, unknown> | null): 'available' | 'deleted' => {
        const field = primaryTargetField(link)
        if (!field) return 'available'
        const id = linkString(link, field)
        if (!id) return 'deleted'
        return existence.get(field)?.has(id) ? 'available' : 'deleted'
      }
      return {
        items: page.map((row) => ({
          id: row.id,
          type: row.type,
          title: row.title,
          body: row.body,
          read_at: iso(row.read_at),
          link: row.link && typeof row.link === 'object' ? row.link : null,
          target_status: targetStatus(row.link && typeof row.link === 'object' ? row.link : null),
          created_at: iso(row.created_at) ?? new Date(0).toISOString(),
        })),
        next_cursor: hasMore && last?.cursor_ts ? encodeChatCursor(last.cursor_ts, last.id) : null,
      }
    })
  }

  async unreadCount(userId: string): Promise<{ count: number }> {
    return this.withUserContext(userId, async (client) => {
      const res = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM notifications
          WHERE user_id = $1 AND read_at IS NULL`,
        [userId],
      )
      return { count: res.rows[0]?.count ?? 0 }
    })
  }

  async markRead(userId: string, notificationId: string): Promise<void> {
    requireUuidParam(notificationId, 'id')
    await this.withUserContext(userId, async (client) => {
      const updated = await client.query(
        `UPDATE notifications SET read_at = now()
          WHERE id = $1 AND user_id = $2 AND read_at IS NULL`,
        [notificationId, userId],
      )
      if ((updated.rowCount ?? 0) > 0) return
      const exists = await client.query(
        'SELECT 1 FROM notifications WHERE id = $1 AND user_id = $2',
        [notificationId, userId],
      )
      if (exists.rowCount === 0) throw new AppError(404, 'NOT_FOUND', '消息不存在')
    })
  }

  async markAllRead(userId: string): Promise<void> {
    await this.withUserContext(userId, async (client) => {
      await client.query(
        `UPDATE notifications SET read_at = now()
          WHERE user_id = $1 AND read_at IS NULL`,
        [userId],
      )
    })
  }
}
