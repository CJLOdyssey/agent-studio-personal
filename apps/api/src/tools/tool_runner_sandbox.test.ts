import { describe, expect, it, vi } from 'vitest'
import type { SandboxRunRequest, SandboxRunResult, ToolRunnerHealth } from '@agentstudio/contracts'
import { AppError } from '../errors.js'
import type { ToolDefinition } from '../resources/integration_resources.js'
import { fixedToolDefinitions } from '../resources/integration_resources.js'
import {
  executeTool,
  fitSandboxResult,
  ToolExecutionError,
  type ToolInvocationInput,
} from './tool_executor.js'
import { ToolRunnerClientError, type SandboxExecutionClient } from './tool_runner_client.js'

const RUN_CODE = fixedToolDefinitions('sandbox')[0] as ToolDefinition
const TASK_ID = '01950000-0000-7000-8000-000000000101'

function sandboxInput(
  runner: SandboxExecutionClient | undefined,
  patch: Partial<ToolInvocationInput> = {},
): ToolInvocationInput {
  return {
    toolKind: 'sandbox',
    builtinAdapter: 'code_runner',
    baseUrl: null,
    definition: RUN_CODE,
    arguments: { language: 'python3.12', code: 'print("hello")' },
    auth: { type: 'none', location: null, key_name: null },
    credential: null,
    runtime: runner ? { sandboxRunner: runner } : {},
    taskId: TASK_ID,
    ...patch,
  }
}

function fakeRunner(
  result: SandboxRunResult,
  health: ToolRunnerHealth = { status: 'ok', checks: { runsc: true, rootfs: true } },
) {
  const run = vi.fn(async (_request: SandboxRunRequest) => result)
  const healthFn = vi.fn(async () => health)
  const runner: SandboxExecutionClient = { run, health: healthFn }
  return { runner, run, health: healthFn }
}

describe('executeTool sandbox bridge', () => {
  it('sends code to the injected runner and returns structured JSON with exit code', async () => {
    const { runner, run } = fakeRunner({
      exit_code: 0,
      stdout: 'hello 世界\n',
      stderr: '',
      timed_out: false,
    })
    const outcome = await executeTool(sandboxInput(runner))
    expect(run).toHaveBeenCalledWith({
      task_id: TASK_ID,
      language: 'python3.12',
      code: 'print("hello")',
    })
    expect(outcome.ok).toBe(true)
    expect(outcome.exitCode).toBe(0)
    expect(outcome.errorCode).toBeNull()
    expect(outcome.truncated).toBe(false)
    expect(JSON.parse(outcome.content)).toEqual({
      exit_code: 0,
      stdout: 'hello 世界\n',
      stderr: '',
      timed_out: false,
    })
    expect(outcome.summary).toContain('退出码 0')
    expect(outcome.resultBytes).toBe(Buffer.byteLength(outcome.content, 'utf8'))
  })

  it('maps timed_out results and client timeouts to SANDBOX_TIMEOUT', async () => {
    const timedOut = fakeRunner({ exit_code: 124, stdout: '', stderr: '', timed_out: true })
    await expect(executeTool(sandboxInput(timedOut.runner))).rejects.toMatchObject({
      name: 'ToolExecutionError',
      code: 'SANDBOX_TIMEOUT',
    })
    const clientTimeout: SandboxExecutionClient = {
      run: async () => {
        throw new ToolRunnerClientError('SANDBOX_TIMEOUT', '代码运行超时（60 秒），已终止')
      },
      health: async () => ({ status: 'ok', checks: { runsc: true, rootfs: true } }),
    }
    await expect(executeTool(sandboxInput(clientTimeout))).rejects.toMatchObject({
      code: 'SANDBOX_TIMEOUT',
    })
  })

  it('fails closed with SANDBOX_FAILED when no runner is configured', async () => {
    await expect(executeTool(sandboxInput(undefined))).rejects.toMatchObject({
      name: 'ToolExecutionError',
      code: 'SANDBOX_FAILED',
    })
  })

  it('rejects code over 32 KB even when the character count is under the JSON schema limit', async () => {
    const { runner, run } = fakeRunner({ exit_code: 0, stdout: '', stderr: '', timed_out: false })
    const input = sandboxInput(runner, {
      arguments: { language: 'python3.12', code: '你'.repeat(11_000) },
    })
    await expect(executeTool(input)).rejects.toBeInstanceOf(AppError)
    await expect(executeTool(input)).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    })
    expect(run).not.toHaveBeenCalled()
  })

  it('keeps result JSON valid and within the byte budget when both streams are large', async () => {
    const stdout = 'a'.repeat(32_768)
    const stderr = 'b'.repeat(32_768)
    const { runner } = fakeRunner({ exit_code: 1, stdout, stderr, timed_out: false })
    const outcome = await executeTool(
      sandboxInput(runner, { runtime: { sandboxRunner: runner, resultMaxBytes: 32_768 } }),
    )
    expect(outcome.truncated).toBe(true)
    expect(Buffer.byteLength(outcome.content, 'utf8')).toBeLessThanOrEqual(32_768)
    const parsed = JSON.parse(outcome.content) as SandboxRunResult
    expect(parsed.exit_code).toBe(1)
    expect(parsed.timed_out).toBe(false)
    expect(parsed.stdout.length).toBeGreaterThan(0)
    expect(parsed.stderr.length).toBeGreaterThan(0)
    expect(parsed.stdout.length).toBeLessThan(stdout.length)
    expect(parsed.stderr.length).toBeLessThan(stderr.length)
    expect((parsed as SandboxRunResult & { truncated?: boolean }).truncated).toBe(true)
    expect(outcome.summary).toContain('退出码 1')
    expect(outcome.summary).toContain('输出已截断')
  })

  it('does not leak runner error details or host paths to the caller', async () => {
    const broken: SandboxExecutionClient = {
      run: async () => {
        throw new Error('ENOENT /var/lib/agentstudio/tool-runner/rootfs')
      },
      health: async () => ({ status: 'error', checks: { runsc: false, rootfs: false } }),
    }
    await expect(executeTool(sandboxInput(broken))).rejects.toMatchObject({
      code: 'SANDBOX_FAILED',
      safeSummary: '沙箱执行失败，请稍后重试',
    })
    await expect(executeTool(sandboxInput(broken))).rejects.not.toThrow(/\/var\/lib|ENOENT/)
  })

  it('returns a non-zero interpreter exit code as an executed result, not an exception', async () => {
    const { runner } = fakeRunner({
      exit_code: 3,
      stdout: 'partial',
      stderr: 'traceback',
      timed_out: false,
    })
    const outcome = await executeTool(sandboxInput(runner))
    expect(outcome.ok).toBe(true)
    expect(outcome.exitCode).toBe(3)
    expect(JSON.parse(outcome.content)).toMatchObject({
      exit_code: 3,
      stdout: 'partial',
      stderr: 'traceback',
      timed_out: false,
    })
  })
})

describe('fitSandboxResult', () => {
  it('returns the full JSON unchanged when under budget', () => {
    const fitted = fitSandboxResult(
      { exit_code: 0, stdout: 'ok', stderr: '', timed_out: false },
      32_768,
    )
    expect(JSON.parse(fitted.content)).toEqual({
      exit_code: 0,
      stdout: 'ok',
      stderr: '',
      timed_out: false,
    })
    expect(fitted.truncated).toBe(false)
  })

  it('truncates on UTF-8 boundaries and flags runner-capped streams', () => {
    const fitted = fitSandboxResult(
      {
        exit_code: 0,
        stdout: '你'.repeat(12_000),
        stderr: '',
        timed_out: false,
      },
      2048,
    )
    expect(Buffer.byteLength(fitted.content, 'utf8')).toBeLessThanOrEqual(2048)
    const parsed = JSON.parse(fitted.content) as SandboxRunResult
    expect(parsed.stdout).not.toContain('\uFFFD')
    expect(fitted.truncated).toBe(true)
    const capped = fitSandboxResult(
      {
        exit_code: 0,
        stdout: 'a'.repeat(32_768),
        stderr: '',
        timed_out: false,
      },
      65_536,
    )
    expect(capped.truncated).toBe(true)
    expect(JSON.parse(capped.content)).toMatchObject({ truncated: true, exit_code: 0 })
  })

  it('maps unknown errors to ToolExecutionError instead of rethrowing raw errors', async () => {
    const runner: SandboxExecutionClient = {
      run: async () => {
        throw 'not an error object'
      },
      health: async () => ({ status: 'ok', checks: { runsc: true, rootfs: true } }),
    }
    await expect(executeTool(sandboxInput(runner))).rejects.toBeInstanceOf(ToolExecutionError)
  })
})
