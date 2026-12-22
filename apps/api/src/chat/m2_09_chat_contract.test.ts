import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ProviderAdapterError } from '../models/provider_adapter.js'
import { CHAT_STREAM_ERROR_CODES, mapChatStreamFailure } from './chat_error_mapping.js'
import { streamChatReplay, type PreparedReplay } from './chat_stream_replay.js'
import {
  chatStreamBodySchema,
  conversationPatchSchema,
  parseIdempotencyKey,
  stopConversationSchema,
} from './chat_validation.js'
import { SSE_HEADERS, type SseEvent, type SseSink } from './sse.js'

const openapi = readFileSync(
  fileURLToPath(new URL('../../../../docs/openapi.yaml', import.meta.url)),
  'utf8',
)
const apiContract = readFileSync(
  fileURLToPath(new URL('../../../../docs/api_contract.md', import.meta.url)),
  'utf8',
)

function blockBetween(text: string, start: string, end: string): string {
  const from = text.indexOf(start)
  expect(from, `missing block start: ${start}`).toBeGreaterThanOrEqual(0)
  const to = text.indexOf(end, from + start.length)
  return text.slice(from, to === -1 ? undefined : to)
}

const SSE_EVENTS = [
  'meta',
  'run_step',
  'citations',
  'tool_call_pending',
  'tool_call_started',
  'tool_call_result',
  'delta',
  'usage',
  'done',
  'error',
] as const

const seqSchema = z.number().int().positive()
const metaEventSchema = z
  .object({
    seq: seqSchema,
    conversation_id: z.string().min(1),
    message_id: z.string().min(1),
    model: z.string().min(1),
    agent_id: z.string().nullable(),
  })
  .strict()
const deltaEventSchema = z.object({ seq: seqSchema, text: z.string().min(1) }).strict()
const usageEventSchema = z
  .object({
    seq: seqSchema,
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
    usage_estimated: z.boolean(),
    cost_estimate: z.number().nonnegative(),
  })
  .strict()
const doneEventSchema = z
  .object({
    seq: seqSchema,
    message_id: z.string().min(1),
    finish_reason: z.enum(['stop', 'length', 'stopped']),
    duration_ms: z.number().int().nonnegative(),
  })
  .strict()
const errorEventSchema = z
  .object({
    seq: seqSchema,
    code: z.enum(CHAT_STREAM_ERROR_CODES),
    message: z.string().min(1),
    retryable: z.boolean(),
    request_id: z.string().min(1),
  })
  .strict()

class CaptureSink implements SseSink {
  events: SseEvent[] = []
  open = true
  ended = 0

  write(event: SseEvent): void {
    this.events.push(event)
  }

  writeComment(): void {}

  isOpen(): boolean {
    return this.open
  }

  end(): void {
    this.ended += 1
  }

  onClose(): void {}
}

function replay(replayData: PreparedReplay): { events: SseEvent[]; ended: number } {
  const sink = new CaptureSink()
  streamChatReplay(replayData, sink, 'req-m209-contract')
  return { events: sink.events, ended: sink.ended }
}

function baseReplay(overrides: Partial<PreparedReplay> = {}): PreparedReplay {
  return {
    conversationId: 'conv-1',
    messageId: 'msg-1',
    modelName: 'DeepSeek-V4.1-Flash',
    agentId: null,
    content: '最终回答',
    outcome: 'completed',
    finishReason: 'stop',
    inputTokens: 120,
    outputTokens: 30,
    usageEstimated: false,
    errorCode: null,
    errorMessage: null,
    retryable: false,
    durationMs: 2400,
    ...overrides,
  }
}

describe('SSE transport contract aligned with docs/api_contract.md and docs/openapi.yaml', () => {
  it('declares the chat stream and retry endpoints, idempotency, body limits and SSE headers', () => {
    const streamBlock = blockBetween(openapi, '  /chat/stream:', '  /conversations/{id}/stop:')
    expect(streamBlock).toContain("'#/components/parameters/IdempotencyKey'")
    expect(streamBlock).toContain('text/event-stream')
    expect(streamBlock).toContain('additionalProperties: false')
    expect(streamBlock).toContain('maxLength: 20000')
    expect(streamBlock).toContain('maxItems: 5')
    expect(streamBlock).toContain("const: 'no'")
    for (const status of ['400', '403', '409', '429']) {
      expect(streamBlock).toContain(`'${status}':`)
    }
    for (const event of SSE_EVENTS) {
      expect(streamBlock).toContain(event)
    }

    const retryBlock = blockBetween(
      openapi,
      '  /conversations/{id}/messages/{message_id}/retry:',
      '  /usage/summary:',
    )
    expect(retryBlock).toContain("'#/components/parameters/IdempotencyKey'")
    expect(retryBlock).toContain('text/event-stream')

    expect(SSE_HEADERS).toEqual({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    })
    expect(apiContract).toContain('Content-Type: text/event-stream; charset=utf-8')
    expect(apiContract).toContain('Cache-Control: no-cache, no-transform')
    expect(apiContract).toContain('X-Accel-Buffering: no')
    expect(apiContract).toContain('event: <name>\\ndata: <JSON>\\n\\n')
    expect(apiContract).toContain('每 15 秒发送注释心跳')
    expect(apiContract).toContain('`: ping\\n\\n`')
    expect(apiContract).toContain('`seq` 从 1 递增')
    for (const event of SSE_EVENTS) {
      expect(apiContract).toMatch(new RegExp(`\\|\\s*\`${event}\`\\s*\\|`))
    }
    expect(apiContract).toContain('发送后连接关闭，不再发 `done`')
  })

  it('defines the unified Error schema and RateLimited Retry-After header', () => {
    const errorSchema = blockBetween(openapi, '    Error:\n      type: object', '    User:')
    expect(errorSchema).toContain('- error')
    expect(errorSchema).toContain('- code')
    expect(errorSchema).toContain('- message')
    expect(errorSchema).toContain('- request_id')
    expect(errorSchema).toContain('format: uuid')

    const rateLimited = blockBetween(openapi, '    RateLimited:', '    AcceptedJob:')
    expect(rateLimited).toContain('Retry-After:')
    expect(rateLimited).toContain('type: integer')
    expect(rateLimited).toContain("'#/components/schemas/Error'")
    expect(apiContract).toContain('"request_id"')
    expect(apiContract).toContain('429/503 带 `Retry-After` 秒数。')
  })

  it('documents every SSE error code and keeps the retryable code set aligned', () => {
    for (const code of CHAT_STREAM_ERROR_CODES) {
      expect(apiContract).toContain(`\`${code}\``)
    }
    expect(apiContract).toContain('"retryable":true')
    for (const code of [
      'PROVIDER_AUTH_FAILED',
      'PROVIDER_RATE_LIMITED',
      'PROVIDER_TIMEOUT',
      'PROVIDER_UNAVAILABLE',
      'MODEL_UNAVAILABLE',
    ]) {
      expect(apiContract).toContain(code)
    }
    const mappedCodes = new Set(
      [
        'PROVIDER_AUTH_FAILED',
        'PROVIDER_RATE_LIMITED',
        'PROVIDER_TIMEOUT',
        'PROVIDER_UNAVAILABLE',
        'VALIDATION_ERROR',
        'MODEL_UNAVAILABLE',
        'CONTENT_POLICY_BLOCKED',
        'EMBEDDING_DIM_MISMATCH',
      ].map((code) => mapChatStreamFailure(new ProviderAdapterError(code as never, 'x')).code),
    )
    for (const code of mappedCodes) {
      expect(CHAT_STREAM_ERROR_CODES).toContain(code)
    }
  })
})

describe('request body schema aligned with OpenAPI', () => {
  const uuid = '11111111-1111-4111-8111-111111111111'
  const uuid2 = '22222222-2222-4222-8222-222222222222'

  it('enforces content length, blank rejection, attachment limits, UUID format and strict keys', () => {
    expect(chatStreamBodySchema.safeParse({ content: '你好' }).success).toBe(true)
    expect(chatStreamBodySchema.safeParse({ content: 'x'.repeat(20_000) }).success).toBe(true)
    expect(chatStreamBodySchema.safeParse({ content: 'x'.repeat(20_001) }).success).toBe(false)
    expect(chatStreamBodySchema.safeParse({ content: '   ' }).success).toBe(false)
    expect(chatStreamBodySchema.safeParse({ content: 'hi', extra: true }).success).toBe(false)
    expect(
      chatStreamBodySchema.safeParse({
        content: '带附件',
        conversation_id: uuid,
        model_id: uuid2,
        attachment_file_ids: [uuid, uuid2, uuid, uuid2, uuid],
      }).success,
    ).toBe(true)
    expect(
      chatStreamBodySchema.safeParse({
        content: '六个附件',
        attachment_file_ids: [uuid, uuid2, uuid, uuid2, uuid, uuid2],
      }).success,
    ).toBe(false)
    expect(
      chatStreamBodySchema.safeParse({ content: 'bad id', conversation_id: 'nope' }).success,
    ).toBe(false)
  })

  it('enforces idempotency key format and 1-60 character conversation titles', () => {
    expect(parseIdempotencyKey('abc-123_XY:z.9')).toBe('abc-123_XY:z.9')
    expect(() => parseIdempotencyKey(undefined)).toThrowError(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: [{ field: 'Idempotency-Key', reason: 'required' }],
      }),
    )
    expect(() => parseIdempotencyKey('a'.repeat(65))).toThrowError(
      expect.objectContaining({
        details: [{ field: 'Idempotency-Key', reason: 'invalid' }],
      }),
    )

    expect(conversationPatchSchema.safeParse({ title: 'x'.repeat(60) }).success).toBe(true)
    expect(conversationPatchSchema.safeParse({ title: 'x'.repeat(61) }).success).toBe(false)
    expect(conversationPatchSchema.safeParse({ title: '  标题  ' })).toMatchObject({
      success: true,
      data: { title: '标题' },
    })
    expect(stopConversationSchema.safeParse({ message_id: uuid }).success).toBe(true)
    expect(stopConversationSchema.safeParse({ message_id: 'bad' }).success).toBe(false)
  })
})

describe('SSE event payload contract for replay/live-compatible events', () => {
  it('emits meta, 200-code-point deltas, usage and done with contiguous seq for completed replies', () => {
    const content = `开头${'你'.repeat(400)}结尾`
    const { events, ended } = replay(
      baseReplay({
        content,
        inputTokens: 321,
        outputTokens: 123,
        usageEstimated: false,
        durationMs: 1800,
      }),
    )
    expect(ended).toBe(1)
    expect(events.map((event) => event.event)).toEqual([
      'meta',
      'delta',
      'delta',
      'delta',
      'usage',
      'done',
    ])
    expect(events.map((event) => event.data.seq)).toEqual([1, 2, 3, 4, 5, 6])
    metaEventSchema.parse(events[0]!.data)
    const deltas = events
      .filter((event) => event.event === 'delta')
      .map((event) => deltaEventSchema.parse(event.data))
    // 2 + 400 + 2 = 404 code points -> 200 + 200 + 4
    expect(deltas.map((delta) => Array.from(delta.text).length)).toEqual([200, 200, 4])
    expect(deltas.map((delta) => delta.text).join('')).toBe(content)
    expect(usageEventSchema.parse(events[4]!.data)).toEqual({
      seq: 5,
      input_tokens: 321,
      output_tokens: 123,
      usage_estimated: false,
      cost_estimate: 0,
    })
    expect(doneEventSchema.parse(events[5]!.data)).toEqual({
      seq: 6,
      message_id: 'msg-1',
      finish_reason: 'stop',
      duration_ms: 1800,
    })
  })

  it('emits usage and done(stopped) with usage_estimated for stopped replies', () => {
    const { events } = replay(
      baseReplay({
        outcome: 'stopped',
        content: '已保存内容',
        finishReason: 'stopped',
        usageEstimated: true,
      }),
    )
    expect(events.map((event) => event.event)).toEqual(['meta', 'delta', 'usage', 'done'])
    expect(events.map((event) => event.data.seq)).toEqual([1, 2, 3, 4])
    expect(usageEventSchema.parse(events[2]!.data).usage_estimated).toBe(true)
    expect(doneEventSchema.parse(events[3]!.data).finish_reason).toBe('stopped')
  })

  it('emits a terminal error event for failed replies and never sends done afterwards', () => {
    const { events } = replay(
      baseReplay({
        outcome: 'failed',
        content: '已输出一半',
        finishReason: 'error',
        errorCode: 'PROVIDER_RATE_LIMITED',
        errorMessage: '供应商请求过于频繁，请稍后重试',
        retryable: true,
      }),
    )
    expect(events.map((event) => event.event)).toEqual(['meta', 'delta', 'error'])
    expect(events.map((event) => event.data.seq)).toEqual([1, 2, 3])
    expect(errorEventSchema.parse(events[2]!.data)).toEqual({
      seq: 3,
      code: 'PROVIDER_RATE_LIMITED',
      message: '供应商请求过于频繁，请稍后重试',
      retryable: true,
      request_id: 'req-m209-contract',
    })
    expect(events.some((event) => event.event === 'done' || event.event === 'usage')).toBe(false)
  })

  it('fills safe defaults for failed replay records and stops immediately on a closed sink', () => {
    const { events } = replay(
      baseReplay({
        outcome: 'failed',
        content: '',
        finishReason: 'error',
        errorCode: null,
        errorMessage: null,
        retryable: false,
      }),
    )
    expect(events.map((event) => event.event)).toEqual(['meta', 'error'])
    expect(errorEventSchema.parse(events[1]!.data)).toMatchObject({
      seq: 2,
      code: 'PROVIDER_UNAVAILABLE',
      message: '供应商服务暂不可用，请稍后重试',
      retryable: false,
    })

    const sink = new CaptureSink()
    sink.open = false
    streamChatReplay(baseReplay(), sink, 'req-closed')
    expect(sink.events).toEqual([])
    expect(sink.ended).toBe(1)
  })
})
