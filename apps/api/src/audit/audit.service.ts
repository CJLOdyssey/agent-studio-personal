import { createHash } from 'node:crypto'
import type { Pool } from 'pg'
import type { Logger } from 'pino'
import type { AppConfig } from '@agentstudio/platform'
import { hashValue } from '../auth/email.js'

export type AuditCategory =
  | '项目'
  | '任务'
  | '模型服务'
  | '智能体'
  | '知识库与资源'
  | '工具与外部服务'
  | '助手'
  | '安全'
  | '用量统计'
  | '账号'
  | '系统'

export type AuditResult = 'success' | 'blocked' | 'failed'

export interface AuditLogInput {
  userId: string
  category: AuditCategory
  action: string
  result: AuditResult
  requestId: string
  target?: string | null
  ip?: string
  userAgent?: string
  /** Whitelisted structured fields only; never place secrets, bodies or raw email here. */
  metadata?: Record<string, unknown> | null
}

export interface AuditServiceDeps {
  config: AppConfig
  pool: Pool
  logger: Logger
}

/**
 * Append-only audit writer. A failed audit write never blocks the main business action:
 * it is emitted to the structured service log (alertable) and the action still completes.
 */
export class AuditService {
  private readonly config: AppConfig
  private readonly pool: Pool
  private readonly logger: Logger

  constructor(deps: AuditServiceDeps) {
    this.config = deps.config
    this.pool = deps.pool
    this.logger = deps.logger
  }

  async log(input: AuditLogInput): Promise<void> {
    const client = await this.pool.connect().catch(() => null)
    if (!client) {
      this.logger.error(
        {
          audit_write_failed: true,
          request_id: input.requestId,
          category: input.category,
          action: input.action,
        },
        'audit write failed: no database connection',
      )
      return
    }
    try {
      const ipHash = input.ip ? hashValue(input.ip, this.config.EMAIL_HMAC_KEY, 'ip') : null
      const userAgentHash = input.userAgent
        ? createHash('sha256').update(input.userAgent, 'utf8').digest()
        : null
      const requestId = (input.requestId || 'internal').slice(0, 64)
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.user_id', $1, true)", [input.userId])
      await client.query(
        `INSERT INTO audit_logs
          (user_id, category, action, target, result, ip_hash, user_agent_hash, request_id, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
        [
          input.userId,
          input.category,
          input.action.slice(0, 40),
          input.target ? input.target.slice(0, 200) : null,
          input.result,
          ipHash,
          userAgentHash,
          requestId,
          input.metadata ? JSON.stringify(input.metadata) : null,
        ],
      )
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      this.logger.error(
        {
          audit_write_failed: true,
          request_id: input.requestId,
          category: input.category,
          action: input.action,
          error: err instanceof Error ? err.name : 'unknown',
        },
        'audit write failed',
      )
    } finally {
      client.release()
    }
  }
}
