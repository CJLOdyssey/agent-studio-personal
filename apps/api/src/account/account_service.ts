import type { Pool, PoolClient } from 'pg'
import type { AuditService } from '../audit/audit.service.js'
import type { AuthService } from '../auth/auth.service.js'
import { maskEmail, type EmailCipher } from '../auth/email.js'
import { AppError } from '../errors.js'

export const ACCOUNT_DELETION_GRACE_DAYS = 15
export const ACCOUNT_DELETE_JOB_MAX_ATTEMPTS = 5

interface AccountRow {
  id: string
  email: string
  status: 'active' | 'disabled' | 'pending_deletion' | 'deleted'
  deletion_due_at: Date | null
}

export interface AccountContext {
  requestId: string
  ip?: string
  userAgent?: string
}

export interface AccountServiceDeps {
  pool: Pool
  audit: AuditService
  auth: AuthService
  emailCipher: EmailCipher
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

export class AccountService {
  private readonly pool: Pool
  private readonly audit: AuditService
  private readonly auth: AuthService
  private readonly emailCipher: EmailCipher

  constructor(deps: AccountServiceDeps) {
    this.pool = deps.pool
    this.audit = deps.audit
    this.auth = deps.auth
    this.emailCipher = deps.emailCipher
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

  private async loadAccountForUpdate(client: PoolClient, userId: string): Promise<AccountRow> {
    const res = await client.query<AccountRow>(
      `SELECT id, email, status, deletion_due_at
       FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    )
    const row = res.rows[0]
    if (!row || row.status === 'disabled' || row.status === 'deleted') {
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    return row
  }

  async requestDeletion(
    userId: string,
    code: string,
    context: AccountContext,
  ): Promise<{ deletion_due_at: string }> {
    const precheck = await this.withUserContext(userId, async (client) => {
      const res = await client.query<AccountRow>(
        'SELECT id, email, status, deletion_due_at FROM users WHERE id = $1',
        [userId],
      )
      return res.rows[0]
    })
    if (!precheck || precheck.status === 'disabled' || precheck.status === 'deleted') {
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    if (precheck.status === 'pending_deletion') {
      throw new AppError(409, 'CONFLICT', '账号已处于注销冷静期')
    }
    const email = await this.emailCipher.decrypt(precheck.email)
    await this.auth.consumeEmailCode(email, code, 'account_delete')

    const result = await this.withUserContext(userId, async (client) => {
      const account = await this.loadAccountForUpdate(client, userId)
      if (account.status === 'pending_deletion') {
        throw new AppError(409, 'CONFLICT', '账号已处于注销冷静期')
      }
      const updated = await client.query<{ deletion_due_at: Date }>(
        `UPDATE users
         SET status = 'pending_deletion',
             deletion_requested_at = now(),
             deletion_due_at = now() + make_interval(days => $2),
             updated_at = now()
         WHERE id = $1 AND status = 'active'
         RETURNING deletion_due_at`,
        [userId, ACCOUNT_DELETION_GRACE_DAYS],
      )
      const dueAt = updated.rows[0]?.deletion_due_at
      if (!dueAt) throw new AppError(409, 'CONFLICT', '账号状态已变化，请重新登录后重试')

      await client.query(
        `UPDATE auth_sessions SET revoked_at = now()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId],
      )
      const job = await client.query<{ id: string }>(
        `INSERT INTO async_jobs (user_id, type, status, progress, payload, max_attempts, run_after)
         VALUES ($1, 'account_delete', 'queued', 0, '{}'::jsonb, $2, $3)
         RETURNING id`,
        [userId, ACCOUNT_DELETE_JOB_MAX_ATTEMPTS, dueAt],
      )
      const jobId = job.rows[0]?.id
      if (!jobId) throw new Error('insert account_delete job returned no row')
      return { deletion_due_at: iso(dueAt), job_id: jobId }
    })

    await this.audit.log({
      userId,
      category: '账号',
      action: 'account_deletion_requested',
      result: 'success',
      requestId: context.requestId,
      target: maskEmail(email),
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { deletion_due_at: result.deletion_due_at, job_id: result.job_id },
    })
    return { deletion_due_at: result.deletion_due_at }
  }

  async cancelDeletion(userId: string, context: AccountContext): Promise<void> {
    const precheck = await this.withUserContext(userId, async (client) => {
      const res = await client.query<AccountRow>(
        'SELECT id, email, status, deletion_due_at FROM users WHERE id = $1',
        [userId],
      )
      return res.rows[0]
    })
    if (!precheck || precheck.status === 'disabled' || precheck.status === 'deleted') {
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    const email = await this.emailCipher.decrypt(precheck.email)

    const changed = await this.withUserContext(userId, async (client) => {
      const account = await this.loadAccountForUpdate(client, userId)
      let restored = false
      if (account.status === 'pending_deletion') {
        await client.query(
          `UPDATE users
           SET status = 'active', deletion_requested_at = NULL, deletion_due_at = NULL, updated_at = now()
           WHERE id = $1 AND status = 'pending_deletion'`,
          [userId],
        )
        restored = true
      }
      const canceled = await client.query(
        `UPDATE async_jobs
         SET status = 'canceled', finished_at = now(), updated_at = now()
         WHERE user_id = $1 AND type = 'account_delete' AND status IN ('queued', 'running')`,
        [userId],
      )
      return restored || (canceled.rowCount ?? 0) > 0
    })

    if (changed) {
      await this.audit.log({
        userId,
        category: '账号',
        action: 'account_deletion_cancelled',
        result: 'success',
        requestId: context.requestId,
        target: maskEmail(email),
        ip: context.ip,
        userAgent: context.userAgent,
      })
    }
  }
}
