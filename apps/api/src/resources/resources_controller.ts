import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import { getHeader } from '../auth/csrf.js'
import type { ResourceRequestContext, ResourcesService } from './resources_service.js'

export const RESOURCES_SERVICE = 'RESOURCES_SERVICE'

function extractBearer(req: FastifyRequest): string | undefined {
  const auth = getHeader(req, 'authorization')
  if (!auth?.startsWith('Bearer ')) return undefined
  return auth.slice(7).trim() || undefined
}

function firstForwarded(value: string | undefined): string | undefined {
  const first = value?.split(',')[0]?.trim()
  return first && first.length > 0 ? first : undefined
}

function requestContext(req: FastifyRequest): ResourceRequestContext {
  const forwardedProto = firstForwarded(getHeader(req, 'x-forwarded-proto'))
  const forwardedHost = firstForwarded(getHeader(req, 'x-forwarded-host'))
  const host = forwardedHost ?? firstForwarded(getHeader(req, 'host'))
  const proto = forwardedProto ?? req.protocol
  return {
    requestId: req.id,
    ip: req.ip,
    userAgent: getHeader(req, 'user-agent'),
    ...(host && proto ? { origin: `${proto}://${host}` } : {}),
  }
}

@Controller('v1')
export class ResourcesController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(RESOURCES_SERVICE) private readonly resources: ResourcesService,
  ) {}

  @Get('resources')
  async listResources(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const query = (req.query ?? {}) as { type?: unknown; status?: unknown; q?: unknown }
    return this.resources.listResources(userId, query)
  }

  @Post('resources')
  async createResource(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.resources.createResource(userId, body, requestContext(req))
  }

  @Post('resources/bulk')
  @HttpCode(200)
  async bulkResources(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.resources.bulkResources(userId, body, requestContext(req))
  }

  @Get('resources/:id')
  async getResource(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.resources.getResource(userId, id)
  }

  @Get('resources/:id/versions')
  async listResourceVersions(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.resources.listResourceVersions(userId, id)
  }

  @Get('resources/:id/versions/:version')
  async getResourceVersion(
    @Param('id') id: string,
    @Param('version') version: string,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.resources.getResourceVersion(userId, id, version)
  }

  @Patch('resources/:id')
  async updateResource(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.resources.updateResource(
      userId,
      id,
      body,
      getHeader(req, 'if-match'),
      requestContext(req),
    )
  }

  @Delete('resources/:id')
  @HttpCode(204)
  async deleteResource(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.resources.deleteResource(userId, id, requestContext(req))
  }

  @Post('resources/:id/tools/test')
  @HttpCode(200)
  async testTool(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.resources.testTool(userId, id, body, requestContext(req))
  }

  @Post('resources/:id/test')
  @HttpCode(200)
  async testMcp(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.resources.testMcp(userId, id, requestContext(req))
  }

  @Post('resources/:id/mcp/refresh-tools')
  @HttpCode(200)
  async refreshMcpTools(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.resources.refreshMcpTools(userId, id, requestContext(req))
  }

  @Post('resources/:id/mcp/oauth/start')
  @HttpCode(200)
  async startMcpOAuth(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.resources.startMcpOAuth(userId, id, requestContext(req))
  }

  @Get('oauth/mcp/callback')
  async mcpOAuthCallback(@Req() req: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const result = await this.resources.completeMcpOAuth(req.query, requestContext(req))
    reply
      .status(302)
      .header('location', result.redirectUrl)
      .header('cache-control', 'no-store')
      .send()
  }

  @Get('resources/:id/references')
  async listReferences(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.resources.listReferences(userId, id)
  }
}
