import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { agentsApi, kbApi, modelsApi, resourcesApi, type AgentWarning } from '../../api/endpoints'
import { ShellPlaceholder } from '../../components/layout/app_shell'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { Icon } from '../../components/ui/icon'
import { useToast } from '../../components/ui/toast'
import { cn } from '../../lib/cn'
import { errorMessage } from '../../lib/errors'
import { formatDateTime } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import { AgentPromptTemplateSection } from './agent_prompt_template_section'
import { AgentTrialPanel } from './agent_trial_panel'
import styles from './agents.module.css'
import {
  AGENT_DESCRIPTION_MAX_CHARS,
  AGENT_HISTORY_MAX,
  AGENT_HISTORY_MIN,
  AGENT_KB_MAX,
  AGENT_MCP_MAX,
  AGENT_NAME_MAX_CHARS,
  AGENT_SKILL_MAX,
  AGENT_SYSTEM_PROMPT_MAX_CHARS,
  AGENT_TOOL_MAX,
  agentFieldError,
  agentIsConflict,
  buildAgentUpdatePayload,
  draftFromAgent,
  maxTokensHint,
  parseHistoryTurnsInput,
  pruneParamsForModel,
  readAgentCapabilities,
  validateAgentDescriptionLocal,
  validateAgentNameLocal,
  validateAgentSystemPromptLocal,
  type AgentDraft,
} from './agents_utils'
import { ICON_SIZE } from '../../lib/icon_size'
import { SkeletonList } from '../../components/ui/skeleton'

const AUTOSAVE_DELAY_MS = 420

export function AgentDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { toast } = useToast()
  const queryClient = useQueryClient()

  const [draft, setDraft] = useState<AgentDraft | null>(null)
  const [initializedId, setInitializedId] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [composing, setComposing] = useState(false)
  const [warnings, setWarnings] = useState<AgentWarning[]>([])
  const [saveError, setSaveError] = useState<string | null>(null)
  const [serverFieldErrors, setServerFieldErrors] = useState<{
    name?: string
    description?: string
    system_prompt?: string
  }>({})
  const [conflict, setConflict] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)

  const savingRef = useRef(false)
  const revisionRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const agentQuery = useQuery({
    queryKey: ['agent', id],
    queryFn: () => agentsApi.get(id!),
    enabled: Boolean(id),
  })
  const modelsQuery = useQuery({
    queryKey: ['models'],
    queryFn: async () => (await modelsApi.listModels()).items,
  })
  const kbsQuery = useQuery({
    queryKey: ['knowledge-bases', 'agent-bindings'],
    queryFn: async () => (await kbApi.list({ limit: 100 })).items,
    enabled: Boolean(id),
  })
  const skillsQuery = useQuery({
    queryKey: ['resources', 'skill', 'agent-bindings'],
    queryFn: async () => (await resourcesApi.list({ type: 'skill' })).items,
    enabled: Boolean(id),
  })
  const toolsQuery = useQuery({
    queryKey: ['resources', 'tool', 'agent-bindings'],
    queryFn: async () => (await resourcesApi.list({ type: 'tool' })).items,
    enabled: Boolean(id),
  })
  const mcpsQuery = useQuery({
    queryKey: ['resources', 'mcp', 'agent-bindings'],
    queryFn: async () => (await resourcesApi.list({ type: 'mcp' })).items,
    enabled: Boolean(id),
  })

  const agent = agentQuery.data
  const chatModels = useMemo(
    () => (modelsQuery.data ?? []).filter((model) => model.type === 'chat'),
    [modelsQuery.data],
  )
  const allKbs = useMemo(() => kbsQuery.data ?? [], [kbsQuery.data])
  const allSkills = useMemo(() => skillsQuery.data ?? [], [skillsQuery.data])
  const allTools = useMemo(() => toolsQuery.data ?? [], [toolsQuery.data])
  const allMcps = useMemo(() => mcpsQuery.data ?? [], [mcpsQuery.data])
  const selectedModel = useMemo(
    () =>
      draft?.model_id ? (chatModels.find((model) => model.id === draft.model_id) ?? null) : null,
    [chatModels, draft?.model_id],
  )
  const selectedCapabilities = useMemo(
    () => (selectedModel ? readAgentCapabilities(selectedModel) : null),
    [selectedModel],
  )

  useEffect(() => {
    if (!agent) return
    if (initializedId === agent.id) return
    setDraft(draftFromAgent(agent))
    setInitializedId(agent.id)
    setDirty(false)
    setWarnings([])
    setSaveError(null)
    setServerFieldErrors({})
    setConflict(false)
  }, [agent, initializedId])

  const nameError = draft ? validateAgentNameLocal(draft.name) : null
  const descriptionError = draft ? validateAgentDescriptionLocal(draft.description) : null
  const systemPromptError = draft ? validateAgentSystemPromptLocal(draft.system_prompt) : null
  const historyParsed = draft
    ? parseHistoryTurnsInput(draft.history_turns)
    : { value: null, error: null }
  const maxTokensRaw = draft?.params.max_tokens.trim() ?? ''
  const maxTokensHardError =
    maxTokensRaw !== '' &&
    (!/^\d+$/.test(maxTokensRaw) || Number(maxTokensRaw) < 1 || Number(maxTokensRaw) > 200000)
      ? '回复上限需为 1–200000 的整数'
      : null
  const maxTokensCapHint = maxTokensRaw ? maxTokensHint(selectedCapabilities, maxTokensRaw) : null
  const hasLocalError = Boolean(
    nameError || descriptionError || systemPromptError || historyParsed.error || maxTokensHardError,
  )
  const displayedNameError = nameError ?? serverFieldErrors.name ?? null
  const displayedDescriptionError = descriptionError ?? serverFieldErrors.description ?? null
  const displayedSystemPromptError = systemPromptError ?? serverFieldErrors.system_prompt ?? null

  const persist = async (sourceDraft: AgentDraft) => {
    if (!id || savingRef.current) return
    const baseVersion = agentQuery.data?.version
    const payload = buildAgentUpdatePayload(sourceDraft, selectedCapabilities)
    const revisionAtStart = revisionRef.current
    savingRef.current = true
    setSaving(true)
    try {
      const updated = await agentsApi.update(id, payload, baseVersion)
      if (!mountedRef.current) return
      queryClient.setQueryData(['agent', id], updated)
      void queryClient.invalidateQueries({ queryKey: ['agents'] })
      setWarnings(updated.warnings ?? [])
      setSaveError(null)
      setServerFieldErrors({})
      setConflict(false)
      if (revisionRef.current === revisionAtStart) {
        setDraft(draftFromAgent(updated))
        setDirty(false)
      } else {
        setDirty(true)
      }
    } catch (error) {
      if (!mountedRef.current) return
      if (agentIsConflict(error)) {
        setConflict(true)
        setSaveError(null)
        return
      }
      const nameFieldError = agentFieldError(error, 'name')
      const descriptionFieldError = agentFieldError(error, 'description')
      const promptFieldError = agentFieldError(error, 'system_prompt')
      setServerFieldErrors({
        ...(nameFieldError ? { name: nameFieldError } : {}),
        ...(descriptionFieldError ? { description: descriptionFieldError } : {}),
        ...(promptFieldError ? { system_prompt: promptFieldError } : {}),
      })
      setSaveError(
        nameFieldError || descriptionFieldError || promptFieldError
          ? null
          : errorMessage(error, '保存失败，请稍后重试'),
      )
    } finally {
      savingRef.current = false
      if (mountedRef.current) setSaving(false)
    }
  }

  useEffect(() => {
    if (!draft || !agent) return
    if (!dirty || saving || conflict || composing) return
    if (
      saveError ||
      hasLocalError ||
      displayedNameError ||
      displayedDescriptionError ||
      displayedSystemPromptError
    ) {
      return
    }
    const timer = window.setTimeout(() => {
      void persist(draft)
    }, AUTOSAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    draft,
    dirty,
    saving,
    conflict,
    composing,
    saveError,
    hasLocalError,
    displayedNameError,
    displayedDescriptionError,
    displayedSystemPromptError,
    agent,
  ])

  const edit = (updater: (previous: AgentDraft) => AgentDraft) => {
    revisionRef.current += 1
    setDraft((previous) => (previous ? updater(previous) : previous))
    setDirty(true)
    setWarnings([])
    setSaveError(null)
    setServerFieldErrors({})
  }

  const reloadFromServer = async () => {
    const result = await agentQuery.refetch()
    if (result.data) {
      revisionRef.current += 1
      setDraft(draftFromAgent(result.data))
      setDirty(false)
      setWarnings([])
      setSaveError(null)
      setServerFieldErrors({})
      setConflict(false)
      toast('已加载最新配置', 'success')
    }
  }

  if (!id || agentQuery.isError) {
    return (
      <ShellPlaceholder title="智能体详情" description="配置角色、模型、参数与知识库绑定">
        <div className={styles.page}>
          <div className={styles.bannerError} role="alert">
            <span className={styles.bannerBody}>
              {errorMessage(agentQuery.error, '智能体不存在或已被删除，请返回列表查看')}
            </span>
            <Link to="/agents" className={cn(ui.btn, ui.btnSm, ui.btnOutline)}>
              返回我的智能体
            </Link>
          </div>
        </div>
      </ShellPlaceholder>
    )
  }

  if (agentQuery.isPending || !draft || !agent) {
    return (
      <ShellPlaceholder title="智能体详情" description="配置角色、模型、参数与知识库绑定">
        <div className={styles.page}>
          <SkeletonList rows={4} variant="detail" label="正在加载智能体…" />
        </div>
      </ShellPlaceholder>
    )
  }

  const saveStateLabel = conflict
    ? '版本冲突'
    : saveError || displayedNameError || displayedDescriptionError || displayedSystemPromptError
      ? '保存失败'
      : saving
        ? '保存中…'
        : hasLocalError
          ? '请修正错误'
          : dirty
            ? '待保存'
            : '已保存'
  const saveStateTone =
    conflict || saveError || displayedNameError
      ? styles.saveStateError
      : saving || dirty || hasLocalError
        ? styles.saveStatePending
        : styles.saveStateSaved
  const kbNameById = new Map(allKbs.map((kb) => [kb.id, kb.name]))
  const supportsTemperatureActive =
    selectedCapabilities?.supports_temperature === true &&
    !(
      selectedCapabilities.temperature_requires_reasoning_off &&
      draft.params.thinking_level !== null
    )
  const canManualSave = dirty && !saving && !conflict && !composing && !hasLocalError

  const handleManualSave = () => {
    if (!canManualSave) return
    setSaveError(null)
    setServerFieldErrors({})
    void persist(draft)
  }

  return (
    <ShellPlaceholder
      title={agent.name}
      description={`配置角色、模型、参数与知识库绑定 · 最近更新 ${formatDateTime(agent.updated_at)}`}
      actions={
        <div className={styles.headerActions}>
          <Link to="/agents" className={cn(ui.btn, ui.btnGhost, ui.btnSm)}>
            <Icon name="arrow-left" size={ICON_SIZE.md} />
            返回列表
          </Link>
          <button
            type="button"
            className={cn(styles.saveStateButton, saveStateTone)}
            onClick={handleManualSave}
            disabled={!canManualSave}
            title={dirty ? '点击立即保存' : '配置已同步'}
          >
            {saving && <span className={ui.spinner} aria-hidden="true" />}
            {saveStateLabel}
          </button>
        </div>
      }
    >
      <div className={styles.detailPage}>
        {conflict && (
          <div className={styles.bannerWarn} role="alert">
            <span className={styles.bannerBody}>
              <strong className={styles.bannerTitle}>配置已在其他页面更新</strong>
              当前修改尚未保存。请加载最新配置后再编辑，避免覆盖其他改动。
            </span>
            <button
              type="button"
              className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
              onClick={() => void reloadFromServer()}
            >
              加载最新配置
            </button>
          </div>
        )}
        {saveError && (
          <div className={styles.bannerError} role="alert">
            <span className={styles.bannerBody}>保存失败：{saveError}</span>
            <button
              type="button"
              className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
              onClick={() => {
                setSaveError(null)
                void persist(draft)
              }}
            >
              重试
            </button>
          </div>
        )}
        {warnings.length > 0 && (
          <div className={styles.bannerInfo} role="status" aria-live="polite">
            <div className={styles.bannerBody}>
              <strong className={styles.bannerTitle}>模型参数已按当前模型能力调整</strong>
              <ul className={styles.warningList}>
                {warnings.map((warning) => (
                  <li key={`${warning.field}-${warning.code}`}>{warning.message}</li>
                ))}
              </ul>
            </div>
            <button
              type="button"
              className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
              aria-label="关闭参数提示"
              onClick={() => setWarnings([])}
            >
              <Icon name="x" size={ICON_SIZE.md} />
            </button>
          </div>
        )}

        <div className={styles.detailLayout}>
          <section className={styles.configPanel} aria-label="智能体配置">
            <div className={styles.section}>
              <div className={styles.sectionHead}>
                <h2 className={styles.sectionTitle}>基本信息</h2>
              </div>
              <div className={ui.field}>
                <div className={styles.labelRow}>
                  <label className={ui.label} htmlFor="agent-name">
                    智能体名称 <span className={ui.required}>必填</span>
                  </label>
                  <span className={styles.counter} aria-hidden="true">
                    {Array.from(draft.name.trim()).length}/{AGENT_NAME_MAX_CHARS}
                  </span>
                </div>
                <input
                  id="agent-name"
                  className={cn(ui.input, displayedNameError && ui.inputError)}
                  value={draft.name}
                  onChange={(event) =>
                    edit((previous) => ({ ...previous, name: event.target.value }))
                  }
                  onCompositionStart={() => setComposing(true)}
                  onCompositionEnd={() => setComposing(false)}
                  placeholder="智能体名称"
                  autoComplete="off"
                  aria-label="智能体名称"
                  aria-invalid={displayedNameError ? true : undefined}
                  aria-describedby={displayedNameError ? 'agent-name-error' : undefined}
                />
                {displayedNameError && (
                  <p id="agent-name-error" className={ui.error} role="alert">
                    {displayedNameError}
                  </p>
                )}
              </div>
              <div className={ui.field}>
                <div className={styles.labelRow}>
                  <label className={ui.label} htmlFor="agent-description">
                    说明
                  </label>
                  <span className={styles.counter} aria-hidden="true">
                    {Array.from(draft.description.trim()).length}/{AGENT_DESCRIPTION_MAX_CHARS}
                  </span>
                </div>
                <textarea
                  id="agent-description"
                  className={cn(
                    ui.textarea,
                    styles.shortTextarea,
                    displayedDescriptionError && ui.inputError,
                  )}
                  value={draft.description}
                  onChange={(event) =>
                    edit((previous) => ({ ...previous, description: event.target.value }))
                  }
                  onCompositionStart={() => setComposing(true)}
                  onCompositionEnd={() => setComposing(false)}
                  placeholder="选填，说明这个智能体负责什么"
                  aria-label="智能体说明"
                  aria-invalid={displayedDescriptionError ? true : undefined}
                  aria-describedby={
                    displayedDescriptionError ? 'agent-description-error' : undefined
                  }
                />
                {displayedDescriptionError && (
                  <p id="agent-description-error" className={ui.error} role="alert">
                    {displayedDescriptionError}
                  </p>
                )}
              </div>
            </div>

            <div className={styles.section}>
              <div className={styles.sectionHead}>
                <h2 className={styles.sectionTitle}>对话配置</h2>
              </div>
              <div className={ui.field}>
                <div className={styles.labelRow}>
                  <label className={ui.label} htmlFor="agent-system-prompt">
                    系统提示词
                  </label>
                  <span className={styles.counter} aria-hidden="true">
                    {Array.from(draft.system_prompt).length}/{AGENT_SYSTEM_PROMPT_MAX_CHARS}
                  </span>
                </div>
                <textarea
                  id="agent-system-prompt"
                  className={cn(
                    ui.textarea,
                    styles.promptTextarea,
                    displayedSystemPromptError && ui.inputError,
                  )}
                  value={draft.system_prompt}
                  onChange={(event) =>
                    edit((previous) => ({ ...previous, system_prompt: event.target.value }))
                  }
                  onCompositionStart={() => setComposing(true)}
                  onCompositionEnd={() => setComposing(false)}
                  placeholder="说明智能体的角色、任务边界与回答要求…"
                  aria-label="系统提示词"
                  aria-invalid={displayedSystemPromptError ? true : undefined}
                  aria-describedby={
                    displayedSystemPromptError
                      ? 'agent-system-prompt-error'
                      : 'agent-system-prompt-hint'
                  }
                />
                {displayedSystemPromptError ? (
                  <p id="agent-system-prompt-error" className={ui.error} role="alert">
                    {displayedSystemPromptError}
                  </p>
                ) : (
                  <p id="agent-system-prompt-hint" className={ui.hint}>
                    提示词会随对话一起发送给模型；留空时仅使用全局指令。
                  </p>
                )}
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="agent-model">
                  对话模型
                </label>
                <select
                  id="agent-model"
                  className={cn(ui.select, styles.select)}
                  value={draft.model_id ?? ''}
                  onChange={(event) => {
                    const value = event.target.value
                    const nextModelId = value || null
                    const nextModel = chatModels.find((model) => model.id === nextModelId) ?? null
                    const nextCapabilities = nextModel ? readAgentCapabilities(nextModel) : null
                    edit((previous) => ({
                      ...previous,
                      model_id: nextModelId,
                      params: pruneParamsForModel(previous.params, nextCapabilities),
                    }))
                  }}
                  aria-label="对话模型"
                >
                  <option value="">跟随默认模型</option>
                  {chatModels.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.status === 'enabled' ? model.name : `${model.name}（不可用）`}
                    </option>
                  ))}
                  {draft.model_id && !selectedModel && (
                    <option value={draft.model_id}>模型不可用</option>
                  )}
                </select>
                <p className={ui.hint}>
                  {draft.model_id
                    ? selectedModel
                      ? selectedModel.status === 'enabled'
                        ? `已绑定模型：${selectedModel.name}`
                        : '当前绑定的模型不可用，请启用模型或更换其他模型'
                      : '当前绑定的模型不存在或不可用，请重新选择'
                    : '未指定模型时跟随系统设置中的默认对话模型'}
                </p>
                {modelsQuery.isError && (
                  <p className={ui.error} role="alert">
                    模型列表加载失败：{errorMessage(modelsQuery.error, '请稍后重试')}
                  </p>
                )}
              </div>

              <div className={styles.paramBlock}>
                <div className={styles.paramHead}>
                  <h3 className={styles.subTitle}>模型参数</h3>
                  {selectedCapabilities && !selectedCapabilities.supports_temperature && (
                    <span className={cn(ui.badge, ui.badgeGray)}>当前模型不支持温度</span>
                  )}
                </div>
                {!draft.model_id ? (
                  <p className={ui.hint}>
                    跟随默认模型时使用默认模型能力；选择具体模型后可设置思考强度、温度、回复上限与上下文长度。
                  </p>
                ) : !selectedModel ? (
                  <p className={ui.hint}>模型不可用时保留已有参数，请先选择可用模型后再调整。</p>
                ) : (
                  <>
                    {selectedCapabilities?.supports_reasoning &&
                      selectedCapabilities.reasoning_levels.length > 0 && (
                        <div className={ui.field}>
                          <label className={ui.label} htmlFor="agent-thinking-level">
                            思考强度
                          </label>
                          <select
                            id="agent-thinking-level"
                            className={ui.select}
                            value={draft.params.thinking_level ?? ''}
                            onChange={(event) => {
                              const value = event.target.value || null
                              edit((previous) => ({
                                ...previous,
                                params: pruneParamsForModel(
                                  { ...previous.params, thinking_level: value },
                                  selectedCapabilities,
                                ),
                              }))
                            }}
                            aria-label="思考强度"
                          >
                            <option value="">默认</option>
                            {selectedCapabilities.reasoning_levels.map((level) => (
                              <option key={level.value} value={level.value}>
                                {level.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    <div className={styles.paramGrid}>
                      {supportsTemperatureActive && (
                        <div className={ui.field}>
                          <label className={ui.label} htmlFor="agent-temperature">
                            温度
                          </label>
                          <input
                            id="agent-temperature"
                            type="number"
                            className={ui.input}
                            value={draft.params.temperature}
                            min={selectedCapabilities?.temperature_min}
                            max={selectedCapabilities?.temperature_max}
                            step={selectedCapabilities?.temperature_step ?? 0.1}
                            onChange={(event) =>
                              edit((previous) => ({
                                ...previous,
                                params: { ...previous.params, temperature: event.target.value },
                              }))
                            }
                            placeholder="默认"
                            aria-label="温度"
                            aria-describedby="agent-temperature-hint"
                          />
                          <p id="agent-temperature-hint" className={ui.hint}>
                            范围 {selectedCapabilities?.temperature_min}–
                            {selectedCapabilities?.temperature_max}，步长{' '}
                            {selectedCapabilities?.temperature_step}；超出范围保存时自动裁剪并提示。
                          </p>
                        </div>
                      )}
                      {selectedCapabilities &&
                        selectedCapabilities.supports_temperature &&
                        selectedCapabilities.temperature_requires_reasoning_off &&
                        draft.params.thinking_level !== null && (
                          <div className={ui.field}>
                            <span className={ui.label}>温度</span>
                            <p className={ui.hint}>当前模型在所选思考强度下不生效温度参数。</p>
                          </div>
                        )}
                      <div className={ui.field}>
                        <label className={ui.label} htmlFor="agent-max-tokens">
                          回复上限（max_tokens）
                        </label>
                        <input
                          id="agent-max-tokens"
                          type="number"
                          className={cn(ui.input, maxTokensHardError && ui.inputError)}
                          value={draft.params.max_tokens}
                          min={1}
                          max={selectedCapabilities?.max_output_tokens ?? 200000}
                          step={1}
                          onChange={(event) =>
                            edit((previous) => ({
                              ...previous,
                              params: { ...previous.params, max_tokens: event.target.value },
                            }))
                          }
                          placeholder="默认"
                          aria-label="回复上限"
                          aria-invalid={maxTokensHardError ? true : undefined}
                          aria-describedby="agent-max-tokens-hint"
                        />
                        {maxTokensHardError ? (
                          <p id="agent-max-tokens-hint" className={ui.error} role="alert">
                            {maxTokensHardError}
                          </p>
                        ) : maxTokensCapHint ? (
                          <p id="agent-max-tokens-hint" className={styles.paramWarn} role="status">
                            {maxTokensCapHint}
                          </p>
                        ) : (
                          <p id="agent-max-tokens-hint" className={ui.hint}>
                            {selectedCapabilities?.max_output_tokens
                              ? `模型最大输出 ${selectedCapabilities.max_output_tokens} tokens，超出将在保存时裁剪并提示。`
                              : '正整数，留空使用模型默认值。'}
                          </p>
                        )}
                      </div>
                      {selectedCapabilities && selectedCapabilities.context_tiers.length > 0 && (
                        <div className={ui.field}>
                          <label className={ui.label} htmlFor="agent-context-tier">
                            上下文长度
                          </label>
                          <select
                            id="agent-context-tier"
                            className={ui.select}
                            value={draft.params.context_tier ?? ''}
                            onChange={(event) => {
                              const value = event.target.value || null
                              edit((previous) => ({
                                ...previous,
                                params: { ...previous.params, context_tier: value },
                              }))
                            }}
                            aria-label="上下文长度"
                          >
                            <option value="">默认</option>
                            {selectedCapabilities.context_tiers.map((tier) => (
                              <option key={tier.value} value={tier.value}>
                                {tier.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

              <div className={ui.field}>
                <label className={ui.label} htmlFor="agent-history-turns">
                  记忆轮数
                </label>
                <input
                  id="agent-history-turns"
                  type="number"
                  className={cn(ui.input, historyParsed.error && ui.inputError)}
                  value={draft.history_turns}
                  min={AGENT_HISTORY_MIN}
                  max={AGENT_HISTORY_MAX}
                  step={1}
                  onChange={(event) =>
                    edit((previous) => ({ ...previous, history_turns: event.target.value }))
                  }
                  aria-label="记忆轮数"
                  aria-invalid={historyParsed.error ? true : undefined}
                  aria-describedby="agent-history-turns-hint"
                />
                {historyParsed.error ? (
                  <p id="agent-history-turns-hint" className={ui.error} role="alert">
                    {historyParsed.error}
                  </p>
                ) : (
                  <p id="agent-history-turns-hint" className={ui.hint}>
                    带入最近 N 轮历史对话，{AGENT_HISTORY_MIN} 表示不携带，最多 {AGENT_HISTORY_MAX}{' '}
                    轮。
                  </p>
                )}
              </div>
            </div>

            <AgentPromptTemplateSection agent={agent} />

            <div className={styles.section}>
              <div className={styles.sectionHead}>
                <h2 className={styles.sectionTitle}>知识库绑定</h2>
                <span className={styles.sectionMeta}>
                  已选 {draft.kb_ids.length}/{AGENT_KB_MAX}
                </span>
              </div>
              {kbsQuery.isError ? (
                <div className={styles.inlineError} role="alert">
                  <span>知识库加载失败：{errorMessage(kbsQuery.error, '请稍后重试')}</span>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                    onClick={() => void kbsQuery.refetch()}
                  >
                    重试
                  </button>
                </div>
              ) : kbsQuery.isPending ? (
                <SkeletonList rows={3} label="正在加载知识库…" />
              ) : allKbs.length === 0 ? (
                <div className={styles.emptyInline}>
                  <p className={ui.hint}>暂无可绑定的知识库。</p>
                  <Link to="/knowledge" className={cn(ui.btn, ui.btnSm, ui.btnOutline)}>
                    前往知识库
                  </Link>
                </div>
              ) : (
                <>
                  {draft.kb_ids.length > 0 && (
                    <div className={styles.selectedKbs} aria-label="已选知识库">
                      {draft.kb_ids.map((kbId) => (
                        <span key={kbId} className={styles.selectedKbChip}>
                          {kbNameById.get(kbId) ?? '未知知识库'}
                          <button
                            type="button"
                            aria-label={`移除知识库 ${kbNameById.get(kbId) ?? kbId}`}
                            onClick={() =>
                              edit((previous) => ({
                                ...previous,
                                kb_ids: previous.kb_ids.filter((item) => item !== kbId),
                              }))
                            }
                          >
                            <Icon name="x" size={ICON_SIZE.sm} />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className={styles.kbList}>
                    {allKbs.map((kb) => {
                      const checked = draft.kb_ids.includes(kb.id)
                      const atLimit = draft.kb_ids.length >= AGENT_KB_MAX && !checked
                      return (
                        <label
                          key={kb.id}
                          className={cn(
                            styles.kbOption,
                            checked && styles.kbOptionChecked,
                            atLimit && styles.kbOptionDisabled,
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={atLimit}
                            onChange={(event) =>
                              edit((previous) => ({
                                ...previous,
                                kb_ids: event.target.checked
                                  ? [...new Set([...previous.kb_ids, kb.id])]
                                  : previous.kb_ids.filter((item) => item !== kb.id),
                              }))
                            }
                          />
                          <span className={styles.kbOptionMain}>
                            <span className={styles.kbOptionName}>{kb.name}</span>
                            {kb.description && (
                              <span className={styles.kbOptionDesc}>{kb.description}</span>
                            )}
                          </span>
                          {kb.status === 'reindexing' && (
                            <span className={cn(ui.badge, ui.badgeAmber)}>重建中</span>
                          )}
                        </label>
                      )
                    })}
                  </div>
                  <p className={ui.hint}>
                    最多绑定 {AGENT_KB_MAX} 个知识库；知识库被删除时会自动从智能体中移除绑定。
                  </p>
                </>
              )}
            </div>

            <div className={styles.section} data-testid="skill-binding-section">
              <div className={styles.sectionHead}>
                <h2 className={styles.sectionTitle}>技能绑定</h2>
              </div>
              {skillsQuery.isPending ? (
                <SkeletonList rows={3} label="正在加载技能…" />
              ) : skillsQuery.isError ? (
                <p className={ui.error} role="alert">
                  技能加载失败：{errorMessage(skillsQuery.error, '请稍后重试')}
                </p>
              ) : allSkills.length === 0 ? (
                <p className={ui.hint}>暂无可绑定的技能，可在资源库创建并启用技能后返回绑定。</p>
              ) : (
                <div className={styles.kbList}>
                  {allSkills.map((skill) => {
                    const checked = draft.skill_ids.includes(skill.id)
                    const available = skill.status === 'enabled'
                    const atLimit = draft.skill_ids.length >= AGENT_SKILL_MAX && !checked
                    const disabled = (!available && !checked) || atLimit
                    return (
                      <label
                        key={skill.id}
                        className={cn(
                          styles.kbOption,
                          checked && styles.kbOptionChecked,
                          disabled && styles.kbOptionDisabled,
                        )}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled}
                          aria-label={`绑定技能 ${skill.name}`}
                          onChange={(event) =>
                            edit((previous) => ({
                              ...previous,
                              skill_ids: event.target.checked
                                ? [...new Set([...previous.skill_ids, skill.id])]
                                : previous.skill_ids.filter((item) => item !== skill.id),
                            }))
                          }
                        />
                        <span className={styles.kbOptionMain}>
                          <span className={styles.kbOptionName}>{skill.name}</span>
                          <span className={styles.kbOptionDesc}>
                            {available ? skill.description || '已启用技能' : '已停用，不可绑定'}
                          </span>
                        </span>
                        {checked && <span className={cn(ui.badge, ui.badgeBlue)}>已绑定</span>}
                      </label>
                    )
                  })}
                </div>
              )}
              <p className={ui.hint}>
                最多绑定 {AGENT_SKILL_MAX} 个技能，技能内容会作为上下文随请求发送。
              </p>
            </div>

            <div className={styles.section} data-testid="tool-binding-section">
              <div className={styles.sectionHead}>
                <h2 className={styles.sectionTitle}>工具与 MCP 绑定</h2>
              </div>
              {!selectedCapabilities?.supports_tools &&
                (draft.tool_ids.length > 0 || draft.mcp_ids.length > 0) && (
                  <p className={ui.error} role="alert">
                    当前选择的模型未声明支持工具调用，请更换支持工具调用的模型或移除已绑定的工具与
                    MCP。
                  </p>
                )}
              {toolsQuery.isPending || mcpsQuery.isPending ? (
                <SkeletonList rows={3} label="正在加载工具与 MCP 服务…" />
              ) : toolsQuery.isError || mcpsQuery.isError ? (
                <p className={ui.error} role="alert">
                  工具/MCP 加载失败：
                  {errorMessage(toolsQuery.error ?? mcpsQuery.error, '请稍后重试')}
                </p>
              ) : (
                <>
                  <div className={ui.field}>
                    <span className={ui.label}>工具</span>
                    {allTools.length === 0 ? (
                      <p className={ui.hint}>
                        暂无可绑定的工具，可前往资源库创建工具并发起真实测试调用。
                      </p>
                    ) : (
                      <div className={styles.kbList}>
                        {allTools.map((tool) => {
                          const checked = draft.tool_ids.includes(tool.id)
                          const toolDetail = tool.tool ?? null
                          const available =
                            tool.status === 'enabled' &&
                            toolDetail !== null &&
                            (toolDetail.auth_type === 'none' || toolDetail.credential_configured)
                          const atLimit = draft.tool_ids.length >= AGENT_TOOL_MAX && !checked
                          const disabled = (!available && !checked) || atLimit
                          const reason =
                            tool.status !== 'enabled'
                              ? '已停用，不可绑定'
                              : toolDetail &&
                                  toolDetail.auth_type !== 'none' &&
                                  !toolDetail.credential_configured
                                ? '尚未配置凭据，不可绑定'
                                : toolDetail?.tool_kind === 'sandbox'
                                  ? '沙箱代码执行（有副作用）'
                                  : toolDetail?.tool_kind === 'builtin'
                                    ? '内置工具'
                                    : `${toolDetail?.tool_definitions.length ?? 0} 个工具定义`
                          return (
                            <label
                              key={tool.id}
                              className={cn(
                                styles.kbOption,
                                checked && styles.kbOptionChecked,
                                disabled && styles.kbOptionDisabled,
                              )}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={disabled}
                                aria-label={`绑定工具 ${tool.name}`}
                                onChange={(event) =>
                                  edit((previous) => ({
                                    ...previous,
                                    tool_ids: event.target.checked
                                      ? [...new Set([...previous.tool_ids, tool.id])]
                                      : previous.tool_ids.filter((item) => item !== tool.id),
                                  }))
                                }
                              />
                              <span className={styles.kbOptionMain}>
                                <span className={styles.kbOptionName}>{tool.name}</span>
                                <span className={styles.kbOptionDesc}>{reason}</span>
                              </span>
                              {checked && (
                                <span className={cn(ui.badge, ui.badgeBlue)}>已绑定</span>
                              )}
                            </label>
                          )
                        })}
                      </div>
                    )}
                    <p className={ui.hint}>
                      最多绑定 {AGENT_TOOL_MAX}{' '}
                      个工具；只读工具自动执行，有副作用工具在对话中需人工确认。
                    </p>
                  </div>
                  <div className={ui.field}>
                    <span className={ui.label}>MCP 服务</span>
                    {allMcps.length === 0 ? (
                      <p className={ui.hint}>
                        暂无可绑定的 MCP 服务，可前往资源库连接并测试 MCP 服务。
                      </p>
                    ) : (
                      <div className={styles.kbList}>
                        {allMcps.map((mcp) => {
                          const checked = draft.mcp_ids.includes(mcp.id)
                          const detail = mcp.mcp ?? null
                          const enabledToolCount = (detail?.tools ?? []).filter(
                            (tool) => tool.enabled,
                          ).length
                          const connected =
                            mcp.status === 'enabled' && detail?.connection_status === 'connected'
                          const available = connected && enabledToolCount > 0
                          const atLimit = draft.mcp_ids.length >= AGENT_MCP_MAX && !checked
                          const disabled = (!available && !checked) || atLimit
                          const reason = !available
                            ? connected
                              ? '未启用任何工具，请先在资源库启用并保存'
                              : '未连接或未刷新工具，不可绑定'
                            : `${enabledToolCount} 个已启用工具 · 已连接`
                          return (
                            <label
                              key={mcp.id}
                              className={cn(
                                styles.kbOption,
                                checked && styles.kbOptionChecked,
                                disabled && styles.kbOptionDisabled,
                              )}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={disabled}
                                aria-label={`绑定 MCP ${mcp.name}`}
                                onChange={(event) =>
                                  edit((previous) => ({
                                    ...previous,
                                    mcp_ids: event.target.checked
                                      ? [...new Set([...previous.mcp_ids, mcp.id])]
                                      : previous.mcp_ids.filter((item) => item !== mcp.id),
                                  }))
                                }
                              />
                              <span className={styles.kbOptionMain}>
                                <span className={styles.kbOptionName}>{mcp.name}</span>
                                <span className={styles.kbOptionDesc}>{reason}</span>
                              </span>
                              {checked && (
                                <span className={cn(ui.badge, ui.badgeBlue)}>已绑定</span>
                              )}
                            </label>
                          )
                        })}
                      </div>
                    )}
                    <p className={ui.hint}>
                      最多绑定 {AGENT_MCP_MAX} 个 MCP 服务；MCP 工具在对话中调用前需人工确认。
                    </p>
                  </div>
                </>
              )}
            </div>

            <div className={styles.dangerZone}>
              <div>
                <h2 className={styles.sectionTitle}>删除智能体</h2>
                <p className={ui.hint}>删除后不可恢复；历史对话与成果保留原智能体名称快照。</p>
              </div>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnDangerLink)}
                onClick={() => setDeleteOpen(true)}
              >
                <Icon name="trash" size={ICON_SIZE.sm} />
                删除智能体
              </button>
            </div>
          </section>

          <aside className={styles.sidePanel} aria-label="试运行与配置摘要">
            <AgentTrialPanel agentId={id} agentName={draft.name.trim() || agent.name} />
            <details className={cn(styles.summaryCard, styles.summaryDetails)}>
              <summary className={styles.sideTitle}>当前配置摘要</summary>
              <dl className={styles.summaryList}>
                <div>
                  <dt>名称</dt>
                  <dd>{draft.name.trim() || '未填写'}</dd>
                </div>
                <div>
                  <dt>对话模型</dt>
                  <dd>{draft.model_id ? (selectedModel?.name ?? '不可用') : '跟随默认模型'}</dd>
                </div>
                <div>
                  <dt>记忆轮数</dt>
                  <dd>{historyParsed.value !== null ? `${historyParsed.value} 轮` : '未设置'}</dd>
                </div>
                <div>
                  <dt>知识库</dt>
                  <dd>{draft.kb_ids.length > 0 ? `${draft.kb_ids.length} 个` : '未绑定'}</dd>
                </div>
                <div>
                  <dt>系统提示词</dt>
                  <dd>
                    {draft.system_prompt.trim()
                      ? `${Array.from(draft.system_prompt).length} 字`
                      : '未填写'}
                  </dd>
                </div>
                <div>
                  <dt>提示词模板</dt>
                  <dd>
                    {agent.prompt_id
                      ? agent.prompt_version !== null && agent.prompt_version !== undefined
                        ? `已绑定 v${agent.prompt_version}`
                        : '已绑定'
                      : '未绑定'}
                  </dd>
                </div>
              </dl>
              <p className={styles.summaryNote}>
                修改后约 {Math.round(AUTOSAVE_DELAY_MS / 100) / 10}{' '}
                秒自动保存；出现校验错误时不会保存。试运行使用已保存的配置。
              </p>
            </details>
          </aside>
        </div>
      </div>

      <ConfirmDialog
        open={deleteOpen}
        title="删除智能体"
        danger
        confirmLabel="删除"
        onClose={() => setDeleteOpen(false)}
        onConfirm={async () => {
          await agentsApi.remove(id)
          void queryClient.invalidateQueries({ queryKey: ['agents'] })
          queryClient.removeQueries({ queryKey: ['agent', id] })
          toast(`智能体「${agent.name}」已删除`, 'success')
          navigate('/agents')
        }}
      >
        <p>
          确认删除智能体「{agent.name}」吗？删除后不可恢复；历史对话与成果会保留原智能体名称快照。
        </p>
      </ConfirmDialog>
    </ShellPlaceholder>
  )
}
