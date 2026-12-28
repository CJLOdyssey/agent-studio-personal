import type { KnowledgeBase, Model, Provider } from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { cn } from '../../lib/cn'
import { ICON_SIZE } from '../../lib/icon_size'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { isUsableModel, modelName, supportsVision } from './knowledge_utils'

function initialOf(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? '知'
}

interface Props {
  kb: KnowledgeBase
  models: Model[]
  providers: Provider[]
  embeddingOptions: Model[]
  reindexing: boolean
  onEditInfo: () => void
  onChangeEmbedding: (modelId: string) => void
  onChangeAgentModel: (modelId: string | null) => void
  onChangeVlmModel: (modelId: string | null) => void
}

/** 详情页右侧信息卡：头像与名称、介绍、知识库 ID、三个模型下拉。 */
export function KbInfoCard({
  kb,
  models,
  providers,
  embeddingOptions,
  reindexing,
  onEditInfo,
  onChangeEmbedding,
  onChangeAgentModel,
  onChangeVlmModel,
}: Props) {
  const chatModels = models.filter(
    (model) => model.type === 'chat' && isUsableModel(model, providers),
  )
  // 与原型、与创建弹窗一致：图片理解模型只列具备图片理解能力的对话模型
  const visionModels = chatModels.filter((model) => supportsVision(model))
  const vlmSelected = kb.vlm_model_id ?? ''
  const vlmOrphan = vlmSelected !== '' && !visionModels.some((model) => model.id === vlmSelected)

  return (
    <aside className={styles.sideCard} aria-label="知识库信息">
      <div className={styles.sideHead}>
        <span className={styles.sideAvatar} aria-hidden="true">
          {initialOf(kb.name)}
        </span>
        <h2 className={styles.sideName} title={kb.name}>
          {kb.name}
        </h2>
        <button
          type="button"
          className={styles.iconButton}
          aria-label="编辑知识库名称与描述"
          title="编辑信息"
          onClick={onEditInfo}
        >
          <Icon name="edit" size={ICON_SIZE.sm} />
        </button>
      </div>
      <p className={styles.sideDesc}>{kb.description?.trim() || '这个知识库还没有介绍'}</p>
      <div className={styles.divider} />

      <div className={styles.sideField}>
        <span className={styles.sideLabel}>知识库 ID</span>
        <span className={styles.sideId}>{kb.id}</span>
      </div>

      <label className={styles.sideField} htmlFor="kb-side-embedding">
        <span className={styles.sideLabel}>
          索引模型<span className={styles.sideLabelNote}>（嵌入模型）</span>
        </span>
        <select
          id="kb-side-embedding"
          className={cn(ui.select, styles.sideSelect)}
          value={kb.embedding_model_id}
          disabled={reindexing || embeddingOptions.length === 0}
          onChange={(event) => onChangeEmbedding(event.target.value)}
        >
          <option value={kb.embedding_model_id}>{modelName(models, kb.embedding_model_id)}</option>
          {embeddingOptions.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.sideField} htmlFor="kb-side-agent-model">
        <span className={styles.sideLabel}>
          文本理解模型<span className={styles.sideLabelNote}>（对话模型）</span>
        </span>
        <select
          id="kb-side-agent-model"
          className={cn(ui.select, styles.sideSelect)}
          value={kb.agent_model_id ?? ''}
          onChange={(event) => onChangeAgentModel(event.target.value || null)}
        >
          <option value="">不设置</option>
          {chatModels.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.sideField} htmlFor="kb-side-vlm-model">
        <span className={styles.sideLabel}>
          图片理解模型<span className={styles.sideLabelNote}>（需图片理解能力）</span>
        </span>
        <select
          id="kb-side-vlm-model"
          className={cn(ui.select, styles.sideSelect)}
          value={vlmSelected}
          onChange={(event) => onChangeVlmModel(event.target.value || null)}
        >
          <option value="">{visionModels.length > 0 ? '不设置' : '暂无支持图片理解的模型'}</option>
          {vlmOrphan && <option value={vlmSelected}>{modelName(models, vlmSelected)}</option>}
          {visionModels.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name}
            </option>
          ))}
        </select>
      </label>
    </aside>
  )
}
