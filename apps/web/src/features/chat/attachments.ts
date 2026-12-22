import { useCallback, useRef, useState } from 'react'
import { chatApi } from '../../api/endpoints'
import { errorMessage } from '../../lib/errors'

export const CHAT_ATTACHMENT_LIMIT = 5
export const CHAT_ATTACHMENT_MAX_BYTES = 512 * 1024

const ALLOWED_EXTENSIONS = new Set([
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
])

export interface AttachmentItem {
  localId: string
  file: File
  name: string
  size: number
  status: 'uploading' | 'ready' | 'error'
  id?: string
  error?: string
}

export function validateAttachmentFile(
  file: Pick<File, 'name' | 'size'>,
  currentCount: number,
): string | null {
  if (currentCount >= CHAT_ATTACHMENT_LIMIT) {
    return `每条消息最多添加 ${CHAT_ATTACHMENT_LIMIT} 个附件`
  }
  const ext = file.name.includes('.') ? (file.name.split('.').pop()?.toLowerCase() ?? '') : ''
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return `不支持的文件类型：${file.name}。仅支持文本/代码附件（txt、md、json、ts 等），不支持 PDF/Office。`
  }
  if (file.size > CHAT_ATTACHMENT_MAX_BYTES) {
    return `附件过大：${file.name} 超过 512 KB 限制`
  }
  if (file.size === 0) return `附件为空：${file.name}`
  return null
}

function makeLocalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

export function useAttachments() {
  const [items, setItems] = useState<AttachmentItem[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const itemsRef = useRef<AttachmentItem[]>([])
  itemsRef.current = items

  const uploadItem = useCallback(async (localId: string, file: File) => {
    try {
      const uploaded = await chatApi.uploadAttachment(file)
      setItems((current) =>
        current.map((item) =>
          item.localId === localId
            ? {
                ...item,
                status: 'ready',
                id: uploaded.id,
                name: uploaded.name,
                size: uploaded.size,
              }
            : item,
        ),
      )
    } catch (err) {
      setItems((current) =>
        current.map((item) =>
          item.localId === localId ? { ...item, status: 'error', error: errorMessage(err) } : item,
        ),
      )
    }
  }, [])

  const addFiles = useCallback(
    (files: File[] | FileList) => {
      const list = Array.from(files)
      const localErrors: string[] = []
      const accepted: AttachmentItem[] = []
      let count = itemsRef.current.length
      for (const file of list) {
        const error = validateAttachmentFile(file, count)
        if (error) {
          localErrors.push(error)
          continue
        }
        count += 1
        accepted.push({
          localId: makeLocalId(),
          file,
          name: file.name,
          size: file.size,
          status: 'uploading',
        })
      }
      setErrors(localErrors)
      if (accepted.length === 0) return
      const next = [...itemsRef.current, ...accepted]
      itemsRef.current = next
      setItems(next)
      for (const item of accepted) void uploadItem(item.localId, item.file)
    },
    [uploadItem],
  )

  const retry = useCallback(
    (localId: string) => {
      const item = itemsRef.current.find((entry) => entry.localId === localId)
      if (!item) return
      setItems((current) =>
        current.map((entry) =>
          entry.localId === localId ? { ...entry, status: 'uploading', error: undefined } : entry,
        ),
      )
      void uploadItem(localId, item.file)
    },
    [uploadItem],
  )

  const remove = useCallback((localId: string) => {
    const next = itemsRef.current.filter((entry) => entry.localId !== localId)
    itemsRef.current = next
    setItems(next)
    setErrors([])
  }, [])

  const clear = useCallback(() => {
    itemsRef.current = []
    setItems([])
    setErrors([])
  }, [])

  const uploading = items.some((item) => item.status === 'uploading')
  const hasErrors = items.some((item) => item.status === 'error')
  const readyIds = items
    .filter((item) => item.status === 'ready' && item.id)
    .map((item) => item.id as string)

  return { items, errors, uploading, hasErrors, readyIds, addFiles, retry, remove, clear }
}
