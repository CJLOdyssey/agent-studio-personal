import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  ProviderCredentialCipher,
  isValidApiKey,
  keyHint,
  type TransitKms,
} from './provider_credential_cipher.js'

class FakeTransitKms implements TransitKms {
  readonly keyId = 'test-kms-key'
  private readonly wrapped = new Map<string, Buffer>()

  async encryptDek(dek: Buffer): Promise<string> {
    const id = randomUUID()
    this.wrapped.set(id, Buffer.from(dek))
    return `vault:v1:${id}`
  }

  async decryptDek(wrappedDek: string): Promise<Buffer> {
    const id = wrappedDek.replace('vault:v1:', '')
    const value = this.wrapped.get(id)
    if (!value) throw new Error('unknown wrapped key')
    return Buffer.from(value)
  }
}

describe('provider credential envelope encryption', () => {
  it('round-trips an API key without storing plaintext and uses fresh randomness', async () => {
    const kms = new FakeTransitKms()
    const cipher = new ProviderCredentialCipher(kms)
    const providerId = randomUUID()
    const apiKey = 'sk-test-abcdefghijklmnopqrstuvwxyz0123456789'

    const first = await cipher.encrypt(providerId, apiKey)
    const second = await cipher.encrypt(providerId, apiKey)

    expect(first.ciphertext.toString('utf8')).not.toContain(apiKey)
    expect(first.ciphertext.includes(Buffer.from(apiKey))).toBe(false)
    expect(first.iv).toHaveLength(12)
    expect(first.tag).toHaveLength(16)
    expect(first.iv.equals(second.iv)).toBe(false)
    expect(first.dekWrapped).not.toBe(second.dekWrapped)
    expect(first.kmsKeyId).toBe('test-kms-key')
    expect(
      await cipher.decrypt(providerId, {
        ciphertext: first.ciphertext,
        iv: first.iv,
        tag: first.tag,
        dekWrapped: first.dekWrapped,
        kmsKeyId: first.kmsKeyId,
      }),
    ).toBe(apiKey)
  })

  it('rejects tampered ciphertext, tag, row swap and incomplete envelopes', async () => {
    const kms = new FakeTransitKms()
    const cipher = new ProviderCredentialCipher(kms)
    const providerId = randomUUID()
    const encrypted = await cipher.encrypt(providerId, 'sk-valid-key-1234567890')
    const stored = {
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      tag: encrypted.tag,
      dekWrapped: encrypted.dekWrapped,
      kmsKeyId: encrypted.kmsKeyId,
    }

    await expect(cipher.decrypt(randomUUID(), stored)).rejects.toThrow()
    const tamperedCipher = Buffer.from(encrypted.ciphertext)
    tamperedCipher[0] = (tamperedCipher[0] ?? 0) ^ 1
    await expect(
      cipher.decrypt(providerId, { ...stored, ciphertext: tamperedCipher }),
    ).rejects.toThrow()
    const tamperedTag = Buffer.from(encrypted.tag)
    tamperedTag[0] = (tamperedTag[0] ?? 0) ^ 1
    await expect(cipher.decrypt(providerId, { ...stored, tag: tamperedTag })).rejects.toThrow()
    await expect(
      cipher.decrypt(providerId, { ...stored, kmsKeyId: 'another-key' }),
    ).rejects.toThrow('incomplete')
    await expect(cipher.decrypt(providerId, { ...stored, dekWrapped: null })).rejects.toThrow(
      'incomplete',
    )
  })

  it('validates key format and produces a non-reversible hint', () => {
    expect(isValidApiKey('sk-12345678')).toBe(true)
    expect(isValidApiKey('short')).toBe(false)
    expect(isValidApiKey('has space 12345')).toBe(false)
    expect(isValidApiKey('line\nbreak12345')).toBe(false)
    expect(isValidApiKey('x'.repeat(4097))).toBe(false)
    const hint = keyHint('sk-abcdefghijklmnop5.4')
    expect(hint).toBe('••••p5.4')
    expect(hint).not.toContain('sk-abcdefghijkl')
  })
})
