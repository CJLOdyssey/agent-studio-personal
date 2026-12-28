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
import type { AgentsService, RequestContext } from './agents_service.js'

export const AGENTS_SERVICE = 'AGENTS_SERVICE'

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
export class AgentsController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(AGENTS_SERVICE) private readonly agents: AgentsService,
  ) {}

  @Get('agents')
  async listAgents(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.agents.listAgents(userId)
  }

  @Post('agents')
  async createAgent(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.agents.createAgent(userId, body, requestContext(req))
  }

  @Get('agents/:id')
  async getAgent(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.agents.getAgent(userId, id)
  }

  @Patch('agents/:id')
  async updateAgent(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.agents.updateAgent(
      userId,
      id,
      body,
      getHeader(req, 'if-match'),
      requestContext(req),
    )
  }

  @Post('agents/:id/prompt-upgrade')
  @HttpCode(200)
  async upgradePrompt(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.agents.upgradePrompt(userId, id, requestContext(req))
  }

  @Delete('agents/:id')
  @HttpCode(204)
  async deleteAgent(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.agents.deleteAgent(userId, id, requestContext(req))
  }
}
