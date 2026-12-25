import { useId, useRef, useState, type DragEvent } from 'react'
import { filesApi, kbApi, type KbDocument } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { Icon } from '../../components/ui/icon'
import { cn } from '../../lib/cn'
import { newIdempotencyKey } from '../../lib/idempotency'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { KB_ACCEPT_ATTR, formatBytes, kbErrorText, validateKbFile } from './knowledge_utils'
import { ICON_SIZE } from '../../lib/icon_size'

interface UploadDocumentsModalProps {
  kbId: string
  kbName: string
  onClose: () => void
  onChanged: () => void
}

type QueueStatus = 'waiting' | 'uploading' | 'creating' | 'processing' | 'indexed' | 'failed'

interface UploadItem {
  id: number
  file: File
  name: string
  size: number
  status: QueueStatus
  progress: number
  error?: string
  fileId?: string
  documentId?: string
  chunkCount?: number
}

interface RejectedItem {
  id: number
  name: string
  reason: string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

export function UploadDocumentsModal({
  kbId,
  kbName,
  onClose,
  onChanged,
}: UploadDocumentsModalProps) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const seqRef = useRef(0)
  const [items, setItems] = useState<UploadItem[]>([])
  const [rejected, setRejected] = useState<RejectedItem[]>([])
  const [chunkMode, setChunkMode] = useState<'auto' | 'custom' | 'qa'>('auto')
  const [chunkSize, setChunkSize] = useState('1000')
  const [chunkOverlap, setChunkOverlap] = useState('100')
  const [dragHot, setDragHot] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const hasActive = items.some((item) =>
    ['uploading', 'creating', 'processing'].includes(item.status),
  )
  const hasWaiting = items.some((item) => item.status === 'waiting')

  const patchItem = (id: number, patch: Partial<UploadItem>) => {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)))
  }

  const addFiles = (fileList: FileList | File[]) => {
    const files = Array.from(fileList)
    if (files.length === 0) return
    const accepted: UploadItem[] = []
    const nextRejected: RejectedItem[] = []
    for (const file of files) {
      const reason = validateKbFile(file)
      if (reason) {
        seqRef.current += 1
        nextRejected.push({ id: seqRef.current, name: file.name, reason })
      } else {
        seqRef.current += 1
        accepted.push({
          id: seqRef.current,
          file,
          name: file.name,
          size: file.size,
          status: 'waiting',
          progress: 0,
        })
      }
    }
    if (accepted.length > 0) setItems((prev) => [...prev, ...accepted])
    setRejected(nextRejected)
    setFormError(null)
  }

  const handleDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault()
    setDragHot(false)
    if (event.dataTransfer.files.length > 0) addFiles(event.dataTransfer.files)
  }

  const removeItem = (id: number) => {
    setItems((prev) => prev.filter((item) => item.id !== id))
  }

  const validateChunkOptions = (): { size?: number; overlap?: number; error?: string } => {
    if (chunkMode !== 'custom') return {}
    const size = Number(chunkSize)
    const overlap = Number(chunkOverlap)
    if (!Number.isInteger(size) || size < 200 || size > 4000) {
      return { error: '自定义分段长度需为 200～4000 之间的整数' }
    }
    if (
      !Number.isInteger(overlap) ||
      overlap < 0 ||
      overlap > 500 ||
      overlap > Math.floor(size / 2)
    ) {
      return { error: '分段重叠需为 0～500 且小于分段长度的一半' }
    }
    return { size, overlap }
  }

  const pollDocument = async (itemId: number, doc: KbDocument): Promise<void> => {
    let current = doc
    const deadline = Date.now() + 10 * 60 * 1000
    while (Date.now() < deadline) {
      if (current.status === 'indexed') {
        patchItem(itemId, {
          status: 'indexed',
          progress: 100,
          chunkCount: current.chunk_count,
          error: undefined,
        })
        onChanged()
        return
      }
      if (current.status === 'failed') {
        patchItem(itemId, {
          status: 'failed',
          progress: 0,
          error: current.error_message || '文档解析失败，请重试',
        })
        onChanged()
        return
      }
      await sleep(900)
      try {
        current = await kbApi.getDocument(current.id)
        patchItem(itemId, {
          status: 'processing',
          progress: current.progress,
          error: undefined,
        })
      } catch (error) {
        patchItem(itemId, {
          status: 'failed',
          error: kbErrorText(error, '查询文档处理状态失败'),
        })
        onChanged()
        return
      }
    }
    patchItem(itemId, {
      status: 'failed',
      error: '文档处理超时，请稍后在文件列表重试或检查 Worker 运行状态',
    })
    onChanged()
  }

  const processItem = async (initial: UploadItem): Promise<void> => {
    const { id } = initial
    let fileId = initial.fileId
    let documentId = initial.documentId
    const opts = validateChunkOptions()
    try {
      if (!documentId) {
        if (!fileId) {
          patchItem(id, { status: 'uploading', progress: 0, error: undefined })
          const uploaded = await filesApi.uploadKbDocument(initial.file)
          fileId = uploaded.id
          patchItem(id, { fileId })
        }
        patchItem(id, { status: 'creating', error: undefined })
        const created = await kbApi.createDocument(
          kbId,
          {
            file_id: fileId!,
            name: initial.name,
            chunk_mode: chunkMode,
            ...(chunkMode === 'custom'
              ? { chunk_size: opts.size!, chunk_overlap: opts.overlap! }
              : {}),
          },
          newIdempotencyKey(),
        )
        documentId = created.id
        patchItem(id, {
          documentId,
          status: 'processing',
          progress: created.progress,
          error: undefined,
        })
        onChanged()
        await pollDocument(id, created)
        return
      }
      patchItem(id, { status: 'processing', progress: 0, error: undefined })
      const retried = await kbApi.retryDocument(documentId)
      patchItem(id, { status: 'processing', progress: retried.progress })
      onChanged()
      await pollDocument(id, retried)
    } catch (error) {
      patchItem(id, {
        status: 'failed',
        error: kbErrorText(error, '上传或创建文档失败，请重试'),
      })
      onChanged()
    }
  }

  const startUpload = async () => {
    if (submitting) return
    setFormError(null)
    const pending = items.filter((item) => item.status === 'waiting' || item.status === 'failed')
    if (pending.length === 0) {
      if (items.some((item) => item.status === 'indexed')) onClose()
      return
    }
    if (items.some((item) => item.status === 'uploading' || item.status === 'creating')) return
    const opts = validateChunkOptions()
    if (opts.error) {
      setFormError(opts.error)
      return
    }
    setSubmitting(true)
    try {
      for (const item of pending) {
        if (item.status === 'failed') {
          patchItem(item.id, { status: 'waiting', error: undefined, progress: 0 })
        }
        await processItem(item)
      }
    } finally {
      setSubmitting(false)
    }
  }

  const failedCount = items.filter((item) => item.status === 'failed').length
  const actionableCount = items.filter(
    (item) => item.status === 'waiting' || item.status === 'failed',
  ).length
  const allDone =
    items.length > 0 &&
    !hasActive &&
    !hasWaiting &&
    items.every((item) => item.status === 'indexed')

  const statusText = (item: UploadItem): string => {
    switch (item.status) {
      case 'waiting':
        return '待上传'
      case 'uploading':
        return '上传文件中…'
      case 'creating':
        return '创建文档记录…'
      case 'processing':
        return `解析与索引中 ${item.progress}%`
      case 'indexed':
        return `已索引${item.chunkCount != null ? ` · ${item.chunkCount} 个分段` : ''}`
      case 'failed':
        return '上传或处理失败'
    }
  }

  return (
    <Modal
      open
      title="上传文档"
      description={`上传到「${kbName}」；文件会真实上传、解析并建立索引`}
      size="lg"
      onClose={() => {
        if (submitting && hasActive && items.some((i) => i.status === 'uploading')) return
        onClose()
      }}
      busy={false}
      footer={
        <>
          <button
            type="button"
            className={cn(ui.btn, ui.btnGhost)}
            onClick={onClose}
            disabled={items.some((item) => item.status === 'uploading')}
          >
            {allDone ? '完成' : '关闭'}
          </button>
          <button
            type="button"
            className={cn(ui.btn, ui.btnPrimary)}
            onClick={() => void startUpload()}
            disabled={submitting || hasActive || actionableCount === 0}
          >
            {(submitting || hasActive) && <span className={ui.spinner} aria-hidden="true" />}
            {hasActive || submitting
              ? '正在处理…'
              : failedCount > 0 && hasWaiting === false
                ? `重试失败项（${failedCount}）`
                : `开始上传${actionableCount > 0 ? `（${actionableCount}）` : ''}`}
          </button>
        </>
      }
    >
      <div className={styles.uploadForm}>
        <label
          htmlFor={inputId}
          className={cn(styles.dropzone, dragHot && styles.dropzoneHot)}
          onDragOver={(event) => {
            event.preventDefault()
            setDragHot(true)
          }}
          onDragLeave={() => setDragHot(false)}
          onDrop={handleDrop}
        >
          <Icon name="file" size={ICON_SIZE.xl} />
          <b>点击选择文件，或将文件拖到此处</b>
          <span className={styles.dropzoneHint}>
            支持 .txt、.md、.docx、.csv、.xlsx、.pdf、.html、.pptx；单个文件不超过 500 MB
          </span>
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            multiple
            accept={KB_ACCEPT_ATTR}
            className={styles.fileInputHidden}
            aria-label="选择上传文件"
            onChange={(event) => {
              if (event.target.files) addFiles(event.target.files)
              event.target.value = ''
            }}
          />
        </label>

        {rejected.length > 0 && (
          <div className={styles.bannerError} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <div className={styles.bannerBody}>
              <span className={styles.bannerTitle}>已拒绝 {rejected.length} 个文件（未上传）</span>
              <ul className={styles.resultList}>
                {rejected.map((item) => (
                  <li key={item.id} className={styles.queueMeta}>
                    {item.name}：{item.reason}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {items.length > 0 && (
          <div className={styles.queue} aria-label="上传文件列表">
            {items.map((item) => (
              <div key={item.id} className={styles.queueItem} data-status={item.status}>
                <Icon name="file" size={ICON_SIZE.md} />
                <div className={styles.queueMain}>
                  <div className={styles.queueTop}>
                    <span className={styles.queueName} title={item.name}>
                      {item.name}
                    </span>
                    <span
                      className={cn(
                        styles.badge,
                        item.status === 'indexed'
                          ? styles.badgeGreen
                          : item.status === 'failed'
                            ? styles.badgeRed
                            : item.status === 'processing'
                              ? styles.badgeAccent
                              : styles.badgeGray,
                      )}
                    >
                      {statusText(item)}
                    </span>
                  </div>
                  <span className={styles.queueMeta}>
                    {formatBytes(item.size)}
                    {item.status === 'processing' ? ` · 上传已完成，正在解析与向量化` : ''}
                  </span>
                  {item.status === 'processing' && (
                    <div className={styles.progressWrap}>
                      <span className={styles.progressBar} aria-hidden="true">
                        <span
                          className={styles.progressFill}
                          style={{ width: `${Math.max(3, item.progress)}%` }}
                        />
                      </span>
                      <span className={styles.progressText}>{item.progress}%</span>
                    </div>
                  )}
                  {item.error && (
                    <span className={styles.queueError} role="alert">
                      {item.error}
                    </span>
                  )}
                </div>
                {(item.status === 'waiting' || item.status === 'failed') && (
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                    onClick={() => removeItem(item.id)}
                    disabled={submitting}
                  >
                    移除
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <div className={styles.chunkFields}>
          <div className={ui.field}>
            <label className={ui.label} htmlFor={`${inputId}-mode`}>
              分段方式
            </label>
            <select
              id={`${inputId}-mode`}
              className={ui.select}
              value={chunkMode}
              disabled={hasActive || submitting}
              onChange={(event) => setChunkMode(event.target.value as 'auto' | 'custom' | 'qa')}
            >
              <option value="auto">自动分段</option>
              <option value="custom">自定义分段</option>
              <option value="qa">问答对提取</option>
            </select>
          </div>
          {chunkMode === 'custom' && (
            <>
              <div className={ui.field}>
                <label className={ui.label} htmlFor={`${inputId}-size`}>
                  分段长度（字符）
                </label>
                <input
                  id={`${inputId}-size`}
                  className={ui.input}
                  inputMode="numeric"
                  value={chunkSize}
                  disabled={hasActive || submitting}
                  onChange={(event) => setChunkSize(event.target.value)}
                />
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor={`${inputId}-overlap`}>
                  重叠长度（字符）
                </label>
                <input
                  id={`${inputId}-overlap`}
                  className={ui.input}
                  inputMode="numeric"
                  value={chunkOverlap}
                  disabled={hasActive || submitting}
                  onChange={(event) => setChunkOverlap(event.target.value)}
                />
              </div>
            </>
          )}
        </div>

        {formError && (
          <div className={styles.modalError} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>{formError}</span>
          </div>
        )}
        <p className={styles.uploadFooterNote}>
          上传后会创建文档记录并进入真实解析队列；关闭弹窗后已提交的文件仍在后台解析，可在文件列表查看进度或重试失败项。
        </p>
      </div>
    </Modal>
  )
}
