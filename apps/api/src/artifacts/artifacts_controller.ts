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
  Query,
  Req,
  Res,
} from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import { getHeader } from '../auth/csrf.js'
import type { ArtifactsService, ArtifactRequestContext } from './artifacts_service.js'

export const ARTIFACTS_SERVICE = 'ARTIFACTS_SERVICE'

function extractBearer(req: FastifyRequest): string | undefined {
  const auth = getHeader(req, 'authorization')
  if (!auth?.startsWith('Bearer ')) return undefined
  return auth.slice(7).trim() || undefined
}

function requestContext(req: FastifyRequest): ArtifactRequestContext {
  return {
    requestId: req.id,
    ip: req.ip,
    userAgent: getHeader(req, 'user-agent'),
  }
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(/['()*]/g, (char) => {
    return `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  })
}

@Controller('v1')
export class ArtifactsController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(ARTIFACTS_SERVICE) private readonly artifacts: ArtifactsService,
  ) {}

  @Get('artifacts')
  async listArtifacts(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.artifacts.listArtifacts(userId, (req.query ?? {}) as Record<string, unknown>)
  }

  @Post('artifacts')
  async createArtifact(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.artifacts.createArtifact(userId, body, requestContext(req))
  }

  @Get('artifacts/:id')
  async getArtifact(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.artifacts.getArtifact(userId, id)
  }

  @Patch('artifacts/:id')
  async updateArtifact(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.artifacts.updateArtifact(
      userId,
      id,
      body,
      getHeader(req, 'if-match'),
      requestContext(req),
    )
  }

  @Delete('artifacts/:id')
  @HttpCode(204)
  async deleteArtifact(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.artifacts.deleteArtifact(userId, id, requestContext(req))
  }

  @Get('artifacts/:id/download')
  async downloadArtifact(
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const downloaded = await this.artifacts.downloadArtifact(userId, id, requestContext(req))
    reply.header('Content-Type', 'text/markdown; charset=utf-8')
    reply.header(
      'Content-Disposition',
      `attachment; filename="artifact-${downloaded.artifact.id}.md"; filename*=UTF-8''${encodeRfc5987(downloaded.filename)}`,
    )
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Cache-Control', 'no-store')
    return downloaded.content
  }

  @Get('artifacts/:id/versions')
  async listVersions(
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.artifacts.listVersions(userId, id, query ?? {})
  }

  @Post('artifacts/:id/versions/:revision/restore')
  @HttpCode(200)
  async restoreVersion(
    @Param('id') id: string,
    @Param('revision') revision: string,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.artifacts.restoreVersion(userId, id, revision, requestContext(req))
  }
}
