import { describe, expect, it } from 'vitest'
import { hashEmail, maskEmail, normalizeEmail } from './email.js'
import { signAccessToken, verifyAccessToken } from './jwt.js'
import { CaptureMailProvider, createMailProvider } from './mail-provider.js'
import type { AppConfig } from '@agentstudio/platform'

describe('email helpers', () => {
  it('normalizes email with trim and lowercase', () => {
    expect(normalizeEmail('  Alice@Example.COM ')).toBe('alice@example.com')
  })

  it('rejects invalid email with validation error', () => {
    expect(() => normalizeEmail('not-an-email')).toThrowError('邮箱格式不正确')
    expect(() => normalizeEmail('a@b')).toThrowError('邮箱格式不正确')
  })

  it('masks email as a***@example.com', () => {
    expect(maskEmail('alice@example.com')).toBe('a***@example.com')
    expect(maskEmail('odyssey_666@qq.com')).toBe('o***@qq.com')
    expect(maskEmail('bad')).toBe('***')
  })

  it('hashes email deterministically with HMAC', () => {
    const a = hashEmail('alice@example.com', 'test-key')
    const b = hashEmail('alice@example.com', 'test-key')
    const c = hashEmail('bob@example.com', 'test-key')
    expect(a).toHaveLength(32)
    expect(a.equals(b)).toBe(true)
    expect(a.equals(c)).toBe(false)
  })
})

describe('access token JWT', () => {
  const secret = 'jwt-signing-key-for-tests-123456'
  const now = 1_800_000_000

  it('signs and verifies a token', () => {
    const token = signAccessToken({ sub: 'u1', sid: 's1' }, secret, 900, now)
    const payload = verifyAccessToken(token, secret, now + 10)
    expect(payload).toMatchObject({ sub: 'u1', sid: 's1', iat: now, exp: now + 900 })
  })

  it('rejects expired, tampered and wrong-secret tokens', () => {
    const token = signAccessToken({ sub: 'u1', sid: 's1' }, secret, 900, now)
    expect(verifyAccessToken(token, secret, now + 901)).toBeNull()
    expect(verifyAccessToken(`${token}x`, secret, now + 10)).toBeNull()
    expect(verifyAccessToken(token, 'another-secret-key-1234567890', now + 10)).toBeNull()
    expect(verifyAccessToken('not.a.jwt', secret, now + 10)).toBeNull()
  })
})

describe('mail provider factory', () => {
  const base = {
    NODE_ENV: 'test',
    MAIL_PROVIDER: 'capture',
    MAIL_REGION: 'cn-hangzhou',
    MAIL_FROM_ADDRESS: 'noreply@mail.odopen.top',
    MAIL_FROM_NAME: 'AgentStudio',
    MAIL_PROVIDER_CONFIG: 'capture:test',
    ALIYUN_ACCESS_KEY_ID: 'id',
    ALIYUN_ACCESS_KEY_SECRET: 'secret',
  } as unknown as AppConfig

  it('captures codes with test provider', async () => {
    const provider = new CaptureMailProvider()
    await provider.sendVerificationCode({
      to: 'a@example.com',
      code: '123456',
      expiresInSeconds: 300,
    })
    expect(provider.lastCodeFor('a@example.com')).toBe('123456')
  })

  it('forbids capture provider in production', () => {
    expect(() => createMailProvider({ ...base, NODE_ENV: 'production' } as AppConfig)).toThrowError(
      /production/,
    )
    expect(createMailProvider({ ...base, NODE_ENV: 'test' } as AppConfig).name).toBe('capture')
  })
})
