import { randomUUID } from 'node:crypto'
import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
    this.name = 'AppError'
  }
}

export interface ErrorEnvelope {
  error: {
    code: string
    message: string
    details?: unknown
    request_id: string
  }
}

export function errorEnvelope(
  code: string,
  message: string,
  requestId: string,
  details?: unknown,
): ErrorEnvelope {
  return {
    error: { code, message, ...(details === undefined ? {} : { details }), request_id: requestId },
  }
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    private readonly logger?: { error: (obj: Record<string, unknown>, msg: string) => void },
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp()
    const request = ctx.getRequest<FastifyRequest & { id?: string }>()
    const reply = ctx.getResponse<FastifyReply>()
    const requestId = request.id ?? randomUUID()
    if (exception instanceof AppError) {
      if (exception.retryAfterSeconds !== undefined) {
        reply.header('Retry-After', String(exception.retryAfterSeconds))
      }
      void reply
        .status(exception.status)
        .send(errorEnvelope(exception.code, exception.message, requestId, exception.details))
      return
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus()
      const response = exception.getResponse()
      const message =
        typeof response === 'string'
          ? response
          : typeof response === 'object' && response !== null && 'message' in response
            ? String((response as { message?: unknown }).message)
            : 'Request failed'
      const code =
        status === 400 ? 'VALIDATION_ERROR' : status === 401 ? 'UNAUTHENTICATED' : 'HTTP_ERROR'
      void reply.status(status).send(errorEnvelope(code, message, requestId))
      return
    }
    this.logger?.error(
      {
        request_id: requestId,
        error: exception instanceof Error ? exception.name : 'unknown',
        reason: exception instanceof Error ? exception.message : 'unexpected',
      },
      'unhandled request error',
    )
    void reply
      .status(500)
      .send(errorEnvelope('INTERNAL_ERROR', '服务器内部错误，请稍后重试', requestId))
  }
}
