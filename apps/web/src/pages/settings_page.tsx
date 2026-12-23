import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth_context'
import { apiRequest } from '../auth_store'
import {
  dataRightsApi,
  newIdempotencyKey,
  settingsApi,
  waitForDataJob,
  type DataJob,
  type ExportCreateBody,
} from '../api/endpoints'
import { ShellPlaceholder } from '../components/layout/app_shell'
import { ConfirmDialog } from '../components/ui/confirm_dialog'
import { Modal } from '../components/ui/modal'
import { useToast } from '../components/ui/toast'
import { Icon } from '../components/ui/icon'
import { errorMessage } from '../lib/errors'
import { formatDateTime } from '../lib/format'
import { applyTheme, normalizeThemePreference, type ThemePreference } from '../lib/theme'
import { cn } from '../lib/cn'
import ui from '../components/ui/ui.module.css'
import styles from './settings_page.module.css'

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

function JobFeedback({ job, kind }: { job: DataJob | null; kind: 'export' | 'import' | 'clear' }) {
  if (!job) return null
  if (job.status === 'queued' || job.status === 'running') {
    return (
      <p className={styles.jobPending} role="status">
        <span className={ui.spinner} aria-hidden="true" />
        {kind === 'export'
          ? '正在生成导出包'
          : kind === 'import'
            ? '正在导入数据'
            : '正在清空业务数据'}
        （{job.progress ?? 0}%）…
      </p>
    )
  }
  if (job.status === 'failed' || job.status === 'canceled') {
    return (
      <p className={ui.formError} role="alert">
        <Icon name="alert" size={16} />
        <span>
          {kind === 'export' ? '导出失败' : kind === 'import' ? '导入失败' : '清空失败'}：
          {job.error_message ?? job.error_code ?? '请稍后重试'}
        </span>
      </p>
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
          <p className={styles.muted}>下载链接已过期，请重新创建导出任务。</p>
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
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const { toast } = useToast()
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
  const [clearEmail, setClearEmail] = useState('')
  const [clearCode, setClearCode] = useState('')
  const [clearConfirm, setClearConfirm] = useState('')
  const [clearError, setClearError] = useState<string | null>(null)
  const [clearSending, setClearSending] = useState(false)
  const [clearBusy, setClearBusy] = useState(false)
  const [clearJob, setClearJob] = useState<DataJob | null>(null)
  const [cooldown, setCooldown] = useState(0)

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
      if (finished.status === 'failed') {
        toast(finished.error_message ?? '导出失败', 'error')
      } else if (finished.status === 'succeeded') {
        toast('导出任务已完成')
      } else {
        toast('导出任务仍在处理中，请稍后在任务状态中查看', 'info')
      }
    } catch (err) {
      setExportError(errorMessage(err))
      toast(errorMessage(err), 'error')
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
      if (finished.status === 'failed') {
        toast(finished.error_message ?? '导入失败', 'error')
      } else if (finished.status === 'succeeded') {
        toast('导入任务已完成')
        void queryClient.invalidateQueries()
      } else {
        toast('导入任务仍在处理中，请稍后重试查询', 'info')
      }
    } catch (err) {
      setImportError(errorMessage(err))
      toast(errorMessage(err), 'error')
    } finally {
      setImportBusy(false)
    }
  }

  const sendClearCode = async () => {
    if (!clearEmail.trim() || clearSending || cooldown > 0) return
    setClearSending(true)
    setClearError(null)
    try {
      const response = await apiRequest<{ retry_after: number }>(
        '/v1/auth/email/send',
        { method: 'POST', body: JSON.stringify({ email: clearEmail.trim() }) },
        { auth: false, retryOnUnauthorized: false },
      )
      setCooldown(response.retry_after ?? 60)
      toast('如果邮箱与当前账号一致，验证码已发送')
    } catch (err) {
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
        setClearError(finished.error_message ?? '清空失败，请稍后重试')
        return
      }
      toast('业务数据已清空，账号与当前设置已保留')
      setClearOpen(false)
      setClearEmail('')
      setClearCode('')
      setClearConfirm('')
      void queryClient.invalidateQueries()
    } catch (err) {
      setClearError(errorMessage(err))
    } finally {
      setClearBusy(false)
    }
  }

  const currentTheme = normalizeThemePreference(settings?.theme)
  const memories = memoriesQuery.data?.items ?? []
  const retention = settings?.audit_retention_days ?? 180

  return (
    <ShellPlaceholder
      title="系统设置"
      description="管理外观、助手偏好、隐私保护与数据的导出、导入和清理"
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
          <p className={styles.navNote}>所有设置均保存到当前账号，不使用本地演示数据。</p>
        </aside>

        <div className={styles.stack}>
          {query.isLoading && (
            <div className={styles.loading} role="status" aria-busy="true">
              <span className={ui.spinner} aria-hidden="true" /> 正在加载设置…
            </div>
          )}
          {query.isError && (
            <div className={ui.formError} role="alert">
              <Icon name="alert" size={16} />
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
                            <Icon name="check" size={14} />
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
                  <JobFeedback job={exportJob} kind="export" />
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
                  <JobFeedback job={importJob} kind="import" />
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
            请输入当前账号邮箱获取 6
            位验证码，并在下方输入“清空”确认。删除范围：对话、项目、待办、定时任务与运行历史、成果、智能体、资源、知识库与文档分块、长期记忆、通知、用量记录、上传文件；保留：账号、当前设置（含默认模型）、模型服务配置与审计记录。
          </p>
          <label className={styles.fieldBlock} htmlFor="clear-email">
            <span className={styles.fieldLabel}>当前账号邮箱</span>
            <div className={styles.codeRow}>
              <input
                id="clear-email"
                type="email"
                className={styles.input}
                autoComplete="email"
                placeholder="name@example.com"
                value={clearEmail}
                disabled={clearBusy}
                onChange={(event) => setClearEmail(event.target.value)}
              />
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm)}
                disabled={clearSending || cooldown > 0 || !clearEmail.trim()}
                onClick={() => void sendClearCode()}
              >
                {clearSending ? '发送中…' : cooldown > 0 ? `${cooldown}s 后重发` : '发送验证码'}
              </button>
            </div>
          </label>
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
    </ShellPlaceholder>
  )
}
