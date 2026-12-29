import type { components } from './api/api_types'

export type AuthUser = components['schemas']['User']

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
    readonly details?: unknown,
    readonly requestId?: string,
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
export function refreshAccessToken(): Promise<boolean> {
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

export interface ApiRequestOptions {
  auth?: boolean
  retryOnUnauthorized?: boolean
  retryNetwork?: boolean
  idempotencyKey?: string
}

function requestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function sendRequest(path: string, init: RequestInit, headers: Headers): Promise<Response> {
  return fetch(path, { ...init, headers, credentials: 'include' })
}

async function authorizedRequest(
  path: string,
  init: RequestInit,
  options: ApiRequestOptions,
): Promise<Response> {
  const useAuth = options.auth !== false
  const retry = options.retryOnUnauthorized !== false
  const headers = new Headers(init.headers)
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  if (!headers.has('X-Request-Id')) headers.set('X-Request-Id', requestId())
  if (options.idempotencyKey && !headers.has('Idempotency-Key')) {
    headers.set('Idempotency-Key', options.idempotencyKey)
  }
  if (path === '/v1/auth/logout') {
    for (const [name, value] of Object.entries(csrfHeaders())) {
      if (!headers.has(name)) headers.set(name, value)
    }
  }
  const token = getAccessToken()
  if (useAuth && token) headers.set('Authorization', `Bearer ${token}`)

  let response: Response
  try {
    response = await sendRequest(path, init, headers)
  } catch {
    const method = (init.method ?? 'GET').toUpperCase()
    if (method === 'GET' && options.retryNetwork !== false) {
      await wait(300)
      try {
        response = await sendRequest(path, init, headers)
      } catch {
        throw new ApiError(0, 'NETWORK_ERROR', '网络异常，请检查网络后重试')
      }
    } else {
      throw new ApiError(0, 'NETWORK_ERROR', '网络异常，请检查网络后重试')
    }
  }

  if (response.status === 401 && useAuth && retry) {
    if (await refreshAccessToken()) {
      return authorizedRequest(path, init, {
        ...options,
        retryOnUnauthorized: false,
        retryNetwork: false,
      })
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
      payload.error?.details,
      payload.error?.request_id,
    )
  }
  return response
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  options: ApiRequestOptions = {},
): Promise<T> {
  const response = await authorizedRequest(path, init, options)
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export interface ApiTextResponse {
  text: string
  filename: string | null
}

function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) return null
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header)
  const plainMatch = /filename\s*=\s*"?([^";]+)"?/i.exec(header)
  const raw = utf8Match?.[1] ?? plainMatch?.[1]
  if (!raw) return null
  try {
    return decodeURIComponent(raw.trim())
  } catch {
    return raw.trim()
  }
}

export async function apiRequestText(
  path: string,
  init: RequestInit = {},
  options: ApiRequestOptions = {},
): Promise<ApiTextResponse> {
  const response = await authorizedRequest(path, init, options)
  return {
    text: await response.text(),
    filename: parseContentDispositionFilename(response.headers.get('Content-Disposition')),
  }
}

export interface ApiBlobResponse {
  blob: Blob
  filename: string | null
}

export async function apiRequestBlob(
  path: string,
  init: RequestInit = {},
  options: ApiRequestOptions = {},
): Promise<ApiBlobResponse> {
  const response = await authorizedRequest(path, init, options)
  return {
    blob: await response.blob(),
    filename: parseContentDispositionFilename(response.headers.get('Content-Disposition')),
  }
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
