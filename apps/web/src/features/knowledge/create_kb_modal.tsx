import { useId, useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  kbApi,
  modelsApi,
  type KnowledgeBase,
  type Model,
  type Provider,
} from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { Icon } from '../../components/ui/icon'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import { kbErrorText, kbFieldError, isUsableModel, supportsVision } from './knowledge_utils'
import styles from './knowledge.module.css'

const AVATARS = ['book-open', 'folder', 'globe', 'link', 'search', 'sparkles'] as const

type Field = 'embed' | 'text' | 'image'

interface Props {
  open: boolean
  defaultFolderId?: string | null
  onClose: () => void
  onCreated: (kb: KnowledgeBase) => void
}

export function CreateKbModal({ open, defaultFolderId, onClose, onCreated }: Props) {
  const ids = useId()
  const [name, setName] = useState('')
  const [avatar, setAvatar] = useState<string>('book-open')
  const [embedId, setEmbedId] = useState('')
  const [textId, setTextId] = useState('')
  const [imageId, setImageId] = useState('')
  const [openPick, setOpenPick] = useState<Field | null>(null)
  const [error, setError] = useState<string | null>(null)

  const modelsQuery = useQuery({
    queryKey: ['kb', 'models'],
    queryFn: () => modelsApi.listModels(),
    enabled: open,
  })
  const providersQuery = useQuery({
    queryKey: ['kb', 'providers'],
    queryFn: () => modelsApi.listProviders(),
    enabled: open,
  })
  const models = modelsQuery.data?.items ?? []
  const providers = providersQuery.data?.items ?? []
  const labelOf = (id: string) => models.find((m) => m.id === id)?.name ?? '未配置'

  const options = useMemo(() => {
    const usable = models.filter((m) => isUsableModel(m, providers))
    if (openPick === 'embed') return usable.filter((m) => m.type === 'embedding')
    if (openPick === 'text') return usable.filter((m) => m.type === 'chat')
    return usable.filter((m) => m.type === 'chat' && supportsVision(m))
  }, [models, providers, openPick])

  const mutation = useMutation({
    mutationFn: (embedding_model_id: string) =>
      kbApi.create({
        name: name.trim(),
        embedding_model_id,
        ...(textId ? { agent_model_id: textId } : {}),
        ...(imageId ? { vlm_model_id: imageId } : {}),
        ...(defaultFolderId ? { folder_id: defaultFolderId } : {}),
      }),
    onSuccess: (kb) => onCreated(kb),
    onError: (err) =>
      setError(kbFieldError(err, 'name') ?? kbErrorText(err, '创建失败，请稍后重试')),
  })

  const submit = () => {
    setError(null)
    if (!name.trim()) {
      setError('请输入知识库名称')
      return
    }
    if (!embedId) {
      setError('请选择索引模型')
      return
    }
    mutation.mutate(embedId)
  }

  const rows: Array<{
    field: Field
    label: string
    required: boolean
    tip: string
    value: string
  }> = [
    {
      field: 'embed',
      label: '索引模型',
      required: true,
      tip: '用于将资料转换为向量，支持语义检索',
      value: embedId,
    },
    {
      field: 'text',
      label: '文本理解模型',
      required: true,
      tip: '用于问答对提取与搜索测试',
      value: textId,
    },
    {
      field: 'image',
      label: '图片理解模型',
      required: false,
      tip: '用于解析资料中的图片内容（选填）',
      value: imageId,
    },
  ]

  return (
    <Modal
      mobileStyle="dialog"
      open={open}
      title="创建通用知识库"
      onClose={onClose}
      width={560}
      dividers={false}
      busy={mutation.isPending}
      footer={
        <>
          <button type="button" className={styles.btnDefault} onClick={onClose}>
            关闭
          </button>
          <button
            type="button"
            className={styles.btnPrimary}
            disabled={mutation.isPending}
            onClick={submit}
          >
            创建
          </button>
        </>
      }
    >
      <div>
        <div className={styles.firstBox}>
          <div className={styles.firstLabel}>头像 &amp; 名称</div>
          <div className={styles.nameRow}>
            <button
              type="button"
              className={styles.avatarBtn}
              title="点击更换头像"
              onClick={() =>
                setAvatar(
                  AVATARS[
                    (AVATARS.indexOf(avatar as (typeof AVATARS)[number]) + 1) % AVATARS.length
                  ]!,
                )
              }
            >
              <Icon name={avatar as never} size={ICON_SIZE.lg} />
            </button>
            <input
              id={`${ids}-name`}
              className={styles.input}
              data-autofocus
              value={name}
              placeholder="给知识库取一个名字"
              aria-label="知识库名称"
              onChange={(event) => setName(event.target.value)}
            />
          </div>
        </div>
        {rows.map((row) => (
          <div key={row.field}>
            <div className={styles.modelRow}>
              <div className={styles.fieldLabel}>
                {row.required && <span className={styles.req}>*</span>}
                <span>{row.label}</span>
                <span className={styles.tip} title={row.tip}>
                  <Icon name="info" size={ICON_SIZE.xs} />
                </span>
              </div>
              <div className={styles.modelControl}>
                <button
                  type="button"
                  className={styles.modelSelect}
                  onClick={() => setOpenPick(openPick === row.field ? null : row.field)}
                >
                  <span className={styles.brandGlyph}>
                    <Icon name="sparkles" size={ICON_SIZE.sm} />
                  </span>
                  <span className={cn(styles.modelName, !row.value && styles.unset)}>
                    {row.value ? labelOf(row.value) : '未配置'}
                  </span>
                  <span className={styles.chev}>
                    <Icon name="chevron-down" size={ICON_SIZE.sm} />
                  </span>
                </button>
                {openPick === row.field && (
                  <div className={styles.pickList} style={{ marginTop: 8 }}>
                    {options.length === 0 ? (
                      <div className={styles.stateText}>模型服务暂无可用模型</div>
                    ) : (
                      options.map((model: Model) => (
                        <button
                          key={model.id}
                          type="button"
                          className={cn(styles.pickItem, row.value === model.id && styles.sel)}
                          onClick={() => {
                            if (row.field === 'embed') setEmbedId(model.id)
                            else if (row.field === 'text') setTextId(model.id)
                            else setImageId(model.id)
                            setOpenPick(null)
                          }}
                        >
                          <span className={styles.brandGlyph}>
                            <Icon name="sparkles" size={ICON_SIZE.sm} />
                          </span>
                          <span>{model.name}</span>
                          <span className={styles.pickMeta}>{model.type}</span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        ))}
        {error && (
          <p className={styles.delWarn} style={{ color: 'var(--as-color-danger-text)' }}>
            {error}
          </p>
        )}
        <p className={styles.compliance}>
          请确保您上传到知识库的内容符合相关法律法规，不侵犯他人合法权益
        </p>
      </div>
    </Modal>
  )
}
