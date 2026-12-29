import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { kbApi, type SearchConfig } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { Icon } from '../../components/ui/icon'
import { ICON_SIZE } from '../../lib/icon_size'
import { cn } from '../../lib/cn'
import { useToast } from '../../components/ui/toast'
import { kbErrorText } from './knowledge_utils'
import styles from './knowledge.module.css'

type TabKey = 'mode' | 'filter' | 'optimize'

const MODES: Array<{ value: 'embedding' | 'full_text' | 'mixed'; label: string; desc: string }> = [
  { value: 'embedding', label: '语义检索', desc: '相关性更高，能够处理同义词、近义词和多语言内容' },
  { value: 'full_text', label: '全文检索', desc: '通过关键词匹配定位相关内容，适合精确查找' },
  { value: 'mixed', label: '混合检索', desc: '同时进行语义检索与全文检索，召回结果更全面' },
]

export function SearchConfigModal({
  kbId,
  onClose,
  onSaved,
}: {
  kbId: string
  onClose: () => void
  onSaved?: (config: SearchConfig) => void
}) {
  const { toast } = useToast()
  const [tab, setTab] = useState<TabKey>('mode')
  const [mode, setMode] = useState<'embedding' | 'full_text' | 'mixed'>('embedding')
  const [rerank, setRerank] = useState(false)
  const [limit, setLimit] = useState(5)
  const [similarity, setSimilarity] = useState(0.4)
  const [error, setError] = useState<string | null>(null)

  const query = useQuery({
    queryKey: ['kb', kbId, 'search-config'],
    queryFn: () => kbApi.getSearchConfig(kbId),
  })
  useEffect(() => {
    const cfg = query.data
    if (!cfg) return
    setMode(cfg.search_mode ?? 'embedding')
    setRerank(Boolean(cfg.using_rerank))
    setLimit(cfg.limit ?? 5)
    setSimilarity(cfg.similarity ?? 0.4)
  }, [query.data])

  const mutation = useMutation({
    mutationFn: () =>
      kbApi.updateSearchConfig(kbId, {
        search_mode: mode,
        using_rerank: rerank,
        limit,
        similarity,
      }),
    onSuccess: (cfg) => {
      toast('搜索配置已保存')
      onSaved?.(cfg)
      onClose()
    },
    onError: (err) => setError(kbErrorText(err, '保存失败，请稍后重试')),
  })

  const tabs: Array<{ key: TabKey; label: string }> = [
    { key: 'mode', label: '搜索方式' },
    { key: 'filter', label: '搜索过滤' },
    { key: 'optimize', label: '问题优化' },
  ]

  return (
    <Modal
      open
      title="知识库搜索配置"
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
            disabled={mutation.isPending || query.isLoading || query.isError}
            onClick={() => mutation.mutate()}
          >
            完成
          </button>
        </>
      }
    >
      {query.isLoading ? (
        <div className={styles.stateText}>加载搜索配置…</div>
      ) : query.isError ? (
        <div className={cn(styles.stateText, styles.errorBox)}>
          搜索配置加载失败：{kbErrorText(query.error, '请稍后重试')}
        </div>
      ) : (
        <div className={styles.configForm}>
          <div className={styles.configTabs}>
            <div className={styles.tabsRow} role="tablist">
              {tabs.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.key}
                  className={cn(styles.tabItem, tab === item.key && styles.active)}
                  onClick={() => setTab(item.key)}
                >
                  <span>{item.label}</span>
                </button>
              ))}
            </div>
          </div>
          <div className={styles.configPanel}>
            {tab === 'mode' && (
              <div>
                {MODES.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={cn(styles.radioCard, mode === item.value && styles.active)}
                    onClick={() => setMode(item.value)}
                  >
                    <span className={styles.radioDot} />
                    <span>
                      <b>{item.label}</b>
                      <small>{item.desc}</small>
                    </span>
                  </button>
                ))}
                <div className={styles.switchRow}>
                  <div className={styles.switchText}>
                    <strong>
                      结果重排
                      <span
                        className={styles.tip}
                        title="使用重排模型对召回结果重新排序，提升结果准确度"
                      >
                        {' '}
                        <Icon name="info" size={ICON_SIZE.xs} />
                      </span>
                    </strong>
                    <small>使用重排模型对检索结果进行二次排序</small>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={rerank}
                    aria-label="结果重排"
                    className={cn(styles.toggle, rerank && styles.on)}
                    onClick={() => setRerank(!rerank)}
                  />
                </div>
              </div>
            )}
            {tab === 'filter' && (
              <div style={{ paddingTop: 12 }}>
                <div className={styles.rangeRow}>
                  <span className={styles.rangeLbl}>
                    引用上限
                    <span className={styles.tip} title="最多返回的相关分块数量">
                      <Icon name="info" size={ICON_SIZE.xs} />
                    </span>
                  </span>
                  <input
                    type="range"
                    min={1}
                    max={20}
                    step={1}
                    value={limit}
                    aria-label="引用上限"
                    onChange={(event) => setLimit(Number(event.target.value))}
                  />
                  <input
                    className={styles.rangeNum}
                    type="number"
                    min={1}
                    max={20}
                    value={limit}
                    aria-label="引用上限数值"
                    onChange={(event) =>
                      setLimit(Math.min(20, Math.max(1, Number(event.target.value) || 1)))
                    }
                  />
                </div>
                <div className={styles.rangeRow}>
                  <span className={styles.rangeLbl}>
                    最低相关度
                    <span className={styles.tip} title="低于该相关度的结果将被过滤">
                      <Icon name="info" size={ICON_SIZE.xs} />
                    </span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={similarity}
                    aria-label="最低相关度"
                    onChange={(event) => setSimilarity(Number(event.target.value))}
                  />
                  <input
                    className={styles.rangeNum}
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={similarity}
                    aria-label="最低相关度数值"
                    onChange={(event) =>
                      setSimilarity(Math.min(1, Math.max(0, Number(event.target.value) || 0)))
                    }
                  />
                </div>
                <p className={styles.nosimTip}>
                  低于最低相关度的检索结果将被过滤；引用上限控制单次检索最多返回的分块数量。
                </p>
              </div>
            )}
            {tab === 'optimize' && (
              <div className={styles.nosimTip} style={{ paddingTop: 12 }}>
                问题优化配置暂未开放，当前版本仅支持在知识库级别通过自定义提示词调整问答对提取规则。
              </div>
            )}
            {error && <p className={styles.delWarn}>{error}</p>}
          </div>
        </div>
      )}
    </Modal>
  )
}
