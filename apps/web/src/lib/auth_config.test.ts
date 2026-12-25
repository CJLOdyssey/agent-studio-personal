import { describe, expect, it } from 'vitest'
import {
  AUTH_LEGAL_VERSION,
  authPathWithNext,
  confirmPasswordError,
  emailError,
  LEGAL_DOCUMENTS,
  legalDocument,
  maskEmailForNotice,
  normalizeEmail,
  passwordError,
  postAuthDestination,
  safeNext,
  verificationCodeError,
} from './auth_config'

describe('auth validation helpers', () => {
  it('normalizes emails and validates length and shape', () => {
    expect(normalizeEmail('  User.Name+Tag@Example.COM ')).toBe('user.name+tag@example.com')
    expect(emailError('')).toBe('请输入邮箱地址')
    expect(emailError('   ')).toBe('请输入邮箱地址')
    expect(emailError('not-an-email')).toBe('请输入有效的邮箱地址')
    expect(emailError('a@b')).toBe('请输入有效的邮箱地址')
    expect(emailError('a@b.c')).toBeNull()
    expect(emailError(`${'a'.repeat(250)}@b.co`)).toBe('请输入有效的邮箱地址')
    expect(emailError('User@Example.COM')).toBeNull()
  })

  it('enforces the 8-50 character password policy and rejects whitespace-only secrets', () => {
    expect(passwordError('', '请输入登录密码')).toBe('请输入登录密码')
    expect(passwordError('1234567')).toBe('密码长度在 8 到 50 位之间')
    expect(passwordError('a'.repeat(51))).toBe('密码长度在 8 到 50 位之间')
    expect(passwordError('        ')).toBe('密码长度在 8 到 50 位之间')
    expect(passwordError('12345678')).toBeNull()
    expect(passwordError(' a b c d ')).toBeNull()
    expect(passwordError('a'.repeat(50))).toBeNull()
  })

  it('checks confirmation and six-digit verification codes', () => {
    expect(confirmPasswordError('', 'abcdefgh')).toBe('请再次输入密码')
    expect(confirmPasswordError('abcdefgi', 'abcdefgh')).toBe('两次输入的密码不一致')
    expect(confirmPasswordError('abcdefgh', 'abcdefgh')).toBeNull()
    expect(verificationCodeError('')).toBe('请输入验证码')
    expect(verificationCodeError(' 12345 ')).toBe('请输入 6 位验证码')
    expect(verificationCodeError('12345a')).toBe('请输入 6 位验证码')
    expect(verificationCodeError(' 123456 ')).toBeNull()
  })

  it('masks the local part of an email for privacy-preserving notices', () => {
    expect(maskEmailForNotice('alice@example.test')).toBe('a***@example.test')
    expect(maskEmailForNotice('x@example.test')).toBe('x***@example.test')
    expect(maskEmailForNotice('not-an-email')).toBe('not-an-email')
  })
})

describe('safe post-login navigation', () => {
  it('keeps same-app relative destinations and falls back to /chat', () => {
    expect(safeNext(null)).toBe('/chat')
    expect(safeNext(undefined)).toBe('/chat')
    expect(safeNext('')).toBe('/chat')
    expect(safeNext('chat')).toBe('/chat')
    expect(safeNext('https://evil.test/chat')).toBe('/chat')
    expect(safeNext('//evil.test/chat')).toBe('/chat')
    expect(safeNext('/\\evil.test')).toBe('/chat')
    expect(safeNext('/settings?tab=account')).toBe('/settings?tab=account')
  })

  it('never redirects back to auth or password-reset pages', () => {
    for (const path of [
      '/login',
      '/login?next=/settings',
      '/login/help',
      '/register',
      '/register#form',
      '/reset-password',
      '/reset-password/complete',
    ]) {
      expect(safeNext(path), path).toBe('/chat')
    }
    expect(safeNext('/login-history')).toBe('/login-history')
  })

  it('builds encoded auth links and routes pending-deletion users to the status page', () => {
    expect(authPathWithNext('/login', '/chat')).toBe('/login')
    expect(authPathWithNext('/login', '/settings?tab=account')).toBe(
      '/login?next=%2Fsettings%3Ftab%3Daccount',
    )
    expect(postAuthDestination({ status: 'pending_deletion' }, '/settings')).toBe(
      '/account/pending-deletion',
    )
    expect(postAuthDestination({ status: 'active' }, '/settings')).toBe('/settings')
    expect(postAuthDestination(null, '/chat')).toBe('/chat')
  })
})

describe('legal document configuration', () => {
  it('resolves each legal document to a local fallback when no external URL is configured', () => {
    expect(AUTH_LEGAL_VERSION).toBe('2026-12-01')
    expect(LEGAL_DOCUMENTS.map((item) => item.key)).toEqual(['terms', 'privacy', 'ai_notice'])
    expect(legalDocument('terms')).toMatchObject({ label: '《用户协议》', href: '/legal/terms' })
    expect(legalDocument('privacy')).toMatchObject({
      label: '《隐私政策》',
      href: '/legal/privacy',
    })
    expect(legalDocument('ai_notice')).toMatchObject({
      shortLabel: 'AI 生成内容说明',
      href: '/legal/ai-notice',
    })
    expect(() => legalDocument('unknown' as never)).toThrow('Unknown legal document')
  })
})
