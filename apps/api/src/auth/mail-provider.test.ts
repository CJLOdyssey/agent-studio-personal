import { createServer, type AddressInfo, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppConfig } from '@agentstudio/platform'
import { buildMailMessage, isValidMailAddress } from './email.js'
import {
  createSmtpMailSenderFromConfig,
  MailSendError,
  SmtpMailSender,
  type SmtpDeliveryOptions,
} from './mail-provider.js'

interface FakeSmtpScript {
  /** null 表示连接后不发送 greeting（构造超时）。 */
  greeting?: string | null
  hangAt?: 'greeting' | 'data'
  /** AUTH LOGIN 三步响应；默认 334 / 334 / 235 成功。 */
  authReplies?: string[]
  /** 每次连接依次使用的 RCPT TO 响应；超出后沿用最后一个。 */
  rcptReplies?: string[]
  dataReply?: string
}

interface FakeSmtp {
  port: number
  connections: number
  commands: string[]
  messages: string[]
  close: () => Promise<void>
}

function startFakeSmtp(script: FakeSmtpScript = {}): Promise<FakeSmtp> {
  return new Promise((resolve) => {
    const commands: string[] = []
    const messages: string[] = []
    const sockets = new Set<Socket>()
    let connections = 0
    const server = createServer((socket) => {
      sockets.add(socket)
      const connectionIndex = connections
      connections += 1
      socket.setEncoding('utf8')
      socket.on('close', () => sockets.delete(socket))
      socket.on('error', () => undefined)

      const send = (line: string): void => {
        socket.write(`${line}\r\n`)
      }
      let buffer = ''
      let inData = false
      let dataLines: string[] = []
      let authStage = 0

      if (script.hangAt !== 'greeting' && script.greeting !== null) {
        send(script.greeting ?? '220 fake.smtp ESMTP')
      }
      const rcptReply = (): string => {
        const replies = script.rcptReplies ?? ['250 OK']
        return replies[Math.min(connectionIndex, replies.length - 1)] ?? '250 OK'
      }
      const authReply = (stage: number): string => {
        const defaults = [
          '334 VXNlcm5hbWU6',
          '334 UGFzc3dvcmQ6',
          '235 2.7.0 Authentication successful',
        ]
        return script.authReplies?.[stage] ?? defaults[stage] ?? '235 OK'
      }

      socket.on('data', (chunk: string) => {
        buffer += chunk
        let index = buffer.indexOf('\n')
        while (index !== -1) {
          let line = buffer.slice(0, index)
          buffer = buffer.slice(index + 1)
          if (line.endsWith('\r')) line = line.slice(0, -1)
          if (inData) {
            if (line === '.') {
              inData = false
              messages.push(dataLines.join('\r\n'))
              dataLines = []
              send(script.dataReply ?? '250 OK queued')
            } else {
              dataLines.push(line.startsWith('.') ? line.slice(1) : line)
            }
            index = buffer.indexOf('\n')
            continue
          }
          if (authStage > 0) {
            send(authReply(authStage))
            authStage += 1
            if (authStage > 2) authStage = 0
            index = buffer.indexOf('\n')
            continue
          }
          commands.push(line)
          if (line.startsWith('EHLO ')) {
            socket.write('250-fake.smtp\r\n250-AUTH LOGIN\r\n250 OK\r\n')
          } else if (line === 'AUTH LOGIN') {
            const reply = authReply(0)
            send(reply)
            authStage = reply.startsWith('334') ? 1 : 0
          } else if (line.startsWith('MAIL FROM:')) {
            send('250 OK')
          } else if (line.startsWith('RCPT TO:')) {
            send(rcptReply())
          } else if (line === 'DATA') {
            if (script.hangAt === 'data') {
              // 故意不回复 354，让客户端读超时。
            } else {
              send('354 End data with <CR><LF>.<CR><LF>')
              inData = true
            }
          } else if (line === 'QUIT') {
            send('221 Bye')
            socket.end()
          } else {
            send('502 Command not implemented')
          }
          index = buffer.indexOf('\n')
        }
      })
    })
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      resolve({
        port,
        get connections() {
          return connections
        },
        commands,
        messages,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy()
            server.close(() => done())
          }),
      })
    })
  })
}

const activeServers: FakeSmtp[] = []

afterEach(async () => {
  await Promise.all(activeServers.splice(0).map((server) => server.close()))
})

function senderFor(port: number, overrides: Partial<SmtpDeliveryOptions> = {}): SmtpMailSender {
  return new SmtpMailSender({
    host: '127.0.0.1',
    port,
    secure: false,
    user: 'smoke@example.test',
    password: 'smtp-secret-password',
    from: 'noreply@example.test',
    fromName: 'AgentStudio',
    timeoutMs: 500,
    maxAttempts: 2,
    retryDelaysMs: [1, 1],
    ...overrides,
  })
}

const sampleMail = {
  to: 'inbox@example.test',
  subject: 'AgentStudio 首封邮件冒烟',
  text: '纯文本正文：发信通道验证',
  html: '<p>HTML 正文：发信通道验证</p>',
}

function decodeBase64Part(raw: string, contentType: string): string {
  const header = `Content-Type: ${contentType}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n`
  const start = raw.indexOf(header)
  expect(start).toBeGreaterThanOrEqual(0)
  const rest = raw.slice(start + header.length)
  const end = rest.indexOf('\r\n--=')
  expect(end).toBeGreaterThan(0)
  return Buffer.from(rest.slice(0, end).replace(/\r\n/g, ''), 'base64').toString('utf8')
}

describe('SmtpMailSender', () => {
  it('sends one UTF-8 multipart mail successfully', async () => {
    const server = await startFakeSmtp()
    activeServers.push(server)
    const result = await senderFor(server.port).send(sampleMail)

    expect(result.provider).toBe('smtp')
    expect(result.messageId).toMatch(/^[0-9a-f-]{36}$/)
    expect(server.connections).toBe(1)
    expect(server.messages).toHaveLength(1)
    expect(server.commands).toContain('MAIL FROM:<noreply@example.test>')
    expect(server.commands).toContain('RCPT TO:<inbox@example.test>')

    const raw = server.messages[0] ?? ''
    expect(raw).toContain('From: AgentStudio <noreply@example.test>')
    expect(raw).toContain('To: inbox@example.test')
    expect(raw).toContain('Subject: =?UTF-8?B?')
    expect(decodeBase64Part(raw, 'text/plain')).toContain('纯文本正文：发信通道验证')
    expect(decodeBase64Part(raw, 'text/html')).toContain('HTML 正文：发信通道验证')
  })

  it('does not retry a permanent 5xx rejection and sanitizes the error', async () => {
    const server = await startFakeSmtp({ rcptReplies: ['550 5.1.1 Mailbox unavailable'] })
    activeServers.push(server)
    const failure = (await senderFor(server.port)
      .send(sampleMail)
      .catch((err: unknown) => err)) as MailSendError

    expect(failure).toBeInstanceOf(MailSendError)
    expect(failure.code).toBe('SMTP_REJECTED')
    expect(failure.permanent).toBe(true)
    expect(failure.attempts).toBe(1)
    expect(failure.smtpCode).toBe(550)
    expect(server.connections).toBe(1)
    expect(server.messages).toHaveLength(0)
    expect(failure.message).not.toContain('smtp-secret-password')
    expect(failure.message).not.toContain('smoke@example.test')
    expect(failure.message).not.toContain('Mailbox unavailable')
  })

  it('retries a hanging server until attempts are exhausted, then reports a timeout', async () => {
    const server = await startFakeSmtp({ hangAt: 'greeting' })
    activeServers.push(server)
    const failure = (await senderFor(server.port, { timeoutMs: 60 })
      .send(sampleMail)
      .catch((err: unknown) => err)) as MailSendError

    expect(failure).toBeInstanceOf(MailSendError)
    expect(failure.code).toBe('SMTP_TIMEOUT')
    expect(failure.permanent).toBe(false)
    expect(failure.attempts).toBe(2)
    expect(failure.smtpCode).toBeUndefined()
    expect(server.connections).toBe(2)
    expect(server.messages).toHaveLength(0)
    expect(failure.message).not.toContain('smtp-secret-password')
  })

  it('times out while waiting for DATA acceptance', async () => {
    const server = await startFakeSmtp({ hangAt: 'data' })
    activeServers.push(server)
    const failure = (await senderFor(server.port, { timeoutMs: 60, maxAttempts: 1 })
      .send(sampleMail)
      .catch((err: unknown) => err)) as MailSendError

    expect(failure).toBeInstanceOf(MailSendError)
    expect(failure.code).toBe('SMTP_TIMEOUT')
    expect(failure.attempts).toBe(1)
  })

  it('fails fast on 535 authentication failure without leaking credentials', async () => {
    const server = await startFakeSmtp({
      authReplies: [
        '334 VXNlcm5hbWU6',
        '334 UGFzc3dvcmQ6',
        '535 5.7.1 Authentication failed for smoke@example.test',
      ],
    })
    activeServers.push(server)
    const failure = (await senderFor(server.port)
      .send(sampleMail)
      .catch((err: unknown) => err)) as MailSendError

    expect(failure).toBeInstanceOf(MailSendError)
    expect(failure.code).toBe('SMTP_AUTH_FAILED')
    expect(failure.permanent).toBe(true)
    expect(failure.attempts).toBe(1)
    expect(failure.smtpCode).toBe(535)
    expect(server.connections).toBe(1)
    expect(server.messages).toHaveLength(0)
    expect(failure.message).not.toContain('smtp-secret-password')
    expect(failure.message).not.toContain('smoke@example.test')
    expect(failure.message).not.toContain('Authentication failed')
  })

  it('retries a temporary 4xx rejection and succeeds on the next attempt', async () => {
    const server = await startFakeSmtp({ rcptReplies: ['451 4.3.0 Try again later', '250 OK'] })
    activeServers.push(server)
    const result = await senderFor(server.port).send(sampleMail)

    expect(result.provider).toBe('smtp')
    expect(server.connections).toBe(2)
    expect(server.messages).toHaveLength(1)
  })

  it('rejects invalid recipient addresses before connecting', async () => {
    const server = await startFakeSmtp()
    activeServers.push(server)
    const failure = (await senderFor(server.port)
      .send({ ...sampleMail, to: 'bad\r\nBcc: other@example.test' })
      .catch((err: unknown) => err)) as MailSendError
    expect(failure).toBeInstanceOf(MailSendError)
    expect(failure.code).toBe('SMTP_CONFIG_INVALID')
    expect(server.connections).toBe(0)
  })
})

describe('mail configuration and message helpers', () => {
  const validConfig = {
    MAIL_SMTP_HOST: 'smtp.example.test',
    MAIL_SMTP_PORT: 465,
    MAIL_SMTP_SECURE: true,
    MAIL_SMTP_USER: 'smoke@example.test',
    MAIL_SMTP_PASSWORD: 'super-secret-password',
    MAIL_FROM: 'noreply@example.test',
    MAIL_FROM_NAME: 'AgentStudio',
  } as unknown as AppConfig

  it('builds a sender from complete SMTP configuration', () => {
    expect(createSmtpMailSenderFromConfig(validConfig).name).toBe('smtp')
  })

  it('refuses incomplete SMTP configuration without echoing credentials', () => {
    const incomplete = { ...validConfig, MAIL_FROM: undefined } as unknown as AppConfig
    try {
      createSmtpMailSenderFromConfig(incomplete)
      throw new Error('expected MailSendError')
    } catch (err) {
      expect(err).toBeInstanceOf(MailSendError)
      expect((err as MailSendError).code).toBe('SMTP_CONFIG_INVALID')
      expect((err as Error).message).not.toContain('super-secret-password')
    }
  })

  it('validates addresses and rejects header line breaks', () => {
    expect(isValidMailAddress('inbox@example.test')).toBe(true)
    expect(isValidMailAddress('inbox@example.test\r\nBcc: other@example.test')).toBe(false)
    expect(isValidMailAddress('inbox@example.test>')).toBe(false)
    expect(isValidMailAddress('not-an-email')).toBe(false)
    expect(() =>
      buildMailMessage({
        from: 'noreply@example.test',
        to: 'inbox@example.test',
        subject: 'hello\r\nBcc: other@example.test',
        text: 'text',
        html: '<p>html</p>',
        messageId: 'fixed-id',
        date: new Date('2026-12-29T00:00:00Z'),
      }),
    ).toThrowError(/line break/)
  })
})
