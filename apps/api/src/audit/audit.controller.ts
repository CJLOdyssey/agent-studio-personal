import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import { getHeader } from '../auth/csrf.js'
import { parseAuditListQuery } from './audit_filter.js'
import type { AuditQueryService } from './audit_query.service.js'
import { DATA_RIGHTS_SERVICE } from '../data_rights/data_rights.controller.js'
import type { DataRightsService, RequestContext } from '../data_rights/data_rights.service.js'

export const AUDIT_QUERY_SERVICE = 'AUDIT_QUERY_SERVICE'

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

@Controller('v1/audit-logs')
export class AuditController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(AUDIT_QUERY_SERVICE) private readonly auditQuery: AuditQueryService,
    @Inject(DATA_RIGHTS_SERVICE) private readonly dataRights: DataRightsService,
  ) {}

  @Get()
  async list(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const retentionDays = await this.auditQuery.getRetentionDays(userId)
    const query = parseAuditListQuery(req.query, retentionDays)
    return this.auditQuery.list(userId, query)
  }

  @Post('export')
  @HttpCode(202)
  async exportCsv(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req), {
      allowPendingDeletion: true,
    })
    return this.dataRights.createAuditExport(
      userId,
      body ?? {},
      getHeader(req, 'idempotency-key'),
      requestContext(req),
    )
  }
}
