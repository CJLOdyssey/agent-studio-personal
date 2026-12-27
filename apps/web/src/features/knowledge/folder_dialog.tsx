import { useId, useRef, useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { kbApi, type KBFolder } from '../../api/endpoints'
import { ApiError } from '../../auth_store'
import { Modal } from '../../components/ui/modal'
import { Icon } from '../../components/ui/icon'
import { cn } from '../../lib/cn'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { kbErrorText } from './knowledge_utils'
import { ICON_SIZE } from '../../lib/icon_size'

interface FolderDialogProps {
  folder?: KBFolder | null
  onClose: () => void
  onSaved: (folder: KBFolder, mode: 'create' | 'edit') => void
}

type FolderFieldErrors = Partial<Record<'name' | 'description', string>>

export function FolderDialog({ folder = null, onClose, onSaved }: FolderDialogProps) {
  const ids = useId()
  const nameRef = useRef<HTMLInputElement>(null)
  const editing = Boolean(folder)
  const [name, setName] = useState(folder?.name ?? '')
  const [description, setDescription] = useState(folder?.description ?? '')
  const [fieldErrors, setFieldErrors] = useState<FolderFieldErrors>({})
  const [generalError, setGeneralError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: (body: { name: string; description: string | null }) =>
      folder ? kbApi.updateFolder(folder.id, body) : kbApi.createFolder(body),
    onMutate: () => {
      setFieldErrors({})
      setGeneralError(null)
    },
    onSuccess: (saved) => {
      onSaved(saved, editing ? 'edit' : 'create')
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'CONFLICT') {
        setFieldErrors({ name: '文件夹名称已存在，请更换后重试' })
        nameRef.current?.focus()
        return
      }
      setGeneralError(kbErrorText(error, '保存文件夹失败，请稍后重试'))
    },
  })

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (mutation.isPending) return
    const trimmedName = name.trim()
    const errors: FolderFieldErrors = {}
    if (!trimmedName) errors.name = '请输入文件夹名称'
    else if (Array.from(trimmedName).length > 100) errors.name = '文件夹名称不能超过 100 个字符'
    if (Array.from(description.trim()).length > 200) errors.description = '描述不能超过 200 个字符'
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      if (errors.name) nameRef.current?.focus()
      return
    }
    mutation.mutate({
      name: trimmedName,
      description: description.trim() || null,
    })
  }

  return (
    <Modal
      open
      title={editing ? '编辑文件夹' : '创建文件夹'}
      size="sm"
      width={400}
      onClose={onClose}
      busy={mutation.isPending}
      footer={
        <>
          <button
            type="button"
            className={cn(ui.btn, ui.btnGhost)}
            onClick={onClose}
            disabled={mutation.isPending}
          >
            取消
          </button>
          <button
            type="submit"
            form={`${ids}-form`}
            className={cn(ui.btn, ui.btnPrimary)}
            disabled={mutation.isPending}
          >
            {mutation.isPending && <span className={ui.spinner} aria-hidden="true" />}
            {mutation.isPending ? '保存中…' : '确认'}
          </button>
        </>
      }
    >
      <form id={`${ids}-form`} className={styles.folderForm} onSubmit={handleSubmit} noValidate>
        <div className={ui.field}>
          <label className={styles.folderLabel} htmlFor={`${ids}-name`}>
            取个名字
          </label>
          <input
            ref={nameRef}
            id={`${ids}-name`}
            className={cn(ui.input, fieldErrors.name && ui.inputError)}
            value={name}
            maxLength={100}
            placeholder="请输入文件夹名"
            autoComplete="off"
            data-autofocus
            aria-invalid={Boolean(fieldErrors.name)}
            aria-describedby={fieldErrors.name ? `${ids}-name-error` : undefined}
            onChange={(event) => {
              setName(event.target.value)
              if (fieldErrors.name) setFieldErrors((prev) => ({ ...prev, name: undefined }))
            }}
          />
          {fieldErrors.name && (
            <p id={`${ids}-name-error`} className={ui.error} role="alert">
              {fieldErrors.name}
            </p>
          )}
        </div>

        <div className={ui.field}>
          <label className={styles.folderLabel} htmlFor={`${ids}-description`}>
            文件夹描述
          </label>
          <textarea
            id={`${ids}-description`}
            className={cn(ui.textarea, fieldErrors.description && ui.inputError)}
            value={description}
            maxLength={200}
            rows={3}
            placeholder="请输入文件夹描述"
            aria-invalid={Boolean(fieldErrors.description)}
            aria-describedby={
              fieldErrors.description ? `${ids}-description-error` : `${ids}-description-hint`
            }
            onChange={(event) => {
              setDescription(event.target.value)
              if (fieldErrors.description) {
                setFieldErrors((prev) => ({ ...prev, description: undefined }))
              }
            }}
          />
          {fieldErrors.description && (
            <p id={`${ids}-description-error`} className={ui.error} role="alert">
              {fieldErrors.description}
            </p>
          )}
        </div>

        {generalError && (
          <div className={styles.modalError} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>{generalError}</span>
          </div>
        )}
      </form>
    </Modal>
  )
}
