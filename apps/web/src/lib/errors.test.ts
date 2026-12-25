import { describe, expect, it } from 'vitest'
import { ApiError } from '../auth_store'
import { errorMessage, fieldError, fieldIssues, isApiError, isRateLimitError } from './errors'

describe('API field issue helpers', () => {
  it('maps structured details and ignores malformed entries', () => {
    const error = new ApiError(400, 'VALIDATION_ERROR', '请求参数不正确', undefined, [
      { field: 'name', reason: 'duplicate' },
      { field: 'prompt', reason: 'custom_backend_reason' },
      { field: 'ignored' },
      null,
      'not-an-object',
    ])
    expect(fieldIssues(error)).toEqual([
      { field: 'name', reason: 'duplicate', message: '名称已存在，请更换后重试' },
      { field: 'prompt', reason: 'custom_backend_reason', message: 'custom_backend_reason' },
    ])
    expect(fieldError(error, 'name')).toBe('名称已存在，请更换后重试')
    expect(fieldError(error, 'missing')).toBeUndefined()
  })

  it('returns no field issues for non-API errors or non-array details', () => {
    expect(fieldIssues(new Error('boom'))).toEqual([])
    expect(fieldIssues(null)).toEqual([])
    expect(fieldIssues(new ApiError(400, 'BAD', 'x', undefined, { field: 'name' }))).toEqual([])
  })
})

describe('user-facing error message mapping', () => {
  it('adds retry timing for rate limits and preserves network and server messages', () => {
    expect(errorMessage(new ApiError(429, 'RATE_LIMITED', '操作过于频繁', 30))).toBe(
      '操作过于频繁（30 秒后可重试）',
    )
    expect(errorMessage(new ApiError(429, 'RATE_LIMITED', '操作过于频繁'))).toBe('操作过于频繁')
    expect(errorMessage(new ApiError(0, 'NETWORK_ERROR', '网络连接失败，请检查网络'))).toBe(
      '网络连接失败，请检查网络',
    )
    expect(errorMessage(new ApiError(503, 'UPSTREAM', '上游服务暂不可用'))).toBe('上游服务暂不可用')
    expect(errorMessage(new ApiError(503, 'UPSTREAM', ''))).toBe('服务暂不可用，请稍后重试')
    expect(errorMessage(new ApiError(404, 'NOT_FOUND', ''), '自定义兜底')).toBe('自定义兜底')
  })

  it('uses the fallback for unknown errors and identifies API/rate-limit errors', () => {
    expect(errorMessage(new Error('raw detail'))).toBe('操作失败，请稍后重试')
    expect(errorMessage('text')).toBe('操作失败，请稍后重试')
    const limited = new ApiError(429, 'RATE_LIMITED', '慢一点')
    const notFound = new ApiError(404, 'NOT_FOUND', '不存在')
    expect(isApiError(limited)).toBe(true)
    expect(isApiError({ status: 429 })).toBe(false)
    expect(isRateLimitError(limited)).toBe(true)
    expect(isRateLimitError(notFound)).toBe(false)
  })
})
