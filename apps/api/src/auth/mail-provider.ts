import { createHmac, randomUUID } from 'node:crypto'
import type { AppConfig } from '@agentstudio/platform'

export const AUTH_EMAIL_CODE_PURPOSES = ['login', 'register', 'password_reset'] as const
export type AuthEmailCodePurpose = (typeof AUTH_EMAIL_CODE_PURPOSES)[number]

export const STEP_UP_EMAIL_CODE_PURPOSES = ['account_delete', 'clear_business'] as const
export type StepUpEmailCodePurpose = (typeof STEP_UP_EMAIL_CODE_PURPOSES)[number]

export type VerificationPurpose = AuthEmailCodePurpose | StepUpEmailCodePurpose

const MAIL_COPY: Record<VerificationPurpose, { subject: string; action: string }> = {
  login: { subject: 'AgentStudio 登录验证码', action: '登录' },
  register: { subject: 'AgentStudio 注册验证码', action: '注册账号' },
  password_reset: { subject: 'AgentStudio 重置密码验证码', action: '重置登录密码' },
  account_delete: { subject: 'AgentStudio 注销账号验证码', action: '确认注销账号' },
  clear_business: { subject: 'AgentStudio 清空业务数据验证码', action: '确认清空业务数据' },
}

export interface VerificationMailInput {
  to: string
  code: string
  expiresInSeconds: number
  purpose?: VerificationPurpose
}

export interface MailSendResult {
  messageId: string
  provider: string
}

export interface MailProvider {
  readonly name: string
  sendVerificationCode(input: VerificationMailInput): Promise<MailSendResult>
}

function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/\+/g, '%20').replace(/\*/g, '%2A').replace(/%7E/g, '~')
}

function buildSignedQuery(params: Record<string, string>, accessKeySecret: string): string {
  const canonicalized = Object.keys(params)
    .sort()
    .map((key) => `${percentEncode(key)}=${percentEncode(params[key] ?? '')}`)
    .join('&')
  const stringToSign = `POST&${percentEncode('/')}&${percentEncode(canonicalized)}`
  const signature = createHmac('sha1', `${accessKeySecret}&`).update(stringToSign).digest('base64')
  return `${canonicalized}&Signature=${percentEncode(signature)}`
}

/**
 * Real Aliyun DirectMail (邮件推送) API adapter. Sent through SingleSendMail using
 * the verified domain/address; credentials are never logged or returned.
 */
export class AliyunDirectMailProvider implements MailProvider {
  readonly name = 'aliyun_directmail_api'
  private readonly endpoint = 'https://dm.aliyuncs.com/'

  constructor(private readonly config: AppConfig) {}

  async sendVerificationCode(input: VerificationMailInput): Promise<MailSendResult> {
    const minutes = Math.max(1, Math.round(input.expiresInSeconds / 60))
    const copy = MAIL_COPY[input.purpose ?? 'login']
    const params: Record<string, string> = {
      Format: 'JSON',
      Version: '2015-11-23',
      AccessKeyId: this.config.ALIYUN_ACCESS_KEY_ID,
      SignatureMethod: 'HMAC-SHA1',
      SignatureVersion: '1.0',
      SignatureNonce: randomUUID(),
      Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      Action: 'SingleSendMail',
      RegionId: this.config.MAIL_REGION,
      AccountName: this.config.MAIL_FROM_ADDRESS,
      ReplyToAddress: 'false',
      AddressType: '1',
      ToAddress: input.to,
      Subject: copy.subject,
      FromAlias: this.config.MAIL_FROM_NAME,
      TextBody: `你的 AgentStudio ${copy.action}验证码是 ${input.code}，${minutes} 分钟内有效。请勿转告他人；若非本人操作请忽略本邮件。`,
      HtmlBody: `<p>你的 AgentStudio ${copy.action}验证码是：</p><p style="font-size:24px;font-weight:700;letter-spacing:6px">${input.code}</p><p>${minutes} 分钟内有效。请勿转告他人；若非本人操作请忽略本邮件。</p>`,
    }
    const body = buildSignedQuery(params, this.config.ALIYUN_ACCESS_KEY_SECRET)
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(10_000),
    })
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>
    if (!response.ok || typeof payload.RequestId !== 'string') {
      const providerCode =
        typeof payload.Code === 'string' ? payload.Code : `http_${response.status}`
      throw new Error(`aliyun directmail send failed: ${providerCode}`)
    }
    return { messageId: payload.RequestId, provider: this.name }
  }
}

/** Test-only capture provider. Never allowed in production. */
export class CaptureMailProvider implements MailProvider {
  readonly name = 'capture'
  readonly messages: VerificationMailInput[] = []

  async sendVerificationCode(input: VerificationMailInput): Promise<MailSendResult> {
    this.messages.push({ ...input })
    return { messageId: `capture_${this.messages.length}`, provider: this.name }
  }

  lastCodeFor(email: string, purpose: VerificationPurpose = 'login'): string | undefined {
    const found = [...this.messages]
      .reverse()
      .find((m) => m.to === email && (m.purpose ?? 'login') === purpose)
    return found?.code
  }
}

export function createMailProvider(config: AppConfig): MailProvider {
  if (config.MAIL_PROVIDER === 'capture') {
    if (config.NODE_ENV === 'production') {
      throw new Error('capture mail provider is forbidden in production')
    }
    return new CaptureMailProvider()
  }
  return new AliyunDirectMailProvider(config)
}
