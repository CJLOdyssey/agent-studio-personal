export const DATA_JOB_QUEUE_NAME = 'agentstudio-data-jobs' as const

export const DATA_JOB_TYPES = [
  'user_export',
  'kb_export',
  'audit_export',
  'usage_export',
  'backup_import',
  'data_clear',
] as const
export type DataJobType = (typeof DATA_JOB_TYPES)[number]

export function dataJobQueueJobId(jobId: string, attempt: number): string {
  return `${jobId}-a${attempt}`
}

export const EXPORT_TYPES = ['user_data', 'knowledge_base'] as const
export type ExportType = (typeof EXPORT_TYPES)[number]

export const EXPORT_DAILY_LIMIT = 3
export const EXPORT_RATE_WINDOW_HOURS = 24
export const EXPORT_FILE_TTL_HOURS = 24
export const DOWNLOAD_URL_TTL_SECONDS = 600
export const BACKUP_SCHEMA_VERSION = 1
export const BACKUP_PRODUCT = 'agentstudio' as const

export const MAX_ARCHIVE_TOTAL_BYTES = 200 * 1024 * 1024
export const MAX_ARCHIVE_FILE_BYTES = 50 * 1024 * 1024
export const MAX_ARCHIVE_FILES = 2000
export const MAX_ARCHIVE_COMPRESSION_RATIO = 100
export const MAX_ARCHIVE_RATIO_CHECK_BYTES = 1024 * 1024

export const AUDIT_RANGES = ['7d', '30d', '90d', '180d', '365d'] as const
export type AuditRange = (typeof AUDIT_RANGES)[number]

export const AUDIT_RANGE_DAYS: Record<AuditRange, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '180d': 180,
  '365d': 365,
}

export const AUDIT_DEFAULT_RETENTION_DAYS = 180

export const AUDIT_CATEGORIES = [
  '项目',
  '任务',
  '模型服务',
  '智能体',
  '知识库与资源',
  '工具与外部服务',
  '助手',
  '安全',
  '用量统计',
  '账号',
  '系统',
] as const
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number]

export interface AuditFilter {
  range: AuditRange
  category?: AuditCategory
  q?: string
}

export function auditRangeExceedsRetention(
  range: AuditRange,
  retentionDays: number = AUDIT_DEFAULT_RETENTION_DAYS,
): boolean {
  return AUDIT_RANGE_DAYS[range] > retentionDays
}

const ALLOWED_ARCHIVE_ENTRIES = new Set([
  'manifest.json',
  'account.json',
  'settings.json',
  'memories.json',
  'projects.json',
  'todos.json',
  'scheduled_tasks.json',
  'task_runs.json',
  'artifacts.json',
  'agents.json',
  'resources.json',
  'knowledge_bases.json',
  'tool_calls.json',
])
const CONVERSATION_ENTRY_RE = /^conversations\/[0-9a-f-]{36}\.json$/
const ARTIFACT_ENTRY_RE = /^artifacts\/[0-9a-f-]{36}\.md$/
const KNOWLEDGE_BASE_ENTRY_RE = /^knowledge_bases\/[0-9a-f-]{36}\.json$/
const KNOWLEDGE_BASE_FILE_ENTRY_RE =
  /^knowledge_bases\/[0-9a-f-]{36}\/files\/[0-9a-f-]{36}(\.[a-z0-9]{1,16})?$/

export function isAllowedArchiveEntry(name: string): boolean {
  if (ALLOWED_ARCHIVE_ENTRIES.has(name)) return true
  return (
    CONVERSATION_ENTRY_RE.test(name) ||
    ARTIFACT_ENTRY_RE.test(name) ||
    KNOWLEDGE_BASE_ENTRY_RE.test(name) ||
    KNOWLEDGE_BASE_FILE_ENTRY_RE.test(name)
  )
}

export const IMPORT_NAME_SUFFIX = '（导入）'
export const ARCHIVE_DANGEROUS_KEYS = [
  'api_key',
  'secret',
  'client_secret',
  'access_token',
  'refresh_token',
  'password',
  'credential',
  'credential_hint',
  'authorization',
] as const

/** Escape LIKE/ILIKE wildcards so user queries match literally with ESCAPE '\'. */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`)
}
