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

type FieldErrors = Partial<Record<'name' | 'folder_id' | 'embedding_model_id', string>>

function initialOf(value: string): string {
  const trimmed = value.trim()
  return trimmed ? Array.from(trimmed)[0]! : '知'
}

const TIPS = {
  embedding:
    '索引模型由模型服务中的「嵌入模型」担任，用于把知识库内容转成向量进行语义检索。不同索引模型的知识库无法同时查询，切换索引模型需重建全量向量索引，请慎重选择。',
  agent: '文本理解模型由模型服务中的「对话模型」担任，用于增强索引和 QA 生成。',
  vlm: '图片理解模型由支持「图片理解」的对话模型担任，自动标注文档里的图片并生成文本描述，辅助文本检索。仅列出模型服务中「图片理解」设为支持的可用对话模型。',
}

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
    description: '',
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
    const body: KnowledgeBaseCreateBody = {
      name: trimmedName,
      embedding_model_id: embeddingId,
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
      title="创建知识库"
      size="md"
      width={560}
      onClose={onClose}
      busy={mutation.isPending}
      footer={
        <>
          <button
            type="button"
            className={cn(ui.btn, ui.btnOutline)}
            onClick={onClose}
            disabled={mutation.isPending}
          >
            关闭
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
              {mutation.isPending ? '创建中…' : '创建'}
            </button>
          )}
        </>
      }
    >
      <form id={`${ids}-form`} className={styles.createForm} onSubmit={handleSubmit} noValidate>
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
              请先到模型服务添加并启用「嵌入」模型，并确保所属供应商密钥校验通过。当前填写的名称会保留，返回后自动恢复。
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

        <div>
          <label className={styles.createLabel} htmlFor={`${ids}-name`}>
            头像 &amp; 名称
          </label>
          <div className={styles.createNameRow}>
            <span className={styles.kbAvatar} aria-hidden="true">
              {initialOf(name)}
            </span>
            <input
              ref={nameRef}
              id={`${ids}-name`}
              className={cn(ui.input, fieldErrors.name && ui.inputError)}
              value={name}
              maxLength={30}
              placeholder="给知识库取一个名字"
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
          {fieldErrors.name && (
            <p id={`${ids}-name-error`} className={ui.error} role="alert">
              {fieldErrors.name}
            </p>
          )}
        </div>

        <div className={styles.createRow}>
          <div className={styles.createRowLabel}>
            <span className={styles.req} aria-hidden="true">
              *
            </span>
            <label htmlFor={`${ids}-embedding`}>索引模型</label>
            <span className={styles.tipMark} title={TIPS.embedding} aria-label={TIPS.embedding}>
              ?
            </span>
          </div>
          <div className={styles.createRowCtrl}>
            <select
              id={`${ids}-embedding`}
              className={cn(
                ui.select,
                embeddingId === '' && styles.createModelSelectEmpty,
                fieldErrors.embedding_model_id && ui.inputError,
              )}
              value={embeddingId}
              disabled={modelsLoading}
              aria-invalid={Boolean(fieldErrors.embedding_model_id)}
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
          </div>
        </div>
        {fieldErrors.embedding_model_id && (
          <p className={cn(ui.error, styles.createRowError)} role="alert">
            {fieldErrors.embedding_model_id}
          </p>
        )}

        <div className={styles.createRow}>
          <div className={styles.createRowLabel}>
            <label htmlFor={`${ids}-agent`}>文本理解模型</label>
            <span className={styles.tipMark} title={TIPS.agent} aria-label={TIPS.agent}>
              ?
            </span>
          </div>
          <div className={styles.createRowCtrl}>
            <select
              id={`${ids}-agent`}
              className={cn(ui.select, agentId === '' && styles.createModelSelectEmpty)}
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
          </div>
        </div>

        <div className={styles.createRow}>
          <div className={styles.createRowLabel}>
            <label htmlFor={`${ids}-vlm`}>图片理解模型</label>
            <span className={styles.tipMark} title={TIPS.vlm} aria-label={TIPS.vlm}>
              ?
            </span>
          </div>
          <div className={styles.createRowCtrl}>
            <select
              id={`${ids}-vlm`}
              className={cn(ui.select, vlmId === '' && styles.createModelSelectEmpty)}
              value={vlmId}
              disabled={modelsLoading}
              onChange={(event) => setVlmId(event.target.value)}
            >
              <option value="">
                {visionModels.length > 0 ? '不设置' : '暂无支持图片理解的对话模型'}
              </option>
              {visionModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {fieldErrors.folder_id && (
          <p className={ui.error} role="alert">
            {fieldErrors.folder_id}
          </p>
        )}

        {generalError && (
          <div className={styles.modalError} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>{generalError}</span>
          </div>
        )}

        <p className={styles.createTip}>
          请确保您的内容严格遵守相关法律法规，避免包含任何违法或侵权的内容。请谨慎上传可能涉及敏感信息的资料。
        </p>
      </form>
    </Modal>
  )
}
