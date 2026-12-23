import { z } from 'zod'

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TOOL_RUNNER_HOST: z.string().min(1).default('127.0.0.1'),
  TOOL_RUNNER_PORT: z.coerce.number().int().min(1).max(65_535).default(9443),
  TOOL_RUNNER_MTLS_CA_PATH: z.string().min(1),
  TOOL_RUNNER_MTLS_CERT_PATH: z.string().min(1),
  TOOL_RUNNER_MTLS_KEY_PATH: z.string().min(1),
  TOOL_RUNNER_CLIENT_CN: z.string().min(1).default('agentstudio-api'),
  TOOL_RUNNER_RUNSC_BIN: z.string().min(1).default('/usr/local/bin/runsc'),
  TOOL_RUNNER_ROOTFS: z.string().min(1).default('/var/lib/agentstudio/tool-runner/rootfs'),
  TOOL_RUNNER_STATE_DIR: z.string().min(1).default('/var/lib/agentstudio/tool-runner/state'),
  TOOL_RUNNER_BUNDLES_DIR: z.string().min(1).default('/var/lib/agentstudio/tool-runner/bundles'),
  TOOL_RUNNER_PLATFORM: z.enum(['systrap', 'ptrace', 'kvm']).default('systrap'),
  TOOL_RUNNER_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  TOOL_RUNNER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(60_000),
  TOOL_RUNNER_MEMORY_MB: z.coerce.number().int().min(64).max(4096).default(512),
  TOOL_RUNNER_CPU_MILLI: z.coerce.number().int().min(100).max(4000).default(1000),
  TOOL_RUNNER_PIDS_LIMIT: z.coerce.number().int().min(16).max(512).default(64),
  TOOL_RUNNER_WORKSPACE_MB: z.coerce.number().int().min(8).max(256).default(64),
  TOOL_RUNNER_MAX_OUTPUT_BYTES: z.coerce.number().int().min(1024).max(32_768).default(32_768),
})

export type ToolRunnerConfig = z.infer<typeof envSchema>

export function loadToolRunnerConfig(env: Record<string, string | undefined> = process.env) {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || 'env'))]
    throw new Error(`Invalid tool-runner configuration: ${keys.join(', ')}`)
  }
  return parsed.data
}

export function sandboxLimitsFromConfig(config: ToolRunnerConfig) {
  return {
    timeoutMs: config.TOOL_RUNNER_TIMEOUT_MS,
    memoryLimitBytes: config.TOOL_RUNNER_MEMORY_MB * 1024 * 1024,
    cpuQuotaMicros: Math.round(config.TOOL_RUNNER_CPU_MILLI * 100),
    cpuPeriodMicros: 100_000,
    pidsLimit: config.TOOL_RUNNER_PIDS_LIMIT,
    workspaceBytes: config.TOOL_RUNNER_WORKSPACE_MB * 1024 * 1024,
    maxOutputBytes: config.TOOL_RUNNER_MAX_OUTPUT_BYTES,
  }
}

export type SandboxLimits = ReturnType<typeof sandboxLimitsFromConfig>
