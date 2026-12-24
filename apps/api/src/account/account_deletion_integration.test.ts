import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'

interface InjectResult {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
  json: () => unknown
}

interface TestInstance {
  ready: () => Promise<void>
  inject: (options: {
    method: 'GET' | 'POST' | 'DELETE'
    url: string
    payload?: unknown
    headers?: Record<string, string>
    remoteAddress?: string
  }) => Promise<InjectResult>
}

interface ErrorBody {
  error: { code: string; message: string; request_id: string; details?: unknown }
}

interface VerifyBody {
  access_token: string
  user: {
    id: string
    email_masked: string
    status: string
    deletion_due_at: string | null
  }
}

interface MemoryBody {
  id: string
  content: string
}

interface AccountBody {
  id: string
  email_masked: string
  status: string
  deletion_due_at: string | null
}

interface DeletionBody {
  deletion_due_at: string
}

const TERMS = {
  agree_terms: true,
  terms_version: '2026-12-01',
  privacy_version: '2026-12-01',
  ai_notice_version: '2026-12-01',
}

function header(res: InjectResult, name: string): string {
  const value = res.headers[name]
  return Array.isArray(value) ? value.join('; ') : (value ?? '')
}

function cookieToken(res: InjectResult): string {
  const match = /refresh_token=([^;]+)/.exec(header(res, 'set-cookie'))
  if (!match?.[1]) throw new Error('refresh token cookie missing')
  return decodeURIComponent(match[1])
}

function csrfTokenFrom(res: InjectResult): string {
  const match = /(?:^|; |, )csrf_token=([^;]+)/.exec(header(res, 'set-cookie'))
  if (!match?.[1]) throw new Error('csrf token cookie missing')
  return decodeURIComponent(match[1])
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

describe.skipIf(!enabled)('M1-07 account deletion, cancellation and RLS integration', () => {
  const capture = new CaptureMailProvider()
  const stamp = Date.now().toString(36)
  const ipBase = Math.floor(Math.random() * 100) + 20
  const emails: string[] = []
  const ips: string[] = []
  const refreshTokens: string[] = []
  let seq = 0
  let runtime: ApiRuntime
  let instance: TestInstance
  let adminPool: pg.Pool
  let appPool: pg.Pool
  let redis: Redis

  const nextEmail = (tag: string): string => {
    seq += 1
    const email = `m107_${tag}_${stamp}_${seq}@example.test`
    emails.push(email)
    return email
  }

  const nextIp = (): string => {
    const ip = `198.51.102.${ipBase + ips.length + 1}`
    ips.push(ip)
    return ip
  }

  const inject = async (
    method: 'GET' | 'POST' | 'DELETE',
    url: string,
    opts: { payload?: unknown; headers?: Record<string, string>; ip?: string } = {},
  ): Promise<InjectResult> =>
    instance.inject({
      method,
      url,
      payload: opts.payload,
      headers: opts.headers as Record<string, string> | undefined,
      remoteAddress: opts.ip,
    })

  const emailHashHex = (email: string): string =>
    hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')

  const sendLoginCode = async (email: string, ip: string): Promise<string> => {
    const hash = emailHashHex(email)
    await redis.del(`auth:rl:cooldown:${hash}`)
    const sent = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip })
    expect(sent.statusCode).toBe(200)
    const code = capture.lastCodeFor(email, 'login')
    if (!code) throw new Error('captured verification code missing')
    return code
  }

  const sendDeletionCode = async (
    email: string,
    ip: string,
    accessToken: string,
  ): Promise<string> => {
    const hash = emailHashHex(email)
    await redis.del(`auth:rl:cooldown:account_delete:${hash}`)
    const sent = await inject('POST', '/v1/me/email-code', {
      payload: { purpose: 'account_delete' },
      ip,
      headers: { authorization: `Bearer ${accessToken}` },
    })
    expect(sent.statusCode).toBe(200)
    const code = capture.lastCodeFor(email, 'account_delete')
    if (!code) throw new Error('captured account_delete code missing')
    return code
  }

  const login = async (
    email: string,
    ip: string,
    userAgent: string,
  ): Promise<{
    verify: InjectResult
    body: VerifyBody
    refreshToken: string
    csrfToken: string
  }> => {
    const code = await sendLoginCode(email, ip)
    const verify = await inject('POST', '/v1/auth/email/verify', {
      payload: { email, code, ...TERMS },
      ip,
      headers: { 'user-agent': userAgent },
    })
    expect(verify.statusCode).toBe(200)
    const body = verify.json() as VerifyBody
    const refreshToken = cookieToken(verify)
    const csrfToken = csrfTokenFrom(verify)
    refreshTokens.push(refreshToken)
    return { verify, body, refreshToken, csrfToken }
  }

  const withUserContext = async <T>(
    pool: pg.Pool,
    userId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> => {
    const client = await pool.connect()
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

  beforeAll(async () => {
    runtime = await createApp({ mailProvider: capture })
    instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
    await instance.ready()
    adminPool = new Pool({
      connectionString: process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL,
      max: 4,
    })
    appPool = new Pool({ connectionString: runtime.config.DATABASE_URL, max: 6 })
    redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })
  }, 30_000)

  afterAll(async () => {
    if (redis && runtime) {
      const key = runtime.config.EMAIL_HMAC_KEY
      for (const email of emails) {
        const hash = hashEmail(email, key).toString('hex')
        await redis
          .del(
            `auth:code:${hash}`,
            `auth:lock:${hash}`,
            `auth:code:account_delete:${hash}`,
            `auth:lock:account_delete:${hash}`,
            `auth:rl:cooldown:${hash}`,
            `auth:rl:email:hour:${hash}`,
            `auth:rl:email:day:${hash}`,
          )
          .catch(() => undefined)
      }
      for (const ip of ips) {
        const hash = hashValueHex(ip, key, 'ip')
        await redis.del(`auth:rl:ip:hour:${hash}`, `auth:rl:ip:day:${hash}`).catch(() => undefined)
      }
      for (const token of refreshTokens) {
        await redis.del(`auth:refresh:used:${sha256Hex(token)}`).catch(() => undefined)
      }
    }
    if (adminPool && runtime) {
      const hashes = emails.map((email) => hashEmail(email, runtime.config.EMAIL_HMAC_KEY))
      const users = await adminPool
        .query<{ id: string }>('SELECT id FROM users WHERE email_hash = ANY($1::bytea[])', [hashes])
        .catch(() => ({ rows: [] as { id: string }[] }))
      const ids = users.rows.map((row) => row.id)
      if (ids.length > 0) {
        await adminPool
          .query('DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])', [ids])
          .catch(() => undefined)
        await adminPool
          .query('DELETE FROM async_jobs WHERE user_id = ANY($1::uuid[])', [ids])
          .catch(() => undefined)
        await adminPool
          .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [ids])
          .catch(() => undefined)
      }
    }
    await appPool?.end().catch(() => undefined)
    await adminPool?.end().catch(() => undefined)
    await redis?.quit().catch(() => undefined)
    await runtime?.close().catch(() => undefined)
  })

  it('requests deletion, restricts grace period, cancels and re-requests deletion', async () => {
    const email = nextEmail('flow')
    const ip1 = nextIp()
    const login1 = await login(email, ip1, 'm107-flow-a')
    const login2 = await login(email, nextIp(), 'm107-flow-b')
    const userId = login1.body.user.id
    expect(login1.body.user.status).toBe('active')
    expect(login2.body.user.status).toBe('active')

    const createdMemory = await inject('POST', '/v1/settings/memories', {
      payload: { content: `注销前记忆-${stamp}` },
      ip: ip1,
      headers: { authorization: `Bearer ${login1.body.access_token}` },
    })
    expect(createdMemory.statusCode).toBe(201)
    const memoryId = (createdMemory.json() as MemoryBody).id

    const deleteCode = await sendDeletionCode(email, nextIp(), login1.body.access_token)
    const deletionIp = nextIp()
    const deletion = await inject('DELETE', '/v1/me', {
      payload: { code: deleteCode },
      ip: deletionIp,
      headers: { authorization: `Bearer ${login1.body.access_token}` },
    })
    expect(deletion.statusCode).toBe(202)
    const due = (deletion.json() as DeletionBody).deletion_due_at
    const dueMs = new Date(due).getTime()
    expect(Math.abs(dueMs - (Date.now() + 15 * 24 * 60 * 60 * 1000))).toBeLessThan(5 * 60_000)
    expect(header(deletion, 'set-cookie')).toContain('refresh_token=')
    expect(header(deletion, 'set-cookie')).toContain('csrf_token=')
    expect(header(deletion, 'set-cookie')).toContain('Max-Age=0')

    const userRow = await adminPool.query<{
      status: string
      deletion_requested_at: Date | null
      deletion_due_at: Date | null
    }>('SELECT status, deletion_requested_at, deletion_due_at FROM users WHERE id = $1', [userId])
    expect(userRow.rows[0]?.status).toBe('pending_deletion')
    expect(userRow.rows[0]?.deletion_requested_at).toBeInstanceOf(Date)
    expect(new Date(userRow.rows[0]!.deletion_due_at!).toISOString()).toBe(due)

    const sessions = await adminPool.query<{ total: string; active: string }>(
      `SELECT count(*)::text AS total,
              count(*) FILTER (WHERE revoked_at IS NULL)::text AS active
       FROM auth_sessions WHERE user_id = $1`,
      [userId],
    )
    expect(sessions.rows[0]).toEqual({ total: '2', active: '0' })

    const jobRow = await adminPool.query<{
      id: string
      type: string
      status: string
      progress: number
      max_attempts: number
      run_after: Date
    }>(
      `SELECT id, type, status, progress, max_attempts, run_after
       FROM async_jobs WHERE user_id = $1`,
      [userId],
    )
    expect(jobRow.rowCount).toBe(1)
    const firstJob = jobRow.rows[0]!
    expect(firstJob.type).toBe('account_delete')
    expect(firstJob.status).toBe('queued')
    expect(firstJob.progress).toBe(0)
    expect(firstJob.max_attempts).toBe(5)
    expect(new Date(firstJob.run_after).toISOString()).toBe(due)

    const requestedAudit = await adminPool.query<{
      category: string
      action: string
      result: string
      target: string | null
      request_id: string
      metadata: Record<string, unknown> | null
    }>(
      `SELECT category, action, result, target, request_id, metadata
       FROM audit_logs WHERE user_id = $1 AND action = 'account_deletion_requested'`,
      [userId],
    )
    expect(requestedAudit.rowCount).toBe(1)
    expect(requestedAudit.rows[0]).toMatchObject({
      category: '账号',
      action: 'account_deletion_requested',
      result: 'success',
      target: login1.body.user.email_masked,
      request_id: header(deletion, 'x-request-id'),
    })
    expect(requestedAudit.rows[0]?.metadata).toMatchObject({
      deletion_due_at: due,
      job_id: firstJob.id,
    })
    expect(JSON.stringify(requestedAudit.rows[0])).not.toContain(email)
    expect(JSON.stringify(requestedAudit.rows[0])).not.toContain(deleteCode)

    const revokedAccess = await inject('GET', '/v1/me', {
      ip: ip1,
      headers: { authorization: `Bearer ${login1.body.access_token}` },
    })
    expect(revokedAccess.statusCode).toBe(401)
    expect((revokedAccess.json() as ErrorBody).error.code).toBe('UNAUTHENTICATED')
    const revokedWrite = await inject('POST', '/v1/settings/memories', {
      payload: { content: `吊销后写入-${stamp}` },
      ip: ip1,
      headers: { authorization: `Bearer ${login2.body.access_token}` },
    })
    expect(revokedWrite.statusCode).toBe(401)

    const pendingLogin = await login(email, nextIp(), 'm107-pending')
    expect(pendingLogin.body.user.status).toBe('pending_deletion')
    expect(pendingLogin.body.user.deletion_due_at).toBe(due)
    const pendingToken = pendingLogin.body.access_token
    const stillPending = await adminPool.query<{ status: string }>(
      'SELECT status FROM users WHERE id = $1',
      [userId],
    )
    expect(stillPending.rows[0]?.status).toBe('pending_deletion')

    const me = await inject('GET', '/v1/me', {
      ip: nextIp(),
      headers: { authorization: `Bearer ${pendingToken}` },
    })
    expect(me.statusCode).toBe(200)
    expect((me.json() as AccountBody).status).toBe('pending_deletion')
    expect((me.json() as AccountBody).deletion_due_at).toBe(due)

    const blockedWrite = await inject('POST', '/v1/settings/memories', {
      payload: { content: `冷静期写入-${stamp}` },
      ip: nextIp(),
      headers: { authorization: `Bearer ${pendingToken}` },
    })
    expect(blockedWrite.statusCode).toBe(403)
    const blockedError = (blockedWrite.json() as ErrorBody).error
    expect(blockedError.code).toBe('ACCOUNT_PENDING_DELETION')
    expect(blockedError.request_id).toBe(header(blockedWrite, 'x-request-id'))

    const blockedRead = await inject('GET', '/v1/settings/memories', {
      ip: nextIp(),
      headers: { authorization: `Bearer ${pendingToken}` },
    })
    expect(blockedRead.statusCode).toBe(403)
    expect((blockedRead.json() as ErrorBody).error.code).toBe('ACCOUNT_PENDING_DELETION')

    const blockedDelete = await inject('DELETE', `/v1/settings/memories/${memoryId}`, {
      ip: nextIp(),
      headers: { authorization: `Bearer ${pendingToken}` },
    })
    expect(blockedDelete.statusCode).toBe(403)
    expect((blockedDelete.json() as ErrorBody).error.code).toBe('ACCOUNT_PENDING_DELETION')

    const refresh = await inject('POST', '/v1/auth/refresh', {
      ip: nextIp(),
      headers: {
        cookie: `refresh_token=${pendingLogin.refreshToken}; csrf_token=${pendingLogin.csrfToken}`,
        'x-csrf-token': pendingLogin.csrfToken,
        origin: 'http://agentstudio.test',
        host: 'agentstudio.test',
      },
    })
    expect(refresh.statusCode).toBe(200)
    const refreshedToken = cookieToken(refresh)
    refreshTokens.push(refreshedToken)
    const refreshedAccess = (refresh.json() as { access_token: string }).access_token
    const stillPendingAfterRefresh = await inject('GET', '/v1/me', {
      ip: nextIp(),
      headers: { authorization: `Bearer ${refreshedAccess}` },
    })
    expect(stillPendingAfterRefresh.statusCode).toBe(200)
    expect((stillPendingAfterRefresh.json() as AccountBody).status).toBe('pending_deletion')

    const missingConfirm = await inject('POST', '/v1/me/cancel-deletion', {
      payload: {},
      ip: nextIp(),
      headers: { authorization: `Bearer ${refreshedAccess}` },
    })
    expect(missingConfirm.statusCode).toBe(400)
    expect((missingConfirm.json() as ErrorBody).error.code).toBe('CONFIRMATION_REQUIRED')

    const falseConfirm = await inject('POST', '/v1/me/cancel-deletion', {
      payload: { confirm: false },
      ip: nextIp(),
      headers: { authorization: `Bearer ${refreshedAccess}` },
    })
    expect(falseConfirm.statusCode).toBe(400)
    expect((falseConfirm.json() as ErrorBody).error.code).toBe('CONFIRMATION_REQUIRED')

    const extraFieldConfirm = await inject('POST', '/v1/me/cancel-deletion', {
      payload: { confirm: true, extra: true },
      ip: nextIp(),
      headers: { authorization: `Bearer ${refreshedAccess}` },
    })
    expect(extraFieldConfirm.statusCode).toBe(400)
    expect((extraFieldConfirm.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR')

    const unchanged = await adminPool.query<{ status: string }>(
      'SELECT status FROM users WHERE id = $1',
      [userId],
    )
    expect(unchanged.rows[0]?.status).toBe('pending_deletion')

    const cancel = await inject('POST', '/v1/me/cancel-deletion', {
      payload: { confirm: true },
      ip: nextIp(),
      headers: { authorization: `Bearer ${refreshedAccess}` },
    })
    expect(cancel.statusCode).toBe(200)
    const restored = cancel.json() as AccountBody
    expect(restored.status).toBe('active')
    expect(restored.deletion_due_at).toBeNull()
    expect(restored.email_masked).toBe(login1.body.user.email_masked)

    const restoredRow = await adminPool.query<{
      status: string
      deletion_requested_at: Date | null
      deletion_due_at: Date | null
    }>('SELECT status, deletion_requested_at, deletion_due_at FROM users WHERE id = $1', [userId])
    expect(restoredRow.rows[0]).toEqual({
      status: 'active',
      deletion_requested_at: null,
      deletion_due_at: null,
    })
    const canceledJob = await adminPool.query<{ status: string; finished_at: Date | null }>(
      'SELECT status, finished_at FROM async_jobs WHERE id = $1',
      [firstJob.id],
    )
    expect(canceledJob.rows[0]?.status).toBe('canceled')
    expect(canceledJob.rows[0]?.finished_at).toBeInstanceOf(Date)

    const cancelledAudit = await adminPool.query<{
      category: string
      action: string
      result: string
      request_id: string
    }>(
      `SELECT category, action, result, request_id
       FROM audit_logs WHERE user_id = $1 AND action = 'account_deletion_cancelled'`,
      [userId],
    )
    expect(cancelledAudit.rowCount).toBe(1)
    expect(cancelledAudit.rows[0]).toMatchObject({
      category: '账号',
      action: 'account_deletion_cancelled',
      result: 'success',
      request_id: header(cancel, 'x-request-id'),
    })

    const writeAfterCancel = await inject('POST', '/v1/settings/memories', {
      payload: { content: `恢复后记忆-${stamp}` },
      ip: nextIp(),
      headers: { authorization: `Bearer ${refreshedAccess}` },
    })
    expect(writeAfterCancel.statusCode).toBe(201)
    const listAfterCancel = await inject('GET', '/v1/settings/memories', {
      ip: nextIp(),
      headers: { authorization: `Bearer ${refreshedAccess}` },
    })
    expect(listAfterCancel.statusCode).toBe(200)
    expect(
      (listAfterCancel.json() as { items: MemoryBody[] }).items.map((item) => item.id),
    ).toContain(memoryId)

    const secondCode = await sendDeletionCode(email, nextIp(), refreshedAccess)
    const secondDeletion = await inject('DELETE', '/v1/me', {
      payload: { code: secondCode },
      ip: nextIp(),
      headers: { authorization: `Bearer ${refreshedAccess}` },
    })
    expect(secondDeletion.statusCode).toBe(202)
    const secondDue = (secondDeletion.json() as DeletionBody).deletion_due_at
    const jobsAfter = await adminPool.query<{ id: string; status: string; run_after: Date }>(
      'SELECT id, status, run_after FROM async_jobs WHERE user_id = $1 ORDER BY created_at ASC',
      [userId],
    )
    expect(jobsAfter.rowCount).toBe(2)
    expect(jobsAfter.rows[0]).toMatchObject({ id: firstJob.id, status: 'canceled' })
    const secondJob = jobsAfter.rows[1]!
    expect(secondJob.id).not.toBe(firstJob.id)
    expect(secondJob.status).toBe('queued')
    expect(new Date(secondJob.run_after).toISOString()).toBe(secondDue)

    const otherEmail = nextEmail('rls_other')
    const other = await login(otherEmail, nextIp(), 'm107-other')
    const otherId = other.body.user.id
    const noContext = await appPool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM async_jobs',
    )
    expect(noContext.rows[0]?.count).toBe('0')
    const otherVisible = await withUserContext(appPool, otherId, async (client) => {
      const select = await client.query<{ id: string }>('SELECT id FROM async_jobs')
      const update = await client.query(
        `UPDATE async_jobs SET status = 'canceled' WHERE id = ANY($1::uuid[])`,
        [[firstJob.id, secondJob.id]],
      )
      return { selected: select.rowCount, updated: update.rowCount }
    })
    expect(otherVisible).toEqual({ selected: 0, updated: 0 })
    const ownerVisible = await withUserContext(appPool, userId, (client) =>
      client.query<{ total: string }>('SELECT count(*)::text AS total FROM async_jobs'),
    )
    expect(ownerVisible.rows[0]?.total).toBe('2')
    const privileges = await appPool.query<{
      can_select: boolean
      can_insert: boolean
      can_update: boolean
      can_delete: boolean
    }>(
      `SELECT
        has_table_privilege(current_user, 'async_jobs', 'SELECT') AS can_select,
        has_table_privilege(current_user, 'async_jobs', 'INSERT') AS can_insert,
        has_table_privilege(current_user, 'async_jobs', 'UPDATE') AS can_update,
        has_table_privilege(current_user, 'async_jobs', 'DELETE') AS can_delete`,
    )
    expect(privileges.rows[0]).toEqual({
      can_select: true,
      can_insert: true,
      can_update: true,
      can_delete: false,
    })
  })

  it('rejects deletion with a wrong verification code and requires authentication', async () => {
    const unauthenticated = await inject('DELETE', '/v1/me', {
      payload: { code: '123456' },
      ip: nextIp(),
    })
    expect(unauthenticated.statusCode).toBe(401)

    const email = nextEmail('wrong_code')
    const loginResult = await login(email, nextIp(), 'm107-wrong-code')
    const userId = loginResult.body.user.id
    const code = await sendDeletionCode(email, nextIp(), loginResult.body.access_token)
    const wrongCode = code === '000000' ? '111111' : '000000'

    const rejected = await inject('DELETE', '/v1/me', {
      payload: { code: wrongCode },
      ip: nextIp(),
      headers: { authorization: `Bearer ${loginResult.body.access_token}` },
    })
    expect(rejected.statusCode).toBe(400)
    expect((rejected.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR')

    const state = await adminPool.query<{
      status: string
      sessions: string
      jobs: string
    }>(
      `SELECT status,
              (SELECT count(*)::text FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL) AS sessions,
              (SELECT count(*)::text FROM async_jobs WHERE user_id = $1) AS jobs
       FROM users WHERE id = $1`,
      [userId],
    )
    expect(state.rows[0]).toEqual({ status: 'active', sessions: '1', jobs: '0' })

    const stillActive = await inject('GET', '/v1/me', {
      ip: nextIp(),
      headers: { authorization: `Bearer ${loginResult.body.access_token}` },
    })
    expect(stillActive.statusCode).toBe(200)
    expect((stillActive.json() as AccountBody).status).toBe('active')
  })
})
