import { createHmac, randomUUID } from 'node:crypto'
import { createConnection as createTcpConnection, type Socket } from 'node:net'
import { connect as createTlsConnection } from 'node:tls'
import type { AppConfig } from '@agentstudio/platform'
import { buildMailMessage, isValidMailAddress } from './email.js'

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

export interface OutboundMail {
  to: string
  subject: string
  text: string
  html: string
}

export interface SmtpDeliveryOptions {
  host: string
  port: number
  /** true 表示连接即 TLS（如 465 端口）；false 为明文连接（仅限本机/测试服务）。 */
  secure: boolean
  user: string
  password: string
  from: string
  fromName?: string
  timeoutMs?: number
  maxAttempts?: number
  retryDelaysMs?: readonly number[]
  clientName?: string
}

export type MailSendErrorCode =
  | 'SMTP_CONFIG_INVALID'
  | 'SMTP_AUTH_FAILED'
  | 'SMTP_REJECTED'
  | 'SMTP_TEMPORARY_FAILURE'
  | 'SMTP_TIMEOUT'
  | 'SMTP_CONNECTION_FAILED'
  | 'SMTP_PROTOCOL_ERROR'

/**
 * 脱敏后的发信错误：只携带错误类别、是否永久失败、尝试次数与 SMTP 数字码，
 * 不包含服务器原始响应文本、账号或口令。
 */
export class MailSendError extends Error {
  readonly attempts: number
  readonly smtpCode: number | undefined

  constructor(
    readonly code: MailSendErrorCode,
    readonly permanent: boolean,
    attempts: number,
    smtpCode?: number,
  ) {
    super(
      smtpCode === undefined
        ? `mail send failed: ${code}`
        : `mail send failed: ${code} (smtp ${smtpCode})`,
    )
    this.name = 'MailSendError'
    this.attempts = attempts
    this.smtpCode = smtpCode
  }
}

interface SmtpReply {
  code: number
  text: string
}

const DEFAULT_SMTP_TIMEOUT_MS = 10_000
const DEFAULT_SMTP_MAX_ATTEMPTS = 3
const DEFAULT_SMTP_RETRY_DELAYS_MS: readonly number[] = [500, 1000]

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function withAttempts(err: unknown, attempt: number): MailSendError {
  if (err instanceof MailSendError) {
    return new MailSendError(err.code, err.permanent, attempt, err.smtpCode)
  }
  return new MailSendError('SMTP_CONNECTION_FAILED', false, attempt)
}

function replyFailure(
  reply: SmtpReply,
  phase: 'greeting' | 'command' | 'auth' | 'message',
): MailSendError {
  if (phase === 'auth' && reply.code >= 500) {
    return new MailSendError('SMTP_AUTH_FAILED', true, 1, reply.code)
  }
  if (reply.code >= 500) return new MailSendError('SMTP_REJECTED', true, 1, reply.code)
  return new MailSendError('SMTP_TEMPORARY_FAILURE', false, 1, reply.code)
}

function dotStuffMessage(message: string): string {
  const normalized = message.replace(/\r?\n/g, '\r\n')
  const terminated = normalized.endsWith('\r\n') ? normalized : `${normalized}\r\n`
  return terminated.replace(/^\./gm, '..')
}

/** Minimal SMTP response reader: buffers lines, joins multiline replies, rejects on timeout. */
class SmtpChannel {
  private readonly socket: Socket
  private buffer = ''
  private readonly queue: SmtpReply[] = []
  private waiting: { resolve: (reply: SmtpReply) => void; reject: (err: Error) => void } | null =
    null
  private terminalError: Error | null = null
  private readonly multiLine: string[] = []
  private multiCode: number | null = null

  constructor(socket: Socket) {
    this.socket = socket
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => this.handleChunk(chunk))
    socket.on('error', () =>
      this.setTerminal(new MailSendError('SMTP_CONNECTION_FAILED', false, 1)),
    )
    socket.on('close', () =>
      this.setTerminal(new MailSendError('SMTP_CONNECTION_FAILED', false, 1)),
    )
  }

  private handleChunk(chunk: string): void {
    this.buffer += chunk
    if (this.buffer.length > 64 * 1024) {
      this.setTerminal(new MailSendError('SMTP_PROTOCOL_ERROR', true, 1))
      this.socket.destroy()
      return
    }
    let index = this.buffer.indexOf('\n')
    while (index !== -1) {
      let line = this.buffer.slice(0, index)
      this.buffer = this.buffer.slice(index + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      this.handleLine(line)
      index = this.buffer.indexOf('\n')
    }
  }

  private handleLine(line: string): void {
    const match = /^(\d{3})([ -])/.exec(line)
    if (!match) {
      this.setTerminal(new MailSendError('SMTP_PROTOCOL_ERROR', true, 1))
      return
    }
    const code = Number(match[1])
    const separator = match[2]
    if (this.multiCode !== null && this.multiCode !== code) {
      this.setTerminal(new MailSendError('SMTP_PROTOCOL_ERROR', true, 1))
      return
    }
    this.multiCode = code
    this.multiLine.push(line.slice(4))
    if (separator === '-') return
    const reply: SmtpReply = { code, text: this.multiLine.join('\n') }
    this.multiLine.length = 0
    this.multiCode = null
    if (this.waiting) {
      const pending = this.waiting
      this.waiting = null
      pending.resolve(reply)
    } else {
      this.queue.push(reply)
    }
  }

  private setTerminal(err: Error): void {
    if (this.terminalError) return
    this.terminalError = err
    if (this.waiting) {
      const pending = this.waiting
      this.waiting = null
      pending.reject(err)
    }
  }

  read(timeoutMs: number): Promise<SmtpReply> {
    const queued = this.queue.shift()
    if (queued) return Promise.resolve(queued)
    if (this.terminalError) return Promise.reject(this.terminalError)
    return new Promise<SmtpReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiting) {
          this.waiting = null
          this.socket.destroy()
          reject(new MailSendError('SMTP_TIMEOUT', false, 1))
        }
      }, timeoutMs)
      this.waiting = {
        resolve: (reply) => {
          clearTimeout(timer)
          resolve(reply)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
      }
    })
  }

  writeLine(line: string): Promise<void> {
    return this.writeRaw(`${line}\r\n`)
  }

  private writeRaw(data: string): Promise<void> {
    if (this.terminalError) return Promise.reject(this.terminalError)
    return new Promise<void>((resolve, reject) => {
      this.socket.write(data, (err) => {
        if (err) reject(new MailSendError('SMTP_CONNECTION_FAILED', false, 1))
        else resolve()
      })
    })
  }

  writeData(message: string): Promise<void> {
    return this.writeRaw(`${dotStuffMessage(message)}.\r\n`)
  }

  close(): void {
    this.socket.destroy()
  }
}

/**
 * SMTP 直连发信封装：AUTH LOGIN + 465/TLS 或明文连接，瞬时失败按指数退避重试，
 * 永久失败（5xx、认证失败）不重试；对外错误统一脱敏为 MailSendError。
 */
export class SmtpMailSender {
  readonly name = 'smtp'
  private readonly host: string
  private readonly port: number
  private readonly secure: boolean
  private readonly user: string
  private readonly password: string
  private readonly from: string
  private readonly fromName: string | undefined
  private readonly timeoutMs: number
  private readonly maxAttempts: number
  private readonly retryDelaysMs: readonly number[]
  private readonly clientName: string
  private readonly sleep: (ms: number) => Promise<void>

  constructor(options: SmtpDeliveryOptions, deps: { sleep?: (ms: number) => Promise<void> } = {}) {
    if (
      !options.host ||
      !options.user ||
      !options.password ||
      !Number.isInteger(options.port) ||
      options.port < 1 ||
      options.port > 65535 ||
      !isValidMailAddress(options.from)
    ) {
      throw new MailSendError('SMTP_CONFIG_INVALID', true, 0)
    }
    this.host = options.host
    this.port = options.port
    this.secure = options.secure
    this.user = options.user
    this.password = options.password
    this.from = options.from
    this.fromName = options.fromName
    this.timeoutMs = options.timeoutMs ?? DEFAULT_SMTP_TIMEOUT_MS
    this.maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_SMTP_MAX_ATTEMPTS)
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_SMTP_RETRY_DELAYS_MS
    this.clientName = options.clientName ?? 'agentstudio.local'
    this.sleep = deps.sleep ?? defaultSleep
  }

  async send(mail: OutboundMail): Promise<MailSendResult> {
    if (!isValidMailAddress(mail.to) || /[\r\n]/.test(mail.subject)) {
      throw new MailSendError('SMTP_CONFIG_INVALID', true, 0)
    }
    let attempt = 0
    for (;;) {
      attempt += 1
      try {
        return await this.deliver(mail)
      } catch (err) {
        const failure = withAttempts(err, attempt)
        if (failure.permanent || attempt >= this.maxAttempts) throw failure
        await this.sleep(this.retryDelay(attempt))
      }
    }
  }

  private retryDelay(attempt: number): number {
    const configured = this.retryDelaysMs[attempt - 1]
    if (configured !== undefined) return configured
    const last = this.retryDelaysMs[this.retryDelaysMs.length - 1] ?? 500
    return last * 2 ** Math.max(0, attempt - this.retryDelaysMs.length)
  }

  private connect(): Promise<Socket> {
    return new Promise<Socket>((resolve, reject) => {
      const socket = this.secure
        ? createTlsConnection({ host: this.host, port: this.port, servername: this.host })
        : createTcpConnection({ host: this.host, port: this.port })
      let settled = false
      const finish = (fn: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        fn()
      }
      const timer = setTimeout(() => {
        finish(() => {
          socket.destroy()
          reject(new MailSendError('SMTP_TIMEOUT', false, 1))
        })
      }, this.timeoutMs)
      socket.once(this.secure ? 'secureConnect' : 'connect', () => finish(() => resolve(socket)))
      socket.once('error', () =>
        finish(() => {
          socket.destroy()
          reject(new MailSendError('SMTP_CONNECTION_FAILED', false, 1))
        }),
      )
    })
  }

  private async deliver(mail: OutboundMail): Promise<MailSendResult> {
    const socket = await this.connect()
    const channel = new SmtpChannel(socket)
    try {
      await this.expect(channel, null, [220], 'greeting')
      await this.expect(channel, `EHLO ${this.clientName}`, [250])
      await this.expect(channel, 'AUTH LOGIN', [334], 'auth')
      await this.expect(channel, Buffer.from(this.user, 'utf8').toString('base64'), [334], 'auth')
      await this.expect(
        channel,
        Buffer.from(this.password, 'utf8').toString('base64'),
        [235],
        'auth',
      )
      await this.expect(channel, `MAIL FROM:<${this.from}>`, [250])
      await this.expect(channel, `RCPT TO:<${mail.to}>`, [250, 251])
      await this.expect(channel, 'DATA', [354])
      const messageId = randomUUID()
      const message = buildMailMessage({
        from: this.from,
        ...(this.fromName ? { fromName: this.fromName } : {}),
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        messageId,
        date: new Date(),
      })
      await channel.writeData(message)
      const accepted = await channel.read(this.timeoutMs)
      if (accepted.code !== 250) throw replyFailure(accepted, 'message')
      await channel.writeLine('QUIT').catch(() => undefined)
      return { messageId, provider: this.name }
    } finally {
      channel.close()
    }
  }

  private async expect(
    channel: SmtpChannel,
    line: string | null,
    expected: readonly number[],
    phase: 'greeting' | 'command' | 'auth' = 'command',
  ): Promise<SmtpReply> {
    if (line !== null) await channel.writeLine(line)
    const reply = await channel.read(this.timeoutMs)
    if (!expected.includes(reply.code)) throw replyFailure(reply, phase)
    return reply
  }
}

export function createSmtpMailSenderFromConfig(config: AppConfig): SmtpMailSender {
  const host = config.MAIL_SMTP_HOST
  const user = config.MAIL_SMTP_USER
  const password = config.MAIL_SMTP_PASSWORD
  const from = config.MAIL_FROM
  if (!host || !user || !password || !from || !isValidMailAddress(from)) {
    throw new MailSendError('SMTP_CONFIG_INVALID', true, 0)
  }
  return new SmtpMailSender({
    host,
    port: config.MAIL_SMTP_PORT ?? 465,
    secure: config.MAIL_SMTP_SECURE,
    user,
    password,
    from,
    fromName: config.MAIL_FROM_NAME,
  })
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
