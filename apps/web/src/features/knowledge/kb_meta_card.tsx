import { useQuery } from '@tanstack/react-query'
import { kbApi, type KbDocument } from '../../api/endpoints'
import { cn } from '../../lib/cn'
import { formatDateTime, formatNumber } from '../../lib/format'
import styles from './knowledge.module.css'
import { formatBytes } from './knowledge_utils'

const SOURCE_LABELS: Record<string, string> = {
  upload: '本地上传',
  blank: '自定义文本',
  csv_import: '模板导入',
  backup_import: '备份导入',
}

interface Props {
  document: KbDocument
}

/** 数据详情右栏：文件元数据，字段与顺序对齐基线原型的 renderKbMetaCard。 */
export function KbMetaCard({ document }: Props) {
  const chunksQuery = useQuery({
    queryKey: ['kb', document.kb_id, 'document', document.id, 'chunks', 'meta'],
    queryFn: () => kbApi.listChunks(document.id, { limit: 1 }),
    enabled: Boolean(document.id),
  })
  const firstChunk = chunksQuery.data?.items?.[0]

  const rows: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: '集合 ID', value: document.id, mono: true },
    { label: '来源', value: SOURCE_LABELS[document.source_type ?? 'upload'] ?? '未知' },
    { label: '文件名称', value: document.name },
    { label: '来源大小', value: formatBytes(document.size_bytes) },
    { label: '创建时间', value: formatDateTime(document.created_at) },
    { label: '更新时间', value: formatDateTime(document.updated_at) },
    {
      label: 'PDF增强解析',
      value: document.pdf_parse_mode === 'vlm' ? '图片理解模型' : '文本层',
    },
    { label: '原文长度', value: formatNumber(document.char_count) },
    {
      label: '处理模式',
      value: document.chunk_mode === 'qa' ? '问答对提取' : '分块存储',
    },
    { label: '将标题加入索引', value: document.title_in_index ? '是' : '否' },
    {
      label: '分块大小',
      value: document.chunk_size != null ? formatNumber(document.chunk_size) : '自动',
    },
    {
      label: '索引大小',
      value: firstChunk?.embedding_dim
        ? `${formatNumber(firstChunk.embedding_dim)} 维 × ${formatNumber(document.chunk_count)}`
        : '未记录',
    },
  ]

  return (
    <aside className={styles.metaPanel} aria-label="元数据">
      <div className={styles.metaHead}>元数据</div>
      <dl className={styles.metaFields}>
        {rows.map((row) => (
          <div key={row.label} className={styles.metaField}>
            <dt className={styles.metaFieldLabel}>{row.label}</dt>
            <dd className={cn(styles.metaFieldValue, row.mono && styles.metaMono)}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </aside>
  )
}
