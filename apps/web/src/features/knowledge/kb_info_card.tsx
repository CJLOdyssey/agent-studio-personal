import type { KnowledgeBase, Model, Provider } from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { cn } from '../../lib/cn'
import { formatNumber } from '../../lib/format'
import { ICON_SIZE } from '../../lib/icon_size'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { isUsableModel, modelName } from './knowledge_utils'

interface Props {
  kb: KnowledgeBase
  models: Model[]
  providers: Provider[]
  agentNames: string[]
  agentsLoading: boolean
  embeddingOptions: Model[]
  reindexing: boolean
  onEditInfo: () => void
  onChangeEmbedding: (modelId: string) => void
  onChangeAgentModel: (modelId: string | null) => void
  onChangeVlmModel: (modelId: string | null) => void
}

/** 详情页右侧信息卡：名称、模型三个下拉、文档/分块、引用应用。 */
export function KbInfoCard({
  kb,
  models,
  providers,
  agentNames,
  agentsLoading,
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

  return (
    <aside className={styles.sideCard} aria-label="知识库信息">
      <div className={styles.sideHead}>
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
        <span className={styles.sideLabel}>索引模型</span>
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
        <span className={styles.sideLabel}>文本理解</span>
        <select
          id="kb-side-agent-model"
          className={cn(ui.select, styles.sideSelect)}
          value={kb.agent_model_id ?? ''}
          onChange={(event) => onChangeAgentModel(event.target.value || null)}
        >
          <option value="">不指定</option>
          {chatModels.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name}
            </option>
          ))}
        </select>
      </label>

      <label className={styles.sideField} htmlFor="kb-side-vlm-model">
        <span className={styles.sideLabel}>图片理解</span>
        <select
          id="kb-side-vlm-model"
          className={cn(ui.select, styles.sideSelect)}
          value={kb.vlm_model_id ?? ''}
          onChange={(event) => onChangeVlmModel(event.target.value || null)}
        >
          <option value="">不指定</option>
          {chatModels.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name}
            </option>
          ))}
        </select>
      </label>

      <div className={styles.divider} />
      <div className={styles.sideField}>
        <span className={styles.sideLabel}>文档 / 分块</span>
        <span className={styles.sideValue}>
          {formatNumber(kb.document_count)} / {formatNumber(kb.chunk_count)}
        </span>
      </div>
      <div className={styles.sideField}>
        <span className={styles.sideLabel}>应用</span>
        <span className={styles.sideValue} title={agentNames.join('、')}>
          {agentsLoading ? '读取中…' : formatNumber(agentNames.length)}
        </span>
      </div>
    </aside>
  )
}
