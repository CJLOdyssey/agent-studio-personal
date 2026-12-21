import { ApiError } from '../auth_store'

const ISSUE_MESSAGES: Record<string, string> = {
  duplicate: '名称已存在，请更换后重试',
  required: '此项为必填',
  invalid: '格式不正确',
  invalid_uuid: '标识格式不正确',
  too_long: '内容超出长度限制',
  too_short: '内容长度不足',
  provider_disabled: '当前未启用该供应商',
  not_allowed_for_preset: '预设供应商不能填写别名',
  credential_missing: '尚未保存供应商密钥',
  invalid_type: '类型不正确',
}

export interface FieldIssue {
  field: string
  reason: string
  message: string
}

export function fieldIssues(error: unknown): FieldIssue[] {
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) return []
  return error.details
    .filter(
      (item): item is { field: string; reason: string } =>
        typeof item === 'object' &&
        item !== null &&
        'field' in item &&
        'reason' in item &&
        typeof (item as { field?: unknown }).field === 'string' &&
        typeof (item as { reason?: unknown }).reason === 'string',
    )
    .map((item) => ({
      field: item.field,
      reason: item.reason,
      message: ISSUE_MESSAGES[item.reason] ?? item.reason,
    }))
}

export function fieldError(error: unknown, field: string): string | undefined {
  return fieldIssues(error).find((issue) => issue.field === field)?.message
}

export function errorMessage(error: unknown, fallback = '操作失败，请稍后重试'): string {
  if (!(error instanceof ApiError)) return fallback
  if (error.code === 'RATE_LIMITED' && error.retryAfterSeconds) {
    return `${error.message}（${error.retryAfterSeconds} 秒后可重试）`
  }
  if (error.code === 'NETWORK_ERROR') return error.message
  if (error.status >= 500) return error.message || '服务暂不可用，请稍后重试'
  return error.message || fallback
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError
}

export function isRateLimitError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 429
}
