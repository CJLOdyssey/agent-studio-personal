import { useRef, useState, type FormEvent } from 'react'
import { agentsApi, type Agent } from '../../api/endpoints'
import { errorMessage } from '../../lib/errors'
import { cn } from '../../lib/cn'
import { Modal } from '../../components/ui/modal'
import ui from '../../components/ui/ui.module.css'
import styles from './agents.module.css'
import {
  AGENT_DESCRIPTION_MAX_CHARS,
  AGENT_NAME_MAX_CHARS,
  agentFieldError,
  validateAgentDescriptionLocal,
  validateAgentNameLocal,
} from './agents_utils'

interface CreateAgentModalProps {
  open: boolean
  onClose: () => void
  onCreated: (agent: Agent) => void
}

export function CreateAgentModal({ open, onClose, onCreated }: CreateAgentModalProps) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [descriptionError, setDescriptionError] = useState<string | null>(null)
  const [serverError, setServerError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const submittingRef = useRef(false)

  const reset = () => {
    setName('')
    setDescription('')
    setNameError(null)
    setDescriptionError(null)
    setServerError(null)
    setCreating(false)
    submittingRef.current = false
  }

  const close = () => {
    if (submittingRef.current) return
    reset()
    onClose()
  }

  const submit = async (event?: FormEvent) => {
    event?.preventDefault()
    if (submittingRef.current) return
    const nextNameError = validateAgentNameLocal(name)
    const nextDescriptionError = validateAgentDescriptionLocal(description)
    setNameError(nextNameError)
    setDescriptionError(nextDescriptionError)
    if (nextNameError || nextDescriptionError) return
    submittingRef.current = true
    setCreating(true)
    setServerError(null)
    try {
      const created = await agentsApi.create({
        name: name.normalize('NFC').trim(),
        description: description.trim() || null,
      })
      reset()
      onCreated(created)
    } catch (error) {
      setNameError(agentFieldError(error, 'name') ?? null)
      setDescriptionError(agentFieldError(error, 'description') ?? null)
      setServerError(
        agentFieldError(error, 'name') ? null : errorMessage(error, '创建失败，请稍后重试'),
      )
    } finally {
      submittingRef.current = false
      setCreating(false)
    }
  }

  return (
    <Modal
      open={open}
      title="新建智能体"
      description="先填写名称与说明，创建后在详情页配置模型、参数、提示词与知识库。"
      onClose={close}
      busy={creating}
      footer={
        <>
          <button
            type="button"
            className={cn(ui.btn, ui.btnGhost)}
            onClick={close}
            disabled={creating}
          >
            取消
          </button>
          <button
            type="button"
            className={cn(ui.btn, ui.btnPrimary)}
            onClick={() => void submit()}
            disabled={creating}
          >
            {creating && <span className={ui.spinner} aria-hidden="true" />}
            {creating ? '创建中…' : '创建智能体'}
          </button>
        </>
      }
    >
      <form className={styles.modalForm} onSubmit={(event) => void submit(event)} noValidate>
        <div className={ui.field}>
          <div className={styles.labelRow}>
            <label className={ui.label} htmlFor="create-agent-name">
              智能体名称 <span className={ui.required}>必填</span>
            </label>
            <span className={styles.counter} aria-hidden="true">
              {Array.from(name).length}/{AGENT_NAME_MAX_CHARS}
            </span>
          </div>
          <input
            id="create-agent-name"
            className={cn(ui.input, nameError && ui.inputError)}
            value={name}
            onChange={(event) => {
              const value = event.target.value
              setName(value)
              setServerError(null)
              setNameError(validateAgentNameLocal(value))
            }}
            placeholder="例如：需求分析助手"
            autoComplete="off"
            aria-label="智能体名称"
            aria-invalid={nameError ? true : undefined}
            aria-describedby={nameError ? 'create-agent-name-error' : 'create-agent-name-hint'}
            data-autofocus
          />
          {nameError ? (
            <p id="create-agent-name-error" className={ui.error} role="alert">
              {nameError}
            </p>
          ) : (
            <p id="create-agent-name-hint" className={ui.hint}>
              1–30 个字符，不能包含引号、尖括号或反引号
            </p>
          )}
        </div>
        <div className={ui.field}>
          <div className={styles.labelRow}>
            <label className={ui.label} htmlFor="create-agent-description">
              说明
            </label>
            <span className={styles.counter} aria-hidden="true">
              {Array.from(description.trim()).length}/{AGENT_DESCRIPTION_MAX_CHARS}
            </span>
          </div>
          <textarea
            id="create-agent-description"
            className={cn(ui.textarea, descriptionError && ui.inputError)}
            value={description}
            onChange={(event) => {
              const value = event.target.value
              setDescription(value)
              setServerError(null)
              setDescriptionError(validateAgentDescriptionLocal(value))
            }}
            placeholder="选填，说明这个智能体负责什么"
            maxLength={AGENT_DESCRIPTION_MAX_CHARS * 2}
            aria-label="智能体说明"
            aria-invalid={descriptionError ? true : undefined}
            aria-describedby={descriptionError ? 'create-agent-description-error' : undefined}
          />
          {descriptionError && (
            <p id="create-agent-description-error" className={ui.error} role="alert">
              {descriptionError}
            </p>
          )}
        </div>
        {serverError && (
          <p className={ui.formError} role="alert">
            {serverError}
          </p>
        )}
      </form>
    </Modal>
  )
}
