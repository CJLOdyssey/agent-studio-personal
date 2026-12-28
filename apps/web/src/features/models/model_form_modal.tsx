import { useMemo, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  modelsApi,
  type Model,
  type ModelCreateBody,
  type Provider,
  type RemoteModelsResponse,
} from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { Icon } from '../../components/ui/icon'
import { errorMessage, fieldIssues } from '../../lib/errors'
import { newIdempotencyKey } from '../../lib/idempotency'
import { cn } from '../../lib/cn'
import ui from '../../components/ui/ui.module.css'
import styles from './models_page.module.css'
import { MODEL_TYPE_LABELS, providerDisplayName, typeBadgeTone } from './constants'
import { ICON_SIZE } from '../../lib/icon_size'

interface ModelFormModalProps {
  mode: 'create' | 'edit'
  provider: Provider
  model?: Model
  defaultType?: Model['type']
  onClose: () => void
  onSaved: (model: Model, mode: 'create' | 'edit') => void
}

type FieldErrors = Partial<
  Record<
    | 'name'
    | 'model_key'
    | 'embedding_dim'
    | 'context_window'
    | 'max_output_tokens'
    | 'max_tokens'
    | 'max_batch_size'
    | 'max_batch_tokens',
    string
  >
>

type TriState = 'unset' | 'true' | 'false'

function triFromValue(value: unknown): TriState {
  if (value === true) return 'true'
  if (value === false) return 'false'
  return 'unset'
}

function parseOptionalPositiveInt(value: string): number | null | 'invalid' {
  const trimmed = value.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  if (!Number.isInteger(parsed) || parsed < 1) return 'invalid'
  return parsed
}

export function ModelFormModal({
  mode,
  provider,
  model,
  defaultType,
  onClose,
  onSaved,
}: ModelFormModalProps) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const baseCaps = useMemo<Record<string, unknown>>(() => ({ ...model?.capabilities }), [model])

  const [name, setName] = useState(model?.name ?? '')
  const [modelKey, setModelKey] = useState(model?.model_key ?? '')
  const [type, setType] = useState<Model['type']>(model?.type ?? defaultType ?? 'chat')
  const [embeddingDim, setEmbeddingDim] = useState(
    model?.embedding_dim ? String(model.embedding_dim) : '1024',
  )
  const [status, setStatus] = useState<Model['status']>(model?.status ?? 'enabled')
  const [contextWindow, setContextWindow] = useState(
    typeof baseCaps.context_window === 'number' ? String(baseCaps.context_window) : '',
  )
  const [maxTokens, setMaxTokens] = useState(
    typeof baseCaps.max_tokens === 'number' ? String(baseCaps.max_tokens) : '',
  )
  const [maxBatchSize, setMaxBatchSize] = useState(
    typeof baseCaps.max_batch_size === 'number' ? String(baseCaps.max_batch_size) : '',
  )
  const [maxBatchTokens, setMaxBatchTokens] = useState(
    typeof baseCaps.max_batch_tokens === 'number' ? String(baseCaps.max_batch_tokens) : '',
  )
  const [maxOutput, setMaxOutput] = useState(
    typeof baseCaps.max_output_tokens === 'number' ? String(baseCaps.max_output_tokens) : '',
  )
  const [supportsVision, setSupportsVision] = useState<TriState>(
    triFromValue(baseCaps.supports_vision),
  )
  const [supportsReasoning, setSupportsReasoning] = useState<TriState>(
    triFromValue(baseCaps.supports_reasoning),
  )
  const [supportsTemperature, setSupportsTemperature] = useState<TriState>(
    triFromValue(baseCaps.supports_temperature),
  )
  const [supportsStreaming, setSupportsStreaming] = useState<TriState>(
    triFromValue(baseCaps.supports_streaming),
  )

  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [generalError, setGeneralError] = useState<string | null>(null)
  const [remoteItems, setRemoteItems] = useState<RemoteModelsResponse['items'] | null>(null)
  const [selectedRemoteKey, setSelectedRemoteKey] = useState<string | null>(null)

  const remoteMutation = useMutation({
    mutationFn: () => modelsApi.remoteModels(provider.id),
    onSuccess: (response) => {
      setRemoteItems(response.items)
    },
  })

  const applyRemoteItem = (item: RemoteModelsResponse['items'][number]) => {
    setSelectedRemoteKey(item.model_key)
    setName(item.display_name.trim() || item.model_key)
    setModelKey(item.model_key)
    setType(item.suggested_type)
    if (item.suggested_type === 'embedding') {
      setEmbeddingDim(item.embedding_dim ? String(item.embedding_dim) : '1024')
    }
    setFieldErrors({})
    setGeneralError(null)
  }

  const validate = (): { errors: FieldErrors; caps?: Record<string, unknown> } => {
    const errors: FieldErrors = {}
    const trimmedName = name.trim()
    const trimmedKey = modelKey.trim()
    if (!trimmedName) errors.name = '请填写模型名称'
    else if (trimmedName.length > 100) errors.name = '模型名称不能超过 100 个字符'
    if (!trimmedKey) errors.model_key = '请填写模型标识（Model Key）'
    else if (trimmedKey.length > 128) errors.model_key = 'Model Key 不能超过 128 个字符'
    if (type === 'embedding' && mode === 'create') {
      const dim = Number(embeddingDim)
      if (!embeddingDim.trim() || !Number.isInteger(dim) || dim < 1 || dim > 16384) {
        errors.embedding_dim = '向量维度需为 1～16384 之间的整数'
      }
    }

    const ctxParsed = parseOptionalPositiveInt(contextWindow)
    const maxOutParsed = parseOptionalPositiveInt(maxOutput)
    const maxTokensParsed = parseOptionalPositiveInt(maxTokens)
    const maxBatchSizeParsed = parseOptionalPositiveInt(maxBatchSize)
    const maxBatchTokensParsed = parseOptionalPositiveInt(maxBatchTokens)
    if (type === 'embedding' && maxTokensParsed === 'invalid') {
      errors.max_tokens = '单条最大 Tokens 需为大于 0 的整数'
    }
    if (type === 'embedding' && maxBatchSizeParsed === 'invalid') {
      errors.max_batch_size = '单请求最多条数需为大于 0 的整数'
    }
    if (
      type === 'embedding' &&
      typeof maxBatchSizeParsed === 'number' &&
      maxBatchSizeParsed > 2048
    ) {
      errors.max_batch_size = '单请求最多条数不能超过 2048'
    }
    if (type === 'embedding' && maxBatchTokensParsed === 'invalid') {
      errors.max_batch_tokens = '单请求合计 Tokens 需为大于 0 的整数'
    }
    if (
      type === 'embedding' &&
      typeof maxBatchTokensParsed === 'number' &&
      typeof maxBatchSizeParsed !== 'number'
    ) {
      errors.max_batch_tokens = '请先填写单请求最多条数'
    }
    if (ctxParsed === 'invalid') errors.context_window = '请输入大于 0 的整数'
    if (maxOutParsed === 'invalid') errors.max_output_tokens = '请输入大于 0 的整数'
    if (
      typeof ctxParsed === 'number' &&
      typeof maxOutParsed === 'number' &&
      maxOutParsed > ctxParsed
    ) {
      errors.max_output_tokens = '最大输出不能大于上下文长度'
    }

    if (Object.keys(errors).length > 0) return { errors }

    const caps: Record<string, unknown> = { ...baseCaps }
    if (ctxParsed === null) delete caps.context_window
    else caps.context_window = ctxParsed
    if (maxOutParsed === null) delete caps.max_output_tokens
    else caps.max_output_tokens = maxOutParsed
    // 单条最大 Tokens 只对嵌入模型有意义：知识库 qa 模式用它限定索引尺寸。
    if (type === 'embedding' && typeof maxTokensParsed === 'number')
      caps.max_tokens = maxTokensParsed
    else delete caps.max_tokens
    if (supportsVision === 'unset') delete caps.supports_vision
    else caps.supports_vision = supportsVision === 'true'
    if (supportsReasoning === 'unset') {
      delete caps.supports_reasoning
      delete caps.reasoning_levels
    } else {
      caps.supports_reasoning = supportsReasoning === 'true'
      if (supportsReasoning === 'false') delete caps.reasoning_levels
    }
    if (supportsTemperature === 'unset') {
      delete caps.supports_temperature
    } else {
      caps.supports_temperature = supportsTemperature === 'true'
    }
    // 单请求批预算只对嵌入模型有意义：知识库按它切批。
    if (type === 'embedding' && typeof maxBatchSizeParsed === 'number') {
      caps.max_batch_size = maxBatchSizeParsed
    } else {
      delete caps.max_batch_size
    }
    if (type === 'embedding' && typeof maxBatchTokensParsed === 'number') {
      caps.max_batch_tokens = maxBatchTokensParsed
    } else {
      delete caps.max_batch_tokens
    }
    if (supportsStreaming === 'unset' || type === 'embedding') {
      delete caps.supports_streaming
    } else {
      caps.supports_streaming = supportsStreaming === 'true'
    }
    return { errors, caps }
  }

  const mutation = useMutation({
    mutationFn: (caps: Record<string, unknown>) => {
      const trimmedName = name.trim()
      const trimmedKey = modelKey.trim()
      if (mode === 'create') {
        const body: ModelCreateBody = {
          provider_id: provider.id,
          name: trimmedName,
          model_key: trimmedKey,
          type,
          status: 'enabled',
          ...(type === 'embedding' ? { embedding_dim: Number(embeddingDim) } : {}),
          ...(Object.keys(caps).length > 0 ? { capabilities: caps } : {}),
        }
        return modelsApi.createModel(body, newIdempotencyKey())
      }
      if (!model) throw new Error('缺少待编辑的模型')
      return modelsApi.updateModel(model.id, {
        name: trimmedName,
        model_key: trimmedKey,
        status,
        capabilities: caps,
      })
    },
    onMutate: () => {
      setGeneralError(null)
      setFieldErrors({})
    },
    onSuccess: (saved) => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['models'] }),
        queryClient.invalidateQueries({ queryKey: ['providers'] }),
        queryClient.invalidateQueries({ queryKey: ['settings'] }),
        queryClient.invalidateQueries({ queryKey: ['usage'] }),
      ])
      toast(mode === 'create' ? `模型「${saved.name}」已添加` : `模型「${saved.name}」已保存`)
      onSaved(saved, mode)
      onClose()
    },
    onError: (err) => {
      const issues = fieldIssues(err)
      const next: FieldErrors = {}
      for (const issue of issues) {
        if (issue.field === 'name') next.name = issue.message
        else if (issue.field === 'model_key' || issue.field === 'model.model_key') {
          next.model_key = issue.message
        } else if (issue.field === 'embedding_dim') next.embedding_dim = issue.message
        else if (issue.field === 'capabilities.context_window') next.context_window = issue.message
        else if (issue.field === 'capabilities.max_output_tokens') {
          next.max_output_tokens = issue.message
        } else if (issue.field === 'capabilities.max_tokens') {
          next.max_tokens = issue.message
        }
      }
      setFieldErrors(next)
      setGeneralError(errorMessage(err))
    },
  })

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    setGeneralError(null)
    const result = validate()
    setFieldErrors(result.errors)
    if (Object.keys(result.errors).length > 0) return
    mutation.mutate(result.caps ?? { ...baseCaps })
  }

  const busy = mutation.isPending
  const title =
    mode === 'create'
      ? `添加模型 · ${providerDisplayName(provider)}`
      : `编辑模型 · ${model?.name ?? ''}`

  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      description={
        mode === 'create'
          ? '模型归属当前供应商并自动继承其连接方式；可从供应商拉取真实可用模型，也可手动填写'
          : '可修改显示名称、模型标识、能力与启用状态；模型类型与所属供应商创建后不可更改'
      }
      size="lg"
      busy={busy}
    >
      <form className={styles.modalForm} onSubmit={onSubmit} noValidate>
        {mode === 'create' && (
          <section className={styles.remotePanel} aria-labelledby="remote-models-title">
            <div className={styles.remoteHead}>
              <div>
                <h3 id="remote-models-title">从供应商获取可用模型</h3>
                <p>实时调用供应商接口；仅展示返回的模型标识与建议类型，不会自动写入数据库</p>
              </div>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                onClick={() => {
                  setRemoteItems(null)
                  remoteMutation.mutate()
                }}
                disabled={busy || remoteMutation.isPending}
              >
                {remoteMutation.isPending ? (
                  <>
                    <span className={ui.spinner} aria-hidden="true" /> 获取中…
                  </>
                ) : remoteItems ? (
                  '重新获取'
                ) : (
                  '获取可用模型'
                )}
              </button>
            </div>

            {remoteMutation.isPending && (
              <div className={styles.remoteState} role="status">
                <span className={ui.spinner} aria-hidden="true" /> 正在从供应商获取模型列表…
              </div>
            )}
            {remoteMutation.isError && !remoteMutation.isPending && (
              <div className={cn(styles.inlineNotice, styles.inlineNoticeWarn)} role="alert">
                <Icon name="alert" size={ICON_SIZE.md} />
                <span>获取模型列表失败：{errorMessage(remoteMutation.error)}</span>
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                  onClick={() => remoteMutation.mutate()}
                  disabled={busy}
                >
                  重试
                </button>
              </div>
            )}
            {remoteItems && remoteItems.length === 0 && (
              <p className={styles.remoteState}>
                供应商未返回可用模型，请手动填写模型信息或检查供应商账户权限。
              </p>
            )}
            {remoteItems && remoteItems.length > 0 && (
              <ul className={styles.remoteList}>
                {remoteItems.map((item) => (
                  <li key={item.model_key} className={styles.remoteItem}>
                    <div className={styles.remoteInfo}>
                      <strong>{item.display_name || item.model_key}</strong>
                      <span className={cn(ui.mono, styles.remoteKey)}>{item.model_key}</span>
                      <span
                        className={cn(
                          styles.statusBadge,
                          typeBadgeTone(item.suggested_type) === 'accent'
                            ? styles.badgeAccent
                            : typeBadgeTone(item.suggested_type) === 'amber'
                              ? styles.badgeWarn
                              : styles.badgeGray,
                        )}
                      >
                        {MODEL_TYPE_LABELS[item.suggested_type]}
                        {item.suggested_type === 'embedding' && item.embedding_dim
                          ? ` · ${item.embedding_dim} 维`
                          : ''}
                      </span>
                    </div>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                      onClick={() => applyRemoteItem(item)}
                      disabled={busy}
                    >
                      {selectedRemoteKey === item.model_key ? '已填入' : '填入表单'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <div className={styles.formGrid}>
          <div className={ui.field}>
            <label className={ui.label} htmlFor="model-name">
              模型名称 <span className={ui.required}>*</span>
            </label>
            <input
              id="model-name"
              className={cn(ui.input, fieldErrors.name && ui.inputError)}
              value={name}
              maxLength={100}
              placeholder="例如：DeepSeek Chat"
              aria-invalid={Boolean(fieldErrors.name)}
              aria-describedby={fieldErrors.name ? 'model-name-error' : 'model-name-hint'}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
              data-autofocus
            />
            {fieldErrors.name ? (
              <span id="model-name-error" className={ui.error} role="alert">
                {fieldErrors.name}
              </span>
            ) : (
              <span id="model-name-hint" className={ui.hint}>
                应用内显示名称，在同一用户下唯一
              </span>
            )}
          </div>

          <div className={ui.field}>
            <label className={ui.label} htmlFor="model-key">
              模型标识（Model Key） <span className={ui.required}>*</span>
            </label>
            <input
              id="model-key"
              className={cn(ui.input, ui.mono, fieldErrors.model_key && ui.inputError)}
              value={modelKey}
              maxLength={128}
              placeholder="例如：deepseek-chat"
              spellCheck={false}
              aria-invalid={Boolean(fieldErrors.model_key)}
              aria-describedby={fieldErrors.model_key ? 'model-key-error' : 'model-key-hint'}
              disabled={busy}
              onChange={(event) => setModelKey(event.target.value)}
            />
            {fieldErrors.model_key ? (
              <span id="model-key-error" className={ui.error} role="alert">
                {fieldErrors.model_key}
              </span>
            ) : (
              <span id="model-key-hint" className={ui.hint}>
                请求供应商时使用的真实模型标识，需与供应商一致
              </span>
            )}
          </div>

          <div className={ui.field}>
            <label className={ui.label} htmlFor="model-type">
              模型类型
            </label>
            <select
              id="model-type"
              className={ui.select}
              value={type}
              disabled={busy || mode === 'edit'}
              onChange={(event) => setType(event.target.value as Model['type'])}
            >
              {(Object.keys(MODEL_TYPE_LABELS) as Array<keyof typeof MODEL_TYPE_LABELS>).map(
                (value) => (
                  <option key={value} value={value}>
                    {MODEL_TYPE_LABELS[value]}
                  </option>
                ),
              )}
            </select>
            <span className={ui.hint}>
              {mode === 'edit'
                ? '模型类型创建后不可修改'
                : '图片理解属于对话模型的能力，不是独立模型类型'}
            </span>
          </div>

          {type === 'embedding' && (
            <div className={ui.field}>
              <label className={ui.label} htmlFor="model-dim">
                向量维度{mode === 'create' && <span className={ui.required}> *</span>}
              </label>
              <input
                id="model-dim"
                className={cn(ui.input, fieldErrors.embedding_dim && ui.inputError)}
                type="number"
                min={1}
                max={16384}
                step={1}
                value={embeddingDim}
                disabled={busy || mode === 'edit'}
                aria-invalid={Boolean(fieldErrors.embedding_dim)}
                aria-describedby={fieldErrors.embedding_dim ? 'model-dim-error' : 'model-dim-hint'}
                onChange={(event) => setEmbeddingDim(event.target.value)}
              />
              {fieldErrors.embedding_dim ? (
                <span id="model-dim-error" className={ui.error} role="alert">
                  {fieldErrors.embedding_dim}
                </span>
              ) : (
                <span id="model-dim-hint" className={ui.hint}>
                  {mode === 'edit'
                    ? '向量维度创建后不可修改；如实际维度变化请新建模型'
                    : '需与模型真实输出维度一致（1～16384）'}
                </span>
              )}
            </div>
          )}

          {type === 'embedding' && (
            <div className={ui.field}>
              <label className={ui.label} htmlFor="model-max-tokens">
                单条最大 Tokens
              </label>
              <input
                id="model-max-tokens"
                className={cn(ui.input, fieldErrors.max_tokens && ui.inputError)}
                type="number"
                min={1}
                step={1}
                value={maxTokens}
                disabled={busy}
                aria-invalid={Boolean(fieldErrors.max_tokens)}
                aria-describedby={
                  fieldErrors.max_tokens ? 'model-max-tokens-error' : 'model-max-tokens-hint'
                }
                onChange={(event) => setMaxTokens(event.target.value)}
              />
              {fieldErrors.max_tokens ? (
                <span id="model-max-tokens-error" className={ui.error} role="alert">
                  {fieldErrors.max_tokens}
                </span>
              ) : (
                <span id="model-max-tokens-hint" className={ui.hint}>
                  嵌入模型单条输入上限；知识库按它限定问答对索引尺寸，留空则用默认值
                </span>
              )}
            </div>
          )}

          {type === 'embedding' && (
            <div className={ui.field}>
              <label className={ui.label} htmlFor="model-max-batch-size">
                单请求最多条数
              </label>
              <input
                id="model-max-batch-size"
                className={cn(ui.input, fieldErrors.max_batch_size && ui.inputError)}
                type="number"
                min={1}
                max={2048}
                step={1}
                value={maxBatchSize}
                disabled={busy}
                aria-invalid={Boolean(fieldErrors.max_batch_size)}
                aria-describedby={
                  fieldErrors.max_batch_size
                    ? 'model-max-batch-size-error'
                    : 'model-max-batch-size-hint'
                }
                onChange={(event) => setMaxBatchSize(event.target.value)}
              />
              {fieldErrors.max_batch_size ? (
                <span id="model-max-batch-size-error" className={ui.error} role="alert">
                  {fieldErrors.max_batch_size}
                </span>
              ) : (
                <span id="model-max-batch-size-hint" className={ui.hint}>
                  供应商单请求允许的最大条数（1～2048）；知识库按它切批，留空回退 32
                </span>
              )}
            </div>
          )}

          {type === 'embedding' && (
            <div className={ui.field}>
              <label className={ui.label} htmlFor="model-max-batch-tokens">
                单请求合计 Tokens
              </label>
              <input
                id="model-max-batch-tokens"
                className={cn(ui.input, fieldErrors.max_batch_tokens && ui.inputError)}
                type="number"
                min={1}
                step={1}
                value={maxBatchTokens}
                disabled={busy}
                aria-invalid={Boolean(fieldErrors.max_batch_tokens)}
                aria-describedby={
                  fieldErrors.max_batch_tokens
                    ? 'model-max-batch-tokens-error'
                    : 'model-max-batch-tokens-hint'
                }
                onChange={(event) => setMaxBatchTokens(event.target.value)}
              />
              {fieldErrors.max_batch_tokens ? (
                <span id="model-max-batch-tokens-error" className={ui.error} role="alert">
                  {fieldErrors.max_batch_tokens}
                </span>
              ) : (
                <span id="model-max-batch-tokens-hint" className={ui.hint}>
                  供应商单请求允许的合计 Tokens；需先填单请求最多条数，留空只按条数切批
                </span>
              )}
            </div>
          )}

          {mode === 'edit' && (
            <div className={ui.field}>
              <label className={ui.label} htmlFor="model-status">
                状态
              </label>
              <select
                id="model-status"
                className={ui.select}
                value={status}
                disabled={busy}
                onChange={(event) => setStatus(event.target.value as Model['status'])}
              >
                <option value="enabled">已启用</option>
                <option value="disabled">已停用</option>
              </select>
              <span className={ui.hint}>
                停用后不可被对话或知识库选用；停用最后一个可用对话模型会被后端拒绝
              </span>
            </div>
          )}
        </div>

        <details className={styles.capDetails}>
          <summary>模型能力（可选）</summary>
          <p className={styles.capHint}>
            留空表示未配置；图片理解是对话模型的能力开关，启用后可在对话中作为图片理解模型选用。
          </p>
          <div className={styles.formGrid}>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="cap-context">
                上下文长度（Token）
              </label>
              <input
                id="cap-context"
                className={cn(ui.input, fieldErrors.context_window && ui.inputError)}
                type="number"
                min={1}
                step={1}
                value={contextWindow}
                placeholder="例如：128000"
                disabled={busy}
                onChange={(event) => setContextWindow(event.target.value)}
              />
              {fieldErrors.context_window && (
                <span className={ui.error} role="alert">
                  {fieldErrors.context_window}
                </span>
              )}
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="cap-max-output">
                最大输出（Token）
              </label>
              <input
                id="cap-max-output"
                className={cn(ui.input, fieldErrors.max_output_tokens && ui.inputError)}
                type="number"
                min={1}
                step={1}
                value={maxOutput}
                placeholder="例如：8192"
                disabled={busy}
                onChange={(event) => setMaxOutput(event.target.value)}
              />
              {fieldErrors.max_output_tokens && (
                <span className={ui.error} role="alert">
                  {fieldErrors.max_output_tokens}
                </span>
              )}
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="cap-streaming">
                支持流式
              </label>
              <select
                id="cap-streaming"
                className={ui.select}
                value={supportsStreaming}
                disabled={busy || type === 'embedding'}
                onChange={(event) => setSupportsStreaming(event.target.value as TriState)}
              >
                <option value="unset">未配置</option>
                <option value="true">支持</option>
                <option value="false">不支持</option>
              </select>
              <span className={ui.hint}>选「不支持」时对话改走一次性补全，回复整段返回</span>
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="cap-vision">
                图片理解
              </label>
              <select
                id="cap-vision"
                className={ui.select}
                value={supportsVision}
                disabled={busy}
                onChange={(event) => setSupportsVision(event.target.value as TriState)}
              >
                <option value="unset">未配置</option>
                <option value="true">支持</option>
                <option value="false">不支持</option>
              </select>
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="cap-reasoning">
                深度思考
              </label>
              <select
                id="cap-reasoning"
                className={ui.select}
                value={supportsReasoning}
                disabled={busy}
                onChange={(event) => setSupportsReasoning(event.target.value as TriState)}
              >
                <option value="unset">未配置</option>
                <option value="true">支持</option>
                <option value="false">不支持</option>
              </select>
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="cap-temperature">
                温度参数
              </label>
              <select
                id="cap-temperature"
                className={ui.select}
                value={supportsTemperature}
                disabled={busy}
                onChange={(event) => setSupportsTemperature(event.target.value as TriState)}
              >
                <option value="unset">未配置</option>
                <option value="true">支持</option>
                <option value="false">不支持</option>
              </select>
            </div>
          </div>
        </details>

        {generalError && (
          <div className={ui.formError} role="alert" aria-live="assertive">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>{generalError}</span>
          </div>
        )}

        <div className={styles.modalActions}>
          <button
            type="button"
            className={cn(ui.btn, ui.btnGhost)}
            onClick={onClose}
            disabled={busy}
          >
            取消
          </button>
          <button type="submit" className={cn(ui.btn, ui.btnPrimary)} disabled={busy}>
            {busy ? (
              <>
                <span className={ui.spinner} aria-hidden="true" /> 保存中…
              </>
            ) : mode === 'create' ? (
              '添加模型'
            ) : (
              '保存修改'
            )}
          </button>
        </div>
      </form>
    </Modal>
  )
}
