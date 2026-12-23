import { useMemo, useRef, useState, type FormEvent } from 'react'
import {
  PROMPT_CONTENT_MAX_CHARS,
  RESOURCE_DESCRIPTION_MAX_CHARS,
  RESOURCE_NAME_MAX_CHARS,
  SKILL_CONTENT_MAX_CHARS,
} from '@agentstudio/contracts'
import { resourcesApi, type ResourceItem } from '../../api/endpoints'
import { errorMessage } from '../../lib/errors'
import { cn } from '../../lib/cn'
import { Modal } from '../../components/ui/modal'
import ui from '../../components/ui/ui.module.css'
import styles from './resources.module.css'
import {
  hasFormErrors,
  isVersionConflict,
  promptVariables,
  resourceFieldError,
  resourceLabel,
  resourceTabByType,
  validateResourceForm,
  type ResourceFormErrors,
  type ResourceFormValues,
  type ContentResourceType,
  type ResourceStatus,
} from './resources_utils'

interface ResourceEditorModalProps {
  open: boolean
  mode: 'create' | 'edit'
  resourceType: ContentResourceType
  resource: ResourceItem | null
  onClose: () => void
  onSaved: (resource: ResourceItem) => void
}

type FieldKey = keyof ResourceFormErrors

export function ResourceEditorModal({
  open,
  mode,
  resourceType,
  resource,
  onClose,
  onSaved,
}: ResourceEditorModalProps) {
  const tab = resourceTabByType(resourceType)
  const label = resourceLabel(resourceType)
  const maxContent = resourceType === 'skill' ? SKILL_CONTENT_MAX_CHARS : PROMPT_CONTENT_MAX_CHARS
  const [values, setValues] = useState<ResourceFormValues>({
    name: resource?.name ?? '',
    description: resource?.description ?? '',
    content: resource?.content ?? '',
    status: resource?.status ?? 'enabled',
  })
  const [errors, setErrors] = useState<ResourceFormErrors>({})
  const [touched, setTouched] = useState<Record<FieldKey, boolean>>({
    name: false,
    description: false,
    content: false,
  })
  const [serverError, setServerError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const submittingRef = useRef(false)

  const variables = useMemo(
    () => (resourceType === 'prompt' ? promptVariables(values.content) : []),
    [resourceType, values.content],
  )

  const close = () => {
    if (submittingRef.current) return
    onClose()
  }

  const setField = (field: FieldKey, raw: string) => {
    const next = { ...values, [field]: raw }
    setValues(next)
    setServerError(null)
    const nextErrors = validateResourceForm(resourceType, next)
    setErrors((prev) => {
      if (raw.trim().length > 0 || touched[field]) {
        return { ...prev, [field]: nextErrors[field] }
      }
      return { ...prev, [field]: undefined }
    })
  }

  const blurField = (field: FieldKey) => {
    setTouched((prev) => ({ ...prev, [field]: true }))
    const nextErrors = validateResourceForm(resourceType, values)
    setErrors((prev) => ({ ...prev, [field]: nextErrors[field] }))
  }

  const submit = async (event?: FormEvent) => {
    event?.preventDefault()
    if (submittingRef.current) return
    const nextErrors = validateResourceForm(resourceType, values)
    setErrors(nextErrors)
    setTouched({ name: true, description: true, content: true })
    if (hasFormErrors(nextErrors)) return

    submittingRef.current = true
    setSaving(true)
    setServerError(null)
    const normalizedName = values.name.normalize('NFC').trim()
    const normalizedDescription = values.description.trim() || null
    try {
      const saved =
        mode === 'create'
          ? await resourcesApi.create({
              type: resourceType,
              name: normalizedName,
              description: normalizedDescription,
              content: values.content,
            })
          : await resourcesApi.update(
              resource!.id,
              {
                name: normalizedName,
                description: normalizedDescription,
                content: values.content,
                status: values.status,
              },
              resource!.version,
            )
      onSaved(saved)
    } catch (error) {
      const nextFieldErrors: ResourceFormErrors = {
        name: resourceFieldError(error, 'name') ?? undefined,
        description: resourceFieldError(error, 'description') ?? undefined,
        content: resourceFieldError(error, 'content') ?? undefined,
      }
      setErrors(nextFieldErrors)
      const hasFieldErrors = Boolean(
        nextFieldErrors.name || nextFieldErrors.description || nextFieldErrors.content,
      )
      if (!hasFieldErrors) {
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

  return (
    <Modal
      open={open}
      title={mode === 'create' ? `新建${label}` : `编辑${label}`}
      description={
        mode === 'create'
          ? resourceType === 'prompt'
            ? '使用 {{变量}} 标记可替换内容，保存前会校验变量格式。'
            : '把可复用的执行步骤整理成技能，供智能体在对话中引用。'
          : `修改后立即对绑定的智能体生效；${label}名称在同类资源中唯一。`
      }
      onClose={close}
      busy={saving}
      size="lg"
      footer={
        <>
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
            {saving ? '保存中…' : mode === 'create' ? `创建${label}` : '保存修改'}
          </button>
        </>
      }
    >
      <form className={styles.modalForm} onSubmit={(event) => void submit(event)} noValidate>
        <div className={ui.field}>
          <div className={styles.labelRow}>
            <label className={ui.label} htmlFor="resource-editor-name">
              {label}名称 <span className={ui.required}>必填</span>
            </label>
            <span className={styles.counter} aria-hidden="true">
              {Array.from(values.name.trim()).length}/{RESOURCE_NAME_MAX_CHARS}
            </span>
          </div>
          <input
            id="resource-editor-name"
            className={cn(ui.input, errors.name && ui.inputError)}
            value={values.name}
            onChange={(event) => setField('name', event.target.value)}
            onBlur={() => blurField('name')}
            placeholder={resourceType === 'skill' ? '例如：需求拆解' : '例如：周报生成'}
            autoComplete="off"
            maxLength={RESOURCE_NAME_MAX_CHARS * 2}
            aria-label={`${label}名称`}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={
              errors.name ? 'resource-editor-name-error' : 'resource-editor-name-hint'
            }
            data-autofocus
          />
          {errors.name ? (
            <p id="resource-editor-name-error" className={ui.error} role="alert">
              {errors.name}
            </p>
          ) : (
            <p id="resource-editor-name-hint" className={ui.hint}>
              1–{RESOURCE_NAME_MAX_CHARS} 个字符，同类资源中名称不可重复
            </p>
          )}
        </div>

        <div className={ui.field}>
          <div className={styles.labelRow}>
            <label className={ui.label} htmlFor="resource-editor-description">
              说明
            </label>
            <span className={styles.counter} aria-hidden="true">
              {Array.from(values.description.trim()).length}/{RESOURCE_DESCRIPTION_MAX_CHARS}
            </span>
          </div>
          <textarea
            id="resource-editor-description"
            className={cn(
              ui.textarea,
              styles.descriptionTextarea,
              errors.description && ui.inputError,
            )}
            value={values.description}
            onChange={(event) => setField('description', event.target.value)}
            onBlur={() => blurField('description')}
            placeholder="选填，简要说明用途与适用场景"
            maxLength={RESOURCE_DESCRIPTION_MAX_CHARS * 2}
            aria-label={`${label}说明`}
            aria-invalid={errors.description ? true : undefined}
            aria-describedby={errors.description ? 'resource-editor-description-error' : undefined}
          />
          {errors.description && (
            <p id="resource-editor-description-error" className={ui.error} role="alert">
              {errors.description}
            </p>
          )}
        </div>

        <div className={ui.field}>
          <div className={styles.labelRow}>
            <label className={ui.label} htmlFor="resource-editor-content">
              {tab.contentLabel} <span className={ui.required}>必填</span>
            </label>
            <span className={styles.counter} aria-hidden="true">
              {Array.from(values.content).length}/{maxContent}
            </span>
          </div>
          {resourceType === 'prompt' && (
            <p id="resource-editor-content-hint" className={ui.hint}>
              使用 {'{{变量}}'} 作为占位符，例如 {'{{topic}}'}
              ；变量名仅支持字母、数字与下划线，不能以数字开头。
            </p>
          )}
          <textarea
            id="resource-editor-content"
            className={cn(ui.textarea, styles.contentTextarea, errors.content && ui.inputError)}
            value={values.content}
            onChange={(event) => setField('content', event.target.value)}
            onBlur={() => blurField('content')}
            placeholder={tab.contentPlaceholder}
            maxLength={maxContent * 2}
            aria-label={tab.contentLabel}
            aria-invalid={errors.content ? true : undefined}
            aria-describedby={
              errors.content
                ? 'resource-editor-content-error'
                : resourceType === 'prompt'
                  ? 'resource-editor-content-hint'
                  : undefined
            }
          />
          {errors.content && (
            <p id="resource-editor-content-error" className={ui.error} role="alert">
              {errors.content}
            </p>
          )}
          {resourceType === 'prompt' && !errors.content && values.content.trim().length > 0 && (
            <div className={styles.variablePreview} aria-live="polite">
              <span className={styles.variablePreviewLabel}>识别到的变量</span>
              {variables.length === 0 ? (
                <span className={ui.hint}>未使用变量，可直接作为固定提示词</span>
              ) : (
                <span className={styles.variableChips}>
                  {variables.map((variable) => (
                    <span
                      key={variable.name}
                      className={styles.variableChip}
                      aria-label={`${variable.name} 出现 ${variable.count} 次`}
                    >
                      {variable.name}
                      <span className={styles.variableCount} aria-hidden="true">
                        ×{variable.count}
                      </span>
                    </span>
                  ))}
                </span>
              )}
            </div>
          )}
        </div>

        {mode === 'edit' && (
          <div className={ui.field}>
            <label className={ui.label} htmlFor="resource-editor-status">
              状态
            </label>
            <select
              id="resource-editor-status"
              className={ui.select}
              value={values.status}
              onChange={(event) =>
                setValues((prev) => ({ ...prev, status: event.target.value as ResourceStatus }))
              }
              aria-label={`${label}状态`}
            >
              <option value="enabled">已启用</option>
              <option value="disabled">已停用</option>
            </select>
            <p className={ui.hint}>停用后不会被新的智能体绑定；已绑定的引用保持不变。</p>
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
