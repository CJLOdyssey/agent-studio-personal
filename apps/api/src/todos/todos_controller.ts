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
import type { TodosService } from './todos_service.js'

export const TODOS_SERVICE = 'TODOS_SERVICE'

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
export class TodosController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(TODOS_SERVICE) private readonly todos: TodosService,
  ) {}

  @Get('todos')
  async listTodos(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.todos.listTodos(userId, (req.query ?? {}) as Record<string, unknown>)
  }

  @Post('todos')
  async createTodo(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.todos.createTodo(
      userId,
      body,
      getHeader(req, 'idempotency-key'),
      requestContext(req),
    )
  }

  @Get('todos/:id')
  async getTodo(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.todos.getTodo(userId, id)
  }

  @Patch('todos/:id')
  async updateTodo(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.todos.updateTodo(userId, id, body, getHeader(req, 'if-match'), requestContext(req))
  }

  @Delete('todos/:id')
  @HttpCode(204)
  async deleteTodo(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    await this.todos.deleteTodo(userId, id, requestContext(req))
  }

  @Post('todos/:id/complete')
  @HttpCode(200)
  async completeTodo(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.todos.completeTodo(
      userId,
      id,
      getHeader(req, 'idempotency-key'),
      requestContext(req),
    )
  }

  @Post('todos/:id/reopen')
  @HttpCode(200)
  async reopenTodo(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.todos.reopenTodo(userId, id, requestContext(req))
  }
}
