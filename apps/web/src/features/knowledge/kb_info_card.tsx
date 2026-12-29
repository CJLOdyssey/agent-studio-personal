import type { KnowledgeBase } from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { cn } from '../../lib/cn'
import { ICON_SIZE } from '../../lib/icon_size'
import styles from './knowledge.module.css'
import type { ModelField } from './kb_dialogs'

interface Props {
  kb: KnowledgeBase
  modelNames: Record<ModelField, string | null>
  onEdit: () => void
  onPickModel: (field: ModelField) => void
  onQaPrompt: () => void
}

export function KbInfoCard({
  kb,
  modelNames,
  onEdit,
  onPickModel,
}: Props) {
  const rows: Array<{ field: ModelField; label: string; tip: string }> = [
    { field: 'embed', label: '索引模型', tip: '用于将资料转换为向量，支持语义检索' },
    { field: 'text', label: '文本理解模型', tip: '用于问答对提取与搜索测试' },
    { field: 'image', label: '图片理解模型', tip: '用于解析资料中的图片内容' },
  ]
  return (
    <aside className={styles.rightCol} aria-label="知识库信息">
      <div className={styles.infoHead}>
        <span className={styles.avatar} aria-hidden="true">
          <Icon name="book-open" size={ICON_SIZE.sm} />
        </span>
        <span className={styles.infoName} title={kb.name}>
          {kb.name}
        </span>
        <button type="button" className={styles.infoEdit} title="编辑信息" onClick={onEdit}>
          <Icon name="pencil" size={ICON_SIZE.sm} />
        </button>
      </div>
      <p className={styles.infoIntro}>{kb.description?.trim() || '暂无介绍'}</p>
      <div className={styles.infoDivider} />
      <div className={styles.infoField}>
        <div className={styles.infoLabel}>知识库 ID</div>
        <div className={styles.idText}>{kb.id}</div>
      </div>
      {rows.map((row) => (
        <div key={row.field} className={styles.infoField}>
          <div className={styles.infoLabel} title={row.tip}>
            <span>{row.label}</span>
          </div>
          <button
            type="button"
            className={styles.modelSelect}
            onClick={() => onPickModel(row.field)}
          >
            <span className={styles.brandGlyph}>
              <Icon name="sparkles" size={ICON_SIZE.sm} />
            </span>
            <span className={cn(styles.modelName, !modelNames[row.field] && styles.unset)}>
              {modelNames[row.field] || '未配置'}
            </span>
            <span className={styles.chev}>
              <Icon name="chevron-down" size={ICON_SIZE.sm} />
            </span>
          </button>
        </div>
      ))}
    </aside>
  )
}
