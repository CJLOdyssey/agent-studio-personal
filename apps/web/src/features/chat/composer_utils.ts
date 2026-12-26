/**
 * 对话输入区（composer）展示层工具。
 * 仅承载可由现有附件/知识库契约直接推导的纯函数，不伪造后端不支持的字段。
 */

/** 与后端 normalizeKbIds 的截断上限保持一致（chat.service.ts）。 */
export const KB_SELECTION_LIMIT = 10

export type FileCategory = 'code' | 'data' | 'text' | 'other'

const CODE_EXTENSIONS = new Set([
  'js',
  'jsx',
  'ts',
  'tsx',
  'py',
  'java',
  'go',
  'html',
  'htm',
  'css',
  'xml',
  'yaml',
  'yml',
])

const DATA_EXTENSIONS = new Set(['json', 'csv', 'tsv'])

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'log'])

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot < 0 || dot === name.length - 1) return ''
  return name.slice(dot + 1).toLowerCase()
}

/** 类型徽标文案：扩展名大写，最多 4 个字符，避免长扩展名撑破 32px 徽标。 */
export function fileBadgeLabel(name: string): string {
  const ext = fileExtension(name)
  if (!ext) return 'FILE'
  return ext.toUpperCase().slice(0, 4)
}

export function fileCategory(name: string): FileCategory {
  const ext = fileExtension(name)
  if (CODE_EXTENSIONS.has(ext)) return 'code'
  if (DATA_EXTENSIONS.has(ext)) return 'data'
  if (TEXT_EXTENSIONS.has(ext)) return 'text'
  return 'other'
}

/** 知识库状态的可读文案；未知状态原样回退，不臆造。 */
export function kbStatusLabel(status: string | null | undefined): string {
  switch (status) {
    case 'ready':
      return '可检索'
    case 'reindexing':
      return '索引中'
    default:
      return status ? status : '状态未知'
  }
}
