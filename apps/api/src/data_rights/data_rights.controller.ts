import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import { getHeader } from '../auth/csrf.js'
import type { DataRightsService, RequestContext } from './data_rights.service.js'

export const DATA_RIGHTS_SERVICE = 'DATA_RIGHTS_SERVICE'

function extractBearer(req: FastifyRequest): string | undefined {
  const auth = getHeader(req, 'authorization')
  if (!auth?.startsWith('Bearer ')) return undefined
  return auth.slice(7).trim() || undefined
}

function requestContext(req: FastifyRequest): RequestContext {
  return {
    requestId: req.id,
    ip: req.ip,
    userAgent: getHeader(req, 'user-agent'),
  }
}

@Controller('v1')
export class DataRightsController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(DATA_RIGHTS_SERVICE) private readonly dataRights: DataRightsService,
  ) {}

  @Post('exports')
  @HttpCode(202)
  async createExport(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req), {
      allowPendingDeletion: true,
    })
    return this.dataRights.createExport(
      userId,
      body,
      getHeader(req, 'idempotency-key'),
      requestContext(req),
    )
  }

  @Post('usage/export')
  @HttpCode(202)
  async createUsageExport(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req), {
      allowPendingDeletion: true,
    })
    return this.dataRights.createUsageExport(
      userId,
      body,
      getHeader(req, 'idempotency-key'),
      requestContext(req),
    )
  }

  @Post('imports')
  @HttpCode(202)
  async createImport(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.dataRights.createImport(
      userId,
      body,
      getHeader(req, 'idempotency-key'),
      requestContext(req),
    )
  }

  @Delete('data/business')
  @HttpCode(202)
  async clearBusinessData(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.dataRights.createBusinessClear(userId, body, requestContext(req))
  }

  @Get('jobs/:id')
  async getJob(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req), {
      allowPendingDeletion: true,
    })
    return this.dataRights.getJob(userId, id)
  }
}
