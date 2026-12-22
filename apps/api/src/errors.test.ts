import { BadRequestException } from '@nestjs/common'
import type { ArgumentsHost } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { AllExceptionsFilter, AppError, errorEnvelope } from './errors.js'

function fakeHost(requestId?: string) {
  const reply = {
    statusCode: 0,
    headers: {} as Record<string, string>,
    body: undefined as unknown,
    header(name: string, value: string) {
      this.headers[name] = value
      return this
    },
    status(code: number) {
      this.statusCode = code
      return this
    },
    send(payload: unknown) {
      this.body = payload
      return this
    },
  }
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ id: requestId }),
      getResponse: () => reply,
    }),
  } as unknown as ArgumentsHost
  return { host, reply }
}

describe('error envelope contract', () => {
  it('keeps code/message/request_id and omits optional details when undefined', () => {
    expect(errorEnvelope('INTERNAL_ERROR', '服务器内部错误', 'req-1')).toEqual({
      error: { code: 'INTERNAL_ERROR', message: '服务器内部错误', request_id: 'req-1' },
    })
    expect(errorEnvelope('VALIDATION_ERROR', '参数错误', 'req-2', [{ field: 'content' }])).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: '参数错误',
        details: [{ field: 'content' }],
        request_id: 'req-2',
      },
    })
  })

  it('maps AppError to status, details and Retry-After header', () => {
    const filter = new AllExceptionsFilter()
    const { host, reply } = fakeHost('req-rate')

    filter.catch(
      new AppError(
        429,
        'RATE_LIMITED',
        '操作太频繁，请稍后再试。',
        { scope: 'chat_rate_limit', retry_after: 9 },
        9,
      ),
      host,
    )

    expect(reply.statusCode).toBe(429)
    expect(reply.headers['Retry-After']).toBe('9')
    expect(reply.body).toEqual({
      error: {
        code: 'RATE_LIMITED',
        message: '操作太频繁，请稍后再试。',
        details: { scope: 'chat_rate_limit', retry_after: 9 },
        request_id: 'req-rate',
      },
    })
  })

  it('does not emit Retry-After for 400/503 AppErrors without retryAfterSeconds', () => {
    const filter = new AllExceptionsFilter()
    const blockedHost = fakeHost('req-blocked')
    filter.catch(
      new AppError(400, 'SENSITIVE_CONTENT_BLOCKED', '已拦截', {
        hit_categories: ['phone'],
        rule_version: 'builtin-test',
      }),
      blockedHost.host,
    )
    expect(blockedHost.reply.statusCode).toBe(400)
    expect(blockedHost.reply.headers['Retry-After']).toBeUndefined()
    expect(blockedHost.reply.body).toMatchObject({
      error: {
        code: 'SENSITIVE_CONTENT_BLOCKED',
        details: { hit_categories: ['phone'], rule_version: 'builtin-test' },
        request_id: 'req-blocked',
      },
    })

    const modelHost = fakeHost('req-model')
    filter.catch(
      new AppError(503, 'MODEL_UNAVAILABLE', '当前模型不可用', {
        reason: 'no_available_chat_model',
        action: { label: '去配置模型服务', route: '/models' },
      }),
      modelHost.host,
    )
    expect(modelHost.reply.statusCode).toBe(503)
    expect(modelHost.reply.headers['Retry-After']).toBeUndefined()
    expect(modelHost.reply.body).toMatchObject({
      error: {
        code: 'MODEL_UNAVAILABLE',
        details: { action: { label: '去配置模型服务', route: '/models' } },
      },
    })
  })

  it('maps Nest HttpExceptions and hides internal details of unknown errors', () => {
    const filter = new AllExceptionsFilter()
    const badHost = fakeHost('req-http')
    filter.catch(new BadRequestException('请求参数不正确'), badHost.host)
    expect(badHost.reply.statusCode).toBe(400)
    expect(badHost.reply.body).toMatchObject({
      error: { code: 'VALIDATION_ERROR', message: '请求参数不正确', request_id: 'req-http' },
    })

    const logger = { error: vi.fn() }
    const catchUnknown = new AllExceptionsFilter(logger)
    const unknownHost = fakeHost('req-unknown')
    catchUnknown.catch(new Error('database password secret-value'), unknownHost.host)
    expect(unknownHost.reply.statusCode).toBe(500)
    expect(unknownHost.reply.body).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: '服务器内部错误，请稍后重试',
        request_id: 'req-unknown',
      },
    })
    expect(logger.error).toHaveBeenCalledTimes(1)
  })
})
