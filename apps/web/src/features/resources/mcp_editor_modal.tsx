import { useRef, useState, type FormEvent } from 'react'
import { RESOURCE_DESCRIPTION_MAX_CHARS, RESOURCE_NAME_MAX_CHARS } from '@agentstudio/contracts'
import {
  resourcesApi,
  type ResourceCreateBody,
  type ResourceItem,
  type ResourceUpdateBody,
} from '../../api/endpoints'
import type { McpDetail } from '../../api/api_types'
import { cn } from '../../lib/cn'
import { errorMessage } from '../../lib/errors'
import { Modal } from '../../components/ui/modal'
import ui from '../../components/ui/ui.module.css'
import styles from './resources.module.css'
import { isVersionConflict, mcpConnectionLabel, resourceFieldError } from './resources_utils'

type McpAuthType = McpDetail['auth_type']
type McpTransport = McpDetail['transport']

interface McpEditorModalProps {
  open: boolean
  mode: 'create' | 'edit'
  resource: ResourceItem | null
  onClose: () => void
  onSaved: (resource: ResourceItem) => void
  onChanged?: () => void
}

export function McpEditorModal({
  open,
  mode,
  resource,
  onClose,
  onSaved,
  onChanged,
}: McpEditorModalProps) {
  const mcp = resource?.mcp ?? null
  const [name, setName] = useState(resource?.name ?? '')
  const [description, setDescription] = useState(resource?.description ?? '')
  const [transport, setTransport] = useState<McpTransport>(mcp?.transport ?? 'streamable_http')
  const [url, setUrl] = useState(mcp?.url ?? '')
  const [authType, setAuthType] = useState<McpAuthType>(mcp?.auth_type ?? 'none')
  const [authLocation, setAuthLocation] = useState<'header' | 'query'>(
    mcp?.auth_location === 'query' ? 'query' : 'header',
  )
  const [authKeyName, setAuthKeyName] = useState(mcp?.auth_key_name ?? 'Authorization')
  const [authValue, setAuthValue] = useState('')
  const [clientId, setClientId] = useState(mcp?.oauth_client_id ?? '')
  const [clientSecret, setClientSecret] = useState('')
  const [scopes, setScopes] = useState(mcp?.oauth_scopes ?? '')
  const [enabledTools, setEnabledTools] = useState<Record<string, boolean>>(() =>
    Object.fromEntries((mcp?.tools ?? []).map((tool) => [tool.name, tool.enabled])),
  )
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [startingOAuth, setStartingOAuth] = useState(false)
  const [actionMessage, setActionMessage] = useState<{ ok: boolean; message: string } | null>(null)
  const submittingRef = useRef(false)

  const close = () => {
    if (submittingRef.current) return
    onClose()
  }

  const validate = (): Record<string, string> => {
    const errors: Record<string, string> = {}
    const normalizedName = name.normalize('NFC').trim()
    if (!normalizedName) errors.name = '请输入 MCP 服务名称'
    else if (Array.from(normalizedName).length > RESOURCE_NAME_MAX_CHARS) {
      errors.name = `名称不能超过 ${RESOURCE_NAME_MAX_CHARS} 个字符`
    }
    if (Array.from(description.trim()).length > RESOURCE_DESCRIPTION_MAX_CHARS) {
      errors.description = `说明不能超过 ${RESOURCE_DESCRIPTION_MAX_CHARS} 个字符`
    }
    if (!url.trim()) errors.url = '请填写 MCP 服务 HTTPS 地址'
    else if (!/^https:\/\//i.test(url.trim())) errors.url = 'MCP 服务地址必须使用 HTTPS'
    if (authType === 'api_key' && !authKeyName.trim()) {
      errors['auth.key_name'] = '请填写 API Key 参数名'
    }
    if (authType === 'oauth2' && !clientId.trim()) {
      errors['auth.client_id'] = 'OAuth 2.0 需要填写 Client ID'
    }
    return errors
  }

  const buildAuth = (): Record<string, unknown> => {
    if (authType === 'none') return { type: 'none' }
    if (authType === 'api_key') {
      return {
        type: 'api_key',
        location: authLocation,
        key_name: authKeyName.trim(),
        ...(authValue.trim() ? { value: authValue } : {}),
      }
    }
    return {
      type: 'oauth2',
      client_id: clientId.trim(),
      ...(clientSecret.trim() ? { client_secret: clientSecret } : {}),
      ...(scopes.trim() ? { scopes: scopes.trim() } : {}),
    }
  }

  const submit = async (event?: FormEvent) => {
    event?.preventDefault()
    if (submittingRef.current) return
    const errors = validate()
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return
    submittingRef.current = true
    setSaving(true)
    setServerError(null)
    const normalizedName = name.normalize('NFC').trim()
    const normalizedDescription = description.trim() || null
    try {
      let saved: ResourceItem
      if (mode === 'create') {
        const body: ResourceCreateBody = {
          type: 'mcp',
          name: normalizedName,
          description: normalizedDescription,
          transport,
          url: url.trim(),
          auth: buildAuth() as never,
        }
        saved = await resourcesApi.create(body)
      } else {
        const body: ResourceUpdateBody = {
          name: normalizedName,
          description: normalizedDescription,
          mcp: {
            transport,
            url: url.trim(),
            auth: buildAuth() as never,
            tools: (mcp?.tools ?? []).map((tool) => ({
              name: tool.name,
              enabled: enabledTools[tool.name] ?? tool.enabled,
            })),
          },
        }
        saved = await resourcesApi.update(resource!.id, body, resource!.version)
      }
      onSaved(saved)
    } catch (error) {
      const nextErrors: Record<string, string> = {}
      for (const field of [
        'name',
        'description',
        'url',
        'transport',
        'auth.key_name',
        'auth.location',
        'auth.type',
        'auth.client_id',
        'auth.scopes',
        'mcp.tools',
      ]) {
        const message = resourceFieldError(error, field)
        if (message) nextErrors[field] = message
      }
      if (Object.keys(nextErrors).length > 0) {
        setFieldErrors(nextErrors)
      } else {
        setServerError(
          isVersionConflict(error)
            ? '资源已被其他操作修改，请刷新后重试'
            : errorMessage(
                error,
                mode === 'create' ? '创建失败，请稍后重试' : '保存失败，请稍后重试',
              ),
        )
      }
      submittingRef.current = false
      setSaving(false)
    }
  }

  const runConnectionTest = async () => {
    if (!resource || testing || saving) return
    setTesting(true)
    setActionMessage(null)
    try {
      const result = await resourcesApi.test(resource.id)
      const parts = [result.ok ? '连接测试通过' : '连接测试未通过']
      parts.push(`${result.duration_ms} ms`)
      if (result.server_name) parts.push(`服务：${result.server_name}`)
      if (typeof result.tools_count === 'number') parts.push(`工具 ${result.tools_count} 个`)
      if (result.error_code) parts.push(result.error_code)
      setActionMessage({ ok: result.ok, message: parts.join(' · ') })
      if (result.ok) onChanged?.()
    } catch (err) {
      setActionMessage({ ok: false, message: `连接测试失败：${errorMessage(err)}` })
    } finally {
      setTesting(false)
    }
  }

  const runRefreshTools = async () => {
    if (!resource || refreshing || saving) return
    setRefreshing(true)
    setActionMessage(null)
    try {
      const updated = await resourcesApi.refreshMcpTools(resource.id)
      const toolCount = updated.mcp?.tools?.length ?? 0
      setActionMessage({
        ok: true,
        message: `已刷新工具列表，共发现 ${toolCount} 个工具（重新打开弹窗可查看并逐项启用）。`,
      })
      onChanged?.()
    } catch (err) {
      setActionMessage({ ok: false, message: `刷新工具失败：${errorMessage(err)}` })
    } finally {
      setRefreshing(false)
    }
  }

  const startOAuth = async () => {
    if (!resource || startingOAuth || saving) return
    setStartingOAuth(true)
    setActionMessage(null)
    try {
      const started = await resourcesApi.startMcpOAuth(resource.id)
      setActionMessage({ ok: true, message: '已生成 OAuth 授权链接，正在前往授权页面…' })
      window.location.assign(started.authorization_url)
    } catch (err) {
      setActionMessage({ ok: false, message: `发起授权失败：${errorMessage(err)}` })
      setStartingOAuth(false)
    }
  }

  return (
    <Modal
      open={open}
      title={mode === 'create' ? '新建 MCP 服务' : `编辑 MCP 服务 · ${resource?.name ?? ''}`}
      description={
        mode === 'create'
          ? '登记外部 MCP 服务地址与鉴权方式；新建后为待连接状态，完成真实连接与授权后才能绑定到智能体。'
          : '修改端点或鉴权配置后会重置为待连接，并清除此前的工具缓存。'
      }
      onClose={close}
      busy={saving}
      size="lg"
      footer={
        <>
          {mode === 'edit' && resource && (
            <>
              <button
                type="button"
                className={cn(ui.btn, ui.btnGhost)}
                onClick={() => void runConnectionTest()}
                disabled={saving || testing}
              >
                {testing ? '测试中…' : '测试连接'}
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnGhost)}
                onClick={() => void runRefreshTools()}
                disabled={saving || refreshing}
              >
                {refreshing ? '刷新中…' : '刷新工具'}
              </button>
              {mcp?.auth_type === 'oauth2' && (
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnGhost)}
                  onClick={() => void startOAuth()}
                  disabled={saving || startingOAuth}
                >
                  {startingOAuth ? '跳转中…' : 'OAuth 授权'}
                </button>
              )}
            </>
          )}
          <button
            type="button"
            className={cn(ui.btn, ui.btnGhost)}
            onClick={close}
            disabled={saving}
          >
            取消
          </button>
          <button
            type="button"
            className={cn(ui.btn, ui.btnPrimary)}
            onClick={() => void submit()}
            disabled={saving}
          >
            {saving && <span className={ui.spinner} aria-hidden="true" />}
            {saving ? '保存中…' : mode === 'create' ? '创建 MCP 服务' : '保存修改'}
          </button>
        </>
      }
    >
      <form className={styles.modalForm} onSubmit={(event) => void submit(event)} noValidate>
        {mode === 'edit' && mcp && (
          <div className={styles.noticeBox}>
            <strong>连接状态：{mcpConnectionLabel(mcp.connection_status)}</strong>
            <p>
              MCP 服务固定为启用状态，连接状态由真实连接测试维护，不能手动启停或通过批量操作修改。
              {mcp.auth_type === 'oauth2' && ` OAuth 授权状态：${mcp.oauth_status}。`}
            </p>
          </div>
        )}

        <div className={ui.field}>
          <label className={ui.label} htmlFor="mcp-editor-name">
            服务名称 <span className={ui.required}>必填</span>
          </label>
          <input
            id="mcp-editor-name"
            className={cn(ui.input, fieldErrors.name && ui.inputError)}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setFieldErrors((prev) => ({ ...prev, name: '' }))
            }}
            placeholder="例如：内部知识检索服务"
            autoComplete="off"
            aria-label="MCP 服务名称"
            data-autofocus
          />
          {fieldErrors.name && (
            <p className={ui.error} role="alert">
              {fieldErrors.name}
            </p>
          )}
        </div>

        <div className={ui.field}>
          <label className={ui.label} htmlFor="mcp-editor-description">
            说明
          </label>
          <textarea
            id="mcp-editor-description"
            className={cn(ui.textarea, styles.descriptionTextarea)}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="选填，说明该 MCP 服务提供的能力"
            aria-label="MCP 服务说明"
          />
          {fieldErrors.description && (
            <p className={ui.error} role="alert">
              {fieldErrors.description}
            </p>
          )}
        </div>

        <div className={styles.authRow}>
          <div className={ui.field}>
            <label className={ui.label} htmlFor="mcp-editor-transport">
              传输方式
            </label>
            <select
              id="mcp-editor-transport"
              className={ui.select}
              value={transport}
              onChange={(event) => setTransport(event.target.value as McpTransport)}
              aria-label="MCP 传输方式"
            >
              <option value="streamable_http">Streamable HTTP</option>
              <option value="sse">SSE</option>
            </select>
          </div>
          <div className={ui.field}>
            <label className={ui.label} htmlFor="mcp-editor-auth-type">
              鉴权方式
            </label>
            <select
              id="mcp-editor-auth-type"
              className={ui.select}
              value={authType}
              onChange={(event) => {
                const next = event.target.value as McpAuthType
                setAuthType(next)
                if (next === 'api_key' && !authKeyName.trim()) setAuthKeyName('Authorization')
              }}
              aria-label="MCP 鉴权方式"
            >
              <option value="none">无需鉴权</option>
              <option value="api_key">API Key</option>
              <option value="oauth2">OAuth 2.0</option>
            </select>
          </div>
        </div>

        <div className={ui.field}>
          <label className={ui.label} htmlFor="mcp-editor-url">
            服务地址 <span className={ui.required}>必填</span>
          </label>
          <input
            id="mcp-editor-url"
            className={cn(ui.input, fieldErrors.url && ui.inputError)}
            value={url}
            onChange={(event) => {
              setUrl(event.target.value)
              setFieldErrors((prev) => ({ ...prev, url: '' }))
            }}
            placeholder="https://mcp.example.com/mcp"
            aria-label="MCP 服务地址"
          />
          {fieldErrors.url && (
            <p className={ui.error} role="alert">
              {fieldErrors.url}
            </p>
          )}
          <p className={ui.hint}>
            仅支持 HTTPS 公网地址，不允许在 URL 中携带凭据、IP 字面量或 localhost。
          </p>
        </div>

        {authType === 'api_key' && (
          <div className={styles.authCard}>
            <div className={styles.authRow}>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="mcp-editor-auth-location">
                  注入位置
                </label>
                <select
                  id="mcp-editor-auth-location"
                  className={ui.select}
                  value={authLocation}
                  onChange={(event) => setAuthLocation(event.target.value as 'header' | 'query')}
                  aria-label="MCP API Key 注入位置"
                >
                  <option value="header">请求头 Header</option>
                  <option value="query">查询参数 Query</option>
                </select>
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="mcp-editor-auth-key-name">
                  参数名
                </label>
                <input
                  id="mcp-editor-auth-key-name"
                  className={cn(ui.input, fieldErrors['auth.key_name'] && ui.inputError)}
                  value={authKeyName}
                  onChange={(event) => {
                    setAuthKeyName(event.target.value)
                    setFieldErrors((prev) => ({ ...prev, 'auth.key_name': '' }))
                  }}
                  placeholder="Authorization"
                  aria-label="MCP API Key 参数名"
                />
                {fieldErrors['auth.key_name'] && (
                  <p className={ui.error} role="alert">
                    {fieldErrors['auth.key_name']}
                  </p>
                )}
              </div>
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="mcp-editor-auth-value">
                API Key
                {mcp?.credential_configured && (
                  <span className={ui.hint}> · 已配置，留空保持不变</span>
                )}
              </label>
              <input
                id="mcp-editor-auth-value"
                type="password"
                className={ui.input}
                value={authValue}
                onChange={(event) => setAuthValue(event.target.value)}
                placeholder={
                  mcp?.credential_configured
                    ? '••••••••（留空不修改）'
                    : '输入 API Key（保存后不再回显）'
                }
                autoComplete="new-password"
                aria-label="MCP API Key"
              />
            </div>
          </div>
        )}

        {authType === 'oauth2' && (
          <div className={styles.authCard}>
            <div className={styles.authRow}>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="mcp-editor-client-id">
                  Client ID <span className={ui.required}>必填</span>
                </label>
                <input
                  id="mcp-editor-client-id"
                  className={cn(ui.input, fieldErrors['auth.client_id'] && ui.inputError)}
                  value={clientId}
                  onChange={(event) => {
                    setClientId(event.target.value)
                    setFieldErrors((prev) => ({ ...prev, 'auth.client_id': '' }))
                  }}
                  placeholder="OAuth 客户端 ID"
                  aria-label="OAuth Client ID"
                />
                {fieldErrors['auth.client_id'] && (
                  <p className={ui.error} role="alert">
                    {fieldErrors['auth.client_id']}
                  </p>
                )}
              </div>
              <div className={ui.field}>
                <label className={ui.label} htmlFor="mcp-editor-client-secret">
                  Client Secret
                </label>
                <input
                  id="mcp-editor-client-secret"
                  type="password"
                  className={ui.input}
                  value={clientSecret}
                  onChange={(event) => setClientSecret(event.target.value)}
                  placeholder={
                    mcp?.credential_configured ? '••••••••（留空不修改）' : '公共客户端可留空'
                  }
                  autoComplete="new-password"
                  aria-label="OAuth Client Secret"
                />
              </div>
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="mcp-editor-scopes">
                授权范围（Scopes）
              </label>
              <input
                id="mcp-editor-scopes"
                className={ui.input}
                value={scopes}
                onChange={(event) => setScopes(event.target.value)}
                placeholder="例如：read:tools"
                aria-label="OAuth Scopes"
              />
            </div>
            <p className={ui.hint}>
              保存后 OAuth 状态为待授权；需要完成真实 OAuth
              授权回调后才能连接并绑定到智能体。本页不会模拟授权结果。
            </p>
          </div>
        )}

        {mode === 'edit' && mcp && mcp.tools.length > 0 && (
          <div className={ui.field}>
            <span className={ui.label}>已发现工具（{mcp.tools.length} 个）</span>
            <div className={styles.mcpToolsList}>
              {mcp.tools.map((tool) => (
                <label key={tool.name} className={styles.mcpToolItem}>
                  <input
                    type="checkbox"
                    checked={enabledTools[tool.name] ?? tool.enabled}
                    onChange={(event) =>
                      setEnabledTools((prev) => ({
                        ...prev,
                        [tool.name]: event.target.checked,
                      }))
                    }
                  />
                  <span className={styles.mcpToolBody}>
                    <span className={styles.mcpToolName}>{tool.name}</span>
                    <span className={styles.mcpToolDesc}>{tool.description || '暂无说明'}</span>
                  </span>
                </label>
              ))}
            </div>
            <p className={ui.hint}>
              可控制已发现工具是否向智能体开放；修改端点或鉴权后缓存会被清空。
            </p>
          </div>
        )}

        {actionMessage && (
          <div className={styles.noticeBox} role="status" data-testid="mcp-action-result">
            <strong>{actionMessage.ok ? '操作结果' : '操作未完成'}</strong>
            <p>{actionMessage.message}</p>
          </div>
        )}
        {serverError && (
          <p className={ui.formError} role="alert">
            {serverError}
          </p>
        )}
      </form>
    </Modal>
  )
}
