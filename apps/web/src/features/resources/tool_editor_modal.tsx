import { useRef, useState, type FormEvent } from 'react'
import { RESOURCE_DESCRIPTION_MAX_CHARS, RESOURCE_NAME_MAX_CHARS } from '@agentstudio/contracts'
import {
  resourcesApi,
  type ResourceCreateBody,
  type ResourceItem,
  type ResourceUpdateBody,
} from '../../api/endpoints'
import type { ToolDefinition, ToolDetail } from '../../api/api_types'
import { cn } from '../../lib/cn'
import { errorMessage } from '../../lib/errors'
import { Modal } from '../../components/ui/modal'
import ui from '../../components/ui/ui.module.css'
import styles from './resources.module.css'
import { isVersionConflict, resourceFieldError } from './resources_utils'

type ToolKind = ToolDetail['tool_kind']
type ToolMethod = NonNullable<ToolDefinition['method']>
type ToolAuthType = ToolDetail['auth_type']

interface ToolEditorModalProps {
  open: boolean
  mode: 'create' | 'edit'
  resource: ResourceItem | null
  onClose: () => void
  onSaved: (resource: ResourceItem) => void
  onChanged?: () => void
}

interface CustomToolRow {
  key: number
  name: string
  description: string
  method: ToolMethod
  path: string
  parametersText: string
}

const DEFAULT_PARAMETERS = '{\n  "type": "object",\n  "properties": {}\n}'
const TOOL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

const KIND_OPTIONS: Array<{ value: ToolKind; label: string; description: string }> = [
  { value: 'builtin', label: '内置工具', description: '网页搜索，由平台提供执行能力' },
  { value: 'sandbox', label: '沙箱工具', description: '在隔离沙箱中运行 Python / Node 代码' },
  {
    value: 'http_api',
    label: 'OpenAPI 工具',
    description: '粘贴或从 HTTPS 地址导入 OpenAPI / Swagger',
  },
  { value: 'custom', label: '自定义工具', description: '手工声明 HTTP 路径与参数结构' },
]

function kindLabel(kind: ToolKind): string {
  return KIND_OPTIONS.find((item) => item.value === kind)?.label ?? kind
}

function initialRows(tool: ToolDetail | null): CustomToolRow[] {
  if (!tool || tool.tool_kind !== 'custom' || tool.tool_definitions.length === 0) {
    return [
      {
        key: 1,
        name: '',
        description: '',
        method: 'GET',
        path: '/',
        parametersText: DEFAULT_PARAMETERS,
      },
    ]
  }
  return tool.tool_definitions.map((item, index) => ({
    key: index + 1,
    name: item.name,
    description: item.description,
    method: item.method ?? 'GET',
    path: item.path ?? '/',
    parametersText: JSON.stringify(
      item.parameters_schema ?? JSON.parse(DEFAULT_PARAMETERS),
      null,
      2,
    ),
  }))
}

export function ToolEditorModal({
  open,
  mode,
  resource,
  onClose,
  onSaved,
  onChanged,
}: ToolEditorModalProps) {
  const tool = resource?.tool ?? null
  const readonlyKind = mode === 'edit' ? (tool?.tool_kind ?? 'custom') : null
  const [kind, setKind] = useState<ToolKind>(tool?.tool_kind ?? 'builtin')
  const [name, setName] = useState(resource?.name ?? '')
  const [description, setDescription] = useState(resource?.description ?? '')
  const [status, setStatus] = useState<'enabled' | 'disabled'>(resource?.status ?? 'enabled')
  const [sourceMode, setSourceMode] = useState<'paste' | 'url'>(
    tool?.source_type === 'openapi_url' ? 'url' : 'paste',
  )
  const [schemaText, setSchemaText] = useState('')
  const [sourceUrl, setSourceUrl] = useState(
    tool?.source_type === 'openapi_url' ? (tool.source_url ?? '') : '',
  )
  const [baseUrl, setBaseUrl] = useState(
    tool?.base_url ?? (tool?.tool_kind === 'http_api' || tool?.tool_kind === 'custom' ? '' : ''),
  )
  const [authType, setAuthType] = useState<ToolAuthType>(tool?.auth_type ?? 'api_key')
  const [authLocation, setAuthLocation] = useState<'header' | 'query'>(
    tool?.auth_location === 'query' ? 'query' : 'header',
  )
  const [authKeyName, setAuthKeyName] = useState(
    tool?.auth_key_name ?? (tool?.auth_type === 'bearer' ? 'Authorization' : 'X-API-Key'),
  )
  const [authValue, setAuthValue] = useState('')
  const [rows, setRows] = useState<CustomToolRow[]>(() => initialRows(tool))
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [sandboxTestLanguage, setSandboxTestLanguage] = useState<'python3.12' | 'node26'>(
    'python3.12',
  )
  const [sandboxTestCode, setSandboxTestCode] = useState('print("hello from sandbox")')
  const submittingRef = useRef(false)
  const rowSequence = useRef(rows.length)

  const effectiveKind = readonlyKind ?? kind
  const authLocked = effectiveKind === 'builtin' || effectiveKind === 'sandbox'

  const close = () => {
    if (submittingRef.current) return
    onClose()
  }

  const addRow = () => {
    rowSequence.current += 1
    setRows((prev) => [
      ...prev,
      {
        key: rowSequence.current,
        name: '',
        description: '',
        method: 'GET',
        path: '/',
        parametersText: DEFAULT_PARAMETERS,
      },
    ])
  }

  const updateRow = (key: number, patch: Partial<CustomToolRow>) => {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  const removeRow = (key: number) => {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((row) => row.key !== key)))
  }

  const validate = (): {
    errors: Record<string, string>
    definitions: ToolDefinitionInputLike[]
  } => {
    const errors: Record<string, string> = {}
    const normalizedName = name.normalize('NFC').trim()
    if (!normalizedName) errors.name = '请输入工具名称'
    else if (Array.from(normalizedName).length > RESOURCE_NAME_MAX_CHARS) {
      errors.name = `名称不能超过 ${RESOURCE_NAME_MAX_CHARS} 个字符`
    }
    if (Array.from(description.trim()).length > RESOURCE_DESCRIPTION_MAX_CHARS) {
      errors.description = `说明不能超过 ${RESOURCE_DESCRIPTION_MAX_CHARS} 个字符`
    }
    const definitions: ToolDefinitionInputLike[] = []
    if (effectiveKind === 'http_api') {
      if (mode === 'create') {
        if (sourceMode === 'paste' && schemaText.trim().length === 0) {
          errors.schema_text = '请粘贴 OpenAPI / Swagger 文档内容'
        }
        if (sourceMode === 'url') {
          const value = sourceUrl.trim()
          if (!value) errors.source_url = '请填写 OpenAPI 文档 HTTPS 地址'
          else if (!/^https:\/\//i.test(value)) {
            errors.source_url = '文档地址必须使用 HTTPS'
          }
        }
      }
      if (baseUrl.trim() && !/^https:\/\//i.test(baseUrl.trim())) {
        errors.base_url = 'Base URL 必须使用 HTTPS'
      }
    }
    if (effectiveKind === 'custom') {
      if (!/^https:\/\//i.test(baseUrl.trim())) errors.base_url = '请填写 HTTPS Base URL'
      if (rows.length === 0) errors.tools = '至少添加一个工具'
      rows.forEach((row, index) => {
        const rowName = row.name.trim()
        if (!TOOL_NAME_RE.test(rowName)) {
          errors[`tools.${index}.name`] = '工具名需以字母或下划线开头，仅含字母、数字与下划线'
        }
        if (!row.description.trim()) errors[`tools.${index}.description`] = '请填写工具说明'
        if (!row.path.trim().startsWith('/')) {
          errors[`tools.${index}.path`] = '路径必须以 / 开头'
        }
        let schema: unknown = undefined
        try {
          schema = JSON.parse(row.parametersText)
        } catch {
          errors[`tools.${index}.parameters_schema`] = '参数 Schema 不是有效 JSON'
        }
        if (schema !== undefined) {
          if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
            errors[`tools.${index}.parameters_schema`] = '参数 Schema 必须是 JSON 对象'
          } else {
            definitions.push({
              name: rowName,
              description: row.description.trim(),
              method: row.method,
              path: row.path.trim(),
              parameters_schema: schema as Record<string, unknown>,
            })
          }
        }
      })
    }
    if (authType === 'api_key' && !authKeyName.trim()) {
      errors['auth.key_name'] = '请填写 API Key 注入的 Header 或参数名'
    }
    return { errors, definitions }
  }

  const buildAuth = (): Record<string, unknown> => {
    if (effectiveKind === 'sandbox' || authType === 'none') return { type: 'none' }
    if (effectiveKind === 'builtin') {
      return {
        type: 'api_key',
        location: 'header',
        key_name: 'X-API-Key',
        ...(authValue.trim() ? { value: authValue } : {}),
      }
    }
    if (authType === 'bearer') {
      return { type: 'bearer', ...(authValue.trim() ? { value: authValue } : {}) }
    }
    return {
      type: 'api_key',
      location: authLocation,
      key_name: authKeyName.trim(),
      ...(authValue.trim() ? { value: authValue } : {}),
    }
  }

  const submit = async (event?: FormEvent) => {
    event?.preventDefault()
    if (submittingRef.current) return
    const { errors, definitions } = validate()
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return
    submittingRef.current = true
    setSaving(true)
    setServerError(null)
    const normalizedName = name.normalize('NFC').trim()
    const normalizedDescription = description.trim() || null
    const normalizedBaseUrl = baseUrl.trim()
    try {
      let saved: ResourceItem
      if (mode === 'create') {
        const body: Record<string, unknown> = {
          type: 'tool',
          name: normalizedName,
          description: normalizedDescription,
          tool_kind: kind,
          auth: buildAuth(),
        }
        if (kind === 'builtin') {
          body.source_type = 'template'
          body.builtin_adapter = 'web_search'
        } else if (kind === 'sandbox') {
          body.source_type = 'template'
          body.builtin_adapter = 'code_runner'
        } else if (kind === 'http_api') {
          body.source_type = sourceMode === 'url' ? 'openapi_url' : 'openapi_paste'
          if (sourceMode === 'url') body.source_url = sourceUrl.trim()
          else body.schema_text = schemaText
          if (normalizedBaseUrl) body.base_url = normalizedBaseUrl
        } else {
          body.source_type = 'manual'
          body.base_url = normalizedBaseUrl
          body.tools = definitions
        }
        saved = await resourcesApi.create(body as unknown as ResourceCreateBody)
      } else {
        const toolPatch: Record<string, unknown> = { auth: buildAuth() }
        if (effectiveKind === 'http_api' || effectiveKind === 'custom') {
          if (normalizedBaseUrl) toolPatch.base_url = normalizedBaseUrl
        }
        if (effectiveKind === 'custom') toolPatch.tools = definitions
        const body: ResourceUpdateBody = {
          name: normalizedName,
          description: normalizedDescription,
          status,
          tool: toolPatch,
        } as ResourceUpdateBody
        saved = await resourcesApi.update(resource!.id, body, resource!.version)
      }
      onSaved(saved)
    } catch (error) {
      const nextErrors: Record<string, string> = {}
      for (const field of [
        'name',
        'description',
        'base_url',
        'source_url',
        'schema_text',
        'tools',
        'auth.value',
        'auth.key_name',
        'auth.location',
        'auth.type',
      ]) {
        const message = resourceFieldError(error, field)
        if (message) nextErrors[field] = message
      }
      if (Object.keys(nextErrors).length === 0 && error instanceof Error) {
        const generic = errorMessage(error, '')
        if (/字段|参数|配置|校验|文档|URL|Schema|鉴权|凭据|工具/.test(generic)) {
          setServerError(generic)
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
      } else if (Object.keys(nextErrors).length > 0) {
        setFieldErrors(nextErrors)
      } else {
        setServerError(mode === 'create' ? '创建失败，请稍后重试' : '保存失败，请稍后重试')
      }
      submittingRef.current = false
      setSaving(false)
    }
  }

  const runTest = async (action: 'connection' | 'call') => {
    if (!resource || testing || saving) return
    if (action === 'call' && effectiveKind === 'sandbox' && !sandboxTestCode.trim()) {
      setTestResult({ ok: false, message: '请输入测试代码后再发起测试调用' })
      return
    }
    setTesting(true)
    setTestResult(null)
    try {
      const definition = tool?.tool_definitions[0]
      const testArguments =
        effectiveKind === 'sandbox' ? { language: sandboxTestLanguage, code: sandboxTestCode } : {}
      const result =
        action === 'call'
          ? await resourcesApi.testTool(resource.id, {
              tool_name: definition?.name ?? 'web_search',
              arguments: testArguments,
            })
          : await resourcesApi.testTool(resource.id, {})
      const parts = [result.ok ? '测试通过' : '测试失败']
      parts.push(`${result.duration_ms} ms`)
      if (typeof result.tools_count === 'number') parts.push(`工具 ${result.tools_count} 个`)
      if (result.summary) parts.push(result.summary)
      if (result.error_code) parts.push(result.error_code)
      setTestResult({ ok: result.ok, message: parts.join(' · ') })
      if (result.ok) onChanged?.()
    } catch (err) {
      setTestResult({ ok: false, message: `测试失败：${errorMessage(err)}` })
    } finally {
      setTesting(false)
    }
  }

  return (
    <Modal
      open={open}
      title={mode === 'create' ? '新建工具' : `编辑工具 · ${kindLabel(effectiveKind)}`}
      description={
        mode === 'create'
          ? '按真实协议登记工具配置；凭据加密保存，保存后不会回显明文。'
          : '修改鉴权或端点后连接状态会回到待测试，需重新验证可用性。'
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
                onClick={() => void runTest('connection')}
                disabled={saving || testing}
              >
                {testing ? '测试中…' : '测试连接'}
              </button>
              <button
                type="button"
                className={cn(ui.btn, ui.btnGhost)}
                onClick={() => void runTest('call')}
                disabled={saving || testing}
              >
                测试调用
              </button>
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
            {saving ? '保存中…' : mode === 'create' ? '创建工具' : '保存修改'}
          </button>
        </>
      }
    >
      <form className={styles.modalForm} onSubmit={(event) => void submit(event)} noValidate>
        <div className={ui.field}>
          <label className={ui.label} htmlFor="tool-editor-name">
            工具名称 <span className={ui.required}>必填</span>
          </label>
          <input
            id="tool-editor-name"
            className={cn(ui.input, fieldErrors.name && ui.inputError)}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setFieldErrors((prev) => ({ ...prev, name: '' }))
            }}
            placeholder="例如：网页搜索"
            autoComplete="off"
            aria-label="工具名称"
            data-autofocus
          />
          {fieldErrors.name && (
            <p className={ui.error} role="alert">
              {fieldErrors.name}
            </p>
          )}
        </div>

        <div className={ui.field}>
          <label className={ui.label} htmlFor="tool-editor-description">
            说明
          </label>
          <textarea
            id="tool-editor-description"
            className={cn(ui.textarea, styles.descriptionTextarea)}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="选填，说明用途与适用场景"
            aria-label="工具说明"
          />
          {fieldErrors.description && (
            <p className={ui.error} role="alert">
              {fieldErrors.description}
            </p>
          )}
        </div>

        {mode === 'create' ? (
          <div className={ui.field}>
            <span className={ui.label}>工具类型</span>
            <div className={styles.kindGrid} role="radiogroup" aria-label="工具类型">
              {KIND_OPTIONS.map((option) => (
                <label
                  key={option.value}
                  className={cn(
                    styles.kindOption,
                    kind === option.value && styles.kindOptionActive,
                  )}
                >
                  <input
                    type="radio"
                    name="tool-kind"
                    value={option.value}
                    checked={kind === option.value}
                    onChange={() => {
                      setKind(option.value)
                      setFieldErrors({})
                      if (option.value === 'builtin') {
                        setAuthType('api_key')
                        setAuthKeyName('X-API-Key')
                      } else if (option.value === 'sandbox') {
                        setAuthType('none')
                      } else if (authType === 'api_key' && !tool) {
                        setAuthType('none')
                      }
                    }}
                  />
                  <span className={styles.kindOptionTitle}>{option.label}</span>
                  <span className={styles.kindOptionDesc}>{option.description}</span>
                </label>
              ))}
            </div>
          </div>
        ) : (
          <div className={styles.readonlyBox}>
            <span className={styles.readonlyLabel}>工具类型</span>
            <span className={styles.readonlyValue}>{kindLabel(effectiveKind)}</span>
            <span className={ui.hint}>工具类型创建后不可修改</span>
          </div>
        )}

        {effectiveKind === 'builtin' && (
          <div className={styles.noticeBox}>
            <strong>内置网页搜索</strong>
            <p>
              使用平台内置 web_search 适配器，固定使用 API Key 注入 X-API-Key 请求头。
              未配置凭据时工具会保存为已停用，配置凭据后可在编辑中启用。
            </p>
          </div>
        )}

        {effectiveKind === 'sandbox' && (
          <div className={styles.noticeBox}>
            <strong>代码沙箱</strong>
            <p>
              提供固定 run_code 工具，支持 python3.12 与 node26，运行具有副作用风险（side_effect），
              不需要配置外部鉴权凭据。
            </p>
          </div>
        )}

        {effectiveKind === 'http_api' && (
          <>
            {mode === 'create' && (
              <div className={ui.field}>
                <span className={ui.label}>OpenAPI 文档来源</span>
                <div className={styles.segmented} role="group" aria-label="OpenAPI 文档来源">
                  <button
                    type="button"
                    className={cn(styles.segment, sourceMode === 'paste' && styles.segmentActive)}
                    aria-pressed={sourceMode === 'paste'}
                    onClick={() => setSourceMode('paste')}
                  >
                    粘贴文档
                  </button>
                  <button
                    type="button"
                    className={cn(styles.segment, sourceMode === 'url' && styles.segmentActive)}
                    aria-pressed={sourceMode === 'url'}
                    onClick={() => setSourceMode('url')}
                  >
                    文档地址
                  </button>
                </div>
                {sourceMode === 'paste' ? (
                  <>
                    <textarea
                      className={cn(
                        ui.textarea,
                        styles.schemaTextarea,
                        fieldErrors.schema_text && ui.inputError,
                      )}
                      value={schemaText}
                      onChange={(event) => {
                        setSchemaText(event.target.value)
                        setFieldErrors((prev) => ({ ...prev, schema_text: '' }))
                      }}
                      placeholder="粘贴 OpenAPI 3.x 或 Swagger 2.0 文档（JSON / YAML）"
                      aria-label="OpenAPI 文档内容"
                    />
                    {fieldErrors.schema_text && (
                      <p className={ui.error} role="alert">
                        {fieldErrors.schema_text}
                      </p>
                    )}
                    <p className={ui.hint}>
                      原文不超过 512 KB、操作不超过 50 个、单个 Schema 不超过 32 KB、总定义不超过
                      128 KB；不支持外部 $ref。
                    </p>
                  </>
                ) : (
                  <>
                    <input
                      className={cn(ui.input, fieldErrors.source_url && ui.inputError)}
                      value={sourceUrl}
                      onChange={(event) => {
                        setSourceUrl(event.target.value)
                        setFieldErrors((prev) => ({ ...prev, source_url: '' }))
                      }}
                      placeholder="https://example.com/openapi.json"
                      aria-label="OpenAPI 文档地址"
                    />
                    {fieldErrors.source_url && (
                      <p className={ui.error} role="alert">
                        {fieldErrors.source_url}
                      </p>
                    )}
                    <p className={ui.hint}>
                      平台将实时请求该 HTTPS 地址并解析文档；内网地址、localhost 与 IP
                      字面量会被拒绝。
                    </p>
                  </>
                )}
              </div>
            )}
            {mode === 'edit' && (
              <div className={styles.noticeBox}>
                <strong>已导入 OpenAPI 文档</strong>
                <p>
                  来源：{tool?.source_type === 'openapi_url' ? '文档地址' : '粘贴原文'}
                  {tool?.source_url ? ` · ${tool.source_url}` : ''}
                  {' · '}已识别 {tool?.tool_definitions.length ?? 0} 个操作
                </p>
              </div>
            )}
            <div className={ui.field}>
              <label className={ui.label} htmlFor="tool-editor-base-url">
                Base URL
              </label>
              <input
                id="tool-editor-base-url"
                className={cn(ui.input, fieldErrors.base_url && ui.inputError)}
                value={baseUrl}
                onChange={(event) => {
                  setBaseUrl(event.target.value)
                  setFieldErrors((prev) => ({ ...prev, base_url: '' }))
                }}
                placeholder="留空则使用文档中的 servers / host"
                aria-label="工具 Base URL"
              />
              {fieldErrors.base_url && (
                <p className={ui.error} role="alert">
                  {fieldErrors.base_url}
                </p>
              )}
            </div>
          </>
        )}

        {effectiveKind === 'custom' && (
          <>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="tool-editor-custom-base-url">
                Base URL <span className={ui.required}>必填</span>
              </label>
              <input
                id="tool-editor-custom-base-url"
                className={cn(ui.input, fieldErrors.base_url && ui.inputError)}
                value={baseUrl}
                onChange={(event) => {
                  setBaseUrl(event.target.value)
                  setFieldErrors((prev) => ({ ...prev, base_url: '' }))
                }}
                placeholder="https://api.example.com"
                aria-label="工具 Base URL"
              />
              {fieldErrors.base_url && (
                <p className={ui.error} role="alert">
                  {fieldErrors.base_url}
                </p>
              )}
              <p className={ui.hint}>仅支持 HTTPS 公网域名，不允许 IP 字面量或 localhost。</p>
            </div>
            <div className={ui.field}>
              <div className={styles.labelRow}>
                <span className={ui.label}>
                  工具定义 <span className={ui.required}>至少 1 个</span>
                </span>
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                  onClick={addRow}
                >
                  添加工具
                </button>
              </div>
              <div className={styles.toolRows}>
                {rows.map((row, index) => (
                  <div key={row.key} className={styles.toolRow}>
                    <div className={styles.toolRowGrid}>
                      <div className={ui.field}>
                        <label className={ui.label} htmlFor={`tool-row-name-${row.key}`}>
                          名称
                        </label>
                        <input
                          id={`tool-row-name-${row.key}`}
                          className={cn(
                            ui.input,
                            fieldErrors[`tools.${index}.name`] && ui.inputError,
                          )}
                          value={row.name}
                          onChange={(event) => updateRow(row.key, { name: event.target.value })}
                          placeholder="get_weather"
                          aria-label={`工具 ${index + 1} 名称`}
                        />
                        {fieldErrors[`tools.${index}.name`] && (
                          <p className={ui.error} role="alert">
                            {fieldErrors[`tools.${index}.name`]}
                          </p>
                        )}
                      </div>
                      <div className={ui.field}>
                        <label className={ui.label} htmlFor={`tool-row-method-${row.key}`}>
                          方法
                        </label>
                        <select
                          id={`tool-row-method-${row.key}`}
                          className={ui.select}
                          value={row.method}
                          onChange={(event) =>
                            updateRow(row.key, { method: event.target.value as ToolMethod })
                          }
                          aria-label={`工具 ${index + 1} 方法`}
                        >
                          {['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].map((method) => (
                            <option key={method} value={method}>
                              {method}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className={ui.field}>
                        <label className={ui.label} htmlFor={`tool-row-path-${row.key}`}>
                          路径
                        </label>
                        <input
                          id={`tool-row-path-${row.key}`}
                          className={cn(
                            ui.input,
                            fieldErrors[`tools.${index}.path`] && ui.inputError,
                          )}
                          value={row.path}
                          onChange={(event) => updateRow(row.key, { path: event.target.value })}
                          placeholder="/weather"
                          aria-label={`工具 ${index + 1} 路径`}
                        />
                        {fieldErrors[`tools.${index}.path`] && (
                          <p className={ui.error} role="alert">
                            {fieldErrors[`tools.${index}.path`]}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className={ui.field}>
                      <label className={ui.label} htmlFor={`tool-row-desc-${row.key}`}>
                        说明
                      </label>
                      <input
                        id={`tool-row-desc-${row.key}`}
                        className={cn(
                          ui.input,
                          fieldErrors[`tools.${index}.description`] && ui.inputError,
                        )}
                        value={row.description}
                        onChange={(event) =>
                          updateRow(row.key, { description: event.target.value })
                        }
                        placeholder="向模型说明该工具的能力与使用时机"
                        aria-label={`工具 ${index + 1} 说明`}
                      />
                      {fieldErrors[`tools.${index}.description`] && (
                        <p className={ui.error} role="alert">
                          {fieldErrors[`tools.${index}.description`]}
                        </p>
                      )}
                    </div>
                    <div className={ui.field}>
                      <label className={ui.label} htmlFor={`tool-row-schema-${row.key}`}>
                        参数 Schema（JSON 对象）
                      </label>
                      <textarea
                        id={`tool-row-schema-${row.key}`}
                        className={cn(
                          ui.textarea,
                          styles.schemaTextarea,
                          fieldErrors[`tools.${index}.parameters_schema`] && ui.inputError,
                        )}
                        value={row.parametersText}
                        onChange={(event) =>
                          updateRow(row.key, { parametersText: event.target.value })
                        }
                        aria-label={`工具 ${index + 1} 参数 Schema`}
                      />
                      {fieldErrors[`tools.${index}.parameters_schema`] && (
                        <p className={ui.error} role="alert">
                          {fieldErrors[`tools.${index}.parameters_schema`]}
                        </p>
                      )}
                    </div>
                    <div className={styles.toolRowFooter}>
                      <span className={ui.hint}>
                        {row.method === 'GET' || row.method === 'HEAD'
                          ? '只读工具（read_only）'
                          : '有副作用工具（side_effect）'}
                      </span>
                      <button
                        type="button"
                        className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                        onClick={() => removeRow(row.key)}
                        disabled={rows.length <= 1}
                      >
                        移除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              {fieldErrors.tools && (
                <p className={ui.error} role="alert">
                  {fieldErrors.tools}
                </p>
              )}
              <p className={ui.hint}>
                单个 Schema 不超过 32 KB，工具总数不超过 50，总定义不超过 128 KB。
              </p>
            </div>
          </>
        )}

        {!authLocked && mode === 'create' && (
          <div className={ui.field}>
            <label className={ui.label} htmlFor="tool-editor-auth-type">
              鉴权方式
            </label>
            <select
              id="tool-editor-auth-type"
              className={ui.select}
              value={authType}
              onChange={(event) => {
                const next = event.target.value as ToolAuthType
                setAuthType(next)
                if (next === 'bearer') setAuthKeyName('Authorization')
                else if (authKeyName === 'Authorization') setAuthKeyName('X-API-Key')
              }}
              aria-label="工具鉴权方式"
            >
              <option value="none">无需鉴权</option>
              <option value="api_key">API Key</option>
              <option value="bearer">Bearer Token</option>
            </select>
          </div>
        )}

        {!authLocked && mode === 'edit' && (
          <div className={ui.field}>
            <label className={ui.label} htmlFor="tool-editor-auth-type">
              鉴权方式
            </label>
            <select
              id="tool-editor-auth-type"
              className={ui.select}
              value={authType}
              onChange={(event) => {
                const next = event.target.value as ToolAuthType
                setAuthType(next)
                if (next === 'bearer') setAuthKeyName('Authorization')
                else if (authKeyName === 'Authorization') setAuthKeyName('X-API-Key')
              }}
              aria-label="工具鉴权方式"
            >
              <option value="none">无需鉴权</option>
              <option value="api_key">API Key</option>
              <option value="bearer">Bearer Token</option>
            </select>
          </div>
        )}

        {(authLocked || authType !== 'none') && (
          <div className={styles.authCard}>
            {effectiveKind === 'builtin' && (
              <p className={ui.hint}>固定使用 API Key 注入 Header：X-API-Key</p>
            )}
            {effectiveKind !== 'builtin' && authType === 'api_key' && (
              <div className={styles.authRow}>
                <div className={ui.field}>
                  <label className={ui.label} htmlFor="tool-editor-auth-location">
                    注入位置
                  </label>
                  <select
                    id="tool-editor-auth-location"
                    className={ui.select}
                    value={authLocation}
                    onChange={(event) => setAuthLocation(event.target.value as 'header' | 'query')}
                    aria-label="API Key 注入位置"
                  >
                    <option value="header">请求头 Header</option>
                    <option value="query">查询参数 Query</option>
                  </select>
                </div>
                <div className={ui.field}>
                  <label className={ui.label} htmlFor="tool-editor-auth-key-name">
                    参数名
                  </label>
                  <input
                    id="tool-editor-auth-key-name"
                    className={cn(ui.input, fieldErrors['auth.key_name'] && ui.inputError)}
                    value={authKeyName}
                    onChange={(event) => {
                      setAuthKeyName(event.target.value)
                      setFieldErrors((prev) => ({ ...prev, 'auth.key_name': '' }))
                    }}
                    placeholder={authLocation === 'query' ? 'api_key' : 'X-API-Key'}
                    aria-label="API Key 参数名"
                  />
                  {fieldErrors['auth.key_name'] && (
                    <p className={ui.error} role="alert">
                      {fieldErrors['auth.key_name']}
                    </p>
                  )}
                </div>
              </div>
            )}
            <div className={ui.field}>
              <label className={ui.label} htmlFor="tool-editor-auth-value">
                {authType === 'bearer' || effectiveKind === 'builtin'
                  ? 'API Key / Token'
                  : 'API Key'}
                {tool?.credential_configured && (
                  <span className={ui.hint}> · 已配置，留空保持不变</span>
                )}
              </label>
              <input
                id="tool-editor-auth-value"
                type="password"
                className={cn(ui.input, fieldErrors['auth.value'] && ui.inputError)}
                value={authValue}
                onChange={(event) => {
                  setAuthValue(event.target.value)
                  setFieldErrors((prev) => ({ ...prev, 'auth.value': '' }))
                }}
                placeholder={
                  tool?.credential_configured
                    ? '••••••••（留空不修改）'
                    : '输入凭据（保存后不再回显）'
                }
                autoComplete="new-password"
                aria-label="工具凭据"
              />
              {fieldErrors['auth.value'] && (
                <p className={ui.error} role="alert">
                  {fieldErrors['auth.value']}
                </p>
              )}
              <p className={ui.hint}>
                凭据经平台 KMS 信封加密存储，仅在调用工具时解密使用，不会被导出或回显。
              </p>
            </div>
          </div>
        )}

        {mode === 'edit' && effectiveKind === 'sandbox' && (
          <div className={styles.noticeBox} data-testid="sandbox-test-args">
            <strong>测试调用参数</strong>
            <p>
              沙箱工具通过“测试调用”真实启动一次性隔离实例并返回
              stdout/stderr；以下参数仅用于测试，不会保存为工具配置。
            </p>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="sandbox-test-language">
                运行语言
              </label>
              <select
                id="sandbox-test-language"
                className={ui.select}
                value={sandboxTestLanguage}
                onChange={(event) =>
                  setSandboxTestLanguage(event.target.value as 'python3.12' | 'node26')
                }
                aria-label="沙箱测试语言"
              >
                <option value="python3.12">Python 3.12</option>
                <option value="node26">Node.js 26</option>
              </select>
            </div>
            <div className={ui.field}>
              <label className={ui.label} htmlFor="sandbox-test-code">
                测试代码
              </label>
              <textarea
                id="sandbox-test-code"
                className={cn(ui.textarea, styles.schemaTextarea)}
                value={sandboxTestCode}
                onChange={(event) => setSandboxTestCode(event.target.value)}
                aria-label="沙箱测试代码"
                maxLength={32768}
              />
            </div>
          </div>
        )}

        {mode === 'edit' && (
          <div className={ui.field}>
            <label className={ui.label} htmlFor="tool-editor-status">
              状态
            </label>
            <select
              id="tool-editor-status"
              className={ui.select}
              value={status}
              onChange={(event) => setStatus(event.target.value as 'enabled' | 'disabled')}
              aria-label="工具状态"
            >
              <option value="enabled">已启用</option>
              <option value="disabled">已停用</option>
            </select>
            <p className={ui.hint}>需要鉴权的工具在配置凭据前无法启用。</p>
          </div>
        )}

        {testResult && (
          <div className={styles.noticeBox} role="status" data-testid="tool-test-result">
            <strong>{testResult.ok ? '测试结果：通过' : '测试结果：未通过'}</strong>
            <p>{testResult.message}</p>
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

interface ToolDefinitionInputLike {
  name: string
  description: string
  method: ToolMethod
  path: string
  parameters_schema: Record<string, unknown>
}
