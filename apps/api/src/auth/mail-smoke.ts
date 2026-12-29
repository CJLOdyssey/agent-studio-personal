import { loadConfig } from '@agentstudio/platform'
import { maskEmail } from './email.js'
import { createSmtpMailSenderFromConfig, MailSendError } from './mail-provider.js'

function missingMailConfig(config: ReturnType<typeof loadConfig>): string[] {
  const missing: string[] = []
  if (!config.MAIL_SMTP_HOST) missing.push('MAIL_SMTP_HOST')
  if (!config.MAIL_SMTP_USER) missing.push('MAIL_SMTP_USER')
  if (!config.MAIL_SMTP_PASSWORD) missing.push('MAIL_SMTP_PASSWORD')
  if (!config.MAIL_FROM) missing.push('MAIL_FROM')
  if (!config.MAIL_TO) missing.push('MAIL_TO')
  return missing
}

/**
 * 首封邮件真实发信冒烟：只发送一封测试邮件，成功后即止。
 * 缺少 MAIL_SMTP_* / MAIL_FROM / MAIL_TO 时直接退出，不尝试任何投递。
 */
async function main(): Promise<void> {
  const config = loadConfig()
  const missing = missingMailConfig(config)
  const to = config.MAIL_TO
  const from = config.MAIL_FROM
  if (missing.length > 0 || !to || !from) {
    console.log(JSON.stringify({ ok: false, ready: false, missing }))
    process.exitCode = 2
    return
  }
  const sender = createSmtpMailSenderFromConfig(config)
  const sentAt = new Date().toISOString()
  const result = await sender.send({
    to,
    subject: 'AgentStudio 首封邮件冒烟',
    text: `这是 AgentStudio 的首封测试邮件，用于确认发信通道可用。\n发送时间：${sentAt}\n若你未预期收到本邮件，可忽略。`,
    html: `<p>这是 AgentStudio 的首封测试邮件，用于确认发信通道可用。</p><p>发送时间：${sentAt}</p><p>若你未预期收到本邮件，可忽略。</p>`,
  })
  console.log(
    JSON.stringify({
      ok: true,
      provider: result.provider,
      message_id: result.messageId,
      to_masked: maskEmail(to),
      from_masked: maskEmail(from),
      sent_at: sentAt,
    }),
  )
}

main().catch((err: unknown) => {
  const payload =
    err instanceof MailSendError
      ? {
          ok: false,
          error: err.code,
          permanent: err.permanent,
          attempts: err.attempts,
          smtp_code: err.smtpCode ?? null,
        }
      : { ok: false, error: 'UNEXPECTED_ERROR' }
  console.error(JSON.stringify(payload))
  process.exit(1)
})
