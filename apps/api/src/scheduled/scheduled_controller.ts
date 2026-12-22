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
} from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import { getHeader } from '../auth/csrf.js'
import type { ScheduledTasksService } from './scheduled_service.js'

export const SCHEDULED_TASKS_SERVICE = 'SCHEDULED_TASKS_SERVICE'

function extractBearer(req: FastifyRequest): string | undefined {
  const auth = getHeader(req, 'authorization')
  if (!auth?.startsWith('Bearer ')) return undefined
  return auth.slice(7).trim() || undefined
}

function requestContext(req: FastifyRequest) {
  return {
    requestId: req.id,
    ip: req.ip,
    userAgent: getHeader(req, 'user-agent'),
  }
}

@Controller('v1')
export class ScheduledTasksController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(SCHEDULED_TASKS_SERVICE) private readonly tasks: ScheduledTasksService,
  ) {}

  @Get('scheduled-tasks')
  async listTasks(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.tasks.listTasks(userId)
  }

  @Post('scheduled-tasks')
  async createTask(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.tasks.createTask(userId, body, requestContext(req))
  }

  @Get('scheduled-tasks/:id')
  async getTask(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.tasks.getTask(userId, id)
  }

  @Patch('scheduled-tasks/:id')
  async updateTask(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.tasks.updateTask(userId, id, body, requestContext(req))
  }

  @Delete('scheduled-tasks/:id')
  @HttpCode(204)
  async deleteTask(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.tasks.deleteTask(userId, id, requestContext(req))
  }

  @Post('scheduled-tasks/:id/pause')
  @HttpCode(200)
  async pauseTask(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.tasks.pauseTask(userId, id, requestContext(req))
  }

  @Post('scheduled-tasks/:id/resume')
  @HttpCode(200)
  async resumeTask(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.tasks.resumeTask(userId, id, requestContext(req))
  }

  @Post('scheduled-tasks/:id/run')
  @HttpCode(202)
  async runNow(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.tasks.runNow(userId, id, getHeader(req, 'idempotency-key'), requestContext(req))
  }

  @Get('scheduled-tasks/:id/runs')
  async listRuns(
    @Param('id') id: string,
    @Query() query: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.tasks.listRuns(userId, id, query)
  }

  @Post('task-runs/:id/retry')
  @HttpCode(202)
  async retryRun(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.tasks.retryRun(userId, id, getHeader(req, 'idempotency-key'), requestContext(req))
  }
}
