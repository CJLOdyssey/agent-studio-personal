import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import pg from 'pg'
import {
  cleanupExpiredConversations,
  cleanupExpiredTrialToolCalls,
} from './conversation_cleanup.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'

describe.skipIf(!enabled)(
  'M4-08 conversation & trial tool-call cleanup with real PostgreSQL',
  () => {
    const adminUrl = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL ?? ''
    const createdUserIds: string[] = []
    let pool: pg.Pool

    beforeAll(async () => {
      pool = new Pool({ connectionString: adminUrl, max: 4 })
    })

    afterAll(async () => {
      if (pool && createdUserIds.length > 0) {
        await pool
          .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds])
          .catch(() => undefined)
      }
      await pool?.end().catch(() => undefined)
    })

    const seedUser = async (input: {
      tag: string
      enabled: boolean
      days: 90 | 180 | 365
      auditDays?: 90 | 180 | 365
    }): Promise<string> => {
      const id = randomUUID()
      createdUserIds.push(id)
      await pool.query(`INSERT INTO users (id, email, email_hash) VALUES ($1, $2, $3)`, [
        id,
        `m408w_${input.tag}_${id.slice(0, 8)}@example.test`,
        randomBytes(32),
      ])
      await pool.query(
        `INSERT INTO user_settings (user_id, auto_cleanup_enabled, auto_cleanup_days, audit_retention_days)
       VALUES ($1, $2, $3, $4)`,
        [id, input.enabled, input.days, input.auditDays ?? 180],
      )
      return id
    }

    const seedConversation = async (input: {
      userId: string
      title: string
      status: 'idle' | 'replying' | 'replied' | 'failed'
      updatedDaysAgo: number
    }): Promise<string> => {
      const id = randomUUID()
      await pool.query(
        `INSERT INTO conversations (id, user_id, title, status, updated_at)
       VALUES ($1, $2, $3, $4, now() - make_interval(days => $5))`,
        [id, input.userId, input.title, input.status, input.updatedDaysAgo],
      )
      return id
    }

    const seedMessage = async (
      userId: string,
      conversationId: string,
      content: string,
    ): Promise<string> => {
      const id = randomUUID()
      await pool.query(
        `INSERT INTO messages (id, user_id, conversation_id, role, content, status)
       VALUES ($1, $2, $3, 'assistant', $4, 'complete')`,
        [id, userId, conversationId, content],
      )
      return id
    }

    const seedToolCall = async (input: {
      userId: string
      conversationId?: string | null
      messageId?: string | null
      name?: string
      createdDaysAgo?: number
    }): Promise<string> => {
      const id = randomUUID()
      const hash = createHash('sha256').update(id).digest('hex')
      await pool.query(
        `INSERT INTO tool_calls
         (id, user_id, conversation_id, message_id, source, tool_name, risk_level,
          status, confirmation_status, arguments_hash, created_at)
       VALUES ($1, $2, $3, $4, 'builtin', $5, 'read_only', 'succeeded', 'not_required', $6,
               now() - make_interval(days => $7))`,
        [
          id,
          input.userId,
          input.conversationId ?? null,
          input.messageId ?? null,
          input.name ?? 'lookup',
          hash,
          input.createdDaysAgo ?? 0,
        ],
      )
      return id
    }

    it('auto-cleans expired non-replying conversations, cascades tool calls and keeps artifacts/usage/audits', async () => {
      const now = new Date()
      const enabledUser = await seedUser({ tag: 'auto', enabled: true, days: 90, auditDays: 90 })
      const disabledUser = await seedUser({ tag: 'disabled', enabled: false, days: 90 })

      const oldEnabled = await seedConversation({
        userId: enabledUser,
        title: '超期对话',
        status: 'replied',
        updatedDaysAgo: 120,
      })
      const oldAssistant = await seedMessage(enabledUser, oldEnabled, '旧回复')
      await seedMessage(enabledUser, oldEnabled, '旧问题')
      const oldToolCall = await seedToolCall({
        userId: enabledUser,
        conversationId: oldEnabled,
        messageId: oldAssistant,
      })
      const replyingOld = await seedConversation({
        userId: enabledUser,
        title: '生成中对话',
        status: 'replying',
        updatedDaysAgo: 120,
      })
      const replyingMessage = await seedMessage(enabledUser, replyingOld, '仍在生成')
      const recentEnabled = await seedConversation({
        userId: enabledUser,
        title: '近期对话',
        status: 'idle',
        updatedDaysAgo: 10,
      })
      const disabledOld = await seedConversation({
        userId: disabledUser,
        title: '关闭自动清理',
        status: 'idle',
        updatedDaysAgo: 120,
      })

      const artifactId = randomUUID()
      await pool.query(
        `INSERT INTO artifacts (id, user_id, source_conversation_id, name, content)
       VALUES ($1, $2, $3, '保留成果', '成果正文')`,
        [artifactId, enabledUser, oldEnabled],
      )
      const usageId = randomUUID()
      await pool.query(
        `INSERT INTO usage_events
         (id, user_id, model_name, provider_name, source, conversation_id, input_tokens, output_tokens)
       VALUES ($1, $2, 'cleanup-model', 'cleanup-provider', 'chat', $3, 10, 5)`,
        [usageId, enabledUser, oldEnabled],
      )
      const notificationId = randomUUID()
      await pool.query(
        `INSERT INTO notifications (id, user_id, type, title, link)
       VALUES ($1, $2, 'info', '旧对话通知', $3::jsonb)`,
        [
          notificationId,
          enabledUser,
          JSON.stringify({ view: 'chat', conversation_id: oldEnabled }),
        ],
      )

      const auto = await cleanupExpiredConversations({
        maintenancePool: pool,
        now,
        requireEnabled: true,
        mode: 'auto',
      })
      expect(auto.deletedConversations).toBeGreaterThanOrEqual(1)
      expect(auto.affectedUsers).toBeGreaterThanOrEqual(1)

      const remaining = await pool.query<{ id: string; title: string }>(
        'SELECT id, title FROM conversations WHERE id = ANY($1::uuid[])',
        [[oldEnabled, replyingOld, recentEnabled, disabledOld]],
      )
      expect(remaining.rows.map((row) => row.id).sort()).toEqual(
        [replyingOld, recentEnabled, disabledOld].sort(),
      )

      const messages = await pool.query('SELECT id FROM messages WHERE conversation_id = $1', [
        oldEnabled,
      ])
      expect(messages.rowCount).toBe(0)
      const calls = await pool.query('SELECT id FROM tool_calls WHERE id = $1', [oldToolCall])
      expect(calls.rowCount).toBe(0)
      expect(
        (await pool.query('SELECT id FROM tool_calls WHERE conversation_id = $1', [oldEnabled]))
          .rowCount,
      ).toBe(0)

      const artifact = await pool.query<{ source_conversation_id: string | null }>(
        'SELECT source_conversation_id FROM artifacts WHERE id = $1',
        [artifactId],
      )
      expect(artifact.rows[0]?.source_conversation_id).toBeNull()
      const usage = await pool.query<{ conversation_id: string | null }>(
        'SELECT conversation_id FROM usage_events WHERE id = $1',
        [usageId],
      )
      expect(usage.rows[0]?.conversation_id).toBeNull()
      const notification = await pool.query<{ link: { conversation_id?: unknown } }>(
        'SELECT link FROM notifications WHERE id = $1',
        [notificationId],
      )
      expect(notification.rows[0]?.link.conversation_id).toBeNull()

      const audit = await pool.query<{ action: string; metadata: Record<string, unknown> }>(
        `SELECT action, metadata FROM audit_logs
       WHERE user_id = $1 AND action = 'conversations_auto_cleaned'`,
        [enabledUser],
      )
      expect(audit.rowCount).toBe(1)
      expect(audit.rows[0]?.metadata).toMatchObject({
        retention_days: 90,
        mode: 'auto',
      })
      expect(Number(audit.rows[0]?.metadata.deleted_count)).toBeGreaterThanOrEqual(1)

      // Manual cleanup ignores auto_cleanup_enabled but never touches replying or other users.
      const manual = await cleanupExpiredConversations({
        maintenancePool: pool,
        now,
        userId: disabledUser,
        requireEnabled: false,
        mode: 'manual',
      })
      expect(manual.deletedConversations).toBe(1)
      expect(
        (
          await pool.query('SELECT id FROM conversations WHERE id = ANY($1::uuid[])', [
            [replyingOld, recentEnabled, disabledOld],
          ])
        ).rows
          .map((row) => row.id)
          .sort(),
      ).toEqual([replyingOld, recentEnabled].sort())
      expect(
        (
          await pool.query(
            `SELECT metadata FROM audit_logs WHERE user_id = $1 AND action = 'conversations_cleaned'`,
            [disabledUser],
          )
        ).rows[0]?.metadata,
      ).toMatchObject({ mode: 'manual', retention_days: 90 })

      // No eligible rows remains idempotent.
      const again = await cleanupExpiredConversations({
        maintenancePool: pool,
        now,
        requireEnabled: true,
        mode: 'auto',
      })
      expect(again.deletedConversations).toBe(0)

      // Keep isolation: the replying conversation and its message still exist.
      expect(
        (await pool.query('SELECT 1 FROM messages WHERE id = $1', [replyingMessage])).rowCount,
      ).toBe(1)
    })

    it('purges only expired trial tool calls using each user audit retention window', async () => {
      const now = new Date()
      const user90 = await seedUser({ tag: 'ret90', enabled: false, days: 90, auditDays: 90 })
      const user365 = await seedUser({ tag: 'ret365', enabled: false, days: 90, auditDays: 365 })
      const expiredTrial = await seedToolCall({
        userId: user90,
        name: 'trial-old',
        createdDaysAgo: 120,
      })
      const recentTrial = await seedToolCall({
        userId: user90,
        name: 'trial-recent',
        createdDaysAgo: 10,
      })
      const keptByRetention = await seedToolCall({
        userId: user365,
        name: 'trial-365',
        createdDaysAgo: 120,
      })
      const conv = await seedConversation({
        userId: user90,
        title: '正式对话调用',
        status: 'idle',
        updatedDaysAgo: 1,
      })
      const msg = await seedMessage(user90, conv, '回复')
      const formal = await seedToolCall({
        userId: user90,
        conversationId: conv,
        messageId: msg,
        name: 'formal-old',
        createdDaysAgo: 200,
      })

      const deleted = await cleanupExpiredTrialToolCalls({ maintenancePool: pool, now })
      expect(deleted).toBeGreaterThanOrEqual(1)
      const remaining = await pool.query<{ id: string }>(
        'SELECT id FROM tool_calls WHERE id = ANY($1::uuid[])',
        [[expiredTrial, recentTrial, keptByRetention, formal]],
      )
      expect(remaining.rows.map((row) => row.id).sort()).toEqual(
        [recentTrial, keptByRetention, formal].sort(),
      )
    })
  },
)
