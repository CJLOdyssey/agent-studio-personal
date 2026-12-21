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
  user: { id: string; email_masked: string; status: string }
}

interface MemoryBody {
  id: string
  content: string
  created_at: string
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

describe.skipIf(!enabled)('M1-06 authorization, RLS and audit integration', () => {
  const capture = new CaptureMailProvider()
  const stamp = Date.now().toString(36)
  const ipBase = Math.floor(Math.random() * 100) + 110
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
    const email = `m106_${tag}_${stamp}_${seq}@example.test`
    emails.push(email)
    return email
  }

  const nextIp = (): string => {
    const ip = `198.51.101.${ipBase + ips.length + 1}`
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

  const login = async (
    email: string,
    ip: string,
    userAgent: string,
  ): Promise<{
    verify: InjectResult
    body: VerifyBody
    refreshToken: string
    csrfToken: string
    code: string
  }> => {
    const send = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip })
    expect(send.statusCode).toBe(200)
    const code = capture.lastCodeFor(email)
    if (!code) throw new Error('captured verification code missing')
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
    return { verify, body, refreshToken, csrfToken, code }
  }

  const withUserContext = async <T>(
    userId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> => {
    const client = await appPool.connect()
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
          .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [ids])
          .catch(() => undefined)
      }
    }
    await appPool?.end().catch(() => undefined)
    await adminPool?.end().catch(() => undefined)
    await redis?.quit().catch(() => undefined)
    await runtime?.close().catch(() => undefined)
  })

  it('writes append-only login/logout audit records with ts, category, action and request_id', async () => {
    const email = nextEmail('audit')
    const ip = nextIp()
    const device = `m106-audit-${stamp}`
    const sent = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip })
    expect(sent.statusCode).toBe(200)
    const code = capture.lastCodeFor(email) ?? ''
    const verify = await inject('POST', '/v1/auth/email/verify', {
      payload: { email, code, ...TERMS },
      ip,
      headers: { 'user-agent': device },
    })
    expect(verify.statusCode).toBe(200)
    const body = verify.json() as VerifyBody
    const refreshToken = cookieToken(verify)
    const csrfToken = csrfTokenFrom(verify)
    refreshTokens.push(refreshToken)
    const loginRequestId = header(verify, 'x-request-id')
    expect(loginRequestId).toMatch(/^[0-9a-f-]{36}$/i)

    const loginAudit = await adminPool.query<{
      id: string
      user_id: string
      ts: Date
      category: string
      action: string
      target: string | null
      result: string
      request_id: string
      ip_hash: Buffer | null
      user_agent_hash: Buffer | null
      metadata: Record<string, unknown> | null
    }>(
      `SELECT id, user_id, ts, category, action, target, result, request_id, ip_hash, user_agent_hash, metadata
       FROM audit_logs WHERE user_id = $1 AND action = 'login'`,
      [body.user.id],
    )
    expect(loginAudit.rowCount).toBe(1)
    const loginRow = loginAudit.rows[0]!
    expect(loginRow.category).toBe('账号')
    expect(loginRow.result).toBe('success')
    expect(loginRow.request_id).toBe(loginRequestId)
    expect(loginRow.ts).toBeInstanceOf(Date)
    expect(Math.abs(Date.now() - new Date(loginRow.ts).getTime())).toBeLessThan(60_000)
    expect(loginRow.target).toBe(body.user.email_masked)
    expect(loginRow.target).not.toContain(email)
    expect(loginRow.ip_hash).toHaveLength(32)
    expect(loginRow.user_agent_hash).toHaveLength(32)
    expect(JSON.stringify(loginRow)).not.toContain(email)
    expect(JSON.stringify(loginRow)).not.toContain(code)
    expect(JSON.stringify(loginRow)).not.toContain(refreshToken)
    expect(JSON.stringify(loginRow)).not.toContain(body.access_token)

    const logout = await inject('POST', '/v1/auth/logout', {
      ip,
      headers: {
        authorization: `Bearer ${body.access_token}`,
        cookie: `refresh_token=${refreshToken}; csrf_token=${csrfToken}`,
        'x-csrf-token': csrfToken,
        origin: `http://${device}.example.test`,
        host: `${device}.example.test`,
        'user-agent': device,
      },
    })
    expect(logout.statusCode).toBe(204)
    const logoutRequestId = header(logout, 'x-request-id')
    const logoutAudit = await adminPool.query<{
      ts: Date
      category: string
      action: string
      result: string
      request_id: string
    }>(
      `SELECT ts, category, action, result, request_id
       FROM audit_logs WHERE user_id = $1 AND action = 'logout'`,
      [body.user.id],
    )
    expect(logoutAudit.rowCount).toBe(1)
    expect(logoutAudit.rows[0]).toMatchObject({
      category: '账号',
      action: 'logout',
      result: 'success',
      request_id: logoutRequestId,
    })
    expect(logoutAudit.rows[0]!.ts).toBeInstanceOf(Date)

    const updateAttempt = await withUserContext(body.user.id, (client) =>
      client.query(`UPDATE audit_logs SET action = 'tampered' WHERE id = $1`, [loginRow.id]),
    ).catch((err: unknown) => err)
    expect(updateAttempt).toBeInstanceOf(Error)
    expect((updateAttempt as { code?: string }).code).toBe('42501')
    const deleteAttempt = await withUserContext(body.user.id, (client) =>
      client.query('DELETE FROM audit_logs WHERE id = $1', [loginRow.id]),
    ).catch((err: unknown) => err)
    expect(deleteAttempt).toBeInstanceOf(Error)
    expect((deleteAttempt as { code?: string }).code).toBe('42501')

    const unchanged = await adminPool.query<{ action: string }>(
      'SELECT action FROM audit_logs WHERE id = $1',
      [loginRow.id],
    )
    expect(unchanged.rows[0]?.action).toBe('login')
  })

  it('returns 404 NOT_FOUND for another user memory id and 401 without auth', async () => {
    const ipA = nextIp()
    const ipB = nextIp()
    const a = await login(nextEmail('own_a'), ipA, 'm106-owner-a')
    const b = await login(nextEmail('own_b'), ipB, 'm106-owner-b')

    const unauthenticated = await inject('GET', '/v1/settings/memories', { ip: ipA })
    expect(unauthenticated.statusCode).toBe(401)
    expect((unauthenticated.json() as ErrorBody).error.code).toBe('UNAUTHENTICATED')

    const created = await inject('POST', '/v1/settings/memories', {
      payload: { content: `用户A的私有记忆-${stamp}` },
      ip: ipA,
      headers: { authorization: `Bearer ${a.body.access_token}` },
    })
    expect(created.statusCode).toBe(201)
    const memory = created.json() as MemoryBody
    expect(memory.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    )
    expect(memory.content).toBe(`用户A的私有记忆-${stamp}`)

    const listB = await inject('GET', '/v1/settings/memories', {
      ip: ipB,
      headers: { authorization: `Bearer ${b.body.access_token}` },
    })
    expect(listB.statusCode).toBe(200)
    expect((listB.json() as { items: MemoryBody[] }).items).toEqual([])

    const crossDelete = await inject('DELETE', `/v1/settings/memories/${memory.id}`, {
      ip: ipB,
      headers: { authorization: `Bearer ${b.body.access_token}` },
    })
    expect(crossDelete.statusCode).toBe(404)
    const error = (crossDelete.json() as ErrorBody).error
    expect(error.code).toBe('NOT_FOUND')
    expect(error.request_id).toBe(header(crossDelete, 'x-request-id'))

    const listA = await inject('GET', '/v1/settings/memories', {
      ip: ipA,
      headers: { authorization: `Bearer ${a.body.access_token}` },
    })
    expect(listA.statusCode).toBe(200)
    expect((listA.json() as { items: MemoryBody[] }).items.map((item) => item.id)).toEqual([
      memory.id,
    ])

    const ownDelete = await inject('DELETE', `/v1/settings/memories/${memory.id}`, {
      ip: ipA,
      headers: { authorization: `Bearer ${a.body.access_token}` },
    })
    expect(ownDelete.statusCode).toBe(204)
    const listAAfter = await inject('GET', '/v1/settings/memories', {
      ip: ipA,
      headers: { authorization: `Bearer ${a.body.access_token}` },
    })
    expect((listAAfter.json() as { items: MemoryBody[] }).items).toEqual([])
  })

  it('enforces RLS on users, sessions, memories and audit logs with a non-bypass runtime role', async () => {
    const role = await appPool.query<{
      current_user: string
      rolsuper: boolean
      rolbypassrls: boolean
    }>(
      `SELECT current_user, ro.rolsuper, ro.rolbypassrls
       FROM pg_roles ro WHERE ro.rolname = current_user`,
    )
    expect(role.rows[0]?.rolsuper).toBe(false)
    expect(role.rows[0]?.rolbypassrls).toBe(false)
    const currentUser = role.rows[0]!.current_user

    const owners = await adminPool.query<{ tablename: string; tableowner: string }>(
      `SELECT tablename, tableowner FROM pg_tables
       WHERE schemaname = 'public' AND tablename IN ('users','auth_sessions','assistant_memories','audit_logs')`,
    )
    expect(owners.rows).toHaveLength(4)
    for (const row of owners.rows) expect(row.tableowner).not.toBe(currentUser)

    const rls = await adminPool.query<{ relname: string; relrowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN ('users','auth_sessions','assistant_memories','audit_logs')`,
    )
    expect(Object.fromEntries(rls.rows.map((r) => [r.relname, r.relrowsecurity]))).toEqual({
      users: true,
      auth_sessions: true,
      assistant_memories: true,
      audit_logs: true,
    })

    const policies = await adminPool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM pg_policies
       WHERE schemaname = 'public' AND tablename IN ('users','auth_sessions','assistant_memories','audit_logs')`,
    )
    expect(Number(policies.rows[0]?.count)).toBeGreaterThanOrEqual(9)

    const ipA = nextIp()
    const ipB = nextIp()
    const a = await login(nextEmail('rls_a'), ipA, 'm106-rls-a')
    const b = await login(nextEmail('rls_b'), ipB, 'm106-rls-b')
    const createdA = await inject('POST', '/v1/settings/memories', {
      payload: { content: `RLS用户A-${stamp}` },
      ip: ipA,
      headers: { authorization: `Bearer ${a.body.access_token}` },
    })
    expect(createdA.statusCode).toBe(201)
    const memoryA = createdA.json() as MemoryBody
    const createdB = await inject('POST', '/v1/settings/memories', {
      payload: { content: `RLS用户B-${stamp}` },
      ip: ipB,
      headers: { authorization: `Bearer ${b.body.access_token}` },
    })
    expect(createdB.statusCode).toBe(201)
    const memoryB = createdB.json() as MemoryBody

    const noContext = await appPool.query<{
      users: string
      sessions: string
      memories: string
      audits: string
    }>(
      `SELECT
        (SELECT count(*)::text FROM users) AS users,
        (SELECT count(*)::text FROM auth_sessions) AS sessions,
        (SELECT count(*)::text FROM assistant_memories) AS memories,
        (SELECT count(*)::text FROM audit_logs) AS audits`,
    )
    expect(noContext.rows[0]).toEqual({ users: '0', sessions: '0', memories: '0', audits: '0' })

    const aVisible = await withUserContext(a.body.user.id, async (client) => {
      const users = await client.query<{ id: string }>('SELECT id FROM users')
      const sessions = await client.query<{ user_id: string }>('SELECT user_id FROM auth_sessions')
      const memories = await client.query<{ id: string; user_id: string }>(
        'SELECT id, user_id FROM assistant_memories',
      )
      const audits = await client.query<{ user_id: string; action: string }>(
        'SELECT user_id, action FROM audit_logs',
      )
      return {
        users: users.rows,
        sessions: sessions.rows,
        memories: memories.rows,
        audits: audits.rows,
      }
    })
    expect(aVisible.users.map((r) => r.id)).toEqual([a.body.user.id])
    expect(aVisible.sessions.every((r) => r.user_id === a.body.user.id)).toBe(true)
    expect(aVisible.memories.map((r) => r.id)).toEqual([memoryA.id])
    expect(aVisible.audits.length).toBeGreaterThan(0)
    expect(aVisible.audits.every((r) => r.user_id === a.body.user.id)).toBe(true)

    const bVisible = await withUserContext(b.body.user.id, async (client) => {
      const memories = await client.query<{ id: string }>('SELECT id FROM assistant_memories')
      const audits = await client.query<{ user_id: string }>('SELECT user_id FROM audit_logs')
      const cross = await client.query('SELECT id FROM assistant_memories WHERE id = $1', [
        memoryA.id,
      ])
      return { memories: memories.rows, audits: audits.rows, cross: cross.rowCount }
    })
    expect(bVisible.memories.map((r) => r.id)).toEqual([memoryB.id])
    expect(bVisible.audits.every((r) => r.user_id === b.body.user.id)).toBe(true)
    expect(bVisible.cross).toBe(0)

    const rlsInsert = await withUserContext(a.body.user.id, (client) =>
      client.query(`INSERT INTO assistant_memories (user_id, content) VALUES ($1, $2)`, [
        b.body.user.id,
        `越权写入-${stamp}`,
      ]),
    ).catch((err: unknown) => err)
    expect(rlsInsert).toBeInstanceOf(Error)
    expect((rlsInsert as { code?: string }).code).toBe('42501')

    const auditInsert = await withUserContext(a.body.user.id, (client) =>
      client.query(
        `INSERT INTO audit_logs (user_id, category, action, result, request_id)
         VALUES ($1, '账号', 'forged', 'success', 'forged-request')`,
        [b.body.user.id],
      ),
    ).catch((err: unknown) => err)
    expect(auditInsert).toBeInstanceOf(Error)
    expect((auditInsert as { code?: string }).code).toBe('42501')

    const privileges = await appPool.query<{
      audit_update: boolean
      audit_delete: boolean
      audit_insert: boolean
    }>(
      `SELECT
        has_table_privilege(current_user, 'audit_logs', 'UPDATE') AS audit_update,
        has_table_privilege(current_user, 'audit_logs', 'DELETE') AS audit_delete,
        has_table_privilege(current_user, 'audit_logs', 'INSERT') AS audit_insert`,
    )
    expect(privileges.rows[0]).toEqual({
      audit_update: false,
      audit_delete: false,
      audit_insert: true,
    })
  })
})
