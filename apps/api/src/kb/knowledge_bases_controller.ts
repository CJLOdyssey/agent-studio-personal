import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import { getHeader } from '../auth/csrf.js'
import type { KnowledgeBasesService, RequestContext } from './knowledge_bases_service.js'

export const KNOWLEDGE_BASES_SERVICE = 'KNOWLEDGE_BASES_SERVICE'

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
export class KnowledgeBasesController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(KNOWLEDGE_BASES_SERVICE) private readonly kbs: KnowledgeBasesService,
  ) {}

  @Post('knowledge-bases')
  async createKnowledgeBase(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.createKnowledgeBase(userId, body, requestContext(req))
  }

  @Get('knowledge-bases')
  async listKnowledgeBases(@Query() query: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.listKnowledgeBases(
      userId,
      typeof query === 'object' && query !== null ? (query as Record<string, unknown>) : {},
    )
  }

  @Get('knowledge-bases/:id')
  async getKnowledgeBase(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.getKnowledgeBase(userId, id)
  }

  @Post('knowledge-bases/:id/documents')
  @HttpCode(202)
  async createDocument(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.createDocument(
      userId,
      id,
      body,
      getHeader(req, 'idempotency-key'),
      requestContext(req),
    )
  }

  @Get('knowledge-bases/:id/documents')
  async listDocuments(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.listDocuments(
      userId,
      id,
      typeof query === 'object' && query !== null ? (query as Record<string, unknown>) : {},
    )
  }

  @Get('documents/:id')
  async getDocument(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.kbs.getDocument(userId, id)
  }

  @Delete('documents/:id')
  @HttpCode(204)
  async deleteDocument(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.kbs.deleteDocument(userId, id, requestContext(req))
  }
}
