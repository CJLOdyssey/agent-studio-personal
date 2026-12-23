import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import type { SettingsContext, SettingsService } from './settings.service.js'

export const SETTINGS_SERVICE = 'SETTINGS_SERVICE'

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

function contextOf(req: FastifyRequest): SettingsContext {
  return {
    requestId: req.id,
    ip: req.ip,
    userAgent: getHeader(req, 'user-agent'),
  }
}

@Controller('v1')
export class SettingsController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(SETTINGS_SERVICE) private readonly settings: SettingsService,
  ) {}

  @Get('settings')
  async getSettings(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.settings.getSettings(userId)
  }

  @Patch('settings')
  async patchSettings(
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.settings.updateSettings(userId, body, ifMatch, contextOf(req))
  }

  @Post('settings/reset')
  @HttpCode(200)
  async resetSettings(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.settings.resetSettings(userId, contextOf(req))
  }

  @Get('settings/cleanup-preview')
  async getCleanupPreview(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.settings.getCleanupPreview(userId)
  }

  @Post('settings/cleanup')
  @HttpCode(200)
  async runConversationCleanup(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.settings.runConversationCleanup(userId, contextOf(req))
  }

  @Get('usage/summary')
  async getUsageSummary(@Query() query: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.settings.getUsageSummary(userId, query)
  }

  @Get('usage/events')
  async listUsageEvents(@Query() query: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.settings.listUsageEvents(userId, query)
  }
}
