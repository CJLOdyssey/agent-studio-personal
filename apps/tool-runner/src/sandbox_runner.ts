import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ToolRunnerHealth, SandboxRunRequest, SandboxRunResult } from '@agentstudio/contracts'
import type { Logger } from 'pino'
import type { SandboxLimits } from './config.js'
import { SandboxMetrics, type SandboxRunStatus } from './metrics.js'
import { buildSandboxOciSpec } from './oci_spec.js'
import { BoundedByteBuffer } from './output_buffer.js'

export class SandboxBusyError extends Error {
  constructor() {
    super('sandbox concurrency limit reached')
    this.name = 'SandboxBusyError'
  }
}

export class SandboxInfrastructureError extends Error {
  constructor(message = 'sandbox runtime failed') {
    super(message)
    this.name = 'SandboxInfrastructureError'
  }
}

export type SpawnImpl = (
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; stdio: 'pipe' | 'ignore' },
) => ChildProcess

export interface SandboxRunner {
  run(request: SandboxRunRequest): Promise<SandboxRunResult>
  checkRuntime(): Promise<ToolRunnerHealth['checks']>
}

export interface RunscSandboxRunnerOptions {
  runscBin: string
  rootfsPath: string
  stateDir: string
  bundlesDir: string
  platform: 'systrap' | 'ptrace' | 'kvm'
  limits: SandboxLimits
  maxConcurrency: number
  metrics: SandboxMetrics
  logger: Logger
  spawnImpl?: SpawnImpl
  now?: () => number
}

const RUNSC_ENV: NodeJS.ProcessEnv = {
  PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  HOME: '/root',
}

function isRunscStartupFailure(exitCode: number, stdoutBytes: number, stderr: string): boolean {
  if (exitCode !== 128 || stdoutBytes > 0) return false
  return /^(running container:|cannot create sandbox|creating container:|creating new sandbox:)/m.test(
    stderr,
  )
}

export class RunscSandboxRunner implements SandboxRunner {
  private readonly spawnImpl: SpawnImpl
  private readonly now: () => number
  private active = 0

  constructor(private readonly options: RunscSandboxRunnerOptions) {
    this.spawnImpl =
      options.spawnImpl ??
      ((command, args, spawnOptions) =>
        spawn(command, [...args], spawnOptions as SpawnOptions) as ChildProcess)
    this.now = options.now ?? (() => performance.now())
  }

  async run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    if (this.active >= this.options.maxConcurrency) {
      throw new SandboxBusyError()
    }
    this.active += 1
    this.options.metrics.beginRun()
    const startedAt = this.now()
    let status: SandboxRunStatus = 'error'
    let exitCode: number | null = null
    let timedOut = false
    let stdoutBytes = 0
    let stderrBytes = 0
    let truncated = false
    this.options.logger.info(
      {
        event: 'sandbox.run.started',
        task_id: request.task_id,
        language: request.language,
        code_bytes: Buffer.byteLength(request.code, 'utf8'),
      },
      'sandbox run started',
    )
    try {
      const run = await this.runOnce(request)
      exitCode = run.exit_code
      timedOut = run.timed_out
      stdoutBytes = Buffer.byteLength(run.result.stdout, 'utf8')
      stderrBytes = Buffer.byteLength(run.result.stderr, 'utf8')
      truncated = run.truncated
      status = run.timed_out ? 'timeout' : run.exit_code === 0 ? 'succeeded' : 'failed'
      return run.result
    } catch (error) {
      status = 'error'
      throw error
    } finally {
      const durationMs = Math.max(0, this.now() - startedAt)
      this.active -= 1
      this.options.metrics.endRun()
      this.options.metrics.recordRun(request.language, status, durationMs)
      this.options.logger.info(
        {
          event: 'sandbox.run.completed',
          task_id: request.task_id,
          language: request.language,
          status,
          duration_ms: Math.round(durationMs),
          exit_code: exitCode,
          timed_out: timedOut,
          stdout_bytes: stdoutBytes,
          stderr_bytes: stderrBytes,
          truncated,
        },
        'sandbox run completed',
      )
    }
  }

  private async runOnce(request: SandboxRunRequest): Promise<{
    result: SandboxRunResult
    exit_code: number
    timed_out: boolean
    truncated: boolean
  }> {
    const containerId = `sbx-${randomUUID()}`
    const bundleDir = path.join(this.options.bundlesDir, containerId)
    const spec = buildSandboxOciSpec({
      rootfsPath: this.options.rootfsPath,
      language: request.language,
      limits: this.options.limits,
    })
    await mkdir(bundleDir, { recursive: true, mode: 0o700 })
    await writeFile(path.join(bundleDir, 'config.json'), JSON.stringify(spec), { mode: 0o600 })
    let timedOut = false
    try {
      const args = [
        `--root=${this.options.stateDir}`,
        '--network=none',
        `--platform=${this.options.platform}`,
        '--host-uds=none',
        '--host-fifo=none',
        'run',
        containerId,
      ]
      const child = this.spawnImpl(this.options.runscBin, args, {
        cwd: bundleDir,
        env: RUNSC_ENV,
        stdio: 'pipe',
      })
      const stdout = new BoundedByteBuffer(this.options.limits.maxOutputBytes)
      const stderr = new BoundedByteBuffer(this.options.limits.maxOutputBytes)
      child.stdout?.on('data', (chunk: Buffer | string) => stdout.append(chunk))
      child.stderr?.on('data', (chunk: Buffer | string) => stderr.append(chunk))
      child.stdin?.on('error', () => undefined)
      let spawnError: Error | null = null
      let settled = false
      let timer: NodeJS.Timeout | undefined
      let fallbackTimer: NodeJS.Timeout | undefined
      const outcome = await new Promise<{
        code: number | null
        signal: NodeJS.Signals | null
      }>((resolve) => {
        const finish = (code: number | null, signal: NodeJS.Signals | null) => {
          if (settled) return
          settled = true
          if (timer) clearTimeout(timer)
          if (fallbackTimer) clearTimeout(fallbackTimer)
          resolve({ code, signal })
        }
        child.on('error', (error) => {
          spawnError = error
          finish(null, null)
        })
        child.on('close', (code, signal) => finish(code, signal))
        timer = setTimeout(() => {
          timedOut = true
          child.kill('SIGKILL')
          fallbackTimer = setTimeout(() => finish(null, 'SIGKILL'), 5000)
        }, this.options.limits.timeoutMs)
        try {
          child.stdin?.end(request.code)
        } catch {
          spawnError = new Error('sandbox stdin closed')
          child.kill('SIGKILL')
        }
      })
      if (spawnError) throw new SandboxInfrastructureError('sandbox runtime did not start')
      const stdoutText = stdout.text()
      const stderrText = stderr.text()
      if (timedOut) {
        return {
          result: { exit_code: 124, stdout: stdoutText, stderr: stderrText, timed_out: true },
          exit_code: 124,
          timed_out: true,
          truncated: stdout.truncated || stderr.truncated,
        }
      }
      if (outcome.code === null)
        throw new SandboxInfrastructureError('sandbox ended without exit code')
      if (isRunscStartupFailure(outcome.code, stdout.totalBytes, stderrText)) {
        throw new SandboxInfrastructureError('sandbox runtime reported a startup failure')
      }
      return {
        result: {
          exit_code: outcome.code,
          stdout: stdoutText,
          stderr: stderrText,
          timed_out: false,
        },
        exit_code: outcome.code,
        timed_out: false,
        truncated: stdout.truncated || stderr.truncated,
      }
    } finally {
      await this.cleanupContainer(containerId, timedOut)
      await rm(bundleDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  async checkRuntime(): Promise<ToolRunnerHealth['checks']> {
    const rootfs = await access(this.options.rootfsPath)
      .then(() => true)
      .catch(() => false)
    const runsc = await this.probeRunsc()
    return { runsc, rootfs }
  }

  private async probeRunsc(): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false
      let timer: NodeJS.Timeout | undefined
      const finish = (value: boolean) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolve(value)
      }
      let child: ChildProcess
      try {
        child = this.spawnImpl(this.options.runscBin, ['--version'], {
          env: RUNSC_ENV,
          stdio: 'pipe',
        })
      } catch {
        resolve(false)
        return
      }
      child.on('error', () => finish(false))
      child.on('close', (code) => finish(code === 0))
      timer = setTimeout(() => {
        child.kill('SIGKILL')
        finish(false)
      }, 3000)
    })
  }

  private async cleanupContainer(containerId: string, timedOut: boolean): Promise<void> {
    if (timedOut) {
      await this.runControl(['--root=' + this.options.stateDir, 'kill', containerId, 'KILL'])
    }
    await this.runControl(['--root=' + this.options.stateDir, 'delete', '-force', containerId])
  }

  private runControl(args: string[]): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false
      let child: ChildProcess
      const finish = () => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        resolve()
      }
      try {
        child = this.spawnImpl(this.options.runscBin, args, {
          env: RUNSC_ENV,
          stdio: 'ignore',
        })
      } catch {
        resolve()
        return
      }
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        finish()
      }, 3000)
      child.on('error', () => finish())
      child.on('close', () => finish())
    })
  }
}
