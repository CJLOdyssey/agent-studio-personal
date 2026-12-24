import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { Redis } from 'ioredis'
import type { AppConfig } from '@agentstudio/platform'
import type { Logger } from 'pino'
import { AppError } from '../errors.js'
import {
  hashEmail,
  hashValue,
  hashValueHex,
  maskEmail,
  normalizeEmail,
  type EmailCipher,
} from './email.js'
import { signAccessToken, verifyAccessToken } from './jwt.js'
import type { MailProvider, StepUpEmailCodePurpose, VerificationPurpose } from './mail-provider.js'
import type { AuditService } from '../audit/audit.service.js'
import { hashPassword, passwordPolicyError, verifyPassword } from './password.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const ACCESS_TOKEN_TTL_SECONDS = 900
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60
export const CODE_TTL_SECONDS = 300
export const RESEND_COOLDOWN_SECONDS = 60
export const MAX_SESSIONS_PER_USER = 5
export const MAX_CODE_ATTEMPTS = 5
export const LOCK_SECONDS = 15 * 60
export const RESET_TOKEN_TTL_SECONDS = 10 * 60
export const MAX_PASSWORD_FAILURES_ACCOUNT = 10
export const MAX_PASSWORD_FAILURES_IP = 30
export const PASSWORD_FAILURE_WINDOW_SECONDS = 15 * 60

const PASSWORD_FAILURE_LUA = `
for i = 1, #KEYS do
  local count = redis.call('INCR', KEYS[i])
  if count == 1 then redis.call('EXPIRE', KEYS[i], tonumber(ARGV[1])) end
end
return 1
`

const SEND_QUOTA_LUA = `
local cooldown = KEYS[1]
if redis.call('EXISTS', cooldown) == 1 then
  return {0, 1, redis.call('TTL', cooldown)}
end
for i = 2, #KEYS do
  local limit = tonumber(ARGV[2 * (i - 2) + 2])
  local current = tonumber(redis.call('GET', KEYS[i]) or '0')
  if current >= limit then
    local ttl = redis.call('TTL', KEYS[i])
    if ttl < 1 then ttl = 1 end
    return {0, i, ttl}
  end
end
redis.call('SET', cooldown, '1', 'EX', tonumber(ARGV[1]))
for i = 2, #KEYS do
  local ttl = tonumber(ARGV[2 * (i - 2) + 3])
  local count = redis.call('INCR', KEYS[i])
  if count == 1 then redis.call('EXPIRE', KEYS[i], ttl) end
end
return {1, 0, 0}
`

const VERIFY_CODE_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return {'missing'} end
local data = cjson.decode(raw)
if data.hash == ARGV[1] then
  redis.call('DEL', KEYS[1])
  redis.call('DEL', KEYS[2])
  return {'ok'}
else
  data.attempts = (data.attempts or 0) + 1
  if data.attempts >= 5 then
    redis.call('DEL', KEYS[1])
    redis.call('SET', KEYS[2], '1', 'EX', tonumber(ARGV[2]))
    return {'locked', ARGV[2]}
  end
  local ttl = redis.call('TTL', KEYS[1])
  if ttl < 1 then ttl = 300 end
  redis.call('SET', KEYS[1], cjson.encode(data), 'EX', ttl)
  return {'invalid', tostring(5 - data.attempts)}
end
`

interface UserRow {
  id: string
  email: string
  password_hash: string | null
  status: 'active' | 'disabled' | 'pending_deletion' | 'deleted'
  terms_version: string | null
  privacy_version: string | null
  ai_notice_version: string | null
  deletion_due_at: Date | null
  created_at: Date
  last_login_at: Date | null
}

interface SessionRow {
  id: string
  user_id: string
  expires_at: Date
  revoked_at: Date | null
}

export interface AuthUser {
  id: string
  email_masked: string
  status: 'active' | 'pending_deletion' | 'disabled'
  deletion_due_at: string | null
  terms_version?: string
  privacy_version?: string
  ai_notice_version?: string
  created_at: string
}

export interface AuthServiceDeps {
  config: AppConfig
  pool: Pool
  redis: Redis
  logger: Logger
  mailProvider: MailProvider
  emailCipher: EmailCipher
  audit: AuditService
}

export interface VerifySuccess {
  access_token: string
  refresh_token: string
  expires_in: number
  user: AuthUser
}

const USER_COLUMNS =
  'id, email, password_hash, status, terms_version, privacy_version, ai_notice_version, deletion_due_at, created_at, last_login_at'

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === '23505'
  )
}

function invalidCredentialsError(): AppError {
  return new AppError(401, 'INVALID_CREDENTIALS', '邮箱或密码错误')
}

function resetTokenExpiredError(): AppError {
  return new AppError(400, 'VALIDATION_ERROR', '重置链接已失效，请重新验证邮箱', [
    { field: 'reset_token', reason: 'invalid_or_expired' },
  ])
}

function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest()
}

function hashUserAgent(userAgent: string | undefined): Buffer | null {
  if (!userAgent) return null
  return createHash('sha256').update(userAgent, 'utf8').digest()
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

export class AuthService {
  private readonly config: AppConfig
  private readonly pool: Pool
  private readonly redis: Redis
  private readonly logger: Logger
  private readonly mailProvider: MailProvider
  private readonly emailCipher: EmailCipher
  private readonly audit: AuditService
  private dummyPasswordHash: Promise<string> | null = null

  constructor(deps: AuthServiceDeps) {
    this.config = deps.config
    this.pool = deps.pool
    this.redis = deps.redis
    this.logger = deps.logger
    this.mailProvider = deps.mailProvider
    this.emailCipher = deps.emailCipher
    this.audit = deps.audit
  }

  /** Runs queries under a transaction-local RLS user context (never leaks across pooled connections). */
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

  private async findSessionByRefreshHash(hash: Buffer): Promise<SessionRow | null> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.session_token_hash', $1, true)", [
        hash.toString('hex'),
      ])
      const res = await client.query<SessionRow>(
        `SELECT id, user_id, expires_at, revoked_at
         FROM auth_sessions
         WHERE refresh_token_hash = $1`,
        [hash],
      )
      await client.query('COMMIT')
      return res.rows[0] ?? null
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  private codeHash(emailHashHex: string, purpose: VerificationPurpose, code: string): string {
    return createHmac('sha256', this.config.EMAIL_HMAC_KEY)
      .update(`email_code:${purpose}:${emailHashHex}:${code}`, 'utf8')
      .digest('hex')
  }

  /** Login keeps the legacy key layout so older clients and existing cleanup helpers stay valid. */
  private codeKeys(
    purpose: VerificationPurpose,
    emailHashHex: string,
  ): { codeKey: string; lockKey: string } {
    if (purpose === 'login') {
      return { codeKey: `auth:code:${emailHashHex}`, lockKey: `auth:lock:${emailHashHex}` }
    }
    return {
      codeKey: `auth:code:${purpose}:${emailHashHex}`,
      lockKey: `auth:lock:${purpose}:${emailHashHex}`,
    }
  }

  private resetTokenKey(token: string): string {
    return `auth:reset:${createHash('sha256').update(token, 'utf8').digest('hex')}`
  }

  private getDummyPasswordHash(): Promise<string> {
    if (!this.dummyPasswordHash) {
      this.dummyPasswordHash = hashPassword('agentstudio-dummy-password-not-used')
    }
    return this.dummyPasswordHash
  }

  private async findUserByEmailHash(emailHash: Buffer): Promise<UserRow | null> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.email_hash', $1, true)", [
        emailHash.toString('hex'),
      ])
      const res = await client.query<UserRow>(
        `SELECT ${USER_COLUMNS} FROM users WHERE email_hash = $1`,
        [emailHash],
      )
      await client.query('COMMIT')
      return res.rows[0] ?? null
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  async sendCode(input: {
    email: string
    purpose?: VerificationPurpose
    ip?: string
    deviceFingerprint?: string
  }): Promise<{ expires_in: number; retry_after: number }> {
    const email = normalizeEmail(input.email)
    const purpose = input.purpose ?? 'login'
    const emailHash = hashEmail(email, this.config.EMAIL_HMAC_KEY)
    const emailHashHex = emailHash.toString('hex')
    // Email send quotas are scoped by purpose; login keeps the legacy unprefixed keys.
    const emailRateScope = purpose === 'login' ? emailHashHex : `${purpose}:${emailHashHex}`
    const ipHashHex = hashValueHex(input.ip ?? 'unknown', this.config.EMAIL_HMAC_KEY, 'ip')
    const quotaKeys = [
      `auth:rl:cooldown:${emailRateScope}`,
      `auth:rl:email:hour:${emailRateScope}`,
      `auth:rl:email:day:${emailRateScope}`,
      `auth:rl:ip:hour:${ipHashHex}`,
      `auth:rl:ip:day:${ipHashHex}`,
    ]
    const quotaArgs: string[] = [
      String(RESEND_COOLDOWN_SECONDS),
      '5',
      '3600',
      '10',
      '86400',
      '20',
      '3600',
      '100',
      '86400',
    ]
    if (input.deviceFingerprint) {
      quotaKeys.push(
        `auth:rl:device:day:${hashValueHex(input.deviceFingerprint, this.config.EMAIL_HMAC_KEY, 'device')}`,
      )
      quotaArgs.push('30', '86400')
    }
    const quota = (await this.redis.eval(
      SEND_QUOTA_LUA,
      quotaKeys.length,
      ...quotaKeys,
      ...quotaArgs,
    )) as Array<number | string>
    if (Number(quota[0]) !== 1) {
      const retryAfter = Math.max(1, Number(quota[2]) || 1)
      const scope = Number(quota[1]) === 1 ? 'email_cooldown' : 'rate_limit'
      this.logger.warn({ scope, retry_after: retryAfter }, 'auth send rate limited')
      throw new AppError(
        429,
        'RATE_LIMITED',
        '发送过于频繁，请稍后再试',
        { retry_after: retryAfter, scope },
        retryAfter,
      )
    }

    // Password reset must not reveal whether an email is registered: unknown/disabled addresses
    // consume quota and receive the normal success shape without an email being sent.
    if (purpose === 'password_reset') {
      const candidate = await this.findUserByEmailHash(emailHash)
      if (!candidate || candidate.status === 'disabled' || candidate.status === 'deleted') {
        return { expires_in: CODE_TTL_SECONDS, retry_after: RESEND_COOLDOWN_SECONDS }
      }
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    const { codeKey } = this.codeKeys(purpose, emailHashHex)
    const record = JSON.stringify({
      hash: this.codeHash(emailHashHex, purpose, code),
      attempts: 0,
    })
    await this.redis.set(codeKey, record, 'EX', CODE_TTL_SECONDS)
    try {
      await this.mailProvider.sendVerificationCode({
        to: email,
        code,
        expiresInSeconds: CODE_TTL_SECONDS,
        purpose,
      })
    } catch (err) {
      await this.redis.del(codeKey, `auth:rl:cooldown:${emailRateScope}`)
      this.logger.error(
        { error: err instanceof Error ? err.name : 'unknown' },
        'verification mail send failed',
      )
      throw new AppError(502, 'PROVIDER_UNAVAILABLE', '邮件发送失败，请稍后重试')
    }
    this.logger.info(
      { email_masked: maskEmail(email), purpose, provider: this.mailProvider.name },
      'verification code sent',
    )
    return { expires_in: CODE_TTL_SECONDS, retry_after: RESEND_COOLDOWN_SECONDS }
  }

  /** Sends a step-up code to the signed-in user's current email address (decrypted server-side). */
  async sendCodeForUser(
    userId: string,
    purpose: StepUpEmailCodePurpose,
    input: { ip?: string; deviceFingerprint?: string },
  ): Promise<{ expires_in: number; retry_after: number }> {
    if (!UUID_RE.test(userId)) throw new AppError(401, 'UNAUTHENTICATED', '请先登录')
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<{ email: string; status: string }>(
        'SELECT email, status FROM users WHERE id = $1',
        [userId],
      )
      return res.rows[0] ?? null
    })
    if (!row || row.status !== 'active') {
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    const email = await this.emailCipher.decrypt(row.email)
    return this.sendCode({
      email,
      purpose,
      ip: input.ip,
      deviceFingerprint: input.deviceFingerprint,
    })
  }

  /** Step-up verification for the currently authenticated user (must be active). */
  async verifyEmailCodeForUser(
    userId: string,
    code: string,
    purpose: StepUpEmailCodePurpose,
  ): Promise<void> {
    if (!UUID_RE.test(userId)) throw new AppError(401, 'UNAUTHENTICATED', '请先登录')
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<{ email: string; status: string }>(
        'SELECT email, status FROM users WHERE id = $1',
        [userId],
      )
      return res.rows[0] ?? null
    })
    if (!row || row.status !== 'active') {
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    const email = await this.emailCipher.decrypt(row.email)
    await this.consumeEmailCode(email, code, purpose)
  }

  /** Validates and consumes a purpose-scoped email verification code via Redis Lua. */
  async consumeEmailCode(
    rawEmail: string,
    code: string,
    purpose: VerificationPurpose = 'login',
  ): Promise<void> {
    const email = normalizeEmail(rawEmail)
    const emailHash = hashEmail(email, this.config.EMAIL_HMAC_KEY)
    const emailHashHex = emailHash.toString('hex')
    const { codeKey, lockKey } = this.codeKeys(purpose, emailHashHex)

    const lockTtl = await this.redis.ttl(lockKey)
    if (lockTtl > 0) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        '尝试次数过多，请稍后再试',
        { retry_after: lockTtl, scope: 'verify_lock' },
        lockTtl,
      )
    }

    const providedHash = this.codeHash(emailHashHex, purpose, code)
    const result = (await this.redis.eval(
      VERIFY_CODE_LUA,
      2,
      codeKey,
      lockKey,
      providedHash,
      String(LOCK_SECONDS),
    )) as Array<string>
    const outcome = result[0]
    if (outcome === 'locked') {
      this.logger.warn(
        { email_masked: maskEmail(email), purpose },
        'auth verify locked after repeated failures',
      )
      throw new AppError(
        429,
        'RATE_LIMITED',
        '尝试次数过多，请稍后再试',
        { retry_after: LOCK_SECONDS, scope: 'verify_lock' },
        LOCK_SECONDS,
      )
    }
    if (outcome !== 'ok') {
      this.logger.info(
        { email_masked: maskEmail(email), purpose, outcome: 'invalid_or_expired' },
        'auth verify rejected',
      )
      throw new AppError(400, 'VALIDATION_ERROR', '验证码错误或已过期', [
        { field: 'code', reason: 'invalid_or_expired' },
      ])
    }
  }

  async verifyCode(input: {
    email: string
    code: string
    terms_version: string
    privacy_version: string
    ai_notice_version: string
    ip?: string
    userAgent?: string
    requestId?: string
  }): Promise<VerifySuccess> {
    const email = normalizeEmail(input.email)
    const emailHash = hashEmail(email, this.config.EMAIL_HMAC_KEY)
    const emailHashHex = emailHash.toString('hex')
    await this.consumeEmailCode(email, input.code, 'login')

    const ciphertext = await this.emailCipher.encrypt(email)
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.email_hash', $1, true)", [emailHashHex])
      let user = await this.findUserByHashForUpdate(client, emailHash)
      const isNewUser = !user
      if (!user) {
        user = await this.insertUser(client, {
          email: ciphertext,
          emailHash,
          termsVersion: input.terms_version,
          privacyVersion: input.privacy_version,
          aiNoticeVersion: input.ai_notice_version,
        })
      } else if (user.status === 'disabled' || user.status === 'deleted') {
        throw new AppError(403, 'ACCOUNT_DISABLED', '账号已被停用')
      }
      await client.query("SELECT set_config('app.user_id', $1, true)", [user.id])
      if (!isNewUser) {
        user = await this.updateLoginProfile(client, user.id, input)
      }
      const refreshToken = randomBytes(32).toString('base64url')
      const sessionId = await this.createSession(client, {
        userId: user.id,
        refreshToken,
        ip: input.ip,
        userAgent: input.userAgent,
      })
      await client.query('COMMIT')
      const accessToken = signAccessToken(
        { sub: user.id, sid: sessionId },
        this.config.JWT_SIGNING_KEY,
        ACCESS_TOKEN_TTL_SECONDS,
      )
      await this.audit.log({
        userId: user.id,
        category: '账号',
        action: 'login',
        result: 'success',
        requestId: input.requestId ?? 'internal',
        target: maskEmail(email),
        ip: input.ip,
        userAgent: input.userAgent,
        metadata: { session_id: sessionId, method: 'email_code' },
      })
      this.logger.info({ user_id: user.id, email_masked: maskEmail(email) }, 'auth login succeeded')
      return {
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        user: await this.toAuthUser(user),
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  /** Registers an email+password account and consumes a register-purpose code. No session is issued. */
  async register(input: {
    email: string
    password: string
    code: string
    terms_version: string
    privacy_version: string
    ai_notice_version: string
    ip?: string
    userAgent?: string
    requestId?: string
  }): Promise<AuthUser> {
    const email = normalizeEmail(input.email)
    const policyError = passwordPolicyError(input.password)
    if (policyError) {
      throw new AppError(400, 'VALIDATION_ERROR', policyError, [
        { field: 'password', reason: 'policy' },
      ])
    }
    const emailHash = hashEmail(email, this.config.EMAIL_HMAC_KEY)
    const emailHashHex = emailHash.toString('hex')
    await this.consumeEmailCode(email, input.code, 'register')

    const passwordHash = await hashPassword(input.password)
    const ciphertext = await this.emailCipher.encrypt(email)
    const client = await this.pool.connect()
    let user: UserRow
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.email_hash', $1, true)", [emailHashHex])
      const existing = await this.findUserByHashForUpdate(client, emailHash)
      if (existing) {
        throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', '该邮箱已注册，请直接登录')
      }
      user = await this.insertUser(client, {
        email: ciphertext,
        emailHash,
        termsVersion: input.terms_version,
        privacyVersion: input.privacy_version,
        aiNoticeVersion: input.ai_notice_version,
        passwordHash,
        lastLogin: false,
      })
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      if (isUniqueViolation(err)) {
        throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', '该邮箱已注册，请直接登录')
      }
      throw err
    } finally {
      client.release()
    }
    await this.audit.log({
      userId: user.id,
      category: '账号',
      action: 'register',
      result: 'success',
      requestId: input.requestId ?? 'internal',
      target: maskEmail(email),
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { method: 'password' },
    })
    this.logger.info(
      { user_id: user.id, email_masked: maskEmail(email) },
      'auth registration succeeded',
    )
    return this.toAuthUser(user)
  }

  /** Password login. Missing account / missing password / wrong password share one 401 response. */
  async loginWithPassword(input: {
    email: string
    password: string
    terms_version: string
    privacy_version: string
    ai_notice_version: string
    ip?: string
    userAgent?: string
    requestId?: string
  }): Promise<VerifySuccess> {
    const email = normalizeEmail(input.email)
    const emailHash = hashEmail(email, this.config.EMAIL_HMAC_KEY)
    const emailHashHex = emailHash.toString('hex')
    const ipHashHex = hashValueHex(input.ip ?? 'unknown', this.config.EMAIL_HMAC_KEY, 'ip')
    const accountFailKey = `auth:pwfail:acct:${emailHashHex}`
    const ipFailKey = `auth:pwfail:ip:${ipHashHex}`
    const failures = await this.redis.mget(accountFailKey, ipFailKey)
    const accountFailures = Number(failures[0] ?? '0')
    const ipFailures = Number(failures[1] ?? '0')
    if (
      accountFailures >= MAX_PASSWORD_FAILURES_ACCOUNT ||
      ipFailures >= MAX_PASSWORD_FAILURES_IP
    ) {
      const ttls = await Promise.all([this.redis.ttl(accountFailKey), this.redis.ttl(ipFailKey)])
      const retryAfter = Math.max(1, ...ttls.filter((ttl) => ttl > 0))
      throw new AppError(
        429,
        'RATE_LIMITED',
        '尝试次数过多，请稍后再试',
        { retry_after: retryAfter, scope: 'password_failed' },
        retryAfter,
      )
    }

    const existing = await this.findUserByEmailHash(emailHash)
    let passwordValid = false
    if (!existing || !existing.password_hash) {
      // Burn comparable CPU on missing/invalid accounts to reduce timing-based enumeration.
      await verifyPassword(input.password, await this.getDummyPasswordHash())
    } else {
      passwordValid = await verifyPassword(input.password, existing.password_hash)
    }
    if (!existing || !passwordValid) {
      await this.recordPasswordFailure(accountFailKey, ipFailKey)
      this.logger.info(
        { email_masked: maskEmail(email), outcome: 'invalid_credentials' },
        'password login rejected',
      )
      throw invalidCredentialsError()
    }
    if (existing.status === 'disabled' || existing.status === 'deleted') {
      throw new AppError(403, 'ACCOUNT_DISABLED', '账号已被停用')
    }

    const user = await this.withUserContext(existing.id, async (client) => {
      await client.query("SELECT set_config('app.email_hash', $1, true)", [emailHashHex])
      const locked = await this.findUserByHashForUpdate(client, emailHash)
      if (!locked || locked.status === 'disabled' || locked.status === 'deleted') {
        throw invalidCredentialsError()
      }
      if (locked.password_hash !== existing.password_hash) {
        const stillValid = locked.password_hash
          ? await verifyPassword(input.password, locked.password_hash)
          : false
        if (!stillValid) throw invalidCredentialsError()
      }
      await client.query("SELECT set_config('app.user_id', $1, true)", [locked.id])
      const updated = await this.updateLoginProfile(client, locked.id, input)
      const refreshToken = randomBytes(32).toString('base64url')
      const sessionId = await this.createSession(client, {
        userId: updated.id,
        refreshToken,
        ip: input.ip,
        userAgent: input.userAgent,
      })
      return { updated, refreshToken, sessionId }
    }).catch(async (err: unknown) => {
      if (err instanceof AppError && err.code === 'INVALID_CREDENTIALS') {
        await this.recordPasswordFailure(accountFailKey, ipFailKey)
      }
      throw err
    })

    await this.redis.del(accountFailKey)
    const accessToken = signAccessToken(
      { sub: user.updated.id, sid: user.sessionId },
      this.config.JWT_SIGNING_KEY,
      ACCESS_TOKEN_TTL_SECONDS,
    )
    await this.audit.log({
      userId: user.updated.id,
      category: '账号',
      action: 'login',
      result: 'success',
      requestId: input.requestId ?? 'internal',
      target: maskEmail(email),
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { session_id: user.sessionId, method: 'password' },
    })
    this.logger.info(
      { user_id: user.updated.id, email_masked: maskEmail(email) },
      'password login succeeded',
    )
    return {
      access_token: accessToken,
      refresh_token: user.refreshToken,
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      user: await this.toAuthUser(user.updated),
    }
  }

  private async recordPasswordFailure(accountKey: string, ipKey: string): Promise<void> {
    await this.redis.eval(
      PASSWORD_FAILURE_LUA,
      2,
      accountKey,
      ipKey,
      String(PASSWORD_FAILURE_WINDOW_SECONDS),
    )
  }

  /** Exchanges a valid password_reset code for a one-time 10-minute reset token. */
  async verifyPasswordResetCode(input: {
    email: string
    code: string
  }): Promise<{ reset_token: string; expires_in: number }> {
    const email = normalizeEmail(input.email)
    const emailHash = hashEmail(email, this.config.EMAIL_HMAC_KEY)
    const user = await this.findUserByEmailHash(emailHash)
    if (!user || user.status === 'disabled' || user.status === 'deleted') {
      throw new AppError(400, 'VALIDATION_ERROR', '验证码错误或已过期', [
        { field: 'code', reason: 'invalid_or_expired' },
      ])
    }
    await this.consumeEmailCode(email, input.code, 'password_reset')
    const token = randomBytes(32).toString('base64url')
    await this.redis.set(
      this.resetTokenKey(token),
      JSON.stringify({ userId: user.id }),
      'EX',
      RESET_TOKEN_TTL_SECONDS,
    )
    return { reset_token: token, expires_in: RESET_TOKEN_TTL_SECONDS }
  }

  /** Sets a new password from a one-time reset token and revokes every session of that user. */
  async resetPassword(input: {
    reset_token: string
    new_password: string
    ip?: string
    userAgent?: string
    requestId?: string
  }): Promise<void> {
    const policyError = passwordPolicyError(input.new_password)
    if (policyError) {
      throw new AppError(400, 'VALIDATION_ERROR', policyError, [
        { field: 'new_password', reason: 'policy' },
      ])
    }
    const resetKey = this.resetTokenKey(input.reset_token)
    const raw = (await this.redis.eval(
      "local value = redis.call('GET', KEYS[1]); if value then redis.call('DEL', KEYS[1]) end; return value",
      1,
      resetKey,
    )) as string | null
    if (!raw) throw resetTokenExpiredError()
    let userId: string
    try {
      const payload = JSON.parse(raw) as { userId?: unknown }
      if (typeof payload.userId !== 'string' || !UUID_RE.test(payload.userId)) {
        throw new Error('invalid reset payload')
      }
      userId = payload.userId
    } catch {
      throw resetTokenExpiredError()
    }

    const passwordHash = await hashPassword(input.new_password)
    const row = await this.withUserContext(userId, async (client) => {
      const found = await client.query<{ email: string; status: UserRow['status'] }>(
        'SELECT email, status FROM users WHERE id = $1 FOR UPDATE',
        [userId],
      )
      const current = found.rows[0]
      if (!current) return null
      if (current.status === 'disabled' || current.status === 'deleted') {
        throw new AppError(403, 'ACCOUNT_DISABLED', '账号已被停用')
      }
      await client.query(
        `UPDATE users
         SET password_hash = $2, password_updated_at = now(), updated_at = now()
         WHERE id = $1`,
        [userId, passwordHash],
      )
      await client.query(
        `UPDATE auth_sessions SET revoked_at = now()
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId],
      )
      return current
    })
    if (!row) throw resetTokenExpiredError()
    const email = await this.emailCipher.decrypt(row.email)
    await this.audit.log({
      userId,
      category: '账号',
      action: 'password_reset_completed',
      result: 'success',
      requestId: input.requestId ?? 'internal',
      target: maskEmail(email),
      ip: input.ip,
      userAgent: input.userAgent,
    })
    this.logger.info(
      { user_id: userId, email_masked: maskEmail(email) },
      'password reset completed',
    )
  }

  private async findUserByHashForUpdate(
    client: PoolClient,
    emailHash: Buffer,
  ): Promise<UserRow | null> {
    const res = await client.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users WHERE email_hash = $1 FOR UPDATE`,
      [emailHash],
    )
    return res.rows[0] ?? null
  }

  private async insertUser(
    client: PoolClient,
    input: {
      email: string
      emailHash: Buffer
      termsVersion: string
      privacyVersion: string
      aiNoticeVersion: string
      passwordHash?: string | null
      lastLogin?: boolean
    },
  ): Promise<UserRow> {
    const res = await client.query<UserRow>(
      `INSERT INTO users
         (email, email_hash, terms_version, privacy_version, ai_notice_version, agreed_at,
          last_login_at, password_hash, password_updated_at)
       VALUES ($1, $2, $3, $4, $5, now(),
               CASE WHEN $7::boolean THEN now() ELSE NULL END,
               $6,
               CASE WHEN $6::text IS NOT NULL THEN now() ELSE NULL END)
       RETURNING ${USER_COLUMNS}`,
      [
        input.email,
        input.emailHash,
        input.termsVersion,
        input.privacyVersion,
        input.aiNoticeVersion,
        input.passwordHash ?? null,
        input.lastLogin ?? true,
      ],
    )
    const row = res.rows[0]
    if (!row) throw new Error('insert user returned no row')
    return row
  }

  private async updateLoginProfile(
    client: PoolClient,
    userId: string,
    input: { terms_version: string; privacy_version: string; ai_notice_version: string },
  ): Promise<UserRow> {
    const res = await client.query<UserRow>(
      `UPDATE users
       SET terms_version = $2, privacy_version = $3, ai_notice_version = $4,
           agreed_at = now(), last_login_at = now(), failed_attempts = 0, locked_until = null, updated_at = now()
       WHERE id = $1
       RETURNING ${USER_COLUMNS}`,
      [userId, input.terms_version, input.privacy_version, input.ai_notice_version],
    )
    const row = res.rows[0]
    if (!row) throw new Error('update user returned no row')
    return row
  }

  private async createSession(
    client: PoolClient,
    input: { userId: string; refreshToken: string; ip?: string; userAgent?: string },
  ): Promise<string> {
    const active = await client.query<{ id: string }>(
      `SELECT id FROM auth_sessions
       WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
       ORDER BY last_seen_at ASC`,
      [input.userId],
    )
    const overflow = active.rows.length - (MAX_SESSIONS_PER_USER - 1)
    if (overflow > 0) {
      const ids = active.rows.slice(0, overflow).map((r) => r.id)
      await client.query(
        `UPDATE auth_sessions SET revoked_at = now()
         WHERE id = ANY($1::uuid[]) AND user_id = $2 AND revoked_at IS NULL`,
        [ids, input.userId],
      )
    }
    const ipHash = input.ip ? hashValue(input.ip, this.config.EMAIL_HMAC_KEY, 'ip') : null
    const uaHash = hashUserAgent(input.userAgent)
    const res = await client.query<{ id: string }>(
      `INSERT INTO auth_sessions (user_id, refresh_token_hash, expires_at, last_seen_at, ip_hash, user_agent_hash)
       VALUES ($1, $2, now() + make_interval(secs => $3), now(), $4, $5)
       RETURNING id`,
      [input.userId, hashToken(input.refreshToken), REFRESH_TOKEN_TTL_SECONDS, ipHash, uaHash],
    )
    const id = res.rows[0]?.id
    if (!id) throw new Error('insert session returned no row')
    return id
  }

  private async toAuthUser(row: UserRow): Promise<AuthUser> {
    const email = await this.emailCipher.decrypt(row.email)
    const status = row.status === 'deleted' ? 'disabled' : row.status
    return {
      id: row.id,
      email_masked: maskEmail(email),
      status,
      deletion_due_at: iso(row.deletion_due_at),
      ...(row.terms_version ? { terms_version: row.terms_version } : {}),
      ...(row.privacy_version ? { privacy_version: row.privacy_version } : {}),
      ...(row.ai_notice_version ? { ai_notice_version: row.ai_notice_version } : {}),
      created_at: iso(row.created_at) ?? new Date().toISOString(),
    }
  }

  async authenticate(
    accessToken: string | undefined,
    options: { allowPendingDeletion?: boolean } = {},
  ): Promise<{ sessionId: string; userId: string }> {
    if (!accessToken) throw new AppError(401, 'UNAUTHENTICATED', '请先登录')
    const payload = verifyAccessToken(accessToken, this.config.JWT_SIGNING_KEY)
    if (!payload || !UUID_RE.test(payload.sub) || !UUID_RE.test(payload.sid)) {
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    const session = await this.withUserContext(payload.sub, async (client) => {
      const res = await client.query<SessionRow & { user_status: UserRow['status'] }>(
        `SELECT s.id, s.user_id, s.expires_at, s.revoked_at, u.status AS user_status
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.id = $1 AND s.user_id = $2`,
        [payload.sid, payload.sub],
      )
      return res.rows[0]
    })
    if (
      !session ||
      session.revoked_at !== null ||
      new Date(session.expires_at).getTime() <= Date.now()
    ) {
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    if (session.user_status === 'disabled' || session.user_status === 'deleted') {
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    if (session.user_status === 'pending_deletion' && !options.allowPendingDeletion) {
      throw new AppError(
        403,
        'ACCOUNT_PENDING_DELETION',
        '账号处于注销冷静期，仅支持查看状态、导出数据或撤销注销',
      )
    }
    return { sessionId: session.id, userId: session.user_id }
  }

  async getUserProfile(userId: string): Promise<AuthUser> {
    const user = await this.withUserContext(userId, async (client) => {
      const res = await client.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [
        userId,
      ])
      return res.rows[0]
    })
    if (!user || user.status === 'disabled' || user.status === 'deleted') {
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    return this.toAuthUser(user)
  }

  async getMe(accessToken: string | undefined): Promise<AuthUser> {
    const { userId } = await this.authenticate(accessToken, { allowPendingDeletion: true })
    return this.getUserProfile(userId)
  }

  async refresh(input: {
    refreshToken?: string
    ip?: string
    userAgent?: string
    requestId?: string
  }): Promise<{ access_token: string; refresh_token: string; expires_in: number }> {
    const refreshToken = input.refreshToken
    if (!refreshToken) throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    const oldHash = hashToken(refreshToken)
    const oldHashHex = oldHash.toString('hex')
    const session = await this.findSessionByRefreshHash(oldHash)
    if (!session) {
      const usedMarker = await this.redis.get(`auth:refresh:used:${oldHashHex}`)
      if (usedMarker) {
        await this.revokeAllSessions(usedMarker)
        await this.audit.log({
          userId: usedMarker,
          category: '安全',
          action: 'refresh_reuse_blocked',
          result: 'blocked',
          requestId: input.requestId ?? 'internal',
          ip: input.ip,
          userAgent: input.userAgent,
        })
        this.logger.warn(
          { user_id: usedMarker },
          'refresh token reuse detected; session family revoked',
        )
      }
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    if (session.revoked_at !== null) {
      await this.revokeAllSessions(session.user_id)
      await this.audit.log({
        userId: session.user_id,
        category: '安全',
        action: 'refresh_reuse_blocked',
        result: 'blocked',
        requestId: input.requestId ?? 'internal',
        ip: input.ip,
        userAgent: input.userAgent,
      })
      this.logger.warn(
        { user_id: session.user_id },
        'revoked refresh token reused; session family revoked',
      )
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    if (new Date(session.expires_at).getTime() <= Date.now()) {
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    const userStatus = await this.withUserContext(session.user_id, async (client) => {
      const res = await client.query<{ status: UserRow['status'] }>(
        'SELECT status FROM users WHERE id = $1',
        [session.user_id],
      )
      return res.rows[0]?.status
    })
    if (userStatus !== 'active' && userStatus !== 'pending_deletion') {
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    const newToken = randomBytes(32).toString('base64url')
    const updated = await this.withUserContext(session.user_id, async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE auth_sessions
         SET refresh_token_hash = $2, expires_at = now() + make_interval(secs => $3), last_seen_at = now()
         WHERE id = $1 AND user_id = $4 AND revoked_at IS NULL AND refresh_token_hash = $5
         RETURNING id`,
        [session.id, hashToken(newToken), REFRESH_TOKEN_TTL_SECONDS, session.user_id, oldHash],
      )
      return res.rowCount
    })
    if (updated !== 1) {
      await this.revokeAllSessions(session.user_id)
      await this.audit.log({
        userId: session.user_id,
        category: '安全',
        action: 'refresh_reuse_blocked',
        result: 'blocked',
        requestId: input.requestId ?? 'internal',
        ip: input.ip,
        userAgent: input.userAgent,
      })
      throw new AppError(401, 'UNAUTHENTICATED', '登录状态已失效，请重新登录')
    }
    await this.redis.set(
      `auth:refresh:used:${oldHashHex}`,
      session.user_id,
      'EX',
      REFRESH_TOKEN_TTL_SECONDS,
    )
    const accessToken = signAccessToken(
      { sub: session.user_id, sid: session.id },
      this.config.JWT_SIGNING_KEY,
      ACCESS_TOKEN_TTL_SECONDS,
    )
    await this.audit.log({
      userId: session.user_id,
      category: '账号',
      action: 'session_refresh',
      result: 'success',
      requestId: input.requestId ?? 'internal',
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { session_id: session.id },
    })
    return {
      access_token: accessToken,
      refresh_token: newToken,
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
    }
  }

  private async revokeAllSessions(userId: string): Promise<void> {
    await this.withUserContext(userId, async (client) => {
      await client.query(
        `UPDATE auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId],
      )
    })
  }

  async logout(input: {
    accessToken?: string
    refreshToken?: string
    ip?: string
    userAgent?: string
    requestId?: string
  }): Promise<void> {
    let revoked = false
    let userId: string | undefined
    if (input.accessToken) {
      try {
        const auth = await this.authenticate(input.accessToken, { allowPendingDeletion: true })
        await this.withUserContext(auth.userId, async (client) => {
          await client.query(
            `UPDATE auth_sessions SET revoked_at = now()
             WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
            [auth.sessionId, auth.userId],
          )
        })
        revoked = true
        userId = auth.userId
      } catch (err) {
        if (!(err instanceof AppError)) throw err
      }
    }
    if (input.refreshToken) {
      const hash = hashToken(input.refreshToken)
      const session = await this.findSessionByRefreshHash(hash)
      if (session) {
        await this.withUserContext(session.user_id, async (client) => {
          await client.query(
            `UPDATE auth_sessions SET revoked_at = now()
             WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
            [session.id, session.user_id],
          )
        })
        revoked = true
        if (!userId) userId = session.user_id
      }
    }
    if (!revoked || !userId) throw new AppError(401, 'UNAUTHENTICATED', '请先登录')
    await this.audit.log({
      userId,
      category: '账号',
      action: 'logout',
      result: 'success',
      requestId: input.requestId ?? 'internal',
      ip: input.ip,
      userAgent: input.userAgent,
    })
  }
}
