import { useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth_context'
import { ApiError } from '../auth_store'
import {
  authApi,
  dataRightsApi,
  newIdempotencyKey,
  settingsApi,
  waitForDataJob,
  type DataJob,
  type ExportCreateBody,
} from '../api/endpoints'
import { ShellPlaceholder } from '../components/layout/app_shell'
import { LegalLink, useCodeCooldown } from '../components/auth_frame'
import { ConfirmDialog } from '../components/ui/confirm_dialog'
import { Modal } from '../components/ui/modal'
import { useToast } from '../components/ui/toast'
import { Icon } from '../components/ui/icon'
import { errorMessage } from '../lib/errors'
import { formatDateTime } from '../lib/format'
import { useLogoutFlow } from '../lib/logout'
import { applyTheme, normalizeThemePreference, type ThemePreference } from '../lib/theme'
import { cn } from '../lib/cn'
import ui from '../components/ui/ui.module.css'
import styles from './settings_page.module.css'
import { ICON_SIZE } from '../lib/icon_size'

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; description: string }> = [
  { value: 'light', label: '浅色', description: '始终使用明亮界面' },
  { value: 'dark', label: '深色', description: '始终使用深色界面' },
  { value: 'system', label: '跟随系统', description: '随设备外观自动切换' },
]

const RETENTION_OPTIONS = [90, 180, 365] as const

const SECTIONS = [
  { id: 'settings-appearance', label: '外观与偏好' },
  { id: 'settings-assistant', label: '助手与记忆' },
  { id: 'settings-privacy', label: '隐私与数据' },
  { id: 'settings-data', label: '导出、导入与清理' },
  { id: 'settings-account', label: '账号与帮助' },
] as const

function Toggle({
  id,
  checked,
  onChange,
  disabled,
  label,
}: {
  id: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  label: string
}) {
  return (
    <label className={styles.switchWrap} htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-label={label}
        className={styles.switchInput}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className={styles.switchTrack} aria-hidden="true">
        <span className={styles.switchThumb} />
      </span>
      <span className={styles.switchText}>{checked ? '已开启' : '已关闭'}</span>
    </label>
  )
}

function Card({
  id,
  title,
  description,
  actions,
  children,
}: {
  id?: string
  title: string
  description?: ReactNode
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <section id={id} className={styles.card} aria-labelledby={`${id ?? title}-title`}>
      <div className={styles.cardHead}>
        <div>
          <h2 id={`${id ?? title}-title`} className={styles.cardTitle}>
            {title}
          </h2>
          {description && <p className={styles.cardDesc}>{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  )
}

const JOB_LABELS = {
  export: { busy: '正在生成导出包', action: '重新导出' },
  import: { busy: '正在导入数据', action: '重新导入' },
  clear: { busy: '正在清空业务数据', action: '重新清空' },
} as const

function JobFeedback({
  job,
  kind,
  onRetry,
}: {
  job: DataJob | null
  kind: 'export' | 'import' | 'clear'
  /** 失败或下载链接过期时的恢复动作；同一次失败只在这一处给出口 */
  onRetry?: () => void
}) {
  if (!job) return null
  if (job.status === 'queued' || job.status === 'running') {
    return (
      <p className={styles.jobPending} role="status">
        <span className={ui.spinner} aria-hidden="true" />
        {JOB_LABELS[kind].busy}（{job.progress ?? 0}%）…
      </p>
    )
  }
  if (job.status === 'failed' || job.status === 'canceled') {
    return (
      <div className={ui.formError} role="alert">
        <Icon name="alert" size={ICON_SIZE.md} />
        <span>
          {kind === 'export' ? '导出失败' : kind === 'import' ? '导入失败' : '清空失败'}：
          {job.error_message ?? job.error_code ?? '请稍后重试'}
        </span>
        {onRetry && (
          <button
            type="button"
            className={cn(ui.btn, ui.btnOutline, ui.btnSm, styles.jobRetry)}
            onClick={onRetry}
          >
            {JOB_LABELS[kind].action}
          </button>
        )}
      </div>
    )
  }
  const result = (job.result ?? {}) as Record<string, unknown>
  if (kind === 'export') {
    const downloadUrl = typeof result.download_url === 'string' ? result.download_url : null
    const expired = result.expired === true
    return (
      <div className={styles.jobResult} role="status">
        <p>
          导出已完成。文件保留 24 小时，下载链接 10 分钟内有效。
          {Boolean(result.counts) && typeof result.counts === 'object' && (
            <span className={styles.muted}> 对象计数：{JSON.stringify(result.counts)}</span>
          )}
        </p>
        {expired || !downloadUrl ? (
          <p className={styles.muted}>
            下载链接已过期，请重新创建导出任务。
            {onRetry && (
              <button type="button" className={cn(ui.btn, ui.btnGhost, ui.btnSm)} onClick={onRetry}>
                {JOB_LABELS[kind].action}
              </button>
            )}
          </p>
        ) : (
          <a
            className={cn(ui.btn, ui.btnPrimary, ui.btnSm)}
            href={downloadUrl}
            target="_blank"
            rel="noreferrer"
          >
            下载导出包（ZIP）
          </a>
        )}
      </div>
    )
  }
  if (kind === 'import') {
    const counts =
      result.imported_counts && typeof result.imported_counts === 'object'
        ? Object.entries(result.imported_counts as Record<string, number>).filter(
            ([, value]) => value > 0,
          )
        : []
    const skipped =
      result.skipped && typeof result.skipped === 'object'
        ? Object.entries(result.skipped as Record<string, number>).filter(([, value]) => value > 0)
        : []
    const warnings = Array.isArray(result.warnings) ? result.warnings.map(String) : []
    const notes = Array.isArray(result.notes) ? result.notes.map(String) : []
    return (
      <div className={styles.jobResult} role="status">
        <p>
          导入已完成：新增{' '}
          {counts.length > 0 ? counts.map(([key, value]) => `${key} ${value}`).join('、') : '0 项'}
          {Number(result.skipped_duplicates ?? 0) > 0
            ? `；跳过重复长期记忆 ${String(result.skipped_duplicates)} 条`
            : ''}
          {skipped.length > 0
            ? `；未导入 ${skipped.map(([key, value]) => `${key} ${value}`).join('、')}`
            : ''}
        </p>
        {result.duplicate_bundle === true && (
          <p className={styles.notice}>
            检测到该备份包此前已导入：本次仍按新增对象导入，未覆盖现有数据。
          </p>
        )}
        {warnings.length > 0 && <p className={styles.notice}>提示：{warnings.join('、')}</p>}
        {notes.length > 0 && <p className={styles.muted}>{notes.join('；')}</p>}
        {typeof result.imported_at === 'string' && (
          <p className={styles.muted}>完成时间：{formatDateTime(result.imported_at)}</p>
        )}
      </div>
    )
  }
  return (
    <p className={styles.jobResult} role="status">
      清空业务数据已完成。账号、当前设置与审计记录已保留。
    </p>
  )
}

export function SettingsPage() {
  const { user, clearSession } = useAuth()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const location = useLocation()
  const { toast } = useToast()
  const { loggingOut, handleLogout } = useLogoutFlow()
  const { cooldown: deleteCooldown, startCooldown: startDeleteCooldown } = useCodeCooldown()
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const [instructions, setInstructions] = useState('')
  const [memoryInput, setMemoryInput] = useState('')
  const [memoryError, setMemoryError] = useState<string | null>(null)
  const [exportTypes, setExportTypes] = useState<Array<'user_data' | 'knowledge_base'>>([
    'user_data',
  ])
  const [includeOriginalFiles, setIncludeOriginalFiles] = useState(false)
  const [exportJob, setExportJob] = useState<DataJob | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exportBusy, setExportBusy] = useState(false)
  const [importFile, setImportFile] = useState<File | null>(null)
  const [importJob, setImportJob] = useState<DataJob | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)
  const [clearCode, setClearCode] = useState('')
  const [clearConfirm, setClearConfirm] = useState('')
  const [clearError, setClearError] = useState<string | null>(null)
  const [clearNotice, setClearNotice] = useState<string | null>(null)
  const [clearSending, setClearSending] = useState(false)
  const [clearBusy, setClearBusy] = useState(false)
  const [clearJob, setClearJob] = useState<DataJob | null>(null)
  const [cooldown, setCooldown] = useState(0)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteCode, setDeleteCode] = useState('')
  const [deleteConfirmChecked, setDeleteConfirmChecked] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteNotice, setDeleteNotice] = useState<string | null>(null)
  const [deleteSending, setDeleteSending] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)

  const query = useQuery({
    queryKey: ['settings', user?.id],
    queryFn: settingsApi.get,
    enabled: Boolean(user),
  })
  const settings = query.data

  useEffect(() => {
    if (settings?.theme) applyTheme(settings.theme)
  }, [settings?.theme])

  useEffect(() => {
    if (settings) setInstructions(settings.global_instructions ?? '')
  }, [settings?.global_instructions])

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setInterval(() => setCooldown((value) => Math.max(0, value - 1)), 1000)
    return () => window.clearInterval(timer)
  }, [cooldown])

  useEffect(() => {
    if (!settings || !location.hash) return
    const target = document.getElementById(location.hash.slice(1))
    if (!target) return
    const timer = window.setTimeout(() => target.scrollIntoView({ block: 'start' }), 0)
    return () => window.clearTimeout(timer)
  }, [location.hash, settings])

  const memoriesQuery = useQuery({
    queryKey: ['settings', 'memories', user?.id],
    queryFn: dataRightsApi.listMemories,
    enabled: Boolean(user),
  })

  const cleanupPreviewQuery = useQuery({
    queryKey: ['settings', 'cleanup-preview', user?.id, settings?.auto_cleanup_days],
    queryFn: settingsApi.cleanupPreview,
    enabled: Boolean(user && settings),
  })

  const updateSettings = async (
    patch: Parameters<typeof settingsApi.patch>[0],
    key: string,
    successMessage: string,
  ) => {
    if (!settings) return
    setSavingKey(key)
    try {
      const updated = await settingsApi.patch(patch, settings.version)
      queryClient.setQueryData(['settings', user?.id], updated)
      if (updated.theme) applyTheme(updated.theme)
      toast(successMessage)
    } catch (err) {
      toast(errorMessage(err), 'error')
      void query.refetch()
    } finally {
      setSavingKey(null)
    }
  }

  const createMemory = useMutation({
    mutationFn: (content: string) => dataRightsApi.createMemory(content),
    onSuccess: () => {
      setMemoryInput('')
      setMemoryError(null)
      toast('长期记忆已添加')
      void queryClient.invalidateQueries({ queryKey: ['settings', 'memories'] })
    },
    onError: (err) => setMemoryError(errorMessage(err)),
  })

  const deleteMemory = useMutation({
    mutationFn: (id: string) => dataRightsApi.deleteMemory(id),
    onSuccess: () => {
      toast('记忆已删除')
      void queryClient.invalidateQueries({ queryKey: ['settings', 'memories'] })
    },
    onError: (err) => setMemoryError(errorMessage(err)),
  })

  const cleanupMutation = useMutation({
    mutationFn: settingsApi.cleanupNow,
    onSuccess: (result) => {
      toast(`已清理 ${result.deleted_count} 个过期对话`)
      void queryClient.invalidateQueries({ queryKey: ['settings', 'cleanup-preview'] })
    },
    onError: (err) => toast(errorMessage(err), 'error'),
  })

  const resetMutation = useMutation({
    mutationFn: settingsApi.reset,
    onSuccess: (updated) => {
      queryClient.setQueryData(['settings', user?.id], updated)
      if (updated.theme) applyTheme(updated.theme)
      setInstructions(updated.global_instructions ?? '')
      toast('已恢复默认设置')
      void queryClient.invalidateQueries({ queryKey: ['settings', 'memories'] })
    },
    onError: (err) => toast(errorMessage(err), 'error'),
  })

  const chooseTheme = (theme: ThemePreference) => {
    if (savingKey || theme === normalizeThemePreference(settings?.theme)) return
    void updateSettings({ theme }, 'theme', '外观设置已保存')
  }

  const toggleExportType = (type: 'user_data' | 'knowledge_base', checked: boolean) => {
    setExportTypes((current) => {
      const next = checked
        ? [...new Set([...current, type])]
        : current.filter((item) => item !== type)
      return next
    })
  }

  const handleExport = async () => {
    if (exportTypes.length === 0 || exportBusy) return
    setExportBusy(true)
    setExportError(null)
    setExportJob(null)
    try {
      const body: ExportCreateBody = {
        types: exportTypes,
        include_original_files: includeOriginalFiles,
      }
      const created = await dataRightsApi.createExport(body, newIdempotencyKey('export'))
      setExportJob(created)
      const finished = await waitForDataJob(created.id)
      setExportJob(finished)
    } catch (err) {
      setExportError(errorMessage(err))
    } finally {
      setExportBusy(false)
    }
  }

  const handleImport = async () => {
    if (!importFile || importBusy) return
    setImportBusy(true)
    setImportError(null)
    setImportJob(null)
    try {
      const uploaded = await dataRightsApi.uploadBackup(importFile)
      const created = await dataRightsApi.createImport(uploaded.id, newIdempotencyKey('import'))
      setImportJob(created)
      const finished = await waitForDataJob(created.id)
      setImportJob(finished)
      if (finished.status === 'succeeded') void queryClient.invalidateQueries()
    } catch (err) {
      setImportError(errorMessage(err))
    } finally {
      setImportBusy(false)
    }
  }

  const sendClearCode = async () => {
    if (clearSending || cooldown > 0) return
    setClearSending(true)
    setClearError(null)
    setClearNotice(null)
    try {
      const response = await authApi.sendMeCode('clear_business')
      setCooldown(response.retry_after ?? 60)
      setClearNotice(`验证码已发送至 ${user?.email_masked ?? '当前账号邮箱'}，5 分钟内有效`)
    } catch (err) {
      if (err instanceof ApiError && err.status === 429 && err.retryAfterSeconds) {
        setCooldown(err.retryAfterSeconds)
      }
      setClearError(errorMessage(err))
    } finally {
      setClearSending(false)
    }
  }

  const handleClearBusiness = async () => {
    if (clearBusy) return
    if (clearConfirm.trim() !== '清空') {
      setClearError('请输入“清空”两个字确认')
      return
    }
    if (!/^\d{6}$/.test(clearCode.trim())) {
      setClearError('请输入 6 位邮箱验证码')
      return
    }
    setClearBusy(true)
    setClearError(null)
    try {
      const { job_id } = await dataRightsApi.clearBusiness(clearCode.trim())
      const pending = await dataRightsApi.getJob(job_id)
      setClearJob(pending)
      const finished = await waitForDataJob(job_id)
      setClearJob(finished)
      if (finished.status === 'failed') {
        // 失败只由 JobFeedback 这一处承载，不再同时写入行内错误
        return
      }
      toast('业务数据已清空，账号与当前设置已保留')
      setClearOpen(false)
      setClearCode('')
      setClearConfirm('')
      setClearNotice(null)
      void queryClient.invalidateQueries()
    } catch (err) {
      setClearError(errorMessage(err))
    } finally {
      setClearBusy(false)
    }
  }

  const openDeleteDialog = () => {
    setDeleteCode('')
    setDeleteConfirmChecked(false)
    setDeleteError(null)
    setDeleteNotice(null)
    setDeleteOpen(true)
  }

  const sendDeleteCode = async () => {
    if (deleteSending || deleteCooldown > 0) return
    setDeleteSending(true)
    setDeleteError(null)
    setDeleteNotice(null)
    try {
      const response = await authApi.sendMeCode('account_delete')
      startDeleteCooldown(response.retry_after ?? 60)
      setDeleteNotice(`注销验证码已发送至 ${user?.email_masked ?? '当前账号邮箱'}，5 分钟内有效`)
    } catch (err) {
      if (err instanceof ApiError && err.status === 429 && err.retryAfterSeconds) {
        startDeleteCooldown(err.retryAfterSeconds)
      }
      setDeleteError(errorMessage(err, '验证码发送失败，请稍后重试'))
    } finally {
      setDeleteSending(false)
    }
  }

  const handleRequestDeletion = async () => {
    if (deleteBusy) return
    if (!/^\d{6}$/.test(deleteCode.trim())) {
      setDeleteError('请输入 6 位邮箱验证码')
      return
    }
    if (!deleteConfirmChecked) {
      setDeleteError('请先勾选确认已了解注销冷静期及数据删除范围')
      return
    }
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      const result = await authApi.requestAccountDeletion(deleteCode.trim())
      setDeleteOpen(false)
      clearSession({
        beforeClear: () => {
          queryClient.clear()
          navigate('/login', {
            replace: true,
            state: { deletionSubmittedDueAt: result.deletion_due_at },
          })
        },
      })
    } catch (err) {
      setDeleteError(errorMessage(err, '提交注销申请失败，请稍后重试'))
    } finally {
      setDeleteBusy(false)
    }
  }

  const currentTheme = normalizeThemePreference(settings?.theme)
  const memories = memoriesQuery.data?.items ?? []
  const retention = settings?.audit_retention_days ?? 180

  return (
    <ShellPlaceholder
      title="系统设置"
      description="管理外观、助手偏好、隐私保护、数据导出/导入与清理，以及账号与帮助"
    >
      <div className={styles.layout}>
        <aside className={styles.nav} aria-label="设置分组">
          <nav className={styles.navList}>
            {SECTIONS.map((section) => (
              <a key={section.id} href={`#${section.id}`} className={styles.navLink}>
                {section.label}
              </a>
            ))}
            <Link to="/settings/audit" className={styles.navLink}>
              操作记录
            </Link>
          </nav>
          <p className={styles.navNote}>所有设置均保存到当前账号，刷新后仍然生效。</p>
        </aside>

        <div className={styles.stack}>
          {query.isLoading && (
            <div className={styles.loading} role="status" aria-busy="true">
              <span className={ui.spinner} aria-hidden="true" /> 正在加载设置…
            </div>
          )}
          {query.isError && (
            <div className={ui.formError} role="alert">
              <Icon name="alert" size={ICON_SIZE.md} />
              <span>{errorMessage(query.error)}</span>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                onClick={() => void query.refetch()}
              >
                重试
              </button>
            </div>
          )}

          {settings && (
            <>
              <Card
                id="settings-appearance"
                title="外观与偏好"
                description="按你的习惯显示界面，切换后立即生效并同步到账号"
                actions={
                  savingKey === 'theme' ? (
                    <span className={styles.saving} role="status">
                      <span className={ui.spinner} aria-hidden="true" /> 保存中…
                    </span>
                  ) : undefined
                }
              >
                <div className={styles.themeGrid} role="radiogroup" aria-label="主题">
                  {THEME_OPTIONS.map((option) => {
                    const selected = currentTheme === option.value
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={cn(styles.themeOption, selected && styles.themeOptionActive)}
                        onClick={() => chooseTheme(option.value)}
                        disabled={savingKey === 'theme'}
                      >
                        <span
                          className={styles.themePreview}
                          data-preview={option.value}
                          aria-hidden="true"
                        >
                          <span className={styles.themePreviewSidebar} />
                          <span className={styles.themePreviewBody}>
                            <span className={styles.themePreviewLine} />
                            <span className={styles.themePreviewLineShort} />
                          </span>
                        </span>
                        <span className={styles.themeLabel}>{option.label}</span>
                        <span className={styles.themeDesc}>{option.description}</span>
                        {selected && (
                          <span className={styles.themeCheck} aria-hidden="true">
                            <Icon name="check" size={ICON_SIZE.sm} />
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
                <p className={styles.savedHint}>当前已保存版本：v{settings.version ?? 1}</p>
              </Card>

              <Card
                id="settings-assistant"
                title="助手与记忆"
                description="统一设置所有新对话的默认指令，以及希望助手长期记住的偏好与背景"
              >
                <div className={styles.fieldBlock}>
                  <div className={styles.fieldHead}>
                    <label htmlFor="global-instructions" className={styles.fieldLabel}>
                      全局指令
                    </label>
                    <span className={styles.muted}>{instructions.length} / 2000</span>
                  </div>
                  <p className={styles.fieldHelp}>
                    告诉助手你的角色、语气与默认工作方式；对所有新对话生效，项目指令与智能体提示词会作为补充。
                  </p>
                  <textarea
                    id="global-instructions"
                    className={styles.textarea}
                    value={instructions}
                    maxLength={2000}
                    rows={4}
                    placeholder="例如：回答保持简洁，先给结论再给依据……"
                    onChange={(event) => setInstructions(event.target.value)}
                  />
                  <div className={styles.inlineActions}>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnPrimary, ui.btnSm)}
                      disabled={
                        savingKey === 'instructions' ||
                        instructions === (settings.global_instructions ?? '')
                      }
                      onClick={() =>
                        void updateSettings(
                          { global_instructions: instructions },
                          'instructions',
                          '全局指令已保存',
                        )
                      }
                    >
                      {savingKey === 'instructions' ? '保存中…' : '保存指令'}
                    </button>
                  </div>
                </div>

                <div className={styles.divider} />

                <div className={styles.toggleRow}>
                  <div>
                    <h3 className={styles.subTitle}>长期记忆</h3>
                    <p className={styles.fieldHelp}>
                      新对话自动带入长期记忆；最多保存 20 条，可随时关闭或删除。
                    </p>
                  </div>
                  <Toggle
                    id="memory-enabled"
                    label="启用长期记忆"
                    checked={settings.memory_enabled !== false}
                    disabled={savingKey === 'memory_enabled'}
                    onChange={(checked) =>
                      void updateSettings(
                        { memory_enabled: checked },
                        'memory_enabled',
                        checked ? '长期记忆已开启' : '长期记忆已关闭',
                      )
                    }
                  />
                </div>

                <div className={styles.memoryBox}>
                  <div className={styles.memoryHead}>
                    <span className={styles.fieldLabel}>记忆列表（{memories.length} / 20）</span>
                  </div>
                  {memoriesQuery.isLoading ? (
                    <p className={styles.muted}>正在加载长期记忆…</p>
                  ) : memoriesQuery.isError ? (
                    <p className={ui.formError} role="alert">
                      {errorMessage(memoriesQuery.error)}
                    </p>
                  ) : memories.length === 0 ? (
                    <p className={styles.emptyNote}>
                      还没有长期记忆。添加稳定偏好、背景信息或格式要求。
                    </p>
                  ) : (
                    <ul className={styles.memoryList}>
                      {memories.map((memory) => (
                        <li key={memory.id} className={styles.memoryItem}>
                          <span>{memory.content}</span>
                          <button
                            type="button"
                            className={cn(ui.btn, ui.btnSm, ui.btnDangerLink)}
                            aria-label={`删除记忆：${memory.content}`}
                            disabled={deleteMemory.isPending}
                            onClick={() => deleteMemory.mutate(memory.id)}
                          >
                            删除
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <form
                    className={styles.memoryForm}
                    onSubmit={(event) => {
                      event.preventDefault()
                      const content = memoryInput.trim()
                      if (content.length < 3 || [...content].length > 120) {
                        setMemoryError('记忆内容需为 3–120 个字')
                        return
                      }
                      if (memories.length >= 20) {
                        setMemoryError('长期记忆最多保存 20 条，请先删除不用的记忆')
                        return
                      }
                      createMemory.mutate(content)
                    }}
                  >
                    <input
                      className={styles.input}
                      value={memoryInput}
                      maxLength={120}
                      placeholder="添加一条长期记忆（3–120 字）"
                      aria-label="新增长期记忆内容"
                      onChange={(event) => setMemoryInput(event.target.value)}
                    />
                    <button
                      type="submit"
                      className={cn(ui.btn, ui.btnOutline, ui.btnSm)}
                      disabled={createMemory.isPending || !memoryInput.trim()}
                    >
                      + 添加记忆
                    </button>
                  </form>
                  {(memoryError || createMemory.isError) && (
                    <p className={ui.formError} role="alert">
                      {memoryError ?? errorMessage(createMemory.error)}
                    </p>
                  )}
                </div>
              </Card>

              <Card
                id="settings-privacy"
                title="隐私与数据"
                description="控制发送前保护，以及对话与操作记录的保留和清理"
              >
                <div className={styles.toggleRow}>
                  <div>
                    <h3 className={styles.subTitle}>发送前隐私保护</h3>
                    <p className={styles.fieldHelp}>
                      在主页对话发送前检查输入内容，命中规则时拦截发送；模型输出命中规则时截断并替换为安全文案。仅记录命中类别，不保存原文，不宣称
                      100% 检出。
                    </p>
                  </div>
                  <Toggle
                    id="sensitive-filter-enabled"
                    label="启用发送前隐私保护"
                    checked={settings.sensitive_filter_enabled !== false}
                    disabled={savingKey === 'sensitive_filter_enabled'}
                    onChange={(checked) =>
                      void updateSettings(
                        { sensitive_filter_enabled: checked },
                        'sensitive_filter_enabled',
                        checked ? '发送前隐私保护已开启' : '发送前隐私保护已关闭',
                      )
                    }
                  />
                </div>

                <div className={styles.divider} />

                <div className={styles.toggleRow}>
                  <div>
                    <h3 className={styles.subTitle}>自动清理对话</h3>
                    <p className={styles.fieldHelp}>
                      按保留天数自动清理已结束的旧对话；成果与审计记录不受影响。
                    </p>
                  </div>
                  <Toggle
                    id="auto-cleanup-enabled"
                    label="启用自动清理对话"
                    checked={settings.auto_cleanup_enabled === true}
                    disabled={savingKey === 'auto_cleanup_enabled'}
                    onChange={(checked) =>
                      void updateSettings(
                        { auto_cleanup_enabled: checked },
                        'auto_cleanup_enabled',
                        checked ? '自动清理已开启' : '自动清理已关闭',
                      )
                    }
                  />
                </div>

                <div className={styles.settingsGrid}>
                  <label className={styles.fieldBlock} htmlFor="auto-cleanup-days">
                    <span className={styles.fieldLabel}>对话保留天数</span>
                    <select
                      id="auto-cleanup-days"
                      className={styles.select}
                      value={settings.auto_cleanup_days ?? 180}
                      disabled={savingKey === 'auto_cleanup_days'}
                      onChange={(event) =>
                        void updateSettings(
                          { auto_cleanup_days: Number(event.target.value) as 90 | 180 | 365 },
                          'auto_cleanup_days',
                          '对话保留天数已更新',
                        )
                      }
                    >
                      {RETENTION_OPTIONS.map((days) => (
                        <option key={days} value={days}>
                          {days} 天
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className={styles.fieldBlock}>
                    <span className={styles.fieldLabel}>清理预览</span>
                    <p className={styles.previewText}>
                      当前符合清理条件的旧对话：
                      <strong>{cleanupPreviewQuery.data?.eligible_count ?? 0}</strong> 个
                    </p>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnSm)}
                      disabled={cleanupMutation.isPending || cleanupPreviewQuery.isLoading}
                      onClick={() => cleanupMutation.mutate()}
                    >
                      {cleanupMutation.isPending ? '清理中…' : '立即清理过期对话'}
                    </button>
                  </div>
                </div>

                <div className={styles.divider} />

                <div className={styles.settingsGrid}>
                  <label className={styles.fieldBlock} htmlFor="audit-retention-days">
                    <span className={styles.fieldLabel}>操作记录留存期</span>
                    <select
                      id="audit-retention-days"
                      className={styles.select}
                      value={retention}
                      disabled={savingKey === 'audit_retention_days'}
                      onChange={(event) =>
                        void updateSettings(
                          { audit_retention_days: Number(event.target.value) as 90 | 180 | 365 },
                          'audit_retention_days',
                          '操作记录留存期已更新',
                        )
                      }
                    >
                      {RETENTION_OPTIONS.map((days) => (
                        <option key={days} value={days}>
                          {days} 天
                        </option>
                      ))}
                    </select>
                    <span className={styles.fieldHelp}>
                      后台每日清理超期记录；操作记录页筛选与 CSV 导出范围与此留存期一致。
                    </span>
                  </label>
                  <div className={styles.fieldBlock}>
                    <span className={styles.fieldLabel}>操作记录</span>
                    <div>
                      <Link to="/settings/audit" className={cn(ui.btn, ui.btnOutline, ui.btnSm)}>
                        查看操作记录与导出 CSV
                      </Link>
                    </div>
                  </div>
                </div>
              </Card>

              <Card
                id="settings-data"
                title="导出、导入与清理"
                description="导出不含任何密钥与凭据；导入始终新增对象并生成新 ID，不覆盖现有数据"
              >
                <div className={styles.dataBlock}>
                  <h3 className={styles.subTitle}>导出数据</h3>
                  <p className={styles.fieldHelp}>
                    每 24 小时最多创建 3
                    次导出任务。导出包包含设置、项目、待办、定时任务、成果、智能体、资源、知识库文档分块文本与脱敏工具调用摘要；
                    不包含供应商密钥、工具/MCP 凭据、验证码、审计原始明细与用量账本。
                  </p>
                  <div className={styles.checkRow}>
                    <label className={styles.checkLabel}>
                      <input
                        type="checkbox"
                        checked={exportTypes.includes('user_data')}
                        onChange={(event) => toggleExportType('user_data', event.target.checked)}
                      />
                      用户数据（含知识库文档文本）
                    </label>
                    <label className={styles.checkLabel}>
                      <input
                        type="checkbox"
                        checked={exportTypes.includes('knowledge_base')}
                        onChange={(event) =>
                          toggleExportType('knowledge_base', event.target.checked)
                        }
                      />
                      知识库（仅知识库）
                    </label>
                    <label className={styles.checkLabel}>
                      <input
                        type="checkbox"
                        checked={includeOriginalFiles}
                        onChange={(event) => setIncludeOriginalFiles(event.target.checked)}
                      />
                      包含原始文件（解压后总大小不超过 200 MB）
                    </label>
                  </div>
                  <div className={styles.inlineActions}>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnPrimary, ui.btnSm)}
                      disabled={exportBusy || exportTypes.length === 0}
                      onClick={() => void handleExport()}
                    >
                      {exportBusy ? '正在导出…' : '创建导出任务'}
                    </button>
                  </div>
                  {exportError && (
                    <p className={ui.formError} role="alert">
                      {exportError}
                    </p>
                  )}
                  <JobFeedback job={exportJob} kind="export" onRetry={() => void handleExport()} />
                </div>

                <div className={styles.divider} />

                <div className={styles.dataBlock}>
                  <h3 className={styles.subTitle}>导入备份</h3>
                  <p className={styles.fieldHelp}>
                    仅接受 schema_version=1 且通过校验的 ZIP
                    备份包；拒绝路径遍历、符号链接、加密压缩包、超过 200 MB 解压总量、单文件 50 MB
                    或 2000 个文件。
                    导入不恢复密钥、凭据与已连接状态；定时任务以暂停状态导入，确认后可手动启用。
                  </p>
                  <div className={styles.importRow}>
                    <input
                      type="file"
                      accept=".zip,application/zip"
                      aria-label="选择备份 ZIP 文件"
                      className={styles.fileInput}
                      onChange={(event) => setImportFile(event.target.files?.[0] ?? null)}
                    />
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnOutline, ui.btnSm)}
                      disabled={!importFile || importBusy}
                      onClick={() => void handleImport()}
                    >
                      {importBusy ? '正在导入…' : '上传并导入'}
                    </button>
                  </div>
                  {importError && (
                    <p className={ui.formError} role="alert">
                      {importError}
                    </p>
                  )}
                  <JobFeedback
                    job={importJob}
                    kind="import"
                    onRetry={importFile ? () => void handleImport() : undefined}
                  />
                </div>

                <div className={styles.divider} />

                <div className={styles.dataBlock}>
                  <h3 className={styles.subTitle}>恢复默认设置</h3>
                  <p className={styles.fieldHelp}>
                    仅重置个人偏好（浅色主题、清空全局指令、开启长期记忆与发送前隐私保护、关闭自动清理并恢复
                    180 天），并清空长期记忆。
                    默认模型、月度预算、硬限制与操作记录留存期保持不变；业务数据不会删除。
                  </p>
                  <div className={styles.inlineActions}>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnSm)}
                      onClick={() => setResetOpen(true)}
                    >
                      恢复默认设置
                    </button>
                  </div>
                </div>

                <div className={styles.divider} />

                <div className={cn(styles.dataBlock, styles.dangerBlock)}>
                  <h3 className={styles.dangerTitle}>危险区域：清空业务数据</h3>
                  <p className={styles.fieldHelp}>
                    将删除全部对话、项目、待办、定时任务与运行历史、成果、智能体、资源、知识库及文档分块、长期记忆、通知、用量记录与上传文件。
                    为保留当前设置中的默认模型，模型服务配置（供应商与模型）不会被删除；账号、当前设置与审计记录保留。此操作不可撤销，需输入“清空”并通过邮箱验证码二次确认。
                  </p>
                  <div className={styles.inlineActions}>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnDanger, ui.btnSm)}
                      onClick={() => {
                        setClearError(null)
                        setClearJob(null)
                        setClearOpen(true)
                      }}
                    >
                      清空业务数据…
                    </button>
                  </div>
                </div>
              </Card>

              <Card
                id="settings-account"
                title="账号与帮助"
                description="查看当前登录账号与协议入口，管理退出登录与账号注销"
              >
                <div className={styles.accountBlock}>
                  <div className={styles.accountRow}>
                    <div>
                      <span className={styles.fieldLabel}>当前登录邮箱</span>
                      <p className={styles.accountEmail}>{user?.email_masked ?? '当前账号'}</p>
                    </div>
                    <div className={styles.inlineActions}>
                      <button
                        type="button"
                        className={cn(ui.btn, ui.btnSm)}
                        disabled={loggingOut}
                        onClick={() => void handleLogout()}
                      >
                        {loggingOut ? '退出中…' : '退出登录'}
                      </button>
                    </div>
                  </div>

                  <div className={styles.divider} />

                  <div className={styles.fieldBlock}>
                    <span className={styles.fieldLabel}>协议与隐私</span>
                    <p className={styles.fieldHelp}>
                      注册和登录即表示你已阅读并同意以下协议与说明，版本更新后会在登录时再次提示同意。
                    </p>
                    <div className={styles.legalLinks}>
                      <LegalLink documentKey="terms" className={styles.legalLink} />
                      <LegalLink documentKey="privacy" className={styles.legalLink} />
                      <LegalLink documentKey="ai_notice" className={styles.legalLink} />
                    </div>
                  </div>

                  <div className={styles.divider} />

                  <div className={styles.fieldBlock}>
                    <span className={styles.fieldLabel}>帮助与操作记录</span>
                    <p className={styles.fieldHelp}>
                      可在操作记录中查看登录、配置变更与资源操作，并按当前留存期筛选或导出脱敏 CSV。
                    </p>
                    <div className={styles.inlineActions}>
                      <Link to="/settings/audit" className={cn(ui.btn, ui.btnOutline, ui.btnSm)}>
                        查看操作记录
                      </Link>
                    </div>
                  </div>

                  <div className={styles.divider} />

                  <div className={cn(styles.dataBlock, styles.dangerBlock)}>
                    <h3 className={styles.dangerTitle}>注销账号</h3>
                    <p className={styles.fieldHelp}>
                      注销申请提交后账号进入 15
                      天冷静期，期间可重新登录导出数据或撤销注销；冷静期届满后，账号及业务数据将被永久删除或匿名化。
                    </p>
                    <div className={styles.inlineActions}>
                      <button
                        type="button"
                        className={cn(ui.btn, ui.btnDanger, ui.btnSm)}
                        onClick={openDeleteDialog}
                      >
                        注销账号…
                      </button>
                    </div>
                  </div>
                </div>
              </Card>
            </>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={resetOpen}
        title="恢复默认设置"
        confirmLabel="确认恢复默认"
        onClose={() => setResetOpen(false)}
        onConfirm={async () => {
          await resetMutation.mutateAsync()
        }}
      >
        <p>
          将重置主题为浅色、清空全局指令、开启长期记忆与发送前隐私保护、关闭自动清理并恢复 180
          天，同时清空全部长期记忆。
          默认模型、月度预算、硬限制、操作记录留存期以及项目、对话等业务数据不会被删除。
        </p>
      </ConfirmDialog>

      <Modal
        open={clearOpen}
        title="清空业务数据"
        description="该操作不可撤销。账号、当前设置、模型服务配置与审计记录会保留。"
        onClose={() => {
          if (!clearBusy) setClearOpen(false)
        }}
        busy={clearBusy}
        footer={
          <>
            <button
              type="button"
              className={cn(ui.btn, ui.btnGhost)}
              disabled={clearBusy}
              onClick={() => setClearOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className={cn(ui.btn, ui.btnDanger)}
              disabled={clearBusy}
              onClick={() => void handleClearBusiness()}
            >
              {clearBusy && <span className={ui.spinner} aria-hidden="true" />}
              {clearBusy ? '正在清空…' : '确认清空业务数据'}
            </button>
          </>
        }
      >
        <div className={styles.clearForm}>
          <p className={styles.fieldHelp}>
            请使用当前账号邮箱获取 6
            位验证码，并在下方输入“清空”确认。删除范围：对话、项目、待办、定时任务与运行历史、成果、智能体、资源、知识库与文档分块、长期记忆、通知、用量记录、上传文件；保留：账号、当前设置（含默认模型）、模型服务配置与审计记录。
          </p>
          <div className={styles.fieldBlock}>
            <span className={styles.fieldLabel}>当前账号邮箱</span>
            <div className={styles.codeRow}>
              <span className={styles.accountEmailBox}>{user?.email_masked ?? '当前账号'}</span>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm)}
                disabled={clearSending || cooldown > 0}
                onClick={() => void sendClearCode()}
              >
                {clearSending ? '发送中…' : cooldown > 0 ? `${cooldown}s 后重发` : '发送验证码'}
              </button>
            </div>
            {clearNotice && (
              <p className={styles.fieldHelp} role="status">
                {clearNotice}
              </p>
            )}
          </div>
          <label className={styles.fieldBlock} htmlFor="clear-code">
            <span className={styles.fieldLabel}>邮箱验证码</span>
            <input
              id="clear-code"
              inputMode="numeric"
              maxLength={6}
              className={styles.input}
              placeholder="6 位数字验证码"
              value={clearCode}
              disabled={clearBusy}
              onChange={(event) => setClearCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
            />
          </label>
          <label className={styles.fieldBlock} htmlFor="clear-confirm">
            <span className={styles.fieldLabel}>输入“清空”确认</span>
            <input
              id="clear-confirm"
              className={styles.input}
              placeholder="清空"
              value={clearConfirm}
              disabled={clearBusy}
              onChange={(event) => setClearConfirm(event.target.value)}
            />
          </label>
          {clearError && (
            <p className={ui.formError} role="alert">
              {clearError}
            </p>
          )}
          <JobFeedback job={clearJob} kind="clear" />
        </div>
      </Modal>

      <Modal
        open={deleteOpen}
        title="注销账号"
        description="提交后账号进入 15 天冷静期，期间将退出所有已登录设备。"
        onClose={() => {
          if (!deleteBusy) setDeleteOpen(false)
        }}
        busy={deleteBusy}
        footer={
          <>
            <button
              type="button"
              className={cn(ui.btn, ui.btnGhost)}
              disabled={deleteBusy}
              onClick={() => setDeleteOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className={cn(ui.btn, ui.btnDanger)}
              disabled={deleteBusy}
              onClick={() => void handleRequestDeletion()}
            >
              {deleteBusy && <span className={ui.spinner} aria-hidden="true" />}
              {deleteBusy ? '正在提交…' : '确认注销账号'}
            </button>
          </>
        }
      >
        <div className={styles.clearForm}>
          <p className={styles.fieldHelp}>
            冷静期自提交起 15
            天。冷静期内重新登录后可导出数据或撤销注销；届满后账号及业务数据（包括对话、项目、待办、定时任务、成果、智能体、资源、知识库、长期记忆、通知、上传文件、模型服务配置与工具/MCP
            凭据）将被永久删除或匿名化，法律法规要求保留的审计记录及未过期备份按隐私政策处理。提交后所有设备将退出登录。
          </p>
          <div className={styles.fieldBlock}>
            <span className={styles.fieldLabel}>当前账号邮箱</span>
            <div className={styles.codeRow}>
              <span className={styles.accountEmailBox}>{user?.email_masked ?? '当前账号'}</span>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm)}
                disabled={deleteSending || deleteCooldown > 0}
                onClick={() => void sendDeleteCode()}
              >
                {deleteSending
                  ? '发送中…'
                  : deleteCooldown > 0
                    ? `${deleteCooldown}s 后重发`
                    : '发送验证码'}
              </button>
            </div>
            {deleteNotice && (
              <p className={styles.fieldHelp} role="status">
                {deleteNotice}
              </p>
            )}
          </div>
          <label className={styles.fieldBlock} htmlFor="delete-code">
            <span className={styles.fieldLabel}>注销验证码</span>
            <input
              id="delete-code"
              inputMode="numeric"
              maxLength={6}
              className={styles.input}
              placeholder="6 位数字验证码"
              value={deleteCode}
              disabled={deleteBusy}
              onChange={(event) => setDeleteCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
            />
          </label>
          <label className={styles.checkLabel} htmlFor="delete-confirm">
            <input
              id="delete-confirm"
              type="checkbox"
              checked={deleteConfirmChecked}
              disabled={deleteBusy}
              onChange={(event) => setDeleteConfirmChecked(event.target.checked)}
            />
            <span>我已了解注销冷静期及数据删除范围，确认提交注销申请</span>
          </label>
          {deleteError && (
            <p className={ui.formError} role="alert">
              {deleteError}
            </p>
          )}
        </div>
      </Modal>
    </ShellPlaceholder>
  )
}
