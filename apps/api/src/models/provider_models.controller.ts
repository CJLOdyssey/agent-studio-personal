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
import type { z } from 'zod'
import { AppError } from '../errors.js'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import type { ModelServiceContext, ProviderModelsService } from './provider_models.service.js'
import {
  credentialPatchSchema,
  modelCreateSchema,
  modelListQuerySchema,
  modelPatchSchema,
  providerCreateSchema,
  providerPatchSchema,
  providerVerifySchema,
  zodIssues,
} from './models_validation.js'

export const PROVIDER_MODELS_SERVICE = 'PROVIDER_MODELS_SERVICE'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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

function parseWith<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const parsed = schema.safeParse(body ?? {})
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', zodIssues(parsed.error))
  }
  return parsed.data
}

function requireUuid(id: string, field = 'id'): string {
  if (!UUID_RE.test(id)) {
    throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
      { field, reason: 'invalid_uuid' },
    ])
  }
  return id
}

function contextOf(req: FastifyRequest): ModelServiceContext {
  return {
    requestId: req.id,
    ip: req.ip,
    userAgent: getHeader(req, 'user-agent'),
  }
}

@Controller('v1/providers')
export class ProvidersController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(PROVIDER_MODELS_SERVICE) private readonly models: ProviderModelsService,
  ) {}

  @Get()
  async list(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.models.listProviders(userId)
  }

  @Post()
  @HttpCode(201)
  async create(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const input = parseWith(providerCreateSchema, body)
    return this.models.createProvider(userId, input, contextOf(req))
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuid(id)
    const input = parseWith(providerPatchSchema, body)
    return this.models.updateProvider(userId, id, input, contextOf(req))
  }

  @Delete(':id')
  @HttpCode(200)
  async remove(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuid(id)
    return this.models.deleteProvider(userId, id, contextOf(req))
  }

  @Patch(':id/credential')
  async updateCredential(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuid(id)
    const input = parseWith(credentialPatchSchema, body)
    return this.models.updateCredential(userId, id, input, contextOf(req))
  }

  @Post(':id/verify')
  @HttpCode(200)
  async verify(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuid(id)
    const input = parseWith(providerVerifySchema, body)
    return this.models.verifyProvider(userId, id, input, contextOf(req))
  }

  @Get(':id/remote-models')
  async remoteModels(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuid(id)
    return this.models.listRemoteModels(userId, id, contextOf(req))
  }
}

@Controller('v1/models')
export class ModelsController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(PROVIDER_MODELS_SERVICE) private readonly models: ProviderModelsService,
  ) {}

  @Get()
  async list(@Query() query: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const parsed = parseWith(modelListQuerySchema, query)
    return this.models.listModels(userId, parsed)
  }

  @Post()
  @HttpCode(201)
  async create(@Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const input = parseWith(modelCreateSchema, body)
    return this.models.createModel(userId, input, contextOf(req))
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuid(id)
    const input = parseWith(modelPatchSchema, body)
    return this.models.updateModel(userId, id, input, contextOf(req))
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuid(id)
    await this.models.deleteModel(userId, id, contextOf(req))
  }

  @Post(':id/test')
  @HttpCode(200)
  async test(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuid(id)
    return this.models.testModel(userId, id, contextOf(req))
  }
}
