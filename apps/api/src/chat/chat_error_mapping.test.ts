import { describe, expect, it } from 'vitest'
import { AppError } from '../errors.js'
import { ProviderAdapterError, type ProviderAdapterErrorCode } from '../models/provider_adapter.js'
import {
  CHAT_RETRYABLE_ERROR_CODES,
  CHAT_STREAM_ERROR_CODES,
  isRetryableChatErrorCode,
  mapChatStreamFailure,
} from './chat_error_mapping.js'

const EXPECTED_MESSAGES: Partial<Record<ProviderAdapterErrorCode, string>> = {
  PROVIDER_AUTH_FAILED: '供应商鉴权失败，请检查 API Key',
  PROVIDER_RATE_LIMITED: '供应商请求过于频繁，请稍后重试',
  PROVIDER_TIMEOUT: '供应商响应超时，请稍后重试',
  PROVIDER_UNAVAILABLE: '供应商服务暂不可用，请稍后重试',
  MODEL_UNAVAILABLE: '模型不可用，请检查模型配置',
  CONTENT_POLICY_BLOCKED: '内容未通过供应商安全策略',
  VALIDATION_ERROR: 'provider rejected request',
}

const RETRYABLE = new Set<string>(CHAT_RETRYABLE_ERROR_CODES)

describe('chat SSE error mapping', () => {
  it('maps every supported provider adapter error code to the documented envelope', () => {
    for (const code of [
      'PROVIDER_AUTH_FAILED',
      'PROVIDER_RATE_LIMITED',
      'PROVIDER_TIMEOUT',
      'PROVIDER_UNAVAILABLE',
      'MODEL_UNAVAILABLE',
      'CONTENT_POLICY_BLOCKED',
      'VALIDATION_ERROR',
    ] as const) {
      const failure = mapChatStreamFailure(
        new ProviderAdapterError(code, 'provider rejected request'),
      )
      expect(failure).toEqual({
        code,
        message: EXPECTED_MESSAGES[code],
        retryable: RETRYABLE.has(code),
        providerAuthFailed: code === 'PROVIDER_AUTH_FAILED',
      })
      expect(CHAT_STREAM_ERROR_CODES).toContain(failure.code)
    }
  })

  it('keeps provider retryability explicit and marks retrieval failures retryable', () => {
    expect([...CHAT_RETRYABLE_ERROR_CODES].sort()).toEqual([
      'PROVIDER_RATE_LIMITED',
      'PROVIDER_TIMEOUT',
      'PROVIDER_UNAVAILABLE',
    ])
    expect(isRetryableChatErrorCode('PROVIDER_AUTH_FAILED')).toBe(false)
    expect(isRetryableChatErrorCode('CONTENT_POLICY_BLOCKED')).toBe(false)
    expect(isRetryableChatErrorCode('MODEL_UNAVAILABLE')).toBe(false)
    expect(isRetryableChatErrorCode('RATE_LIMITED')).toBe(false)
    expect(isRetryableChatErrorCode('PROVIDER_TIMEOUT')).toBe(true)
    expect(isRetryableChatErrorCode('KB_RETRIEVAL_FAILED')).toBe(true)
    expect(CHAT_STREAM_ERROR_CODES).toContain('KB_RETRIEVAL_FAILED')
  })

  it('does not leak raw upstream errors or API keys into messages', () => {
    const raw = 'Invalid API key sk-live-secret-0123456789abcdef'
    for (const code of [
      'PROVIDER_AUTH_FAILED',
      'PROVIDER_RATE_LIMITED',
      'PROVIDER_TIMEOUT',
      'PROVIDER_UNAVAILABLE',
      'MODEL_UNAVAILABLE',
      'CONTENT_POLICY_BLOCKED',
    ] as const) {
      const failure = mapChatStreamFailure(new ProviderAdapterError(code, raw))
      expect(failure.message).not.toContain('sk-live-secret')
      expect(failure.message).not.toContain('Invalid API key')
    }
    const unknown = mapChatStreamFailure(new Error(raw))
    expect(unknown).toEqual({
      code: 'PROVIDER_UNAVAILABLE',
      message: '供应商服务暂不可用，请稍后重试',
      retryable: true,
      providerAuthFailed: false,
    })
    expect(JSON.stringify(unknown)).not.toContain('sk-live-secret')
  })

  it('normalizes embedding-only adapter errors to PROVIDER_UNAVAILABLE in chat streams', () => {
    const failure = mapChatStreamFailure(
      new ProviderAdapterError('EMBEDDING_DIM_MISMATCH', 'embedding dim mismatch'),
    )
    expect(failure).toEqual({
      code: 'PROVIDER_UNAVAILABLE',
      message: '供应商服务暂不可用，请稍后重试',
      retryable: true,
      providerAuthFailed: false,
    })
    expect(CHAT_STREAM_ERROR_CODES).not.toContain('EMBEDDING_DIM_MISMATCH')
  })

  it('passes AppError code/message through while deriving retryability from the code set', () => {
    const timeout = mapChatStreamFailure(
      new AppError(504, 'PROVIDER_TIMEOUT', '供应商响应超时，请稍后重试'),
    )
    expect(timeout).toEqual({
      code: 'PROVIDER_TIMEOUT',
      message: '供应商响应超时，请稍后重试',
      retryable: true,
      providerAuthFailed: false,
    })

    const appError = mapChatStreamFailure(new AppError(503, 'MODEL_UNAVAILABLE', '模型不可用'))
    expect(appError).toEqual({
      code: 'MODEL_UNAVAILABLE',
      message: '模型不可用',
      retryable: false,
      providerAuthFailed: false,
    })

    const retrievalError = mapChatStreamFailure(
      new AppError(503, 'KB_RETRIEVAL_FAILED', '知识库检索失败，请稍后重试'),
    )
    expect(retrievalError).toEqual({
      code: 'KB_RETRIEVAL_FAILED',
      message: '知识库检索失败，请稍后重试',
      retryable: true,
      providerAuthFailed: false,
    })
  })
})
