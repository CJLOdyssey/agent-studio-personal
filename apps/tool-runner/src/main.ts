import pino from 'pino'
import { loadToolRunnerConfig, sandboxLimitsFromConfig } from './config.js'
import { SandboxMetrics } from './metrics.js'
import { RunscSandboxRunner } from './sandbox_runner.js'
import { createToolRunnerServer } from './server.js'

async function main() {
  const config = loadToolRunnerConfig()
  const logger = pino({
    level: config.LOG_LEVEL,
    base: { service: 'agentstudio-tool-runner' },
  })
  const metrics = new SandboxMetrics()
  const runner = new RunscSandboxRunner({
    runscBin: config.TOOL_RUNNER_RUNSC_BIN,
    rootfsPath: config.TOOL_RUNNER_ROOTFS,
    stateDir: config.TOOL_RUNNER_STATE_DIR,
    bundlesDir: config.TOOL_RUNNER_BUNDLES_DIR,
    platform: config.TOOL_RUNNER_PLATFORM,
    limits: sandboxLimitsFromConfig(config),
    maxConcurrency: config.TOOL_RUNNER_MAX_CONCURRENCY,
    metrics,
    logger,
  })
  const server = createToolRunnerServer({
    host: config.TOOL_RUNNER_HOST,
    port: config.TOOL_RUNNER_PORT,
    caPath: config.TOOL_RUNNER_MTLS_CA_PATH,
    certPath: config.TOOL_RUNNER_MTLS_CERT_PATH,
    keyPath: config.TOOL_RUNNER_MTLS_KEY_PATH,
    clientCn: config.TOOL_RUNNER_CLIENT_CN,
    runner,
    metrics,
    logger,
  })
  server.on('error', (error) => {
    logger.fatal({ err: error }, 'tool runner server error')
    process.exitCode = 1
  })
  server.listen(config.TOOL_RUNNER_PORT, config.TOOL_RUNNER_HOST, () => {
    logger.info(
      {
        event: 'tool_runner.listening',
        host: config.TOOL_RUNNER_HOST,
        port: config.TOOL_RUNNER_PORT,
        platform: config.TOOL_RUNNER_PLATFORM,
        max_concurrency: config.TOOL_RUNNER_MAX_CONCURRENCY,
        timeout_ms: config.TOOL_RUNNER_TIMEOUT_MS,
      },
      'tool runner listening',
    )
  })
  const shutdown = (signal: string) => {
    logger.info({ event: 'tool_runner.shutdown', signal }, 'tool runner shutting down')
    const force = setTimeout(() => process.exit(0), 10_000)
    force.unref()
    server.close(() => process.exit(0))
  }
  process.once('SIGINT', () => shutdown('SIGINT'))
  process.once('SIGTERM', () => shutdown('SIGTERM'))
}

main().catch((error: unknown) => {
  process.stderr.write(
    `tool-runner failed to start: ${error instanceof Error ? error.message : 'unknown error'}\n`,
  )
  process.exit(1)
})
