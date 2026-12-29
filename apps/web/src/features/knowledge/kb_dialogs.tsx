import { useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  filesApi,
  kbApi,
  modelsApi,
  type KbDocFolder,
  type KbDocument,
  type KnowledgeBase,
  type Model,
  type Provider,
} from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { Icon } from '../../components/ui/icon'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import { useToast } from '../../components/ui/toast'
import {
  KB_QA_PROMPT_DEFAULT,
  KB_QA_PROMPT_FIXED,
  docUiStatus,
  DOC_STATUS_META,
  kbErrorText,
  isUsableModel,
  supportsVision,
} from './knowledge_utils'
import styles from './knowledge.module.css'

function errText(err: unknown, fallback: string): string {
  return kbErrorText(err, fallback)
}

/* ---------------- 通用确认弹窗 ---------------- */
interface ConfirmProps {
  title: string
  children: ReactNode
  confirmLabel?: string
  danger?: boolean
  confirmDisabled?: boolean
  onConfirm: () => Promise<unknown> | unknown
  onClose: () => void
}

export function KbConfirmDialog({
  title,
  children,
  confirmLabel = '确认',
  danger,
  confirmDisabled,
  onConfirm,
  onClose,
}: ConfirmProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <Modal
      mobileStyle="dialog"
      open
      title={title}
      onClose={() => !busy && onClose()}
      width={460}
      dividers={false}
      busy={busy}
      footer={
        <>
          <button type="button" className={styles.btnDefault} disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={danger ? styles.btnDanger : styles.btnPrimary}
            disabled={busy || confirmDisabled}
            onClick={async () => {
              setBusy(true)
              setError(null)
              try {
                await onConfirm()
                setBusy(false)
                onClose()
              } catch (err) {
                setError(errText(err, '操作失败，请稍后重试'))
                setBusy(false)
              }
            }}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      {children}
      {error && (
        <p className={styles.delWarn} style={{ color: 'var(--as-color-danger-text)' }}>
          {error}
        </p>
      )}
    </Modal>
  )
}

/* ---------------- 删除知识库（输入名称确认） ---------------- */
export function DeleteKbDialog({
  kb,
  onClose,
  onDeleted,
}: {
  kb: KnowledgeBase
  onClose: () => void
  onDeleted: () => void
}) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <Modal
      mobileStyle="dialog"
      open
      title="删除知识库"
      onClose={() => !busy && onClose()}
      width={460}
      dividers={false}
      busy={busy}
      footer={
        <>
          <button type="button" className={styles.btnDefault} disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={styles.btnDanger}
            disabled={busy || value.trim() !== kb.name}
            onClick={async () => {
              setBusy(true)
              setError(null)
              try {
                await kbApi.remove(kb.id)
                setBusy(false)
                onDeleted()
                onClose()
              } catch (err) {
                setError(errText(err, '删除失败，请稍后重试'))
                setBusy(false)
              }
            }}
          >
            删除
          </button>
        </>
      }
    >
      <p className={styles.confirmText}>{`确定要删除知识库「${kb.name}」吗？`}</p>
      <p className={styles.delWarn}>知识库内的资料、分块与索引将一并删除，且无法恢复。</p>
      <div className={styles.field}>
        <div className={styles.fieldLabel}>{`请输入「${kb.name}」以确认删除`}</div>
        <input
          className={styles.input}
          data-autofocus
          value={value}
          placeholder={kb.name}
          aria-label="确认删除的知识库名称"
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
      {error && <p className={styles.delWarn}>{error}</p>}
    </Modal>
  )
}

export function BatchDeleteKbDialog({
  targets,
  onClose,
  onDeleted,
}: {
  targets: KnowledgeBase[]
  onClose: () => void
  onDeleted: () => void
}) {
  return (
    <KbConfirmDialog
      title="批量删除知识库"
      danger
      confirmLabel="删除"
      onClose={onClose}
      onConfirm={async () => {
        for (const kb of targets) await kbApi.remove(kb.id)
        onDeleted()
      }}
    >
      <p className={styles.confirmText}>{`确定要删除选中的 ${targets.length} 个知识库吗？`}</p>
      <p className={styles.delWarn}>其中的资料与索引将一并删除，且无法恢复。</p>
    </KbConfirmDialog>
  )
}

export function DeleteFolderDialog({
  folder,
  kbCount,
  onClose,
  onDeleted,
}: {
  folder: { id: string; name: string }
  kbCount: number
  onClose: () => void
  onDeleted: () => void
}) {
  return (
    <KbConfirmDialog
      title="删除文件夹"
      danger
      confirmLabel="删除"
      onClose={onClose}
      onConfirm={async () => {
        await kbApi.deleteFolder(folder.id)
        onDeleted()
      }}
    >
      <p className={styles.confirmText}>{`确定要删除文件夹「${folder.name}」吗？`}</p>
      <p className={styles.delWarn}>
        {kbCount ? `文件夹内的 ${kbCount} 个知识库将移动到根目录。` : '删除后无法恢复。'}
      </p>
    </KbConfirmDialog>
  )
}

/* ---------------- 通用文本输入弹窗 ---------------- */
export function KbRenameDialog({
  title = '重命名',
  label = '名称',
  initial,
  placeholder,
  confirmLabel = '保存',
  onClose,
  onSubmit,
}: {
  title?: string
  label?: string
  initial?: string
  placeholder?: string
  confirmLabel?: string
  onClose: () => void
  onSubmit: (value: string) => Promise<unknown>
}) {
  const [value, setValue] = useState(initial ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      mobileStyle="dialog"
      open
      title={title}
      onClose={() => !busy && onClose()}
      width={460}
      dividers={false}
      busy={busy}
      footer={
        <>
          <button type="button" className={styles.btnDefault} disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            disabled={busy}
            onClick={async () => {
              if (!value.trim()) {
                setError('请输入名称')
                return
              }
              setBusy(true)
              setError(null)
              try {
                await onSubmit(value.trim())
                setBusy(false)
                onClose()
              } catch (err) {
                setError(errText(err, '保存失败，请稍后重试'))
                setBusy(false)
              }
            }}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className={styles.field}>
        <div className={styles.fieldLabel}>{label}</div>
        <input
          className={styles.input}
          data-autofocus
          value={value}
          placeholder={placeholder ?? '请输入名称'}
          aria-label={label}
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
      {error && <p className={styles.delWarn}>{error}</p>}
    </Modal>
  )
}

/* ---------------- 资料：新建文件夹 / 空白资料 / 自定义文本 ---------------- */
export function DocFolderCreateDialog({
  kbId,
  onClose,
  onDone,
}: {
  kbId: string
  onClose: () => void
  onDone: () => void
}) {
  return (
    <KbRenameDialog
      title="新建文件夹"
      label="文件夹名称"
      placeholder="给文件夹取一个名字"
      confirmLabel="确认"
      onClose={onClose}
      onSubmit={async (name) => {
        await kbApi.createDocFolder(kbId, { name })
        onDone()
      }}
    />
  )
}

export function BlankDocDialog({
  kbId,
  onClose,
  onDone,
}: {
  kbId: string
  onClose: () => void
  onDone: () => void
}) {
  return (
    <KbRenameDialog
      title="创建空白资料"
      label="名称"
      placeholder="给资料取一个名字"
      confirmLabel="创建"
      onClose={onClose}
      onSubmit={async (name) => {
        await kbApi.createBlankDocument(kbId, { name, content: name })
        onDone()
      }}
    />
  )
}

export function CustomTextDialog({
  kbId,
  onClose,
  onDone,
}: {
  kbId: string
  onClose: () => void
  onDone: () => void
}) {
  const [name, setName] = useState('')
  const [content, setContent] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      mobileStyle="dialog"
      open
      title="新建自定义文本"
      onClose={() => !busy && onClose()}
      width={560}
      dividers={false}
      busy={busy}
      footer={
        <>
          <button type="button" className={styles.btnDefault} disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            disabled={busy}
            onClick={async () => {
              if (!name.trim()) {
                setError('请输入名称')
                return
              }
              if (!content.trim()) {
                setError('请输入文本内容')
                return
              }
              setBusy(true)
              setError(null)
              try {
                await kbApi.createBlankDocument(kbId, { name: name.trim(), content })
                setBusy(false)
                onDone()
                onClose()
              } catch (err) {
                setError(errText(err, '创建失败，请稍后重试'))
                setBusy(false)
              }
            }}
          >
            创建
          </button>
        </>
      }
    >
      <div className={styles.field}>
        <div className={styles.fieldLabel}>名称</div>
        <input
          className={styles.input}
          data-autofocus
          value={name}
          placeholder="给资料取一个名字"
          aria-label="资料名称"
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className={styles.field}>
        <div className={styles.fieldLabel}>文本内容</div>
        <textarea
          className={styles.textarea}
          style={{ minHeight: 200 }}
          value={content}
          placeholder="请输入要保存的文本内容"
          aria-label="文本内容"
          onChange={(event) => setContent(event.target.value)}
        />
      </div>
      {error && <p className={styles.delWarn}>{error}</p>}
    </Modal>
  )
}

/* ---------------- 选择来源 ---------------- */
export type SourceType = 'fileLocal' | 'fileLink' | 'fileCustom'

export function SourceDialog({
  onClose,
  onPick,
}: {
  onClose: () => void
  onPick: (source: SourceType) => void
}) {
  const [pick, setPick] = useState<SourceType>('fileLocal')
  const opts: Array<[SourceType, string, string]> = [
    ['fileLocal', '本地文件', '上传 PDF、TXT、DOCX 等格式的文件'],
    ['fileLink', '网页链接', '读取静态网页内容作为数据集'],
    ['fileCustom', '自定义文本', '手动输入一段文本作为数据集'],
  ]
  return (
    <Modal
      mobileStyle="dialog"
      open
      title="选择来源"
      onClose={onClose}
      width={460}
      dividers={false}
      footer={
        <>
          <button type="button" className={styles.btnDefault} onClick={onClose}>
            取消
          </button>
          <button type="button" className={styles.btnPrimary} onClick={() => onPick(pick)}>
            确认
          </button>
        </>
      }
    >
      {opts.map(([value, title, desc]) => (
        <button
          key={value}
          type="button"
          className={cn(styles.radioCard, pick === value && styles.active)}
          onClick={() => setPick(value)}
        >
          <span className={styles.radioDot} />
          <span>
            <b>{title}</b>
            <small>{desc}</small>
          </span>
        </button>
      ))}
    </Modal>
  )
}

/* ---------------- 模版导入 / 备份导入 ---------------- */
export function TemplateImportDialog({
  kbId,
  mode,
  onClose,
  onDone,
}: {
  kbId: string
  mode: 'template' | 'backup'
  onClose: () => void
  onDone: () => void
}) {
  const { toast } = useToast()
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [downloadState, setDownloadState] = useState<'idle' | 'success' | 'error'>('idle')
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const isTpl = mode !== 'backup'
  const downloadTemplate = async () => {
    if (downloading) return
    setDownloading(true)
    setDownloadError(null)
    setDownloadState('idle')
    try {
      const { blob, filename } = await kbApi.downloadQaTemplate()
      if (blob.size === 0) throw new Error('template_empty')
      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = filename || '问答对导入模板.xlsx'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
      setDownloadState('success')
      toast('模板已下载')
    } catch (err) {
      setDownloadState('error')
      setDownloadError(errText(err, '模板下载失败，请稍后重试'))
    } finally {
      setDownloading(false)
    }
  }
  return (
    <Modal
      mobileStyle="dialog"
      open
      title={isTpl ? '模版导入' : '备份导入'}
      onClose={() => !busy && onClose()}
      width={560}
      dividers={false}
      busy={busy}
      footer={
        <>
          <button type="button" className={styles.btnDefault} disabled={busy} onClick={onClose}>
            关闭
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            disabled={!file || busy}
            onClick={async () => {
              if (!file) return
              setBusy(true)
              setError(null)
              try {
                const uploaded = await filesApi.uploadKbDocument(file)
                await kbApi.bulkImport(kbId, { file_id: uploaded.id }, `kb-bulk-${Date.now()}`)
                toast('导入成功，请等待训练')
                setBusy(false)
                onDone()
                onClose()
              } catch (err) {
                setError(errText(err, '导入失败，请稍后重试'))
                setBusy(false)
              }
            }}
          >
            确认导入
          </button>
        </>
      }
    >
      <div>
        {isTpl ? (
          <>
            <div className={styles.tplHead}>
              <span className={styles.tplTitle}>按模版文件上传</span>
              <button
                type="button"
                className={styles.tplHelp}
                onClick={() => toast('请按表头「问题 | 答案 | 来源」准备 CSV 或 XLSX 文件')}
              >
                使用说明
              </button>
            </div>
            <button
              type="button"
              className={cn(styles.btnDefault, styles.tplDl)}
              disabled={downloading}
              aria-busy={downloading}
              onClick={() => void downloadTemplate()}
            >
              {downloading ? (
                <span className={styles.spinner} aria-hidden="true" />
              ) : (
                <Icon name="download" size={ICON_SIZE.lg} />
              )}
              <span>{downloading ? '模板下载中…' : '点击下载 XLSX 模板'}</span>
            </button>
            {downloading && (
              <p className={cn(styles.tplDlState)} role="status">
                正在生成问答对 XLSX 模板…
              </p>
            )}
            {!downloading && downloadState === 'success' && (
              <p className={cn(styles.tplDlState, styles.tplDlSuccess)} role="status">
                <Icon name="circle-check" size={ICON_SIZE.xs} />
                <span>模板已下载，请按表头「问题 | 答案 | 来源」填写后上传</span>
              </p>
            )}
            {!downloading && downloadState === 'error' && (
              <p className={cn(styles.tplDlState, styles.errorBox)} role="alert">
                <span>模板下载失败：{downloadError}</span>
                <button
                  type="button"
                  className={styles.link}
                  onClick={() => void downloadTemplate()}
                >
                  重试
                </button>
              </p>
            )}
          </>
        ) : (
          <div className={styles.tplTip}>
            <Icon name="info" size={ICON_SIZE.md} />
            <span>可以将导出知识库时，下载的 XLSX 文件重新导入。</span>
          </div>
        )}
        <label className={cn(styles.dropzone, styles.tplDrop)}>
          <Icon name="upload" size={ICON_SIZE.xl} />
          <b>点击上传文件</b>
          <span>
            {isTpl ? '仅支持严格按照模板填写的 .csv, .xlsx 文件' : '仅支持 .csv, .xlsx 文件'}
          </span>
          <input
            type="file"
            accept=".csv,.xlsx"
            hidden
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
        </label>
        {file && (
          <div className={styles.fileRow}>
            <Icon name="file-text" size={ICON_SIZE.md} />
            <span className={styles.fileRowName}>{file.name}</span>
            <button
              type="button"
              className={styles.link}
              onClick={() => setFile(null)}
              style={{ padding: 0 }}
            >
              移除
            </button>
          </div>
        )}
        {error && <p className={styles.delWarn}>{error}</p>}
      </div>
    </Modal>
  )
}

/* ---------------- 自定义提示词 ---------------- */
export function QaPromptDialog({
  kb,
  onClose,
  onSaved,
}: {
  kb: KnowledgeBase
  onClose: () => void
  onSaved: () => void
}) {
  const { toast } = useToast()
  const [value, setValue] = useState(kb.qa_prompt ?? KB_QA_PROMPT_DEFAULT)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Modal
      mobileStyle="dialog"
      open
      title="自定义提示词"
      onClose={() => !busy && onClose()}
      width={460}
      dividers={false}
      busy={busy}
      footer={
        <>
          <button type="button" className={styles.btnDefault} disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              setError(null)
              try {
                await kbApi.update(kb.id, { qa_prompt: value.trim() ? value : null })
                toast('已保存提示词')
                setBusy(false)
                onSaved()
                onClose()
              } catch (err) {
                setError(errText(err, '保存失败，请稍后重试'))
                setBusy(false)
              }
            }}
          >
            确认
          </button>
        </>
      }
    >
      <textarea
        className={styles.qaTextarea}
        data-autofocus
        value={value}
        aria-label="自定义提示词"
        onChange={(event) => setValue(event.target.value)}
      />
      <div className={styles.qaFixed}>{KB_QA_PROMPT_FIXED}</div>
      {error && <p className={styles.delWarn}>{error}</p>}
    </Modal>
  )
}

/* ---------------- 配置网站 / 确认同步 ---------------- */
export function WebsiteConfigDialog({
  kb,
  onClose,
  onSyncRequest,
}: {
  kb: KnowledgeBase
  onClose: () => void
  onSyncRequest: (url: string, selector: string | null) => void
}) {
  const { toast } = useToast()
  const [url, setUrl] = useState('')
  const [selector, setSelector] = useState('')
  return (
    <Modal
      mobileStyle="dialog"
      open
      title="配置网站"
      onClose={onClose}
      width={560}
      dividers={false}
      footer={
        <>
          <button type="button" className={styles.btnDefault} onClick={onClose}>
            关闭
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            onClick={() => {
              if (!url.trim()) {
                toast('请输入网站地址')
                return
              }
              if (!/^https?:\/\//i.test(url.trim())) {
                toast('请输入以 http:// 或 https:// 开头的网站地址')
                return
              }
              onSyncRequest(url.trim(), selector.trim() ? selector.trim() : null)
            }}
          >
            开始同步
          </button>
        </>
      }
    >
      <p className={styles.tagTip}>
        配置需要爬取的网站地址与网页选择器，系统将根据配置抓取网页内容并构建资料。
      </p>
      <div className={styles.field}>
        <div className={styles.fieldLabel}>
          <span className={styles.req}>*</span>
          <span>网站地址</span>
        </div>
        <input
          className={styles.input}
          data-autofocus
          value={url}
          placeholder="https://docs.example.com"
          aria-label="网站地址"
          onChange={(event) => setUrl(event.target.value)}
        />
      </div>
      <div className={styles.field}>
        <div className={styles.fieldLabel}>网页选择器（可选）</div>
        <input
          className={styles.input}
          value={selector}
          placeholder="body .content #document"
          aria-label="网页选择器"
          onChange={(event) => setSelector(event.target.value)}
        />
        <div className={styles.fieldHint}>用于指定网页中需要提取的正文区域，留空时自动提取正文</div>
      </div>
      <p className={styles.delWarn}>
        网站内容同步后将替换当前集合内的同名资料并重新训练分块，请确保网站地址可公开访问。
      </p>
    </Modal>
  )
}

type WebsiteSyncItemView = Awaited<ReturnType<typeof kbApi.syncWebsites>>['items'][number]

export function WebsiteSyncDialog({
  kb,
  url,
  selector,
  onClose,
  onSynced,
}: {
  kb: KnowledgeBase
  url: string
  selector: string | null
  onClose: () => void
  onSynced?: () => void
}) {
  const { toast } = useToast()
  const [phase, setPhase] = useState<'idle' | 'syncing' | 'done' | 'empty' | 'failed'>('idle')
  const [item, setItem] = useState<WebsiteSyncItemView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [errorCode, setErrorCode] = useState<string | null>(null)
  const syncing = phase === 'syncing'

  const runSync = async () => {
    if (syncing) return
    setPhase('syncing')
    setError(null)
    setErrorCode(null)
    setItem(null)
    try {
      const res = await kbApi.syncWebsites(kb.id, {
        url,
        ...(selector ? { selector } : {}),
      })
      const first = res.items[0] ?? null
      setItem(first)
      if (!first || first.status === 'empty') {
        setPhase('empty')
        setError(first?.message ?? '页面未提取到可用正文')
        setErrorCode(first?.error_code ?? 'EMPTY_CONTENT')
      } else if (first.status === 'failed') {
        setPhase('failed')
        setError(first.message ?? '同步失败，请稍后重试')
        setErrorCode(first.error_code ?? 'SYNC_FAILED')
      } else {
        setPhase('done')
        toast(
          first.status === 'unchanged' ? '网站内容无变化，已跳过重新训练' : '已开始同步网站内容',
        )
        onSynced?.()
      }
    } catch (err) {
      setPhase('failed')
      setError(errText(err, '同步失败，请稍后重试'))
      setErrorCode('REQUEST_FAILED')
    }
  }

  const retryable = phase === 'failed' ? (item ? item.retryable : true) : true

  return (
    <Modal
      mobileStyle="dialog"
      open
      title="确认同步"
      onClose={() => !syncing && onClose()}
      width={460}
      dividers={false}
      busy={syncing}
      footer={
        <>
          <button type="button" className={styles.btnDefault} disabled={syncing} onClick={onClose}>
            {phase === 'idle' ? '取消' : '关闭'}
          </button>
          {phase === 'idle' || phase === 'syncing' ? (
            <button
              type="button"
              className={styles.btnPrimary}
              disabled={syncing}
              aria-busy={syncing}
              onClick={() => void runSync()}
            >
              {syncing ? '同步中…' : '确认同步'}
            </button>
          ) : phase === 'done' ? (
            <button type="button" className={styles.btnPrimary} onClick={onClose}>
              完成
            </button>
          ) : phase === 'empty' || retryable ? (
            <button type="button" className={styles.btnPrimary} onClick={() => void runSync()}>
              重试
            </button>
          ) : (
            <button type="button" className={styles.btnPrimary} onClick={onClose}>
              返回修改
            </button>
          )}
        </>
      }
    >
      <p className={styles.confirmText}>{`确认开始同步「${kb.name}」的数据？`}</p>
      <p className={styles.delWarn}>
        系统将会拉取最新数据进行比较，如果内容有变化，将在当前集合内替换并重新训练分块（同步期间暂停分块编辑），请确认！
      </p>
      <p className={styles.syncTarget}>
        <span>目标站点：{url}</span>
        {selector && <span> · 选择器：{selector}</span>}
      </p>
      {phase === 'syncing' && (
        <div className={styles.syncState} role="status" aria-live="polite">
          <span className={styles.spinner} aria-hidden="true" />
          <span>正在抓取并对比站点内容…</span>
        </div>
      )}
      {phase === 'done' && item && (
        <div className={cn(styles.syncState, styles.syncSuccess)} role="status">
          <Icon name="circle-check" size={ICON_SIZE.md} />
          <span data-testid="sync-result">
            {item.status === 'unchanged'
              ? '网站内容与上次同步一致，已跳过重新训练。'
              : '同步完成：已创建或更新网站文档，后台正在重新训练分块。'}
          </span>
        </div>
      )}
      {phase === 'empty' && (
        <div className={styles.syncState} role="status">
          <Icon name="inbox" size={ICON_SIZE.md} />
          <span>
            未抓取到可用正文内容：{error}
            {errorCode ? `（${errorCode}）` : ''}
          </span>
        </div>
      )}
      {phase === 'failed' && (
        <div className={cn(styles.syncState, styles.syncFailure)} role="alert">
          <Icon name="circle-alert" size={ICON_SIZE.md} />
          <span>
            站点 {item?.url ?? url} 同步失败：{error}
            {errorCode ? `（${errorCode}）` : ''}
            {retryable ? '，可重试' : ''}
          </span>
        </div>
      )}
    </Modal>
  )
}

/* ---------------- 模型选择 / 切换索引确认 ---------------- */
export type ModelField = 'embed' | 'text' | 'image'

export function PickModelDialog({
  kb,
  field,
  onClose,
  onPick,
}: {
  kb: KnowledgeBase
  field: ModelField
  onClose: () => void
  onPick: (modelId: string) => void
}) {
  const modelsQuery = useQuery({
    queryKey: ['kb', 'models'],
    queryFn: () => modelsApi.listModels(),
  })
  const providersQuery = useQuery({
    queryKey: ['kb', 'providers'],
    queryFn: () => modelsApi.listProviders(),
  })
  const models: Model[] = modelsQuery.data?.items ?? []
  const providers: Provider[] = providersQuery.data?.items ?? []
  const usable = useMemo(
    () => models.filter((m) => isUsableModel(m, providers)),
    [models, providers],
  )
  const options = useMemo(() => {
    if (field === 'embed') return usable.filter((m) => m.type === 'embedding')
    if (field === 'text') return usable.filter((m) => m.type === 'chat')
    return usable.filter((m) => m.type === 'chat' && supportsVision(m))
  }, [usable, field])
  const current =
    field === 'embed'
      ? kb.embedding_model_id
      : field === 'text'
        ? kb.agent_model_id
        : kb.vlm_model_id
  const title =
    field === 'embed' ? '选择索引模型' : field === 'text' ? '选择文本理解模型' : '选择图片理解模型'
  return (
    <Modal
      mobileStyle="dialog"
      open
      title={title}
      onClose={onClose}
      width={460}
      dividers={false}
      footer={
        <button type="button" className={styles.btnDefault} onClick={onClose}>
          取消
        </button>
      }
    >
      {modelsQuery.isLoading || providersQuery.isLoading ? (
        <div className={styles.stateText}>加载模型中…</div>
      ) : modelsQuery.isError || providersQuery.isError ? (
        <div className={cn(styles.stateText, styles.errorBox)}>模型列表加载失败，请稍后重试</div>
      ) : (
        <div className={styles.pickList}>
          {options.length === 0 ? (
            <div className={styles.stateText}>模型服务暂无可用模型</div>
          ) : (
            options.map((model) => (
              <button
                key={model.id}
                type="button"
                className={cn(styles.pickItem, current === model.id && styles.sel)}
                onClick={() => onPick(model.id)}
              >
                <span className={styles.brandGlyph}>
                  <Icon name="sparkles" size={ICON_SIZE.md} />
                </span>
                <span>{model.name}</span>
                <span className={styles.pickMeta}>{model.type}</span>
              </button>
            ))
          )}
        </div>
      )}
    </Modal>
  )
}

export function EmbedConfirmDialog({
  oldName,
  newName,
  onClose,
  onConfirm,
}: {
  oldName: string
  newName: string
  onClose: () => void
  onConfirm: () => Promise<unknown>
}) {
  return (
    <KbConfirmDialog title="操作确认" onClose={onClose} onConfirm={onConfirm}>
      <p className={styles.confirmText}>确认为知识库切换索引？</p>
      <p className={styles.delWarn}>
        切换索引是一个非常重量的操作，需要对您知识库内所有数据进行重新索引，时间可能较长，请确保账号内剩余积分充足。
      </p>
      <p className={styles.delWarn}>
        此外，若关联应用包含其他索引模型的知识库，请确保系统已配置默认重排模型或已手动开启结果重排。
      </p>
      <div className={styles.idText}>
        当前模型：{oldName}
        <br />
        切换为：{newName}
      </div>
    </KbConfirmDialog>
  )
}

/* ---------------- 训练异常 / 处理状态 / 排队 / 重新训练 ---------------- */
export function TrainingErrorsDialog({
  docs,
  onClose,
  onView,
  onRetry,
}: {
  docs: KbDocument[]
  onClose: () => void
  onView: (doc: KbDocument) => void
  onRetry: (doc: KbDocument) => void
}) {
  const rows = docs.filter((d) => docUiStatus(d.status) === 'error')
  return (
    <Modal
      mobileStyle="dialog"
      open
      title="异常列表"
      onClose={onClose}
      width={560}
      dividers={false}
      footer={
        <button type="button" className={styles.btnDefault} onClick={onClose}>
          关闭
        </button>
      }
    >
      {rows.length === 0 ? (
        <div className={styles.collEmpty}>
          <Icon name="inbox" size={ICON_SIZE.lg} />
          <b>暂无异常资料</b>
          <span>当前知识库中的所有资料均已正常处理</span>
        </div>
      ) : (
        <div className={styles.trainList}>
          {rows.map((doc) => (
            <div key={doc.id} className={styles.trainRow}>
              <div className={styles.trainMain}>
                <span className={styles.fileIco}>
                  <Icon name="file-text" size={ICON_SIZE.md} />
                </span>
                <div>
                  <div className={styles.trainName}>{doc.name}</div>
                  <div className={styles.trainMsg}>
                    {doc.error_message || '处理失败：文件解析或文本提取未完成，请重试。'}
                  </div>
                </div>
              </div>
              <div className={styles.trainActions}>
                <button type="button" className={styles.btnDefault} onClick={() => onView(doc)}>
                  查看
                </button>
                <button type="button" className={styles.btnPrimary} onClick={() => onRetry(doc)}>
                  重新处理
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  )
}

export function QueueDialog({
  kbName,
  docs,
  onClose,
}: {
  kbName: string
  docs: KbDocument[]
  onClose: () => void
}) {
  const rows = docs.filter((d) => {
    const s = docUiStatus(d.status)
    return s === 'waiting' || s === 'running'
  })
  return (
    <Modal
      mobileStyle="dialog"
      open
      title="排队情况"
      onClose={onClose}
      width={460}
      dividers={false}
      footer={
        <button type="button" className={styles.btnDefault} onClick={onClose}>
          关闭
        </button>
      }
    >
      <div className={styles.modalBodyPad}>
        {rows.length === 0 ? (
          <div className={styles.stateText}>{`${kbName} 当前没有排队或处理中的任务`}</div>
        ) : (
          rows.map((doc) => {
            const meta = DOC_STATUS_META[docUiStatus(doc.status)]
            return (
              <div key={doc.id} className={styles.queueRow}>
                <span className={styles.queueName}>{doc.name}</span>
                <span className={cn(styles.status, styles[meta.cls])}>
                  <span className={styles.statusDot} />
                  <span>{meta.label}</span>
                </span>
              </div>
            )
          })
        )}
      </div>
    </Modal>
  )
}

export function TrainingStateDialog({
  doc,
  onClose,
  onRetrain,
}: {
  doc: KbDocument
  onClose: () => void
  onRetrain: () => void
}) {
  const st = docUiStatus(doc.status)
  const queued = st === 'waiting'
  const running = st === 'running'
  const err = st === 'error'
  const stepRow = (
    title: string,
    state: 'done' | 'waiting' | 'running' | 'error',
    desc: string,
    tag: string,
  ) => (
    <div className={styles.stepRow}>
      <span className={cn(styles.stepIco, state !== 'waiting' && styles[state])}>
        {state === 'running' ? (
          <span className={styles.spinner} />
        ) : state === 'done' ? (
          <Icon name="circle-check" size={ICON_SIZE.md} />
        ) : state === 'error' ? (
          <Icon name="circle-alert" size={ICON_SIZE.md} />
        ) : (
          <Icon name="circle-check" size={ICON_SIZE.md} style={{ opacity: 0.4 }} />
        )}
      </span>
      <div className={styles.stepBody}>
        <div className={styles.stepB}>{title}</div>
        <div className={styles.stepS}>{desc}</div>
      </div>
      <span className={styles.stepTag}>{tag}</span>
    </div>
  )
  return (
    <Modal
      mobileStyle="dialog"
      open
      title="处理状态"
      onClose={onClose}
      width={460}
      dividers={false}
      footer={
        <>
          <button type="button" className={styles.btnDefault} onClick={onClose}>
            关闭
          </button>
          {err && (
            <button type="button" className={styles.btnPrimary} onClick={onRetrain}>
              重新训练
            </button>
          )}
        </>
      }
    >
      <div className={styles.stepBox}>
        {stepRow('获取数据', 'done', '已读取文件内容', '已完成')}
        {stepRow(
          '分割数据',
          err ? 'done' : queued ? 'waiting' : running ? 'running' : 'done',
          '按照解析配置切分文本并生成分块',
          err ? '已完成' : queued ? '等待中' : running ? '进行中' : '已完成',
        )}
        {stepRow(
          '生成索引',
          err ? 'error' : queued ? 'waiting' : running ? 'running' : 'done',
          err
            ? doc.error_message || '训练异常，请检查模型配置后重新索引'
            : queued
              ? '任务已进入队列，等待调度'
              : running
                ? '正在生成向量索引'
                : '已生成向量索引，可被检索',
          err ? '训练异常' : queued ? '等待中' : running ? '进行中' : '已完成',
        )}
      </div>
      <div className={styles.stepFoot}>
        <span>处理模式：{doc.chunk_mode === 'qa' ? '问答对提取' : '分块存储'}</span>
        <span>资料 ID：{doc.id}</span>
      </div>
    </Modal>
  )
}

export function RetrainDialog({
  doc,
  onClose,
  onRetried,
}: {
  doc: KbDocument
  onClose: () => void
  onRetried: () => void
}) {
  return (
    <KbConfirmDialog
      title="重新训练"
      onClose={onClose}
      onConfirm={async () => {
        await kbApi.retryDocument(doc.id)
        onRetried()
      }}
    >
      <p className={styles.confirmText}>{`确认重新训练「${doc.name}」？`}</p>
      <p className={styles.delWarn}>
        系统将重新解析该资料并重建索引，处理期间该资料暂时无法被检索。
      </p>
    </KbConfirmDialog>
  )
}

/* ---------------- 移动资料 / 批量移动资料 ---------------- */
export function DocMoveDialog({
  kbId,
  targets,
  folders,
  currentFolderId,
  onClose,
  onMoved,
}: {
  kbId: string
  targets: KbDocument[]
  folders: KbDocFolder[]
  currentFolderId?: string | null
  onClose: () => void
  onMoved: () => void
}) {
  const [sel, setSel] = useState<string>(targets.length === 1 ? (currentFolderId ?? '') : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const title = targets.length > 1 ? '批量移动' : '移动资料'
  return (
    <Modal
      mobileStyle="dialog"
      open
      title={title}
      onClose={() => !busy && onClose()}
      width={460}
      dividers={false}
      busy={busy}
      footer={
        <>
          <button type="button" className={styles.btnDefault} disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              setError(null)
              try {
                for (const doc of targets) {
                  await kbApi.updateDocument(doc.id, { folder_id: sel || null })
                }
                setBusy(false)
                onMoved()
                onClose()
              } catch (err) {
                setError(errText(err, '移动失败，请稍后重试'))
                setBusy(false)
              }
            }}
          >
            {targets.length > 1 ? '确定' : '确认'}
          </button>
        </>
      }
    >
      <div>
        <div className={styles.moveHint}>移动后，所选资料将继承新文件夹的权限设置。</div>
        <div className={styles.moveTree}>
          <button
            type="button"
            className={cn(styles.moveRow, sel === '' && styles.sel)}
            onClick={() => setSel('')}
          >
            <span className={styles.moveMain}>
              <Icon name="folder" size={ICON_SIZE.md} />
              <span>根目录</span>
            </span>
          </button>
          {folders.map((folder) => (
            <button
              key={folder.id}
              type="button"
              className={cn(styles.moveRow, sel === folder.id && styles.sel)}
              onClick={() => setSel(folder.id)}
            >
              <span className={styles.moveMain}>
                <Icon name="folder" size={ICON_SIZE.md} />
                <span>{folder.name}</span>
              </span>
            </button>
          ))}
        </div>
        {error && <p className={styles.delWarn}>{error}</p>}
      </div>
    </Modal>
  )
}
