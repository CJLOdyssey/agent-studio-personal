import { z } from 'zod'

const booleanFromEnv = z.preprocess((value) => {
  if (typeof value === 'string') {
    return ['true', '1', 'yes', 'on'].includes(value.trim().toLowerCase())
  }
  return value
}, z.boolean())

const optionalUrlFromEnv = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().url().optional(),
)

const MAIL_ADDRESS_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/

const optionalStringFromEnv = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
)

const optionalMailAddressFromEnv = z.preprocess(
  (value) => (typeof value === 'string' ? (value.trim() === '' ? undefined : value.trim()) : value),
  z.string().max(254).regex(MAIL_ADDRESS_PATTERN, 'must be a valid email address').optional(),
)

const optionalPortFromEnv = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.coerce.number().int().min(1).max(65535).optional(),
)

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    /** Maintenance worker only: least-privilege DML role for cleanup/purge jobs; never used by API requests. */
    MAINTENANCE_DATABASE_URL: z.string().min(1).optional(),
    REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
    S3_ENDPOINT: z.string().min(1, 'S3_ENDPOINT is required'),
    S3_BUCKET: z.string().min(1, 'S3_BUCKET is required'),
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_FORCE_PATH_STYLE: booleanFromEnv.default(true),
    S3_ACCESS_KEY_ID: z.string().min(1, 'S3_ACCESS_KEY_ID is required'),
    S3_SECRET_ACCESS_KEY: z.string().min(1, 'S3_SECRET_ACCESS_KEY is required'),
    VAULT_ADDR: z.string().min(1, 'VAULT_ADDR is required'),
    VAULT_TOKEN: z.string().min(1, 'VAULT_TOKEN is required'),
    KMS_KEY_ID: z.string().min(1, 'KMS_KEY_ID is required'),
    EMAIL_HMAC_KEY: z.string().min(16, 'EMAIL_HMAC_KEY must be at least 16 characters'),
    JWT_SIGNING_KEY: z.string().min(16, 'JWT_SIGNING_KEY must be at least 16 characters'),
    MAIL_PROVIDER: z.enum(['aliyun_directmail_api', 'capture']).default('aliyun_directmail_api'),
    MAIL_REGION: z.string().min(1).default('cn-hangzhou'),
    MAIL_FROM_ADDRESS: z.string().min(3, 'MAIL_FROM_ADDRESS is required'),
    MAIL_FROM_NAME: z.string().min(1).max(15).default('AgentStudio'),
    /** 真实发信冒烟收件箱；与 MAIL_FROM 同时配置后才允许发出首封邮件。 */
    MAIL_TO: optionalMailAddressFromEnv,
    /** 真实发信冒烟发件人（同时作为 SMTP 信封 MAIL FROM 地址）。 */
    MAIL_FROM: optionalMailAddressFromEnv,
    /** SMTP 直连发信参数（与 DirectMail API 通道独立）；HOST/USER/PASSWORD 需同时配置。 */
    MAIL_SMTP_HOST: optionalStringFromEnv,
    MAIL_SMTP_PORT: optionalPortFromEnv,
    MAIL_SMTP_SECURE: booleanFromEnv.default(true),
    MAIL_SMTP_USER: optionalStringFromEnv,
    MAIL_SMTP_PASSWORD: optionalStringFromEnv,
    MAIL_PROVIDER_CONFIG: z.string().min(1, 'MAIL_PROVIDER_CONFIG is required'),
    ALIYUN_ACCESS_KEY_ID: z.string().min(1, 'ALIYUN_ACCESS_KEY_ID is required'),
    ALIYUN_ACCESS_KEY_SECRET: z.string().min(1, 'ALIYUN_ACCESS_KEY_SECRET is required'),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.string().min(1).optional(),
    /** 知识库文档单文件上限，默认 500 MB；部署可调低（硬上限 524288000）。 */
    KB_DOCUMENT_MAX_BYTES: z.coerce.number().int().min(1).max(524_288_000).default(524_288_000),
    /** 单用户上传总量上限，默认 50 GB；超限返回 403 FORBIDDEN。 */
    UPLOAD_QUOTA_BYTES: z.coerce.number().int().min(1).default(53_687_091_200),
    /** 单文档解析超时（毫秒），默认 30 分钟，超时终止解析子进程并标记 INGEST_TIMEOUT。 */
    KB_PARSE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(7_200_000).default(1_800_000),
    /** 解析子进程 V8 堆内存上限（MB），默认 2048。 */
    KB_PARSE_MEMORY_MB: z.coerce.number().int().min(256).max(8192).default(2048),
    /** 单次嵌入请求的文本条数上限（1–64），默认 32。 */
    KB_EMBED_BATCH_SIZE: z.coerce.number().int().min(1).max(64).default(32),
    /** 单次嵌入请求超时（毫秒），默认 60 秒。 */
    KB_EMBED_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(60_000),
    /** 单次重排请求超时（毫秒），默认 10 秒；超时后降级为未重排结果。 */
    KB_RERANK_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(10_000),
    /** 工具执行总开关（运维故障断路器）；生产默认开启，关闭时新工具调用返回 TOOL_EXECUTION_DISABLED。 */
    TOOL_EXECUTION_ENABLED: booleanFromEnv.default(true),
    /** 工具结果送入模型前最大字节数，默认 32 KB。 */
    TOOL_RESULT_MAX_BYTES: z.coerce.number().int().min(1024).max(131_072).default(32_768),
    /** 副作用工具确认卡片有效期（秒）。 */
    TOOL_CONFIRM_TTL_SECONDS: z.coerce.number().int().min(30).max(600).default(120),
    /** 单用户工具调用滑动窗口配额（次/小时，含调试与定时任务）。 */
    TOOL_CALLS_PER_HOUR: z.coerce.number().int().min(1).max(10_000).default(120),
    /** 单用户同时执行的工具调用上限。 */
    TOOL_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(2),
    /** 独立沙箱服务内部地址（必须 HTTPS mTLS）；未配置时沙箱工具返回 SANDBOX_FAILED。 */
    TOOL_RUNNER_URL: optionalUrlFromEnv,
    /** 调用沙箱服务的 mTLS CA、客户端证书与私钥文件路径；与 TOOL_RUNNER_URL 同时配置。 */
    TOOL_RUNNER_MTLS_CA_PATH: z.string().min(1).optional(),
    TOOL_RUNNER_MTLS_CERT_PATH: z.string().min(1).optional(),
    TOOL_RUNNER_MTLS_KEY_PATH: z.string().min(1).optional(),
    /** 沙箱调用整体超时（毫秒），需大于沙箱 60 秒硬超时。 */
    TOOL_RUNNER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(65_000),
    /** 对外站点固定 HTTPS 源，用于 MCP OAuth 回调地址与授权完成后的前端跳转。 */
    APP_ORIGIN: optionalUrlFromEnv,
    /** OAuth 元数据发现失败时可选回退的 HTTPS 授权/令牌端点（需同时配置）。 */
    MCP_OAUTH_AUTHORIZE_URL: optionalUrlFromEnv,
    MCP_OAUTH_TOKEN_URL: optionalUrlFromEnv,
  })
  .superRefine((config, ctx) => {
    const runnerFields = [
      config.TOOL_RUNNER_URL,
      config.TOOL_RUNNER_MTLS_CA_PATH,
      config.TOOL_RUNNER_MTLS_CERT_PATH,
      config.TOOL_RUNNER_MTLS_KEY_PATH,
    ]
    if (runnerFields.some(Boolean) && !runnerFields.every(Boolean)) {
      ctx.addIssue({
        code: 'custom',
        path: ['TOOL_RUNNER_URL'],
        message: 'TOOL_RUNNER_URL 与 TOOL_RUNNER_MTLS_CA_PATH/CERT_PATH/KEY_PATH 必须同时配置',
      })
    }
    if (config.TOOL_RUNNER_URL && !config.TOOL_RUNNER_URL.startsWith('https://')) {
      ctx.addIssue({
        code: 'custom',
        path: ['TOOL_RUNNER_URL'],
        message: 'TOOL_RUNNER_URL 必须为 HTTPS 地址',
      })
    }
    const smtpFields = [
      ['MAIL_SMTP_HOST', config.MAIL_SMTP_HOST],
      ['MAIL_SMTP_USER', config.MAIL_SMTP_USER],
      ['MAIL_SMTP_PASSWORD', config.MAIL_SMTP_PASSWORD],
    ] as const
    const smtpPresentCount = smtpFields.filter(([, value]) => Boolean(value)).length
    if (smtpPresentCount > 0 && smtpPresentCount < smtpFields.length) {
      for (const [key, value] of smtpFields) {
        if (!value) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'MAIL_SMTP_HOST/USER/PASSWORD 必须同时配置',
          })
        }
      }
    }
  })

export type AppConfig = z.infer<typeof envSchema>

export class ConfigError extends Error {
  readonly fields: string[]

  constructor(fields: string[]) {
    super(`Invalid environment configuration: ${fields.join('; ')}`)
    this.name = 'ConfigError'
    this.fields = fields
  }
}

/**
 * Validates environment variables and fails fast without echoing values.
 * Issue paths/messages only; secret values never appear in the error.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => {
      const key = issue.path.join('.') || '(root)'
      return `${key}: ${issue.message}`
    })
    throw new ConfigError(fields)
  }
  return parsed.data
}
