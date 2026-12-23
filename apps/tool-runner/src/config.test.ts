import { describe, expect, it } from 'vitest'
import { loadToolRunnerConfig, sandboxLimitsFromConfig } from './config.js'

const REQUIRED = {
  TOOL_RUNNER_MTLS_CA_PATH: '/etc/agentstudio/tool-runner/ca.pem',
  TOOL_RUNNER_MTLS_CERT_PATH: '/etc/agentstudio/tool-runner/server-cert.pem',
  TOOL_RUNNER_MTLS_KEY_PATH: '/etc/agentstudio/tool-runner/server-key.pem',
}

describe('tool-runner config', () => {
  it('uses conservative sandbox defaults and maps 1000 milli-CPU to one vCPU', () => {
    const config = loadToolRunnerConfig(REQUIRED)
    expect(config.TOOL_RUNNER_HOST).toBe('127.0.0.1')
    expect(config.TOOL_RUNNER_PORT).toBe(9443)
    expect(config.TOOL_RUNNER_PLATFORM).toBe('systrap')
    expect(config.TOOL_RUNNER_MAX_CONCURRENCY).toBe(2)
    expect(config.TOOL_RUNNER_TIMEOUT_MS).toBe(60_000)
    expect(config.TOOL_RUNNER_MEMORY_MB).toBe(512)
    expect(config.TOOL_RUNNER_WORKSPACE_MB).toBe(64)
    expect(config.TOOL_RUNNER_PIDS_LIMIT).toBe(64)
    expect(config.TOOL_RUNNER_MAX_OUTPUT_BYTES).toBe(32_768)
    const limits = sandboxLimitsFromConfig(config)
    expect(limits.cpuQuotaMicros).toBe(100_000)
    expect(limits.cpuPeriodMicros).toBe(100_000)
    expect(limits.memoryLimitBytes).toBe(512 * 1024 * 1024)
    expect(limits.workspaceBytes).toBe(64 * 1024 * 1024)
  })

  it('rejects missing mTLS material without echoing secret values', () => {
    const secret = 'super-secret-value'
    try {
      loadToolRunnerConfig({ TOOL_RUNNER_MTLS_KEY_PATH: secret, TOOL_RUNNER_PORT: '0' })
      throw new Error('expected config validation to fail')
    } catch (error) {
      const message = (error as Error).message
      expect(message).toContain('TOOL_RUNNER_MTLS_CA_PATH')
      expect(message).toContain('TOOL_RUNNER_PORT')
      expect(message).not.toContain(secret)
    }
  })
})
