import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import {
  kbApi,
  type KBFolder,
  type KnowledgeBase,
  type KnowledgeBaseCreateBody,
  type Model,
  type Provider,
} from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { Icon } from '../../components/ui/icon'
import { cn } from '../../lib/cn'
import { fieldIssues } from '../../lib/errors'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import {
  clearKbCreateDraft,
  isUsableModel,
  kbErrorText,
  kbFieldError,
  supportsVision,
  type KbCreateDraft,
} from './knowledge_utils'
import { ICON_SIZE } from '../../lib/icon_size'

interface CreateKbModalProps {
  models: Model[]
  providers: Provider[]
  folders?: KBFolder[]
  foldersLoading?: boolean
  defaultFolderId?: string
  modelsLoading?: boolean
  modelsError?: string | null
  initialDraft?: Partial<KbCreateDraft> | null
  onClose: () => void
  onCreated: (kb: KnowledgeBase) => void
  onGoAddEmbedding: (draft: KbCreateDraft) => void
  onRetryModels?: () => void
}

type FieldErrors = Partial<
  Record<'name' | 'description' | 'folder_id' | 'embedding_model_id', string>
>

export function CreateKbModal({
  models,
  providers,
  folders = [],
  foldersLoading = false,
  defaultFolderId = '',
  modelsLoading = false,
  modelsError = null,
  initialDraft,
  onClose,
  onCreated,
  onGoAddEmbedding,
  onRetryModels,
}: CreateKbModalProps) {
  const ids = useId()
  const nameRef = useRef<HTMLInputElement>(null)

  const embeddingModels = useMemo(
    () => models.filter((model) => model.type === 'embedding' && isUsableModel(model, providers)),
    [models, providers],
  )
  const chatModels = useMemo(
    () => models.filter((model) => model.type === 'chat' && isUsableModel(model, providers)),
    [models, providers],
  )
  const visionModels = useMemo(
    () => chatModels.filter((model) => supportsVision(model)),
    [chatModels],
  )

  const [name, setName] = useState(initialDraft?.name ?? '')
  const [description, setDescription] = useState(initialDraft?.description ?? '')
  const [folderId, setFolderId] = useState(initialDraft?.folder_id ?? defaultFolderId)
  const [embeddingId, setEmbeddingId] = useState('')
  const [agentId, setAgentId] = useState(initialDraft?.agent_model_id ?? '')
  const [vlmId, setVlmId] = useState(initialDraft?.vlm_model_id ?? '')
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [generalError, setGeneralError] = useState<string | null>(null)

  const modelsChecked = !modelsLoading && !modelsError

  useEffect(() => {
    if (foldersLoading) return
    if (folderId && !folders.some((folder) => folder.id === folderId)) setFolderId('')
  }, [folderId, folders, foldersLoading])

  useEffect(() => {
    if (!modelsChecked) return
    if (agentId && !chatModels.some((model) => model.id === agentId)) setAgentId('')
  }, [agentId, chatModels, modelsChecked])

  useEffect(() => {
    if (!modelsChecked) return
    if (vlmId && !visionModels.some((model) => model.id === vlmId)) setVlmId('')
  }, [vlmId, visionModels, modelsChecked])

  useEffect(() => {
    if (!modelsChecked) return
    if (embeddingId && !embeddingModels.some((model) => model.id === embeddingId)) {
      setEmbeddingId('')
    }
  }, [embeddingId, embeddingModels, modelsChecked])

  const draft = (): KbCreateDraft => ({
    name,
    description,
    folder_id: folderId,
    agent_model_id: agentId,
    vlm_model_id: vlmId,
  })

  const mutation = useMutation({
    mutationFn: (body: KnowledgeBaseCreateBody) => kbApi.create(body),
    onMutate: () => {
      setFieldErrors({})
      setGeneralError(null)
    },
    onSuccess: (kb) => {
      clearKbCreateDraft()
      onCreated(kb)
    },
    onError: (error) => {
      const nameErr = kbFieldError(error, 'name')
      const embeddingErr = kbFieldError(error, 'embedding_model_id')
      const folderErr = fieldIssues(error).some((issue) => issue.field === 'folder_id')
        ? '所选文件夹不存在或无权访问，请重新选择'
        : undefined
      if (nameErr || embeddingErr || folderErr) {
        setFieldErrors({
          ...(nameErr ? { name: nameErr } : {}),
          ...(embeddingErr ? { embedding_model_id: embeddingErr } : {}),
          ...(folderErr ? { folder_id: folderErr } : {}),
        })
        if (!nameErr || !embeddingErr) setGeneralError(null)
        if (nameErr) nameRef.current?.focus()
        return
      }
      setGeneralError(kbErrorText(error, '创建知识库失败，请稍后重试'))
    },
  })

  const validate = (): FieldErrors => {
    const errors: FieldErrors = {}
    const trimmedName = name.trim()
    if (!trimmedName) errors.name = '请输入知识库名称'
    else if (Array.from(trimmedName).length > 30) errors.name = '知识库名称不能超过 30 个字符'
    if (Array.from(description.trim()).length > 200) errors.description = '描述不能超过 200 个字符'
    if (folderId && !folders.some((folder) => folder.id === folderId)) {
      errors.folder_id = '所选文件夹不存在，请重新选择'
    }
    if (!embeddingId) errors.embedding_model_id = '请选择索引模型（嵌入模型）'
    return errors
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (mutation.isPending) return
    const errors = validate()
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      if (errors.name) nameRef.current?.focus()
      return
    }
    const trimmedName = name.trim()
    const trimmedDesc = description.trim()
    const body: KnowledgeBaseCreateBody = {
      name: trimmedName,
      embedding_model_id: embeddingId,
      ...(trimmedDesc ? { description: trimmedDesc } : {}),
      ...(folderId ? { folder_id: folderId } : {}),
      ...(agentId ? { agent_model_id: agentId } : {}),
      ...(vlmId ? { vlm_model_id: vlmId } : {}),
    }
    mutation.mutate(body)
  }

  const handleGoEmbedding = () => {
    onGoAddEmbedding(draft())
  }

  const noEmbedding = !modelsLoading && !modelsError && embeddingModels.length === 0

  return (
    <Modal
      open
      title="新建知识库"
      description="填写基本信息并选择模型；上传文档后系统会真实解析并建立索引"
      size="md"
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
          {noEmbedding ? (
            <button type="button" className={cn(ui.btn, ui.btnPrimary)} onClick={handleGoEmbedding}>
              去添加嵌入模型
            </button>
          ) : (
            <button
              type="submit"
              form={`${ids}-form`}
              className={cn(ui.btn, ui.btnPrimary)}
              disabled={mutation.isPending || modelsLoading || Boolean(modelsError)}
            >
              {mutation.isPending && <span className={ui.spinner} aria-hidden="true" />}
              {mutation.isPending ? '创建中…' : '创建知识库'}
            </button>
          )}
        </>
      }
    >
      <form id={`${ids}-form`} className={styles.form} onSubmit={handleSubmit} noValidate>
        {modelsError && (
          <div className={styles.modalError} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <div className={styles.bannerBody}>
              <span>加载模型服务失败：{modelsError}</span>
              {onRetryModels && (
                <div className={styles.bannerActions}>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                    onClick={onRetryModels}
                  >
                    重试加载
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
        {noEmbedding && (
          <div className={styles.notice} role="status">
            <span className={styles.noticeTitle}>还没有可用的嵌入模型</span>
            <span>
              请先到模型服务添加并启用「嵌入」模型，并确保所属供应商密钥校验通过。当前填写的名称与描述会保留，返回后自动恢复。
            </span>
            <div className={styles.bannerActions}>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnPrimary)}
                onClick={handleGoEmbedding}
              >
                去添加嵌入模型
              </button>
            </div>
          </div>
        )}
        {modelsLoading && (
          <div className={styles.banner} role="status">
            <span className={ui.spinner} aria-hidden="true" />
            <span>正在检查可用的模型配置…</span>
          </div>
        )}

        <div className={ui.field}>
          <label className={ui.label} htmlFor={`${ids}-name`}>
            名称
          </label>
          <div className={styles.nameRow}>
            <span className={styles.avatarLg} aria-hidden="true">
              知
            </span>
            <input
              ref={nameRef}
              id={`${ids}-name`}
              className={cn(ui.input, fieldErrors.name && ui.inputError)}
              value={name}
              maxLength={30}
              placeholder="例如：产品手册"
              autoComplete="off"
              data-autofocus
              aria-invalid={Boolean(fieldErrors.name)}
              aria-describedby={fieldErrors.name ? `${ids}-name-error` : undefined}
              onChange={(event) => {
                setName(event.target.value)
                if (fieldErrors.name) setFieldErrors((prev) => ({ ...prev, name: undefined }))
              }}
            />
          </div>
          {fieldErrors.name ? (
            <p id={`${ids}-name-error`} className={ui.error} role="alert">
              {fieldErrors.name}
            </p>
          ) : (
            <p className={ui.hint}>必填，最多 30 个字符；名称不能与已有知识库重复</p>
          )}
        </div>

        <div className={ui.field}>
          <label className={ui.label} htmlFor={`${ids}-description`}>
            描述
          </label>
          <textarea
            id={`${ids}-description`}
            className={cn(ui.textarea, fieldErrors.description && ui.inputError)}
            value={description}
            maxLength={200}
            rows={3}
            placeholder="简要说明知识库包含的内容与用途（选填）"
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
          {fieldErrors.description ? (
            <p id={`${ids}-description-error`} className={ui.error} role="alert">
              {fieldErrors.description}
            </p>
          ) : (
            <p id={`${ids}-description-hint`} className={ui.hint}>
              {Array.from(description).length}/200
            </p>
          )}
        </div>

        <div className={ui.field}>
          <label className={ui.label} htmlFor={`${ids}-folder`}>
            文件夹（选填）
          </label>
          <select
            id={`${ids}-folder`}
            className={cn(ui.select, fieldErrors.folder_id && ui.inputError)}
            value={folderId}
            disabled={foldersLoading}
            aria-invalid={Boolean(fieldErrors.folder_id)}
            aria-describedby={fieldErrors.folder_id ? `${ids}-folder-error` : undefined}
            onChange={(event) => {
              setFolderId(event.target.value)
              if (fieldErrors.folder_id)
                setFieldErrors((prev) => ({ ...prev, folder_id: undefined }))
            }}
          >
            <option value="">根目录（不放入文件夹）</option>
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </select>
          {fieldErrors.folder_id ? (
            <p id={`${ids}-folder-error`} className={ui.error} role="alert">
              {fieldErrors.folder_id}
            </p>
          ) : (
            <p id={`${ids}-folder-hint`} className={ui.hint}>
              {foldersLoading ? '正在加载文件夹…' : '可在知识库列表中新建或管理文件夹'}
            </p>
          )}
        </div>

        <div className={ui.field}>
          <label className={ui.label} htmlFor={`${ids}-embedding`}>
            索引模型（嵌入模型）
          </label>
          <select
            id={`${ids}-embedding`}
            className={cn(ui.select, fieldErrors.embedding_model_id && ui.inputError)}
            value={embeddingId}
            disabled={modelsLoading || embeddingModels.length === 0}
            aria-invalid={Boolean(fieldErrors.embedding_model_id)}
            aria-describedby={
              fieldErrors.embedding_model_id ? `${ids}-embedding-error` : `${ids}-embedding-hint`
            }
            onChange={(event) => {
              setEmbeddingId(event.target.value)
              if (fieldErrors.embedding_model_id) {
                setFieldErrors((prev) => ({ ...prev, embedding_model_id: undefined }))
              }
            }}
          >
            <option value="">
              {embeddingModels.length > 0 ? '请选择嵌入模型' : '暂无可用嵌入模型'}
            </option>
            {embeddingModels.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name}
              </option>
            ))}
          </select>
          {fieldErrors.embedding_model_id ? (
            <p id={`${ids}-embedding-error`} className={ui.error} role="alert">
              {fieldErrors.embedding_model_id}
            </p>
          ) : (
            <p id={`${ids}-embedding-hint`} className={ui.hint}>
              用于文档向量化与搜索；仅列出已启用且供应商密钥校验通过的嵌入模型
            </p>
          )}
        </div>

        <div className={ui.field}>
          <label className={ui.label} htmlFor={`${ids}-agent`}>
            文本理解模型（选填）
          </label>
          <select
            id={`${ids}-agent`}
            className={ui.select}
            value={agentId}
            disabled={modelsLoading}
            onChange={(event) => setAgentId(event.target.value)}
          >
            <option value="">不设置</option>
            {chatModels.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name}
              </option>
            ))}
          </select>
          <p className={ui.hint}>用于后续智能体基于该知识库的问答，可先不设置</p>
        </div>

        <div className={ui.field}>
          <label className={ui.label} htmlFor={`${ids}-vlm`}>
            图片理解模型（选填）
          </label>
          <select
            id={`${ids}-vlm`}
            className={ui.select}
            value={vlmId}
            disabled={modelsLoading || visionModels.length === 0}
            onChange={(event) => setVlmId(event.target.value)}
          >
            <option value="">
              {visionModels.length > 0 ? '不设置' : '暂无支持图片理解的模型'}
            </option>
            {visionModels.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name}
              </option>
            ))}
          </select>
          <p className={ui.hint}>
            仅列出声明掌握视觉能力（supports_vision）的对话模型；当前版本未启用 OCR 解析
          </p>
        </div>

        <p className={styles.roleMap}>
          模型职责：索引模型负责把分段转成向量并建立全文/向量索引；文本与图片理解模型供后续问答引用知识库时使用，
          不会在创建阶段发起模型调用。更换索引模型会在详情页要求二次确认并重建索引。
        </p>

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
