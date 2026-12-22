import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { ObjectStorage } from '../infra/object-storage.js'
import { AppError } from '../errors.js'
import {
  CHAT_ATTACHMENT_MAX_COUNT,
  decodeAttachmentText,
  fileExtension,
  sanitizeFileName,
  sha256Hex,
  validateChatAttachment,
} from './files_validation.js'

export interface FileView {
  id: string
  name: string
  purpose: 'chat_attachment'
  size: number
  mime: string
  created_at: string
}

export interface MessageAttachmentView {
  name: string
  size_bytes: number
  chars: number
  excerpt: string
}

interface FileRow {
  id: string
  original_name: string
  ext: string
  mime: string
  size_bytes: string | number
  object_key: string
  status: string
  created_at: Date
}

interface FilesServiceDeps {
  pool: Pool
  storage: ObjectStorage
}

export class FilesService {
  private readonly pool: Pool
  private readonly storage: ObjectStorage

  constructor(deps: FilesServiceDeps) {
    this.pool = deps.pool
    this.storage = deps.storage
  }

  private async withUserContext<T>(
    userId: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId])
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  async uploadChatAttachment(
    userId: string,
    input: { name: string; mime: string; bytes: Uint8Array },
  ): Promise<FileView> {
    const name = sanitizeFileName(input.name)
    const mime = input.mime.split(';')[0]?.trim().toLowerCase() || 'text/plain'
    const invalid = validateChatAttachment({ name, mime, bytes: input.bytes })
    if (invalid) {
      const status = invalid.code === 'FILE_TOO_LARGE' ? 413 : 400
      const code = invalid.code === 'FILE_TOO_LARGE' ? 'FILE_TOO_LARGE' : invalid.code
      throw new AppError(status, code, invalid.message, [
        { field: 'file', reason: invalid.code.toLowerCase() },
      ])
    }
    const ext = fileExtension(name)
    const fileId = randomUUID()
    const objectKey = `${userId}/chat_attachment/${fileId}`
    await this.storage.putBytes(objectKey, input.bytes, `${mime}; charset=utf-8`)
    try {
      const row = await this.withUserContext(userId, async (client) => {
        const inserted = await client.query<FileRow>(
          `INSERT INTO files
             (id, user_id, purpose, object_key, original_name, ext, mime, size_bytes, sha256, status)
           VALUES ($1, $2, 'chat_attachment', $3, $4, $5, $6, $7, $8, 'ready')
           RETURNING id, original_name, ext, mime, size_bytes, object_key, status, created_at`,
          [
            fileId,
            userId,
            objectKey,
            name,
            ext,
            mime,
            input.bytes.byteLength,
            sha256Hex(input.bytes),
          ],
        )
        return inserted.rows[0]!
      })
      return this.mapFile(row)
    } catch (err) {
      await this.storage.deleteObject(objectKey).catch(() => undefined)
      throw err
    }
  }

  async loadChatAttachments(userId: string, fileIds: string[]): Promise<MessageAttachmentView[]> {
    if (fileIds.length === 0) return []
    if (fileIds.length > CHAT_ATTACHMENT_MAX_COUNT) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `每条消息最多添加 ${CHAT_ATTACHMENT_MAX_COUNT} 个附件`,
        [{ field: 'attachment_file_ids', reason: 'too_many' }],
      )
    }
    const unique = new Set(fileIds)
    if (unique.size !== fileIds.length) {
      throw new AppError(400, 'VALIDATION_ERROR', '附件列表存在重复文件', [
        { field: 'attachment_file_ids', reason: 'duplicate' },
      ])
    }

    const rows = await this.withUserContext(userId, async (client) => {
      const res = await client.query<FileRow>(
        `SELECT id, original_name, ext, mime, size_bytes, object_key, status, created_at
         FROM files
         WHERE user_id = $1 AND id = ANY($2::uuid[]) AND purpose = 'chat_attachment'
           AND status = 'ready'`,
        [userId, fileIds],
      )
      return res.rows
    })
    const byId = new Map(rows.map((row) => [row.id, row]))
    const ordered = fileIds.map((id) => byId.get(id))
    if (ordered.some((row) => !row)) {
      throw new AppError(400, 'VALIDATION_ERROR', '附件不存在、已失效或无权访问，请重新上传', [
        { field: 'attachment_file_ids', reason: 'attachment_unavailable' },
      ])
    }

    return Promise.all(
      ordered.map(async (row) => {
        const file = row!
        let bytes: Uint8Array
        try {
          bytes = await this.storage.getBytes(file.object_key)
        } catch {
          throw new AppError(400, 'VALIDATION_ERROR', '附件读取失败，请重新上传', [
            { field: 'attachment_file_ids', reason: 'attachment_unreadable' },
          ])
        }
        const invalid = validateChatAttachment({
          name: file.original_name,
          mime: file.mime,
          bytes,
        })
        if (invalid) {
          throw new AppError(400, 'VALIDATION_ERROR', invalid.message, [
            { field: 'attachment_file_ids', reason: 'attachment_unreadable' },
          ])
        }
        const decoded = decodeAttachmentText(bytes)
        if (decoded.text.trim().length === 0) {
          throw new AppError(400, 'VALIDATION_ERROR', '附件内容为空，无法作为对话上下文', [
            { field: 'attachment_file_ids', reason: 'attachment_empty' },
          ])
        }
        return {
          name: file.original_name,
          size_bytes: bytes.byteLength,
          chars: decoded.chars,
          excerpt: decoded.excerpt,
        }
      }),
    )
  }

  private mapFile(row: FileRow): FileView {
    return {
      id: row.id,
      name: row.original_name,
      purpose: 'chat_attachment',
      size: Number(row.size_bytes),
      mime: row.mime,
      created_at:
        row.created_at instanceof Date
          ? row.created_at.toISOString()
          : new Date(row.created_at).toISOString(),
    }
  }
}
