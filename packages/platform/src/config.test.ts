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
