import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import { z } from 'zod'
import { AppError } from '../errors.js'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import type { MemoriesService } from './memories.service.js'

export const MEMORIES_SERVICE = 'MEMORIES_SERVICE'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const createMemorySchema = z
  .object({
    content: z.string().max(1000),
  })
  .strict()

function getHeader(req: FastifyRequest, name: string): string | undefined {
  const value = req.headers[name]
  if (Array.isArray(value)) return value[0]
  return value
}

function extractBearer(req: FastifyRequest): string | undefined {
  const auth = getHeader(req, 'authorization')
  if (!auth?.startsWith('Bearer ')) return undefined
  return auth.slice(7).trim() || undefined
}

function parseCreateBody(body: unknown): { content: string } {
  const parsed = createMemorySchema.safeParse(body ?? {})
  if (!parsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      '请求参数不正确',
      parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        reason: issue.code,
      })),
    )
  }
  return parsed.data
}

@Controller('v1/settings/memories')
export class MemoriesController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(MEMORIES_SERVICE) private readonly memories: MemoriesService,
  ) {}

  @Get()
  async list(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.memories.list(userId)
  }

  @Post()
  @HttpCode(201)
  async create(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const input = parseCreateBody(body)
    return this.memories.create(userId, input.content, {
      requestId: req.id,
      ip: req.ip,
      userAgent: getHeader(req, 'user-agent'),
    })
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    if (!UUID_RE.test(id)) {
      throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
        { field: 'id', reason: 'invalid_uuid' },
      ])
    }
    await this.memories.remove(userId, id, {
      requestId: req.id,
      ip: req.ip,
      userAgent: getHeader(req, 'user-agent'),
    })
  }
}
