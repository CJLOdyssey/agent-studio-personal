import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { modelsApi, type Provider, type ProviderVerifyResponse } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { useToast } from '../../components/ui/toast'
import { Icon } from '../../components/ui/icon'
import { errorMessage, fieldError, isApiError } from '../../lib/errors'
import { formatDateTime } from '../../lib/format'
import { cn } from '../../lib/cn'
import ui from '../../components/ui/ui.module.css'
import styles from './models_page.module.css'
import { providerDisplayName } from './constants'
import { ICON_SIZE } from '../../lib/icon_size'

interface ProviderKeyModalProps {
  provider: Provider
  onClose: () => void
  onSaved: (provider: Provider) => void
}

function verifyFailureText(result: ProviderVerifyResponse): string {
  if (result.error_code === 'PROVIDER_AUTH_FAILED') return '连接测试失败：API Key 未通过供应商校验'
  if (result.error_code === 'MODEL_UNAVAILABLE' || result.key_status === 'disabled') {
    return '连接测试未执行：密钥已停用，请先启用或更新密钥'
  }
  if (result.error_code === 'PROVIDER_TIMEOUT') return '连接测试失败：供应商响应超时'
  if (result.error_code === 'PROVIDER_RATE_LIMITED') return '连接测试失败：供应商限流，请稍后重试'
  return `连接测试失败：${result.error_code ?? '供应商暂不可用'}`
}

export function ProviderKeyModal({ provider, onClose, onSaved }: ProviderKeyModalProps) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const isCustom = provider.vendor_option === 'custom_openai_compatible'
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [baseUrl, setBaseUrl] = useState(provider.base_url ?? '')
  const [statusChoice, setStatusChoice] = useState<'active' | 'disabled'>(
    provider.key_status === 'disabled' ? 'disabled' : 'active',
  )
  const [localError, setLocalError] = useState<string | null>(null)
  const [verifyResult, setVerifyResult] = useState<{ ok: boolean; text: string } | null>(null)

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['providers'] }),
      queryClient.invalidateQueries({ queryKey: ['models'] }),
      queryClient.invalidateQueries({ queryKey: ['settings'] }),
      queryClient.invalidateQueries({ queryKey: ['usage'] }),
    ])
  }

  const verifyMutation = useMutation({
    mutationFn: () => {
      const key = apiKey.trim()
      return modelsApi.verifyProvider(provider.id, key ? { api_key: key } : {})
    },
    onMutate: () => {
      setVerifyResult(null)
      setLocalError(null)
    },
    onSuccess: (result) => {
      // The verification result is a persistent state of this dialog: it stays visible in
      // the inline result box, so the same text must not also pop as a toast.
      if (result.ok) {
        const text = apiKey.trim()
          ? '该 API Key 校验通过；点击「保存密钥」后才会更新已保存的密钥'
          : '连接测试通过，已保存的密钥有效'
        setVerifyResult({ ok: true, text })
        setLocalError(null)
        if (!apiKey.trim()) void invalidate()
      } else {
        const text = verifyFailureText(result)
        setVerifyResult({ ok: false, text })
        setLocalError(null)
        if (!apiKey.trim()) void invalidate()
      }
    },
    onError: (err) => {
      setVerifyResult(null)
      setLocalError(errorMessage(err))
    },
  })

  const saveMutation = useMutation({
    mutationFn: async (): Promise<Provider> => {
      const key = apiKey.trim()
      const nextBaseUrl = baseUrl.trim()
      const baseUrlChanged = isCustom && nextBaseUrl !== (provider.base_url ?? '')
      const statusChanged =
        provider.key_status !== 'invalid' && statusChoice !== provider.key_status && !key
      if (isCustom) {
        if (!nextBaseUrl) throw new Error('请填写 Base URL')
        try {
          const parsed = new URL(nextBaseUrl)
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error('Base URL 仅支持 http 或 https')
          }
        } catch (err) {
          if (err instanceof Error && err.message.startsWith('Base URL')) throw err
          throw new Error('请输入合法的 http(s) Base URL')
        }
      }
      if (!key && !baseUrlChanged && !statusChanged) {
        if (provider.key_status === 'invalid') {
          throw new Error('当前密钥无效，请填写新的 API Key 后再保存')
        }
        throw new Error('没有需要保存的修改')
      }
      if (key && key.length < 8) throw new Error('API Key 长度过短，请检查是否完整')

      let current = provider
      if (baseUrlChanged) {
        current = await modelsApi.updateProvider(provider.id, { base_url: nextBaseUrl })
      }
      if (key) {
        current = await modelsApi.updateCredential(provider.id, { api_key: key })
      } else if (statusChanged) {
        current = await modelsApi.updateCredential(provider.id, { key_status: statusChoice })
      }
      return current
    },
    onMutate: () => {
      setLocalError(null)
      setVerifyResult(null)
    },
    onSuccess: (updated) => {
      void invalidate()
      const message =
        provider.key_status === 'disabled' && statusChoice === 'active' && !apiKey.trim()
          ? '已启用供应商密钥'
          : statusChoice === 'disabled' && provider.key_status !== 'disabled'
            ? '已停用供应商密钥，相关引用已按规则处理'
            : '供应商密钥与配置已保存'
      toast(message)
      onSaved(updated)
      onClose()
    },
    onError: (err) => {
      void invalidate()
      const fieldMessage = fieldError(err, 'api_key') ?? fieldError(err, 'base_url')
      const message = isApiError(err)
        ? errorMessage(err)
        : err instanceof Error
          ? err.message
          : errorMessage(err)
      setLocalError(fieldMessage ?? message)
    },
  })

  const busy = saveMutation.isPending || verifyMutation.isPending

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    setLocalError(null)
    saveMutation.mutate()
  }

  const invalid = provider.key_status === 'invalid'

  return (
    <Modal
      open
      onClose={onClose}
      title={`更新密钥 · ${providerDisplayName(provider)}`}
      description="完整密钥不会回传或显示，页面仅保留脱敏提示；更新密钥会向供应商发起真实校验"
      size="md"
      busy={busy}
    >
      <form className={styles.modalForm} onSubmit={onSubmit} noValidate>
        <div className={styles.keySummary}>
          <div>
            <span className={styles.summaryLabel}>当前密钥提示</span>
            <strong className={ui.mono}>{provider.key_hint || '—'}</strong>
          </div>
          <div>
            <span className={styles.summaryLabel}>最近校验</span>
            <strong>
              {provider.verified_at ? formatDateTime(provider.verified_at) : '尚未通过校验'}
            </strong>
          </div>
        </div>

        {invalid && (
          <div className={cn(styles.inlineNotice, styles.inlineNoticeWarn)} role="status">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>
              当前密钥未通过供应商校验
              {provider.last_error_code ? `（${provider.last_error_code}）` : ''}。 请填写新的 API
              Key 并保存，或点击「测试连接」重新校验已保存密钥。
            </span>
          </div>
        )}

        {provider.key_status === 'disabled' && (
          <div className={cn(styles.inlineNotice, styles.inlineNoticeWarn)} role="status">
            <Icon name="info" size={ICON_SIZE.md} />
            <span>
              该供应商密钥已停用，其下模型不可调用；停用期间可能已清理默认模型或智能体引用。
            </span>
          </div>
        )}

        {isCustom && (
          <div className={ui.field}>
            <label className={ui.label} htmlFor="key-base-url">
              Base URL
            </label>
            <input
              id="key-base-url"
              className={ui.input}
              type="url"
              value={baseUrl}
              placeholder="https://your-gateway.example.com/v1"
              disabled={busy}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
            <span className={ui.hint}>
              修改后会立即保存；更换地址前请确认新地址可访问且与密钥匹配
            </span>
          </div>
        )}

        <div className={ui.field}>
          <label className={ui.label} htmlFor="key-api-key">
            {isCustom ? '新的 API Key' : 'API Key'}
          </label>
          <div className={styles.secretInput}>
            <input
              id="key-api-key"
              className={cn(ui.input, ui.mono)}
              type={showKey ? 'text' : 'password'}
              value={apiKey}
              placeholder={provider.key_hint ? '留空表示不更换密钥' : '粘贴 API Key'}
              autoComplete="new-password"
              spellCheck={false}
              disabled={busy}
              onChange={(event) => {
                setApiKey(event.target.value)
                setVerifyResult(null)
              }}
              data-autofocus
            />
            <button
              type="button"
              className={styles.secretToggle}
              onClick={() => setShowKey((visible) => !visible)}
              disabled={busy}
              aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
            >
              {showKey ? '隐藏' : '显示'}
            </button>
          </div>
          <span className={ui.hint}>
            保存时后端会向供应商真实验证新密钥，校验失败不会覆盖旧密钥
          </span>
        </div>

        {!invalid && (
          <fieldset className={styles.fieldset}>
            <legend className={ui.label}>密钥状态</legend>
            <div className={styles.radioRow}>
              <label className={styles.radioPill}>
                <input
                  type="radio"
                  name="key-status"
                  value="active"
                  checked={statusChoice === 'active'}
                  disabled={busy}
                  onChange={() => setStatusChoice('active')}
                />
                <span>启用</span>
              </label>
              <label className={styles.radioPill}>
                <input
                  type="radio"
                  name="key-status"
                  value="disabled"
                  checked={statusChoice === 'disabled'}
                  disabled={busy}
                  onChange={() => setStatusChoice('disabled')}
                />
                <span>停用</span>
              </label>
            </div>
            <span className={ui.hint}>
              {apiKey.trim()
                ? '填写新 API Key 并保存后将自动验证并启用，状态选择不会生效'
                : statusChoice === 'disabled'
                  ? '停用会清理相关引用；若正被知识库使用或为最后一个对话供应商，后端会拒绝并说明原因'
                  : '启用仅恢复密钥状态，不重新校验；如需确认有效性请点击「测试连接」'}
            </span>
          </fieldset>
        )}

        {verifyResult && (
          <div
            className={cn(
              styles.inlineNotice,
              verifyResult.ok ? styles.inlineNoticeSuccess : styles.inlineNoticeWarn,
            )}
            role={verifyResult.ok ? 'status' : 'alert'}
          >
            <Icon name={verifyResult.ok ? 'check' : 'alert'} size={ICON_SIZE.md} />
            <span>{verifyResult.text}</span>
          </div>
        )}

        {localError && (
          <div className={ui.formError} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>{localError}</span>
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
          <span className={styles.actionsSpacer} />
          <button
            type="button"
            className={cn(ui.btn, ui.btnOutline)}
            onClick={() => verifyMutation.mutate()}
            disabled={busy}
          >
            {verifyMutation.isPending ? (
              <>
                <span className={ui.spinner} aria-hidden="true" /> 测试中…
              </>
            ) : (
              '测试连接'
            )}
          </button>
          <button type="submit" className={cn(ui.btn, ui.btnPrimary)} disabled={busy}>
            {saveMutation.isPending ? (
              <>
                <span className={ui.spinner} aria-hidden="true" /> 保存中…
              </>
            ) : (
              '保存密钥'
            )}
          </button>
        </div>
      </form>
    </Modal>
  )
}
