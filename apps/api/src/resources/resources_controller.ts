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
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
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

function requestContext(req: FastifyRequest): ResourceRequestContext {
  return {
    requestId: req.id,
    ip: req.ip,
    userAgent: getHeader(req, 'user-agent'),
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

  @Get('resources/:id/references')
  async listReferences(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.resources.listReferences(userId, id)
  }
}
