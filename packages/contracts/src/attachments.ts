/**
 * 对话附件与项目资料共用的文本/代码后缀基线（不含点号）。
 * 项目资料只认这份固定集合；对话附件在此基础上还接受 `text/*` 与常见纯文本后缀。
 */
export const CHAT_ATTACHMENT_EXTENSIONS = [
  'txt',
  'md',
  'markdown',
  'json',
  'csv',
  'tsv',
  'log',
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
] as const

/**
 * 对话附件额外接受的纯文本后缀。浏览器对这类文件常给出 `text/*` 之外的 MIME
 * （如 `application/x-sh`、`application/sql` 或空串），需要按后缀识别为文本类。
 */
export const CHAT_ATTACHMENT_TEXT_EXTENSIONS = [
  'sh',
  'bash',
  'zsh',
  'sql',
  'toml',
  'ini',
  'conf',
  'cfg',
  'bat',
  'cmd',
  'ps1',
  'env',
  'properties',
  'diff',
  'patch',
] as const

/** 对话附件选择器的 accept 声明：固定后缀列表 + `text/*` 通配。 */
export const CHAT_ATTACHMENT_ACCEPT = [
  ...CHAT_ATTACHMENT_EXTENSIONS.map((ext) => `.${ext}`),
  'text/*',
].join(',')

/**
 * 已知二进制后缀：即使客户端把 MIME 伪造成 `text/*` 也不按文本类放行，
 * 避免把 PDF/Office/图片等二进制文件当作文本附件上传。
 */
const BINARY_ATTACHMENT_EXTENSIONS = new Set<string>([
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'ico',
  'zip',
  'rar',
  '7z',
  'gz',
  'tar',
  'exe',
  'dll',
  'bin',
  'so',
  'dmg',
  'iso',
  'jar',
  'class',
  'mp3',
  'mp4',
  'wav',
  'mov',
  'avi',
  'ttf',
  'woff',
  'woff2',
  'psd',
])

const BASE_ATTACHMENT_EXTENSION_SET = new Set<string>(CHAT_ATTACHMENT_EXTENSIONS)
const ATTACHMENT_EXTENSION_SET = new Set<string>([
  ...CHAT_ATTACHMENT_EXTENSIONS,
  ...CHAT_ATTACHMENT_TEXT_EXTENSIONS,
])

/** 去掉路径与参数后的 MIME 主类型是否为 `text/*`。 */
export function isTextLikeMime(mime: string | null | undefined): boolean {
  const lowered = (mime ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  return lowered.startsWith('text/')
}

/** 从文件名取小写后缀；无后缀、隐藏文件（`.bashrc`）或超长后缀返回空串。 */
export function chatAttachmentExtensionOf(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? ''
  const index = base.lastIndexOf('.')
  if (index <= 0 || index === base.length - 1) return ''
  const ext = base.slice(index + 1).toLowerCase()
  return ext.length <= 15 ? ext : ext.slice(0, 15)
}

/** 对话附件是否按后缀放行：固定文本/代码后缀 ∪ 常见纯文本后缀。 */
export function isChatAttachmentExtensionAllowed(extension: string): boolean {
  return ATTACHMENT_EXTENSION_SET.has(extension.toLowerCase())
}

/**
 * 项目资料（工作台）后缀判定：沿用同一份固定基线，不随对话附件的 `text/*` 放宽。
 * 白名单只在 `attachments.ts` 维护一份，后端各上传入口与前端共用这里的判定。
 */
export function isProjectFileExtensionAllowed(extension: string): boolean {
  return BASE_ATTACHMENT_EXTENSION_SET.has(extension.toLowerCase())
}

/**
 * 对话附件类型判定：后缀命中固定/纯文本集合即放行；否则仅当 MIME 为 `text/*`
 * 且后缀不属于已知二进制类型时放行。内容是否为可读文本由上传侧继续以 NUL 字节检查兜底。
 */
export function isChatAttachmentNameAllowed(name: string, mime?: string | null): boolean {
  const ext = chatAttachmentExtensionOf(name)
  if (isChatAttachmentExtensionAllowed(ext)) return true
  if (BINARY_ATTACHMENT_EXTENSIONS.has(ext)) return false
  return isTextLikeMime(mime)
}
