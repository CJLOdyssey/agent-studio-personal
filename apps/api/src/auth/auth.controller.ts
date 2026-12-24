import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { AppError } from '../errors.js'
import { REFRESH_TOKEN_TTL_SECONDS, type AuthService, type VerifySuccess } from './auth.service.js'
import {
  assertCookieRequestTrusted,
  assertSameOrigin,
  clearAuthCookies,
  getHeader,
  parseCookies,
  setAuthCookies,
} from './csrf.js'

export const AUTH_SERVICE = 'AUTH_SERVICE'

const sendSchema = z
  .object({
    email: z.string().max(254),
    purpose: z.enum(['login', 'register', 'password_reset']).optional().default('login'),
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

const passwordLoginSchema = z
  .object({
    email: z.string().max(254),
    password: z.string().min(1).max(200),
    agree_terms: z.literal(true),
    terms_version: z.string().min(1).max(20),
    privacy_version: z.string().min(1).max(20),
    ai_notice_version: z.string().min(1).max(20),
  })
  .strict()

const registerSchema = z
  .object({
    email: z.string().max(254),
    password: z.string().min(1).max(200),
    code: z.string().min(1).max(16),
    agree_terms: z.literal(true),
    terms_version: z.string().min(1).max(20),
    privacy_version: z.string().min(1).max(20),
    ai_notice_version: z.string().min(1).max(20),
  })
  .strict()

const resetVerifySchema = z
  .object({
    email: z.string().max(254),
    code: z.string().min(1).max(16),
  })
  .strict()

const resetConfirmSchema = z
  .object({
    reset_token: z.string().min(1).max(200),
    new_password: z.string().min(1).max(200),
  })
  .strict()

const meCodeSchema = z
  .object({
    purpose: z.enum(['account_delete', 'clear_business']),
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

function extractBearer(req: FastifyRequest): string | undefined {
  const auth = getHeader(req, 'authorization')
  if (!auth?.startsWith('Bearer ')) return undefined
  return auth.slice(7).trim() || undefined
}

function loginResponse(result: VerifySuccess) {
  return {
    access_token: result.access_token,
    token_type: 'bearer' as const,
    expires_in: result.expires_in,
    user: result.user,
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
      purpose: input.purpose,
      ip: req.ip,
      deviceFingerprint: getHeader(req, 'x-device-fingerprint'),
    })
  }

  private async completeEmailCodeLogin(
    input: z.infer<typeof verifySchema>,
    req: FastifyRequest,
    reply: FastifyReply,
  ) {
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
    setAuthCookies(reply, result.refresh_token, REFRESH_TOKEN_TTL_SECONDS)
    return loginResponse(result)
  }

  /** Compatibility alias kept for existing clients; canonical route is /v1/auth/email/code-login. */
  @Post('v1/auth/email/verify')
  @HttpCode(200)
  async verify(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    assertSameOrigin(req)
    return this.completeEmailCodeLogin(parseBody(verifySchema, body), req, reply)
  }

  @Post('v1/auth/email/code-login')
  @HttpCode(200)
  async codeLogin(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    assertSameOrigin(req)
    return this.completeEmailCodeLogin(parseBody(verifySchema, body), req, reply)
  }

  @Post('v1/auth/login')
  @HttpCode(200)
  async login(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    assertSameOrigin(req)
    const input = parseBody(passwordLoginSchema, body)
    const result = await this.auth.loginWithPassword({
      email: input.email,
      password: input.password,
      terms_version: input.terms_version,
      privacy_version: input.privacy_version,
      ai_notice_version: input.ai_notice_version,
      ip: req.ip,
      userAgent: getHeader(req, 'user-agent'),
      requestId: req.id,
    })
    setAuthCookies(reply, result.refresh_token, REFRESH_TOKEN_TTL_SECONDS)
    return loginResponse(result)
  }

  @Post('v1/auth/register')
  @HttpCode(201)
  async register(@Body() body: unknown, @Req() req: FastifyRequest) {
    assertSameOrigin(req)
    const input = parseBody(registerSchema, body)
    const user = await this.auth.register({
      email: input.email,
      password: input.password,
      code: input.code,
      terms_version: input.terms_version,
      privacy_version: input.privacy_version,
      ai_notice_version: input.ai_notice_version,
      ip: req.ip,
      userAgent: getHeader(req, 'user-agent'),
      requestId: req.id,
    })
    return { user }
  }

  @Post('v1/auth/password/reset/verify')
  @HttpCode(200)
  async verifyReset(@Body() body: unknown, @Req() req: FastifyRequest) {
    assertSameOrigin(req)
    const input = parseBody(resetVerifySchema, body)
    return this.auth.verifyPasswordResetCode({
      email: input.email,
      code: input.code,
    })
  }

  @Post('v1/auth/password/reset/confirm')
  @HttpCode(204)
  async confirmReset(@Body() body: unknown, @Req() req: FastifyRequest): Promise<void> {
    assertSameOrigin(req)
    const input = parseBody(resetConfirmSchema, body)
    await this.auth.resetPassword({
      reset_token: input.reset_token,
      new_password: input.new_password,
      ip: req.ip,
      userAgent: getHeader(req, 'user-agent'),
      requestId: req.id,
    })
  }

  @Post('v1/me/email-code')
  @HttpCode(200)
  async sendMeCode(@Body() body: unknown, @Req() req: FastifyRequest) {
    const auth = await this.auth.authenticate(extractBearer(req))
    const input = parseBody(meCodeSchema, body)
    return this.auth.sendCodeForUser(auth.userId, input.purpose, {
      ip: req.ip,
      deviceFingerprint: getHeader(req, 'x-device-fingerprint'),
    })
  }

  @Post('v1/auth/refresh')
  @HttpCode(200)
  async refresh(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    assertCookieRequestTrusted(req)
    const token = parseCookies(req)['refresh_token']
    try {
      const result = await this.auth.refresh({
        refreshToken: token,
        ip: req.ip,
        userAgent: getHeader(req, 'user-agent'),
        requestId: req.id,
      })
      setAuthCookies(reply, result.refresh_token, REFRESH_TOKEN_TTL_SECONDS)
      return { access_token: result.access_token, expires_in: result.expires_in }
    } catch (err) {
      clearAuthCookies(reply)
      throw err
    }
  }

  @Post('v1/auth/logout')
  @HttpCode(204)
  async logout(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    assertCookieRequestTrusted(req)
    await this.auth.logout({
      accessToken: extractBearer(req),
      refreshToken: parseCookies(req)['refresh_token'],
      ip: req.ip,
      userAgent: getHeader(req, 'user-agent'),
      requestId: req.id,
    })
    clearAuthCookies(reply)
  }

  @Get('v1/me')
  async me(@Req() req: FastifyRequest) {
    return this.auth.getMe(extractBearer(req))
  }
}
