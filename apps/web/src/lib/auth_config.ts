export const AUTH_LEGAL_VERSION = '2026-12-01'

export type LegalDocumentKey = 'terms' | 'privacy' | 'ai_notice'

export interface LegalDocumentEntry {
  key: LegalDocumentKey
  label: string
  shortLabel: string
  href: string
}

function readLegalHref(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

export const LEGAL_DOCUMENTS: readonly LegalDocumentEntry[] = [
  {
    key: 'terms',
    label: '《用户协议》',
    shortLabel: '用户协议',
    href: readLegalHref(import.meta.env.VITE_TERMS_URL, '/legal/terms'),
  },
  {
    key: 'privacy',
    label: '《隐私政策》',
    shortLabel: '隐私政策',
    href: readLegalHref(import.meta.env.VITE_PRIVACY_URL, '/legal/privacy'),
  },
  {
    key: 'ai_notice',
    label: '《AI 生成内容说明》',
    shortLabel: 'AI 生成内容说明',
    href: readLegalHref(import.meta.env.VITE_AI_NOTICE_URL, '/legal/ai-notice'),
  },
] as const

export function legalDocument(key: LegalDocumentKey): LegalDocumentEntry {
  const found = LEGAL_DOCUMENTS.find((item) => item.key === key)
  if (!found) throw new Error(`Unknown legal document: ${key}`)
  return found
}

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 50

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase()
}

export function emailError(value: string): string | null {
  const normalized = normalizeEmail(value)
  if (!normalized) return '请输入邮箱地址'
  if (normalized.length > 254 || !EMAIL_PATTERN.test(normalized)) return '请输入有效的邮箱地址'
  return null
}

export function passwordError(value: string, emptyMessage = '请输入密码'): string | null {
  if (!value) return emptyMessage
  if (value.length < PASSWORD_MIN_LENGTH || value.length > PASSWORD_MAX_LENGTH) {
    return '密码长度在 8 到 50 位之间'
  }
  if (value.trim().length === 0) return '密码长度在 8 到 50 位之间'
  return null
}

export function confirmPasswordError(
  value: string,
  password: string,
  emptyMessage = '请再次输入密码',
): string | null {
  if (!value) return emptyMessage
  if (value !== password) return '两次输入的密码不一致'
  return null
}

export function verificationCodeError(value: string): string | null {
  const code = value.trim()
  if (!code) return '请输入验证码'
  if (!/^\d{6}$/.test(code)) return '请输入 6 位验证码'
  return null
}

export function maskEmailForNotice(value: string): string {
  return value.replace(/^([^@])[^@]*(@.*)$/, '$1***$2')
}

/** Only allow same-app relative paths; never bounce users back into auth or protocol pages. */
export function safeNext(raw: string | null | undefined): string {
  if (!raw) return '/chat'
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/chat'
  const authPrefixes = ['/login', '/register', '/reset-password']
  if (
    authPrefixes.some(
      (prefix) =>
        raw === prefix ||
        raw.startsWith(`${prefix}/`) ||
        raw.startsWith(`${prefix}?`) ||
        raw.startsWith(`${prefix}#`),
    )
  ) {
    return '/chat'
  }
  return raw
}

export function authPathWithNext(path: string, next: string): string {
  if (next === '/chat') return path
  return `${path}?next=${encodeURIComponent(next)}`
}

export function postAuthDestination(user: { status?: string } | null, next: string): string {
  return user?.status === 'pending_deletion' ? '/account/pending-deletion' : next
}
