import { z } from 'zod'

export const SANDBOX_CODE_MAX_BYTES = 32_768
export const SANDBOX_OUTPUT_MAX_BYTES = 32_768
export const SANDBOX_TIMEOUT_SECONDS = 60

function utf8ByteLength(value: string): number {
  let bytes = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      index + 1 < value.length &&
      value.charCodeAt(index + 1) >= 0xdc00 &&
      value.charCodeAt(index + 1) <= 0xdfff
    ) {
      bytes += 4
      index += 1
    } else bytes += 3
  }
  return bytes
}

export const sandboxLanguageSchema = z.enum(['python3.12', 'node26'])
export type SandboxLanguage = z.infer<typeof sandboxLanguageSchema>

/**
 * Internal one-shot execution request from the tool layer to the isolated runner.
 * The payload never carries credentials, user identifiers, database or object-storage config.
 */
export const sandboxRunRequestSchema = z
  .object({
    task_id: z.string().uuid(),
    language: sandboxLanguageSchema,
    code: z
      .string()
      .min(1)
      .max(SANDBOX_CODE_MAX_BYTES)
      .refine((value) => utf8ByteLength(value) <= SANDBOX_CODE_MAX_BYTES, {
        message: '代码超过 32 KB 上限',
      }),
  })
  .strict()
export type SandboxRunRequest = z.infer<typeof sandboxRunRequestSchema>

/**
 * The only result fields returned from a sandbox run. Standard output and standard error
 * are each capped at 32 KB by the runner.
 */
export const sandboxRunResultSchema = z
  .object({
    exit_code: z.number().int().min(0).max(255),
    stdout: z.string(),
    stderr: z.string(),
    timed_out: z.boolean(),
  })
  .strict()
export type SandboxRunResult = z.infer<typeof sandboxRunResultSchema>

export const toolRunnerHealthSchema = z
  .object({
    status: z.enum(['ok', 'error']),
    checks: z
      .object({
        runsc: z.boolean(),
        rootfs: z.boolean(),
      })
      .strict(),
  })
  .strict()
export type ToolRunnerHealth = z.infer<typeof toolRunnerHealthSchema>
