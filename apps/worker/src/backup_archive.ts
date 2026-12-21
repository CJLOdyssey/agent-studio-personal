import { createHash, randomUUID } from 'node:crypto'
import { fromBufferPromise, type Entry, type ZipFile } from 'yauzl'
import { ZipFile as YazlZipFile } from 'yazl'
import { z } from 'zod'
import {
  BACKUP_PRODUCT,
  BACKUP_SCHEMA_VERSION,
  MAX_ARCHIVE_COMPRESSION_RATIO,
  MAX_ARCHIVE_FILE_BYTES,
  MAX_ARCHIVE_FILES,
  MAX_ARCHIVE_RATIO_CHECK_BYTES,
  MAX_ARCHIVE_TOTAL_BYTES,
} from '@agentstudio/contracts'

export type ImportErrorCode =
  | 'IMPORT_INVALID_ARCHIVE'
  | 'IMPORT_UNSAFE_ARCHIVE'
  | 'IMPORT_ARCHIVE_TOO_LARGE'
  | 'IMPORT_TOO_MANY_FILES'
  | 'IMPORT_COMPRESSION_RATIO'
  | 'IMPORT_UNEXPECTED_ENTRY'
  | 'IMPORT_INVALID_MANIFEST'
  | 'IMPORT_UNSUPPORTED_VERSION'
  | 'IMPORT_DANGEROUS_CONTENT'
  | 'IMPORT_MEMORY_LIMIT'

export class ArchiveValidationError extends Error {
  constructor(
    readonly code: ImportErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'ArchiveValidationError'
  }
}

export interface ArchiveLimits {
  maxTotalBytes: number
  maxFileBytes: number
  maxFiles: number
  maxCompressionRatio: number
  ratioCheckThresholdBytes: number
}

export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = {
  maxTotalBytes: MAX_ARCHIVE_TOTAL_BYTES,
  maxFileBytes: MAX_ARCHIVE_FILE_BYTES,
  maxFiles: MAX_ARCHIVE_FILES,
  maxCompressionRatio: MAX_ARCHIVE_COMPRESSION_RATIO,
  ratioCheckThresholdBytes: MAX_ARCHIVE_RATIO_CHECK_BYTES,
}

export interface ZipEntryData {
  name: string
  data: Buffer
}

function unsafePathReason(name: string): string | null {
  if (!name || name.includes('\0')) return 'empty_or_nul'
  if (name.includes('\\')) return 'backslash'
  if (name.startsWith('/')) return 'absolute'
  if (/^[A-Za-z]:/.test(name)) return 'drive_letter'
  if (name.endsWith('/')) return 'directory'
  const segments = name.split('/')
  if (segments.some((segment) => segment === '..' || segment === '.' || segment === '')) {
    return 'traversal'
  }
  return null
}

function isSymlinkEntry(entry: Entry): boolean {
  const mode = (entry.externalFileAttributes >>> 16) & 0o170000
  return mode === 0o120000
}

function validateEntryHeader(
  entry: Entry,
  limits: ArchiveLimits,
  totalBytes: number,
  count: number,
) {
  const pathReason = unsafePathReason(entry.fileName)
  if (pathReason) {
    throw new ArchiveValidationError('IMPORT_UNSAFE_ARCHIVE', '压缩包包含不安全的文件路径')
  }
  if ((entry.generalPurposeBitFlag & 0x1) !== 0) {
    throw new ArchiveValidationError('IMPORT_UNSAFE_ARCHIVE', '不支持加密压缩包')
  }
  if (isSymlinkEntry(entry)) {
    throw new ArchiveValidationError('IMPORT_UNSAFE_ARCHIVE', '压缩包包含符号链接')
  }
  if (count > limits.maxFiles) {
    throw new ArchiveValidationError('IMPORT_TOO_MANY_FILES', '压缩包文件数量超过限制')
  }
  if (entry.uncompressedSize > limits.maxFileBytes) {
    throw new ArchiveValidationError('IMPORT_ARCHIVE_TOO_LARGE', '压缩包内单个文件超过大小限制')
  }
  if (totalBytes + entry.uncompressedSize > limits.maxTotalBytes) {
    throw new ArchiveValidationError('IMPORT_ARCHIVE_TOO_LARGE', '压缩包解压后总大小超过限制')
  }
  if (entry.uncompressedSize > limits.ratioCheckThresholdBytes) {
    const ratio =
      entry.compressedSize === 0
        ? Number.POSITIVE_INFINITY
        : entry.uncompressedSize / entry.compressedSize
    if (ratio > limits.maxCompressionRatio) {
      throw new ArchiveValidationError('IMPORT_COMPRESSION_RATIO', '压缩包压缩比异常')
    }
  }
}

function openEntryStream(zip: ZipFile, entry: Entry, limits: ArchiveLimits): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err || !stream) {
        reject(new ArchiveValidationError('IMPORT_INVALID_ARCHIVE', '无法读取压缩包内容'))
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      let settled = false
      const fail = (error: ArchiveValidationError) => {
        if (settled) return
        settled = true
        stream.destroy()
        reject(error)
      }
      stream.on('data', (chunk: Buffer) => {
        if (settled) return
        size += chunk.length
        if (size > limits.maxFileBytes || size > entry.uncompressedSize) {
          fail(
            new ArchiveValidationError('IMPORT_ARCHIVE_TOO_LARGE', '压缩包内单个文件超过大小限制'),
          )
          return
        }
        chunks.push(chunk)
      })
      stream.on('error', () => {
        fail(new ArchiveValidationError('IMPORT_INVALID_ARCHIVE', '压缩包内容损坏或校验失败'))
      })
      stream.on('end', () => {
        if (settled) return
        settled = true
        if (size !== entry.uncompressedSize) {
          reject(new ArchiveValidationError('IMPORT_INVALID_ARCHIVE', '压缩包内容长度异常'))
          return
        }
        resolve(Buffer.concat(chunks))
      })
    })
  })
}

function wrapZipError(error: unknown): ArchiveValidationError {
  if (error instanceof ArchiveValidationError) return error
  const message = error instanceof Error ? error.message : ''
  if (/invalid relative path|absolute path|invalid characters in fileName/i.test(message)) {
    return new ArchiveValidationError('IMPORT_UNSAFE_ARCHIVE', '压缩包包含不安全的文件路径')
  }
  return new ArchiveValidationError('IMPORT_INVALID_ARCHIVE', '压缩包内容损坏或校验失败')
}

/** Read all ZIP entries after enforcing path, symlink, encryption, size, count and ratio guards. */
export async function readSafeZipEntries(
  buffer: Buffer,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
): Promise<ZipEntryData[]> {
  let zip: ZipFile
  try {
    zip = await fromBufferPromise(buffer, {
      lazyEntries: true,
      decodeStrings: true,
      validateEntrySizes: true,
      strictFileNames: true,
    })
  } catch {
    throw new ArchiveValidationError('IMPORT_INVALID_ARCHIVE', '导入包不是有效的 ZIP 文件')
  }
  return new Promise((resolve, reject) => {
    const entries: ZipEntryData[] = []
    const seen = new Set<string>()
    let totalBytes = 0
    let settled = false
    const fail = (error: unknown) => {
      if (settled) return
      settled = true
      try {
        zip.close()
      } catch {
        // ignore close errors
      }
      reject(error instanceof ArchiveValidationError ? error : wrapZipError(error))
    }
    zip.on('error', (err) => fail(wrapZipError(err)))
    zip.on('end', () => {
      if (settled) return
      settled = true
      resolve(entries)
    })
    zip.on('entry', (entry: Entry) => {
      void (async () => {
        validateEntryHeader(entry, limits, totalBytes, entries.length + 1)
        if (seen.has(entry.fileName)) {
          throw new ArchiveValidationError('IMPORT_INVALID_ARCHIVE', '压缩包包含重复文件')
        }
        seen.add(entry.fileName)
        const data = await openEntryStream(zip, entry, limits)
        totalBytes += data.length
        if (totalBytes > limits.maxTotalBytes) {
          throw new ArchiveValidationError('IMPORT_ARCHIVE_TOO_LARGE', '压缩包解压后总大小超过限制')
        }
        entries.push({ name: entry.fileName, data })
        zip.readEntry()
      })().catch(fail)
    })
    zip.readEntry()
  })
}

const manifestSchema = z
  .object({
    product: z.literal(BACKUP_PRODUCT),
    schema_version: z.literal(BACKUP_SCHEMA_VERSION),
    bundle_id: z.string().uuid(),
    exported_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
    counts: z
      .object({
        account: z.number().int().nonnegative(),
        memories: z.number().int().nonnegative(),
      })
      .strict(),
    excluded: z.array(z.string()).optional(),
  })
  .strict()
export type BackupManifest = z.infer<typeof manifestSchema>

const accountFileSchema = z
  .object({
    schema_version: z.literal(BACKUP_SCHEMA_VERSION),
    account: z
      .object({
        status: z.enum(['active', 'pending_deletion']),
        created_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
        deletion_due_at: z
          .string()
          .refine((value) => Number.isFinite(Date.parse(value)))
          .nullable()
          .optional(),
        terms_version: z.string().nullable().optional(),
        privacy_version: z.string().nullable().optional(),
        ai_notice_version: z.string().nullable().optional(),
      })
      .strict(),
  })
  .strict()
export type AccountExport = z.infer<typeof accountFileSchema>

const memoriesFileSchema = z
  .object({
    schema_version: z.literal(BACKUP_SCHEMA_VERSION),
    items: z
      .array(
        z
          .object({
            id: z.string().uuid().optional(),
            content: z.string(),
            created_at: z.string().optional(),
            updated_at: z.string().optional(),
          })
          .strict(),
      )
      .max(200),
  })
  .strict()

const DANGEROUS_KEYS = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'api_key',
  'apikey',
  'api-key',
  'secret',
  'client_secret',
  'clientsecret',
  'access_token',
  'refresh_token',
  'password',
  'passwd',
  'credential',
  'credentials',
  'credential_ciphertext',
  'credential_hint',
  'authorization',
  'oauth_token',
  'private_key',
  'html',
  'raw_html',
])

const DANGEROUS_STRING_RE = /<\s*script\b|<\s*iframe\b|javascript\s*:|onerror\s*=|onload\s*=/i

/** Reject prototype-pollution keys, credential fields and script/HTML payloads recursively. */
export function assertNoDangerousJsonContent(value: unknown, path = 'root', depth = 0): void {
  if (depth > 50) {
    throw new ArchiveValidationError('IMPORT_DANGEROUS_CONTENT', 'JSON 结构嵌套过深')
  }
  if (typeof value === 'string') {
    if (DANGEROUS_STRING_RE.test(value)) {
      throw new ArchiveValidationError('IMPORT_DANGEROUS_CONTENT', '导入内容包含危险脚本字段')
    }
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      assertNoDangerousJsonContent(item, `${path}[${index}]`, depth + 1),
    )
    return
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(key.toLowerCase())) {
        throw new ArchiveValidationError('IMPORT_DANGEROUS_CONTENT', '导入内容包含危险或凭据字段')
      }
      assertNoDangerousJsonContent(child, `${path}.${key}`, depth + 1)
    }
  }
}

function parseJsonEntry<T>(
  entry: ZipEntryData,
  code: ImportErrorCode,
  schema: z.ZodType<T>,
  message: string,
): T {
  let raw: unknown
  try {
    raw = JSON.parse(entry.data.toString('utf8'))
  } catch {
    throw new ArchiveValidationError(code, message)
  }
  assertNoDangerousJsonContent(raw)
  const parsed = schema.safeParse(raw)
  if (!parsed.success) throw new ArchiveValidationError(code, message)
  return parsed.data
}

export interface ParsedBackupArchive {
  manifest: BackupManifest
  account: AccountExport | null
  memories: Array<{ content: string }>
}

/** Validate whitelist, manifest schema and JSON contents of a backup archive. */
export async function parseBackupArchive(
  buffer: Buffer,
  limits: ArchiveLimits = DEFAULT_ARCHIVE_LIMITS,
): Promise<ParsedBackupArchive> {
  const entries = await readSafeZipEntries(buffer, limits)
  const byName = new Map<string, ZipEntryData>()
  for (const entry of entries) {
    if (!['manifest.json', 'account.json', 'memories.json'].includes(entry.name)) {
      throw new ArchiveValidationError('IMPORT_UNEXPECTED_ENTRY', '导入包包含未允许的文件')
    }
    byName.set(entry.name, entry)
  }
  const manifestEntry = byName.get('manifest.json')
  if (!manifestEntry) {
    throw new ArchiveValidationError('IMPORT_INVALID_MANIFEST', '导入包缺少 manifest.json')
  }
  let manifestRaw: unknown
  try {
    manifestRaw = JSON.parse(manifestEntry.data.toString('utf8'))
  } catch {
    throw new ArchiveValidationError('IMPORT_INVALID_MANIFEST', 'manifest.json 不是有效 JSON')
  }
  assertNoDangerousJsonContent(manifestRaw)
  const versionCheck = z
    .object({ product: z.literal(BACKUP_PRODUCT), schema_version: z.number().int() })
    .passthrough()
    .safeParse(manifestRaw)
  if (versionCheck.success && versionCheck.data.schema_version !== BACKUP_SCHEMA_VERSION) {
    throw new ArchiveValidationError('IMPORT_UNSUPPORTED_VERSION', '不支持该备份包版本')
  }
  const manifestParsed = manifestSchema.safeParse(manifestRaw)
  if (!manifestParsed.success) {
    throw new ArchiveValidationError('IMPORT_INVALID_MANIFEST', 'manifest.json 校验失败')
  }
  const manifest = manifestParsed.data

  const accountEntry = byName.get('account.json')
  const account = accountEntry
    ? parseJsonEntry(
        accountEntry,
        'IMPORT_INVALID_ARCHIVE',
        accountFileSchema,
        'account.json 校验失败',
      )
    : null
  if ((account ? 1 : 0) !== manifest.counts.account) {
    throw new ArchiveValidationError('IMPORT_INVALID_MANIFEST', 'manifest.json 对象计数不一致')
  }

  const memoriesEntry = byName.get('memories.json')
  let memories: Array<{ content: string }> = []
  if (memoriesEntry) {
    const parsed = parseJsonEntry(
      memoriesEntry,
      'IMPORT_INVALID_ARCHIVE',
      memoriesFileSchema,
      'memories.json 校验失败',
    )
    memories = parsed.items.map((item) => {
      const content = item.content.trim()
      const length = [...content].length
      if (length < 3 || length > 120) {
        throw new ArchiveValidationError('IMPORT_INVALID_ARCHIVE', '记忆内容长度不符合要求')
      }
      return { content }
    })
  }
  if (memories.length !== manifest.counts.memories) {
    throw new ArchiveValidationError('IMPORT_INVALID_MANIFEST', 'manifest.json 对象计数不一致')
  }
  return { manifest, account, memories }
}

export interface ExportArchiveInput {
  exportedAt: Date
  account: AccountExport['account']
  memories: Array<{ id: string; content: string; created_at: string }>
}

export interface BuiltExportArchive {
  buffer: Buffer
  manifest: BackupManifest
  sha256: string
}

/** Build a schema_version=1 export ZIP containing only whitelisted, secret-free files. */
export async function buildExportArchive(input: ExportArchiveInput): Promise<BuiltExportArchive> {
  const manifest: BackupManifest = {
    product: BACKUP_PRODUCT,
    schema_version: BACKUP_SCHEMA_VERSION,
    bundle_id: randomUUID(),
    exported_at: input.exportedAt.toISOString(),
    counts: { account: 1, memories: input.memories.length },
    excluded: [
      'provider_credentials',
      'tool_mcp_credentials',
      'refresh_token_hashes',
      'verification_codes',
      'internal_logs',
      'other_users_data',
    ],
  }
  const accountDoc: AccountExport = {
    schema_version: BACKUP_SCHEMA_VERSION,
    account: input.account,
  }
  const memoriesDoc = {
    schema_version: BACKUP_SCHEMA_VERSION,
    items: input.memories.map((item) => ({
      id: item.id,
      content: item.content,
      created_at: item.created_at,
    })),
  }
  const files: Array<{ name: string; body: Buffer }> = [
    { name: 'manifest.json', body: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') },
    { name: 'account.json', body: Buffer.from(JSON.stringify(accountDoc, null, 2), 'utf8') },
    { name: 'memories.json', body: Buffer.from(JSON.stringify(memoriesDoc, null, 2), 'utf8') },
  ]
  const zip = new YazlZipFile()
  for (const file of files) {
    zip.addBuffer(file.body, file.name, {
      mtime: input.exportedAt,
      mode: 0o100644,
      compress: true,
    })
  }
  const buffer = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    zip.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk))
    zip.outputStream.on('error', reject)
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)))
    zip.end()
  })
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  return { buffer, manifest, sha256 }
}
