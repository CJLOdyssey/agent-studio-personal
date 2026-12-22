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
  Put,
  Req,
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import { getHeader } from '../auth/csrf.js'
import { CHAT_SERVICE } from '../chat/chat.controller.js'
import type { ChatService } from '../chat/chat.service.js'
import type { ProjectsService, RequestContext } from './projects_service.js'
import { projectConversationsQuerySchema, zodError } from './projects_validation.js'

export const PROJECTS_SERVICE = 'PROJECTS_SERVICE'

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
export class ProjectsController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(PROJECTS_SERVICE) private readonly projects: ProjectsService,
    @Inject(CHAT_SERVICE) private readonly chat: ChatService,
  ) {}

  @Get('projects')
  async listProjects(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.projects.listProjects(userId, req.query)
  }

  @Post('projects')
  async createProject(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.projects.createProject(userId, body, requestContext(req))
  }

  @Get('projects/:id')
  async getProject(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.projects.getProject(userId, id)
  }

  @Patch('projects/:id')
  async updateProject(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.projects.updateProject(userId, id, body, requestContext(req))
  }

  @Delete('projects/:id')
  @HttpCode(204)
  async deleteProject(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.projects.deleteProject(userId, id, requestContext(req))
  }

  @Post('projects/:id/archive')
  @HttpCode(200)
  async archiveProject(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.projects.archiveProject(userId, id, requestContext(req))
  }

  @Post('projects/:id/restore')
  @HttpCode(200)
  async restoreProject(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.projects.restoreProject(userId, id, requestContext(req))
  }

  @Get('projects/:id/conversations')
  async listProjectConversations(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.projects.getProject(userId, id)
    const parsed = projectConversationsQuerySchema.safeParse(req.query ?? {})
    if (!parsed.success) throw zodError(parsed.error)
    return this.chat.listConversations(userId, {
      project_id: id,
      limit: parsed.data.limit,
      ...(parsed.data.cursor ? { cursor: parsed.data.cursor } : {}),
    })
  }

  @Get('projects/:id/files')
  async listProjectFiles(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.projects.listProjectFiles(userId, id)
  }

  @Post('projects/:id/files')
  async addProjectFile(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.projects.addProjectFile(userId, id, body, requestContext(req))
  }

  @Delete('projects/:id/files/:file_id')
  @HttpCode(204)
  async removeProjectFile(
    @Param('id') id: string,
    @Param('file_id') fileId: string,
    @Req() req: FastifyRequest,
  ): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.projects.removeProjectFile(userId, id, fileId, requestContext(req))
  }

  @Get('projects/:id/memories')
  async listProjectMemories(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.projects.listProjectMemories(userId, id)
  }

  @Post('projects/:id/memories')
  async addProjectMemory(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.projects.addProjectMemory(userId, id, body, requestContext(req))
  }

  @Delete('projects/:id/memories/:memory_id')
  @HttpCode(204)
  async deleteProjectMemory(
    @Param('id') id: string,
    @Param('memory_id') memoryId: string,
    @Req() req: FastifyRequest,
  ): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.projects.deleteProjectMemory(userId, id, memoryId, requestContext(req))
  }

  @Put('projects/:id/knowledge-bases')
  async setProjectKbs(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.projects.setProjectKbs(userId, id, body, requestContext(req))
  }
}
