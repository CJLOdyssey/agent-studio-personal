import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { AppError } from '../errors.js'

export const CSRF_COOKIE_NAME = 'csrf_token'
export const CSRF_HEADER_NAME = 'x-csrf-token'

const UNSAFE_FORM_CONTENT_TYPES = new Set([
  'application/x-www-form-urlencoded',
  'multipart/form-data',
  'text/plain',
])

export function getHeader(req: FastifyRequest, name: string): string | undefined {
  const value = req.headers[name]
  if (Array.isArray(value)) return value[0]
  return value
}

export function parseCookies(req: FastifyRequest): Record<string, string> {
  const raw = getHeader(req, 'cookie')
  if (!raw) return {}
  const cookies: Record<string, string> = {}
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim()
    try {
      cookies[key] = decodeURIComponent(value)
    } catch {
      cookies[key] = value
    }
  }
  return cookies
}

export function generateCsrfToken(): string {
  return randomBytes(32).toString('base64url')
}

export function refreshCookie(token: string, maxAgeSeconds: number): string {
  return `refresh_token=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/v1/auth; Max-Age=${maxAgeSeconds}`
}

export function csrfCookie(token: string, maxAgeSeconds: number): string {
  return `${CSRF_COOKIE_NAME}=${encodeURIComponent(token)}; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`
}

export function clearRefreshCookie(): string {
  return 'refresh_token=; HttpOnly; Secure; SameSite=Lax; Path=/v1/auth; Max-Age=0'
}

export function clearCsrfCookie(): string {
  return `${CSRF_COOKIE_NAME}=; Secure; SameSite=Lax; Path=/; Max-Age=0`
}

export function authCookieHeaders(refreshToken: string, maxAgeSeconds: number): string[] {
  return [
    refreshCookie(refreshToken, maxAgeSeconds),
    csrfCookie(generateCsrfToken(), maxAgeSeconds),
  ]
}

export function clearAuthCookieHeaders(): string[] {
  return [clearRefreshCookie(), clearCsrfCookie()]
}

export function isUnsafeFormContentType(contentType: string | undefined): boolean {
  if (!contentType) return false
  const base = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
  return UNSAFE_FORM_CONTENT_TYPES.has(base)
}

/** Same-origin check for cookie-authenticated endpoints; absent Origin/Referer allowed for CLI. */
export function assertSameOrigin(req: FastifyRequest): void {
  const origin = getHeader(req, 'origin') ?? getHeader(req, 'referer')
  if (!origin) return
  try {
    const originHost = new URL(origin).host
    const requestHost = new URL(`${req.protocol}://${req.headers.host ?? 'localhost'}`).host
    if (originHost !== requestHost) {
      throw new AppError(403, 'FORBIDDEN', '请求来源不被允许')
    }
  } catch (err) {
    if (err instanceof AppError) throw err
    throw new AppError(403, 'FORBIDDEN', '请求来源不被允许')
  }
}

export function csrfTokensMatch(
  cookieToken: string | undefined,
  headerToken: string | undefined,
): boolean {
  if (!cookieToken || !headerToken) return false
  const a = Buffer.from(cookieToken, 'utf8')
  const b = Buffer.from(headerToken, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/**
 * Double-submit CSRF guard for cookie-authenticated auth endpoints:
 * reject form content types, verify Origin/Referer when present and require the
 * csrf_token cookie to match X-CSRF-Token when a refresh session cookie is sent.
 */
export function assertCookieRequestTrusted(req: FastifyRequest): void {
  assertSameOrigin(req)
  if (isUnsafeFormContentType(getHeader(req, 'content-type'))) {
    throw new AppError(403, 'FORBIDDEN', '不支持的请求类型')
  }
  const cookies = parseCookies(req)
  if (!cookies.refresh_token) return
  if (!csrfTokensMatch(cookies[CSRF_COOKIE_NAME], getHeader(req, CSRF_HEADER_NAME))) {
    throw new AppError(403, 'FORBIDDEN', 'CSRF 校验失败')
  }
}

export function setAuthCookies(
  reply: FastifyReply,
  refreshToken: string,
  maxAgeSeconds: number,
): void {
  reply.header('Set-Cookie', authCookieHeaders(refreshToken, maxAgeSeconds))
}

export function clearAuthCookies(reply: FastifyReply): void {
  reply.header('Set-Cookie', clearAuthCookieHeaders())
}
