import type { Pool, PoolClient } from 'pg'
import { AppError } from '../errors.js'
import type { AuditService } from '../audit/audit.service.js'

export const MAX_MEMORIES_PER_USER = 20

interface MemoryRow {
  id: string
  content: string
  created_at: Date
}

export interface MemoryItem {
  id: string
  content: string
  created_at: string
}

function toMemoryItem(row: MemoryRow): MemoryItem {
  return {
    id: row.id,
    content: row.content,
    created_at: new Date(row.created_at).toISOString(),
  }
}

export interface MemoriesServiceDeps {
  pool: Pool
  audit: AuditService
}

export class MemoriesService {
  private readonly pool: Pool
  private readonly audit: AuditService

  constructor(deps: MemoriesServiceDeps) {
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

  async list(userId: string): Promise<{ items: MemoryItem[] }> {
    const rows = await this.withUserContext(userId, async (client) => {
      const res = await client.query<MemoryRow>(
        `SELECT id, content, created_at
         FROM assistant_memories
         WHERE user_id = $1
         ORDER BY created_at DESC, id DESC`,
        [userId],
      )
      return res.rows
    })
    return { items: rows.map(toMemoryItem) }
  }

  async create(
    userId: string,
    rawContent: string,
    context: { requestId: string; ip?: string; userAgent?: string },
  ): Promise<MemoryItem> {
    const content = rawContent.trim()
    const length = [...content].length
    if (length < 3 || length > 120) {
      throw new AppError(400, 'VALIDATION_ERROR', '记忆内容需为 3–120 个字符', [
        { field: 'content', reason: 'length' },
      ])
    }
    let created: MemoryItem
    try {
      created = await this.withUserContext(userId, async (client) => {
        // Serialize per-user creation on the user row so the 20-item cap holds under concurrency.
        await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId])
        const count = await client.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM assistant_memories WHERE user_id = $1`,
          [userId],
        )
        if ((count.rows[0]?.total ?? 0) >= MAX_MEMORIES_PER_USER) {
          throw new AppError(400, 'VALIDATION_ERROR', '最多保存 20 条长期记忆', [
            { field: 'content', reason: 'max_items' },
          ])
        }
        const res = await client.query<MemoryRow>(
          `INSERT INTO assistant_memories (user_id, content)
           VALUES ($1, $2)
           RETURNING id, content, created_at`,
          [userId, content],
        )
        const row = res.rows[0]
        if (!row) throw new Error('insert memory returned no row')
        return toMemoryItem(row)
      })
    } catch (err) {
      if (err instanceof Error && 'code' in err && (err as { code?: string }).code === '23505') {
        throw new AppError(409, 'CONFLICT', '该记忆已存在')
      }
      throw err
    }
    await this.audit.log({
      userId,
      category: '助手',
      action: 'memory_create',
      result: 'success',
      requestId: context.requestId,
      target: created.id,
      ip: context.ip,
      userAgent: context.userAgent,
    })
    return created
  }

  async remove(
    userId: string,
    memoryId: string,
    context: { requestId: string; ip?: string; userAgent?: string },
  ): Promise<void> {
    const deleted = await this.withUserContext(userId, async (client) => {
      const res = await client.query<{ id: string }>(
        `DELETE FROM assistant_memories
         WHERE id = $1 AND user_id = $2
         RETURNING id`,
        [memoryId, userId],
      )
      return res.rowCount === 1
    })
    if (!deleted) throw new AppError(404, 'NOT_FOUND', '记忆不存在')
    await this.audit.log({
      userId,
      category: '助手',
      action: 'memory_delete',
      result: 'success',
      requestId: context.requestId,
      target: memoryId,
      ip: context.ip,
      userAgent: context.userAgent,
    })
  }
}
