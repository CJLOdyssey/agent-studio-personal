import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { AppConfig } from './config.js'

const AES_KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16

export interface TransitKms {
  readonly keyId: string
  encryptDek(dek: Buffer): Promise<string>
  decryptDek(wrappedDek: string): Promise<Buffer>
}

export interface EncryptedCredential {
  ciphertext: Buffer
  iv: Buffer
  tag: Buffer
  dekWrapped: string
  kmsKeyId: string
}

export interface StoredCredential {
  ciphertext: Buffer | null
  iv: Buffer | null
  tag: Buffer | null
  dekWrapped: string | null
  kmsKeyId: string | null
}

export class VaultTransitKms implements TransitKms {
  readonly keyId: string

  constructor(
    private readonly config: Pick<AppConfig, 'VAULT_ADDR' | 'VAULT_TOKEN' | 'KMS_KEY_ID'>,
  ) {
    this.keyId = config.KMS_KEY_ID
  }

  private async transit(
    path: string,
    body: Record<string, string>,
  ): Promise<Record<string, string>> {
    const base = this.config.VAULT_ADDR.replace(/\/+$/, '')
    const response = await fetch(`${base}/v1/transit/${path}/${encodeURIComponent(this.keyId)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Vault-Token': this.config.VAULT_TOKEN,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) throw new Error(`vault transit request failed: ${response.status}`)
    const json = (await response.json()) as { data?: Record<string, string> }
    if (!json.data) throw new Error('vault transit response missing data')
    return json.data
  }

  async encryptDek(dek: Buffer): Promise<string> {
    const data = await this.transit('encrypt', { plaintext: dek.toString('base64') })
    if (!data.ciphertext) throw new Error('vault transit encrypt returned no ciphertext')
    return data.ciphertext
  }

  async decryptDek(wrappedDek: string): Promise<Buffer> {
    const data = await this.transit('decrypt', { ciphertext: wrappedDek })
    if (!data.plaintext) throw new Error('vault transit decrypt returned no plaintext')
    return Buffer.from(data.plaintext, 'base64')
  }
}

function credentialAad(providerId: string): Buffer {
  return Buffer.from(`provider-credential:v1:${providerId}`, 'utf8')
}

/**
 * AES-256-GCM envelope encryption: a random 32-byte DEK encrypts the API key; the
 * DEK is wrapped by KMS/Vault Transit. IV, tag, ciphertext, wrapped DEK and key id are stored
 * separately. AAD binds ciphertext to its provider row to prevent row swapping.
 */
export class ProviderCredentialCipher {
  constructor(private readonly kms: TransitKms) {}

  async encrypt(providerId: string, apiKey: string): Promise<EncryptedCredential> {
    const dek = randomBytes(AES_KEY_BYTES)
    try {
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', dek, iv, { authTagLength: TAG_BYTES })
      cipher.setAAD(credentialAad(providerId))
      const ciphertext = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      const dekWrapped = await this.kms.encryptDek(dek)
      return { ciphertext, iv, tag, dekWrapped, kmsKeyId: this.kms.keyId }
    } finally {
      dek.fill(0)
    }
  }

  async decrypt(providerId: string, stored: StoredCredential): Promise<string> {
    if (
      !stored.ciphertext ||
      !stored.iv ||
      !stored.tag ||
      !stored.dekWrapped ||
      !stored.kmsKeyId ||
      stored.kmsKeyId !== this.kms.keyId ||
      stored.iv.byteLength !== IV_BYTES ||
      stored.tag.byteLength !== TAG_BYTES
    ) {
      throw new Error('stored credential envelope is incomplete')
    }
    const dek = await this.kms.decryptDek(stored.dekWrapped)
    try {
      if (dek.byteLength !== AES_KEY_BYTES) throw new Error('unwrapped DEK has invalid length')
      const decipher = createDecipheriv('aes-256-gcm', dek, stored.iv, {
        authTagLength: TAG_BYTES,
      })
      decipher.setAAD(credentialAad(providerId))
      decipher.setAuthTag(stored.tag)
      return Buffer.concat([decipher.update(stored.ciphertext), decipher.final()]).toString('utf8')
    } finally {
      dek.fill(0)
    }
  }
}

export function isValidApiKey(value: string): boolean {
  if (value.length < 8 || value.length > 4096) return false
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x20 || code === 0x7f || /\s/u.test(char)) return false
  }
  return true
}

export function keyHint(apiKey: string): string {
  return `••••${apiKey.slice(-4)}`
}

function integrationCredentialAad(resourceId: string, kind: string): Buffer {
  return Buffer.from(`integration-credential:v1:${resourceId}:${kind}`, 'utf8')
}

/**
 * Envelope encryption for tool/MCP credentials. AAD binds ciphertext to both the
 * resource row and credential kind so rows cannot be swapped across resources or uses.
 */
export class IntegrationCredentialCipher {
  constructor(private readonly kms: TransitKms) {}

  async encrypt(resourceId: string, kind: string, value: string): Promise<EncryptedCredential> {
    const dek = randomBytes(AES_KEY_BYTES)
    try {
      const iv = randomBytes(IV_BYTES)
      const cipher = createCipheriv('aes-256-gcm', dek, iv, { authTagLength: TAG_BYTES })
      cipher.setAAD(integrationCredentialAad(resourceId, kind))
      const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
      const tag = cipher.getAuthTag()
      const dekWrapped = await this.kms.encryptDek(dek)
      return { ciphertext, iv, tag, dekWrapped, kmsKeyId: this.kms.keyId }
    } finally {
      dek.fill(0)
    }
  }

  async decrypt(resourceId: string, kind: string, stored: StoredCredential): Promise<string> {
    if (
      !stored.ciphertext ||
      !stored.iv ||
      !stored.tag ||
      !stored.dekWrapped ||
      !stored.kmsKeyId ||
      stored.kmsKeyId !== this.kms.keyId ||
      stored.iv.byteLength !== IV_BYTES ||
      stored.tag.byteLength !== TAG_BYTES
    ) {
      throw new Error('stored credential envelope is incomplete')
    }
    const dek = await this.kms.decryptDek(stored.dekWrapped)
    try {
      if (dek.byteLength !== AES_KEY_BYTES) throw new Error('unwrapped DEK has invalid length')
      const decipher = createDecipheriv('aes-256-gcm', dek, stored.iv, {
        authTagLength: TAG_BYTES,
      })
      decipher.setAAD(integrationCredentialAad(resourceId, kind))
      decipher.setAuthTag(stored.tag)
      return Buffer.concat([decipher.update(stored.ciphertext), decipher.final()]).toString('utf8')
    } finally {
      dek.fill(0)
    }
  }
}
