import { useMemo, useRef, useState } from 'react'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  filesApi,
  jobsApi,
  kbApi,
  newIdempotencyKey,
  type KbJob,
  type KbDocument,
  type KnowledgeBase,
} from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { Icon } from '../../components/ui/icon'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import { useToast } from '../../components/ui/toast'
import {
  KB_IMAGE_ACCEPT_ATTR,
  KB_IMAGE_DATASET_MAX_FILES,
  kbCodeText,
  kbErrorText,
  validateKbImageFile,
} from './knowledge_utils'
import styles from './knowledge.module.css'

interface PickedItem {
  key: string
  file: File
  status: 'ready' | 'uploading' | 'uploaded' | 'upload_failed'
  error?: string
  fileId?: string
  docId?: string
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

/**
 * 图片数据集导入弹窗（详情-数据集页「图片数据集」入口）。
 * 真实反馈：逐张上传中 / 上传失败可重试 / 提交建库 / 解析中(真实进度) / 解析失败可重试 / 已就绪。
 */
export function ImageDatasetDialog({
  kb,
  folderId,
  onClose,
  onDone,
}: {
  kb: KnowledgeBase
  folderId?: string | null
  onClose: () => void
  onDone: () => void
}) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const inputRef = useRef<HTMLInputElement>(null)
  const [items, setItems] = useState<PickedItem[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [bannerError, setBannerError] = useState<string | null>(null)

  const docQueries = useQueries({
    queries: items.map((item) => ({
      queryKey: ['kb-image-doc', item.docId],
      queryFn: () => kbApi.getDocument(item.docId!),
      enabled: Boolean(item.docId),
      refetchInterval: (query: { state: { data?: KbDocument } }) => {
        const status = query.state.data?.status
        return status === 'pending' || status === 'processing' ? 2000 : false
      },
    })),
  })

  const parsedDocs = items.map((_, index) => docQueries[index]?.data as KbDocument | undefined)
  const anyParsing = parsedDocs.some(
    (doc) => doc?.status === 'pending' || doc?.status === 'processing',
  )
  const anyUploading = items.some((item) => item.status === 'uploading')
  const busy = submitting || anyUploading
  const canSubmit =
    !busy &&
    items.some(
      (item) =>
        item.status === 'ready' || item.status === 'upload_failed' || item.status === 'uploaded',
    )
  const doneCount = parsedDocs.filter((doc) => doc?.status === 'indexed').length

  const pickFiles = (list: FileList | null) => {
    const incoming = Array.from(list ?? [])
    if (incoming.length === 0) return
    const accepted: PickedItem[] = []
    for (const file of incoming) {
      const err = validateKbImageFile({ name: file.name, size: file.size })
      if (err) {
        toast(err, 'error')
        continue
      }
      accepted.push({
        key: `${file.name}:${file.size}:${file.lastModified}:${Math.random().toString(36).slice(2)}`,
        file,
        status: 'ready',
      })
    }
    if (accepted.length === 0) return
    setItems((prev) => {
      if (prev.length + accepted.length > KB_IMAGE_DATASET_MAX_FILES) {
        toast(`单次最多导入 ${KB_IMAGE_DATASET_MAX_FILES} 张图片`, 'error')
        return prev
      }
      return [...prev, ...accepted]
    })
    setBannerError(null)
  }

  const startImport = async () => {
    if (busy) return
    setBannerError(null)
    setSubmitting(true)
    try {
      let next = [...items]
      for (let index = 0; index < next.length; index += 1) {
        const item = next[index]!
        if (item.status !== 'ready' && item.status !== 'upload_failed') continue
        next[index] = { ...item, status: 'uploading', error: undefined }
        setItems([...next])
        try {
          const uploaded = await filesApi.uploadKbDocument(item.file)
          next[index] = { ...next[index]!, status: 'uploaded', fileId: uploaded.id }
        } catch (err) {
          next[index] = {
            ...next[index]!,
            status: 'upload_failed',
            error: kbErrorText(err, '上传失败，请稍后重试'),
          }
        }
        setItems([...next])
      }
      const uploadedItems = next.filter((item) => item.status === 'uploaded' && item.fileId)
      if (uploadedItems.length === 0) return
      try {
        const res = await kbApi.createImageDataset(
          kb.id,
          {
            file_ids: uploadedItems.map((item) => item.fileId!),
            ...(folderId ? { folder_id: folderId } : {}),
          },
          newIdempotencyKey('kb-img'),
        )
        const docsByFile = new Map<string, KbDocument>()
        for (const doc of res.items ?? []) {
          if (doc.file_id) docsByFile.set(doc.file_id, doc)
          qc.setQueryData(['kb-image-doc', doc.id], doc)
        }
        next = next.map((item) => {
          if (item.status !== 'uploaded' || !item.fileId) return item
          const doc = docsByFile.get(item.fileId)
          return doc ? { ...item, status: 'uploaded' as const, docId: doc.id } : item
        })
        setItems(next)
        onDone()
      } catch (err) {
        setBannerError(kbErrorText(err, '创建图片数据集失败，请稍后重试'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  const retryDoc = async (docId: string) => {
    try {
      const retried = await kbApi.retryDocument(docId)
      qc.setQueryData(['kb-image-doc', docId], retried)
      onDone()
    } catch (err) {
      toast(kbErrorText(err, '重试失败，请稍后重试'), 'error')
    }
  }

  const footer = (
    <>
      <button type="button" className={styles.btnDefault} onClick={onClose} disabled={busy}>
        关闭
      </button>
      {canSubmit && (
        <button
          type="button"
          className={styles.btnPrimary}
          onClick={() => void startImport()}
          disabled={busy}
        >
          {submitting ? (
            <>
              <span className={styles.spinner} />
              <span>正在提交…</span>
            </>
          ) : (
            '开始导入'
          )}
        </button>
      )}
    </>
  )

  return (
    <Modal
      mobileStyle="dialog"
      open
      title="图片数据集"
      onClose={() => !busy && onClose()}
      width={520}
      busy={busy}
      footer={canSubmit || busy ? footer : undefined}
    >
      <p className={styles.imgHint}>
        上传图片后由知识库的「图片理解模型」解析为可检索文本并入索引。支持 PNG / JPG / JPEG / WEBP /
        GIF / BMP，单张 ≤10 MB，单次最多 {KB_IMAGE_DATASET_MAX_FILES} 张。
      </p>
      {!kb.vlm_model_id && (
        <p className={styles.imgWarn}>
          当前知识库尚未配置图片理解模型，请先在「编辑知识库」中配置后再导入。
        </p>
      )}
      <input
        ref={inputRef}
        type="file"
        aria-label="选择图片文件"
        accept={KB_IMAGE_ACCEPT_ATTR}
        multiple
        hidden
        onChange={(event) => {
          pickFiles(event.target.files)
          event.target.value = ''
        }}
      />
      <button
        type="button"
        className={styles.imgDrop}
        onClick={() => inputRef.current?.click()}
        disabled={busy}
      >
        <Icon name="file-image" size={ICON_SIZE.lg} />
        <span>选择图片</span>
      </button>
      {bannerError && (
        <div className={styles.imgErr} role="alert">
          {bannerError}
        </div>
      )}
      {items.length > 0 && (
        <ul className={styles.imgList}>
          {items.map((item, index) => {
            const doc = parsedDocs[index]
            const status = item.docId && doc ? doc.status : item.status
            return (
              <li key={item.key} className={styles.imgRow}>
                <div className={styles.imgMeta}>
                  <span className={styles.imgName} title={item.file.name}>
                    {item.file.name}
                  </span>
                  <span className={styles.imgSize}>{formatSize(item.file.size)}</span>
                </div>
                <div className={styles.imgState}>
                  {(status === 'ready' || status === 'uploaded') && (
                    <span className={styles.imgStateText}>待提交</span>
                  )}
                  {status === 'uploading' && (
                    <>
                      <span className={styles.spinner} />
                      <span className={styles.imgStateText}>上传中…</span>
                    </>
                  )}
                  {status === 'upload_failed' && (
                    <>
                      <span className={styles.imgErrText}>{item.error ?? '上传失败'}</span>
                      <button
                        type="button"
                        className={styles.link}
                        onClick={() =>
                          setItems((prev) =>
                            prev.map((it) =>
                              it.key === item.key
                                ? { ...it, status: 'ready', error: undefined }
                                : it,
                            ),
                          )
                        }
                      >
                        重试
                      </button>
                    </>
                  )}
                  {(status === 'pending' || status === 'processing') && (
                    <>
                      <span className={styles.spinner} />
                      <span className={styles.imgStateText}>
                        解析中{typeof doc?.progress === 'number' ? ` ${doc.progress}%` : '…'}
                      </span>
                    </>
                  )}
                  {status === 'indexed' && (
                    <>
                      <span className={styles.imgOkText}>已就绪</span>
                    </>
                  )}
                  {status === 'failed' && (
                    <>
                      <span className={styles.imgErrText}>
                        {doc?.error_message || kbCodeText(doc?.error_code, '解析失败')}
                      </span>
                      {item.docId && (
                        <button
                          type="button"
                          className={styles.link}
                          onClick={() => void retryDoc(item.docId!)}
                        >
                          重试
                        </button>
                      )}
                    </>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {doneCount > 0 && !anyParsing && (
        <p className={styles.imgHint}>已完成解析并入索引的图片：{doneCount} 张</p>
      )}
    </Modal>
  )
}

function exportPhase(job: KbJob | null): 'options' | 'generating' | 'done' | 'failed' {
  if (!job) return 'options'
  if (job.status === 'queued' || job.status === 'running') return 'generating'
  if (job.status === 'failed' || job.status === 'canceled') return 'failed'
  const result = (job.result ?? {}) as Record<string, unknown>
  if (typeof result.download_url === 'string' && result.expired !== true) return 'done'
  return 'failed'
}

/**
 * 知识库导出弹窗（列表卡片菜单「导出」与详情页「导出」共用）。
 * 真实反馈：选项 → 提交（导出生成中，展示服务端真实 progress）→ 完成可下载 / 失败可重试。
 */
export function KbExportDialog({
  kb,
  onClose,
}: {
  kb: Pick<KnowledgeBase, 'id' | 'name'>
  onClose: () => void
}) {
  const [contents, setContents] = useState({ chunks: true, original: true })
  const [jobId, setJobId] = useState<string | null>(null)
  const [job, setJob] = useState<KbJob | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const jobQuery = useQuery({
    queryKey: ['kb-export-job', jobId],
    queryFn: () => jobsApi.get(jobId!),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'queued' || status === 'running' ? 1500 : false
    },
  })

  const currentJob = useMemo(() => {
    const live = jobQuery.data as KbJob | undefined
    if (!live) return job
    return { ...job, ...live } as KbJob
  }, [job, jobQuery.data])
  const phase = exportPhase(currentJob)

  const startExport = async () => {
    const picked: Array<'chunks' | 'original'> = []
    if (contents.chunks) picked.push('chunks')
    if (contents.original) picked.push('original')
    if (picked.length === 0) {
      setSubmitError('请至少选择分块或原文中的一项')
      return
    }
    setSubmitError(null)
    setSubmitting(true)
    setJob(null)
    setJobId(null)
    try {
      const created = await kbApi.exportKnowledgeBase(
        kb.id,
        { contents: picked },
        newIdempotencyKey('kb-export'),
      )
      setJob(created)
      setJobId(created.id)
    } catch (err) {
      setSubmitError(kbErrorText(err, '发起导出失败，请稍后重试'))
    } finally {
      setSubmitting(false)
    }
  }

  const progress = Math.max(0, Math.min(100, Math.round(Number(currentJob?.progress ?? 0))))
  const result = (currentJob?.result ?? {}) as Record<string, unknown>
  const downloadUrl = typeof result.download_url === 'string' ? result.download_url : null
  const fileName = typeof result.file_name === 'string' ? result.file_name : `${kb.name}-导出.xlsx`
  const docCount = typeof result.doc_count === 'number' ? result.doc_count : null
  const chunkCount = typeof result.chunk_count === 'number' ? result.chunk_count : null

  return (
    <Modal
      mobileStyle="dialog"
      open
      title="导出知识库"
      onClose={() => !submitting && onClose()}
      width={480}
      busy={submitting}
      footer={
        phase === 'options' ? (
          <>
            <button type="button" className={styles.btnDefault} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className={styles.btnPrimary}
              onClick={() => void startExport()}
              disabled={submitting}
            >
              {submitting ? (
                <>
                  <span className={styles.spinner} />
                  <span>提交中…</span>
                </>
              ) : (
                '开始导出'
              )}
            </button>
          </>
        ) : phase === 'failed' ? (
          <>
            <button type="button" className={styles.btnDefault} onClick={onClose}>
              关闭
            </button>
            <button
              type="button"
              className={styles.btnPrimary}
              onClick={() => void startExport()}
              disabled={submitting}
            >
              重试
            </button>
          </>
        ) : (
          <button type="button" className={styles.btnDefault} onClick={onClose}>
            关闭
          </button>
        )
      }
    >
      {phase === 'options' && (
        <>
          <p className={styles.confirmText}>{`导出「${kb.name}」的已索引资料，生成 XLSX 文件：`}</p>
          <div className={styles.exportOptions}>
            <label className={styles.exportOption}>
              <input
                type="checkbox"
                checked={contents.chunks}
                onChange={(event) =>
                  setContents((prev) => ({ ...prev, chunks: event.target.checked }))
                }
              />
              <span>
                <b>分块数据</b>
                <em>每条分块一行：文档名称、分块序号、内容、启用</em>
              </span>
            </label>
            <label className={styles.exportOption}>
              <input
                type="checkbox"
                checked={contents.original}
                onChange={(event) =>
                  setContents((prev) => ({ ...prev, original: event.target.checked }))
                }
              />
              <span>
                <b>原文内容</b>
                <em>每份资料原文：文档名称、段落、原文、字数</em>
              </span>
            </label>
          </div>
          {submitError && (
            <div className={styles.imgErr} role="alert">
              {submitError}
            </div>
          )}
        </>
      )}
      {phase === 'generating' && (
        <div className={styles.exportSummary}>
          <div className={styles.exportStateRow}>
            <span className={styles.spinner} />
            <span>
              {currentJob?.status === 'queued' ? '导出任务排队中…' : `导出生成中… ${progress}%`}
            </span>
          </div>
          <div
            className={styles.progressBar}
            role="progressbar"
            aria-valuenow={progress}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className={styles.progressFill} style={{ width: `${progress}%` }} />
          </div>
          <p className={styles.imgHint}>
            导出在后台生成，关闭本窗口不影响任务；大知识库可能需要较长时间。
          </p>
        </div>
      )}
      {phase === 'done' && downloadUrl && (
        <div className={styles.exportSummary}>
          <div className={styles.exportStateRow}>
            <span className={styles.imgOkText}>
              <Icon name="circle-check" size={ICON_SIZE.md} />
            </span>
            <span>导出完成</span>
          </div>
          <p className={styles.exportFileName}>{fileName}</p>
          {(docCount !== null || chunkCount !== null) && (
            <p className={styles.imgHint}>
              {docCount !== null ? `资料 ${docCount} 份` : ''}
              {docCount !== null && chunkCount !== null ? ' · ' : ''}
              {chunkCount !== null ? `分块 ${chunkCount} 条` : ''}
            </p>
          )}
          <a
            className={cn(styles.btnPrimary, styles.exportDownload)}
            href={downloadUrl}
            target="_blank"
            rel="noreferrer"
          >
            <Icon name="download" size={ICON_SIZE.sm} />
            <span>下载文件</span>
          </a>
          <p className={styles.imgHint}>下载链接 10 分钟内有效，过期后可重新导出。</p>
        </div>
      )}
      {phase === 'failed' && (
        <div className={styles.exportSummary}>
          <div className={styles.exportStateRow}>
            <span className={styles.imgErrText}>
              <Icon name="circle-alert" size={ICON_SIZE.md} />
            </span>
            <span>导出失败</span>
          </div>
          <p className={styles.imgErr} role="alert">
            {currentJob?.error_message ||
              kbCodeText(
                currentJob?.error_code,
                result.expired === true ? '导出文件已过期，请重新导出' : '导出失败，请稍后重试',
              )}
          </p>
        </div>
      )}
    </Modal>
  )
}
