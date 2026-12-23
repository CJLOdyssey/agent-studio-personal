import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createLogger } from '@agentstudio/platform'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1' && process.env.TOOL_RUNNER_E2E === '1'

interface InjectResult {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
  json: () => unknown
}

interface TestInstance {
  ready: () => Promise<void>
  inject: (options: {
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH'
    url: string
    payload?: unknown
    headers?: Record<string, string>
    remoteAddress?: string
  }) => Promise<InjectResult>
}

describe.skipIf(!enabled)('sandbox tool runner through the real API', () => {
  const capture = new CaptureMailProvider()
  const stamp = Date.now().toString(36)
  const ipBase = Math.floor(Math.random() * 80) + 20
  const emails: string[] = []
  const userIds: string[] = []
  let seq = 0
  let runtime: ApiRuntime
  let instance: TestInstance
  let adminPool: pg.Pool
  let redis: Redis
  let tokenA = ''
  let tokenB = ''
  let userIdA = ''
  let sandboxId = ''

  const inject = async (
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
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
  ): Promise<{ accessToken: string; userId: string }> => {
    const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
    await redis.del(`auth:rl:cooldown:${hash}`)
    const sent = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip })
    expect(sent.statusCode).toBe(200)
    const code = capture.lastCodeFor(email)
    if (!code) throw new Error('captured verification code missing')
    const verify = await inject('POST', '/v1/auth/email/verify', {
      payload: {
        email,
        code,
        agree_terms: true,
        terms_version: '2026-12-01',
        privacy_version: '2026-12-01',
        ai_notice_version: '2026-12-01',
      },
      ip,
    })
    expect(verify.statusCode).toBe(200)
    const body = verify.json() as { access_token: string; user: { id: string } }
    emails.push(email)
    userIds.push(body.user.id)
    return { accessToken: body.access_token, userId: body.user.id }
  }

  const api = (
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
    url: string,
    token: string,
    payload?: unknown,
  ): Promise<InjectResult> =>
    inject(method, url, { payload, headers: { authorization: `Bearer ${token}` } })

  beforeAll(async () => {
    const logger = createLogger({
      service: 'agentstudio-api',
      env: 'test',
      level: 'warn',
      destination: { write() {} },
    })
    // No runner override: this exercises createToolRunnerClient(config) from TOOL_RUNNER_* env.
    runtime = await createApp({ mailProvider: capture, logger })
    instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
    await instance.ready()
    await runtime.app.listen(0, '127.0.0.1')
    const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
    adminPool = new Pool({ connectionString: adminUrl, max: 4 })
    redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })
    const a = await login(`sandbox_a_${stamp}@example.test`, `198.51.100.${ipBase}`)
    const b = await login(`sandbox_b_${stamp}@example.test`, `198.51.100.${ipBase + 1}`)
    tokenA = a.accessToken
    tokenB = b.accessToken
    userIdA = a.userId
    seq += 1
    const created = await api('POST', '/v1/resources', tokenA, {
      type: 'tool',
      name: `代码执行-${stamp}-${seq}`,
      tool_kind: 'sandbox',
    })
    expect(created.statusCode).toBe(201)
    sandboxId = (created.json() as { id: string }).id
  }, 60_000)

  afterAll(async () => {
    if (adminPool && userIds.length > 0) {
      await adminPool
        .query('DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])', [userIds])
        .catch(() => undefined)
      await adminPool
        .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
        .catch(() => undefined)
    }
    if (redis && runtime) {
      for (const email of emails) {
        const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
        await redis.del(`auth:rl:cooldown:${hash}`).catch(() => undefined)
      }
      await adminPool.end().catch(() => undefined)
      await redis.quit().catch(() => undefined)
      await runtime.close()
    }
  })

  it('passes config-only sandbox validation through real runner health', async () => {
    const res = await api('POST', `/v1/resources/${sandboxId}/tools/test`, tokenA, {})
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({
      ok: true,
      exit_code: null,
      summary: expect.stringContaining('gVisor 沙箱运行时就绪'),
    })
  })

  it('runs real Python code through mTLS tool-runner and records sanitized audit', async () => {
    const code = 'import os\nprint("api-python", __import__("sys").version.split()[0], os.getuid())'
    const res = await api('POST', `/v1/resources/${sandboxId}/tools/test`, tokenA, {
      tool_name: 'run_code',
      arguments: { language: 'python3.12', code },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({
      ok: true,
      exit_code: 0,
      summary: expect.stringContaining('退出码 0'),
    })
    const body = res.json() as { summary: string }
    expect(body.summary).not.toContain('api-python')
    const toolStatus = await adminPool.query<{ last_test_status: string }>(
      `SELECT last_test_status::text AS last_test_status FROM tools WHERE resource_id = $1`,
      [sandboxId],
    )
    expect(toolStatus.rows[0]?.last_test_status).toBe('succeeded')
    const audits = await adminPool.query<{
      action: string
      result: string
      metadata: Record<string, unknown>
    }>(
      `SELECT action, result, metadata FROM audit_logs
       WHERE user_id = $1 AND action = 'tool.debug'
       ORDER BY ts DESC LIMIT 1`,
      [userIdA],
    )
    const row = audits.rows[0]
    expect(row).toMatchObject({ action: 'tool.debug', result: 'success' })
    expect(row?.metadata.status).toBe('success')
    expect(Number(row?.metadata.result_bytes)).toBeGreaterThan(0)
    expect(JSON.stringify(row?.metadata)).not.toContain('api-python')
    expect(JSON.stringify(row?.metadata)).not.toContain('import os')
  })

  it('runs real Node 26 code through the same runner', async () => {
    const res = await api('POST', `/v1/resources/${sandboxId}/tools/test`, tokenA, {
      tool_name: 'run_code',
      arguments: {
        language: 'node26',
        code: 'console.log("api-node", process.version, process.getuid())',
      },
    })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({
      ok: true,
      exit_code: 0,
      summary: expect.stringContaining('退出码 0'),
    })
  })

  it('denies another user access to the sandbox resource', async () => {
    const res = await api('POST', `/v1/resources/${sandboxId}/tools/test`, tokenB, {
      tool_name: 'run_code',
      arguments: { language: 'python3.12', code: 'print(1)' },
    })
    expect(res.statusCode).toBe(404)
  })

  it.skipIf(process.env.TOOL_RUNNER_E2E_FULL !== '1')(
    'maps a real 60-second sandbox timeout to SANDBOX_TIMEOUT',
    async () => {
      const res = await api('POST', `/v1/resources/${sandboxId}/tools/test`, tokenA, {
        tool_name: 'run_code',
        arguments: { language: 'python3.12', code: 'import time\ntime.sleep(120)' },
      })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({ ok: false, error_code: 'SANDBOX_TIMEOUT' })
      const audits = await adminPool.query<{ result: string; metadata: Record<string, unknown> }>(
        `SELECT result, metadata FROM audit_logs
         WHERE user_id = $1 AND action = 'tool.debug'
         ORDER BY ts DESC LIMIT 1`,
        [userIdA],
      )
      expect(audits.rows[0]?.result).toBe('failed')
      expect(audits.rows[0]?.metadata.error_code).toBe('SANDBOX_TIMEOUT')
    },
    90_000,
  )
})
