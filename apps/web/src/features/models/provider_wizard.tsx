import { useMemo, useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { modelsApi, type Provider, type ProviderCreateBody } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { Icon } from '../../components/ui/icon'
import { errorMessage, fieldError, fieldIssues } from '../../lib/errors'
import { newIdempotencyKey } from '../../lib/idempotency'
import { cn } from '../../lib/cn'
import ui from '../../components/ui/ui.module.css'
import styles from './models_page.module.css'
import { ENABLED_VENDORS, VENDOR_LABELS, type VendorOption, MODEL_TYPE_LABELS } from './constants'
import { ICON_SIZE } from '../../lib/icon_size'

interface ProviderWizardProps {
  providers: Provider[]
  onClose: () => void
  onCreated: (provider: Provider, addedModel: boolean, verified: boolean) => void
}

interface FieldErrors {
  vendor?: string
  alias?: string
  base_url?: string
  api_key?: string
  model_name?: string
  model_key?: string
  embedding_dim?: string
}

const FORBIDDEN_ALIAS = /["'<>`]/

function validateBaseUrl(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return '请填写 Base URL'
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      return 'Base URL 仅支持 http 或 https'
  } catch {
    return '请输入合法的 http(s) 地址'
  }
  return null
}

export function ProviderWizard({ providers, onClose, onCreated }: ProviderWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [vendor, setVendor] = useState<VendorOption | ''>('')
  const [alias, setAlias] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [modelType, setModelType] = useState<'chat' | 'embedding' | 'rerank'>('chat')
  const [modelName, setModelName] = useState('')
  const [modelKey, setModelKey] = useState('')
  const [embeddingDim, setEmbeddingDim] = useState('1024')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [generalError, setGeneralError] = useState<string | null>(null)

  const addedPresetVendors = useMemo(
    () =>
      new Set(
        providers
          .filter((provider) => provider.vendor_option !== 'custom_openai_compatible')
          .map((provider) => provider.vendor_option),
      ),
    [providers],
  )

  const isCustom = vendor === 'custom_openai_compatible'

  const validateStep1 = (): boolean => {
    const errors: FieldErrors = {}
    if (!vendor) errors.vendor = '请选择供应商'
    setFieldErrors(errors)
    setGeneralError(null)
    return Object.keys(errors).length === 0
  }

  const validateStep2 = (): boolean => {
    const errors: FieldErrors = {}
    if (isCustom) {
      const trimmedAlias = alias.trim()
      if (!trimmedAlias) errors.alias = '请填写供应商别名'
      else if (trimmedAlias.length > 24) errors.alias = '别名不能超过 24 个字符'
      else if (FORBIDDEN_ALIAS.test(trimmedAlias)) errors.alias = '别名不能包含引号、尖括号或反引号'
      const urlError = validateBaseUrl(baseUrl)
      if (urlError) errors.base_url = urlError
    }
    if (!apiKey.trim()) errors.api_key = '请填写 API Key'
    else if (apiKey.trim().length < 8) errors.api_key = 'API Key 长度过短，请检查是否完整'
    setFieldErrors(errors)
    setGeneralError(null)
    return Object.keys(errors).length === 0
  }

  const hasAnyModelField = modelName.trim() !== '' || modelKey.trim() !== ''
  const validateStep3 = (): boolean => {
    const errors: FieldErrors = {}
    if (hasAnyModelField) {
      if (!modelName.trim()) errors.model_name = '请填写模型名称'
      else if (modelName.trim().length > 100) errors.model_name = '模型名称不能超过 100 个字符'
      if (!modelKey.trim()) errors.model_key = '请填写模型标识（Model Key）'
      else if (modelKey.trim().length > 128) errors.model_key = 'Model Key 不能超过 128 个字符'
      if (modelType === 'embedding') {
        const dim = Number(embeddingDim)
        if (!embeddingDim.trim() || !Number.isInteger(dim) || dim < 1 || dim > 16384) {
          errors.embedding_dim = '向量维度需为 1～16384 之间的整数'
        }
      }
    }
    setFieldErrors(errors)
    setGeneralError(null)
    return Object.keys(errors).length === 0
  }

  const mutation = useMutation({
    mutationFn: (verify: boolean) => {
      if (!vendor) throw new Error('未选择供应商')
      const body: ProviderCreateBody = {
        vendor_option: vendor,
        api_key: apiKey.trim(),
        verify,
        ...(isCustom ? { alias: alias.trim(), base_url: baseUrl.trim() } : {}),
        ...(hasAnyModelField
          ? {
              model: {
                name: modelName.trim(),
                model_key: modelKey.trim(),
                type: modelType,
                ...(modelType === 'embedding' ? { embedding_dim: Number(embeddingDim) } : {}),
              },
            }
          : {}),
      }
      return modelsApi.createProvider(body, newIdempotencyKey())
    },
    onMutate: () => {
      setGeneralError(null)
      setFieldErrors({})
    },
    onSuccess: (provider, verify) => {
      onCreated(provider, hasAnyModelField, verify)
    },
    onError: (err) => {
      const issues = fieldIssues(err)
      const next: FieldErrors = {}
      for (const issue of issues) {
        if (issue.field === 'alias') next.alias = issue.message
        else if (issue.field === 'base_url') next.base_url = issue.message
        else if (issue.field === 'api_key' || issue.field === 'credential')
          next.api_key = issue.message
        else if (issue.field === 'model.name' || issue.field === 'model_name') {
          next.model_name = issue.message
        } else if (issue.field === 'model.model_key' || issue.field === 'model_key') {
          next.model_key = issue.message
        } else if (issue.field === 'model.embedding_dim' || issue.field === 'embedding_dim') {
          next.embedding_dim = issue.message
        }
      }
      if (fieldError(err, 'alias') && !next.alias) next.alias = fieldError(err, 'alias')
      if (fieldError(err, 'base_url') && !next.base_url) next.base_url = fieldError(err, 'base_url')
      if (fieldError(err, 'api_key') && !next.api_key) next.api_key = fieldError(err, 'api_key')
      setFieldErrors(next)
      setGeneralError(errorMessage(err))
      if (next.api_key || next.alias || next.base_url) setStep(2)
    },
  })

  const goNext = () => {
    if (step === 1 && validateStep1()) setStep(2)
    else if (step === 2 && validateStep2()) setStep(3)
  }

  const submit = (verify: boolean) => {
    if (!validateStep3()) return
    mutation.mutate(verify)
  }

  const onSubmitForm = (event: FormEvent) => {
    event.preventDefault()
    if (step === 3) submit(true)
    else goNext()
  }

  const pending = mutation.isPending
  return (
    <Modal
      open
      onClose={onClose}
      title="添加供应商"
      description="连接真实模型供应商；密钥会加密保存，页面之后仅展示脱敏提示"
      size="lg"
      busy={pending}
    >
      <form className={styles.wizardForm} onSubmit={onSubmitForm} noValidate>
        <ol className={styles.steps} aria-label="添加供应商步骤">
          {[
            { id: 1, label: '选择供应商' },
            { id: 2, label: '配置密钥' },
            { id: 3, label: '添加模型' },
          ].map((item) => {
            const state = item.id < step ? 'done' : item.id === step ? 'active' : 'todo'
            return (
              <li
                key={item.id}
                className={cn(
                  styles.step,
                  state === 'active' && styles.stepActive,
                  state === 'done' && styles.stepDone,
                )}
                aria-current={state === 'active' ? 'step' : undefined}
              >
                <span className={styles.stepNum}>
                  {state === 'done' ? <Icon name="check" size={ICON_SIZE.sm} /> : item.id}
                </span>
                <span>{item.label}</span>
              </li>
            )
          })}
        </ol>

        {step === 1 && (
          <div className={styles.stepBody}>
            <fieldset className={styles.fieldset}>
              <legend className={ui.label}>
                供应商 <span className={ui.required}>*</span>
              </legend>
              <p className={ui.hint}>已添加的预设供应商不可重复选择；自定义供应商可添加多个</p>
              <div className={styles.vendorGrid} role="radiogroup" aria-label="供应商">
                {ENABLED_VENDORS.map((option) => {
                  const added =
                    option !== 'custom_openai_compatible' && addedPresetVendors.has(option)
                  const checked = vendor === option
                  return (
                    <label
                      key={option}
                      className={cn(
                        styles.vendorOption,
                        checked && styles.vendorOptionChecked,
                        added && styles.vendorOptionDisabled,
                      )}
                    >
                      <input
                        type="radio"
                        name="vendor_option"
                        value={option}
                        checked={checked}
                        disabled={added || pending}
                        onChange={() => {
                          setVendor(option)
                          setFieldErrors({})
                          setGeneralError(null)
                          if (option !== 'custom_openai_compatible') {
                            setAlias('')
                            setBaseUrl('')
                          }
                        }}
                      />
                      <span className={styles.vendorAvatar} aria-hidden="true">
                        {VENDOR_LABELS[option].charAt(0)}
                      </span>
                      <span className={styles.vendorText}>
                        <span className={styles.vendorName}>{VENDOR_LABELS[option]}</span>
                        <span className={styles.vendorHint}>
                          {added
                            ? '已添加'
                            : option === 'custom_openai_compatible'
                              ? '自定义 Base URL'
                              : '预设接口地址'}
                        </span>
                      </span>
                    </label>
                  )
                })}
              </div>
              {fieldErrors.vendor && (
                <span className={ui.error} role="alert">
                  {fieldErrors.vendor}
                </span>
              )}
            </fieldset>
          </div>
        )}

        {step === 2 && (
          <div className={styles.stepBody}>
            <div className={styles.selectedVendorBar}>
              <span className={styles.vendorAvatar} aria-hidden="true">
                {vendor ? VENDOR_LABELS[vendor].charAt(0) : '?'}
              </span>
              <div>
                <strong>{vendor ? VENDOR_LABELS[vendor] : '未选择供应商'}</strong>
                <p>
                  {isCustom
                    ? '请填写别名与真实可访问的 OpenAI 兼容 Base URL'
                    : '使用预设接口地址；密钥仅加密保存到服务端'}
                </p>
              </div>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                onClick={() => {
                  setStep(1)
                  setGeneralError(null)
                }}
                disabled={pending}
              >
                更换
              </button>
            </div>

            {isCustom && (
              <>
                <div className={ui.field}>
                  <label className={ui.label} htmlFor="provider-alias">
                    供应商别名 <span className={ui.required}>*</span>
                  </label>
                  <input
                    id="provider-alias"
                    className={cn(ui.input, fieldErrors.alias && ui.inputError)}
                    value={alias}
                    maxLength={24}
                    placeholder="例如：本地推理网关"
                    aria-invalid={Boolean(fieldErrors.alias)}
                    aria-describedby={
                      fieldErrors.alias ? 'provider-alias-error' : 'provider-alias-hint'
                    }
                    disabled={pending}
                    onChange={(event) => setAlias(event.target.value)}
                    data-autofocus
                  />
                  {fieldErrors.alias ? (
                    <span id="provider-alias-error" className={ui.error} role="alert">
                      {fieldErrors.alias}
                    </span>
                  ) : (
                    <span id="provider-alias-hint" className={ui.hint}>
                      最多 24 个字符，不能包含引号、尖括号或反引号；用于区分多个自定义供应商
                    </span>
                  )}
                </div>
                <div className={ui.field}>
                  <label className={ui.label} htmlFor="provider-base-url">
                    Base URL <span className={ui.required}>*</span>
                  </label>
                  <input
                    id="provider-base-url"
                    className={cn(ui.input, fieldErrors.base_url && ui.inputError)}
                    type="url"
                    value={baseUrl}
                    placeholder="https://your-gateway.example.com/v1"
                    aria-invalid={Boolean(fieldErrors.base_url)}
                    aria-describedby={fieldErrors.base_url ? 'provider-base-url-error' : undefined}
                    disabled={pending}
                    onChange={(event) => setBaseUrl(event.target.value)}
                  />
                  {fieldErrors.base_url && (
                    <span id="provider-base-url-error" className={ui.error} role="alert">
                      {fieldErrors.base_url}
                    </span>
                  )}
                </div>
              </>
            )}

            <div className={ui.field}>
              <label className={ui.label} htmlFor="provider-api-key">
                API Key <span className={ui.required}>*</span>
              </label>
              <div className={styles.secretInput}>
                <input
                  id="provider-api-key"
                  className={cn(ui.input, ui.mono, fieldErrors.api_key && ui.inputError)}
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  placeholder="粘贴供应商控制台生成的 API Key"
                  autoComplete="new-password"
                  spellCheck={false}
                  aria-invalid={Boolean(fieldErrors.api_key)}
                  aria-describedby={
                    fieldErrors.api_key ? 'provider-api-key-error' : 'provider-api-key-hint'
                  }
                  disabled={pending}
                  onChange={(event) => setApiKey(event.target.value)}
                  data-autofocus={!isCustom ? true : undefined}
                />
                <button
                  type="button"
                  className={styles.secretToggle}
                  onClick={() => setShowKey((visible) => !visible)}
                  disabled={pending}
                  aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                >
                  {showKey ? '隐藏' : '显示'}
                </button>
              </div>
              {fieldErrors.api_key ? (
                <span id="provider-api-key-error" className={ui.error} role="alert">
                  {fieldErrors.api_key}
                </span>
              ) : (
                <span id="provider-api-key-hint" className={ui.hint}>
                  密钥仅提交到后端并加密保存；保存后页面只显示脱敏提示，不会回显完整 Key
                </span>
              )}
            </div>
          </div>
        )}

        {step === 3 && (
          <div className={styles.stepBody}>
            <div className={styles.summaryBox}>
              <div>
                <span className={styles.summaryLabel}>供应商</span>
                <strong>
                  {vendor ? VENDOR_LABELS[vendor] : '—'}
                  {isCustom && alias.trim() ? ` · ${alias.trim()}` : ''}
                </strong>
              </div>
              <div>
                <span className={styles.summaryLabel}>密钥</span>
                <strong className={ui.mono}>已填写，保存时提交</strong>
              </div>
            </div>

            <div className={styles.optionalHead}>
              <div>
                <h3>添加模型（可选）</h3>
                <p>
                  可先保存供应商，随后在「添加模型」中从供应商拉取真实可用模型；也可现在手动配置一个模型。
                </p>
              </div>
            </div>

            <div className={styles.formGrid}>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="wizard-model-type">
                  模型类型
                </label>
                <select
                  id="wizard-model-type"
                  className={ui.select}
                  value={modelType}
                  disabled={pending}
                  onChange={(event) => setModelType(event.target.value as typeof modelType)}
                >
                  {(Object.keys(MODEL_TYPE_LABELS) as Array<keyof typeof MODEL_TYPE_LABELS>).map(
                    (type) => (
                      <option key={type} value={type}>
                        {MODEL_TYPE_LABELS[type]}
                      </option>
                    ),
                  )}
                </select>
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="wizard-model-name">
                  模型名称
                </label>
                <input
                  id="wizard-model-name"
                  className={cn(ui.input, fieldErrors.model_name && ui.inputError)}
                  value={modelName}
                  placeholder="例如：DeepSeek Chat"
                  aria-invalid={Boolean(fieldErrors.model_name)}
                  aria-describedby={fieldErrors.model_name ? 'wizard-model-name-error' : undefined}
                  disabled={pending}
                  onChange={(event) => setModelName(event.target.value)}
                />
                {fieldErrors.model_name && (
                  <span id="wizard-model-name-error" className={ui.error} role="alert">
                    {fieldErrors.model_name}
                  </span>
                )}
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="wizard-model-key">
                  模型标识（Model Key）
                </label>
                <input
                  id="wizard-model-key"
                  className={cn(ui.input, ui.mono, fieldErrors.model_key && ui.inputError)}
                  value={modelKey}
                  placeholder="例如：deepseek-chat"
                  spellCheck={false}
                  aria-invalid={Boolean(fieldErrors.model_key)}
                  aria-describedby={fieldErrors.model_key ? 'wizard-model-key-error' : undefined}
                  disabled={pending}
                  onChange={(event) => setModelKey(event.target.value)}
                />
                {fieldErrors.model_key && (
                  <span id="wizard-model-key-error" className={ui.error} role="alert">
                    {fieldErrors.model_key}
                  </span>
                )}
              </div>
              {modelType === 'embedding' && (
                <div className={ui.field}>
                  <label className={ui.label} htmlFor="wizard-embedding-dim">
                    向量维度
                  </label>
                  <input
                    id="wizard-embedding-dim"
                    className={cn(ui.input, fieldErrors.embedding_dim && ui.inputError)}
                    type="number"
                    min={1}
                    max={16384}
                    step={1}
                    value={embeddingDim}
                    aria-invalid={Boolean(fieldErrors.embedding_dim)}
                    aria-describedby={
                      fieldErrors.embedding_dim
                        ? 'wizard-embedding-dim-error'
                        : 'wizard-embedding-dim-hint'
                    }
                    disabled={pending}
                    onChange={(event) => setEmbeddingDim(event.target.value)}
                  />
                  {fieldErrors.embedding_dim ? (
                    <span id="wizard-embedding-dim-error" className={ui.error} role="alert">
                      {fieldErrors.embedding_dim}
                    </span>
                  ) : (
                    <span id="wizard-embedding-dim-hint" className={ui.hint}>
                      需与模型实际输出维度一致，保存后不可随意修改
                    </span>
                  )}
                </div>
              )}
            </div>

            <p className={styles.verifyNote}>
              <Icon name="info" size={ICON_SIZE.md} />
              <span>
                「校验并保存」会携带该密钥向供应商发起一次真实请求：校验失败时不保存供应商；「仅保存不校验」会直接保存并标记为待验证，稍后可在供应商卡片测试连接。
              </span>
            </p>
          </div>
        )}

        {generalError && (
          <div className={ui.formError} role="alert" aria-live="assertive">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>{generalError}</span>
          </div>
        )}

        <div className={styles.modalActions}>
          {step === 1 ? (
            <>
              <button
                type="button"
                className={cn(ui.btn, ui.btnGhost)}
                onClick={onClose}
                disabled={pending}
              >
                取消
              </button>
              <button type="submit" className={cn(ui.btn, ui.btnPrimary)} disabled={pending}>
                下一步
              </button>
            </>
          ) : step === 2 ? (
            <>
              <button
                type="button"
                className={cn(ui.btn, ui.btnGhost)}
                onClick={() => setStep(1)}
                disabled={pending}
              >
                上一步
              </button>
              <span className={styles.actionsSpacer} />
              <button
                type="button"
                className={cn(ui.btn, ui.btnGhost)}
                onClick={onClose}
                disabled={pending}
              >
                取消
              </button>
              <button type="submit" className={cn(ui.btn, ui.btnPrimary)} disabled={pending}>
                下一步
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={cn(ui.btn, ui.btnGhost)}
                onClick={() => setStep(2)}
                disabled={pending}
              >
                上一步
              </button>
              <span className={styles.actionsSpacer} />
              <button
                type="button"
                className={cn(ui.btn, ui.btnGhost)}
                onClick={onClose}
                disabled={pending}
              >
                取消
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline)}
                onClick={() => submit(false)}
                disabled={pending}
              >
                {pending && mutation.variables === false ? (
                  <>
                    <span className={ui.spinner} aria-hidden="true" /> 保存中…
                  </>
                ) : (
                  '仅保存不校验'
                )}
              </button>
              <button type="submit" className={cn(ui.btn, ui.btnPrimary)} disabled={pending}>
                {pending && mutation.variables === true ? (
                  <>
                    <span className={ui.spinner} aria-hidden="true" /> 校验并保存中…
                  </>
                ) : (
                  '校验并保存'
                )}
              </button>
            </>
          )}
        </div>
      </form>
    </Modal>
  )
}
