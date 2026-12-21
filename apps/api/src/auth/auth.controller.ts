import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { AppError } from '../errors.js'
import { REFRESH_TOKEN_TTL_SECONDS, type AuthService } from './auth.service.js'

export const AUTH_SERVICE = 'AUTH_SERVICE'

const sendSchema = z
  .object({
    email: z.string().max(254),
    captcha_token: z.string().max(8192).optional(),
  })
  .strict()

const verifySchema = z
  .object({
    email: z.string().max(254),
    code: z.string().min(1).max(16),
    agree_terms: z.literal(true),
    terms_version: z.string().min(1).max(20),
    privacy_version: z.string().min(1).max(20),
    ai_notice_version: z.string().min(1).max(20),
  })
  .strict()

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {})
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      reason: issue.code,
    }))
    const hasAgreeTerms = details.some((d) => d.field === 'agree_terms')
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      hasAgreeTerms ? '请先同意相关协议' : '请求参数不正确',
      details,
    )
  }
  return parsed.data
}

function getHeader(req: FastifyRequest, name: string): string | undefined {
  const value = req.headers[name]
  if (Array.isArray(value)) return value[0]
  return value
}

function extractBearer(req: FastifyRequest): string | undefined {
  const auth = getHeader(req, 'authorization')
  if (!auth?.startsWith('Bearer ')) return undefined
  return auth.slice(7).trim() || undefined
}

function parseCookies(req: FastifyRequest): Record<string, string> {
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

function refreshCookie(token: string, maxAgeSeconds: number): string {
  return `refresh_token=${encodeURIComponent(token)}; HttpOnly; Secure; SameSite=Lax; Path=/v1/auth; Max-Age=${maxAgeSeconds}`
}

export function clearRefreshCookie(): string {
  return 'refresh_token=; HttpOnly; Secure; SameSite=Lax; Path=/v1/auth; Max-Age=0'
}

/** Basic same-origin check for cookie-authenticated endpoints; absent Origin/Referer allowed for CLI. */
function assertSameOrigin(req: FastifyRequest): void {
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

@Controller()
export class AuthController {
  constructor(@Inject(AUTH_SERVICE) private readonly auth: AuthService) {}

  @Post('v1/auth/email/send')
  @HttpCode(200)
  async send(@Body() body: unknown, @Req() req: FastifyRequest) {
    const input = parseBody(sendSchema, body)
    return this.auth.sendCode({
      email: input.email,
      ip: req.ip,
      deviceFingerprint: getHeader(req, 'x-device-fingerprint'),
    })
  }

  @Post('v1/auth/email/verify')
  @HttpCode(200)
  async verify(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const input = parseBody(verifySchema, body)
    const result = await this.auth.verifyCode({
      email: input.email,
      code: input.code,
      terms_version: input.terms_version,
      privacy_version: input.privacy_version,
      ai_notice_version: input.ai_notice_version,
      ip: req.ip,
      userAgent: getHeader(req, 'user-agent'),
      requestId: req.id,
    })
    reply.header('Set-Cookie', refreshCookie(result.refresh_token, REFRESH_TOKEN_TTL_SECONDS))
    return {
      access_token: result.access_token,
      token_type: 'bearer' as const,
      expires_in: result.expires_in,
      user: result.user,
    }
  }

  @Post('v1/auth/refresh')
  @HttpCode(200)
  async refresh(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    assertSameOrigin(req)
    const token = parseCookies(req)['refresh_token']
    try {
      const result = await this.auth.refresh({
        refreshToken: token,
        ip: req.ip,
        userAgent: getHeader(req, 'user-agent'),
        requestId: req.id,
      })
      reply.header('Set-Cookie', refreshCookie(result.refresh_token, REFRESH_TOKEN_TTL_SECONDS))
      return { access_token: result.access_token, expires_in: result.expires_in }
    } catch (err) {
      reply.header('Set-Cookie', clearRefreshCookie())
      throw err
    }
  }

  @Post('v1/auth/logout')
  @HttpCode(204)
  async logout(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    assertSameOrigin(req)
    await this.auth.logout({
      accessToken: extractBearer(req),
      refreshToken: parseCookies(req)['refresh_token'],
      ip: req.ip,
      userAgent: getHeader(req, 'user-agent'),
      requestId: req.id,
    })
    reply.header('Set-Cookie', clearRefreshCookie())
  }

  @Get('v1/me')
  async me(@Req() req: FastifyRequest) {
    return this.auth.getMe(extractBearer(req))
  }
}
