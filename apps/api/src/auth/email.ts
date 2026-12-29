import { createHmac } from 'node:crypto'
import type { AppConfig } from '@agentstudio/platform'
import { AppError } from '../errors.js'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function normalizeEmail(raw: string): string {
  const value = raw.trim().toLowerCase()
  if (value.length === 0 || value.length > 254 || !EMAIL_PATTERN.test(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', '邮箱格式不正确', [
      { field: 'email', reason: 'invalid' },
    ])
  }
  return value
}

export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@')
  if (at <= 0) return '***'
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  return `${local.slice(0, 1)}***@${domain}`
}

export function hashEmail(email: string, hmacKey: string): Buffer {
  return createHmac('sha256', hmacKey).update(email, 'utf8').digest()
}

export function hashValue(value: string, hmacKey: string, purpose: string): Buffer {
  return createHmac('sha256', hmacKey).update(`${purpose}:${value}`, 'utf8').digest()
}

export function hashValueHex(value: string, hmacKey: string, purpose: string): string {
  return hashValue(value, hmacKey, purpose).toString('hex')
}

/** Returns true when the address is safe to use as a bare SMTP envelope / mail header mailbox. */
export function isValidMailAddress(raw: string): boolean {
  const value = raw.trim()
  if (value.length === 0 || value.length > 254 || /[<>]/.test(value)) return false
  return EMAIL_PATTERN.test(value)
}

export interface MailMessageInput {
  from: string
  fromName?: string
  to: string
  subject: string
  text: string
  html: string
  messageId: string
  date: Date
}

function encodeMailHeader(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error('mail header value contains a line break')
  if (/^[\x20-\x7E]*$/.test(value)) return value
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`
}

function encodeMailBase64(value: string): string {
  const encoded = Buffer.from(value, 'utf8').toString('base64')
  return (encoded.match(/.{1,76}/g) ?? []).join('\r\n')
}

/** Builds a UTF-8 multipart/alternative (text + HTML) RFC 5322 message with CRLF line endings. */
export function buildMailMessage(input: MailMessageInput): string {
  if (!isValidMailAddress(input.from) || !isValidMailAddress(input.to)) {
    throw new Error('invalid mail address')
  }
  const domain = input.from.slice(input.from.lastIndexOf('@') + 1)
  const fromHeader = input.fromName
    ? `${encodeMailHeader(input.fromName)} <${input.from}>`
    : input.from
  const boundary = `=_agentstudio_${input.messageId.replace(/[^a-zA-Z0-9]/g, '')}`
  const headers = [
    `From: ${fromHeader}`,
    `To: ${input.to}`,
    `Subject: ${encodeMailHeader(input.subject)}`,
    `Date: ${input.date.toUTCString()}`,
    `Message-ID: <${input.messageId}@${domain}>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ]
  const body = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    encodeMailBase64(input.text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    encodeMailBase64(input.html),
    `--${boundary}--`,
    '',
  ].join('\r\n')
  return `${headers.join('\r\n')}\r\n\r\n${body}`
}

export interface EmailCipher {
  encrypt(plaintext: string): Promise<string>
  decrypt(ciphertext: string): Promise<string>
}

export class VaultEmailCipher implements EmailCipher {
  constructor(private readonly config: AppConfig) {}

  private async transit(
    path: string,
    body: Record<string, string>,
  ): Promise<{ data?: Record<string, string> }> {
    const base = this.config.VAULT_ADDR.replace(/\/+$/, '')
    const response = await fetch(
      `${base}/v1/transit/${path}/${encodeURIComponent(this.config.KMS_KEY_ID)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Vault-Token': this.config.VAULT_TOKEN },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(3000),
      },
    )
    if (!response.ok) throw new Error(`vault transit request failed: ${response.status}`)
    return (await response.json()) as { data?: Record<string, string> }
  }

  async encrypt(plaintext: string): Promise<string> {
    const res = await this.transit('encrypt', {
      plaintext: Buffer.from(plaintext, 'utf8').toString('base64'),
    })
    const ciphertext = res.data?.['ciphertext']
    if (!ciphertext) throw new Error('vault transit encrypt returned no ciphertext')
    return ciphertext
  }

  async decrypt(ciphertext: string): Promise<string> {
    const res = await this.transit('decrypt', { ciphertext })
    const plaintext = res.data?.['plaintext']
    if (!plaintext) throw new Error('vault transit decrypt returned no plaintext')
    return Buffer.from(plaintext, 'base64').toString('utf8')
  }
}
