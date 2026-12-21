export interface AuthUser {
  id: string
  email_masked: string
  status: 'active' | 'pending_deletion' | 'disabled'
  deletion_due_at: string | null
  terms_version?: string
  privacy_version?: string
  ai_notice_version?: string
  created_at: string
}

interface ErrorPayload {
  error?: {
    code?: string
    message?: string
    details?: unknown
    request_id?: string
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

const ACCESS_TOKEN_KEY = 'agentstudio.access_token'

// Access token lives in module memory only (never localStorage/sessionStorage).
let accessToken: string | null = null

export function getAccessToken(): string | null {
  return accessToken
}

export function setAccessToken(token: string | null): void {
  accessToken = token
}

function extractRetryAfter(payload: ErrorPayload, response: Response): number | undefined {
  const details = payload.error?.details
  const fromBody =
    typeof details === 'object' && details !== null && 'retry_after' in details
      ? Number((details as { retry_after?: unknown }).retry_after)
      : undefined
  const headerValue = Number(response.headers.get('Retry-After'))
  const value = Number.isFinite(headerValue) && headerValue > 0 ? headerValue : fromBody
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

let refreshInFlight: Promise<boolean> | null = null

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null
  const prefix = `${name}=`
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim()
    if (!trimmed.startsWith(prefix)) continue
    try {
      return decodeURIComponent(trimmed.slice(prefix.length))
    } catch {
      return trimmed.slice(prefix.length)
    }
  }
  return null
}

function csrfHeaders(): Record<string, string> {
  const token = readCookie('csrf_token')
  return token ? { 'X-CSRF-Token': token } : {}
}

async function performRefresh(): Promise<boolean> {
  try {
    const response = await fetch('/v1/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      headers: csrfHeaders(),
    })
    if (!response.ok) {
      setAccessToken(null)
      return false
    }
    const data = (await response.json()) as { access_token?: string }
    if (!data.access_token) {
      setAccessToken(null)
      return false
    }
    setAccessToken(data.access_token)
    return true
  } catch {
    setAccessToken(null)
    return false
  }
}

// Single-flight: React StrictMode and concurrent 401 retries must not present the same
// rotating refresh token twice, otherwise the server treats it as reuse and revokes the session.
function refreshAccessToken(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = performRefresh().finally(() => {
      refreshInFlight = null
    })
  }
  return refreshInFlight
}

export async function restoreSession(): Promise<AuthUser | null> {
  if (!(await refreshAccessToken())) return null
  try {
    return await apiRequest<AuthUser>('/v1/me')
  } catch {
    setAccessToken(null)
    return null
  }
}

interface ApiRequestOptions {
  auth?: boolean
  retryOnUnauthorized?: boolean
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  options: ApiRequestOptions = {},
): Promise<T> {
  const useAuth = options.auth !== false
  const retry = options.retryOnUnauthorized !== false
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
  if (path === '/v1/auth/logout') {
    for (const [name, value] of Object.entries(csrfHeaders())) {
      if (!headers.has(name)) headers.set(name, value)
    }
  }
  const token = getAccessToken()
  if (useAuth && token) headers.set('Authorization', `Bearer ${token}`)

  const response = await fetch(path, { ...init, headers, credentials: 'include' })
  if (response.status === 401 && useAuth && retry) {
    if (await refreshAccessToken()) {
      return apiRequest<T>(path, init, { ...options, retryOnUnauthorized: false })
    }
  }
  if (!response.ok) {
    let payload: ErrorPayload = {}
    try {
      payload = (await response.json()) as ErrorPayload
    } catch {
      payload = {}
    }
    const retryAfter = extractRetryAfter(payload, response)
    throw new ApiError(
      response.status,
      payload.error?.code ?? 'HTTP_ERROR',
      payload.error?.message ?? '请求失败，请稍后重试',
      retryAfter,
    )
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export function consumeAccessTokenKey(): void {
  // Defensive: remove any legacy token persisted by older builds.
  try {
    window.localStorage.removeItem(ACCESS_TOKEN_KEY)
    window.sessionStorage.removeItem(ACCESS_TOKEN_KEY)
  } catch {
    // storage may be unavailable in hardened browsers
  }
}
