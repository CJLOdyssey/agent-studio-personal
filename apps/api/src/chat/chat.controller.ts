import { randomUUID } from 'node:crypto'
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
import { AppError } from '../errors.js'
import type { AuthService } from '../auth/auth.service.js'
import type {
  ChatService,
  PreparedChatResult,
  PreparedTrialResult,
  RequestContext,
} from './chat.service.js'
import {
  agentTrialBodySchema,
  chatStreamBodySchema,
  conversationListQuerySchema,
  conversationPatchSchema,
  messageListQuerySchema,
  parseIdempotencyKey,
  parseWith,
  requireUuidParam,
  stopConversationSchema,
  toolCallConfirmBodySchema,
} from './chat_validation.js'
import { RawSseSink } from './sse.js'

export const CHAT_SERVICE = 'CHAT_SERVICE'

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

function requestContext(req: FastifyRequest): RequestContext {
  return {
    requestId: req.id,
    ip: req.ip,
    userAgent: getHeader(req, 'user-agent'),
  }
}

@Controller('v1')
export class ChatController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(CHAT_SERVICE) private readonly chat: ChatService,
  ) {}

  @Get('conversations')
  async listConversations(@Query() query: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    return this.chat.listConversations(userId, parseWith(conversationListQuerySchema, query))
  }

  @Get('conversations/:id')
  async getConversation(@Param('id') id: string, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuidParam(id, 'id')
    return this.chat.getConversation(userId, id)
  }

  @Patch('conversations/:id')
  async patchConversation(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuidParam(id, 'id')
    const input = parseWith(conversationPatchSchema, body)
    return this.chat.patchConversation(userId, id, input.title, requestContext(req))
  }

  @Delete('conversations/:id')
  @HttpCode(204)
  async deleteConversation(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuidParam(id, 'id')
    await this.chat.deleteConversation(userId, id, requestContext(req))
  }

  @Get('conversations/:id/messages')
  async listMessages(@Param('id') id: string, @Query() query: unknown, @Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuidParam(id, 'id')
    return this.chat.listMessages(userId, id, parseWith(messageListQuerySchema, query))
  }

  private async writeTrialPrepared(
    reply: FastifyReply,
    prepared: PreparedTrialResult,
    context: RequestContext,
  ): Promise<void> {
    reply.hijack()
    const sink = new RawSseSink(reply.raw, this.chat.heartbeatMs)
    try {
      if (prepared.type === 'replay') {
        this.chat.streamTrialReplay(prepared.replay, sink)
      } else {
        await this.chat.streamPrepared(prepared.stream, sink, context)
      }
    } finally {
      sink.end()
    }
  }

  @Post('agents/:id/trial')
  @HttpCode(200)
  async streamTrial(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const requestedAt = Date.now()
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuidParam(id, 'id')
    const input = parseWith(agentTrialBodySchema, body)
    const rawIdempotencyKey = getHeader(req, 'idempotency-key')
    const idempotencyKey = rawIdempotencyKey
      ? parseIdempotencyKey(rawIdempotencyKey)
      : `trial-${requestedAt}-${randomUUID()}`
    const context = requestContext(req)
    const prepared = await this.chat.prepareTrialStream(
      userId,
      id,
      input.message,
      idempotencyKey,
      requestedAt,
      context,
    )
    await this.writeTrialPrepared(reply, prepared, context)
  }

  @Post('agents/:id/trial/clear')
  @HttpCode(204)
  async clearTrialHistory(@Param('id') id: string, @Req() req: FastifyRequest): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuidParam(id, 'id')
    await this.chat.auditTrialCleared(userId, id, requestContext(req))
  }

  private async writePrepared(
    reply: FastifyReply,
    prepared: PreparedChatResult,
    context: RequestContext,
  ): Promise<void> {
    reply.hijack()
    const sink = new RawSseSink(reply.raw, this.chat.heartbeatMs)
    try {
      if (prepared.type === 'replay') {
        this.chat.streamReplay(prepared.replay, sink, context.requestId)
      } else {
        await this.chat.streamPrepared(prepared.stream, sink, context)
      }
    } finally {
      sink.end()
    }
  }

  @Post('chat/stream')
  @HttpCode(200)
  async stream(
    @Body() body: unknown,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const requestedAt = Date.now()
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const input = parseWith(chatStreamBodySchema, body)
    const idempotencyKey = parseIdempotencyKey(getHeader(req, 'idempotency-key'))
    const context = requestContext(req)
    const prepared = await this.chat.prepareChatStream(
      userId,
      input,
      idempotencyKey,
      requestedAt,
      context,
    )
    await this.writePrepared(reply, prepared, context)
  }

  @Post('tool-calls/:call_id/confirm')
  @HttpCode(200)
  async confirmToolCall(
    @Param('call_id') callId: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuidParam(callId, 'call_id')
    const input = parseWith(toolCallConfirmBodySchema, body)
    return this.chat.confirmToolCall(userId, callId, input.decision)
  }

  @Get('conversations/:id/messages/:message_id/citations/:index')
  async getCitationDetail(
    @Param('id') id: string,
    @Param('message_id') messageId: string,
    @Param('index') index: string,
    @Req() req: FastifyRequest,
  ) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuidParam(id, 'id')
    requireUuidParam(messageId, 'message_id')
    const parsed = Number(index)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 20) {
      throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
        { field: 'index', reason: 'invalid_citation_index' },
      ])
    }
    return this.chat.getCitationDetail(userId, id, messageId, parsed)
  }

  @Post('conversations/:id/stop')
  @HttpCode(204)
  async stop(
    @Param('id') id: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ): Promise<void> {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuidParam(id, 'id')
    const input = parseWith(stopConversationSchema, body)
    requireUuidParam(input.message_id, 'message_id')
    await this.chat.stopMessage(userId, id, input.message_id)
  }

  @Post('conversations/:id/messages/:message_id/retry')
  @HttpCode(200)
  async retry(
    @Param('id') id: string,
    @Param('message_id') messageId: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const requestedAt = Date.now()
    const { userId } = await this.auth.authenticate(extractBearer(req))
    requireUuidParam(id, 'id')
    requireUuidParam(messageId, 'message_id')
    const idempotencyKey = parseIdempotencyKey(getHeader(req, 'idempotency-key'))
    const context = requestContext(req)
    const prepared = await this.chat.prepareRetry(
      userId,
      id,
      messageId,
      idempotencyKey,
      requestedAt,
      context,
    )
    await this.writePrepared(reply, prepared, context)
  }
}
