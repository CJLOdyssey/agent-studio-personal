import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from './email.js'
import { CaptureMailProvider } from './mail-provider.js'
import { verifyPassword } from './password.js'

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
  error: {
    code: string
    message: string
    request_id: string
    details?: Record<string, unknown>
  }
}

interface VerifyBody {
  access_token: string
  token_type: string
  expires_in: number
  user: { id: string; email_masked: string; status: string }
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

function authCookies(refreshToken: string, csrfToken: string): string {
  return `refresh_token=${refreshToken}; csrf_token=${csrfToken}`
}

function bodyJson<T>(res: InjectResult): T {
  return res.json() as T
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

describe.skipIf(!enabled)('M1-05 auth integration (PostgreSQL/Redis/Vault)', () => {
  const capture = new CaptureMailProvider()
  const stamp = Date.now().toString(36)
  const ipBase = Math.floor(Math.random() * 120) + 80
  const emails: string[] = []
  const ips: string[] = []
  const devices: string[] = []
  const refreshTokens: string[] = []
  const resetTokens: string[] = []
  let seq = 0
  let runtime: ApiRuntime
  let instance: TestInstance
  let pool: pg.Pool
  let redis: Redis

  const nextEmail = (tag: string): string => {
    seq += 1
    const email = `m105_${tag}_${stamp}_${seq}@example.test`
    emails.push(email)
    return email
  }

  const nextIp = (): string => {
    const ip = `198.51.100.${ipBase + ips.length + 1}`
    ips.push(ip)
    return ip
  }

  const nextDevice = (): string => {
    const device = `device-${stamp}-${devices.length + 1}`
    devices.push(device)
    return device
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

  const sendCode = async (email: string, ip: string, device?: string) => {
    const headers = device ? { 'x-device-fingerprint': device } : undefined
    return inject('POST', '/v1/auth/email/send', { payload: { email }, ip, headers })
  }

  const verifyCode = async (email: string, code: string, ip: string): Promise<InjectResult> =>
    inject('POST', '/v1/auth/email/verify', {
      payload: { email, code, ...TERMS },
      ip,
      headers: { 'user-agent': 'agentstudio-m1-05-integration' },
    })

  const login = async (
    email: string,
    ip: string,
  ): Promise<{
    verify: InjectResult
    body: VerifyBody
    refreshToken: string
    csrfToken: string
    code: string
  }> => {
    const send = await sendCode(email, ip)
    expect(send.statusCode).toBe(200)
    const code = capture.lastCodeFor(email)
    if (!code) throw new Error('captured verification code missing')
    const verify = await verifyCode(email, code, ip)
    expect(verify.statusCode).toBe(200)
    const body = bodyJson<VerifyBody>(verify)
    const refreshToken = cookieToken(verify)
    const csrfToken = csrfTokenFrom(verify)
    refreshTokens.push(refreshToken)
    return { verify, body, refreshToken, csrfToken, code }
  }

  const emailRateScope = (hash: string, purpose = 'login'): string =>
    purpose === 'login' ? hash : `${purpose}:${hash}`

  const deleteCooldown = async (email: string, purpose = 'login'): Promise<void> => {
    const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
    await redis.del(`auth:rl:cooldown:${emailRateScope(hash, purpose)}`)
  }

  beforeAll(async () => {
    runtime = await createApp({ mailProvider: capture })
    instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
    await instance.ready()
    pool = new Pool({
      connectionString: process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL,
      max: 4,
    })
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
            `auth:code:register:${hash}`,
            `auth:lock:register:${hash}`,
            `auth:code:password_reset:${hash}`,
            `auth:lock:password_reset:${hash}`,
            `auth:code:account_delete:${hash}`,
            `auth:lock:account_delete:${hash}`,
            `auth:code:clear_business:${hash}`,
            `auth:lock:clear_business:${hash}`,
            `auth:pwfail:acct:${hash}`,
            ...['login', 'register', 'password_reset', 'account_delete', 'clear_business'].flatMap(
              (purpose) => {
                const scope = emailRateScope(hash, purpose)
                return [
                  `auth:rl:cooldown:${scope}`,
                  `auth:rl:email:hour:${scope}`,
                  `auth:rl:email:day:${scope}`,
                ]
              },
            ),
          )
          .catch(() => undefined)
      }
      for (const ip of ips) {
        const hash = hashValueHex(ip, key, 'ip')
        await redis
          .del(`auth:rl:ip:hour:${hash}`, `auth:rl:ip:day:${hash}`, `auth:pwfail:ip:${hash}`)
          .catch(() => undefined)
      }
      for (const device of devices) {
        const hash = hashValueHex(device, key, 'device')
        await redis.del(`auth:rl:device:day:${hash}`).catch(() => undefined)
      }
      for (const token of refreshTokens) {
        await redis.del(`auth:refresh:used:${sha256Hex(token)}`).catch(() => undefined)
      }
      for (const token of resetTokens) {
        await redis.del(`auth:reset:${sha256Hex(token)}`).catch(() => undefined)
      }
    }
    if (pool && runtime) {
      const hashes = emails.map((email) => hashEmail(email, runtime.config.EMAIL_HMAC_KEY))
      const users = await pool
        .query<{ id: string }>('SELECT id FROM users WHERE email_hash = ANY($1::bytea[])', [hashes])
        .catch(() => ({ rows: [] as { id: string }[] }))
      const ids = users.rows.map((row) => row.id)
      if (ids.length > 0) {
        await pool
          .query('DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])', [ids])
          .catch(() => undefined)
        await pool
          .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [ids])
          .catch(() => undefined)
      }
      await pool.end().catch(() => undefined)
    }
    await redis?.quit().catch(() => undefined)
    await runtime?.close().catch(() => undefined)
  })

  it('stores a hashed 300s verification code and rejects an expired code', async () => {
    const email = nextEmail('expired')
    const ip = nextIp()
    const send = await sendCode(email, ip)
    expect(send.statusCode).toBe(200)
    expect(send.body).not.toContain(email)
    expect(bodyJson<Record<string, number>>(send)).toEqual({ expires_in: 300, retry_after: 60 })

    const code = capture.lastCodeFor(email) ?? ''
    expect(code).toMatch(/^\d{6}$/)
    expect(send.body).not.toContain(code)

    const codeKey = `auth:code:${hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')}`
    const ttl = await redis.ttl(codeKey)
    expect(ttl).toBeGreaterThan(290)
    expect(ttl).toBeLessThanOrEqual(300)
    const stored = await redis.get(codeKey)
    expect(stored).toBeTruthy()
    expect(stored).toContain('"attempts":0')
    expect(stored).not.toContain(code)

    await redis.pexpire(codeKey, 1)
    await new Promise((resolve) => setTimeout(resolve, 25))
    const expired = await verifyCode(email, code, ip)
    expect(expired.statusCode).toBe(400)
    const error = bodyJson<ErrorBody>(expired).error
    expect(error.code).toBe('VALIDATION_ERROR')
    expect(error.message).toBe('验证码错误或已过期')
    expect(await redis.exists(codeKey)).toBe(0)
  })

  it('locks the email for 15 minutes after 5 wrong attempts and rejects the correct code', async () => {
    const email = nextEmail('lock')
    const ip = nextIp()
    expect((await sendCode(email, ip)).statusCode).toBe(200)
    const code = capture.lastCodeFor(email) ?? ''
    const wrong = code === '000000' ? '000001' : '000000'

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const res = await verifyCode(email, wrong, ip)
      expect(res.statusCode).toBe(400)
      expect(bodyJson<ErrorBody>(res).error.message).toBe('验证码错误或已过期')
    }
    const fifth = await verifyCode(email, wrong, ip)
    expect(fifth.statusCode).toBe(429)
    const lockError = bodyJson<ErrorBody>(fifth).error
    expect(lockError.code).toBe('RATE_LIMITED')
    expect(lockError.details).toMatchObject({ scope: 'verify_lock', retry_after: 900 })
    expect(Number(header(fifth, 'retry-after'))).toBe(900)

    const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
    const lockTtl = await redis.ttl(`auth:lock:${hash}`)
    expect(lockTtl).toBeGreaterThan(890)
    expect(lockTtl).toBeLessThanOrEqual(900)
    expect(await redis.exists(`auth:code:${hash}`)).toBe(0)

    const whileLocked = await verifyCode(email, code, ip)
    expect(whileLocked.statusCode).toBe(429)
    expect(bodyJson<ErrorBody>(whileLocked).error.details).toMatchObject({
      scope: 'verify_lock',
    })
  })

  it('scopes the 60s resend cooldown by verification purpose', async () => {
    const email = nextEmail('purpose_cooldown')
    const ip = nextIp()
    const send = (purpose: string) =>
      inject('POST', '/v1/auth/email/send', { payload: { email, purpose }, ip })

    expect((await send('login')).statusCode).toBe(200)
    const loginAgain = await send('login')
    expect(loginAgain.statusCode).toBe(429)
    expect(bodyJson<ErrorBody>(loginAgain).error.details?.['scope']).toBe('email_cooldown')

    expect((await send('register')).statusCode).toBe(200)
    const registerAgain = await send('register')
    expect(registerAgain.statusCode).toBe(429)
    expect(bodyJson<ErrorBody>(registerAgain).error.details?.['scope']).toBe('email_cooldown')
  })

  it('enforces 60s resend cooldown plus email hourly and daily send quotas', async () => {
    const email = nextEmail('email_quota')
    const ip = nextIp()
    const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')

    expect((await sendCode(email, ip)).statusCode).toBe(200)
    const cooldown = await sendCode(email, ip)
    expect(cooldown.statusCode).toBe(429)
    const cooldownError = bodyJson<ErrorBody>(cooldown).error
    expect(cooldownError.code).toBe('RATE_LIMITED')
    expect(cooldownError.details?.['scope']).toBe('email_cooldown')
    const cooldownRetry = Number(cooldownError.details?.['retry_after'])
    expect(cooldownRetry).toBeGreaterThan(0)
    expect(cooldownRetry).toBeLessThanOrEqual(60)
    expect(Number(header(cooldown, 'retry-after'))).toBeGreaterThan(0)

    // 5 sends per email per hour: first already succeeded, send 4 more.
    for (let i = 0; i < 4; i += 1) {
      await deleteCooldown(email)
      expect((await sendCode(email, ip)).statusCode).toBe(200)
    }
    expect(await redis.get(`auth:rl:email:hour:${hash}`)).toBe('5')
    expect(await redis.get(`auth:rl:email:day:${hash}`)).toBe('5')

    await deleteCooldown(email)
    const hourly = await sendCode(email, ip)
    expect(hourly.statusCode).toBe(429)
    const hourlyError = bodyJson<ErrorBody>(hourly).error
    expect(hourlyError.details?.['scope']).toBe('rate_limit')
    const hourlyRetry = Number(hourlyError.details?.['retry_after'])
    expect(hourlyRetry).toBeGreaterThan(0)
    expect(hourlyRetry).toBeLessThanOrEqual(3600)
    expect(await redis.get(`auth:rl:email:hour:${hash}`)).toBe('5')

    // Simulate the rolling hour expiring; the daily counter stays at 5.
    await redis.del(`auth:rl:email:hour:${hash}`)
    await deleteCooldown(email)
    expect((await sendCode(email, ip)).statusCode).toBe(200)
    for (let i = 0; i < 4; i += 1) {
      await deleteCooldown(email)
      expect((await sendCode(email, ip)).statusCode).toBe(200)
    }
    expect(await redis.get(`auth:rl:email:day:${hash}`)).toBe('10')

    // Simulate the rolling hour expiring too; day limit 10 must still reject.
    await redis.del(`auth:rl:email:hour:${hash}`)
    await deleteCooldown(email)
    const daily = await sendCode(email, ip)
    expect(daily.statusCode).toBe(429)
    const dailyError = bodyJson<ErrorBody>(daily).error
    expect(dailyError.code).toBe('RATE_LIMITED')
    expect(dailyError.details?.['scope']).toBe('rate_limit')
    const dailyRetry = Number(dailyError.details?.['retry_after'])
    expect(dailyRetry).toBeGreaterThan(0)
    expect(dailyRetry).toBeLessThanOrEqual(86400)
    expect(await redis.get(`auth:rl:email:day:${hash}`)).toBe('10')
  }, 30_000)

  it('enforces the 20 sends per IP per hour quota', async () => {
    const ip = nextIp()
    for (let i = 0; i < 20; i += 1) {
      const res = await sendCode(nextEmail(`ip_quota_${i}`), ip)
      expect(res.statusCode).toBe(200)
    }
    const blocked = await sendCode(nextEmail('ip_quota_21'), ip)
    expect(blocked.statusCode).toBe(429)
    const error = bodyJson<ErrorBody>(blocked).error
    expect(error.code).toBe('RATE_LIMITED')
    expect(error.details?.['scope']).toBe('rate_limit')
    const retry = Number(error.details?.['retry_after'])
    expect(retry).toBeGreaterThan(0)
    expect(retry).toBeLessThanOrEqual(3600)

    const ipHash = hashValueHex(ip, runtime.config.EMAIL_HMAC_KEY, 'ip')
    expect(await redis.get(`auth:rl:ip:hour:${ipHash}`)).toBe('20')
  }, 60_000)

  it('enforces the 30 sends per device fingerprint per day boundary', async () => {
    const device = nextDevice()
    const key = `auth:rl:device:day:${hashValueHex(
      device,
      runtime.config.EMAIL_HMAC_KEY,
      'device',
    )}`
    await redis.set(key, '29', 'EX', 86400)

    const allowed = await sendCode(nextEmail('device_30'), nextIp(), device)
    expect(allowed.statusCode).toBe(200)
    expect(await redis.get(key)).toBe('30')

    const blocked = await sendCode(nextEmail('device_31'), nextIp(), device)
    expect(blocked.statusCode).toBe(429)
    const error = bodyJson<ErrorBody>(blocked).error
    expect(error.code).toBe('RATE_LIMITED')
    expect(error.details?.['scope']).toBe('rate_limit')
    const retry = Number(error.details?.['retry_after'])
    expect(retry).toBeGreaterThan(0)
    expect(retry).toBeLessThanOrEqual(86400)
    expect(await redis.get(key)).toBe('30')
  })

  it('creates a server session, masks email, encrypts DB email and rejects invalid/expired tokens', async () => {
    const email = nextEmail('login')
    const ip = nextIp()
    const { verify, body, refreshToken, code } = await login(email, ip)

    expect(body.token_type).toBe('bearer')
    expect(body.expires_in).toBe(900)
    expect(body.user.email_masked).toBe('m***@example.test')
    expect(body.user.status).toBe('active')
    expect(verify.body).not.toContain(email)
    expect(verify.body).not.toContain(code)
    expect(verify.body).not.toContain(refreshToken)
    const setCookie = header(verify, 'set-cookie')
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('Secure')
    expect(setCookie).toContain('SameSite=Lax')
    expect(setCookie).toContain('Path=/v1/auth')

    const meNoAuth = await inject('GET', '/v1/me', { ip })
    expect(meNoAuth.statusCode).toBe(401)
    const unauth = bodyJson<ErrorBody>(meNoAuth).error
    expect(unauth.code).toBe('UNAUTHENTICATED')
    expect(unauth.request_id).toBe(header(meNoAuth, 'x-request-id'))

    const me = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${body.access_token}` },
      ip,
    })
    expect(me.statusCode).toBe(200)
    expect(bodyJson<{ id: string; email_masked: string }>(me)).toMatchObject({
      id: body.user.id,
      email_masked: 'm***@example.test',
    })
    expect(me.body).not.toContain(email)

    const tampered = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${body.access_token}x` },
      ip,
    })
    expect(tampered.statusCode).toBe(401)

    const emailHash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY)
    const db = await pool.query<{
      id: string
      email: string
      email_hash_len: number
      session_hash: string
      session_hash_len: number
    }>(
      `SELECT u.id, u.email, octet_length(u.email_hash) AS email_hash_len,
              encode(s.refresh_token_hash, 'hex') AS session_hash,
              octet_length(s.refresh_token_hash) AS session_hash_len
       FROM users u JOIN auth_sessions s ON s.user_id = u.id
       WHERE u.email_hash = $1`,
      [emailHash],
    )
    expect(db.rows).toHaveLength(1)
    const row = db.rows[0]!
    expect(row.email.startsWith('vault:v1:')).toBe(true)
    expect(row.email).not.toContain(email)
    expect(row.email_hash_len).toBe(32)
    expect(row.session_hash_len).toBe(32)
    expect(row.session_hash).toBe(sha256Hex(refreshToken))
    expect(row.session_hash).not.toBe(refreshToken)
    expect(await redis.exists(`auth:code:${emailHash.toString('hex')}`)).toBe(0)

    await pool.query(
      `UPDATE auth_sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1`,
      [body.user.id],
    )
    const expiredToken = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${body.access_token}` },
      ip,
    })
    expect(expiredToken.statusCode).toBe(401)
    expect(bodyJson<ErrorBody>(expiredToken).error.code).toBe('UNAUTHENTICATED')
  })

  it('rotates refresh tokens, revokes the session family on reuse, and logs out cleanly', async () => {
    const email = nextEmail('refresh')
    const ip = nextIp()
    const { body, refreshToken, csrfToken, verify } = await login(email, ip)
    const originHeaders = { origin: 'http://localhost:80', host: 'localhost:80' }
    expect(header(verify, 'set-cookie')).toMatch(/csrf_token=[^;]+;.*Path=\/;/)

    const crossOrigin = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: authCookies(refreshToken, csrfToken),
        'x-csrf-token': csrfToken,
        origin: 'http://evil.example',
        host: 'localhost:80',
      },
      ip,
    })
    expect(crossOrigin.statusCode).toBe(403)

    const missingCsrf = await inject('POST', '/v1/auth/refresh', {
      headers: { cookie: `refresh_token=${refreshToken}`, ...originHeaders },
      ip,
    })
    expect(missingCsrf.statusCode).toBe(403)
    expect(bodyJson<ErrorBody>(missingCsrf).error.code).toBe('FORBIDDEN')

    const mismatchedCsrf = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: authCookies(refreshToken, csrfToken),
        'x-csrf-token': 'not-the-token',
        ...originHeaders,
      },
      ip,
    })
    expect(mismatchedCsrf.statusCode).toBe(403)

    const formContentType = await inject('POST', '/v1/auth/refresh', {
      payload: 'a=b',
      headers: {
        cookie: authCookies(refreshToken, csrfToken),
        'x-csrf-token': csrfToken,
        'content-type': 'application/x-www-form-urlencoded',
        ...originHeaders,
      },
      ip,
    })
    expect(formContentType.statusCode).toBe(403)

    const refreshed = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: authCookies(refreshToken, csrfToken),
        'x-csrf-token': csrfToken,
        ...originHeaders,
      },
      ip,
    })
    expect(refreshed.statusCode).toBe(200)
    const rotated = bodyJson<{ access_token: string; expires_in: number }>(refreshed)
    expect(rotated.expires_in).toBe(900)
    const refresh2 = cookieToken(refreshed)
    const csrf2 = csrfTokenFrom(refreshed)
    refreshTokens.push(refresh2)
    expect(refresh2).not.toBe(refreshToken)
    expect(csrf2).not.toBe(csrfToken)

    const meNew = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${rotated.access_token}` },
      ip,
    })
    expect(meNew.statusCode).toBe(200)
    expect(bodyJson<{ id: string }>(meNew).id).toBe(body.user.id)

    const reuse = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: authCookies(refreshToken, csrfToken),
        'x-csrf-token': csrfToken,
        ...originHeaders,
      },
      ip,
    })
    expect(reuse.statusCode).toBe(401)
    const meAfterReuse = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${rotated.access_token}` },
      ip,
    })
    expect(meAfterReuse.statusCode).toBe(401)
    const refresh2AfterReuse = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: authCookies(refresh2, csrf2),
        'x-csrf-token': csrf2,
        ...originHeaders,
      },
      ip,
    })
    expect(refresh2AfterReuse.statusCode).toBe(401)
    expect(verify.statusCode).toBe(200)

    const email2 = nextEmail('logout')
    const login2 = await login(email2, ip)
    const logout = await inject('POST', '/v1/auth/logout', {
      headers: {
        authorization: `Bearer ${login2.body.access_token}`,
        cookie: authCookies(login2.refreshToken, login2.csrfToken),
        'x-csrf-token': login2.csrfToken,
        ...originHeaders,
      },
      ip,
    })
    expect(logout.statusCode).toBe(204)
    expect(header(logout, 'set-cookie')).toContain('Max-Age=0')
    const meAfterLogout = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${login2.body.access_token}` },
      ip,
    })
    expect(meAfterLogout.statusCode).toBe(401)
    const refreshAfterLogout = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: authCookies(login2.refreshToken, login2.csrfToken),
        'x-csrf-token': login2.csrfToken,
        ...originHeaders,
      },
      ip,
    })
    expect(refreshAfterLogout.statusCode).toBe(401)
    const logoutWithoutAuth = await inject('POST', '/v1/auth/logout', {
      headers: originHeaders,
      ip,
    })
    expect(logoutWithoutAuth.statusCode).toBe(401)
  })

  it('keeps at most 5 concurrent sessions and evicts the least recently used', async () => {
    const email = nextEmail('sessions')
    const ip = nextIp()
    const logins: VerifyBody[] = []
    const cookies: string[] = []
    const csrfTokens: string[] = []
    const emailHash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
    for (let i = 0; i < 6; i += 1) {
      await redis.del(
        `auth:rl:cooldown:${emailHash}`,
        `auth:rl:email:hour:${emailHash}`,
        `auth:rl:email:day:${emailHash}`,
      )
      const result = await login(email, ip)
      logins.push(result.body)
      cookies.push(result.refreshToken)
      csrfTokens.push(result.csrfToken)
    }

    const userId = logins[0]!.user.id
    const sessions = await pool.query<{
      active: string
      total: string
      revoked: string
    }>(
      `SELECT
         count(*) FILTER (WHERE revoked_at IS NULL AND expires_at > now())::text AS active,
         count(*)::text AS total,
         count(*) FILTER (WHERE revoked_at IS NOT NULL)::text AS revoked
       FROM auth_sessions WHERE user_id = $1`,
      [userId],
    )
    expect(sessions.rows[0]).toEqual({ active: '5', total: '6', revoked: '1' })

    const oldest = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${logins[0]!.access_token}` },
      ip,
    })
    expect(oldest.statusCode).toBe(401)
    const newest = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${logins[5]!.access_token}` },
      ip,
    })
    expect(newest.statusCode).toBe(200)
    const second = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${logins[1]!.access_token}` },
      ip,
    })
    expect(second.statusCode).toBe(200)

    const evictedRefresh = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: authCookies(cookies[0]!, csrfTokens[0]!),
        'x-csrf-token': csrfTokens[0]!,
        origin: 'http://localhost:80',
        host: 'localhost:80',
      },
      ip,
    })
    expect(evictedRefresh.statusCode).toBe(401)
    // Reusing an evicted session token is treated as refresh reuse and revokes the family.
    const newestAfterEvictedReuse = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${logins[5]!.access_token}` },
      ip,
    })
    expect(newestAfterEvictedReuse.statusCode).toBe(401)
    const newestRefresh = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: authCookies(cookies[5]!, csrfTokens[5]!),
        'x-csrf-token': csrfTokens[5]!,
        origin: 'http://localhost:80',
        host: 'localhost:80',
      },
      ip,
    })
    expect(newestRefresh.statusCode).toBe(401)
  }, 30_000)

  const requestPurposeCode = async (
    email: string,
    purpose: 'login' | 'register' | 'password_reset' | 'account_delete' | 'clear_business',
    ip: string,
    accessToken?: string,
  ): Promise<string> => {
    await deleteCooldown(email, purpose)
    const res =
      purpose === 'account_delete' || purpose === 'clear_business'
        ? await inject('POST', '/v1/me/email-code', {
            payload: { purpose },
            ip,
            headers: { authorization: `Bearer ${accessToken ?? ''}` },
          })
        : await inject('POST', '/v1/auth/email/send', {
            payload: { email, purpose },
            ip,
          })
    expect(res.statusCode).toBe(200)
    const code = capture.lastCodeFor(email, purpose)
    if (!code) throw new Error(`captured ${purpose} verification code missing`)
    return code
  }

  const registerPasswordUser = async (
    email: string,
    password: string,
    ip: string,
  ): Promise<{ id: string; email_masked: string; status: string }> => {
    const code = await requestPurposeCode(email, 'register', ip)
    const res = await inject('POST', '/v1/auth/register', {
      payload: { email, password, code, ...TERMS },
      ip,
      headers: { 'user-agent': 'agentstudio-auth-password-integration' },
    })
    expect(res.statusCode).toBe(201)
    return bodyJson<{ user: { id: string; email_masked: string; status: string } }>(res).user
  }

  const passwordLogin = (email: string, password: string, ip: string): Promise<InjectResult> =>
    inject('POST', '/v1/auth/login', {
      payload: { email, password, ...TERMS },
      ip,
      headers: { 'user-agent': 'agentstudio-auth-password-integration' },
    })

  it('registers with a register-purpose code, stores scrypt, and issues no session', async () => {
    const email = nextEmail('register')
    const ip = nextIp()
    const code = await requestPurposeCode(email, 'register', ip)

    // A register code cannot be consumed by the login flow (separate Redis key + HMAC purpose).
    const crossPurpose = await verifyCode(email, code, ip)
    expect(crossPurpose.statusCode).toBe(400)

    const weak = await inject('POST', '/v1/auth/register', {
      payload: { email, password: '12345678', code, ...TERMS },
      ip,
    })
    expect(weak.statusCode).toBe(400)
    expect(bodyJson<ErrorBody>(weak).error.message).toBe('密码过于常见，请更换密码')

    // Policy rejection happened before consuming the code, so the same code still registers.
    const registered = await inject('POST', '/v1/auth/register', {
      payload: { email, password: 'Register#2026', code, ...TERMS },
      ip,
    })
    expect(registered.statusCode).toBe(201)
    expect(header(registered, 'set-cookie')).toBe('')
    const body = bodyJson<{
      user: { id: string; email_masked: string; status: string }
      access_token?: string
    }>(registered)
    expect(body.access_token).toBeUndefined()
    expect(body.user).toMatchObject({ email_masked: 'm***@example.test', status: 'active' })

    const row = await pool.query<{
      password_hash: string | null
      last_login_at: Date | null
      sessions: number
    }>(
      `SELECT password_hash, last_login_at,
              (SELECT count(*)::int FROM auth_sessions WHERE user_id = u.id) AS sessions
       FROM users u WHERE id = $1`,
      [body.user.id],
    )
    const stored = row.rows[0]!
    expect(stored.password_hash).toMatch(/^scrypt\$32768\$8\$3\$/)
    expect(stored.password_hash).not.toContain('Register#2026')
    expect(await verifyPassword('Register#2026', stored.password_hash!)).toBe(true)
    expect(stored.last_login_at).toBeNull()
    expect(stored.sessions).toBe(0)

    const duplicateCode = await requestPurposeCode(email, 'register', ip)
    const duplicate = await inject('POST', '/v1/auth/register', {
      payload: { email, password: 'Register#2026', code: duplicateCode, ...TERMS },
      ip,
    })
    expect(duplicate.statusCode).toBe(409)
    expect(bodyJson<ErrorBody>(duplicate).error.code).toBe('EMAIL_ALREADY_REGISTERED')
  }, 30_000)

  it('password login succeeds and returns the same generic 401 for unknown, passwordless and wrong passwords', async () => {
    const email = nextEmail('pw_login')
    const ip = nextIp()
    const user = await registerPasswordUser(email, 'Password#2026', ip)

    const wrong = await passwordLogin(email, 'WrongPass#2026', ip)
    expect(wrong.statusCode).toBe(401)
    expect(bodyJson<ErrorBody>(wrong).error).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: '邮箱或密码错误',
    })

    const unknownEmail = nextEmail('pw_unknown')
    const unknown = await passwordLogin(unknownEmail, 'Password#2026', nextIp())
    expect(unknown.statusCode).toBe(401)
    expect(bodyJson<ErrorBody>(unknown).error).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: '邮箱或密码错误',
    })

    const legacyEmail = nextEmail('pw_legacy')
    const legacy = await login(legacyEmail, nextIp())
    const passwordless = await passwordLogin(legacyEmail, 'Password#2026', nextIp())
    expect(passwordless.statusCode).toBe(401)
    expect(bodyJson<ErrorBody>(passwordless).error).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: '邮箱或密码错误',
    })
    expect(legacy.body.user.status).toBe('active')

    const ok = await passwordLogin(email, 'Password#2026', ip)
    expect(ok.statusCode).toBe(200)
    const okBody = bodyJson<VerifyBody>(ok)
    expect(okBody.token_type).toBe('bearer')
    expect(okBody.user).toMatchObject({
      id: user.id,
      email_masked: user.email_masked,
      status: 'active',
    })
    const refreshToken = cookieToken(ok)
    refreshTokens.push(refreshToken)
    expect(csrfTokenFrom(ok)).toBeTruthy()
    const me = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${okBody.access_token}` },
      ip,
    })
    expect(me.statusCode).toBe(200)

    const lockEmail = nextEmail('pw_lock')
    const lockIp = nextIp()
    await registerPasswordUser(lockEmail, 'Locked#Pass2026', lockIp)
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const failed = await passwordLogin(lockEmail, `Wrong#Pass${attempt}`, lockIp)
      expect(failed.statusCode).toBe(401)
    }
    const locked = await passwordLogin(lockEmail, 'Locked#Pass2026', lockIp)
    expect(locked.statusCode).toBe(429)
    const lockedError = bodyJson<ErrorBody>(locked).error
    expect(lockedError.code).toBe('RATE_LIMITED')
    expect(lockedError.details).toMatchObject({ scope: 'password_failed' })
    expect(Number(header(locked, 'retry-after'))).toBeGreaterThan(0)
  }, 45_000)

  it('supports canonical code-login and keeps purpose isolation against register codes', async () => {
    const email = nextEmail('code_login')
    const ip = nextIp()
    const code = await requestPurposeCode(email, 'login', ip)
    const res = await inject('POST', '/v1/auth/email/code-login', {
      payload: { email, code, ...TERMS },
      ip,
      headers: { 'user-agent': 'agentstudio-auth-password-integration' },
    })
    expect(res.statusCode).toBe(200)
    const body = bodyJson<VerifyBody>(res)
    expect(body.user.status).toBe('active')
    refreshTokens.push(cookieToken(res))
    const row = await pool.query<{ password_hash: string | null }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [body.user.id],
    )
    expect(row.rows[0]?.password_hash).toBeNull()

    const otherEmail = nextEmail('code_login_cross')
    const registerCode = await requestPurposeCode(otherEmail, 'register', nextIp())
    const crossed = await inject('POST', '/v1/auth/email/code-login', {
      payload: { email: otherEmail, code: registerCode, ...TERMS },
      ip: nextIp(),
    })
    expect(crossed.statusCode).toBe(400)
  }, 30_000)

  it('resets password with a one-time reset token, ignores unknown emails and revokes all sessions', async () => {
    const email = nextEmail('pw_reset')
    const ip = nextIp()
    await registerPasswordUser(email, 'Original#2026', ip)
    const loginRes = await passwordLogin(email, 'Original#2026', ip)
    expect(loginRes.statusCode).toBe(200)
    const oldAccess = bodyJson<VerifyBody>(loginRes).access_token
    refreshTokens.push(cookieToken(loginRes))

    const unknownEmail = nextEmail('pw_reset_unknown')
    const messagesBefore = capture.messages.length
    await deleteCooldown(unknownEmail)
    const unknownSend = await inject('POST', '/v1/auth/email/send', {
      payload: { email: unknownEmail, purpose: 'password_reset' },
      ip: nextIp(),
    })
    expect(unknownSend.statusCode).toBe(200)
    expect(capture.messages.length).toBe(messagesBefore)

    const resetCode = await requestPurposeCode(email, 'password_reset', ip)
    const loginCode = await requestPurposeCode(email, 'login', ip)
    const wrongPurpose = await inject('POST', '/v1/auth/password/reset/verify', {
      payload: { email, code: loginCode },
      ip,
    })
    expect(wrongPurpose.statusCode).toBe(400)

    const verified = await inject('POST', '/v1/auth/password/reset/verify', {
      payload: { email, code: resetCode },
      ip,
    })
    expect(verified.statusCode).toBe(200)
    const reset = bodyJson<{ reset_token: string; expires_in: number }>(verified)
    expect(reset.expires_in).toBe(600)
    resetTokens.push(reset.reset_token)
    const resetKey = `auth:reset:${sha256Hex(reset.reset_token)}`
    const resetTtl = await redis.ttl(resetKey)
    expect(resetTtl).toBeGreaterThan(590)
    expect(resetTtl).toBeLessThanOrEqual(600)

    const short = await inject('POST', '/v1/auth/password/reset/confirm', {
      payload: { reset_token: reset.reset_token, new_password: 'short' },
      ip,
    })
    expect(short.statusCode).toBe(400)
    expect(bodyJson<ErrorBody>(short).error.message).toBe('密码长度在 8 到 50 位之间')
    expect(await redis.exists(resetKey)).toBe(1)

    const confirmed = await inject('POST', '/v1/auth/password/reset/confirm', {
      payload: { reset_token: reset.reset_token, new_password: 'Reset#Pass2026' },
      ip,
    })
    expect(confirmed.statusCode).toBe(204)
    expect(await redis.exists(resetKey)).toBe(0)

    const reused = await inject('POST', '/v1/auth/password/reset/confirm', {
      payload: { reset_token: reset.reset_token, new_password: 'Another#Pass2026' },
      ip,
    })
    expect(reused.statusCode).toBe(400)
    expect(bodyJson<ErrorBody>(reused).error.message).toBe('重置链接已失效，请重新验证邮箱')

    const revokedAccess = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${oldAccess}` },
      ip,
    })
    expect(revokedAccess.statusCode).toBe(401)

    const oldPassword = await passwordLogin(email, 'Original#2026', ip)
    expect(oldPassword.statusCode).toBe(401)
    const newPassword = await passwordLogin(email, 'Reset#Pass2026', ip)
    expect(newPassword.statusCode).toBe(200)
    refreshTokens.push(cookieToken(newPassword))
  }, 45_000)

  it('sends step-up codes for the signed-in email and isolates account_delete from clear_business', async () => {
    const unauth = await inject('POST', '/v1/me/email-code', {
      payload: { purpose: 'account_delete' },
      ip: nextIp(),
    })
    expect(unauth.statusCode).toBe(401)

    const deleteEmail = nextEmail('step_delete')
    const deleteIp = nextIp()
    await registerPasswordUser(deleteEmail, 'Delete#Pass2026', deleteIp)
    const deleteLogin = await passwordLogin(deleteEmail, 'Delete#Pass2026', deleteIp)
    const deleteAccess = bodyJson<VerifyBody>(deleteLogin).access_token
    refreshTokens.push(cookieToken(deleteLogin))

    const invalidPurpose = await inject('POST', '/v1/me/email-code', {
      payload: { purpose: 'login' },
      ip: deleteIp,
      headers: { authorization: `Bearer ${deleteAccess}` },
    })
    expect(invalidPurpose.statusCode).toBe(400)

    const loginCode = await requestPurposeCode(deleteEmail, 'login', deleteIp)
    const accountDeleteCode = await requestPurposeCode(
      deleteEmail,
      'account_delete',
      deleteIp,
      deleteAccess,
    )
    const wrongPurposeDelete = await inject('DELETE', '/v1/me', {
      payload: { code: loginCode },
      ip: deleteIp,
      headers: { authorization: `Bearer ${deleteAccess}` },
    })
    expect(wrongPurposeDelete.statusCode).toBe(400)
    const deleted = await inject('DELETE', '/v1/me', {
      payload: { code: accountDeleteCode },
      ip: deleteIp,
      headers: { authorization: `Bearer ${deleteAccess}` },
    })
    expect(deleted.statusCode).toBe(202)

    const clearEmail = nextEmail('step_clear')
    const clearIp = nextIp()
    await registerPasswordUser(clearEmail, 'Clear#Pass2026', clearIp)
    const clearLogin = await passwordLogin(clearEmail, 'Clear#Pass2026', clearIp)
    const clearAccess = bodyJson<VerifyBody>(clearLogin).access_token
    refreshTokens.push(cookieToken(clearLogin))
    const accountDeleteOnly = await requestPurposeCode(
      clearEmail,
      'account_delete',
      clearIp,
      clearAccess,
    )
    const clearBusinessCode = await requestPurposeCode(
      clearEmail,
      'clear_business',
      clearIp,
      clearAccess,
    )
    const wrongPurposeClear = await inject('DELETE', '/v1/data/business', {
      payload: { confirmation: '清空', code: accountDeleteOnly },
      ip: clearIp,
      headers: { authorization: `Bearer ${clearAccess}` },
    })
    expect(wrongPurposeClear.statusCode).toBe(400)
    const cleared = await inject('DELETE', '/v1/data/business', {
      payload: { confirmation: '清空', code: clearBusinessCode },
      ip: clearIp,
      headers: { authorization: `Bearer ${clearAccess}` },
    })
    expect(cleared.statusCode).toBe(202)
  }, 45_000)
})
