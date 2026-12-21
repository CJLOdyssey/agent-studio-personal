import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth_context'
import { settingsApi } from '../api/endpoints'
import type { Settings } from '../api/endpoints'
import { ShellPlaceholder } from '../components/layout/app_shell'
import { useToast } from '../components/ui/toast'
import { Icon } from '../components/ui/icon'
import { errorMessage } from '../lib/errors'
import { applyTheme, normalizeThemePreference, type ThemePreference } from '../lib/theme'
import { cn } from '../lib/cn'
import ui from '../components/ui/ui.module.css'
import styles from './settings_page.module.css'

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; description: string }> = [
  { value: 'light', label: '浅色', description: '始终使用明亮界面' },
  { value: 'dark', label: '深色', description: '始终使用深色界面' },
  { value: 'system', label: '跟随系统', description: '随设备外观自动切换' },
]

export function SettingsPage() {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [error, setError] = useState<string | null>(null)

  const query = useQuery({
    queryKey: ['settings', user?.id],
    queryFn: settingsApi.get,
    enabled: Boolean(user),
  })

  useEffect(() => {
    if (query.data?.theme) applyTheme(query.data.theme)
  }, [query.data?.theme])

  const mutation = useMutation({
    mutationFn: (theme: ThemePreference) => settingsApi.patch({ theme }, query.data?.version),
    onMutate: () => {
      setError(null)
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(['settings', user?.id], updated)
      applyTheme(updated.theme ?? 'system')
      setError(null)
      toast('外观设置已保存')
    },
    onError: (err) => {
      const message = errorMessage(err)
      setError(message)
      toast(message, 'error')
    },
  })

  const currentTheme = normalizeThemePreference(query.data?.theme)

  const chooseTheme = (theme: ThemePreference) => {
    if (theme === currentTheme || mutation.isPending) return
    mutation.mutate(theme)
  }

  return (
    <ShellPlaceholder title="系统设置" description="管理外观、助手偏好、隐私与账号">
      <section className={styles.card} aria-labelledby="settings-theme-title">
        <div className={styles.cardHead}>
          <div>
            <h2 id="settings-theme-title" className={styles.cardTitle}>
              外观
            </h2>
            <p className={styles.cardDesc}>主题选择会同步保存到账号设置，并在下次登录时恢复</p>
          </div>
          {mutation.isPending && (
            <span className={styles.saving} role="status">
              <span className={ui.spinner} aria-hidden="true" /> 保存中…
            </span>
          )}
        </div>

        {query.isLoading ? (
          <div className={styles.loading} role="status" aria-busy="true">
            <span className={ui.spinner} aria-hidden="true" /> 正在加载设置…
          </div>
        ) : query.isError ? (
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
        ) : (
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
                  disabled={mutation.isPending}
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
        )}

        {error && (
          <p className={ui.formError} role="alert" style={{ marginTop: 'var(--as-space-5)' }}>
            {error}
          </p>
        )}
        {mutation.isSuccess && query.data && (
          <p className={styles.savedHint} role="status">
            当前已保存版本：v{query.data.version ?? 1}
          </p>
        )}
      </section>
      <SettingsStubSections settings={query.data} />
    </ShellPlaceholder>
  )
}

function SettingsStubSections({ settings }: { settings: Settings | undefined }) {
  return (
    <section className={styles.stubGrid} aria-label="更多设置">
      <div className={styles.stubCard}>
        <h2 className={styles.cardTitle}>助手与隐私</h2>
        <p className={styles.cardDesc}>
          默认对话模型、全局指令与发送前隐私保护已由后端持久化；完整设置界面将在后续里程碑接入。
        </p>
        <p className={styles.stubMeta}>
          发送前隐私保护：
          <strong>{settings?.sensitive_filter_enabled === false ? '已关闭' : '已开启'}</strong>
        </p>
      </div>
      <div className={styles.stubCard}>
        <h2 className={styles.cardTitle}>预算与账号</h2>
        <p className={styles.cardDesc}>
          月度预算可在模型服务页预算卡中查看与调整；注销、导出与审计记录将在后续里程碑接入。
        </p>
        <p className={styles.stubMeta}>
          当前月度预算：
          <strong>
            {settings?.monthly_token_budget
              ? `${settings.monthly_token_budget} Token`
              : '未设置（不限制）'}
          </strong>
        </p>
      </div>
    </section>
  )
}
