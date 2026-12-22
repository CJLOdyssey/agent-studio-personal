import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { createMaintenanceRunner, processAccountDeletionJob } from './account_deletion.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'

describe.skipIf(!enabled)('M1-07 account deletion maintenance worker integration', () => {
  const stamp = Date.now().toString(36)
  const userIds: string[] = []
  const jobIds: string[] = []
  let pool: pg.Pool
  let maintenancePool: pg.Pool
  let runner: ReturnType<typeof createMaintenanceRunner> | undefined

  const insertUser = async (input: {
    tag: string
    status: 'active' | 'pending_deletion'
    dueOffsetSql: string
  }): Promise<{ id: string; emailHash: Buffer }> => {
    const emailHash = randomBytes(32)
    const res = await pool.query<{ id: string }>(
      `INSERT INTO users (
         email, email_hash, status, terms_version, privacy_version, ai_notice_version,
         agreed_at, last_login_at, deletion_requested_at, deletion_due_at
       )
       VALUES (
         $1, $2, $3::user_status, '2026-12-01', '2026-12-01', '2026-12-01',
         now(), now(),
         CASE WHEN $3::text = 'pending_deletion' THEN now() - interval '1 day' ELSE NULL END,
         CASE WHEN $3::text = 'pending_deletion' THEN now() + (${input.dueOffsetSql}) ELSE NULL END
       )
       RETURNING id`,
      [`ciphertext-${input.tag}-${stamp}`, emailHash, input.status],
    )
    const id = res.rows[0]!.id
    userIds.push(id)
    return { id, emailHash }
  }

  const insertJob = async (
    userId: string,
    input: {
      type?: 'account_delete' | 'kb_ingest'
      status?: 'queued' | 'running' | 'succeeded'
      runAfterSql?: string
      maxAttempts?: number
    } = {},
  ): Promise<string> => {
    const res = await pool.query<{ id: string }>(
      `INSERT INTO async_jobs (user_id, type, status, progress, payload, max_attempts, run_after, finished_at)
       VALUES (
         $1, $2::async_job_type, $3::job_status,
         CASE WHEN $3::text = 'succeeded' THEN 100 ELSE 0 END,
         '{}'::jsonb, $4,
         now() + (${input.runAfterSql ?? "interval '-1 minute'"}),
         CASE WHEN $3::text = 'succeeded' THEN now() ELSE NULL END
       )
       RETURNING id`,
      [userId, input.type ?? 'account_delete', input.status ?? 'queued', input.maxAttempts ?? 3],
    )
    const id = res.rows[0]!.id
    jobIds.push(id)
    return id
  }

  const waitForStatus = async (
    jobId: string,
    expected: string[],
    timeoutMs = 15_000,
  ): Promise<{ status: string; result: unknown }> => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const res = await pool.query<{ status: string; result: unknown }>(
        'SELECT status, result FROM async_jobs WHERE id = $1',
        [jobId],
      )
      const row = res.rows[0]
      if (row && expected.includes(row.status)) return row
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error(`job ${jobId} did not reach ${expected.join('/')} in ${timeoutMs}ms`)
  }

  beforeAll(async () => {
    const maintenanceUrl =
      process.env.MAINTENANCE_DATABASE_URL ?? process.env.MIGRATION_DATABASE_URL
    if (!maintenanceUrl) throw new Error('MAINTENANCE_DATABASE_URL is required for worker tests')
    pool = new Pool({ connectionString: maintenanceUrl, max: 4 })
    maintenancePool = new Pool({ connectionString: maintenanceUrl, max: 4 })
    runner = createMaintenanceRunner({
      pool: maintenancePool,
      redisUrl: process.env.REDIS_URL ?? '',
    })
  }, 30_000)

  afterAll(async () => {
    await runner?.close().catch(() => undefined)
    if (pool) {
      if (userIds.length > 0) {
        await pool
          .query('DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])', [userIds])
          .catch(() => undefined)
        await pool
          .query('DELETE FROM async_jobs WHERE user_id = ANY($1::uuid[])', [userIds])
          .catch(() => undefined)
        await pool
          .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
          .catch(() => undefined)
      }
      for (const jobId of jobIds) {
        await pool.query('DELETE FROM async_jobs WHERE id = $1', [jobId]).catch(() => undefined)
      }
    }
    await maintenancePool?.end().catch(() => undefined)
    await pool?.end().catch(() => undefined)
  })

  it('sweeps due accounts, anonymizes data, keeps audit, cancels active and skips future jobs', async () => {
    const dueUser = await insertUser({
      tag: 'due',
      status: 'pending_deletion',
      dueOffsetSql: "interval '-1 minute'",
    })
    await pool.query(
      `INSERT INTO auth_sessions (user_id, refresh_token_hash, expires_at, revoked_at)
       VALUES ($1, $2, now() - interval '1 hour', now()),
              ($1, $3, now() + interval '1 day', NULL)`,
      [dueUser.id, randomBytes(32), randomBytes(32)],
    )
    await pool.query(`INSERT INTO assistant_memories (user_id, content) VALUES ($1, $2)`, [
      dueUser.id,
      `待清理记忆-${stamp}`,
    ])
    await pool.query(
      `INSERT INTO audit_logs (user_id, category, action, target, result, request_id)
       VALUES ($1, '账号', 'login', 'd***@example.test', 'success', $2)`,
      [dueUser.id, `login-${stamp}`],
    )
    const providerRow = await pool.query<{ id: string }>(
      `INSERT INTO providers (user_id, name, vendor_option, key_status)
       VALUES ($1, $2, 'deepseek', 'invalid') RETURNING id`,
      [dueUser.id, `删除测试供应商-${stamp}`],
    )
    const providerId = providerRow.rows[0]!.id
    const modelRow = await pool.query<{ id: string }>(
      `INSERT INTO models (user_id, provider_id, name, model_key, type)
       VALUES ($1, $2, $3, 'deepseek-chat', 'chat') RETURNING id`,
      [dueUser.id, providerId, `删除测试模型-${stamp}`],
    )
    await pool.query(`INSERT INTO user_settings (user_id, default_model_id) VALUES ($1, $2)`, [
      dueUser.id,
      modelRow.rows[0]!.id,
    ])
    const conversationRow = await pool.query<{ id: string }>(
      `INSERT INTO conversations (user_id, model_id, title)
       VALUES ($1, $2, $3) RETURNING id`,
      [dueUser.id, modelRow.rows[0]!.id, `删除测试对话-${stamp}`],
    )
    await pool.query(
      `INSERT INTO messages (user_id, conversation_id, role, status, content)
       VALUES ($1, $2, 'user', 'complete', '你好')`,
      [dueUser.id, conversationRow.rows[0]!.id],
    )
    await pool.query(
      `INSERT INTO usage_events
         (user_id, request_id, model_id, model_name, provider_name, source, conversation_id,
          input_tokens, output_tokens, status)
       VALUES ($1, $2, $3, 'deepseek-chat', 'DeepSeek', 'chat', $4, 10, 20, 'succeeded')`,
      [dueUser.id, `delete-${stamp}`, modelRow.rows[0]!.id, conversationRow.rows[0]!.id],
    )
    await pool.query(
      `INSERT INTO usage_monthly_budget_counters (user_id, month, tokens_used)
       VALUES ($1, to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM'), 30)`,
      [dueUser.id],
    )
    await pool.query(
      `INSERT INTO notifications (user_id, type, title, body)
       VALUES ($1, 'warning', '预算提醒', '测试账单清洗')`,
      [dueUser.id],
    )
    const scheduledTaskRow = await pool.query<{ id: string }>(
      `INSERT INTO scheduled_tasks (user_id, name, schedule_kind, schedule_time, schedule_preset, prompt)
       VALUES ($1, $2, 'daily', '08:30', 'daily_0830', '清理测试任务') RETURNING id`,
      [dueUser.id, `删除测试任务-${stamp}`],
    )
    const scheduledTaskId = scheduledTaskRow.rows[0]!.id
    const artifactRow = await pool.query<{ id: string }>(
      `INSERT INTO artifacts
         (user_id, source_conversation_id, source_task_id, name, content)
       VALUES ($1, $2, $3, $4, '定时任务成果正文') RETURNING id`,
      [dueUser.id, conversationRow.rows[0]!.id, scheduledTaskId, `删除测试成果-${stamp}.md`],
    )
    const artifactId = artifactRow.rows[0]!.id
    await pool.query(
      `INSERT INTO artifact_versions (artifact_id, user_id, revision, content, source)
       VALUES ($1, $2, 1, '定时任务成果正文', 'create')`,
      [artifactId, dueUser.id],
    )
    await pool.query(
      `INSERT INTO task_runs
         (user_id, task_id, status, trigger, attempt, idempotency_key,
          scheduled_for, queued_at, started_at, finished_at, conversation_id, artifact_id)
       VALUES ($1, $2, 'succeeded', 'manual', 1, $3, now(), now(), now(), now(), $4, $5)`,
      [dueUser.id, scheduledTaskId, `delete-run-${stamp}`, conversationRow.rows[0]!.id, artifactId],
    )
    const dueJob = await insertJob(dueUser.id)
    const otherJob = await insertJob(dueUser.id, { type: 'kb_ingest', status: 'succeeded' })

    const futureUser = await insertUser({
      tag: 'future',
      status: 'pending_deletion',
      dueOffsetSql: "interval '1 day'",
    })
    await pool.query(`INSERT INTO assistant_memories (user_id, content) VALUES ($1, $2)`, [
      futureUser.id,
      `未到期记忆-${stamp}`,
    ])
    const futureJob = await insertJob(futureUser.id, { runAfterSql: "interval '1 day'" })

    const activeUser = await insertUser({
      tag: 'active',
      status: 'active',
      dueOffsetSql: "interval '0 minutes'",
    })
    await pool.query(`INSERT INTO assistant_memories (user_id, content) VALUES ($1, $2)`, [
      activeUser.id,
      `已恢复记忆-${stamp}`,
    ])
    const activeJob = await insertJob(activeUser.id)

    const sweep = await runner!.sweep()
    expect(sweep.enqueued).toEqual(expect.arrayContaining([dueJob, activeJob]))
    expect(sweep.enqueued).not.toContain(futureJob)

    const succeeded = await waitForStatus(dueJob, ['succeeded', 'failed'])
    expect(succeeded.status).toBe('succeeded')
    const activeCanceled = await waitForStatus(activeJob, ['canceled', 'succeeded', 'failed'])
    expect(activeCanceled.status).toBe('canceled')
    const futureStillQueued = await pool.query<{ status: string }>(
      'SELECT status FROM async_jobs WHERE id = $1',
      [futureJob],
    )
    expect(futureStillQueued.rows[0]?.status).toBe('queued')

    const dueJobRow = await pool.query<{
      progress: number
      result: {
        job_id: string
        completed_at: string
        deleted_counts: Record<string, number>
        retained: string[]
      }
      error_code: string | null
      error_message: string | null
      attempt: number
      finished_at: Date | null
    }>(
      `SELECT progress, result, error_code, error_message, attempt, finished_at
       FROM async_jobs WHERE id = $1`,
      [dueJob],
    )
    const finished = dueJobRow.rows[0]!
    expect(finished.progress).toBe(100)
    expect(finished.error_code).toBeNull()
    expect(finished.error_message).toBeNull()
    expect(finished.attempt).toBe(1)
    expect(finished.finished_at).toBeInstanceOf(Date)
    expect(finished.result.job_id).toBe(dueJob)
    expect(Number.isFinite(new Date(finished.result.completed_at).getTime())).toBe(true)
    expect(finished.result.deleted_counts).toEqual({
      artifact_versions: 1,
      artifacts: 1,
      assistant_memories: 1,
      scheduled_tasks: 1,
      tool_calls: 0,
      task_runs: 1,
      auth_sessions: 2,
      files: 0,
      async_jobs: 1,
      user_settings: 1,
      kb_chunks: 0,
      kb_test_history: 0,
      kb_document_staging: 0,
      kb_documents: 0,
      knowledge_bases: 0,
      kb_folders: 0,
      cleanup_jobs: 0,
      outbox: 0,
      models: 1,
      providers: 1,
      conversations: 1,
      messages: 1,
      usage_events: 1,
      usage_monthly_budget_counters: 1,
      notifications: 1,
    })
    const remainingModelRows = await pool.query(
      `SELECT (SELECT count(*)::int FROM providers WHERE user_id = $1) AS providers,
              (SELECT count(*)::int FROM models WHERE user_id = $1) AS models,
              (SELECT count(*)::int FROM user_settings WHERE user_id = $1) AS settings`,
      [dueUser.id],
    )
    expect(remainingModelRows.rows[0]).toEqual({ providers: 0, models: 0, settings: 0 })
    expect(finished.result.retained).toEqual(['audit_logs', 'users.email_hash'])

    const tombstone = await pool.query<{
      status: string
      email: string
      email_hash: Buffer
      terms_version: string | null
      privacy_version: string | null
      ai_notice_version: string | null
      agreed_at: Date | null
      last_login_at: Date | null
      deletion_due_at: Date | null
    }>(
      `SELECT status, email, email_hash, terms_version, privacy_version, ai_notice_version,
              agreed_at, last_login_at, deletion_due_at
       FROM users WHERE id = $1`,
      [dueUser.id],
    )
    expect(tombstone.rows[0]).toMatchObject({
      status: 'deleted',
      email: '',
      terms_version: null,
      privacy_version: null,
      ai_notice_version: null,
      agreed_at: null,
      last_login_at: null,
    })
    expect(tombstone.rows[0]?.email_hash).toEqual(dueUser.emailHash)
    expect(tombstone.rows[0]?.deletion_due_at).toBeInstanceOf(Date)

    const remaining = await pool.query<{ memories: string; sessions: string; audits: string }>(
      `SELECT
        (SELECT count(*)::text FROM assistant_memories WHERE user_id = $1) AS memories,
        (SELECT count(*)::text FROM auth_sessions WHERE user_id = $1) AS sessions,
        (SELECT count(*)::text FROM audit_logs WHERE user_id = $1) AS audits`,
      [dueUser.id],
    )
    expect(remaining.rows[0]).toEqual({ memories: '0', sessions: '0', audits: '2' })
    const otherJobGone = await pool.query('SELECT id FROM async_jobs WHERE id = $1', [otherJob])
    expect(otherJobGone.rowCount).toBe(0)

    const auditRows = await pool.query<{
      action: string
      target: string | null
      result: string
      request_id: string
      metadata: Record<string, unknown> | null
    }>(
      `SELECT action, target, result, request_id, metadata
       FROM audit_logs WHERE user_id = $1 ORDER BY ts ASC, id ASC`,
      [dueUser.id],
    )
    expect(auditRows.rows.map((row) => row.action)).toEqual(['login', 'account_delete_completed'])
    const completionAudit = auditRows.rows[1]!
    expect(completionAudit).toMatchObject({
      action: 'account_delete_completed',
      target: null,
      result: 'success',
      request_id: `account_delete:${dueJob}`,
    })
    expect(completionAudit.metadata).toEqual(finished.result)

    const futureState = await pool.query<{ status: string; memories: string }>(
      `SELECT u.status,
              (SELECT count(*)::text FROM assistant_memories m WHERE m.user_id = u.id) AS memories
       FROM users u WHERE u.id = $1`,
      [futureUser.id],
    )
    expect(futureState.rows[0]).toEqual({ status: 'pending_deletion', memories: '1' })

    const activeState = await pool.query<{ status: string; memories: string }>(
      `SELECT u.status,
              (SELECT count(*)::text FROM assistant_memories m WHERE m.user_id = u.id) AS memories
       FROM users u WHERE u.id = $1`,
      [activeUser.id],
    )
    expect(activeState.rows[0]).toEqual({ status: 'active', memories: '1' })
    const activeAudit = await pool.query('SELECT id FROM audit_logs WHERE user_id = $1', [
      activeUser.id,
    ])
    expect(activeAudit.rowCount).toBe(0)

    const duplicate = await processAccountDeletionJob({ pool, jobId: dueJob })
    expect(duplicate).toEqual({
      processed: false,
      jobId: dueJob,
      reason: 'not_due_or_claimed',
    })

    const replayJob = await insertJob(dueUser.id)
    const replay = await processAccountDeletionJob({ pool, jobId: replayJob })
    expect(replay).toEqual({
      processed: false,
      jobId: replayJob,
      reason: 'already_deleted',
    })
    const replayRow = await pool.query<{
      status: string
      progress: number
      result: { already_deleted?: boolean; job_id?: string }
    }>('SELECT status, progress, result FROM async_jobs WHERE id = $1', [replayJob])
    expect(replayRow.rows[0]).toMatchObject({
      status: 'succeeded',
      progress: 100,
      result: { already_deleted: true, job_id: replayJob },
    })
    const auditAfterReplay = await pool.query<{ total: string }>(
      'SELECT count(*)::text AS total FROM audit_logs WHERE user_id = $1',
      [dueUser.id],
    )
    expect(auditAfterReplay.rows[0]?.total).toBe('2')
  }, 30_000)
})
