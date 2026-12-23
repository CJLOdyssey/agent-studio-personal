import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'

export interface ConversationCleanupLogger {
  info: (obj: Record<string, unknown>, msg: string) => void
  warn: (obj: Record<string, unknown>, msg: string) => void
}

export interface ConversationCleanupResult {
  deletedConversations: number
  affectedUsers: number
  deletedTrialToolCalls?: number
}

interface EligibleConversationRow {
  id: string
  user_id: string
  retention_days: number
}

/**
 * Deletes non-generating conversations older than each user's configured retention window.
 * Messages and tool_calls cascade via FK; artifacts and usage rows keep their history with
 * source_conversation_id/conversation_id set to NULL; notification links to the conversation
 * become null so the UI can show “目标已删除”. Audit records are never removed here.
 */
export async function cleanupExpiredConversations(input: {
  maintenancePool: Pool
  now?: Date
  userId?: string
  requireEnabled?: boolean
  limit?: number
  mode?: 'auto' | 'manual'
  logger?: ConversationCleanupLogger
}): Promise<ConversationCleanupResult> {
  const now = input.now ?? new Date()
  const mode = input.mode ?? 'auto'
  const limit = Math.max(1, Math.min(input.limit ?? 500, 5000))
  const client = await input.maintenancePool.connect()
  try {
    await client.query('BEGIN')
    const conditions = [
      `c.status <> 'replying'`,
      `c.updated_at < $1::timestamptz - make_interval(days => s.auto_cleanup_days)`,
    ]
    const params: unknown[] = [now]
    if (input.userId) {
      params.push(input.userId)
      conditions.push(`c.user_id = $${params.length}::uuid`)
    }
    if (input.requireEnabled !== false) {
      conditions.push('s.auto_cleanup_enabled = true')
    }
    params.push(limit)
    const eligible = await client.query<EligibleConversationRow>(
      `SELECT c.id, c.user_id, s.auto_cleanup_days AS retention_days
         FROM conversations c
         JOIN user_settings s ON s.user_id = c.user_id
        WHERE ${conditions.join(' AND ')}
        ORDER BY c.updated_at ASC, c.id ASC
        LIMIT $${params.length}
        FOR UPDATE OF c SKIP LOCKED`,
      params,
    )
    if (eligible.rows.length === 0) {
      await client.query('COMMIT')
      return { deletedConversations: 0, affectedUsers: 0 }
    }

    const byUser = new Map<string, { ids: string[]; retentionDays: number }>()
    for (const row of eligible.rows) {
      const bucket = byUser.get(row.user_id) ?? {
        ids: [],
        retentionDays: row.retention_days,
      }
      bucket.ids.push(row.id)
      byUser.set(row.user_id, bucket)
    }

    let deletedConversations = 0
    for (const [userId, bucket] of byUser) {
      const linkUpdate = await client.query(
        `UPDATE notifications
            SET link = jsonb_set(link, '{conversation_id}', 'null'::jsonb, true)
          WHERE user_id = $1
            AND link IS NOT NULL
            AND link->>'conversation_id' = ANY($2::text[])
            AND link->>'conversation_id' IS DISTINCT FROM 'null'`,
        [userId, bucket.ids],
      )
      void linkUpdate
      const deleted = await client.query(
        `DELETE FROM conversations
          WHERE user_id = $1
            AND id = ANY($2::uuid[])
            AND status <> 'replying'`,
        [userId, bucket.ids],
      )
      const count = deleted.rowCount ?? 0
      if (count === 0) continue
      deletedConversations += count
      const batchId = randomUUID().slice(0, 8)
      await client.query(
        `INSERT INTO audit_logs
           (user_id, category, action, target, result, request_id, metadata)
         VALUES ($1, '助手', $2, 'conversations', 'success', $3, $4::jsonb)`,
        [
          userId,
          mode === 'manual' ? 'conversations_cleaned' : 'conversations_auto_cleaned',
          `conversation-cleanup:${mode}:${userId.slice(0, 8)}:${batchId}`,
          JSON.stringify({
            deleted_count: count,
            retention_days: bucket.retentionDays,
            mode,
          }),
        ],
      )
    }
    await client.query('COMMIT')
    if (deletedConversations > 0) {
      input.logger?.info(
        {
          deleted_conversations: deletedConversations,
          affected_users: byUser.size,
          mode,
        },
        'expired conversations cleaned',
      )
    }
    return { deletedConversations, affectedUsers: byUser.size }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined)
    input.logger?.warn(
      { error: err instanceof Error ? err.name : 'unknown', mode },
      'conversation cleanup failed',
    )
    throw err
  } finally {
    client.release()
  }
}

/**
 * Trial tool calls have no conversation/message owner, so they follow each user's audit
 * retention window instead of conversation cleanup. Formal tool calls cascade with messages.
 */
export async function cleanupExpiredTrialToolCalls(input: {
  maintenancePool: Pool
  now?: Date
}): Promise<number> {
  const now = input.now ?? new Date()
  const result = await input.maintenancePool.query(
    `DELETE FROM tool_calls tc
      USING users u
      LEFT JOIN user_settings s ON s.user_id = u.id
      WHERE tc.user_id = u.id
        AND tc.conversation_id IS NULL
        AND tc.message_id IS NULL
        AND tc.created_at < $1::timestamptz - make_interval(days => COALESCE(s.audit_retention_days, 180))`,
    [now],
  )
  return result.rowCount ?? 0
}

/**
 * Removes audit rows older than each user's configured audit retention window (90/180/365).
 * Uses the maintenance connection because the application role has no DELETE privilege on audit_logs.
 */
export async function cleanupExpiredAuditLogs(input: {
  maintenancePool: Pool
  now?: Date
  limit?: number
  userId?: string
  logger?: ConversationCleanupLogger
}): Promise<number> {
  const now = input.now ?? new Date()
  const limit = Math.max(1, Math.min(input.limit ?? 2000, 10000))
  const params: unknown[] = [now, limit]
  let userFilter = ''
  if (input.userId) {
    params.push(input.userId)
    userFilter = `AND a.user_id = $${params.length}::uuid`
  }
  const result = await input.maintenancePool.query(
    `WITH expired AS (
       SELECT a.id
       FROM audit_logs a
       LEFT JOIN user_settings s ON s.user_id = a.user_id
       WHERE a.ts < $1::timestamptz
         - make_interval(days => COALESCE(s.audit_retention_days, 180))
         ${userFilter}
       ORDER BY a.ts ASC
       LIMIT $2
     )
     DELETE FROM audit_logs
     WHERE id IN (SELECT id FROM expired)`,
    params,
  )
  const deleted = result.rowCount ?? 0
  if (deleted > 0) {
    input.logger?.info({ deleted_audit_logs: deleted }, 'expired audit logs cleaned')
  }
  return deleted
}
