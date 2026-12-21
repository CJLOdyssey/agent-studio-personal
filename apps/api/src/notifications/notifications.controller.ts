import { Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import type { NotificationsService } from './notifications.service.js'

export const NOTIFICATIONS_SERVICE = 'NOTIFICATIONS_SERVICE'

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

@Controller('v1/notifications')
export class NotificationsController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(NOTIFICATIONS_SERVICE) private readonly notifications: NotificationsService,
  ) {}

  @Get()
  async list(@Query() query: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.notifications.list(userId, query)
  }

  @Get('unread-count')
  async unreadCount(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.notifications.unreadCount(userId)
  }

  @Post('read-all')
  @HttpCode(204)
  async markAllRead(@Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.notifications.markAllRead(userId)
  }

  @Post(':id/read')
  @HttpCode(204)
  async markRead(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.notifications.markRead(userId, id)
  }
}
