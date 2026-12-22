import { Controller, Inject, Post, Req } from '@nestjs/common'
import type { FastifyRequest } from 'fastify'
import '@fastify/multipart'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import { AppError } from '../errors.js'
import type { FilesService } from './files_service.js'

export const FILES_SERVICE = 'FILES_SERVICE'

function extractBearer(req: FastifyRequest): string | undefined {
  const raw = req.headers.authorization
  const auth = Array.isArray(raw) ? raw[0] : raw
  if (!auth?.startsWith('Bearer ')) return undefined
  return auth.slice(7).trim() || undefined
}

function mapMultipartError(err: unknown): AppError | null {
  if (!err || typeof err !== 'object') return null
  const candidate = err as { code?: string; statusCode?: number; message?: string }
  if (
    candidate.code === 'FST_REQ_FILE_TOO_LARGE' ||
    candidate.code === 'RequestFileTooLargeError' ||
    candidate.statusCode === 413
  ) {
    return new AppError(413, 'FILE_TOO_LARGE', '单个附件不能超过 512 KB。', [
      { field: 'file', reason: 'too_large' },
    ])
  }
  if (
    candidate.code === 'FST_FILES_LIMIT' ||
    candidate.code === 'FST_PARTS_LIMIT' ||
    candidate.code === 'FST_FIELDS_LIMIT'
  ) {
    return new AppError(400, 'VALIDATION_ERROR', '一次只能上传一个文件', [
      { field: 'file', reason: 'invalid_multipart' },
    ])
  }
  return null
}

@Controller('v1')
export class FilesController {
  constructor(
    @Inject(AUTH_SERVICE) private readonly auth: AuthService,
    @Inject(FILES_SERVICE) private readonly files: FilesService,
  ) {}

  @Post('files')
  async upload(@Req() req: FastifyRequest) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    let purpose: string | undefined
    let filePayload: { name: string; mime: string; bytes: Uint8Array } | undefined
    try {
      const parts = req.parts()
      for await (const part of parts) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file') {
            throw new AppError(400, 'VALIDATION_ERROR', '上传字段必须为 file', [
              { field: part.fieldname, reason: 'unexpected_file_field' },
            ])
          }
          if (filePayload) {
            throw new AppError(400, 'VALIDATION_ERROR', '一次只能上传一个文件', [
              { field: 'file', reason: 'too_many_files' },
            ])
          }
          const bytes = await part.toBuffer()
          filePayload = { name: part.filename ?? '', mime: part.mimetype ?? '', bytes }
        } else if (part.fieldname === 'purpose') {
          purpose = String(part.value)
        }
      }
    } catch (err) {
      if (err instanceof AppError) throw err
      const mapped = mapMultipartError(err)
      if (mapped) throw mapped
      throw new AppError(400, 'VALIDATION_ERROR', '上传请求格式不正确', [
        { field: 'file', reason: 'invalid_multipart' },
      ])
    }
    if (purpose !== 'chat_attachment') {
      throw new AppError(400, 'VALIDATION_ERROR', '当前仅支持 purpose=chat_attachment', [
        { field: 'purpose', reason: purpose ? 'unsupported' : 'required' },
      ])
    }
    if (!filePayload) {
      throw new AppError(400, 'VALIDATION_ERROR', '请选择要上传的附件', [
        { field: 'file', reason: 'required' },
      ])
    }
    return this.files.uploadChatAttachment(userId, filePayload)
  }
}
