import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { agentsApi, resourcesApi, type Agent } from '../../api/endpoints'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { Icon } from '../../components/ui/icon'
import { SkeletonList } from '../../components/ui/skeleton'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { errorMessage } from '../../lib/errors'
import { formatDateTime } from '../../lib/format'
import { ICON_SIZE } from '../../lib/icon_size'
import ui from '../../components/ui/ui.module.css'
import styles from './agents.module.css'

interface AgentPromptTemplateSectionProps {
  agent: Agent
}

/**
 * 提示词模板绑定与版本交互：选择器只列启用中的模板，绑定即锁定当时最新版本，
 * 模板后续改版不会自动跟随；已绑定时展示版本历史并提供显式升级动作。
 */
export function AgentPromptTemplateSection({ agent }: AgentPromptTemplateSectionProps) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [binding, setBinding] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null)
  const [upgradeOpen, setUpgradeOpen] = useState(false)

  const promptsQuery = useQuery({
    queryKey: ['resources', 'prompt', 'agent-bindings'],
    queryFn: async () => (await resourcesApi.list({ type: 'prompt', status: 'enabled' })).items,
  })
  const allPrompts = useMemo(() => promptsQuery.data ?? [], [promptsQuery.data])

  const promptId = agent.prompt_id
  const versionsQuery = useQuery({
    queryKey: ['resource-versions', promptId],
    queryFn: async () => (await resourcesApi.listVersions(promptId!)).items,
    enabled: Boolean(promptId),
  })
  const versionItems = useMemo(() => versionsQuery.data ?? [], [versionsQuery.data])

  const boundVersion = agent.prompt_version ?? null
  const latestVersion = agent.prompt_latest_version ?? null
  const boundPrompt = promptId ? (allPrompts.find((item) => item.id === promptId) ?? null) : null

  useEffect(() => {
    setSelectedVersion(null)
    setActionError(null)
  }, [promptId])

  const boundVersionInList =
    boundVersion !== null && versionItems.some((item) => item.version === boundVersion)
  const detailVersion =
    selectedVersion ?? (boundVersionInList ? boundVersion : (versionItems[0]?.version ?? null))

  const detailQuery = useQuery({
    queryKey: ['resource-version', promptId, detailVersion],
    queryFn: () => resourcesApi.getVersion(promptId!, detailVersion!),
    enabled: Boolean(promptId && detailVersion),
  })

  const canUpgrade =
    promptId !== null &&
    latestVersion !== null &&
    (boundVersion === null || latestVersion > boundVersion)

  const bindPrompt = async (nextId: string) => {
    if (binding) return
    setActionError(null)
    let payload: { prompt_id: string | null; prompt_version?: number | null }
    if (nextId === '') {
      payload = { prompt_id: null, prompt_version: null }
    } else {
      const prompt = allPrompts.find((item) => item.id === nextId)
      if (!prompt) {
        setActionError('所选提示词模板不存在或不可用，请刷新后重试')
        return
      }
      payload = { prompt_id: prompt.id, prompt_version: prompt.version }
    }
    setBinding(true)
    try {
      const updated = await agentsApi.update(agent.id, payload, agent.version)
      queryClient.setQueryData(['agent', agent.id], updated)
      void queryClient.invalidateQueries({ queryKey: ['agents'] })
      toast(nextId === '' ? '已取消提示词模板绑定' : '已绑定提示词模板并锁定当前版本', 'success')
    } catch (error) {
      setActionError(errorMessage(error, '提示词模板绑定失败，请稍后重试'))
    } finally {
      setBinding(false)
    }
  }

  const upgradePrompt = async () => {
    setActionError(null)
    const result = await agentsApi.upgradePrompt(agent.id)
    await queryClient.refetchQueries({ queryKey: ['agent', agent.id] })
    void queryClient.invalidateQueries({ queryKey: ['agents'] })
    toast(`已升级到 v${result.to}`, 'success')
  }

  const showBoundFallback = promptId !== null && !promptsQuery.isPending && !boundPrompt

  return (
    <div className={styles.section} data-testid="prompt-template-section">
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>提示词模板</h2>
        {promptId && (
          <span className={styles.sectionMeta}>
            {boundVersion !== null ? `已绑定 v${boundVersion}` : '已绑定（未记录版本）'}
          </span>
        )}
      </div>

      {promptsQuery.isError ? (
        <div className={styles.inlineError} role="alert">
          <span>提示词模板加载失败：{errorMessage(promptsQuery.error, '请稍后重试')}</span>
          <button
            type="button"
            className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
            onClick={() => void promptsQuery.refetch()}
          >
            重试
          </button>
        </div>
      ) : promptsQuery.isPending ? (
        <SkeletonList rows={2} label="正在加载提示词模板…" />
      ) : (
        <div className={ui.field}>
          <label className={ui.label} htmlFor="agent-prompt-template">
            提示词模板
          </label>
          <select
            id="agent-prompt-template"
            className={cn(ui.select, styles.select)}
            value={promptId ?? ''}
            disabled={binding}
            onChange={(event) => void bindPrompt(event.target.value)}
            aria-label="提示词模板"
            aria-busy={binding || undefined}
          >
            <option value="">不绑定模板</option>
            {allPrompts.map((prompt) => (
              <option key={prompt.id} value={prompt.id}>
                {prompt.name}（v{prompt.version}）
              </option>
            ))}
            {showBoundFallback && <option value={promptId}>已绑定的模板不可用或已停用</option>}
          </select>
          <p className={ui.hint}>
            绑定后锁定当时版本，模板后续修改不会自动影响智能体；需要时手动升级。
          </p>
          {allPrompts.length === 0 && (
            <div className={styles.emptyInline}>
              <p className={ui.hint}>暂无启用中的提示词模板。</p>
              <Link to="/resources" className={cn(ui.btn, ui.btnSm, ui.btnOutline)}>
                前往资源库
              </Link>
            </div>
          )}
        </div>
      )}

      {actionError && (
        <p className={cn(ui.error, styles.promptActionError)} role="alert">
          {actionError}
        </p>
      )}

      {promptId ? (
        <>
          <div className={styles.promptBindingBar}>
            <p className={styles.promptBindingStatus} data-testid="prompt-binding-status">
              <span>
                已绑定 {boundVersion !== null ? `v${boundVersion}` : '未记录版本'} ·{' '}
                {latestVersion !== null ? `模板现有 v${latestVersion}` : '模板当前不可用'}
              </span>
              {canUpgrade ? (
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnSm, ui.btnPrimary)}
                  onClick={() => setUpgradeOpen(true)}
                  disabled={binding}
                >
                  升级到 v{latestVersion}
                </button>
              ) : latestVersion !== null ? (
                <span className={cn(ui.badge, ui.badgeAccent)}>
                  <Icon name="check" size={ICON_SIZE.sm} />
                  已是最新版本
                </span>
              ) : null}
            </p>
            {boundPrompt?.description && (
              <p className={styles.promptTemplateDesc}>{boundPrompt.description}</p>
            )}
          </div>

          <div className={styles.promptVersionsBlock}>
            <div className={styles.promptVersionsHead}>
              <h3 className={styles.subTitle}>版本历史</h3>
              {!versionsQuery.isPending && !versionsQuery.isError && (
                <span className={styles.sectionMeta}>共 {versionItems.length} 个版本</span>
              )}
            </div>
            {versionsQuery.isPending ? (
              <SkeletonList rows={2} label="正在加载版本历史…" />
            ) : versionsQuery.isError ? (
              <div className={styles.inlineError} role="alert">
                <span>版本历史加载失败：{errorMessage(versionsQuery.error, '请稍后重试')}</span>
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                  onClick={() => void versionsQuery.refetch()}
                >
                  重试
                </button>
              </div>
            ) : versionItems.length === 0 ? (
              <p className={ui.hint}>暂无历史版本记录；该模板可能创建于版本历史启用之前。</p>
            ) : (
              <div className={styles.promptVersionLayout}>
                <ul className={styles.promptVersionList} aria-label="提示词模板版本列表">
                  {versionItems.map((item) => {
                    const active = detailVersion === item.version
                    const bound = item.version === boundVersion
                    return (
                      <li key={item.version}>
                        <button
                          type="button"
                          className={cn(
                            styles.promptVersionItem,
                            active && styles.promptVersionItemActive,
                          )}
                          aria-pressed={active}
                          onClick={() => setSelectedVersion(item.version)}
                        >
                          <span className={styles.promptVersionItemHead}>
                            <span className={styles.promptVersionNumber}>v{item.version}</span>
                            <span className={styles.promptVersionName}>{item.name}</span>
                            {item.is_current && (
                              <span className={cn(ui.badge, ui.badgeAccent)}>当前版本</span>
                            )}
                            {bound && <span className={cn(ui.badge, ui.badgeGray)}>已绑定</span>}
                            <span className={styles.promptVersionTime}>
                              {formatDateTime(item.created_at)}
                            </span>
                          </span>
                          <span className={styles.promptVersionPreview}>{item.preview}</span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
                <div className={styles.promptVersionDetail} aria-live="polite">
                  {detailQuery.isPending ? (
                    <SkeletonList rows={2} label="正在加载版本正文…" />
                  ) : detailQuery.isError ? (
                    <p className={ui.error} role="alert">
                      版本正文加载失败：{errorMessage(detailQuery.error, '请稍后重试')}
                    </p>
                  ) : detailQuery.data ? (
                    <>
                      <div className={styles.promptVersionDetailHead}>
                        <span className={styles.promptVersionNumber}>
                          v{detailQuery.data.version}
                        </span>
                        <span className={styles.promptVersionName}>{detailQuery.data.name}</span>
                        {detailQuery.data.is_current && (
                          <span className={cn(ui.badge, ui.badgeAccent)}>当前版本</span>
                        )}
                      </div>
                      <p className={styles.promptVersionMeta}>
                        创建于 {formatDateTime(detailQuery.data.created_at)} · 只读
                      </p>
                      {detailQuery.data.description && (
                        <p className={ui.hint}>{detailQuery.data.description}</p>
                      )}
                      <p
                        className={styles.promptVersionContent}
                        data-testid="prompt-version-detail-content"
                      >
                        {detailQuery.data.content}
                      </p>
                    </>
                  ) : null}
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        <p className={ui.hint}>
          未绑定提示词模板时，智能体使用上方系统提示词；可在资源库创建并启用提示词模板后绑定。
        </p>
      )}

      <ConfirmDialog
        open={upgradeOpen}
        title="升级提示词模板"
        confirmLabel={latestVersion !== null ? `升级到 v${latestVersion}` : '升级'}
        onClose={() => setUpgradeOpen(false)}
        onConfirm={upgradePrompt}
      >
        <p>
          将提示词模板绑定从 v{boundVersion ?? '—'} 升级到 v{latestVersion ?? '—'}？
          升级仅影响当前智能体，之后的对话与试运行会使用新版本正文。
        </p>
      </ConfirmDialog>
    </div>
  )
}
