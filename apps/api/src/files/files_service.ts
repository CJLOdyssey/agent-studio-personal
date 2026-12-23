import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import type { Pool, PoolClient } from 'pg'
import { MAX_ARCHIVE_TOTAL_BYTES } from '@agentstudio/contracts'
import type { ObjectStorage } from '../infra/object-storage.js'
import { AppError } from '../errors.js'
import {
  KB_DOCUMENT_MAX_BYTES_HARD,
  normalizeMime,
  validateKbDocumentUpload,
} from '../kb/kb_validation.js'
import {
  CHAT_ATTACHMENT_MAX_COUNT,
  decodeAttachmentText,
  fileExtension,
  sanitizeFileName,
  sha256Hex,
  validateChatAttachment,
  validateProjectFileUpload,
} from './files_validation.js'

export interface FileView {
  id: string
  name: string
  purpose: 'chat_attachment' | 'kb_document' | 'project_file' | 'backup'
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
  purpose: string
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
  kbDocumentMaxBytes?: number
  uploadQuotaBytes?: number
}

const DOWNLOAD_URL_TTL_SECONDS = 300
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class FilesService {
  private readonly pool: Pool
  private readonly storage: ObjectStorage
  readonly kbDocumentMaxBytes: number
  private readonly uploadQuotaBytes: number

  constructor(deps: FilesServiceDeps) {
    this.pool = deps.pool
    this.storage = deps.storage
    this.kbDocumentMaxBytes = deps.kbDocumentMaxBytes ?? KB_DOCUMENT_MAX_BYTES_HARD
    this.uploadQuotaBytes = deps.uploadQuotaBytes ?? 53_687_091_200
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

  private quotaExceeded(): AppError {
    return new AppError(403, 'FORBIDDEN', '上传空间已满，请清理不需要的文件后重试。', [
      { field: 'file', reason: 'quota_exceeded' },
    ])
  }

  private async checkQuotaInTx(client: PoolClient, userId: string, incomingBytes: number) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `upload_quota:${userId}`,
    ])
    const result = await client.query<{ used: string }>(
      `SELECT COALESCE(SUM(size_bytes), 0)::text AS used
       FROM files
       WHERE user_id = $1
         AND status IN ('uploading', 'ready')
         AND purpose IN ('kb_document', 'project_file', 'chat_attachment')`,
      [userId],
    )
    const used = Number(result.rows[0]?.used ?? 0)
    if (used + incomingBytes > this.uploadQuotaBytes) throw this.quotaExceeded()
  }

  private async precheckQuota(userId: string, incomingBytes: number): Promise<void> {
    const used = await this.withUserContext(userId, async (client) => {
      const result = await client.query<{ used: string }>(
        `SELECT COALESCE(SUM(size_bytes), 0)::text AS used
         FROM files
         WHERE user_id = $1
           AND status IN ('uploading', 'ready')
           AND purpose IN ('kb_document', 'project_file', 'chat_attachment')`,
        [userId],
      )
      return Number(result.rows[0]?.used ?? 0)
    })
    if (used + incomingBytes > this.uploadQuotaBytes) throw this.quotaExceeded()
  }

  private validationErrorToAppError(invalid: { code: string; message: string }): AppError {
    const isTooLarge = invalid.code === 'FILE_TOO_LARGE'
    return new AppError(isTooLarge ? 413 : 400, invalid.code, invalid.message, [
      { field: 'file', reason: invalid.code.toLowerCase() },
    ])
  }

  async uploadChatAttachment(
    userId: string,
    input: { name: string; mime: string; bytes: Uint8Array },
  ): Promise<FileView> {
    const name = sanitizeFileName(input.name)
    const mime = normalizeMime(input.mime)
    const invalid = validateChatAttachment({ name, mime, bytes: input.bytes })
    if (invalid) throw this.validationErrorToAppError(invalid)
    await this.precheckQuota(userId, input.bytes.byteLength)
    const ext = fileExtension(name)
    const fileId = randomUUID()
    const objectKey = `${userId}/chat_attachment/${fileId}`
    await this.storage.putBytes(objectKey, input.bytes, `${mime}; charset=utf-8`)
    try {
      const row = await this.withUserContext(userId, async (client) => {
        await this.checkQuotaInTx(client, userId, input.bytes.byteLength)
        const inserted = await client.query<FileRow>(
          `INSERT INTO files
             (id, user_id, purpose, object_key, original_name, ext, mime, size_bytes, sha256, status)
           VALUES ($1, $2, 'chat_attachment', $3, $4, $5, $6, $7, $8, 'ready')
           RETURNING id, purpose, original_name, ext, mime, size_bytes, object_key, status, created_at`,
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

  async uploadProjectFile(
    userId: string,
    input: { name: string; mime: string; bytes: Uint8Array },
  ): Promise<FileView> {
    const name = sanitizeFileName(input.name)
    const mime = normalizeMime(input.mime)
    const invalid = validateProjectFileUpload({ name, mime, bytes: input.bytes })
    if (invalid) throw this.validationErrorToAppError(invalid)
    await this.precheckQuota(userId, input.bytes.byteLength)
    const ext = fileExtension(name)
    const fileId = randomUUID()
    const objectKey = `${userId}/project_file/${fileId}`
    const contentType = mime.startsWith('text/') ? `${mime}; charset=utf-8` : mime
    await this.storage.putBytes(objectKey, input.bytes, contentType)
    try {
      const row = await this.withUserContext(userId, async (client) => {
        await this.checkQuotaInTx(client, userId, input.bytes.byteLength)
        const inserted = await client.query<FileRow>(
          `INSERT INTO files
             (id, user_id, purpose, object_key, original_name, ext, mime, size_bytes, sha256, status)
           VALUES ($1, $2, 'project_file', $3, $4, $5, $6, $7, $8, 'ready')
           RETURNING id, purpose, original_name, ext, mime, size_bytes, object_key, status, created_at`,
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

  async uploadKbDocument(
    userId: string,
    input: {
      name: string
      mime: string
      tempPath: string
      sizeBytes: number
      sha256: string
      head: Uint8Array
    },
  ): Promise<FileView> {
    const name = sanitizeFileName(input.name)
    const mime = normalizeMime(input.mime)
    const ext = fileExtension(name)
    const invalid = validateKbDocumentUpload({
      name,
      mime,
      sizeBytes: input.sizeBytes,
      head: input.head,
      maxBytes: this.kbDocumentMaxBytes,
    })
    if (invalid) throw this.validationErrorToAppError(invalid)
    await this.precheckQuota(userId, input.sizeBytes)
    const fileId = randomUUID()
    const objectKey = `${userId}/kb_document/${fileId}`
    const contentType = mime.startsWith('text/') ? `${mime}; charset=utf-8` : mime
    await this.storage.putStream(
      objectKey,
      createReadStream(input.tempPath),
      contentType,
      input.sizeBytes,
    )
    try {
      const row = await this.withUserContext(userId, async (client) => {
        await this.checkQuotaInTx(client, userId, input.sizeBytes)
        const inserted = await client.query<FileRow>(
          `INSERT INTO files
             (id, user_id, purpose, object_key, original_name, ext, mime, size_bytes, sha256, status)
           VALUES ($1, $2, 'kb_document', $3, $4, $5, $6, $7, $8, 'ready')
           RETURNING id, purpose, original_name, ext, mime, size_bytes, object_key, status, created_at`,
          [fileId, userId, objectKey, name, ext, mime, input.sizeBytes, input.sha256],
        )
        return inserted.rows[0]!
      })
      return this.mapFile(row)
    } catch (err) {
      await this.storage.deleteObject(objectKey).catch(() => undefined)
      throw err
    }
  }

  async uploadBackup(
    userId: string,
    input: {
      name: string
      mime: string
      tempPath: string
      sizeBytes: number
      sha256: string
      head: Uint8Array
    },
  ): Promise<FileView> {
    const name = sanitizeFileName(input.name)
    const ext = fileExtension(name)
    if (ext !== 'zip') {
      throw new AppError(400, 'VALIDATION_ERROR', '导入备份仅支持 ZIP 文件', [
        { field: 'file', reason: 'unsupported_type' },
      ])
    }
    if (input.sizeBytes <= 0) {
      throw new AppError(400, 'VALIDATION_ERROR', '备份文件不能为空', [
        { field: 'file', reason: 'empty' },
      ])
    }
    if (input.sizeBytes > MAX_ARCHIVE_TOTAL_BYTES) {
      throw new AppError(413, 'FILE_TOO_LARGE', '备份包不能超过 200 MB。', [
        { field: 'file', reason: 'too_large' },
      ])
    }
    const isZipSignature =
      input.head.length >= 4 && input.head[0] === 0x50 && input.head[1] === 0x4b
    if (!isZipSignature) {
      throw new AppError(400, 'VALIDATION_ERROR', '备份文件不是有效的 ZIP 压缩包', [
        { field: 'file', reason: 'invalid_archive' },
      ])
    }
    const fileId = randomUUID()
    const objectKey = `${userId}/backup/${fileId}`
    await this.storage.putStream(
      objectKey,
      createReadStream(input.tempPath),
      'application/zip',
      input.sizeBytes,
    )
    try {
      const row = await this.withUserContext(userId, async (client) => {
        const inserted = await client.query<FileRow>(
          `INSERT INTO files
             (id, user_id, purpose, object_key, original_name, ext, mime, size_bytes, sha256, status, expires_at)
           VALUES ($1, $2, 'backup', $3, $4, 'zip', 'application/zip', $5, $6, 'ready', now() + interval '24 hours')
           RETURNING id, purpose, original_name, ext, mime, size_bytes, object_key, status, created_at`,
          [fileId, userId, objectKey, name, input.sizeBytes, input.sha256],
        )
        return inserted.rows[0]!
      })
      return this.mapFile(row)
    } catch (err) {
      await this.storage.deleteObject(objectKey).catch(() => undefined)
      throw err
    }
  }

  async getDownloadUrl(userId: string, fileId: string): Promise<string> {
    if (!UUID_RE.test(fileId)) {
      throw new AppError(404, 'NOT_FOUND', '文件不存在或无权访问')
    }
    const row = await this.withUserContext(userId, async (client) => {
      const result = await client.query<{ object_key: string }>(
        `SELECT object_key
         FROM files
         WHERE id = $1 AND user_id = $2 AND status = 'ready'`,
        [fileId, userId],
      )
      return result.rows[0]
    })
    if (!row) throw new AppError(404, 'NOT_FOUND', '文件不存在或无权访问')
    return this.storage.presignedGetUrl(row.object_key, DOWNLOAD_URL_TTL_SECONDS)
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
        `SELECT id, purpose, original_name, ext, mime, size_bytes, object_key, status, created_at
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
      purpose: row.purpose as FileView['purpose'],
      size: Number(row.size_bytes),
      mime: row.mime,
      created_at:
        row.created_at instanceof Date
          ? row.created_at.toISOString()
          : new Date(row.created_at).toISOString(),
    }
  }
}
