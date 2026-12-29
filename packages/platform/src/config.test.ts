import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from './config.js'

const baseEnv = {
  NODE_ENV: 'test',
  PORT: '8080',
  LOG_LEVEL: 'silent',
  DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/db',
  REDIS_URL: 'redis://127.0.0.1:6379',
  S3_ENDPOINT: 'http://127.0.0.1:9000',
  S3_BUCKET: 'bucket',
  S3_REGION: 'us-east-1',
  S3_FORCE_PATH_STYLE: 'true',
  S3_ACCESS_KEY_ID: 'key-id',
  S3_SECRET_ACCESS_KEY: 'super-secret-value',
  VAULT_ADDR: 'http://127.0.0.1:8200',
  VAULT_TOKEN: 'vault-token-value',
  KMS_KEY_ID: 'agent-studio-local',
  EMAIL_HMAC_KEY: 'email-hmac-key-for-tests-123456',
  JWT_SIGNING_KEY: 'jwt-signing-key-for-tests-123456',
  MAIL_PROVIDER: 'aliyun_directmail_api',
  MAIL_REGION: 'cn-hangzhou',
  MAIL_FROM_ADDRESS: 'noreply@mail.odopen.top',
  MAIL_FROM_NAME: 'AgentStudio',
  MAIL_PROVIDER_CONFIG: 'aliyun_directmail_api:cn-hangzhou:api:noreply@mail.odopen.top',
  ALIYUN_ACCESS_KEY_ID: 'test-access-key-id',
  ALIYUN_ACCESS_KEY_SECRET: 'test-access-key-secret',
}

describe('loadConfig', () => {
  it('parses valid environment and applies defaults', () => {
    const cfg = loadConfig({ ...baseEnv, PORT: undefined, NODE_ENV: undefined })
    expect(cfg.PORT).toBe(8080)
    expect(cfg.NODE_ENV).toBe('development')
    expect(cfg.S3_FORCE_PATH_STYLE).toBe(true)
    expect(cfg.KB_DOCUMENT_MAX_BYTES).toBe(524_288_000)
    expect(cfg.UPLOAD_QUOTA_BYTES).toBe(53_687_091_200)
    expect(cfg.KB_PARSE_TIMEOUT_MS).toBe(1_800_000)
    expect(cfg.KB_PARSE_MEMORY_MB).toBe(2048)
    expect(cfg.KB_EMBED_BATCH_SIZE).toBe(32)
    expect(cfg.KB_EMBED_TIMEOUT_MS).toBe(60_000)
  })

  it('fails fast without echoing secret values', () => {
    try {
      loadConfig({ ...baseEnv, S3_SECRET_ACCESS_KEY: '', VAULT_TOKEN: '' })
      throw new Error('expected ConfigError')
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError)
      const message = (err as ConfigError).message
      expect(message).toContain('S3_SECRET_ACCESS_KEY')
      expect(message).toContain('VAULT_TOKEN')
      expect(message).not.toContain('super-secret-value')
      expect(message).not.toContain('vault-token-value')
    }
  })
})

describe('mail delivery configuration', () => {
  it('accepts valid MAIL_TO / MAIL_FROM and a complete SMTP group', () => {
    const cfg = loadConfig({
      ...baseEnv,
      MAIL_TO: 'inbox@example.com',
      MAIL_FROM: ' noreply@example.com ',
      MAIL_SMTP_HOST: 'smtp.example.com',
      MAIL_SMTP_PORT: '465',
      MAIL_SMTP_SECURE: 'true',
      MAIL_SMTP_USER: 'smtp-user',
      MAIL_SMTP_PASSWORD: 'smtp-password-value',
    })
    expect(cfg.MAIL_TO).toBe('inbox@example.com')
    expect(cfg.MAIL_FROM).toBe('noreply@example.com')
    expect(cfg.MAIL_SMTP_PORT).toBe(465)
    expect(cfg.MAIL_SMTP_SECURE).toBe(true)
    expect(cfg.MAIL_SMTP_PASSWORD).toBe('smtp-password-value')
  })

  it('leaves mail delivery optional when unset and defaults SMTP_SECURE to true', () => {
    const cfg = loadConfig({ ...baseEnv, MAIL_TO: '', MAIL_FROM: '' })
    expect(cfg.MAIL_TO).toBeUndefined()
    expect(cfg.MAIL_FROM).toBeUndefined()
    expect(cfg.MAIL_SMTP_HOST).toBeUndefined()
    expect(cfg.MAIL_SMTP_PORT).toBeUndefined()
    expect(cfg.MAIL_SMTP_SECURE).toBe(true)
  })

  it('rejects malformed MAIL_TO / MAIL_FROM without echoing values', () => {
    try {
      loadConfig({ ...baseEnv, MAIL_TO: 'not-an-email', MAIL_FROM: 'a@b' })
      throw new Error('expected ConfigError')
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError)
      const message = (err as ConfigError).message
      expect(message).toContain('MAIL_TO')
      expect(message).toContain('MAIL_FROM')
      expect(message).not.toContain('not-an-email')
    }
  })

  it('requires MAIL_SMTP_HOST/USER/PASSWORD together', () => {
    try {
      loadConfig({ ...baseEnv, MAIL_SMTP_HOST: 'smtp.example.com', MAIL_SMTP_USER: 'u' })
      throw new Error('expected ConfigError')
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError)
      const message = (err as ConfigError).message
      expect(message).toContain('MAIL_SMTP_PASSWORD')
      expect(message).not.toContain('smtp.example.com')
    }
  })
})
