import { describe, expect, it } from 'vitest'
import {
  SANDBOX_CODE_MAX_BYTES,
  SANDBOX_OUTPUT_MAX_BYTES,
  SANDBOX_TIMEOUT_SECONDS,
  sandboxRunRequestSchema,
  sandboxRunResultSchema,
  toolRunnerHealthSchema,
} from './sandbox.js'

const taskId = '11111111-1111-4111-8111-111111111111'

describe('sandbox run request contract', () => {
  it('accepts supported languages and rejects unknown fields or identifiers', () => {
    expect(
      sandboxRunRequestSchema.parse({ task_id: taskId, language: 'python3.12', code: 'print(1)' }),
    ).toEqual({ task_id: taskId, language: 'python3.12', code: 'print(1)' })
    expect(
      sandboxRunRequestSchema.safeParse({ task_id: taskId, language: 'node26', code: '1' }).success,
    ).toBe(true)
    expect(
      sandboxRunRequestSchema.safeParse({
        task_id: taskId,
        language: 'python3.12',
        code: '1',
        env: { SECRET: 'x' },
      }).success,
    ).toBe(false)
    expect(
      sandboxRunRequestSchema.safeParse({ task_id: 'not-a-uuid', language: 'node26', code: '1' })
        .success,
    ).toBe(false)
    expect(
      sandboxRunRequestSchema.safeParse({ task_id: taskId, language: 'ruby', code: '1' }).success,
    ).toBe(false)
    expect(
      sandboxRunRequestSchema.safeParse({ task_id: taskId, language: 'node26', code: '' }).success,
    ).toBe(false)
  })

  it('enforces the 32 KB limit by UTF-8 bytes, not just string length', () => {
    const asciiAtLimit = 'a'.repeat(SANDBOX_CODE_MAX_BYTES)
    const asciiOverLimit = 'a'.repeat(SANDBOX_CODE_MAX_BYTES + 1)
    const cjkAtLimit = '中'.repeat(10_922)
    const cjkOverLimit = '中'.repeat(10_923)
    const emojiAtLimit = '😀'.repeat(8_192)
    const emojiOverLimit = '😀'.repeat(8_193)

    expect(
      sandboxRunRequestSchema.safeParse({
        task_id: taskId,
        language: 'node26',
        code: asciiAtLimit,
      }).success,
    ).toBe(true)
    expect(
      sandboxRunRequestSchema.safeParse({
        task_id: taskId,
        language: 'node26',
        code: asciiOverLimit,
      }).success,
    ).toBe(false)
    expect(
      sandboxRunRequestSchema.safeParse({ task_id: taskId, language: 'node26', code: cjkAtLimit })
        .success,
    ).toBe(true)
    expect(
      sandboxRunRequestSchema.safeParse({
        task_id: taskId,
        language: 'node26',
        code: cjkOverLimit,
      }).success,
    ).toBe(false)
    expect(
      sandboxRunRequestSchema.safeParse({
        task_id: taskId,
        language: 'node26',
        code: emojiAtLimit,
      }).success,
    ).toBe(true)
    expect(
      sandboxRunRequestSchema.safeParse({
        task_id: taskId,
        language: 'node26',
        code: emojiOverLimit,
      }).success,
    ).toBe(false)
  })
})

describe('sandbox runner result and health contracts', () => {
  it('restricts exit codes and rejects extra result fields', () => {
    expect(
      sandboxRunResultSchema.parse({ exit_code: 0, stdout: '', stderr: '', timed_out: false }),
    ).toEqual({ exit_code: 0, stdout: '', stderr: '', timed_out: false })
    expect(
      sandboxRunResultSchema.safeParse({ exit_code: 255, stdout: 'x', stderr: '', timed_out: true })
        .success,
    ).toBe(true)
    expect(
      sandboxRunResultSchema.safeParse({ exit_code: -1, stdout: '', stderr: '', timed_out: false })
        .success,
    ).toBe(false)
    expect(
      sandboxRunResultSchema.safeParse({ exit_code: 256, stdout: '', stderr: '', timed_out: false })
        .success,
    ).toBe(false)
    expect(
      sandboxRunResultSchema.safeParse({
        exit_code: 0,
        stdout: '',
        stderr: '',
        timed_out: false,
        host_path: '/etc/passwd',
      }).success,
    ).toBe(false)
  })

  it('validates runner health prerequisites and fixed sandbox budgets', () => {
    expect(SANDBOX_OUTPUT_MAX_BYTES).toBe(32_768)
    expect(SANDBOX_TIMEOUT_SECONDS).toBe(60)
    expect(
      toolRunnerHealthSchema.parse({ status: 'ok', checks: { runsc: true, rootfs: true } }),
    ).toEqual({ status: 'ok', checks: { runsc: true, rootfs: true } })
    expect(
      toolRunnerHealthSchema.safeParse({ status: 'ok', checks: { runsc: true } }).success,
    ).toBe(false)
    expect(
      toolRunnerHealthSchema.safeParse({
        status: 'ok',
        checks: { runsc: true, rootfs: true },
        extra: true,
      }).success,
    ).toBe(false)
  })
})
