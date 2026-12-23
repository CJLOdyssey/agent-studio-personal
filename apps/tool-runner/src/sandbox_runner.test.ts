import { EventEmitter } from 'node:events'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import type { SandboxRunRequest } from '@agentstudio/contracts'
import type { Logger } from 'pino'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SandboxMetrics } from './metrics.js'
import {
  RunscSandboxRunner,
  SandboxBusyError,
  SandboxInfrastructureError,
  type SpawnImpl,
} from './sandbox_runner.js'
import type { SandboxLimits } from './config.js'

const REQUEST: SandboxRunRequest = {
  task_id: '01950000-0000-7000-8000-000000000001',
  language: 'python3.12',
  code: 'print("hello")',
}

const LIMITS: SandboxLimits = {
  timeoutMs: 60_000,
  memoryLimitBytes: 512 * 1024 * 1024,
  cpuQuotaMicros: 100_000,
  cpuPeriodMicros: 100_000,
  pidsLimit: 64,
  workspaceBytes: 64 * 1024 * 1024,
  maxOutputBytes: 32_768,
}

class FakeChild extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  killed = false
  stdinText = ''

  constructor() {
    super()
    this.stdin.on('data', (chunk: Buffer | string) => {
      this.stdinText += chunk.toString()
    })
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killed = true
    setImmediate(() => this.emit('close', null, typeof signal === 'string' ? signal : 'SIGKILL'))
    return true
  }

  finish(exitCode: number): void {
    this.stdout.end()
    this.stderr.end()
    setImmediate(() => this.emit('close', exitCode, null))
  }
}

class FakeSpawner {
  calls: { args: string[]; options: Record<string, unknown> }[] = []
  runChildren: FakeChild[] = []
  onRun: ((child: FakeChild, args: string[], cwd: string) => void) | null = null

  readonly spawnImpl: SpawnImpl = (command, args, options) => {
    void command
    const callArgs = [...args]
    this.calls.push({ args: callArgs, options: { ...options } })
    const child = new FakeChild()
    if (callArgs.includes('run')) {
      this.runChildren.push(child)
      const cwd = typeof options.cwd === 'string' ? options.cwd : ''
      queueMicrotask(() => this.onRun?.(child, callArgs, cwd))
    } else {
      setImmediate(() => child.emit('close', 0, null))
    }
    return child as unknown as ChildProcess
  }
}

function fakeLogger(): Logger {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  return logger as unknown as Logger
}

async function waitForRunChild(spawner: FakeSpawner): Promise<FakeChild> {
  for (let i = 0; i < 200; i += 1) {
    const child = spawner.runChildren[0]
    if (child) return child
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('run child was not spawned')
}

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function makeRunner(
  spawner: FakeSpawner,
  overrides: Partial<SandboxLimits> & { maxConcurrency?: number } = {},
) {
  const dir = await mkdtemp(path.join(tmpdir(), 'tool-runner-test-'))
  tempDirs.push(dir)
  const metrics = new SandboxMetrics()
  const logger = fakeLogger()
  const limits = { ...LIMITS, ...overrides }
  const runner = new RunscSandboxRunner({
    runscBin: '/usr/local/bin/runsc',
    rootfsPath: '/var/lib/agentstudio/tool-runner/rootfs',
    stateDir: path.join(dir, 'state'),
    bundlesDir: path.join(dir, 'bundles'),
    platform: 'systrap',
    limits,
    maxConcurrency: overrides.maxConcurrency ?? 2,
    metrics,
    logger,
    spawnImpl: spawner.spawnImpl,
  })
  return { runner, metrics, logger, dir, limits }
}

describe('RunscSandboxRunner', () => {
  it('runs one-shot code with isolation flags, truncates each stream to 32 KB, and cleans up', async () => {
    const spawner = new FakeSpawner()
    const { runner, metrics, dir } = await makeRunner(spawner)
    let capturedSpec: Record<string, unknown> | null = null
    let capturedCwd = ''
    let specLoaded: Promise<void> = Promise.resolve()
    spawner.onRun = (child, _args, cwd) => {
      capturedCwd = cwd
      specLoaded = readFile(path.join(cwd, 'config.json'), 'utf8').then((text) => {
        capturedSpec = JSON.parse(text) as Record<string, unknown>
      })
      child.stdout.write(Buffer.alloc(40_000, 'a'))
      child.stderr.write(Buffer.alloc(40_000, 'b'))
      child.finish(0)
    }
    const result = await runner.run(REQUEST)
    expect(result).toEqual({
      exit_code: 0,
      stdout: 'a'.repeat(32_768),
      stderr: 'b'.repeat(32_768),
      timed_out: false,
    })
    const runCall = spawner.calls.find((call) => call.args.includes('run'))!
    expect(runCall.args).toEqual(
      expect.arrayContaining([
        '--network=none',
        '--platform=systrap',
        '--host-uds=none',
        '--host-fifo=none',
        'run',
      ]),
    )
    expect(runCall.args.some((arg) => arg.includes('--bundle'))).toBe(false)
    expect(runCall.options.cwd).toBe(capturedCwd)
    await specLoaded
    expect(capturedSpec).not.toBeNull()
    const spec = capturedSpec as unknown as {
      root: { readonly: boolean }
      process: { user: { uid: number; gid: number }; args: string[] }
      linux: { resources: { memory: { limit: number }; pids: { limit: number } } }
      mounts: { destination: string; options: string[] }[]
    }
    expect(spec.root.readonly).toBe(true)
    expect(spec.process.user).toEqual({ uid: 65_534, gid: 65_534, additionalGids: [65_534] })
    expect(spec.process.args).toEqual(['python3.12', '-I', '-'])
    expect(spec.linux.resources.memory.limit).toBe(512 * 1024 * 1024)
    expect(spec.linux.resources.pids.limit).toBe(64)
    expect(spec.mounts.find((m) => m.destination === '/workspace')?.options).toContain(
      'size=65536k',
    )
    expect(spawner.runChildren[0]!.stdinText).toBe(REQUEST.code)
    expect(
      spawner.calls.some((call) => call.args.includes('delete') && call.args.includes('-force')),
    ).toBe(true)
    await expect(access(path.join(dir, 'bundles'))).resolves.toBeUndefined()
    expect(metrics.renderPrometheus()).toContain(
      'sandbox_runs_total{language="python3.12",status="succeeded"} 1',
    )
    const bundleEntries = await import('node:fs/promises').then((fs) =>
      fs.readdir(path.join(dir, 'bundles')),
    )
    expect(bundleEntries).toEqual([])
  })

  it('returns the interpreter exit code and records failed runs', async () => {
    const spawner = new FakeSpawner()
    const { runner, metrics } = await makeRunner(spawner)
    spawner.onRun = (child) => {
      child.stdout.write('partial')
      child.stderr.write('boom')
      child.finish(2)
    }
    const result = await runner.run({ ...REQUEST, language: 'node26' })
    expect(result).toEqual({
      exit_code: 2,
      stdout: 'partial',
      stderr: 'boom',
      timed_out: false,
    })
    expect(metrics.renderPrometheus()).toContain(
      'sandbox_runs_total{language="node26",status="failed"} 1',
    )
    const runCall = spawner.calls.find((call) => call.args.includes('run'))!
    expect(runCall.args).toContain('--network=none')
    expect(spawner.runChildren[0]!.stdinText).toBe(REQUEST.code)
  })

  it('times out, kills the child, force-cleans the container, and reports timed_out', async () => {
    const spawner = new FakeSpawner()
    const { runner, metrics } = await makeRunner(spawner, { timeoutMs: 40 })
    spawner.onRun = (child) => {
      child.stdout.write('before timeout')
    }
    const result = await runner.run(REQUEST)
    expect(result).toEqual({
      exit_code: 124,
      stdout: 'before timeout',
      stderr: '',
      timed_out: true,
    })
    expect(spawner.runChildren[0]!.killed).toBe(true)
    expect(spawner.calls.some((call) => call.args.includes('kill'))).toBe(true)
    expect(spawner.calls.some((call) => call.args.includes('delete'))).toBe(true)
    expect(metrics.renderPrometheus()).toContain(
      'sandbox_runs_total{language="python3.12",status="timeout"} 1',
    )
  })

  it('rejects excess concurrency and allows a later run after the slot is released', async () => {
    const spawner = new FakeSpawner()
    const { runner } = await makeRunner(spawner, { maxConcurrency: 1 })
    spawner.onRun = () => undefined
    const first = runner.run(REQUEST)
    const child = await waitForRunChild(spawner)
    await expect(
      runner.run({ ...REQUEST, task_id: '01950000-0000-7000-8000-000000000002' }),
    ).rejects.toBeInstanceOf(SandboxBusyError)
    child.finish(0)
    await expect(first).resolves.toMatchObject({ exit_code: 0 })
    spawner.onRun = (next) => next.finish(0)
    await expect(
      runner.run({ ...REQUEST, task_id: '01950000-0000-7000-8000-000000000003' }),
    ).resolves.toMatchObject({ exit_code: 0 })
  })

  it('fails as infrastructure error when runsc cannot start, with no bundle left behind', async () => {
    const spawner = new FakeSpawner()
    const { runner, metrics, dir } = await makeRunner(spawner)
    spawner.onRun = (child) => {
      child.stderr.write('running container: creating container: cgroup unavailable')
      child.finish(128)
    }
    await expect(runner.run(REQUEST)).rejects.toBeInstanceOf(SandboxInfrastructureError)
    expect(metrics.renderPrometheus()).toContain(
      'sandbox_runs_total{language="python3.12",status="error"} 1',
    )
    expect(spawner.calls.some((call) => call.args.includes('delete'))).toBe(true)
    await expect(access(path.join(dir, 'bundles'))).resolves.toBeUndefined()
  })
})
