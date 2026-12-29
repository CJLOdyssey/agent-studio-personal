import { createHash } from 'node:crypto'
import type { Logger } from 'pino'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import type { ObjectStorage } from '../infra/object-storage.js'
import {
  buildSearchTsv,
  estimateTokens,
  selectByTokenBudget,
  type AppConfig,
  type DnsLookupFn,
  type EmbeddingTransport,
  type RerankTransport,
} from '@agentstudio/platform'
import { KbEmbeddingService } from './kb_embedding.js'
import { KbRerankService } from './kb_rerank.js'
import { QueryRewriteService } from './query_rewrite.js'
import { KbRetrievalService, vectorLiteral, type SearchTestRerankStatus } from './kb_retrieval.js'
import {
  isKbImageExtension,
  isUuid,
  nextDocumentName,
  normalizeDocumentName,
  validateFolderName,
  validateKbName,
} from './kb_validation.js'
import {
  DEFAULT_SEARCH_CONFIG,
  mergeSearchConfig,
  normalizeSearchConfig,
  searchConfigUpdateSchema,
  type SearchConfigData,
} from './search_config.js'
import {
  WebsiteFetchError,
  WEBSITE_MAX_SITES_PER_REQUEST,
  fetchWebsitePage,
  normalizeWebsiteKeyLoose,
  websiteDocumentName,
  type WebsiteRequestFn,
} from './kb_website.js'

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,64}$/

/** 模板 CSV 导入的体积上限（契约：≤10MB，行数上限由解析阶段按 10000 行校验）。 */
const CSV_IMPORT_MAX_BYTES = 10 * 1024 * 1024

export type TemplateImportVariant = 'csv' | 'bulk'

/** 校验模板导入文件（仅扩展名与体积）；返回错误消息或 null。 */
export function templateImportFileError(
  originalName: string,
  sizeBytes: number,
  variant: TemplateImportVariant,
): string | null {
  const lowerName = originalName.toLowerCase()
  const allowed = variant === 'csv' ? ['.csv'] : ['.csv', '.xlsx']
  if (!allowed.some((ext) => lowerName.endsWith(ext))) {
    return variant === 'csv' ? '模板导入仅支持 CSV 文件' : '模版导入仅支持 CSV 或 XLSX 文件'
  }
  if (sizeBytes > CSV_IMPORT_MAX_BYTES) return '模板文件不得超过 10MB'
  return null
}

const createKbSchema = z
  .object({
    name: z.string().max(200),
    description: z.string().max(400).nullable().optional(),
    folder_id: z.string().uuid().nullable().optional(),
    embedding_model_id: z.string().uuid(),
    agent_model_id: z.string().uuid().nullable().optional(),
    vlm_model_id: z.string().uuid().nullable().optional(),
  })
  .strict()

const createFolderSchema = z
  .object({
    name: z.string().max(400),
    description: z.string().max(400).nullable().optional(),
  })
  .strict()

const updateFolderSchema = z
  .object({
    name: z.string().max(400).optional(),
    description: z.string().max(400).nullable().optional(),
  })
  .strict()
  .refine((value) => value.name !== undefined || value.description !== undefined, {
    message: '至少提供一个可更新字段',
  })

const updateKbSchema = z
  .object({
    name: z.string().max(200).optional(),
    description: z.string().max(400).nullable().optional(),
    folder_id: z.string().uuid().nullable().optional(),
    qa_prompt: z.string().max(2000).nullable().optional(),
    agent_model_id: z.string().uuid().nullable().optional(),
    vlm_model_id: z.string().uuid().nullable().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.name !== undefined ||
      value.description !== undefined ||
      value.folder_id !== undefined ||
      value.qa_prompt !== undefined ||
      value.agent_model_id !== undefined ||
      value.vlm_model_id !== undefined,
    { message: '至少提供一个可更新字段' },
  )

const createDocumentSchema = z
  .object({
    file_id: z.string().uuid(),
    name: z.string().max(400).optional(),
    chunk_mode: z.enum(['auto', 'custom', 'qa']).optional(),
    chunk_size: z.number().int().optional(),
    chunk_overlap: z.number().int().optional(),
  })
  .strict()

const reindexSchema = z
  .object({
    embedding_model_id: z.string().uuid(),
    confirm: z.boolean().optional(),
  })
  .strict()

export const KB_IMAGE_DATASET_MAX_FILES = 20
export const KB_EXPORT_CONTENTS = ['chunks', 'original'] as const
export type KbExportContent = (typeof KB_EXPORT_CONTENTS)[number]

export const imageDatasetSchema = z
  .object({
    file_ids: z.array(z.string().uuid()).min(1).max(KB_IMAGE_DATASET_MAX_FILES),
    folder_id: z.string().uuid().nullable().optional(),
  })
  .strict()

export const kbExportSchema = z
  .object({
    contents: z.array(z.enum(KB_EXPORT_CONTENTS)).min(1).max(KB_EXPORT_CONTENTS.length).optional(),
  })
  .strict()

export function normalizeKbExportContents(
  input: readonly KbExportContent[] | undefined,
): KbExportContent[] {
  const wanted = new Set(input ?? KB_EXPORT_CONTENTS)
  return KB_EXPORT_CONTENTS.filter((item) => wanted.has(item))
}

const websiteSiteInputSchema = z
  .object({
    url: z.string().trim().min(1).max(2048),
    selector: z.string().trim().max(200).nullable().optional(),
  })
  .strict()

export const websiteSyncSchema = z
  .object({
    url: z.string().trim().min(1).max(2048).optional(),
    selector: z.string().trim().max(200).nullable().optional(),
    sites: z.array(websiteSiteInputSchema).min(1).max(WEBSITE_MAX_SITES_PER_REQUEST).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasSingle = value.url !== undefined
    const hasSites = value.sites !== undefined
    if (hasSingle === hasSites) {
      ctx.addIssue({
        code: 'custom',
        path: ['url'],
        message: hasSingle ? 'url 与 sites 不能同时提供' : '请提供 url 或 sites',
      })
    }
  })

export interface WebsiteSiteView {
  id: string
  kb_id: string
  url: string
  normalized_url: string
  selector: string | null
  document_id: string | null
  last_status: 'synced' | 'unchanged' | 'empty' | 'failed' | null
  last_error_code: string | null
  last_error_message: string | null
  last_attempt_at: string | null
  last_synced_at: string | null
  created_at: string
  updated_at: string
}

export type WebsiteSyncStatus = 'synced' | 'unchanged' | 'empty' | 'failed'

export interface WebsiteSyncItemView {
  url: string
  normalized_url: string
  status: WebsiteSyncStatus
  document_id: string | null
  content_hash: string | null
  title: string | null
  message: string | null
  error_code: string | null
  retryable: boolean
}

interface WebsiteSiteRow {
  id: string
  kb_id: string
  url: string
  normalized_url: string
  selector: string | null
  document_id: string | null
  last_status: WebsiteSiteView['last_status']
  last_error_code: string | null
  last_error_message: string | null
  last_attempt_at: Date | null
  last_synced_at: Date | null
  created_at: Date
  updated_at: Date
}

const WEBSITE_SITE_COLUMNS = `
  id, kb_id, url, normalized_url, selector, document_id, last_status,
  last_error_code, last_error_message, last_attempt_at, last_synced_at,
  created_at, updated_at`

function mapWebsiteSite(row: WebsiteSiteRow): WebsiteSiteView {
  return {
    id: row.id,
    kb_id: row.kb_id,
    url: row.url,
    normalized_url: row.normalized_url,
    selector: row.selector,
    document_id: row.document_id,
    last_status: row.last_status,
    last_error_code: row.last_error_code,
    last_error_message: row.last_error_message,
    last_attempt_at: row.last_attempt_at ? iso(row.last_attempt_at) : null,
    last_synced_at: row.last_synced_at ? iso(row.last_synced_at) : null,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

const chunkContentSchema = z.object({ content: z.string() }).strict()

const insertChunkSchema = z
  .object({
    after_seq: z.number().int().min(1).optional(),
    content: z.string(),
  })
  .strict()

const searchTestSchema = z.object({ query: z.string().min(1).max(512) }).strict()

const moveDocumentSchema = z
  .object({
    target_kb_id: z.string().uuid(),
  })
  .strict()

const updateDocumentSchema = z
  .object({
    name: z.string().max(400).optional(),
    enabled: z.boolean().optional(),
    folder_id: z.string().uuid().nullable().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.name !== undefined || value.enabled !== undefined || value.folder_id !== undefined,
    { message: '至少提供一个可更新字段' },
  )

export const BLANK_DOCUMENT_MAX_CHARS = 200_000
export const DOC_FOLDER_NAME_MAX_CHARS = 30

export const blankDocumentSchema = z
  .object({
    name: z.string().max(400).optional(),
    content: z.string().min(1).max(BLANK_DOCUMENT_MAX_CHARS),
  })
  .strict()

export function normalizeBlankDocumentName(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return '空白文档'
  if (hasControlChars(trimmed)) {
    throw new AppError(400, 'VALIDATION_ERROR', '文档名称不能包含控制字符', [
      { field: 'name', reason: 'invalid' },
    ])
  }
  if (Array.from(trimmed).length > 80) {
    throw new AppError(400, 'VALIDATION_ERROR', '文档名称不能超过 80 个字符', [
      { field: 'name', reason: 'too_long' },
    ])
  }
  return trimmed
}

export const createDocFolderSchema = z.object({ name: z.string().max(400) }).strict()
export const updateDocFolderSchema = z.object({ name: z.string().max(400) }).strict()

export function normalizeDocFolderName(raw: string): string {
  const trimmed = raw.trim()
  if (hasControlChars(trimmed)) {
    throw new AppError(400, 'VALIDATION_ERROR', '文件夹名称不能包含控制字符', [
      { field: 'name', reason: 'invalid' },
    ])
  }
  if (trimmed.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', '文件夹名称不能为空', [
      { field: 'name', reason: 'blank' },
    ])
  }
  if (Array.from(trimmed).length > DOC_FOLDER_NAME_MAX_CHARS) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `文件夹名称不能超过 ${DOC_FOLDER_NAME_MAX_CHARS} 个字符`,
      [{ field: 'name', reason: 'too_long' }],
    )
  }
  return trimmed
}

function mapDocFolder(row: KbDocFolderRow): KbDocFolderView {
  return {
    id: row.id,
    name: row.name,
    doc_count: Number(row.doc_count),
    created_at: iso(row.created_at),
  }
}

export interface RequestContext {
  requestId: string
  ip?: string
  userAgent?: string
}

export interface KbTestHistoryView {
  id: string
  query: string
  duration_ms: number
  created_at: string
}

export interface KBFolderView {
  id: string
  name: string
  description: string | null
  kb_count: number
  created_at: string
}

interface KBFolderRow {
  id: string
  name: string
  description: string | null
  kb_count: number
  created_at: Date | string
}

export interface KbDocFolderView {
  id: string
  name: string
  doc_count: number
  created_at: string
}

interface KbDocFolderRow {
  id: string
  name: string
  doc_count: number | string
  created_at: Date | string
}

export interface KnowledgeBaseView {
  id: string
  name: string
  description: string | null
  folder_id: string | null
  qa_prompt: string | null
  embedding_model_id: string
  agent_model_id: string | null
  vlm_model_id: string | null
  status: 'ready' | 'reindexing'
  reindex_from_model_id: string | null
  reindex_job_id: string | null
  document_count: number
  chunk_count: number
  agent_count: number
  created_at: string
  updated_at: string
}

export interface DocumentView {
  id: string
  kb_id: string
  folder_id: string | null
  name: string
  file_id: string | null
  size_bytes: number
  source_type: 'upload' | 'blank' | 'csv_import' | 'backup_import' | 'website'
  status: 'pending' | 'processing' | 'indexed' | 'failed'
  enabled: boolean
  chunk_mode: 'auto' | 'custom' | 'qa'
  chunk_size: number | null
  chunk_overlap: number | null
  pdf_parse_mode: 'text' | 'vlm'
  title_in_index: boolean
  chunk_count: number
  char_count: number
  error_code: string | null
  error_message: string | null
  progress: number
  generation: number
  created_at: string
  updated_at: string
}

export interface ChunkView {
  id: string
  document_id: string
  seq: number
  content: string
  token_count: number
  enabled: boolean
  embedding_model_id: string
  embedding_dim: number
  metadata: Record<string, unknown> | null
  created_at: string
  updated_at: string
}

interface ChunkRow {
  id: string
  document_id: string
  seq: number
  content: string
  token_count: number
  enabled: boolean
  embedding_model_id: string
  embedding_dim: number
  metadata: Record<string, unknown> | null
  created_at: Date
  updated_at: Date
}

export interface JobView {
  id: string
  type: string
  status: string
  progress: number
  attempt: number
  max_attempts: number
  run_after: string
  started_at: string | null
  finished_at: string | null
  error_code: string | null
  error_message: string | null
  result: Record<string, unknown> | null
  created_at: string
  updated_at: string
}

interface JobRow {
  id: string
  type: string
  status: string
  progress: number
  attempt: number
  max_attempts: number
  run_after: Date
  started_at: Date | null
  finished_at: Date | null
  error_code: string | null
  error_message: string | null
  result: Record<string, unknown> | null
  created_at: Date
  updated_at: Date
}

export interface SearchTestItem {
  chunk_id: string
  doc_id: string
  doc_name: string
  seq: number
  score: number
  score_detail: Record<string, unknown>
  content: string
}

export interface SearchTestResult {
  duration_ms: number
  items: SearchTestItem[]
  rerank?: SearchTestRerankStatus
  query_rewritten?: boolean
  effective_query?: string
  query_rewrite_error_code?: string | null
  query_rewrite_model_id?: string | null
}

export interface SearchConfigView extends SearchConfigData {
  updated_at: string
}

interface KnowledgeBaseRow {
  id: string
  name: string
  description: string | null
  folder_id: string | null
  qa_prompt: string | null
  embedding_model_id: string
  agent_model_id: string | null
  vlm_model_id: string | null
  status: 'ready' | 'reindexing'
  reindex_from_model_id: string | null
  reindex_job_id: string | null
  document_count: number | string
  chunk_count: number | string
  agent_count: number | string
  created_at: Date
  updated_at: Date
}

interface DocumentRow {
  id: string
  kb_id: string
  folder_id?: string | null
  name: string
  file_id: string | null
  size_bytes: string | number
  source_type: DocumentView['source_type']
  status: DocumentView['status']
  enabled: boolean
  chunk_mode: DocumentView['chunk_mode']
  chunk_size: number | null
  chunk_overlap: number | null
  pdf_parse_mode: DocumentView['pdf_parse_mode']
  title_in_index: boolean
  chunk_count: number | string
  char_count: number | string
  error_code: string | null
  error_message: string | null
  progress?: number | string
  generation: number
  created_at: Date
  updated_at: Date
}

interface KnowledgeBasesServiceDeps {
  pool: Pool
  storage: ObjectStorage
  audit: AuditService
  config: AppConfig
  embeddingTransport?: EmbeddingTransport
  embeddingRetryDelaysMs?: readonly number[]
  rerankTransport?: RerankTransport
  logger?: Logger
  /** 网站抓取同步的出站传输（默认走 @agentstudio/platform safeHttpRequest）；单测可注入替身。 */
  websiteRequest?: WebsiteRequestFn
  websiteDnsLookup?: DnsLookupFn
}

const KB_COLUMNS = `
  kb.id, kb.name, kb.description, kb.folder_id, kb.qa_prompt, kb.embedding_model_id,
  kb.agent_model_id, kb.vlm_model_id, kb.status, kb.reindex_from_model_id,
  kb.reindex_job_id,
  (SELECT count(*)::int FROM kb_documents d
     WHERE d.kb_id = kb.id AND d.user_id = kb.user_id) AS document_count,
  (SELECT COALESCE(sum(d.chunk_count), 0)::int FROM kb_documents d
     WHERE d.kb_id = kb.id AND d.user_id = kb.user_id) AS chunk_count,
  (SELECT count(*)::int FROM agents a
     WHERE a.user_id = kb.user_id AND kb.id = ANY(a.kb_ids)) AS agent_count,
  kb.created_at, kb.updated_at`

const DOCUMENT_COLUMNS = `
  id, kb_id, name, file_id, size_bytes, source_type, status, enabled, chunk_mode,
  chunk_size, chunk_overlap, pdf_parse_mode, title_in_index, chunk_count, char_count,
  error_code, error_message, generation, created_at, updated_at`

const DOCUMENT_SELECT_COLUMNS = `
  d.id, d.kb_id, d.folder_id, d.name, d.file_id, d.size_bytes, d.source_type, d.status, d.enabled,
  d.chunk_mode, d.chunk_size, d.chunk_overlap, d.pdf_parse_mode, d.title_in_index,
  d.chunk_count, d.char_count,
  d.error_code, d.error_message, d.generation, d.created_at, d.updated_at,
  COALESCE((
    SELECT j.progress
    FROM async_jobs j
    WHERE j.user_id = d.user_id AND j.type = 'kb_ingest'
      AND j.payload->>'document_id' = d.id::text
    ORDER BY j.created_at DESC, j.id DESC
    LIMIT 1
  ), CASE d.status WHEN 'indexed' THEN 100 ELSE 0 END)::int AS progress`

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function zodError(error: z.ZodError): AppError {
  return new AppError(
    400,
    'VALIDATION_ERROR',
    '请求参数不正确',
    error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      reason: issue.code,
      message: issue.message,
    })),
  )
}

function parseIdempotencyKey(raw: string | undefined): string {
  if (!raw || !IDEMPOTENCY_KEY_RE.test(raw)) {
    throw new AppError(400, 'VALIDATION_ERROR', '请求参数不正确', [
      { field: 'Idempotency-Key', reason: raw ? 'invalid' : 'required' },
    ])
  }
  return raw
}

function sha256(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')
}

function hasControlChars(value: string): boolean {
  return Array.from(value).some((char) => {
    const code = char.codePointAt(0) ?? 0
    return code <= 0x1f || code === 0x7f
  })
}

function encodeCursor(updatedAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ u: iso(updatedAt), id }), 'utf8').toString('base64url')
}

function decodeCursor(raw: string | undefined): { updatedAt: string; id: string } | null {
  if (raw === undefined || raw === '') return null
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      u?: unknown
      id?: unknown
    }
    if (typeof parsed.u !== 'string' || typeof parsed.id !== 'string' || !isUuid(parsed.id)) {
      throw new Error('invalid cursor')
    }
    if (Number.isNaN(Date.parse(parsed.u))) throw new Error('invalid cursor')
    return { updatedAt: parsed.u, id: parsed.id }
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', '分页游标无效', [
      { field: 'cursor', reason: 'invalid' },
    ])
  }
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 20
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100) {
    throw new AppError(400, 'VALIDATION_ERROR', 'limit 必须在 1–100 之间', [
      { field: 'limit', reason: 'out_of_range' },
    ])
  }
  return parsed
}

function mapKnowledgeBase(row: KnowledgeBaseRow): KnowledgeBaseView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    folder_id: row.folder_id,
    qa_prompt: row.qa_prompt ?? null,
    embedding_model_id: row.embedding_model_id,
    agent_model_id: row.agent_model_id,
    vlm_model_id: row.vlm_model_id,
    status: row.status,
    reindex_from_model_id: row.reindex_from_model_id,
    reindex_job_id: row.reindex_job_id,
    document_count: Number(row.document_count),
    chunk_count: Number(row.chunk_count),
    agent_count: Number(row.agent_count),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

function mapKBFolder(row: KBFolderRow): KBFolderView {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    kb_count: Number(row.kb_count),
    created_at: iso(row.created_at),
  }
}

function normalizeFolderDescription(raw: string | null): string | null {
  if (raw === null) return null
  const trimmed = raw.trim()
  if (hasControlChars(trimmed)) {
    throw new AppError(400, 'VALIDATION_ERROR', '文件夹描述不能包含控制字符', [
      { field: 'description', reason: 'invalid' },
    ])
  }
  if (Array.from(trimmed).length > 200) {
    throw new AppError(400, 'VALIDATION_ERROR', '文件夹描述不能超过 200 个字符', [
      { field: 'description', reason: 'too_long' },
    ])
  }
  return trimmed === '' ? null : trimmed
}

function assertValidFolderName(raw: string): string {
  const error = validateFolderName(raw)
  if (error) {
    throw new AppError(400, 'VALIDATION_ERROR', error, [{ field: 'name', reason: 'invalid' }])
  }
  return raw.trim()
}

function mapDocument(row: DocumentRow): DocumentView {
  return {
    id: row.id,
    kb_id: row.kb_id,
    folder_id: row.folder_id ?? null,
    name: row.name,
    file_id: row.file_id,
    size_bytes: Number(row.size_bytes),
    source_type: row.source_type,
    status: row.status,
    enabled: row.enabled,
    chunk_mode: row.chunk_mode,
    chunk_size: row.chunk_size,
    chunk_overlap: row.chunk_overlap,
    pdf_parse_mode: row.pdf_parse_mode,
    title_in_index: row.title_in_index,
    chunk_count: Number(row.chunk_count),
    char_count: Number(row.char_count),
    error_code: row.error_code,
    error_message: row.error_message,
    progress: Number(row.progress ?? (row.status === 'indexed' ? 100 : 0)),
    generation: row.generation,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

const CHUNK_COLUMNS = `
  id, document_id, seq, content, token_count, enabled, embedding_model_id,
  embedding_dim, metadata, created_at, updated_at`

function mapChunk(row: ChunkRow): ChunkView {
  return {
    id: row.id,
    document_id: row.document_id,
    seq: row.seq,
    content: row.content,
    token_count: Number(row.token_count),
    enabled: row.enabled,
    embedding_model_id: row.embedding_model_id,
    embedding_dim: Number(row.embedding_dim),
    metadata: row.metadata,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

function mapJob(row: JobRow): JobView {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    progress: Number(row.progress),
    attempt: row.attempt,
    max_attempts: row.max_attempts,
    run_after: iso(row.run_after),
    started_at: row.started_at ? iso(row.started_at) : null,
    finished_at: row.finished_at ? iso(row.finished_at) : null,
    error_code: row.error_code,
    error_message: row.error_message,
    result: row.result,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

function validateChunkContent(raw: string): string {
  const content = raw.trim()
  if (!content) {
    throw new AppError(400, 'VALIDATION_ERROR', '分块内容不能为空', [
      { field: 'content', reason: 'blank' },
    ])
  }
  if (Array.from(content).length > 16000) {
    throw new AppError(400, 'VALIDATION_ERROR', '分块内容不能超过 16000 个字符', [
      { field: 'content', reason: 'too_long' },
    ])
  }
  return content
}

function encodeChunkCursor(seq: number, id: string): string {
  return Buffer.from(JSON.stringify({ s: seq, id }), 'utf8').toString('base64url')
}

function decodeChunkCursor(raw: string | undefined): { seq: number; id: string } | null {
  if (raw === undefined || raw === '') return null
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      s?: unknown
      id?: unknown
    }
    if (
      typeof parsed.s !== 'number' ||
      !Number.isInteger(parsed.s) ||
      parsed.s < 1 ||
      typeof parsed.id !== 'string' ||
      !isUuid(parsed.id)
    ) {
      throw new Error('invalid chunk cursor')
    }
    return { seq: parsed.s, id: parsed.id }
  } catch {
    throw new AppError(400, 'VALIDATION_ERROR', '分页游标无效', [
      { field: 'cursor', reason: 'invalid' },
    ])
  }
}

export class KnowledgeBasesService {
  private readonly pool: Pool
  private readonly storage: ObjectStorage
  private readonly audit: AuditService
  private readonly embedding: KbEmbeddingService
  private readonly rerank: KbRerankService
  private readonly rewrite: QueryRewriteService
  private readonly retrieval: KbRetrievalService
  private readonly logger?: Logger
  private readonly websiteRequest?: WebsiteRequestFn
  private readonly websiteDnsLookup?: DnsLookupFn

  constructor(deps: KnowledgeBasesServiceDeps) {
    this.pool = deps.pool
    this.storage = deps.storage
    this.audit = deps.audit
    this.embedding = new KbEmbeddingService({
      pool: deps.pool,
      config: deps.config,
      ...(deps.embeddingTransport ? { transport: deps.embeddingTransport } : {}),
      ...(deps.embeddingRetryDelaysMs ? { retryDelaysMs: deps.embeddingRetryDelaysMs } : {}),
    })
    this.rerank = new KbRerankService({
      pool: deps.pool,
      config: deps.config,
      ...(deps.rerankTransport ? { transport: deps.rerankTransport } : {}),
    })
    this.rewrite = new QueryRewriteService({ embedding: this.embedding })
    this.retrieval = new KbRetrievalService({
      pool: deps.pool,
      embedding: this.embedding,
      rerank: this.rerank,
      audit: deps.audit,
      rewrite: this.rewrite,
      ...(deps.logger ? { logger: deps.logger } : {}),
    })
    this.logger = deps.logger
    this.websiteRequest = deps.websiteRequest
    this.websiteDnsLookup = deps.websiteDnsLookup
  }

  getRetrievalService(): KbRetrievalService {
    return this.retrieval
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

  private async validateModel(
    client: PoolClient,
    userId: string,
    modelId: string,
    field: string,
    requiredType: 'embedding' | 'chat' | 'rerank',
    requireVision = false,
  ): Promise<void> {
    const result = await client.query<{
      type: string
      status: string
      key_status: string
      has_vision: boolean
    }>(
      `SELECT m.type, m.status, p.key_status,
              COALESCE((m.capabilities->>'supports_vision')::boolean, false) AS has_vision
       FROM models m
       JOIN providers p ON p.id = m.provider_id AND p.user_id = m.user_id
       WHERE m.id = $1 AND m.user_id = $2`,
      [modelId, userId],
    )
    const model = result.rows[0]
    if (
      !model ||
      model.type !== requiredType ||
      model.status !== 'enabled' ||
      model.key_status !== 'active' ||
      (requireVision && !model.has_vision)
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', '所选模型不可用', [
        { field, reason: requireVision ? 'invalid_vision_model' : `invalid_${requiredType}_model` },
      ])
    }
  }

  async listFolders(userId: string): Promise<{ items: KBFolderView[] }> {
    const rows = await this.withUserContext(userId, async (client) => {
      const res = await client.query<KBFolderRow>(
        `SELECT f.id, f.name, f.description, f.created_at,
                (SELECT count(*)::int FROM knowledge_bases kb
                   WHERE kb.folder_id = f.id AND kb.user_id = f.user_id) AS kb_count
         FROM kb_folders f
         WHERE f.user_id = $1
         ORDER BY f.updated_at DESC, f.id DESC`,
        [userId],
      )
      return res.rows
    })
    return { items: rows.map(mapKBFolder) }
  }

  async createFolder(
    userId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<KBFolderView> {
    const parsed = createFolderSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const name = assertValidFolderName(parsed.data.name)
    const description =
      parsed.data.description === undefined || parsed.data.description === null
        ? null
        : normalizeFolderDescription(parsed.data.description)
    let row: KBFolderRow
    try {
      row = await this.withUserContext(userId, async (client) => {
        const inserted = await client.query<Omit<KBFolderRow, 'kb_count'>>(
          `INSERT INTO kb_folders (user_id, name, description)
           VALUES ($1, $2, $3)
           RETURNING id, name, description, created_at`,
          [userId, name, description],
        )
        return { ...inserted.rows[0]!, kb_count: 0 }
      })
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new AppError(409, 'CONFLICT', '文件夹名称已存在', [
          { field: 'name', reason: 'duplicate' },
        ])
      }
      throw err
    }
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.folder.create',
      result: 'success',
      requestId: context.requestId,
      target: row.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { folder_id: row.id },
    })
    return mapKBFolder(row)
  }

  async updateFolder(
    userId: string,
    folderId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<KBFolderView> {
    if (!isUuid(folderId)) throw new AppError(404, 'NOT_FOUND', '文件夹不存在或无权访问')
    const parsed = updateFolderSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    const nextName = input.name === undefined ? undefined : assertValidFolderName(input.name)
    const nextDescription =
      input.description === undefined ? undefined : normalizeFolderDescription(input.description)
    let row: KBFolderRow
    try {
      row = await this.withUserContext(userId, async (client) => {
        const existing = await client.query<{
          id: string
          name: string
          description: string | null
        }>(
          `SELECT id, name, description FROM kb_folders
           WHERE id = $1 AND user_id = $2 FOR UPDATE`,
          [folderId, userId],
        )
        const current = existing.rows[0]
        if (!current) throw new AppError(404, 'NOT_FOUND', '文件夹不存在或无权访问')
        const updated = await client.query<Omit<KBFolderRow, 'kb_count'>>(
          `UPDATE kb_folders
           SET name = $3, description = $4, updated_at = now()
           WHERE id = $1 AND user_id = $2
           RETURNING id, name, description, created_at`,
          [
            folderId,
            userId,
            nextName ?? current.name,
            nextDescription === undefined ? current.description : nextDescription,
          ],
        )
        const kbCount = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM knowledge_bases
           WHERE folder_id = $1 AND user_id = $2`,
          [folderId, userId],
        )
        return { ...updated.rows[0]!, kb_count: kbCount.rows[0]?.count ?? 0 }
      })
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new AppError(409, 'CONFLICT', '文件夹名称已存在', [
          { field: 'name', reason: 'duplicate' },
        ])
      }
      throw err
    }
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.folder.update',
      result: 'success',
      requestId: context.requestId,
      target: row.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { folder_id: row.id },
    })
    return mapKBFolder(row)
  }

  async deleteFolder(userId: string, folderId: string, context: RequestContext): Promise<void> {
    if (!isUuid(folderId)) throw new AppError(404, 'NOT_FOUND', '文件夹不存在或无权访问')
    const deleted = await this.withUserContext(userId, async (client) => {
      const existing = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM kb_folders
         WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [folderId, userId],
      )
      const current = existing.rows[0]
      if (!current) throw new AppError(404, 'NOT_FOUND', '文件夹不存在或无权访问')
      const moved = await client.query(
        `UPDATE knowledge_bases SET folder_id = NULL
         WHERE user_id = $1 AND folder_id = $2`,
        [userId, folderId],
      )
      await client.query('DELETE FROM kb_folders WHERE id = $1 AND user_id = $2', [
        folderId,
        userId,
      ])
      return { name: current.name, movedKbCount: moved.rowCount ?? 0 }
    })
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.folder.delete',
      result: 'success',
      requestId: context.requestId,
      target: deleted.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { folder_id: folderId, moved_kb_count: deleted.movedKbCount },
    })
  }

  async createKnowledgeBase(
    userId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<KnowledgeBaseView> {
    const parsed = createKbSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    const nameError = validateKbName(input.name)
    if (nameError) {
      throw new AppError(400, 'VALIDATION_ERROR', nameError, [{ field: 'name', reason: 'invalid' }])
    }
    const name = input.name.trim()
    const description =
      input.description === undefined || input.description === null
        ? null
        : input.description.trim()
    if (description !== null) {
      if (hasControlChars(description)) {
        throw new AppError(400, 'VALIDATION_ERROR', '知识库描述不能包含控制字符', [
          { field: 'description', reason: 'invalid' },
        ])
      }
      if (Array.from(description).length > 200) {
        throw new AppError(400, 'VALIDATION_ERROR', '知识库描述不能超过 200 个字符', [
          { field: 'description', reason: 'too_long' },
        ])
      }
    }

    const created = await this.withUserContext(userId, async (client) => {
      if (input.folder_id) {
        const folder = await client.query(
          'SELECT id FROM kb_folders WHERE id = $1 AND user_id = $2 FOR SHARE',
          [input.folder_id, userId],
        )
        if (!folder.rowCount) {
          throw new AppError(400, 'VALIDATION_ERROR', '文件夹不存在或无权访问', [
            { field: 'folder_id', reason: 'invalid' },
          ])
        }
      }
      await this.validateModel(
        client,
        userId,
        input.embedding_model_id,
        'embedding_model_id',
        'embedding',
      )
      if (input.agent_model_id) {
        await this.validateModel(client, userId, input.agent_model_id, 'agent_model_id', 'chat')
      }
      if (input.vlm_model_id) {
        await this.validateModel(client, userId, input.vlm_model_id, 'vlm_model_id', 'chat', true)
      }
      try {
        const inserted = await client.query<KnowledgeBaseRow>(
          `WITH inserted AS (
               INSERT INTO knowledge_bases
                 (user_id, folder_id, name, description, embedding_model_id, agent_model_id, vlm_model_id)
               VALUES ($1, $2, $3, $4, $5, $6, $7)
               RETURNING *
             )
             SELECT ${KB_COLUMNS} FROM inserted kb`,
          [
            userId,
            input.folder_id ?? null,
            name,
            description === null || description === '' ? null : description,
            input.embedding_model_id,
            input.agent_model_id ?? null,
            input.vlm_model_id ?? null,
          ],
        )
        return mapKnowledgeBase(inserted.rows[0]!)
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError(409, 'CONFLICT', '知识库名称已存在', [
            { field: 'name', reason: 'duplicate' },
          ])
        }
        throw err
      }
    })
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.create',
      result: 'success',
      requestId: context.requestId,
      target: created.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { kb_id: created.id },
    })
    return created
  }

  async listKnowledgeBases(
    userId: string,
    query: Record<string, unknown>,
  ): Promise<{ items: KnowledgeBaseView[]; next_cursor: string | null }> {
    const q = typeof query.q === 'string' ? query.q.trim() : ''
    if (q.length > 80) {
      throw new AppError(400, 'VALIDATION_ERROR', '搜索词不能超过 80 个字符', [
        { field: 'q', reason: 'too_long' },
      ])
    }
    const folderId = typeof query.folder_id === 'string' ? query.folder_id : undefined
    if (folderId && folderId !== 'root' && !isUuid(folderId)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'folder_id 格式不正确', [
        { field: 'folder_id', reason: 'invalid' },
      ])
    }
    const sort = typeof query.sort === 'string' ? query.sort : 'updated_at:desc'
    if (
      !['updated_at:desc', 'updated_at:asc', 'created_at:desc', 'created_at:asc'].includes(sort)
    ) {
      throw new AppError(400, 'VALIDATION_ERROR', '排序参数不支持', [
        { field: 'sort', reason: 'invalid' },
      ])
    }
    const limit = parseLimit(typeof query.limit === 'string' ? query.limit : undefined)
    const cursor = decodeCursor(typeof query.cursor === 'string' ? query.cursor : undefined)

    const rows = await this.withUserContext(userId, async (client) => {
      const where: string[] = ['kb.user_id = $1']
      const values: unknown[] = [userId]
      if (folderId === 'root') {
        where.push('kb.folder_id IS NULL')
      } else if (folderId) {
        values.push(folderId)
        where.push(`kb.folder_id = $${values.length}`)
      }
      if (q) {
        values.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`)
        where.push(`kb.name ILIKE $${values.length} ESCAPE '\\'`)
      }
      const sortColumn = sort.startsWith('created_at') ? 'kb.created_at' : 'kb.updated_at'
      const descending = sort.endsWith(':desc')
      if (cursor) {
        values.push(cursor.updatedAt, cursor.id)
        const p1 = values.length - 1
        const p2 = values.length
        where.push(
          `(${sortColumn}, kb.id) ${descending ? '<' : '>'} ($${p1}::timestamptz, $${p2}::uuid)`,
        )
      }
      values.push(limit + 1)
      const res = await client.query<KnowledgeBaseRow>(
        `SELECT ${KB_COLUMNS}
         FROM knowledge_bases kb
         WHERE ${where.join(' AND ')}
         ORDER BY ${sortColumn} ${descending ? 'DESC' : 'ASC'}, kb.id ${descending ? 'DESC' : 'ASC'}
         LIMIT $${values.length}`,
        values,
      )
      return res.rows
    })
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    const last = page[page.length - 1]
    const cursorDate = sort.startsWith('created_at') ? last?.created_at : last?.updated_at
    return {
      items: page.map(mapKnowledgeBase),
      next_cursor: hasMore && last && cursorDate ? encodeCursor(cursorDate, last.id) : null,
    }
  }

  async getKnowledgeBase(userId: string, kbId: string): Promise<KnowledgeBaseView> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<KnowledgeBaseRow>(
        `SELECT ${KB_COLUMNS}
         FROM knowledge_bases kb
         WHERE kb.id = $1 AND kb.user_id = $2`,
        [kbId, userId],
      )
      return res.rows[0]
    })
    if (!row) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    return mapKnowledgeBase(row)
  }

  async updateKnowledgeBase(
    userId: string,
    kbId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<KnowledgeBaseView> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const parsed = updateKbSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    let nextName: string | undefined
    if (input.name !== undefined) {
      const nameError = validateKbName(input.name)
      if (nameError) {
        throw new AppError(400, 'VALIDATION_ERROR', nameError, [
          { field: 'name', reason: 'invalid' },
        ])
      }
      nextName = input.name.trim()
    }
    let nextDescription: string | null | undefined
    if (input.description !== undefined) {
      const trimmed = input.description === null ? null : input.description.trim()
      if (trimmed !== null && trimmed !== '') {
        if (hasControlChars(trimmed)) {
          throw new AppError(400, 'VALIDATION_ERROR', '知识库描述不能包含控制字符', [
            { field: 'description', reason: 'invalid' },
          ])
        }
        if (Array.from(trimmed).length > 200) {
          throw new AppError(400, 'VALIDATION_ERROR', '知识库描述不能超过 200 个字符', [
            { field: 'description', reason: 'too_long' },
          ])
        }
      }
      nextDescription = trimmed === '' ? null : trimmed
    }
    let nextQaPrompt: string | null | undefined
    if (input.qa_prompt !== undefined) {
      const trimmed = input.qa_prompt === null ? null : input.qa_prompt.trim()
      if (trimmed !== null && Array.from(trimmed).length > 2000) {
        throw new AppError(400, 'VALIDATION_ERROR', '自定义提示词不能超过 2000 个字符', [
          { field: 'qa_prompt', reason: 'too_long' },
        ])
      }
      nextQaPrompt = trimmed === '' ? null : trimmed
    }

    const updated = await this.withUserContext(userId, async (client) => {
      if (input.folder_id) {
        const folder = await client.query(
          'SELECT id FROM kb_folders WHERE id = $1 AND user_id = $2 FOR SHARE',
          [input.folder_id, userId],
        )
        if (!folder.rowCount) {
          throw new AppError(400, 'VALIDATION_ERROR', '文件夹不存在或无权访问', [
            { field: 'folder_id', reason: 'invalid' },
          ])
        }
      }
      if (input.agent_model_id) {
        await this.validateModel(client, userId, input.agent_model_id, 'agent_model_id', 'chat')
      }
      if (input.vlm_model_id) {
        await this.validateModel(client, userId, input.vlm_model_id, 'vlm_model_id', 'chat', true)
      }
      const sets: string[] = []
      const values: unknown[] = [kbId, userId]
      if (nextName !== undefined) {
        values.push(nextName)
        sets.push(`name = $${values.length}`)
      }
      if (nextDescription !== undefined) {
        values.push(nextDescription)
        sets.push(`description = $${values.length}`)
      }
      if (input.folder_id !== undefined) {
        values.push(input.folder_id)
        sets.push(`folder_id = $${values.length}`)
      }
      if (nextQaPrompt !== undefined) {
        values.push(nextQaPrompt)
        sets.push(`qa_prompt = $${values.length}`)
      }
      if (input.agent_model_id !== undefined) {
        values.push(input.agent_model_id)
        sets.push(`agent_model_id = $${values.length}`)
      }
      if (input.vlm_model_id !== undefined) {
        values.push(input.vlm_model_id)
        sets.push(`vlm_model_id = $${values.length}`)
      }
      sets.push('updated_at = now()')
      try {
        const res = await client.query<KnowledgeBaseRow>(
          `WITH updated AS (
             UPDATE knowledge_bases SET ${sets.join(', ')}
             WHERE id = $1 AND user_id = $2
             RETURNING *
           )
           SELECT ${KB_COLUMNS} FROM updated kb`,
          values,
        )
        if (!res.rowCount) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
        return res.rows[0]!
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError(409, 'CONFLICT', '知识库名称已存在', [
            { field: 'name', reason: 'duplicate' },
          ])
        }
        throw err
      }
    })
    const view = mapKnowledgeBase(updated)
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.update',
      result: 'success',
      requestId: context.requestId,
      target: view.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { kb_id: view.id },
    })
    return view
  }

  async listSearchHistory(
    userId: string,
    kbId: string,
    rawLimit?: string,
  ): Promise<{ items: KbTestHistoryView[] }> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const parsedLimit = Number.parseInt(rawLimit ?? '10', 10)
    const limit = Math.min(Math.max(Number.isFinite(parsedLimit) ? parsedLimit : 10, 1), 50)
    const rows = await this.withUserContext(userId, async (client) => {
      const res = await client.query<{
        id: string
        query: string
        duration_ms: number
        created_at: Date
      }>(
        `SELECT id, query, duration_ms, created_at
         FROM kb_test_history
         WHERE kb_id = $1 AND user_id = $2
         ORDER BY created_at DESC, id DESC
         LIMIT $3`,
        [kbId, userId, limit],
      )
      return res.rows
    })
    return {
      items: rows.map((row) => ({
        id: row.id,
        query: row.query,
        duration_ms: row.duration_ms,
        created_at: iso(row.created_at),
      })),
    }
  }

  async getSearchConfig(userId: string, kbId: string): Promise<SearchConfigView> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<{ search_config: unknown; updated_at: Date }>(
        `SELECT search_config, updated_at
         FROM knowledge_bases
         WHERE id = $1 AND user_id = $2`,
        [kbId, userId],
      )
      return res.rows[0]
    })
    if (!row) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    return { ...normalizeSearchConfig(row.search_config), updated_at: iso(row.updated_at) }
  }

  async updateSearchConfig(
    userId: string,
    kbId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<SearchConfigView> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const parsed = searchConfigUpdateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const updated = await this.withUserContext(userId, async (client) => {
      const currentRes = await client.query<{ search_config: unknown }>(
        `SELECT search_config
         FROM knowledge_bases
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [kbId, userId],
      )
      const currentRow = currentRes.rows[0]
      if (!currentRow) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
      const next = mergeSearchConfig(normalizeSearchConfig(currentRow.search_config), parsed.data)

      if (next.rerank_model_id) {
        await this.validateModel(client, userId, next.rerank_model_id, 'rerank_model_id', 'rerank')
      }
      if (next.using_rerank && !next.rerank_model_id) {
        throw new AppError(400, 'VALIDATION_ERROR', '开启结果重排前请选择可用的重排模型', [
          { field: 'rerank_model_id', reason: 'required_for_rerank' },
        ])
      }
      if (next.query_extension_model_id) {
        await this.validateModel(
          client,
          userId,
          next.query_extension_model_id,
          'query_extension_model_id',
          'chat',
        )
      }
      if (next.query_extension && !next.query_extension_model_id) {
        throw new AppError(400, 'VALIDATION_ERROR', '开启问题优化前请选择可用的对话模型', [
          { field: 'query_extension_model_id', reason: 'required_for_query_extension' },
        ])
      }
      const res = await client.query<{ search_config: unknown; updated_at: Date }>(
        `UPDATE knowledge_bases
         SET search_config = $3::jsonb, updated_at = now()
         WHERE id = $1 AND user_id = $2
         RETURNING search_config, updated_at`,
        [kbId, userId, JSON.stringify(next)],
      )
      return res.rows[0]!
    })
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.search_config.update',
      result: 'success',
      requestId: context.requestId,
      target: kbId,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        kb_id: kbId,
        search_mode: updated.search_config
          ? normalizeSearchConfig(updated.search_config).search_mode
          : DEFAULT_SEARCH_CONFIG.search_mode,
      },
    })
    return { ...normalizeSearchConfig(updated.search_config), updated_at: iso(updated.updated_at) }
  }

  async createDocument(
    userId: string,
    kbId: string,
    rawBody: unknown,
    rawIdempotencyKey: string | undefined,
    context: RequestContext,
  ): Promise<DocumentView> {
    const { document } = await this.createDocumentInternal(
      userId,
      kbId,
      rawBody,
      rawIdempotencyKey,
      context,
      'upload',
    )
    return document
  }

  /**
   * 模板 CSV 导入（POST /knowledge-bases/{id}/documents/import-csv）。
   * 与普通上传共用建档与入队链路，差异只在：仅接受 .csv、体积 ≤10MB、source_type 记为 csv_import，
   * 并对调用方返回入库任务（202 Job），便于前端按任务轮询导入结果。
   */
  async importCsvDocument(
    userId: string,
    kbId: string,
    rawBody: unknown,
    rawIdempotencyKey: string | undefined,
    context: RequestContext,
  ): Promise<JobView> {
    const { job } = await this.createDocumentInternal(
      userId,
      kbId,
      rawBody,
      rawIdempotencyKey,
      context,
      'csv_import',
    )
    return job
  }

  /**
   * 模版批量导入（POST /knowledge-bases/{id}/documents/bulk-import）。
   * 支持 .csv 与 .xlsx 问答对模板，与 import-csv 共用建档与入队链路。
   */
  async importBulkDocuments(
    userId: string,
    kbId: string,
    rawBody: unknown,
    rawIdempotencyKey: string | undefined,
    context: RequestContext,
  ): Promise<JobView> {
    const { job } = await this.createDocumentInternal(
      userId,
      kbId,
      rawBody,
      rawIdempotencyKey,
      context,
      'bulk_import',
    )
    return job
  }

  private async createDocumentInternal(
    userId: string,
    kbId: string,
    rawBody: unknown,
    rawIdempotencyKey: string | undefined,
    context: RequestContext,
    variant: 'upload' | 'csv_import' | 'bulk_import',
  ): Promise<{ document: DocumentView; job: JobView }> {
    const idempotencyKey = parseIdempotencyKey(rawIdempotencyKey)
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const parsed = createDocumentSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    const chunkMode = input.chunk_mode ?? 'auto'
    let chunkSize: number | null = null
    let chunkOverlap: number | null = null
    if (chunkMode === 'custom') {
      chunkSize = input.chunk_size ?? 800
      chunkOverlap = input.chunk_overlap ?? 0
      if (!Number.isInteger(chunkSize) || chunkSize < 200 || chunkSize > 4000) {
        throw new AppError(400, 'VALIDATION_ERROR', 'chunk_size 必须在 200–4000 之间', [
          { field: 'chunk_size', reason: 'out_of_range' },
        ])
      }
      if (
        !Number.isInteger(chunkOverlap) ||
        chunkOverlap < 0 ||
        chunkOverlap > Math.min(500, Math.floor(chunkSize / 2))
      ) {
        throw new AppError(400, 'VALIDATION_ERROR', 'chunk_overlap 超出允许范围', [
          { field: 'chunk_overlap', reason: 'out_of_range' },
        ])
      }
    } else if (input.chunk_size !== undefined || input.chunk_overlap !== undefined) {
      throw new AppError(400, 'VALIDATION_ERROR', '仅 custom 模式可指定 chunk_size/chunk_overlap', [
        { field: 'chunk_mode', reason: 'invalid_chunk_options' },
      ])
    }
    const normalized = {
      file_id: input.file_id,
      name: input.name ?? null,
      chunk_mode: chunkMode,
      chunk_size: chunkSize,
      chunk_overlap: chunkOverlap,
    }
    const requestHash = sha256(normalized)

    const result = await this.withUserContext(userId, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `${userId}:kb-documents:${idempotencyKey}`,
      ])
      const existingJob = await client.query<JobRow & { payload: Record<string, unknown> }>(
        `SELECT id, type::text AS type, status::text AS status, progress, attempt, max_attempts,
                run_after, started_at, finished_at, error_code, error_message, result,
                created_at, updated_at, payload
         FROM async_jobs
         WHERE user_id = $1 AND type = 'kb_ingest'
           AND payload->>'idempotency_key' = $2
           AND COALESCE(payload->>'idempotency_scope', 'document') = 'document'
           AND created_at > now() - interval '24 hours'
         ORDER BY created_at DESC
         LIMIT 1`,
        [userId, idempotencyKey],
      )
      const priorJob = existingJob.rows[0]
      if (priorJob) {
        const priorPayload = priorJob.payload as { document_id?: string; request_hash?: string }
        if (priorPayload.request_hash !== requestHash) {
          throw new AppError(409, 'CONFLICT', '幂等键已用于不同请求')
        }
        const priorId = priorPayload.document_id
        if (!priorId || !isUuid(priorId)) {
          throw new AppError(409, 'CONFLICT', '幂等请求对应的文档不存在')
        }
        const prior = await client.query<DocumentRow>(
          `SELECT ${DOCUMENT_COLUMNS}
           FROM kb_documents
           WHERE id = $1 AND user_id = $2`,
          [priorId, userId],
        )
        if (!prior.rows[0]) {
          throw new AppError(
            409,
            'CONFLICT',
            '幂等请求对应的文档已不存在，请使用新的 Idempotency-Key',
          )
        }
        return { document: mapDocument(prior.rows[0]), job: mapJob(priorJob), created: false }
      }

      const kb = await client.query<{ id: string }>(
        'SELECT id FROM knowledge_bases WHERE id = $1 AND user_id = $2 FOR UPDATE',
        [kbId, userId],
      )
      if (!kb.rowCount) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')

      const fileRes = await client.query<{
        id: string
        original_name: string
        size_bytes: string | number
        status: string
        purpose: string
      }>(
        `SELECT id, original_name, size_bytes, status, purpose
         FROM files
         WHERE id = $1 AND user_id = $2`,
        [input.file_id, userId],
      )
      const file = fileRes.rows[0]
      if (!file || file.purpose !== 'kb_document' || file.status !== 'ready') {
        throw new AppError(400, 'VALIDATION_ERROR', '文件不存在、已失效或不可用', [
          { field: 'file_id', reason: 'unavailable' },
        ])
      }
      if (variant === 'csv_import' || variant === 'bulk_import') {
        const fileError = templateImportFileError(
          file.original_name,
          Number(file.size_bytes),
          variant === 'csv_import' ? 'csv' : 'bulk',
        )
        if (fileError) {
          throw new AppError(400, 'VALIDATION_ERROR', fileError, [
            {
              field: 'file_id',
              reason:
                Number(file.size_bytes) > CSV_IMPORT_MAX_BYTES
                  ? 'file_too_large'
                  : 'unsupported_type',
            },
          ])
        }
      }
      const linked = await client.query(
        'SELECT id FROM kb_documents WHERE file_id = $1 AND user_id = $2',
        [file.id, userId],
      )
      if (linked.rowCount) {
        throw new AppError(409, 'CONFLICT', '该文件已关联到其他文档', [
          { field: 'file_id', reason: 'already_linked' },
        ])
      }
      const normalizedName = normalizeDocumentName(input.name, file.original_name)
      if (!normalizedName.name) {
        throw new AppError(400, 'VALIDATION_ERROR', normalizedName.error ?? '文档名称不合法', [
          { field: 'name', reason: 'invalid' },
        ])
      }
      const existingNamesRes = await client.query<{ normalized: string }>(
        'SELECT lower(btrim(name)) AS normalized FROM kb_documents WHERE kb_id = $1 AND user_id = $2',
        [kbId, userId],
      )
      const existingNames = new Set(existingNamesRes.rows.map((row) => row.normalized))
      const finalName = nextDocumentName(normalizedName.name, existingNames)
      let doc: DocumentRow
      try {
        const insertedDoc = await client.query<DocumentRow>(
          `INSERT INTO kb_documents
             (user_id, kb_id, file_id, name, source_type, size_bytes, status, enabled,
              chunk_mode, chunk_size, chunk_overlap)
           VALUES ($1, $2, $3, $4, $5::document_source_type, $6, 'pending', true, $7, $8, $9)
           RETURNING ${DOCUMENT_COLUMNS}`,
          [
            userId,
            kbId,
            file.id,
            finalName,
            variant === 'upload' ? 'upload' : 'csv_import',
            Number(file.size_bytes),
            chunkMode,
            chunkSize,
            chunkOverlap,
          ],
        )
        doc = insertedDoc.rows[0]!
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError(409, 'CONFLICT', '该文件已关联到其他文档', [
            { field: 'file_id', reason: 'already_linked' },
          ])
        }
        throw err
      }
      const job = await client.query<{ id: string }>(
        `INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)
         VALUES ($1, 'kb_ingest', 'queued', $2::jsonb, 3)
         RETURNING id`,
        [
          userId,
          JSON.stringify({
            document_id: doc.id,
            kb_id: kbId,
            idempotency_key: idempotencyKey,
            request_hash: requestHash,
          }),
        ],
      )
      const jobId = job.rows[0]!.id
      await client.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
         VALUES ('kb_document', $1, 'kb.document.ingest', $2::jsonb)`,
        [doc.id, JSON.stringify({ job_id: jobId, document_id: doc.id, kb_id: kbId })],
      )
      const jobRow = await client.query<JobRow>(
        `SELECT id, type::text AS type, status::text AS status, progress, attempt, max_attempts,
                run_after, started_at, finished_at, error_code, error_message, result,
                created_at, updated_at
         FROM async_jobs
         WHERE id = $1 AND user_id = $2`,
        [jobId, userId],
      )
      return { document: mapDocument(doc), job: mapJob(jobRow.rows[0]!), created: true }
    })

    if (result.created) {
      await this.audit.log({
        userId,
        category: '知识库与资源',
        action:
          variant === 'bulk_import'
            ? 'kb.document.bulk_import'
            : variant === 'csv_import'
              ? 'kb.document.import_csv'
              : 'kb.document.create',
        result: 'success',
        requestId: context.requestId,
        target: result.document.name,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { kb_id: kbId, document_id: result.document.id, source_type: variant },
      })
    }
    return { document: result.document, job: result.job }
  }

  /**
   * 图片数据集建库（POST /knowledge-bases/{id}/image-datasets）。
   * 每张已上传图片建档为一份 source_type=upload 的文档并逐份入队 kb_ingest；
   * 解析阶段由 worker 复用知识库既有 vlm_model_id 绑定（不新建模型配置）。
   * 同一 Idempotency-Key + 相同请求体 24 小时内返回首次创建的文档集合。
   */
  async createImageDataset(
    userId: string,
    kbId: string,
    rawBody: unknown,
    rawIdempotencyKey: string | undefined,
    context: RequestContext,
  ): Promise<{ items: DocumentView[] }> {
    const idempotencyKey = parseIdempotencyKey(rawIdempotencyKey)
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const parsed = imageDatasetSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    const uniqueFileIds = new Set(input.file_ids)
    if (uniqueFileIds.size !== input.file_ids.length) {
      throw new AppError(400, 'VALIDATION_ERROR', 'file_ids 不能包含重复文件', [
        { field: 'file_ids', reason: 'duplicate' },
      ])
    }
    const normalized = {
      file_ids: input.file_ids,
      folder_id: input.folder_id ?? null,
    }
    const requestHash = sha256({ image_dataset: normalized })

    const result = await this.withUserContext(userId, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `${userId}:kb-image-datasets:${idempotencyKey}`,
      ])
      const existingJobs = await client.query<{ id: string; payload: Record<string, unknown> }>(
        `SELECT id, payload
         FROM async_jobs
         WHERE user_id = $1 AND type = 'kb_ingest'
           AND payload->>'idempotency_scope' = 'image_dataset'
           AND payload->>'idempotency_key' = $2
           AND created_at > now() - interval '24 hours'
         ORDER BY created_at DESC, id DESC`,
        [userId, idempotencyKey],
      )
      if (existingJobs.rows.length > 0) {
        const firstPayload = existingJobs.rows[existingJobs.rows.length - 1]!.payload
        if (firstPayload.request_hash !== requestHash) {
          throw new AppError(409, 'CONFLICT', '幂等键已用于不同请求')
        }
        const orderedIds = [...existingJobs.rows]
          .sort((a, b) => Number(a.payload.ordinal ?? 0) - Number(b.payload.ordinal ?? 0))
          .map((row) => String(row.payload.document_id ?? ''))
        const docsRes = await client.query<DocumentRow>(
          `SELECT ${DOCUMENT_SELECT_COLUMNS}
           FROM kb_documents d
           WHERE d.user_id = $1 AND d.id = ANY($2::uuid[])`,
          [userId, orderedIds],
        )
        const byId = new Map(docsRes.rows.map((row) => [row.id, row]))
        const docs = orderedIds.map((id) => byId.get(id)).filter((row): row is DocumentRow => !!row)
        if (docs.length !== orderedIds.length || docs.length === 0) {
          throw new AppError(
            409,
            'CONFLICT',
            '幂等请求对应的文档已不存在，请使用新的 Idempotency-Key',
          )
        }
        return { docs, created: false as const, kbName: null as string | null }
      }

      const kb = await client.query<{ id: string; name: string; vlm_model_id: string | null }>(
        'SELECT id, name, vlm_model_id FROM knowledge_bases WHERE id = $1 AND user_id = $2 FOR UPDATE',
        [kbId, userId],
      )
      const kbRow = kb.rows[0]
      if (!kbRow) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
      if (!kbRow.vlm_model_id) {
        throw new AppError(400, 'VALIDATION_ERROR', '请先在知识库设置中配置图片理解模型', [
          { field: 'vlm_model_id', reason: 'not_configured' },
        ])
      }
      if (input.folder_id) {
        const folder = await client.query(
          'SELECT id FROM kb_doc_folders WHERE id = $1 AND kb_id = $2 AND user_id = $3',
          [input.folder_id, kbId, userId],
        )
        if (!folder.rowCount) {
          throw new AppError(400, 'VALIDATION_ERROR', '资料文件夹不存在', [
            { field: 'folder_id', reason: 'not_found' },
          ])
        }
      }
      const filesRes = await client.query<{
        id: string
        original_name: string
        size_bytes: string | number
        status: string
        purpose: string
        ext: string | null
        linked: boolean
      }>(
        `SELECT f.id, f.original_name, f.size_bytes, f.status, f.purpose, f.ext,
                EXISTS(
                  SELECT 1 FROM kb_documents d
                  WHERE d.file_id = f.id AND d.user_id = f.user_id
                ) AS linked
         FROM files f
         WHERE f.id = ANY($1::uuid[]) AND f.user_id = $2`,
        [input.file_ids, userId],
      )
      const fileById = new Map(filesRes.rows.map((row) => [row.id, row]))
      const existingNamesRes = await client.query<{ normalized: string }>(
        'SELECT lower(btrim(name)) AS normalized FROM kb_documents WHERE kb_id = $1 AND user_id = $2',
        [kbId, userId],
      )
      const existingNames = new Set(existingNamesRes.rows.map((row) => row.normalized))

      const createdDocIds: string[] = []
      for (const [index, fileId] of input.file_ids.entries()) {
        const file = fileById.get(fileId)
        if (!file || file.purpose !== 'kb_document' || file.status !== 'ready') {
          throw new AppError(400, 'VALIDATION_ERROR', '图片文件不存在、已失效或不可用', [
            { field: 'file_ids', reason: 'unavailable' },
          ])
        }
        const ext = (file.ext ?? file.original_name.slice(file.original_name.lastIndexOf('.') + 1))
          .replace(/^\./, '')
          .toLowerCase()
        if (!isKbImageExtension(ext)) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            '图片数据集仅支持 png/jpg/jpeg/webp/gif/bmp 图片文件',
            [{ field: 'file_ids', reason: 'unsupported_type' }],
          )
        }
        if (file.linked) {
          throw new AppError(409, 'CONFLICT', '该图片文件已关联到其他文档', [
            { field: 'file_ids', reason: 'already_linked' },
          ])
        }
        const normalizedName = normalizeDocumentName(undefined, file.original_name)
        const finalName = nextDocumentName(normalizedName.name ?? file.original_name, existingNames)
        existingNames.add(finalName.toLowerCase())
        const inserted = await client.query<DocumentRow>(
          `INSERT INTO kb_documents
             (user_id, kb_id, folder_id, file_id, name, source_type, size_bytes, status, enabled,
              chunk_mode)
           VALUES ($1, $2, $3, $4, $5, 'upload', $6, 'pending', true, 'auto')
           RETURNING ${DOCUMENT_COLUMNS}`,
          [userId, kbId, input.folder_id ?? null, file.id, finalName, Number(file.size_bytes)],
        )
        const doc = inserted.rows[0]!
        createdDocIds.push(doc.id)
        const job = await client.query<{ id: string }>(
          `INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)
           VALUES ($1, 'kb_ingest', 'queued', $2::jsonb, 3)
           RETURNING id`,
          [
            userId,
            JSON.stringify({
              document_id: doc.id,
              kb_id: kbId,
              idempotency_key: idempotencyKey,
              idempotency_scope: 'image_dataset',
              request_hash: requestHash,
              ordinal: index,
            }),
          ],
        )
        await client.query(
          `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
           VALUES ('kb_document', $1, 'kb.document.ingest', $2::jsonb)`,
          [doc.id, JSON.stringify({ job_id: job.rows[0]!.id, document_id: doc.id, kb_id: kbId })],
        )
      }
      const docsRes = await client.query<DocumentRow>(
        `SELECT ${DOCUMENT_SELECT_COLUMNS}
         FROM kb_documents d
         WHERE d.user_id = $1 AND d.id = ANY($2::uuid[])`,
        [userId, createdDocIds],
      )
      const byId = new Map(docsRes.rows.map((row) => [row.id, row]))
      const docs = createdDocIds
        .map((id) => byId.get(id))
        .filter((row): row is DocumentRow => !!row)
      return { docs, created: true as const, kbName: kbRow.name }
    })

    if (result.created) {
      await this.audit.log({
        userId,
        category: '知识库与资源',
        action: 'kb.image_dataset.create',
        result: 'success',
        requestId: context.requestId,
        target: result.kbName ?? undefined,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: {
          kb_id: kbId,
          document_ids: result.docs.map((doc) => doc.id),
          file_count: result.docs.length,
        },
      })
    }
    return { items: result.docs.map(mapDocument) }
  }

  /**
   * 知识库内容导出（POST /knowledge-bases/{id}/export）。
   * 只创建异步任务（type=kb_export，payload.surface=knowledge_base_export）并落审计；
   * 文件生成、真实进度与产物登记由 data worker 完成，大库不阻塞请求。
   */
  async exportKnowledgeBase(
    userId: string,
    kbId: string,
    rawBody: unknown,
    rawIdempotencyKey: string | undefined,
    context: RequestContext,
  ): Promise<JobView> {
    const idempotencyKey = parseIdempotencyKey(rawIdempotencyKey)
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const parsed = kbExportSchema.safeParse(rawBody ?? {})
    if (!parsed.success) throw zodError(parsed.error)
    const contents = normalizeKbExportContents(parsed.data.contents)
    const requestHash = sha256({ kb_export: { contents } })

    const result = await this.withUserContext(userId, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `${userId}:kb-export:${idempotencyKey}`,
      ])
      const existing = await client.query<JobRow & { payload: Record<string, unknown> }>(
        `SELECT id, type::text AS type, status::text AS status, progress, attempt, max_attempts,
                run_after, started_at, finished_at, error_code, error_message, result,
                created_at, updated_at, payload
         FROM async_jobs
         WHERE user_id = $1 AND type = 'kb_export'
           AND payload->>'surface' = 'knowledge_base_export'
           AND payload->>'idempotency_key' = $2
           AND created_at > now() - interval '24 hours'
         ORDER BY created_at DESC
         LIMIT 1`,
        [userId, idempotencyKey],
      )
      const prior = existing.rows[0]
      if (prior) {
        if (prior.payload.request_hash !== requestHash) {
          throw new AppError(409, 'CONFLICT', '幂等键已用于不同请求')
        }
        const { payload: _payload, ...jobRow } = prior
        return {
          job: mapJob(jobRow as JobRow),
          created: false as const,
          kbName: null as string | null,
        }
      }
      const kb = await client.query<{ id: string; name: string }>(
        'SELECT id, name FROM knowledge_bases WHERE id = $1 AND user_id = $2 FOR UPDATE',
        [kbId, userId],
      )
      const kbRow = kb.rows[0]
      if (!kbRow) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
      const docCount = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count
         FROM kb_documents
         WHERE kb_id = $1 AND user_id = $2 AND status = 'indexed'`,
        [kbId, userId],
      )
      if ((docCount.rows[0]?.count ?? 0) === 0) {
        throw new AppError(409, 'CONFLICT', '知识库暂无可导出的资料，请先完成文档解析与索引')
      }
      const inserted = await client.query<JobRow>(
        `INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)
         VALUES ($1, 'kb_export', 'queued', $2::jsonb, 3)
         RETURNING id, type::text AS type, status::text AS status, progress, attempt, max_attempts,
                   run_after, started_at, finished_at, error_code, error_message, result,
                   created_at, updated_at`,
        [
          userId,
          JSON.stringify({
            surface: 'knowledge_base_export',
            kb_id: kbId,
            contents,
            idempotency_key: idempotencyKey,
            request_hash: requestHash,
          }),
        ],
      )
      return {
        job: mapJob(inserted.rows[0]!),
        created: true as const,
        kbName: kbRow.name,
        jobId: inserted.rows[0]!.id,
      }
    })

    if (result.created) {
      await this.audit.log({
        userId,
        category: '知识库与资源',
        action: 'kb.export',
        result: 'success',
        requestId: context.requestId,
        target: result.kbName ?? undefined,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: {
          kb_id: kbId,
          job_id: result.jobId,
          contents,
        },
      })
    }
    return result.job
  }

  async listDocuments(
    userId: string,
    kbId: string,
    query: Record<string, unknown>,
  ): Promise<{ items: DocumentView[]; next_cursor: string | null }> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const limit = parseLimit(typeof query.limit === 'string' ? query.limit : undefined)
    const cursor = decodeCursor(typeof query.cursor === 'string' ? query.cursor : undefined)
    const rows = await this.withUserContext(userId, async (client) => {
      const kb = await client.query(
        'SELECT id FROM knowledge_bases WHERE id = $1 AND user_id = $2',
        [kbId, userId],
      )
      if (!kb.rowCount) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
      const values: unknown[] = [userId, kbId]
      let cursorClause = ''
      if (cursor) {
        values.push(cursor.updatedAt, cursor.id)
        cursorClause = `AND (d.created_at, d.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`
      }
      values.push(limit + 1)
      const res = await client.query<DocumentRow>(
        `SELECT ${DOCUMENT_SELECT_COLUMNS}
         FROM kb_documents d
         WHERE d.user_id = $1 AND d.kb_id = $2 ${cursorClause}
         ORDER BY d.created_at DESC, d.id DESC
         LIMIT $${values.length}`,
        values,
      )
      return res.rows
    })
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    const last = page[page.length - 1]
    return {
      items: page.map(mapDocument),
      next_cursor: hasMore && last ? encodeCursor(last.created_at, last.id) : null,
    }
  }

  async getDocument(userId: string, documentId: string): Promise<DocumentView> {
    if (!isUuid(documentId)) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<DocumentRow>(
        `SELECT ${DOCUMENT_SELECT_COLUMNS}
         FROM kb_documents d
         WHERE d.id = $1 AND d.user_id = $2`,
        [documentId, userId],
      )
      return res.rows[0]
    })
    if (!row) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    return mapDocument(row)
  }

  async retryDocument(
    userId: string,
    documentId: string,
    context: RequestContext,
  ): Promise<DocumentView> {
    if (!isUuid(documentId)) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    const row = await this.withUserContext(userId, async (client) => {
      const docRes = await client.query<DocumentRow>(
        `SELECT ${DOCUMENT_COLUMNS}
         FROM kb_documents
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [documentId, userId],
      )
      const doc = docRes.rows[0]
      if (!doc) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
      if (doc.status !== 'failed' && doc.status !== 'indexed') {
        throw new AppError(409, 'CONFLICT', '文档正在处理中，请稍后再试')
      }
      const active = await client.query(
        `SELECT id FROM async_jobs
         WHERE user_id = $1 AND type = 'kb_ingest'
           AND status IN ('queued', 'running')
           AND payload->>'document_id' = $2
         LIMIT 1`,
        [userId, documentId],
      )
      if (active.rowCount) {
        throw new AppError(409, 'CONFLICT', '文档已有进行中的处理任务，请稍后再试')
      }
      if (doc.source_type !== 'upload' || !doc.file_id) {
        throw new AppError(409, 'CONFLICT', '当前文档类型暂不支持重试')
      }
      const fileRes = await client.query<{ status: string; purpose: string }>(
        'SELECT status, purpose FROM files WHERE id = $1 AND user_id = $2',
        [doc.file_id, userId],
      )
      const file = fileRes.rows[0]
      if (!file || file.status !== 'ready' || file.purpose !== 'kb_document') {
        throw new AppError(409, 'CONFLICT', '原始文件已不存在，请重新上传')
      }
      await client.query(
        'DELETE FROM kb_document_staging WHERE document_id = $1 AND user_id = $2',
        [documentId, userId],
      )
      await client.query('DELETE FROM kb_chunks WHERE document_id = $1 AND user_id = $2', [
        documentId,
        userId,
      ])
      try {
        await client.query(
          `INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)
           VALUES ($1, 'kb_ingest', 'queued', $2::jsonb, 3)`,
          [
            userId,
            JSON.stringify({
              document_id: documentId,
              kb_id: doc.kb_id,
              idempotency_key: `retry:${documentId}:${doc.generation + 1}`,
              request_hash: sha256(
                JSON.stringify({
                  retry: true,
                  document_id: documentId,
                  generation: doc.generation + 1,
                }),
              ),
            }),
          ],
        )
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          throw new AppError(409, 'CONFLICT', '文档已有进行中的处理任务，请稍后再试')
        }
        throw err
      }
      await client.query(
        `UPDATE kb_documents
         SET status = 'processing', error_code = NULL, error_message = NULL,
             chunk_count = 0, char_count = 0, generation = generation + 1, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [documentId, userId],
      )
      const job = await client.query<{ id: string }>(
        `SELECT id FROM async_jobs
         WHERE user_id = $1 AND type = 'kb_ingest'
           AND status = 'queued' AND payload->>'document_id' = $2`,
        [userId, documentId],
      )
      await client.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
         VALUES ('kb_document', $1, 'kb.document.ingest', $2::jsonb)`,
        [
          documentId,
          JSON.stringify({
            job_id: job.rows[0]!.id,
            document_id: documentId,
            kb_id: doc.kb_id,
          }),
        ],
      )
      const updated = await client.query<DocumentRow>(
        `SELECT ${DOCUMENT_SELECT_COLUMNS}
         FROM kb_documents d
         WHERE d.id = $1 AND d.user_id = $2`,
        [documentId, userId],
      )
      return updated.rows[0]!
    })
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.document.retry',
      result: 'success',
      requestId: context.requestId,
      target: row.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        kb_id: row.kb_id,
        document_id: row.id,
        generation: row.generation,
      },
    })
    return mapDocument(row)
  }

  /**
   * 把文档移动到另一个知识库（FastGPT 文件行「移动」）。
   * 目标库索引模型相同：只改归属，分块随迁；不同：清分块、回到 pending 并按目标库模型重建。
   */
  async moveDocument(
    userId: string,
    documentId: string,
    body: unknown,
    context: RequestContext,
  ): Promise<DocumentView> {
    if (!isUuid(documentId)) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    const parsedBody = moveDocumentSchema.safeParse(body ?? {})
    if (!parsedBody.success) {
      throw new AppError(400, 'VALIDATION_FAILED', '目标知识库参数不合法')
    }
    const targetKbId = parsedBody.data.target_kb_id
    const { row, rebuilt, targetName, fromKbId } = await this.withUserContext(
      userId,
      async (client) => {
        const docRes = await client.query<DocumentRow>(
          `SELECT ${DOCUMENT_COLUMNS}
         FROM kb_documents
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
          [documentId, userId],
        )
        const doc = docRes.rows[0]
        if (!doc) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
        if (doc.kb_id === targetKbId) {
          throw new AppError(409, 'CONFLICT', '文档已在该知识库中')
        }
        if (doc.status === 'pending' || doc.status === 'processing') {
          throw new AppError(409, 'CONFLICT', '文档正在处理中，请等处理完成再移动')
        }
        const active = await client.query(
          `SELECT id FROM async_jobs
         WHERE user_id = $1 AND type = 'kb_ingest'
           AND status IN ('queued', 'running')
           AND payload->>'document_id' = $2
         LIMIT 1`,
          [userId, documentId],
        )
        if (active.rowCount) {
          throw new AppError(409, 'CONFLICT', '文档已有进行中的处理任务，请稍后再试')
        }
        const targetRes = await client.query<{
          name: string
          embedding_model_id: string
          status: string
        }>(
          `SELECT name, embedding_model_id, status::text AS status
         FROM knowledge_bases
         WHERE id = $1 AND user_id = $2`,
          [targetKbId, userId],
        )
        const target = targetRes.rows[0]
        if (!target) throw new AppError(404, 'NOT_FOUND', '目标知识库不存在或无权访问')
        if (target.status !== 'ready') {
          throw new AppError(409, 'CONFLICT', '目标知识库当前不可用')
        }
        const conflict = await client.query(
          `SELECT 1 FROM kb_documents
         WHERE kb_id = $1 AND user_id = $2 AND id <> $3
           AND lower(btrim(name)) = lower(btrim($4))
         LIMIT 1`,
          [targetKbId, userId, documentId, doc.name],
        )
        if (conflict.rowCount) {
          throw new AppError(409, 'DOCUMENT_NAME_CONFLICT', '目标知识库已有同名文档')
        }
        const sourceKb = await client.query<{ embedding_model_id: string }>(
          `SELECT embedding_model_id FROM knowledge_bases WHERE id = $1 AND user_id = $2`,
          [doc.kb_id, userId],
        )
        const sameModel = sourceKb.rows[0]?.embedding_model_id === target.embedding_model_id
        if (!sameModel) {
          if (doc.source_type !== 'upload' || !doc.file_id) {
            throw new AppError(
              409,
              'DOCUMENT_MOVE_REQUIRES_REUPLOAD',
              '目标知识库索引模型不同，该类型文档无法自动重建，请重新导入',
            )
          }
          const fileRes = await client.query<{ status: string; purpose: string }>(
            'SELECT status, purpose FROM files WHERE id = $1 AND user_id = $2',
            [doc.file_id, userId],
          )
          const file = fileRes.rows[0]
          if (!file || file.status !== 'ready' || file.purpose !== 'kb_document') {
            throw new AppError(409, 'CONFLICT', '原始文件已不存在，请重新上传')
          }
          await client.query(
            'DELETE FROM kb_document_staging WHERE document_id = $1 AND user_id = $2',
            [documentId, userId],
          )
          await client.query('DELETE FROM kb_chunks WHERE document_id = $1 AND user_id = $2', [
            documentId,
            userId,
          ])
          await client.query(
            `UPDATE kb_documents
           SET kb_id = $3, status = 'processing', error_code = NULL, error_message = NULL,
               chunk_count = 0, char_count = 0, generation = generation + 1, updated_at = now()
           WHERE id = $1 AND user_id = $2`,
            [documentId, userId, targetKbId],
          )
          const job = await client.query<{ id: string }>(
            `INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)
           VALUES ($1, 'kb_ingest', 'queued', $2::jsonb, 3)
           RETURNING id`,
            [
              userId,
              JSON.stringify({
                document_id: documentId,
                kb_id: targetKbId,
                idempotency_key: `move:${documentId}:${doc.generation + 1}`,
                request_hash: sha256(
                  JSON.stringify({
                    move: true,
                    document_id: documentId,
                    kb_id: targetKbId,
                    generation: doc.generation + 1,
                  }),
                ),
              }),
            ],
          )
          await client.query(
            `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
           VALUES ('kb_document', $1, 'kb.document.ingest', $2::jsonb)`,
            [
              documentId,
              JSON.stringify({
                job_id: job.rows[0]!.id,
                document_id: documentId,
                kb_id: targetKbId,
              }),
            ],
          )
          const moved = await client.query<DocumentRow>(
            `SELECT ${DOCUMENT_SELECT_COLUMNS}
           FROM kb_documents d
           WHERE d.id = $1 AND d.user_id = $2`,
            [documentId, userId],
          )
          return {
            row: moved.rows[0]!,
            rebuilt: true,
            targetName: target.name,
            fromKbId: doc.kb_id,
          }
        }
        await client.query(
          `UPDATE kb_documents SET kb_id = $3, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
          [documentId, userId, targetKbId],
        )
        await client.query(
          `UPDATE kb_chunks SET kb_id = $3 WHERE document_id = $1 AND user_id = $2`,
          [documentId, userId, targetKbId],
        )
        const moved = await client.query<DocumentRow>(
          `SELECT ${DOCUMENT_SELECT_COLUMNS}
         FROM kb_documents d
         WHERE d.id = $1 AND d.user_id = $2`,
          [documentId, userId],
        )
        return { row: moved.rows[0]!, rebuilt: false, targetName: target.name, fromKbId: doc.kb_id }
      },
    )
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.document.move',
      result: 'success',
      requestId: context.requestId,
      target: row.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        document_id: row.id,
        from_kb_id: fromKbId,
        to_kb_id: targetKbId,
        target_kb_name: targetName,
        rebuilt,
        generation: row.generation,
      },
    })
    return mapDocument(row)
  }

  async getDocumentErrorReport(
    userId: string,
    documentId: string,
  ): Promise<{ filename: string; content: string }> {
    if (!isUuid(documentId)) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    const row = await this.withUserContext(userId, async (client) => {
      const res = await client.query<{
        id: string
        name: string
        status: string
        error_code: string | null
        error_message: string | null
        size_bytes: string | number
        generation: number
        updated_at: Date
        original_name: string | null
        job_attempt: number | null
        job_error_code: string | null
        job_error_message: string | null
      }>(
        `SELECT d.id, d.name, d.status, d.error_code, d.error_message, d.size_bytes,
                d.generation, d.updated_at, f.original_name,
                j.attempt AS job_attempt, j.error_code AS job_error_code,
                j.error_message AS job_error_message
         FROM kb_documents d
         LEFT JOIN files f ON f.id = d.file_id AND f.user_id = d.user_id
         LEFT JOIN LATERAL (
           SELECT attempt, error_code, error_message
           FROM async_jobs aj
           WHERE aj.user_id = d.user_id AND aj.type = 'kb_ingest'
             AND aj.payload->>'document_id' = d.id::text
           ORDER BY aj.created_at DESC, aj.id DESC
           LIMIT 1
         ) j ON true
         WHERE d.id = $1 AND d.user_id = $2`,
        [documentId, userId],
      )
      return res.rows[0] ?? null
    })
    if (!row) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    if (row.status !== 'failed') {
      throw new AppError(409, 'CONFLICT', '文档未处于失败状态，无需下载错误说明')
    }
    const code = row.error_code ?? row.job_error_code ?? 'UNKNOWN'
    const message = row.error_message ?? row.job_error_message ?? '文档处理失败'
    const guidance: Record<string, string> = {
      PARSE_EMPTY_TEXT:
        '文件未提取到可用文本，请确认不是扫描件/纯图片文档，或先执行 OCR 后再上传。',
      PARSE_CORRUPTED: '文件可能损坏或受密码保护，请用原始软件重新导出后重试。',
      UNSUPPORTED_FILE_TYPE:
        '请转换为受支持的格式（txt/md/csv/pdf/docx/xlsx/html/pptx）后重新上传。',
      PARSE_LIMIT_EXCEEDED: '请拆分工作表或减少单元格数量后重新上传。',
      INGEST_TIMEOUT: '请拆分或压缩文件后重试；如多次超时请联系支持。',
      STORAGE_ERROR: '请检查原始文件是否存在，稍后重试或重新上传。',
      EMBEDDING_MODEL_UNAVAILABLE:
        '请检查嵌入模型与供应商是否启用、密钥是否有效，或在知识库中更换嵌入模型后重试。',
      EMBEDDING_FAILED:
        '嵌入服务暂时不可用或响应异常，请稍后重试；若多次失败请检查模型供应商配置和预算。',
      CANCELED: '任务已取消；如文档未处理完成，请点击“重试”重新处理。',
      VLM_FAILED: '图片理解失败，不影响正文索引。',
    }
    const content = [
      '# 文档解析失败说明',
      '',
      `- 文档名称：${row.name}`,
      `- 原始文件：${row.original_name ?? '未知'}`,
      `- 文件大小：${Number(row.size_bytes)} 字节`,
      `- 错误码：${code}`,
      `- 错误说明：${message}`,
      `- 失败时间：${iso(row.updated_at)}`,
      `- 文档代次：${row.generation}`,
      `- 处理尝试次数：${row.job_attempt ?? 0}`,
      '',
      '## 处理建议',
      '',
      guidance[code] ?? '请检查文件内容后重试，或重新上传文件。',
      '',
      '> 原始文件未被修改；可在知识库文档页点击“重试”重新解析。',
      '',
    ].join('\n')
    return { filename: `document-error-${row.id}.md`, content }
  }

  async updateDocument(
    userId: string,
    documentId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<DocumentView> {
    if (!isUuid(documentId)) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    const parsed = updateDocumentSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    const result = await this.withUserContext(userId, async (client) => {
      const currentRes = await client.query<{
        id: string
        kb_id: string
        name: string
        status: string
        enabled: boolean
      }>(
        `SELECT id, kb_id, name, status::text AS status, enabled
         FROM kb_documents
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [documentId, userId],
      )
      const current = currentRes.rows[0]
      if (!current) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
      let nextName = current.name
      if (input.name !== undefined) {
        const normalized = normalizeDocumentName(input.name, current.name)
        if (normalized.error || !normalized.name) {
          throw new AppError(400, 'VALIDATION_ERROR', normalized.error ?? '文档名称不合法', [
            { field: 'name', reason: 'invalid' },
          ])
        }
        nextName = normalized.name
      }
      let nextEnabled = current.enabled
      if (input.enabled !== undefined) {
        if (current.status !== 'indexed') {
          throw new AppError(409, 'CONFLICT', '仅已完成索引的文档可启用或停用')
        }
        nextEnabled = input.enabled
      }
      let nextFolderId: string | null | undefined
      if (input.folder_id !== undefined) {
        if (input.folder_id !== null) {
          const folder = await client.query(
            'SELECT id FROM kb_doc_folders WHERE id = $1 AND kb_id = $2 AND user_id = $3 FOR SHARE',
            [input.folder_id, current.kb_id, userId],
          )
          if (!folder.rowCount) {
            throw new AppError(400, 'VALIDATION_ERROR', '资料文件夹不存在或无权访问', [
              { field: 'folder_id', reason: 'invalid' },
            ])
          }
        }
        nextFolderId = input.folder_id
      }
      const sets: string[] = ['name = $3', 'enabled = $4']
      const values: unknown[] = [documentId, userId, nextName, nextEnabled]
      if (nextFolderId !== undefined) {
        values.push(nextFolderId)
        sets.push(`folder_id = $${values.length}`)
      }
      sets.push('updated_at = now()')
      await client.query(
        `UPDATE kb_documents
         SET ${sets.join(', ')}
         WHERE id = $1 AND user_id = $2`,
        values,
      )
      const updated = await client.query<DocumentRow>(
        `SELECT ${DOCUMENT_SELECT_COLUMNS}
         FROM kb_documents d
         WHERE d.id = $1 AND d.user_id = $2`,
        [documentId, userId],
      )
      return { row: updated.rows[0]!, kbId: current.kb_id, renamed: nextName !== current.name }
    })
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.document.update',
      result: 'success',
      requestId: context.requestId,
      target: result.row.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        kb_id: result.kbId,
        document_id: documentId,
        enabled: result.row.enabled,
        renamed: result.renamed,
      },
    })
    return mapDocument(result.row)
  }

  async deleteDocument(userId: string, documentId: string, context: RequestContext): Promise<void> {
    if (!isUuid(documentId)) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    const toClean = await this.withUserContext(userId, async (client) => {
      const docRes = await client.query<{
        id: string
        kb_id: string
        name: string
        file_id: string | null
      }>(
        `SELECT id, kb_id, name, file_id
         FROM kb_documents
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [documentId, userId],
      )
      const doc = docRes.rows[0]
      if (!doc) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
      let cleanup: { id: string; objectKey: string; fileId: string } | undefined
      if (doc.file_id) {
        const fileRes = await client.query<{ id: string; object_key: string }>(
          `SELECT id, object_key
           FROM files
           WHERE id = $1 AND user_id = $2
           FOR UPDATE`,
          [doc.file_id, userId],
        )
        const file = fileRes.rows[0]
        if (file) {
          await client.query(`UPDATE files SET status = 'deleted' WHERE id = $1 AND user_id = $2`, [
            file.id,
            userId,
          ])
          const job = await client.query<{ id: string }>(
            `INSERT INTO cleanup_jobs (user_id, resource_type, resource_id, object_key, status)
             VALUES ($1, 'file', $2, $3, 'pending')
             RETURNING id`,
            [userId, file.id, file.object_key],
          )
          cleanup = { id: job.rows[0]!.id, objectKey: file.object_key, fileId: file.id }
        }
      }
      await client.query(
        `UPDATE async_jobs
         SET status = 'canceled', updated_at = now(), finished_at = now()
         WHERE user_id = $1 AND type = 'kb_ingest'
           AND payload->>'document_id' = $2
           AND status IN ('queued', 'running')`,
        [userId, doc.id],
      )
      await client.query(
        `DELETE FROM outbox
         WHERE aggregate_type = 'kb_document' AND aggregate_id = $1 AND status = 'pending'`,
        [doc.id],
      )
      await client.query('DELETE FROM kb_documents WHERE id = $1 AND user_id = $2', [
        doc.id,
        userId,
      ])
      return { doc, cleanup }
    })

    if (toClean.cleanup) {
      const cleanup = toClean.cleanup
      try {
        await this.storage.deleteObject(cleanup.objectKey)
        await this.withUserContext(userId, async (client) => {
          await client.query(
            `UPDATE cleanup_jobs
             SET status = 'succeeded', updated_at = now()
             WHERE id = $1 AND user_id = $2`,
            [cleanup.id, userId],
          )
        })
      } catch (err) {
        const message = err instanceof Error ? err.message.slice(0, 300) : 'object delete failed'
        this.logger?.warn(
          { cleanup_job_id: cleanup.id, file_id: cleanup.fileId, error: message },
          'object cleanup failed; queued for retry',
        )
        await this.withUserContext(userId, async (client) => {
          await client.query(
            `UPDATE cleanup_jobs
             SET status = 'pending', attempt = attempt + 1, last_error = $3,
                 next_run_at = now() + interval '5 minutes', updated_at = now()
             WHERE id = $1 AND user_id = $2`,
            [cleanup.id, userId, message],
          )
        }).catch(() => undefined)
      }
    }

    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.document.delete',
      result: 'success',
      requestId: context.requestId,
      target: toClean.doc.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { kb_id: toClean.doc.kb_id, document_id: toClean.doc.id },
    })
  }

  async listDocumentChunks(
    userId: string,
    documentId: string,
    query: Record<string, unknown>,
  ): Promise<{ items: ChunkView[]; next_cursor: string | null }> {
    if (!isUuid(documentId)) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    const limit = parseLimit(typeof query.limit === 'string' ? query.limit : undefined)
    const cursor = decodeChunkCursor(typeof query.cursor === 'string' ? query.cursor : undefined)
    const rows = await this.withUserContext(userId, async (client) => {
      const docRes = await client.query<{ id: string; status: string; generation: number }>(
        `SELECT id, status::text AS status, generation
         FROM kb_documents
         WHERE id = $1 AND user_id = $2`,
        [documentId, userId],
      )
      const doc = docRes.rows[0]
      if (!doc) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
      if (doc.status !== 'indexed') {
        throw new AppError(409, 'CONFLICT', '文档尚未完成索引，暂无分块')
      }
      const values: unknown[] = [userId, documentId, doc.generation]
      let cursorClause = ''
      if (cursor) {
        values.push(cursor.seq, cursor.id)
        cursorClause = `AND (seq, id) > ($${values.length - 1}::int, $${values.length}::uuid)`
      }
      values.push(limit + 1)
      const res = await client.query<ChunkRow>(
        `SELECT ${CHUNK_COLUMNS}
         FROM kb_chunks
         WHERE user_id = $1 AND document_id = $2 AND generation = $3 ${cursorClause}
         ORDER BY seq ASC, id ASC
         LIMIT $${values.length}`,
        values,
      )
      return res.rows
    })
    const hasMore = rows.length > limit
    const page = hasMore ? rows.slice(0, limit) : rows
    const last = page[page.length - 1]
    return {
      items: page.map(mapChunk),
      next_cursor: hasMore && last ? encodeChunkCursor(last.seq, last.id) : null,
    }
  }

  async insertChunk(
    userId: string,
    documentId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<ChunkView> {
    if (!isUuid(documentId)) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
    const parsed = insertChunkSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const content = validateChunkContent(parsed.data.content)
    const afterSeq = parsed.data.after_seq

    const initial = await this.withUserContext(userId, async (client) => {
      const res = await client.query<{
        id: string
        kb_id: string
        name: string
        status: string
        generation: number
        kb_status: string
        embedding_model_id: string
      }>(
        `SELECT d.id, d.kb_id, d.name, d.status::text AS status, d.generation,
                kb.status::text AS kb_status, kb.embedding_model_id
         FROM kb_documents d
         JOIN knowledge_bases kb ON kb.id = d.kb_id AND kb.user_id = d.user_id
         WHERE d.id = $1 AND d.user_id = $2`,
        [documentId, userId],
      )
      const row = res.rows[0]
      if (!row) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
      return row
    })
    if (initial.status !== 'indexed') {
      throw new AppError(409, 'CONFLICT', '文档尚未完成索引，无法插入分块')
    }
    if (initial.kb_status === 'reindexing') {
      throw new AppError(409, 'KB_REINDEXING', '知识库正在重建索引，暂时无法编辑分块')
    }
    const { vectors, connection } = await this.embedding.embedTexts({
      userId,
      modelId: initial.embedding_model_id,
      texts: [content],
      source: 'kb_ingest_embedding',
      requestId: context.requestId,
    })
    const vector = vectors[0]!
    const tokenCount = Math.max(1, estimateTokens(content))
    const result = await this.withUserContext(userId, async (client) => {
      const lockedRes = await client.query<{ id: string; status: string; generation: number }>(
        `SELECT id, status::text AS status, generation
         FROM kb_documents
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [documentId, userId],
      )
      const locked = lockedRes.rows[0]
      if (!locked) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
      if (locked.status !== 'indexed' || locked.generation !== initial.generation) {
        throw new AppError(409, 'CONFLICT', '文档状态已变化，请刷新后重试')
      }
      const kbRes = await client.query<{ status: string; embedding_model_id: string }>(
        `SELECT status::text AS status, embedding_model_id
         FROM knowledge_bases
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [initial.kb_id, userId],
      )
      const kb = kbRes.rows[0]
      if (!kb) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
      if (kb.status === 'reindexing' || kb.embedding_model_id !== connection.modelId) {
        throw new AppError(409, 'KB_REINDEXING', '知识库正在重建索引，暂时无法编辑分块')
      }
      const bounds = await client.query<{ max_seq: number; total: number }>(
        `SELECT COALESCE(max(seq), 0)::int AS max_seq, count(*)::int AS total
         FROM kb_chunks
         WHERE user_id = $1 AND document_id = $2 AND generation = $3`,
        [userId, documentId, locked.generation],
      )
      const maxSeq = bounds.rows[0]?.max_seq ?? 0
      const total = bounds.rows[0]?.total ?? 0
      let newSeq: number
      if (afterSeq === undefined) {
        newSeq = maxSeq + 1
      } else {
        if (afterSeq > maxSeq + 1) {
          throw new AppError(400, 'VALIDATION_ERROR', 'after_seq 超出允许范围', [
            { field: 'after_seq', reason: 'out_of_range' },
          ])
        }
        newSeq = afterSeq
        if (newSeq <= maxSeq) {
          await client.query(
            `UPDATE kb_chunks
             SET seq = seq + 1, updated_at = now()
             WHERE user_id = $1 AND document_id = $2 AND generation = $3 AND seq >= $4`,
            [userId, documentId, locked.generation, newSeq],
          )
        }
      }
      const inserted = await client.query<ChunkRow>(
        `INSERT INTO kb_chunks
           (user_id, kb_id, document_id, generation, seq, content, token_count, enabled,
            embedding_model_id, embedding_dim, embedding, metadata, search_tsv)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9, $10::vector, $11::jsonb,
                 CASE WHEN $12 = '' THEN to_tsvector('simple', '') ELSE $12::tsvector END)
         RETURNING ${CHUNK_COLUMNS}`,
        [
          userId,
          initial.kb_id,
          documentId,
          locked.generation,
          newSeq,
          content,
          tokenCount,
          connection.modelId,
          connection.embeddingDim,
          vectorLiteral(vector),
          JSON.stringify({ manual: true }),
          buildSearchTsv(content),
        ],
      )
      await client.query(
        `UPDATE kb_documents
         SET chunk_count = $3, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [documentId, userId, total + 1],
      )
      return {
        chunk: mapChunk(inserted.rows[0]!),
        docName: initial.name,
        kbId: initial.kb_id,
        embeddingDim: connection.embeddingDim,
      }
    })
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.chunk.create',
      result: 'success',
      requestId: context.requestId,
      target: result.docName,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        kb_id: result.kbId,
        document_id: documentId,
        chunk_id: result.chunk.id,
        seq: result.chunk.seq,
        embedding_model_id: connection.modelId,
        embedding_dim: result.embeddingDim,
      },
    })
    return result.chunk
  }

  async updateChunk(
    userId: string,
    chunkId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<ChunkView> {
    if (!isUuid(chunkId)) throw new AppError(404, 'NOT_FOUND', '分块不存在或无权访问')
    const parsed = chunkContentSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const content = validateChunkContent(parsed.data.content)

    const initial = await this.withUserContext(userId, async (client) => {
      const res = await client.query<{
        id: string
        document_id: string
        kb_id: string
        generation: number
        seq: number
        doc_status: string
        doc_generation: number
        doc_name: string
        kb_status: string
        embedding_model_id: string
      }>(
        `SELECT c.id, c.document_id, c.kb_id, c.generation, c.seq,
                d.status::text AS doc_status, d.generation AS doc_generation,
                d.name AS doc_name, kb.status::text AS kb_status, kb.embedding_model_id
         FROM kb_chunks c
         JOIN kb_documents d ON d.id = c.document_id AND d.user_id = c.user_id
         JOIN knowledge_bases kb ON kb.id = c.kb_id AND kb.user_id = c.user_id
         WHERE c.id = $1 AND c.user_id = $2`,
        [chunkId, userId],
      )
      const row = res.rows[0]
      if (!row) throw new AppError(404, 'NOT_FOUND', '分块不存在或无权访问')
      return row
    })
    if (initial.doc_status !== 'indexed' || initial.doc_generation !== initial.generation) {
      throw new AppError(409, 'CONFLICT', '文档尚未完成索引，无法编辑分块')
    }
    if (initial.kb_status === 'reindexing') {
      throw new AppError(409, 'KB_REINDEXING', '知识库正在重建索引，暂时无法编辑分块')
    }
    const { vectors, connection } = await this.embedding.embedTexts({
      userId,
      modelId: initial.embedding_model_id,
      texts: [content],
      source: 'kb_ingest_embedding',
      requestId: context.requestId,
    })
    const vector = vectors[0]!
    const tokenCount = Math.max(1, estimateTokens(content))
    const result = await this.withUserContext(userId, async (client) => {
      const chunkRes = await client.query<{
        id: string
        document_id: string
        kb_id: string
        generation: number
        seq: number
      }>(
        `SELECT id, document_id, kb_id, generation, seq
         FROM kb_chunks
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [chunkId, userId],
      )
      const chunk = chunkRes.rows[0]
      if (!chunk) throw new AppError(404, 'NOT_FOUND', '分块不存在或无权访问')
      const docRes = await client.query<{
        status: string
        generation: number
        kb_status: string
        embedding_model_id: string
      }>(
        `SELECT d.status::text AS status, d.generation,
                kb.status::text AS kb_status, kb.embedding_model_id
         FROM kb_documents d
         JOIN knowledge_bases kb ON kb.id = d.kb_id AND kb.user_id = d.user_id
         WHERE d.id = $1 AND d.user_id = $2
         FOR UPDATE OF d`,
        [initial.document_id, userId],
      )
      const doc = docRes.rows[0]
      if (!doc) throw new AppError(409, 'CONFLICT', '文档已不存在')
      if (doc.status !== 'indexed' || doc.generation !== chunk.generation) {
        throw new AppError(409, 'CONFLICT', '文档状态已变化，请刷新后重试')
      }
      if (doc.kb_status === 'reindexing' || doc.embedding_model_id !== connection.modelId) {
        throw new AppError(409, 'KB_REINDEXING', '知识库正在重建索引，暂时无法编辑分块')
      }
      const updated = await client.query<ChunkRow>(
        `UPDATE kb_chunks
         SET content = $3,
             token_count = $4,
             embedding_model_id = $5,
             embedding_dim = $6,
             embedding = $7::vector,
             metadata = COALESCE(metadata, '{}'::jsonb) || '{"manual": true}'::jsonb,
             search_tsv = CASE WHEN $8 = '' THEN to_tsvector('simple', '')
                               ELSE $8::tsvector END,
             updated_at = now()
         WHERE id = $1 AND user_id = $2
         RETURNING ${CHUNK_COLUMNS}`,
        [
          chunkId,
          userId,
          content,
          tokenCount,
          connection.modelId,
          connection.embeddingDim,
          vectorLiteral(vector),
          buildSearchTsv(content),
        ],
      )
      await client.query(
        `UPDATE kb_documents SET updated_at = now() WHERE id = $1 AND user_id = $2`,
        [initial.document_id, userId],
      )
      return { chunk: mapChunk(updated.rows[0]!) }
    })
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.chunk.update',
      result: 'success',
      requestId: context.requestId,
      target: initial.doc_name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        kb_id: initial.kb_id,
        document_id: initial.document_id,
        chunk_id: result.chunk.id,
        embedding_model_id: connection.modelId,
        embedding_dim: connection.embeddingDim,
      },
    })
    return result.chunk
  }

  async deleteChunk(userId: string, chunkId: string, context: RequestContext): Promise<void> {
    if (!isUuid(chunkId)) throw new AppError(404, 'NOT_FOUND', '分块不存在或无权访问')
    const info = await this.withUserContext(userId, async (client) => {
      const chunkRes = await client.query<{
        id: string
        document_id: string
        kb_id: string
        generation: number
        seq: number
      }>(
        `SELECT id, document_id, kb_id, generation, seq
         FROM kb_chunks
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [chunkId, userId],
      )
      const chunk = chunkRes.rows[0]
      if (!chunk) throw new AppError(404, 'NOT_FOUND', '分块不存在或无权访问')
      const docRes = await client.query<{
        id: string
        name: string
        status: string
        generation: number
      }>(
        `SELECT id, name, status::text AS status, generation
         FROM kb_documents
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [chunk.document_id, userId],
      )
      const doc = docRes.rows[0]
      if (!doc) throw new AppError(404, 'NOT_FOUND', '文档不存在或无权访问')
      if (doc.status !== 'indexed' || doc.generation !== chunk.generation) {
        throw new AppError(409, 'CONFLICT', '文档状态已变化，请刷新后重试')
      }
      await client.query('DELETE FROM kb_chunks WHERE id = $1 AND user_id = $2', [chunkId, userId])
      await client.query(
        `UPDATE kb_chunks
         SET seq = seq - 1, updated_at = now()
         WHERE user_id = $1 AND document_id = $2 AND generation = $3 AND seq > $4`,
        [userId, chunk.document_id, chunk.generation, chunk.seq],
      )
      await client.query(
        `UPDATE kb_documents
         SET chunk_count = GREATEST(chunk_count - 1, 0), updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [chunk.document_id, userId],
      )
      return { docName: doc.name, kbId: chunk.kb_id, documentId: chunk.document_id, seq: chunk.seq }
    })
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.chunk.delete',
      result: 'success',
      requestId: context.requestId,
      target: info.docName,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        kb_id: info.kbId,
        document_id: info.documentId,
        chunk_id: chunkId,
        seq: info.seq,
      },
    })
  }

  async listKnowledgeBaseAgents(
    userId: string,
    kbId: string,
  ): Promise<{ items: { id: string; name: string }[] }> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const items = await this.withUserContext(userId, async (client) => {
      const kb = await client.query<{ id: string }>(
        `SELECT id FROM knowledge_bases WHERE id = $1 AND user_id = $2`,
        [kbId, userId],
      )
      if (kb.rows.length === 0) {
        throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
      }
      const res = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM agents
         WHERE user_id = $1 AND $2::uuid = ANY(kb_ids)
         ORDER BY name ASC, id ASC`,
        [userId, kbId],
      )
      return res.rows
    })
    return { items }
  }

  async deleteKnowledgeBase(userId: string, kbId: string, context: RequestContext): Promise<void> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const result = await this.withUserContext(userId, async (client) => {
      const kbRes = await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM knowledge_bases WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [kbId, userId],
      )
      const kb = kbRes.rows[0]
      if (!kb) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
      const docsRes = await client.query<{ id: string }>(
        `SELECT id FROM kb_documents WHERE kb_id = $1 AND user_id = $2`,
        [kbId, userId],
      )
      const docIds = docsRes.rows.map((row) => row.id)

      const filesRes = await client.query<{ id: string; object_key: string }>(
        `SELECT DISTINCT f.id, f.object_key
         FROM files f
         JOIN kb_documents d ON d.file_id = f.id AND d.user_id = f.user_id
         WHERE d.kb_id = $1 AND d.user_id = $2 AND f.status <> 'deleted'`,
        [kbId, userId],
      )
      const cleanupJobs: { id: string; objectKey: string; fileId: string }[] = []
      for (const file of filesRes.rows) {
        await client.query(`UPDATE files SET status = 'deleted' WHERE id = $1 AND user_id = $2`, [
          file.id,
          userId,
        ])
        const job = await client.query<{ id: string }>(
          `INSERT INTO cleanup_jobs (user_id, resource_type, resource_id, object_key, status)
           VALUES ($1, 'file', $2, $3, 'pending')
           RETURNING id`,
          [userId, file.id, file.object_key],
        )
        cleanupJobs.push({ id: job.rows[0]!.id, objectKey: file.object_key, fileId: file.id })
      }

      const canceled = await client.query<{ id: string; type: string }>(
        `UPDATE async_jobs
         SET status = 'canceled', error_code = 'CANCELED', error_message = '已取消',
             finished_at = now(), updated_at = now()
         WHERE user_id = $1
           AND status IN ('queued', 'running')
           AND (
             (type = 'kb_ingest' AND (payload->>'kb_id' = $2 OR payload->>'document_id' = ANY($3::text[])))
             OR (type = 'kb_reindex' AND payload->>'kb_id' = $2)
           )
         RETURNING id, type::text AS type`,
        [userId, kbId, docIds],
      )
      if (docIds.length > 0) {
        await client.query(
          `DELETE FROM outbox
           WHERE aggregate_type = 'kb_document' AND aggregate_id = ANY($1::uuid[]) AND status = 'pending'`,
          [docIds],
        )
      }
      const unboundAgents = await client.query<{ id: string }>(
        `UPDATE agents
         SET kb_ids = array_remove(kb_ids, $2::uuid), version = version + 1, updated_at = now()
         WHERE user_id = $1 AND $2::uuid = ANY(kb_ids)
         RETURNING id`,
        [userId, kbId],
      )
      const unboundProjects = await client.query<{ project_id: string }>(
        `SELECT project_id FROM project_kbs WHERE kb_id = $1 AND user_id = $2`,
        [kbId, userId],
      )
      await client.query('DELETE FROM knowledge_bases WHERE id = $1 AND user_id = $2', [
        kbId,
        userId,
      ])
      return {
        kb,
        documentCount: docIds.length,
        cleanupJobs,
        canceledJobs: canceled.rows,
        unboundAgentIds: unboundAgents.rows.map((row) => row.id),
        unboundProjectIds: unboundProjects.rows.map((row) => row.project_id),
      }
    })

    for (const cleanup of result.cleanupJobs) {
      try {
        await this.storage.deleteObject(cleanup.objectKey)
        await this.withUserContext(userId, async (client) => {
          await client.query(
            `UPDATE cleanup_jobs
             SET status = 'succeeded', updated_at = now()
             WHERE id = $1 AND user_id = $2`,
            [cleanup.id, userId],
          )
        })
      } catch (err) {
        const message = err instanceof Error ? err.message.slice(0, 300) : 'object delete failed'
        this.logger?.warn(
          { cleanup_job_id: cleanup.id, file_id: cleanup.fileId, error: message },
          'object cleanup failed; queued for retry',
        )
        await this.withUserContext(userId, async (client) => {
          await client.query(
            `UPDATE cleanup_jobs
             SET status = 'pending', attempt = attempt + 1, last_error = $3,
                 next_run_at = now() + interval '5 minutes', updated_at = now()
             WHERE id = $1 AND user_id = $2`,
            [cleanup.id, userId, message],
          )
        }).catch(() => undefined)
      }
    }

    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.delete',
      result: 'success',
      requestId: context.requestId,
      target: result.kb.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        kb_id: result.kb.id,
        document_count: result.documentCount,
        canceled_job_count: result.canceledJobs.length,
        unbound_agent_count: result.unboundAgentIds.length,
        unbound_project_count: result.unboundProjectIds.length,
      },
    })
    if (result.canceledJobs.length > 0) {
      await this.audit.log({
        userId,
        category: '知识库与资源',
        action: 'kb.jobs.canceled',
        result: 'success',
        requestId: context.requestId,
        target: result.kb.name,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: {
          kb_id: result.kb.id,
          count: result.canceledJobs.length,
          job_ids: result.canceledJobs.map((job) => job.id),
          job_types: Array.from(new Set(result.canceledJobs.map((job) => job.type))),
        },
      })
    }
  }

  async reindexKnowledgeBase(
    userId: string,
    kbId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<{ kind: 'kb'; kb: KnowledgeBaseView } | { kind: 'job'; job: JobView }> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const parsed = reindexSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const input = parsed.data
    const result = await this.withUserContext(userId, async (client) => {
      const kbRes = await client.query<{
        id: string
        name: string
        embedding_model_id: string
        status: string
        reindex_from_model_id: string | null
        reindex_job_id: string | null
      }>(
        `SELECT id, name, embedding_model_id, status::text AS status,
                reindex_from_model_id, reindex_job_id
         FROM knowledge_bases
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [kbId, userId],
      )
      const kb = kbRes.rows[0]
      if (!kb) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
      await this.validateModel(
        client,
        userId,
        input.embedding_model_id,
        'embedding_model_id',
        'embedding',
      )
      const active = await client.query<{ id: string }>(
        `SELECT id FROM async_jobs
         WHERE user_id = $1 AND type = 'kb_reindex'
           AND status IN ('queued', 'running')
           AND payload->>'kb_id' = $2
         LIMIT 1`,
        [userId, kbId],
      )
      if (active.rowCount) {
        throw new AppError(409, 'CONFLICT', '知识库正在重建中，请等待完成或稍后重试')
      }
      const docCountRes = await client.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM kb_documents WHERE kb_id = $1 AND user_id = $2`,
        [kbId, userId],
      )
      const docCount = docCountRes.rows[0]?.count ?? 0
      if (docCount === 0) {
        await client.query(
          `UPDATE knowledge_bases
           SET embedding_model_id = $3, status = 'ready',
               reindex_from_model_id = NULL, reindex_job_id = NULL, updated_at = now()
           WHERE id = $1 AND user_id = $2`,
          [kbId, userId, input.embedding_model_id],
        )
        const updated = await client.query<KnowledgeBaseRow>(
          `SELECT ${KB_COLUMNS} FROM knowledge_bases kb WHERE kb.id = $1 AND kb.user_id = $2`,
          [kbId, userId],
        )
        return {
          kind: 'kb' as const,
          kb: mapKnowledgeBase(updated.rows[0]!),
          oldModelId: kb.embedding_model_id,
        }
      }
      if (input.confirm !== true) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          '更换嵌入模型将重建全部分段，请传 confirm=true 确认',
          [{ field: 'confirm', reason: 'required' }],
        )
      }
      if (kb.status === 'ready' && kb.embedding_model_id === input.embedding_model_id) {
        throw new AppError(400, 'VALIDATION_ERROR', '新嵌入模型与当前模型相同', [
          { field: 'embedding_model_id', reason: 'same_model' },
        ])
      }
      const fromModelId =
        kb.status === 'reindexing'
          ? (kb.reindex_from_model_id ?? kb.embedding_model_id)
          : kb.embedding_model_id
      const jobRes = await client.query<{ id: string }>(
        `INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)
         VALUES ($1, 'kb_reindex', 'queued', $2::jsonb, 3)
         RETURNING id`,
        [
          userId,
          JSON.stringify({
            kb_id: kbId,
            embedding_model_id: input.embedding_model_id,
            from_model_id: fromModelId,
          }),
        ],
      )
      const jobId = jobRes.rows[0]!.id
      await client.query(
        `UPDATE knowledge_bases
         SET embedding_model_id = $3, status = 'reindexing',
             reindex_from_model_id = $4, reindex_job_id = $5, updated_at = now()
         WHERE id = $1 AND user_id = $2`,
        [kbId, userId, input.embedding_model_id, fromModelId, jobId],
      )
      const jobRow = await client.query<JobRow>(
        `SELECT id, type::text AS type, status::text AS status, progress, attempt, max_attempts,
                run_after, started_at, finished_at, error_code, error_message, result,
                created_at, updated_at
         FROM async_jobs
         WHERE id = $1 AND user_id = $2`,
        [jobId, userId],
      )
      return { kind: 'job' as const, job: mapJob(jobRow.rows[0]!), oldModelId: fromModelId }
    })
    if (result.kind === 'kb') {
      await this.audit.log({
        userId,
        category: '知识库与资源',
        action: 'kb.reindex',
        result: 'success',
        requestId: context.requestId,
        target: result.kb.name,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: {
          kb_id: result.kb.id,
          from_model_id: result.oldModelId,
          to_model_id: input.embedding_model_id,
          immediate: true,
        },
      })
      return { kind: 'kb', kb: result.kb }
    }
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.reindex.start',
      result: 'success',
      requestId: context.requestId,
      target: result.job.id,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        kb_id: kbId,
        job_id: result.job.id,
        from_model_id: result.oldModelId,
        to_model_id: input.embedding_model_id,
      },
    })
    return { kind: 'job', job: result.job }
  }

  async searchTest(
    userId: string,
    kbId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<SearchTestResult> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const parsed = searchTestSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const query = parsed.data.query.trim()
    if (!query) {
      throw new AppError(400, 'VALIDATION_ERROR', '检索内容不能为空', [
        { field: 'query', reason: 'blank' },
      ])
    }
    const kb = await this.retrieval.loadSearchableKb(userId, kbId)
    if (!kb) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    if (kb.status === 'reindexing') {
      throw new AppError(409, 'KB_REINDEXING', '知识库正在重建索引，暂时无法检索，请等待重建完成')
    }
    const started = Date.now()
    const config = kb.search_config
    const outcome = await this.retrieval.searchSingleKb({ userId, kb, query, context })
    if (!outcome.hasChunks) {
      const duration = Date.now() - started
      await this.recordSearchHistory(
        userId,
        kbId,
        query,
        { ...config, ...(outcome.rerankStatus ? { rerank: outcome.rerankStatus } : {}) },
        [],
        duration,
      )
      return {
        duration_ms: duration,
        items: [],
        ...(outcome.rerankStatus ? { rerank: outcome.rerankStatus } : {}),
        query_rewritten: outcome.queryRewritten ?? false,
        effective_query: outcome.effectiveQuery ?? query,
        query_rewrite_error_code: outcome.queryRewriteErrorCode ?? null,
        query_rewrite_model_id: outcome.queryRewriteModelId ?? null,
      }
    }
    const budgeted = selectByTokenBudget(outcome.rows, config.limit)
    const items: SearchTestItem[] = budgeted.map((row) => ({
      chunk_id: row.chunk_id,
      doc_id: row.doc_id,
      doc_name: row.doc_name,
      seq: row.seq,
      score: row.score,
      score_detail: row.score_detail,
      content: row.content,
    }))
    const duration = Date.now() - started
    await this.recordSearchHistory(
      userId,
      kbId,
      query,
      {
        ...config,
        embedding_model_id: kb.embedding_model_id,
        ...(outcome.embeddingDim ? { embedding_dim: outcome.embeddingDim } : {}),
        ...(outcome.rerankStatus ? { rerank: outcome.rerankStatus } : {}),
      },
      items.slice(0, 50).map((item) => ({
        chunk_id: item.chunk_id,
        doc_id: item.doc_id,
        doc_name: item.doc_name,
        seq: item.seq,
        score: item.score,
        score_detail: item.score_detail,
      })),
      duration,
    )
    return {
      duration_ms: duration,
      items,
      ...(outcome.rerankStatus ? { rerank: outcome.rerankStatus } : {}),
      query_rewritten: outcome.queryRewritten ?? false,
      effective_query: outcome.effectiveQuery ?? query,
      query_rewrite_error_code: outcome.queryRewriteErrorCode ?? null,
      query_rewrite_model_id: outcome.queryRewriteModelId ?? null,
    }
  }

  private async recordSearchHistory(
    userId: string,
    kbId: string,
    query: string,
    configSnapshot: Record<string, unknown>,
    results: unknown[],
    durationMs: number,
  ): Promise<void> {
    await this.withUserContext(userId, async (client) => {
      await client.query(
        `INSERT INTO kb_test_history
           (user_id, kb_id, query, config_snapshot, results, duration_ms)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)`,
        [
          userId,
          kbId,
          query.slice(0, 512),
          JSON.stringify(configSnapshot),
          JSON.stringify(results),
          Math.max(0, Math.round(durationMs)),
        ],
      )
    })
  }

  /** 已配置的网站同步站点列表（GET /knowledge-bases/{id}/websites）。 */
  async listWebsites(userId: string, kbId: string): Promise<{ items: WebsiteSiteView[] }> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const rows = await this.withUserContext(userId, async (client) => {
      const kb = await client.query(
        'SELECT id FROM knowledge_bases WHERE id = $1 AND user_id = $2',
        [kbId, userId],
      )
      if (!kb.rowCount) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
      const res = await client.query<WebsiteSiteRow>(
        `SELECT ${WEBSITE_SITE_COLUMNS}
         FROM kb_websites
         WHERE kb_id = $1 AND user_id = $2
         ORDER BY created_at ASC, id ASC`,
        [kbId, userId],
      )
      return res.rows
    })
    return { items: rows.map(mapWebsiteSite) }
  }

  /**
   * 网站抓取同步（POST /knowledge-bases/{id}/websites/sync）。
   *
   * 每个站点独立抓取与落库：单站点失败只记录该站点的错误码/原因，不影响其它站点；
   * 抓取一律走 `fetchWebsitePage`（复用既有 SSRF 防护与 HTTPS:443 出站约束）。
   * 去重/增量：同一知识库按归一化站点地址唯一；正文哈希未变化时返回 unchanged 不重跑索引，
   * 变化时更新暂存正文并递增文档代次重新入队；新站点创建 `<host> - 网站同步` 文档。
   * 失败站点会写入 `kb_websites.last_status=failed`，再次提交同一地址即重试。
   */
  async syncWebsites(
    userId: string,
    kbId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<{ items: WebsiteSyncItemView[] }> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const parsed = websiteSyncSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    await this.withUserContext(userId, async (client) => {
      const kb = await client.query(
        'SELECT id FROM knowledge_bases WHERE id = $1 AND user_id = $2',
        [kbId, userId],
      )
      if (!kb.rowCount) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    })
    const requested = parsed.data.sites ?? [
      { url: parsed.data.url!, selector: parsed.data.selector ?? null },
    ]
    // 同一请求内按归一化地址去重（保留首次出现顺序），避免重复抓取与重复入队。
    const deduped: Array<{ url: string; selector: string | null }> = []
    const seen = new Set<string>()
    for (const site of requested) {
      const selector = site.selector?.trim() ? site.selector.trim() : null
      const key = normalizeWebsiteKeyLoose(site.url)
      if (seen.has(key)) continue
      seen.add(key)
      deduped.push({ url: site.url.trim(), selector })
    }
    const items: WebsiteSyncItemView[] = []
    for (const site of deduped) {
      try {
        items.push(await this.syncOneWebsite(userId, kbId, site))
      } catch (err) {
        this.logger?.warn(
          {
            event: 'kb_website_sync_failed',
            kb_id: kbId,
            error: err instanceof Error ? err.message : String(err),
          },
          'website sync failed unexpectedly',
        )
        items.push({
          url: site.url,
          normalized_url: normalizeWebsiteKeyLoose(site.url),
          status: 'failed',
          document_id: null,
          content_hash: null,
          title: null,
          message: '同步失败，请稍后重试',
          error_code: 'SYNC_FAILED',
          retryable: true,
        })
      }
    }
    const count = (status: WebsiteSyncStatus) =>
      items.filter((item) => item.status === status).length
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.website_sync',
      result: items.every((item) => item.status !== 'failed') ? 'success' : 'failed',
      requestId: context.requestId,
      target: kbId,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        kb_id: kbId,
        total: items.length,
        synced: count('synced'),
        unchanged: count('unchanged'),
        empty: count('empty'),
        failed: count('failed'),
      },
    })
    return { items }
  }

  private async recordWebsiteFailure(
    userId: string,
    kbId: string,
    site: { url: string; selector: string | null },
    normalizedKey: string,
    status: 'failed' | 'empty',
    errorCode: string,
    message: string,
  ): Promise<{ documentId: string | null; contentHash: string | null }> {
    try {
      return await this.withUserContext(userId, async (client) => {
        const existing = await client.query<{
          id: string
          document_id: string | null
          content_hash: string | null
        }>(
          `SELECT id, document_id, content_hash FROM kb_websites
           WHERE kb_id = $1 AND normalized_url = $2 AND user_id = $3
           FOR UPDATE`,
          [kbId, normalizedKey, userId],
        )
        const row = existing.rows[0]
        if (row) {
          await client.query(
            `UPDATE kb_websites
             SET url = $3, selector = $4, last_status = $5, last_error_code = $6,
                 last_error_message = $7, last_attempt_at = now(), updated_at = now()
             WHERE id = $1 AND user_id = $2`,
            [
              row.id,
              userId,
              site.url.slice(0, 2048),
              site.selector,
              status,
              errorCode,
              message.slice(0, 300),
            ],
          )
          return { documentId: row.document_id, contentHash: row.content_hash }
        }
        await client.query(
          `INSERT INTO kb_websites
             (user_id, kb_id, url, normalized_url, selector, last_status,
              last_error_code, last_error_message, last_attempt_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
           ON CONFLICT (kb_id, normalized_url) DO UPDATE
           SET url = EXCLUDED.url, selector = EXCLUDED.selector, last_status = EXCLUDED.last_status,
               last_error_code = EXCLUDED.last_error_code, last_error_message = EXCLUDED.last_error_message,
               last_attempt_at = now(), updated_at = now()`,
          [
            userId,
            kbId,
            site.url.slice(0, 2048),
            normalizedKey.slice(0, 2048),
            site.selector,
            status,
            errorCode,
            message.slice(0, 300),
          ],
        )
        return { documentId: null, contentHash: null }
      })
    } catch (err) {
      this.logger?.warn(
        {
          event: 'kb_website_failure_record_failed',
          kb_id: kbId,
          error: err instanceof Error ? err.message : String(err),
        },
        'failed to record website sync failure',
      )
      return { documentId: null, contentHash: null }
    }
  }

  private async syncOneWebsite(
    userId: string,
    kbId: string,
    site: { url: string; selector: string | null },
  ): Promise<WebsiteSyncItemView> {
    let fetched
    try {
      fetched = await fetchWebsitePage(site.url, {
        selector: site.selector,
        ...(this.websiteDnsLookup ? { dnsLookup: this.websiteDnsLookup } : {}),
        ...(this.websiteRequest ? { request: this.websiteRequest } : {}),
      })
    } catch (err) {
      const failure =
        err instanceof WebsiteFetchError
          ? err
          : new WebsiteFetchError('FETCH_NETWORK', '抓取失败，请稍后重试', true)
      const key = normalizeWebsiteKeyLoose(site.url)
      const status: 'failed' | 'empty' = failure.code === 'EMPTY_CONTENT' ? 'empty' : 'failed'
      const recorded = await this.recordWebsiteFailure(
        userId,
        kbId,
        site,
        key,
        status,
        failure.code,
        failure.message,
      )
      return {
        url: site.url,
        normalized_url: key,
        status,
        document_id: recorded.documentId,
        content_hash: null,
        title: null,
        message: failure.message,
        error_code: failure.code,
        retryable: failure.retryable,
      }
    }
    const charCount = Array.from(fetched.text).length
    const sizeBytes = Buffer.byteLength(fetched.text, 'utf8')
    const normalizedKey = fetched.normalizedUrl
    try {
      return await this.withUserContext(userId, async (client) => {
        const existingRes = await client.query<{
          id: string
          document_id: string | null
          content_hash: string | null
        }>(
          `SELECT id, document_id, content_hash FROM kb_websites
           WHERE kb_id = $1 AND normalized_url = $2 AND user_id = $3
           FOR UPDATE`,
          [kbId, normalizedKey, userId],
        )
        const existing = existingRes.rows[0]
        let docId: string | null = null
        if (existing?.document_id) {
          const docRes = await client.query<{ id: string; generation: number }>(
            'SELECT id, generation FROM kb_documents WHERE id = $1 AND user_id = $2 FOR UPDATE',
            [existing.document_id, userId],
          )
          docId = docRes.rows[0]?.id ?? null
        }
        if (docId && existing?.content_hash === fetched.contentHash) {
          await client.query(
            `UPDATE kb_websites
             SET url = $3, selector = $4, last_status = 'unchanged', last_error_code = NULL,
                 last_error_message = NULL, last_attempt_at = now(), updated_at = now()
             WHERE id = $1 AND user_id = $2`,
            [existing.id, userId, site.url.slice(0, 2048), site.selector],
          )
          return {
            url: site.url,
            normalized_url: normalizedKey,
            status: 'unchanged' as const,
            document_id: docId,
            content_hash: fetched.contentHash,
            title: fetched.title,
            message: null,
            error_code: null,
            retryable: false,
          }
        }
        const stagingMetadata = JSON.stringify({
          website_url: normalizedKey,
          website_title: fetched.title,
          selector: site.selector,
          content_hash: fetched.contentHash,
        })
        if (docId) {
          // 内容有变化：取消该文档尚未完成的旧抓取/索引任务，递增代次后重新入队。
          await client.query(
            `UPDATE async_jobs
             SET status = 'canceled', error_code = 'CANCELED', error_message = '已被新的网站同步内容替换',
                 finished_at = now(), updated_at = now()
             WHERE user_id = $1 AND type = 'kb_ingest' AND status IN ('queued', 'running')
               AND payload->>'document_id' = $2`,
            [userId, docId],
          )
          await client.query(
            `UPDATE kb_documents
             SET status = 'pending', error_code = NULL, error_message = NULL, chunk_count = 0,
                 char_count = $3, size_bytes = $4, generation = generation + 1, updated_at = now()
             WHERE id = $1 AND user_id = $2`,
            [docId, userId, charCount, sizeBytes],
          )
          await client.query(
            `INSERT INTO kb_document_staging
               (document_id, user_id, kb_id, generation, extracted_text, char_count, metadata, parser, parser_version)
             SELECT d.id, d.user_id, d.kb_id, d.generation, $3, $4, $5::jsonb, 'website', '1.0.0'
             FROM kb_documents d WHERE d.id = $1 AND d.user_id = $2
             ON CONFLICT (document_id) DO UPDATE
             SET generation = EXCLUDED.generation, extracted_text = EXCLUDED.extracted_text,
                 char_count = EXCLUDED.char_count, metadata = EXCLUDED.metadata,
                 parser = EXCLUDED.parser, parser_version = EXCLUDED.parser_version, updated_at = now()`,
            [docId, userId, fetched.text, charCount, stagingMetadata],
          )
        } else {
          const namesRes = await client.query<{ normalized: string }>(
            'SELECT lower(btrim(name)) AS normalized FROM kb_documents WHERE kb_id = $1 AND user_id = $2',
            [kbId, userId],
          )
          const existingNames = new Set(namesRes.rows.map((row) => row.normalized))
          const finalName = nextDocumentName(websiteDocumentName(site.url), existingNames)
          const inserted = await client.query<{ id: string }>(
            `INSERT INTO kb_documents
               (user_id, kb_id, name, source_type, size_bytes, status, enabled, chunk_mode)
             VALUES ($1, $2, $3, 'website', $4, 'pending', true, 'auto')
             RETURNING id`,
            [userId, kbId, finalName, sizeBytes],
          )
          docId = inserted.rows[0]!.id
          await client.query(
            `INSERT INTO kb_document_staging
               (document_id, user_id, kb_id, generation, extracted_text, char_count, metadata, parser, parser_version)
             VALUES ($1, $2, $3, 1, $4, $5, $6::jsonb, 'website', '1.0.0')`,
            [docId, userId, kbId, fetched.text, charCount, stagingMetadata],
          )
        }
        const jobRes = await client.query<{ id: string }>(
          `INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)
           VALUES ($1, 'kb_ingest', 'queued', $2::jsonb, 3)
           RETURNING id`,
          [
            userId,
            JSON.stringify({
              document_id: docId,
              kb_id: kbId,
              idempotency_key: `website:${docId}:${fetched.contentHash.slice(0, 16)}`,
              request_hash: sha256({ website: docId, hash: fetched.contentHash }),
            }),
          ],
        )
        const jobId = jobRes.rows[0]!.id
        await client.query(
          `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
           VALUES ('kb_document', $1, 'kb.document.ingest', $2::jsonb)`,
          [docId, JSON.stringify({ job_id: jobId, document_id: docId, kb_id: kbId })],
        )
        if (existing) {
          await client.query(
            `UPDATE kb_websites
             SET url = $3, selector = $4, document_id = $5, content_hash = $6,
                 last_status = 'synced', last_error_code = NULL, last_error_message = NULL,
                 last_attempt_at = now(), last_synced_at = now(), updated_at = now()
             WHERE id = $1 AND user_id = $2`,
            [
              existing.id,
              userId,
              site.url.slice(0, 2048),
              site.selector,
              docId,
              fetched.contentHash,
            ],
          )
        } else {
          await client.query(
            `INSERT INTO kb_websites
               (user_id, kb_id, url, normalized_url, selector, document_id, content_hash,
                last_status, last_attempt_at, last_synced_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'synced', now(), now())`,
            [
              userId,
              kbId,
              site.url.slice(0, 2048),
              normalizedKey.slice(0, 2048),
              site.selector,
              docId,
              fetched.contentHash,
            ],
          )
        }
        return {
          url: site.url,
          normalized_url: normalizedKey,
          status: 'synced' as const,
          document_id: docId,
          content_hash: fetched.contentHash,
          title: fetched.title,
          message: null,
          error_code: null,
          retryable: false,
        }
      })
    } catch (err) {
      const message = '同步写入失败，请稍后重试'
      const recorded = await this.recordWebsiteFailure(
        userId,
        kbId,
        site,
        normalizedKey,
        'failed',
        'SYNC_FAILED',
        message,
      )
      this.logger?.warn(
        {
          event: 'kb_website_sync_db_failed',
          kb_id: kbId,
          error: err instanceof Error ? err.message : String(err),
        },
        'failed to persist website sync result',
      )
      return {
        url: site.url,
        normalized_url: normalizedKey,
        status: 'failed',
        document_id: recorded.documentId,
        content_hash: null,
        title: null,
        message,
        error_code: 'SYNC_FAILED',
        retryable: true,
      }
    }
  }

  /** 新建空白文档（POST /knowledge-bases/{id}/documents/blank）。 */
  async createBlankDocument(
    userId: string,
    kbId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<DocumentView> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const parsed = blankDocumentSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const content = parsed.data.content
    if (content.trim().length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', '空白文档内容不能为空', [
        { field: 'content', reason: 'blank' },
      ])
    }
    const baseName = normalizeBlankDocumentName(parsed.data.name)
    const charCount = Array.from(content).length
    const sizeBytes = Buffer.byteLength(content, 'utf8')

    const row = await this.withUserContext(userId, async (client) => {
      const kb = await client.query<{ id: string }>(
        'SELECT id FROM knowledge_bases WHERE id = $1 AND user_id = $2 FOR UPDATE',
        [kbId, userId],
      )
      if (!kb.rowCount) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
      const existingNamesRes = await client.query<{ normalized: string }>(
        'SELECT lower(btrim(name)) AS normalized FROM kb_documents WHERE kb_id = $1 AND user_id = $2',
        [kbId, userId],
      )
      const existingNames = new Set(existingNamesRes.rows.map((item) => item.normalized))
      const finalName = nextDocumentName(baseName, existingNames)
      const inserted = await client.query<DocumentRow>(
        `INSERT INTO kb_documents
           (user_id, kb_id, name, source_type, size_bytes, status, enabled, chunk_mode)
         VALUES ($1, $2, $3, 'blank', $4, 'pending', true, 'auto')
         RETURNING ${DOCUMENT_COLUMNS}`,
        [userId, kbId, finalName, sizeBytes],
      )
      const doc = inserted.rows[0]!
      await client.query(
        `INSERT INTO kb_document_staging
           (document_id, user_id, kb_id, generation, extracted_text, char_count, metadata, parser, parser_version)
         VALUES ($1, $2, $3, $4, $5, $6, '{}'::jsonb, 'blank', '1.0.0')`,
        [doc.id, userId, kbId, doc.generation, content, charCount],
      )
      const job = await client.query<{ id: string }>(
        `INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)
         VALUES ($1, 'kb_ingest', 'queued', $2::jsonb, 3)
         RETURNING id`,
        [
          userId,
          JSON.stringify({
            document_id: doc.id,
            kb_id: kbId,
            idempotency_key: `blank:${doc.id}`,
            request_hash: sha256({ blank: doc.id }),
          }),
        ],
      )
      const jobId = job.rows[0]!.id
      await client.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
         VALUES ('kb_document', $1, 'kb.document.ingest', $2::jsonb)`,
        [doc.id, JSON.stringify({ job_id: jobId, document_id: doc.id, kb_id: kbId })],
      )
      return doc
    })
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.document.create',
      result: 'success',
      requestId: context.requestId,
      target: row.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { kb_id: kbId, document_id: row.id, source_type: 'blank' },
    })
    return mapDocument(row)
  }

  async listDocumentFolders(userId: string, kbId: string): Promise<{ items: KbDocFolderView[] }> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const rows = await this.withUserContext(userId, async (client) => {
      const kb = await client.query(
        'SELECT id FROM knowledge_bases WHERE id = $1 AND user_id = $2',
        [kbId, userId],
      )
      if (!kb.rowCount) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
      const res = await client.query<KbDocFolderRow>(
        `SELECT f.id, f.name, f.created_at,
                (SELECT count(*)::int FROM kb_documents d
                   WHERE d.folder_id = f.id AND d.kb_id = f.kb_id AND d.user_id = f.user_id) AS doc_count
         FROM kb_doc_folders f
         WHERE f.kb_id = $1 AND f.user_id = $2
         ORDER BY f.created_at ASC, f.id ASC`,
        [kbId, userId],
      )
      return res.rows
    })
    return { items: rows.map(mapDocFolder) }
  }

  async createDocumentFolder(
    userId: string,
    kbId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<KbDocFolderView> {
    if (!isUuid(kbId)) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
    const parsed = createDocFolderSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const name = normalizeDocFolderName(parsed.data.name)
    let row: KbDocFolderRow
    try {
      row = await this.withUserContext(userId, async (client) => {
        const kb = await client.query(
          'SELECT id FROM knowledge_bases WHERE id = $1 AND user_id = $2',
          [kbId, userId],
        )
        if (!kb.rowCount) throw new AppError(404, 'NOT_FOUND', '知识库不存在或无权访问')
        const inserted = await client.query<Omit<KbDocFolderRow, 'doc_count'>>(
          `INSERT INTO kb_doc_folders (user_id, kb_id, name)
           VALUES ($1, $2, $3)
           RETURNING id, name, created_at`,
          [userId, kbId, name],
        )
        return { ...inserted.rows[0]!, doc_count: 0 }
      })
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new AppError(409, 'CONFLICT', '文件夹名称已存在', [
          { field: 'name', reason: 'duplicate' },
        ])
      }
      throw err
    }
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.doc_folder.create',
      result: 'success',
      requestId: context.requestId,
      target: row.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { kb_id: kbId, folder_id: row.id },
    })
    return mapDocFolder(row)
  }

  async updateDocumentFolder(
    userId: string,
    folderId: string,
    rawBody: unknown,
    context: RequestContext,
  ): Promise<KbDocFolderView> {
    if (!isUuid(folderId)) throw new AppError(404, 'NOT_FOUND', '文件夹不存在或无权访问')
    const parsed = updateDocFolderSchema.safeParse(rawBody)
    if (!parsed.success) throw zodError(parsed.error)
    const name = normalizeDocFolderName(parsed.data.name)
    let row: KbDocFolderRow
    try {
      row = await this.withUserContext(userId, async (client) => {
        const updated = await client.query<Omit<KbDocFolderRow, 'doc_count'>>(
          `UPDATE kb_doc_folders
           SET name = $3, updated_at = now()
           WHERE id = $1 AND user_id = $2
           RETURNING id, name, created_at`,
          [folderId, userId, name],
        )
        if (!updated.rowCount) throw new AppError(404, 'NOT_FOUND', '文件夹不存在或无权访问')
        const count = await client.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM kb_documents
           WHERE folder_id = $1 AND user_id = $2`,
          [folderId, userId],
        )
        return { ...updated.rows[0]!, doc_count: count.rows[0]?.count ?? 0 }
      })
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new AppError(409, 'CONFLICT', '文件夹名称已存在', [
          { field: 'name', reason: 'duplicate' },
        ])
      }
      throw err
    }
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.doc_folder.update',
      result: 'success',
      requestId: context.requestId,
      target: row.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { folder_id: row.id },
    })
    return mapDocFolder(row)
  }

  async deleteDocumentFolder(
    userId: string,
    folderId: string,
    context: RequestContext,
  ): Promise<void> {
    if (!isUuid(folderId)) throw new AppError(404, 'NOT_FOUND', '文件夹不存在或无权访问')
    const deleted = await this.withUserContext(userId, async (client) => {
      const existing = await client.query<{ id: string; name: string; kb_id: string }>(
        `SELECT id, name, kb_id FROM kb_doc_folders
         WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [folderId, userId],
      )
      const current = existing.rows[0]
      if (!current) throw new AppError(404, 'NOT_FOUND', '文件夹不存在或无权访问')
      const moved = await client.query(
        `UPDATE kb_documents SET folder_id = NULL, updated_at = now()
         WHERE user_id = $1 AND folder_id = $2`,
        [userId, folderId],
      )
      await client.query('DELETE FROM kb_doc_folders WHERE id = $1 AND user_id = $2', [
        folderId,
        userId,
      ])
      return { name: current.name, kbId: current.kb_id, movedDocCount: moved.rowCount ?? 0 }
    })
    await this.audit.log({
      userId,
      category: '知识库与资源',
      action: 'kb.doc_folder.delete',
      result: 'success',
      requestId: context.requestId,
      target: deleted.name,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        folder_id: folderId,
        kb_id: deleted.kbId,
        moved_doc_count: deleted.movedDocCount,
      },
    })
  }
}
