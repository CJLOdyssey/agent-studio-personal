import { AppError } from '../errors.js'
import {
  ProviderAdapterError,
  adapterErrorMessage,
  type ProviderAdapterErrorCode,
} from '../models/provider_adapter.js'

export const CHAT_RETRYABLE_ERROR_CODES = [
  'PROVIDER_RATE_LIMITED',
  'PROVIDER_TIMEOUT',
  'PROVIDER_UNAVAILABLE',
] as const

export const CHAT_STREAM_ERROR_CODES = [
  'PROVIDER_AUTH_FAILED',
  'PROVIDER_RATE_LIMITED',
  'PROVIDER_TIMEOUT',
  'PROVIDER_UNAVAILABLE',
  'VALIDATION_ERROR',
  'MODEL_UNAVAILABLE',
  'CONTENT_POLICY_BLOCKED',
  'KB_RETRIEVAL_FAILED',
] as const

const CHAT_STREAM_ERROR_CODE_SET = new Set<string>(CHAT_STREAM_ERROR_CODES)
const RETRYABLE_ERROR_CODE_SET = new Set<string>(CHAT_RETRYABLE_ERROR_CODES)

export function isRetryableChatErrorCode(code: string): boolean {
  return RETRYABLE_ERROR_CODE_SET.has(code) || code === 'KB_RETRIEVAL_FAILED'
}

export interface ChatStreamFailure {
  code: string
  message: string
  retryable: boolean
  providerAuthFailed: boolean
}

/** Maps any error raised during an upstream stream into the documented SSE error contract. */
export function mapChatStreamFailure(err: unknown): ChatStreamFailure {
  if (err instanceof ProviderAdapterError) {
    // EMBEDDING_DIM_MISMATCH is embedding-only and must never leak into the chat SSE contract.
    const supported: ProviderAdapterErrorCode | null = CHAT_STREAM_ERROR_CODE_SET.has(err.code)
      ? err.code
      : null
    if (!supported) {
      return {
        code: 'PROVIDER_UNAVAILABLE',
        message: '供应商服务暂不可用，请稍后重试',
        retryable: true,
        providerAuthFailed: false,
      }
    }
    return {
      code: supported,
      message: adapterErrorMessage(err),
      retryable: isRetryableChatErrorCode(supported),
      providerAuthFailed: supported === 'PROVIDER_AUTH_FAILED',
    }
  }
  if (err instanceof AppError) {
    return {
      code: err.code,
      message: err.message,
      retryable: isRetryableChatErrorCode(err.code),
      providerAuthFailed: false,
    }
  }
  return {
    code: 'PROVIDER_UNAVAILABLE',
    message: '供应商服务暂不可用，请稍后重试',
    retryable: true,
    providerAuthFailed: false,
  }
}
