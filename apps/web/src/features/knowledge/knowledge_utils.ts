import { ApiError } from '../../auth_store'
import { errorMessage, fieldError } from '../../lib/errors'
import type { KbDocument, KnowledgeBase, Model, Provider } from '../../api/endpoints'
import { formatBytes } from '../../lib/format'

export { formatBytes }

export const KB_CREATE_DRAFT_KEY = 'agentstudio.kb_create_draft'

export const KB_ACCEPTED_EXTENSIONS = [
  '.txt',
  '.md',
  '.markdown',
  '.docx',
  '.csv',
  '.xlsx',
  '.pdf',
  '.html',
  '.htm',
  '.pptx',
] as const

export const KB_ACCEPT_ATTR = KB_ACCEPTED_EXTENSIONS.join(',')
export const KB_MAX_FILE_BYTES = 500 * 1024 * 1024

/** 图片数据集：单图格式、单张上限与批量上限（与 docs/api_contract.md 一致）。 */
export const KB_IMAGE_ACCEPTED_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
] as const
export const KB_IMAGE_ACCEPT_ATTR = KB_IMAGE_ACCEPTED_EXTENSIONS.join(',')
export const KB_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const KB_IMAGE_DATASET_MAX_FILES = 20

export interface KbCreateDraft {
  name: string
  description: string
  folder_id: string
  agent_model_id: string
  vlm_model_id: string
}

export function saveKbCreateDraft(draft: KbCreateDraft): void {
  try {
    window.sessionStorage.setItem(KB_CREATE_DRAFT_KEY, JSON.stringify(draft))
  } catch {
    // session storage may be unavailable
  }
}

export function readKbCreateDraft(): Partial<KbCreateDraft> | null {
  try {
    const raw = window.sessionStorage.getItem(KB_CREATE_DRAFT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return {
      name: typeof parsed.name === 'string' ? parsed.name : '',
      description: typeof parsed.description === 'string' ? parsed.description : '',
      folder_id: typeof parsed.folder_id === 'string' ? parsed.folder_id : '',
      agent_model_id: typeof parsed.agent_model_id === 'string' ? parsed.agent_model_id : '',
      vlm_model_id: typeof parsed.vlm_model_id === 'string' ? parsed.vlm_model_id : '',
    }
  } catch {
    return null
  }
}

export function clearKbCreateDraft(): void {
  try {
    window.sessionStorage.removeItem(KB_CREATE_DRAFT_KEY)
  } catch {
    // ignore
  }
}

export function isUsableModel(model: Model, providers: Provider[]): boolean {
  if (model.status !== 'enabled') return false
  const provider = providers.find((item) => item.id === model.provider_id)
  return provider?.key_status === 'active'
}

export function supportsVision(model: Model): boolean {
  return model.capabilities?.supports_vision === true
}

export function fileExtension(name: string): string {
  const lower = name.toLowerCase()
  const dot = lower.lastIndexOf('.')
  return dot >= 0 ? lower.slice(dot) : ''
}

export function validateKbFile(file: { name: string; size: number }): string | null {
  const ext = fileExtension(file.name)
  if (!KB_ACCEPTED_EXTENSIONS.includes(ext as (typeof KB_ACCEPTED_EXTENSIONS)[number])) {
    return `不支持的文件类型：仅支持 ${KB_ACCEPTED_EXTENSIONS.join('、')}`
  }
  if (file.size <= 0) return '文件内容为空，无法上传'
  if (file.size > KB_MAX_FILE_BYTES) return `文件超过 ${formatBytes(KB_MAX_FILE_BYTES)} 上限`
  return null
}

export function validateKbImageFile(file: { name: string; size: number }): string | null {
  const ext = fileExtension(file.name)
  if (
    !KB_IMAGE_ACCEPTED_EXTENSIONS.includes(ext as (typeof KB_IMAGE_ACCEPTED_EXTENSIONS)[number])
  ) {
    return `「${file.name}」不是支持的图片格式：仅支持 ${KB_IMAGE_ACCEPTED_EXTENSIONS.join('、')}`
  }
  if (file.size <= 0) return `「${file.name}」内容为空，无法上传`
  if (file.size > KB_IMAGE_MAX_BYTES) {
    return `「${file.name}」超过单张图片 ${formatBytes(KB_IMAGE_MAX_BYTES)} 上限`
  }
  return null
}

export function kbStatusLabel(status: KnowledgeBase['status']): string {
  return status === 'reindexing' ? '重建中' : '可用'
}

export type DocStatusTone = 'green' | 'amber' | 'red' | 'accent' | 'gray'

export function docStatusLabel(status: KbDocument['status']): string {
  switch (status) {
    case 'pending':
      return '等待处理'
    case 'processing':
      return '处理中'
    case 'indexed':
      return '已索引'
    case 'failed':
      return '失败'
  }
}

export function docStatusTone(status: KbDocument['status']): DocStatusTone {
  switch (status) {
    case 'indexed':
      return 'green'
    case 'failed':
      return 'red'
    case 'processing':
      return 'accent'
    default:
      return 'amber'
  }
}

export function docProgress(doc: Pick<KbDocument, 'status' | 'progress'>): number {
  if (doc.status === 'indexed') return 100
  const value = Number(doc.progress ?? 0)
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(99, Math.round(value)))
}

const ERROR_MESSAGES: Record<string, string> = {
  KB_REINDEXING: '知识库正在重建索引，完成后可继续搜索与编辑',
  EMBEDDING_MODEL_UNAVAILABLE: '嵌入模型不可用，请启用或更换模型后重试',
  EMBEDDING_FAILED: '向量化失败，请稍后重试',
  MODEL_UNAVAILABLE: '所选模型当前不可用，请检查模型与供应商密钥状态',
  UNSUPPORTED_FILE_TYPE: '不支持的文件类型或文件内容校验未通过',
  FILE_TOO_LARGE: '文件超过当前大小上限',
  PAYLOAD_TOO_LARGE: '文件超过当前大小上限',
  PARSE_EMPTY_TEXT: '未读取到可用文本（可能是扫描件，当前版本不支持 OCR）',
  PARSE_CORRUPTED: '文件已损坏或受密码保护，无法解析',
  VLM_FAILED: '图片理解失败，请检查图片理解模型后重试',
  VLM_NOT_CONFIGURED: '请先在知识库设置中配置图片理解模型后重试',
  KB_EXPORT_EMPTY: '知识库暂无可导出的资料，请先完成文档解析与索引',
  KB_EXPORT_NOT_FOUND: '知识库不存在或无权访问',
  KB_EXPORT_INVALID_PAYLOAD: '导出参数无效，请重新发起导出',
}

export function kbErrorText(error: unknown, fallback = '操作失败，请稍后重试'): string {
  if (error instanceof ApiError) {
    const mapped = ERROR_MESSAGES[error.code]
    if (mapped) return mapped
    return errorMessage(error, fallback)
  }
  return fallback
}

/** 把任务/文档上的错误码翻译为面向用户的文案（未知错误码保留原始说明）。 */
export function kbCodeText(code: string | null | undefined, fallback: string): string {
  if (!code) return fallback
  return ERROR_MESSAGES[code] ?? fallback
}

export function kbFieldError(error: unknown, field: string): string | undefined {
  if (error instanceof ApiError) {
    if (error.code === 'CONFLICT' && field === 'name') return '知识库名称已存在，请更换后重试'
    return fieldError(error, field)
  }
  return undefined
}

export function modelName(models: Model[], id: string | null | undefined): string {
  if (!id) return '未设置'
  return models.find((model) => model.id === id)?.name ?? '未知模型'
}

export function searchModeLabel(mode: string | undefined): string {
  if (mode === 'embedding') return '语义检索'
  if (mode === 'full_text') return '全文检索'
  return '混合检索'
}

export function searchModeShortLabel(mode: string | undefined): string {
  if (mode === 'embedding') return '语义'
  if (mode === 'full_text') return '全文'
  return '混合'
}

export function relTime(iso: string | null | undefined): string {
  if (!iso) return '刚刚'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '刚刚'
  const diff = Date.now() - t
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 86_400_000 * 30) return `${Math.floor(diff / 86_400_000)} 天前`
  const d = new Date(t)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '—'
  const d = new Date(t)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return '—'
  const d = new Date(t)
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${fmtDate(iso)} ${hh}:${mi}`
}

export type DocUiStatus = 'ready' | 'waiting' | 'running' | 'error'

export const DOC_STATUS_META: Record<DocUiStatus, { label: string; cls: DocUiStatus }> = {
  ready: { label: '已就绪', cls: 'ready' },
  waiting: { label: '排队中', cls: 'waiting' },
  running: { label: '索引向量化', cls: 'running' },
  error: { label: '训练异常', cls: 'error' },
}

export function docUiStatus(status: KbDocument['status']): DocUiStatus {
  if (status === 'indexed') return 'ready'
  if (status === 'processing') return 'running'
  if (status === 'failed') return 'error'
  return 'waiting'
}

export function docModeText(doc: KbDocument): string {
  return doc.chunk_mode === 'qa' ? '问答对提取' : '分块存储'
}

export const KB_QA_PROMPT_DEFAULT =
  '请按以下格式整理学习成果:\n<Context>\n文本\n</Context>\nQ1: 问题。\nA1: 答案。\nQ2:\nA2:\n'
export const KB_QA_PROMPT_FIXED = '\n------\n\n我们开始吧!\n\n<Context>\n{{text}}\n</Context>'
