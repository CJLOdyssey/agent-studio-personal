import { describe, expect, it } from 'vitest'
import { hashPassword, passwordPolicyError, verifyPassword } from './password.js'

describe('password policy', () => {
  it('enforces 8-50 code units without trimming', () => {
    expect(passwordPolicyError('short')).toBe('密码长度在 8 到 50 位之间')
    expect(passwordPolicyError('        ')).toBe('密码长度在 8 到 50 位之间')
    expect(passwordPolicyError('  abc123  ')).toBeNull()
    expect(passwordPolicyError('a'.repeat(50))).toBeNull()
    expect(passwordPolicyError('a'.repeat(51))).toBe('密码长度在 8 到 50 位之间')
  })

  it('rejects common weak passwords case-insensitively', () => {
    expect(passwordPolicyError('12345678')).toBe('密码过于常见，请更换密码')
    expect(passwordPolicyError('PassWord123')).toBe('密码过于常见，请更换密码')
    expect(passwordPolicyError('AgentStudio#2026')).toBeNull()
  })
})

describe('scrypt password hashing', () => {
  it('stores a self-describing scrypt hash and verifies the exact password', async () => {
    const hash = await hashPassword('Correct-Horse-2026')
    expect(hash).toMatch(/^scrypt\$32768\$8\$3\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/)
    expect(hash).not.toContain('Correct-Horse-2026')
    expect(await verifyPassword('Correct-Horse-2026', hash)).toBe(true)
    expect(await verifyPassword('Correct-Horse-2026 ', hash)).toBe(false)
    expect(await verifyPassword('correct-horse-2026', hash)).toBe(false)
  })

  it('uses a fresh random salt for each hash', async () => {
    const a = await hashPassword('Same-Password-2026')
    const b = await hashPassword('Same-Password-2026')
    expect(a).not.toBe(b)
    expect(await verifyPassword('Same-Password-2026', a)).toBe(true)
    expect(await verifyPassword('Same-Password-2026', b)).toBe(true)
  })

  it('fails closed on malformed stored hashes', async () => {
    expect(await verifyPassword('anything', '')).toBe(false)
    expect(await verifyPassword('anything', 'plain-text-password')).toBe(false)
    expect(await verifyPassword('anything', 'scrypt$1$8$3$c2FsdA$aGFzaA')).toBe(false)
  })
})
