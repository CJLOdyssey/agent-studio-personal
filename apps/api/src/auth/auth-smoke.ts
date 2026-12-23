import { randomInt } from 'node:crypto'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createApp } from '../main.js'
import { CaptureMailProvider } from './mail-provider.js'
import { hashEmail, hashValueHex } from './email.js'

const { Pool } = pg

interface InjectResult {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
  json: () => unknown
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(`assertion failed: ${message}`)
}

function header(res: InjectResult, name: string): string {
  const value = res.headers[name]
  return Array.isArray(value) ? value.join('; ') : (value ?? '')
}

function cookieToken(res: InjectResult): string {
  const m = /refresh_token=([^;]+)/.exec(header(res, 'set-cookie'))
  assert(m?.[1], 'refresh token cookie missing')
  return decodeURIComponent(m[1])
}

function csrfTokenFrom(res: InjectResult): string {
  const m = /(?:^|; |, )csrf_token=([^;]+)/.exec(header(res, 'set-cookie'))
  assert(m?.[1], 'csrf token cookie missing')
  return decodeURIComponent(m[1])
}

function authCookies(refreshToken: string, csrfToken: string): string {
  return `refresh_token=${refreshToken}; csrf_token=${csrfToken}`
}

function bodyJson<T = Record<string, unknown>>(res: InjectResult): T {
  return res.json() as T
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function main(): Promise<void> {
  const capture = new CaptureMailProvider()
  const runtime = await createApp({ mailProvider: capture })
  const instance = runtime.app.getHttpAdapter().getInstance()
  const pool = new Pool({
    connectionString: process.env['MIGRATION_DATABASE_URL'] ?? runtime.config.DATABASE_URL,
  })
  const redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })
  const stamp = Date.now().toString(36)
  const testEmails: string[] = []
  const testIps: string[] = []
  const checks: string[] = []

  const inject = async (
    method: 'GET' | 'POST',
    url: string,
    opts: { payload?: unknown; headers?: Record<string, string>; ip?: string } = {},
  ): Promise<InjectResult> =>
    (await instance.inject({
      method,
      url,
      payload: opts.payload as never,
      headers: opts.headers as never,
      remoteAddress: opts.ip,
    })) as unknown as InjectResult

  const newEmail = (tag: string): string => {
    const email = `m104_${tag}_${stamp}@example.test`
    testEmails.push(email)
    return email
  }
  const newIp = (n: number): string => {
    const ip = `198.51.100.${n}`
    testIps.push(ip)
    return ip
  }
  const terms = {
    agree_terms: true,
    terms_version: '2026-12-01',
    privacy_version: '2026-12-01',
    ai_notice_version: '2026-12-01',
  }

  try {
    await instance.ready()
    const ip1 = newIp(randomInt(1, 250))

    // Validation: unknown fields rejected with uniform error envelope + X-Request-Id
    const badField = await inject('POST', '/v1/auth/email/send', {
      payload: { email: newEmail('badfield'), unexpected: true },
      ip: ip1,
    })
    assert(badField.statusCode === 400, 'unknown field should be 400')
    assert(header(badField, 'x-request-id').match(UUID_RE), 'X-Request-Id UUID missing')
    const badFieldBody = bodyJson<{ error: { code: string; request_id: string } }>(badField)
    assert(badFieldBody.error.code === 'VALIDATION_ERROR', 'unknown field error code')
    assert(
      badFieldBody.error.request_id === header(badField, 'x-request-id'),
      'request_id matches header',
    )
    checks.push('validation_and_request_id')

    // Verifies code sending, login, /v1/me, masked email and persisted session.
    const email1 = newEmail('login')
    const send1 = await inject('POST', '/v1/auth/email/send', {
      payload: { email: email1 },
      ip: ip1,
    })
    assert(send1.statusCode === 200, `send1 status ${send1.statusCode} ${send1.body}`)
    assert(
      JSON.stringify(bodyJson(send1)) === JSON.stringify({ expires_in: 300, retry_after: 60 }),
      'send response',
    )
    const code1 = capture.lastCodeFor(email1)
    assert(code1 && /^\d{6}$/.test(code1), 'captured 6-digit code')
    checks.push('send_code')

    const agreeFalse = await inject('POST', '/v1/auth/email/verify', {
      payload: { email: email1, code: code1, ...terms, agree_terms: false },
      ip: ip1,
    })
    assert(agreeFalse.statusCode === 400, 'agree_terms=false rejected')
    const wrong1 = code1 === '000000' ? '000001' : '000000'
    const wrongVerify = await inject('POST', '/v1/auth/email/verify', {
      payload: { email: email1, code: wrong1, ...terms },
      ip: ip1,
    })
    assert(wrongVerify.statusCode === 400, 'wrong code 400')
    const wrongBody = bodyJson<{ error: { message: string; code: string } }>(wrongVerify)
    assert(wrongBody.error.message === '验证码错误或已过期', 'wrong code message')
    assert(wrongBody.error.code === 'VALIDATION_ERROR', 'wrong code code')
    const verify1 = await inject('POST', '/v1/auth/email/verify', {
      payload: { email: email1, code: code1, ...terms },
      ip: ip1,
    })
    assert(verify1.statusCode === 200, `verify1 status ${verify1.statusCode} ${verify1.body}`)
    const v1 = bodyJson<{
      access_token: string
      token_type: string
      expires_in: number
      user: { id: string; email_masked: string; status: string }
    }>(verify1)
    assert(v1.token_type === 'bearer' && v1.expires_in === 900, 'verify token fields')
    assert(v1.user.email_masked === 'm***@example.test', `masked email got ${v1.user.email_masked}`)
    assert(v1.user.status === 'active', 'user active')
    const setCookie1 = header(verify1, 'set-cookie')
    assert(
      /HttpOnly/.test(setCookie1) && /Secure/.test(setCookie1) && /SameSite=Lax/.test(setCookie1),
      'cookie flags',
    )
    assert(/Path=\/v1\/auth/.test(setCookie1), 'cookie path')
    const refresh1 = cookieToken(verify1)
    const csrf1 = csrfTokenFrom(verify1)
    assert(!verify1.body.includes(refresh1), 'refresh token not in response body')
    checks.push('login_and_masked_email')

    const meNoAuth = await inject('GET', '/v1/me', { ip: ip1 })
    assert(meNoAuth.statusCode === 401, 'me without auth 401')
    assert(
      bodyJson<{ error: { code: string } }>(meNoAuth).error.code === 'UNAUTHENTICATED',
      'me 401 code',
    )
    const meWithAuth = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${v1.access_token}` },
      ip: ip1,
    })
    assert(meWithAuth.statusCode === 200, 'me with auth 200')
    const me1 = bodyJson<{ id: string; email_masked: string }>(meWithAuth)
    assert(me1.id === v1.user.id && me1.email_masked === 'm***@example.test', 'me payload')
    checks.push('unauthenticated_401')

    // DB: encrypted email + HMAC hash + hashed refresh token only
    const dbCheck = await pool.query<{
      email: string
      hash_len: number
      ct_len: number
      sessions: string
    }>(
      `SELECT u.email, octet_length(u.email_hash) AS hash_len, octet_length(u.email) AS ct_len,
              (SELECT count(*)::text FROM auth_sessions s WHERE s.user_id = u.id) AS sessions
       FROM users u WHERE u.email_hash = $1`,
      [hashEmail(email1, runtime.config.EMAIL_HMAC_KEY)],
    )
    assert(dbCheck.rows.length === 1, 'user row exists')
    const row = dbCheck.rows[0]!
    assert(row.email.startsWith('vault:v1:'), 'email ciphertext stored via Vault transit')
    assert(!row.email.includes(email1), 'plaintext email not stored')
    assert(row.hash_len === 32, 'email_hash is 32 bytes')
    assert(row.sessions === '1', 'one session stored')
    checks.push('db_encrypted_email_and_hashed_session')

    // Verifies 60s resend cooldown and remaining seconds.
    const resend = await inject('POST', '/v1/auth/email/send', {
      payload: { email: email1 },
      ip: ip1,
    })
    assert(resend.statusCode === 429, 'resend 429')
    const resendBody = bodyJson<{
      error: { code: string; details: { retry_after: number; scope: string } }
    }>(resend)
    assert(resendBody.error.code === 'RATE_LIMITED', 'resend RATE_LIMITED')
    assert(resendBody.error.details.scope === 'email_cooldown', 'cooldown scope')
    assert(
      resendBody.error.details.retry_after > 0 && resendBody.error.details.retry_after <= 60,
      'cooldown retry_after',
    )
    assert(Number(header(resend, 'retry-after')) > 0, 'Retry-After header')
    checks.push('resend_cooldown')

    // Refresh rotation + old-token reuse revokes session family
    const badOrigin = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: authCookies(refresh1, csrf1),
        'x-csrf-token': csrf1,
        origin: 'http://evil.example',
        host: 'localhost:80',
      },
      ip: ip1,
    })
    assert(badOrigin.statusCode === 403, 'cross-origin refresh rejected')
    const missingCsrf = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: `refresh_token=${refresh1}`,
        origin: 'http://localhost:80',
        host: 'localhost:80',
      },
      ip: ip1,
    })
    assert(missingCsrf.statusCode === 403, 'missing csrf header rejected')
    const refreshOk = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: authCookies(refresh1, csrf1),
        'x-csrf-token': csrf1,
        origin: 'http://localhost:80',
        host: 'localhost:80',
      },
      ip: ip1,
    })
    assert(refreshOk.statusCode === 200, `refresh status ${refreshOk.statusCode} ${refreshOk.body}`)
    const refreshed = bodyJson<{ access_token: string; expires_in: number }>(refreshOk)
    const refresh2 = cookieToken(refreshOk)
    const csrf2 = csrfTokenFrom(refreshOk)
    assert(refresh2 !== refresh1, 'refresh token rotated')
    assert(csrf2 !== csrf1, 'csrf token rotated')
    assert(
      refreshed.expires_in === 900 && refreshed.access_token.length > 20,
      'new access token returned',
    )
    const reuse = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: authCookies(refresh1, csrf1),
        'x-csrf-token': csrf1,
        origin: 'http://localhost:80',
        host: 'localhost:80',
      },
      ip: ip1,
    })
    assert(reuse.statusCode === 401, 'old refresh token reuse 401')
    const afterReuse = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${refreshed.access_token}` },
      ip: ip1,
    })
    assert(afterReuse.statusCode === 401, 'session family revoked after refresh reuse')
    checks.push('refresh_rotation_and_reuse_revocation')

    // Logout revokes session and clears cookie
    const email2 = newEmail('logout')
    const send2 = await inject('POST', '/v1/auth/email/send', {
      payload: { email: email2 },
      ip: ip1,
    })
    assert(send2.statusCode === 200, 'send2 200')
    const code2 = capture.lastCodeFor(email2)!
    const verify2 = await inject('POST', '/v1/auth/email/verify', {
      payload: { email: email2, code: code2, ...terms },
      ip: ip1,
    })
    assert(verify2.statusCode === 200, 'verify2 200')
    const v2 = bodyJson<{ access_token: string }>(verify2)
    const refreshLogout = cookieToken(verify2)
    const csrfLogout = csrfTokenFrom(verify2)
    const logout = await inject('POST', '/v1/auth/logout', {
      headers: {
        authorization: `Bearer ${v2.access_token}`,
        cookie: authCookies(refreshLogout, csrfLogout),
        'x-csrf-token': csrfLogout,
        origin: 'http://localhost:80',
        host: 'localhost:80',
      },
      ip: ip1,
    })
    assert(logout.statusCode === 204, `logout 204 got ${logout.statusCode}`)
    assert(/Max-Age=0/.test(header(logout, 'set-cookie')), 'logout clears cookie')
    const meAfterLogout = await inject('GET', '/v1/me', {
      headers: { authorization: `Bearer ${v2.access_token}` },
      ip: ip1,
    })
    assert(meAfterLogout.statusCode === 401, 'me after logout 401')
    const refreshAfterLogout = await inject('POST', '/v1/auth/refresh', {
      headers: {
        cookie: authCookies(refreshLogout, csrfLogout),
        'x-csrf-token': csrfLogout,
        origin: 'http://localhost:80',
        host: 'localhost:80',
      },
      ip: ip1,
    })
    assert(refreshAfterLogout.statusCode === 401, 'refresh after logout 401')
    checks.push('logout_revokes_session')

    // Verifies five consecutive wrong attempts lock the email for 15 minutes.
    const email3 = newEmail('lock')
    const send3 = await inject('POST', '/v1/auth/email/send', {
      payload: { email: email3 },
      ip: ip1,
    })
    assert(send3.statusCode === 200, `send3 status ${send3.statusCode}`)
    const code3 = capture.lastCodeFor(email3)!
    const wrong3 = code3 === '000000' ? '000001' : '000000'
    for (let i = 0; i < 4; i += 1) {
      const r = await inject('POST', '/v1/auth/email/verify', {
        payload: { email: email3, code: wrong3, ...terms },
        ip: ip1,
      })
      assert(r.statusCode === 400, `wrong attempt ${i + 1} 400`)
    }
    const fifth = await inject('POST', '/v1/auth/email/verify', {
      payload: { email: email3, code: wrong3, ...terms },
      ip: ip1,
    })
    assert(fifth.statusCode === 429, 'fifth wrong attempt locks 429')
    const fifthBody = bodyJson<{
      error: { code: string; details: { retry_after: number; scope: string } }
    }>(fifth)
    assert(
      fifthBody.error.code === 'RATE_LIMITED' && fifthBody.error.details.retry_after === 900,
      'lock retry_after 900',
    )
    assert(fifthBody.error.details.scope === 'verify_lock', 'verify lock scope')
    const lockedCorrect = await inject('POST', '/v1/auth/email/verify', {
      payload: { email: email3, code: code3, ...terms },
      ip: ip1,
    })
    assert(lockedCorrect.statusCode === 429, 'correct code rejected while locked')
    checks.push('wrong_attempts_lock_15m')

    // Verifies the 21st send from the same IP in an hour is rate limited (20 allowed).
    let ip2Number = randomInt(1, 250)
    while (`198.51.100.${ip2Number}` === ip1) ip2Number = randomInt(1, 250)
    const ip2 = newIp(ip2Number)
    const ip2Hex = hashValueHex(ip2, runtime.config.EMAIL_HMAC_KEY, 'ip')
    await redis.del(`auth:rl:ip:hour:${ip2Hex}`, `auth:rl:ip:day:${ip2Hex}`)
    const ipEmails: string[] = []
    for (let i = 0; i < 20; i += 1) {
      const email = newEmail(`ip${i}`)
      ipEmails.push(email)
      const r = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip: ip2 })
      assert(r.statusCode === 200, `ip quota send ${i + 1} got ${r.statusCode} ${r.body}`)
    }
    const ipLimited = await inject('POST', '/v1/auth/email/send', {
      payload: { email: newEmail('ip21') },
      ip: ip2,
    })
    assert(ipLimited.statusCode === 429, '21st IP send 429')
    const ipLimitedBody = bodyJson<{
      error: { code: string; details: { retry_after: number; scope: string } }
    }>(ipLimited)
    assert(ipLimitedBody.error.code === 'RATE_LIMITED', 'IP limit code')
    assert(ipLimitedBody.error.details.scope === 'rate_limit', 'IP limit scope')
    assert(ipLimitedBody.error.details.retry_after > 0, 'IP limit retry_after')
    checks.push('ip_hourly_limit_20')

    console.log(
      JSON.stringify({
        ok: true,
        checks,
        evidence: {
          masked_email: v1.user.email_masked,
          session_cookie_flags: 'HttpOnly; Secure; SameSite=Lax; Path=/v1/auth',
          lock_retry_after_seconds: 900,
          ip_limit_retry_after_seconds: ipLimitedBody.error.details.retry_after,
          user_email_ciphertext_prefix: row.email.slice(0, 10),
          email_hash_bytes: row.hash_len,
          ip_quota_emails_created: ipEmails.length,
        },
      }),
    )
  } finally {
    for (const email of testEmails) {
      const hashHex = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
      const keys = [
        `auth:code:${hashHex}`,
        `auth:lock:${hashHex}`,
        `auth:rl:cooldown:${hashHex}`,
        `auth:rl:email:hour:${hashHex}`,
        `auth:rl:email:day:${hashHex}`,
      ]
      await redis.del(...keys).catch(() => undefined)
    }
    const smokeHashes = testEmails.map((email) => hashEmail(email, runtime.config.EMAIL_HMAC_KEY))
    const smokeUsers = await pool
      .query<{ id: string }>('SELECT id FROM users WHERE email_hash = ANY($1::bytea[])', [
        smokeHashes,
      ])
      .catch(() => ({ rows: [] as { id: string }[] }))
    const smokeIds = smokeUsers.rows.map((row) => row.id)
    if (smokeIds.length > 0) {
      await pool
        .query('DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])', [smokeIds])
        .catch(() => undefined)
      await pool
        .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [smokeIds])
        .catch(() => undefined)
    }
    for (const ip of testIps) {
      const ipHex = hashValueHex(ip, runtime.config.EMAIL_HMAC_KEY, 'ip')
      await redis.del(`auth:rl:ip:hour:${ipHex}`, `auth:rl:ip:day:${ipHex}`).catch(() => undefined)
    }
    await redis.quit().catch(() => undefined)
    await pool.end().catch(() => undefined)
    await runtime.close()
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error(
    JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }),
  )
  process.exit(1)
})
