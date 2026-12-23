import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Controller, Get, Inject, Param, Post, Req, Res } from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'
import '@fastify/multipart'
import { AUTH_SERVICE } from '../auth/auth.controller.js'
import type { AuthService } from '../auth/auth.service.js'
import { MAX_ARCHIVE_TOTAL_BYTES } from '@agentstudio/contracts'
import { AppError } from '../errors.js'
import { CHAT_ATTACHMENT_MAX_BYTES } from './files_validation.js'
import type { FilesService } from './files_service.js'

export const FILES_SERVICE = 'FILES_SERVICE'

const UPLOAD_HEAD_BYTES = 8192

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
    return new AppError(413, 'FILE_TOO_LARGE', '文件超过当前大小上限。', [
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

class UploadLimitExceededError extends Error {
  constructor() {
    super('upload size limit exceeded')
    this.name = 'UploadLimitExceededError'
  }
}

interface SpooledFile {
  name: string
  mime: string
  tempPath: string
  sizeBytes: number
  sha256: string
  head: Uint8Array
}

class MeterTransform extends Transform {
  private readonly hash = createHash('sha256')
  private readonly headBuffer = Buffer.allocUnsafe(UPLOAD_HEAD_BYTES)
  private headLength = 0
  sizeBytes = 0

  constructor(private readonly maxBytes: number) {
    super()
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null, data?: Buffer) => void,
  ): void {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    this.sizeBytes += bytes.byteLength
    if (this.sizeBytes > this.maxBytes) {
      callback(new UploadLimitExceededError())
      return
    }
    const remaining = UPLOAD_HEAD_BYTES - this.headLength
    if (remaining > 0) {
      const take = Math.min(remaining, bytes.byteLength)
      bytes.copy(this.headBuffer, this.headLength, 0, take)
      this.headLength += take
    }
    this.hash.update(bytes)
    callback(null, bytes)
  }

  head(): Uint8Array {
    return Buffer.from(this.headBuffer.subarray(0, this.headLength))
  }

  digest(): string {
    return this.hash.digest('hex')
  }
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
    const hardLimit = Math.max(
      this.files.kbDocumentMaxBytes,
      CHAT_ATTACHMENT_MAX_BYTES,
      MAX_ARCHIVE_TOTAL_BYTES,
    )
    let purpose: string | undefined
    let spooled: SpooledFile | undefined
    let tempDir: string | undefined
    try {
      try {
        const parts = req.parts({
          limits: { fileSize: hardLimit, files: 1, fields: 5, parts: 10 },
        })
        for await (const part of parts) {
          if (part.type === 'file') {
            if (part.fieldname !== 'file') {
              part.file.resume()
              throw new AppError(400, 'VALIDATION_ERROR', '上传字段必须为 file', [
                { field: part.fieldname, reason: 'unexpected_file_field' },
              ])
            }
            if (spooled) {
              part.file.resume()
              throw new AppError(400, 'VALIDATION_ERROR', '一次只能上传一个文件', [
                { field: 'file', reason: 'too_many_files' },
              ])
            }
            const effectiveLimit =
              purpose === 'backup'
                ? MAX_ARCHIVE_TOTAL_BYTES
                : purpose === 'kb_document'
                  ? this.files.kbDocumentMaxBytes
                  : purpose === 'chat_attachment' || purpose === 'project_file'
                    ? CHAT_ATTACHMENT_MAX_BYTES
                    : hardLimit
            tempDir = await mkdtemp(path.join(tmpdir(), 'agentstudio-upload-'))
            const tempPath = path.join(tempDir, 'upload.bin')
            const meter = new MeterTransform(effectiveLimit)
            try {
              await pipeline(part.file, meter, createWriteStream(tempPath, { mode: 0o600 }))
            } catch (err) {
              if (err instanceof UploadLimitExceededError) {
                if (purpose === 'chat_attachment') {
                  throw new AppError(413, 'FILE_TOO_LARGE', '单个附件不能超过 512 KB。', [
                    { field: 'file', reason: 'too_large' },
                  ])
                }
                if (purpose === 'project_file') {
                  throw new AppError(413, 'FILE_TOO_LARGE', '单个项目资料不能超过 512 KB。', [
                    { field: 'file', reason: 'too_large' },
                  ])
                }
                if (purpose === 'backup') {
                  throw new AppError(413, 'FILE_TOO_LARGE', '备份包不能超过 200 MB。', [
                    { field: 'file', reason: 'too_large' },
                  ])
                }
                if (purpose === 'kb_document') {
                  const mb = Math.max(1, Math.round(this.files.kbDocumentMaxBytes / (1024 * 1024)))
                  throw new AppError(
                    413,
                    'FILE_TOO_LARGE',
                    `单个知识库文档不能超过当前上限（${mb} MB）。`,
                    [{ field: 'file', reason: 'too_large' }],
                  )
                }
                throw new AppError(413, 'FILE_TOO_LARGE', '文件超过当前大小上限。', [
                  { field: 'file', reason: 'too_large' },
                ])
              }
              throw err
            }
            spooled = {
              name: part.filename ?? '',
              mime: part.mimetype ?? '',
              tempPath,
              sizeBytes: meter.sizeBytes,
              sha256: meter.digest(),
              head: meter.head(),
            }
          } else if (part.fieldname === 'purpose') {
            purpose = String(part.value).trim()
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
      if (
        purpose !== 'chat_attachment' &&
        purpose !== 'kb_document' &&
        purpose !== 'project_file' &&
        purpose !== 'backup'
      ) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          '当前支持 purpose=chat_attachment、kb_document、project_file 或 backup',
          [{ field: 'purpose', reason: purpose ? 'unsupported' : 'required' }],
        )
      }
      if (!spooled) {
        throw new AppError(400, 'VALIDATION_ERROR', '请选择要上传的文件', [
          { field: 'file', reason: 'required' },
        ])
      }
      if (purpose === 'backup') {
        return await this.files.uploadBackup(userId, {
          name: spooled.name,
          mime: spooled.mime,
          tempPath: spooled.tempPath,
          sizeBytes: spooled.sizeBytes,
          sha256: spooled.sha256,
          head: spooled.head,
        })
      }
      if (purpose === 'chat_attachment' || purpose === 'project_file') {
        if (spooled.sizeBytes > CHAT_ATTACHMENT_MAX_BYTES) {
          throw new AppError(
            413,
            'FILE_TOO_LARGE',
            purpose === 'project_file'
              ? '单个项目资料不能超过 512 KB。'
              : '单个附件不能超过 512 KB。',
            [{ field: 'file', reason: 'too_large' }],
          )
        }
        const bytes = await readFile(spooled.tempPath)
        if (purpose === 'project_file') {
          return await this.files.uploadProjectFile(userId, {
            name: spooled.name,
            mime: spooled.mime,
            bytes,
          })
        }
        return await this.files.uploadChatAttachment(userId, {
          name: spooled.name,
          mime: spooled.mime,
          bytes,
        })
      }
      return await this.files.uploadKbDocument(userId, {
        name: spooled.name,
        mime: spooled.mime,
        tempPath: spooled.tempPath,
        sizeBytes: spooled.sizeBytes,
        sha256: spooled.sha256,
        head: spooled.head,
      })
    } finally {
      if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  @Get('files/:id/download')
  async download(@Param('id') id: string, @Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    const { userId } = await this.auth.authenticate(extractBearer(req))
    const url = await this.files.getDownloadUrl(userId, id)
    return reply.status(302).header('Location', url).header('Cache-Control', 'no-store').send()
  }
}
