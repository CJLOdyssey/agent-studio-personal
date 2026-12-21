import { Body, Controller, Delete, HttpCode, Inject, Post, Req, Res } from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { AppError } from '../errors.js'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import { clearAuthCookieHeaders } from '../auth/csrf.js'
import type { AuthService } from '../auth/auth.service.js'
import type { AccountService } from './account_service.js'

export const ACCOUNT_SERVICE = 'ACCOUNT_SERVICE'

const deleteAccountSchema = z
  .object({
    code: z.string().regex(/^\d{6}$/),
  })
  .strict()

const cancelDeletionSchema = z
  .object({
    confirm: z.literal(true),
  })
  .strict()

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

function parseDeleteBody(body: unknown): { code: string } {
  const parsed = deleteAccountSchema.safeParse(body ?? {})
  if (!parsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      '请求参数不正确',
      parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        reason: issue.code,
      })),
    )
  }
  return parsed.data
}

function parseCancelBody(body: unknown): { confirm: true } {
  const parsed = cancelDeletionSchema.safeParse(body ?? {})
  if (!parsed.success) {
    const details = parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      reason: issue.code,
    }))
    const needsConfirm = details.some((item) => item.field === 'confirm')
    throw new AppError(
      400,
      needsConfirm ? 'CONFIRMATION_REQUIRED' : 'VALIDATION_ERROR',
      needsConfirm ? '请确认撤销注销并恢复账号' : '请求参数不正确',
      details,
    )
  }
  return parsed.data
}

@Controller('v1/me')
export class AccountController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(ACCOUNT_SERVICE) private readonly account: AccountService,
  ) {}

  @Delete()
  @HttpCode(202)
  async requestDeletion(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<{ deletion_due_at: string }> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const input = parseDeleteBody(body)
    const result = await this.account.requestDeletion(userId, input.code, {
      requestId: req.id,
      ip: req.ip,
      userAgent: getHeader(req, 'user-agent'),
    })
    reply.header('Set-Cookie', clearAuthCookieHeaders())
    return result
  }

  @Post('cancel-deletion')
  @HttpCode(200)
  async cancelDeletion(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req), {
      allowPendingDeletion: true,
    })
    parseCancelBody(body)
    await this.account.cancelDeletion(userId, {
      requestId: req.id,
      ip: req.ip,
      userAgent: getHeader(req, 'user-agent'),
    })
    return this.auth.getUserProfile(userId)
  }
}
