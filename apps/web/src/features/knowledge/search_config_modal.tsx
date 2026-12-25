import { useId, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useMutation } from '@tanstack/react-query'
import {
  kbApi,
  type Model,
  type Provider,
  type SearchConfig,
  type SearchConfigUpdate,
} from '../../api/endpoints'
import { Icon } from '../../components/ui/icon'
import { Modal } from '../../components/ui/modal'
import { cn } from '../../lib/cn'
import ui from '../../components/ui/ui.module.css'
import styles from './knowledge.module.css'
import { isUsableModel, kbErrorText } from './knowledge_utils'
import { ICON_SIZE } from '../../lib/icon_size'

type ConfigTab = 'searchMode' | 'limit' | 'queryExtension'

interface SearchConfigModalProps {
  kbId: string
  config: SearchConfig
  models: Model[]
  providers: Provider[]
  onClose: () => void
  onSaved: (config: SearchConfig) => void
}

interface ConfigDraft {
  search_mode: 'embedding' | 'full_text' | 'mixed'
  embedding_weight: number
  using_rerank: boolean
  rerank_model_id: string | null
  rerank_candidate_num: number
  rerank_weight: number
  limit: number
  similarity: number
  query_extension: boolean
  query_extension_model_id: string | null
  query_extension_prompt: string
}

const TABS: Array<{ key: ConfigTab; label: string }> = [
  { key: 'searchMode', label: '搜索方式' },
  { key: 'limit', label: '搜索过滤' },
  { key: 'queryExtension', label: '问题优化' },
]

const MODE_OPTIONS: Array<{
  value: ConfigDraft['search_mode']
  title: string
  description: string
}> = [
  {
    value: 'embedding',
    title: '语义检索',
    description: '使用向量进行文本相关性查询',
  },
  {
    value: 'full_text',
    title: '全文检索',
    description: '使用传统的全文检索，适合查找一些关键词和主谓语特殊的数据',
  },
  {
    value: 'mixed',
    title: '混合检索',
    description: '使用向量检索与全文检索的综合结果返回，使用 RRF 算法进行排序。',
  },
]

const DEFAULT_CONFIG: Required<Omit<ConfigDraft, 'query_extension_prompt'>> & {
  query_extension_prompt: string
} = {
  search_mode: 'mixed',
  embedding_weight: 0.5,
  using_rerank: false,
  rerank_model_id: null,
  rerank_candidate_num: 30,
  rerank_weight: 0.5,
  limit: 5000,
  similarity: 0,
  query_extension: false,
  query_extension_model_id: null,
  query_extension_prompt: '',
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

function normalizeInt(value: number, min: number, max: number, step = 1): number {
  const clamped = clamp(value, min, max)
  const stepped = Math.round(clamped / step) * step
  return clamp(stepped, min, max)
}

function normalizeDecimal(value: number, min: number, max: number): number {
  return round2(clamp(value, min, max))
}

function draftFromConfig(config: SearchConfig): ConfigDraft {
  return {
    search_mode: config.search_mode ?? DEFAULT_CONFIG.search_mode,
    embedding_weight: config.embedding_weight ?? DEFAULT_CONFIG.embedding_weight,
    using_rerank: config.using_rerank ?? DEFAULT_CONFIG.using_rerank,
    rerank_model_id: config.rerank_model_id ?? null,
    rerank_candidate_num: config.rerank_candidate_num ?? DEFAULT_CONFIG.rerank_candidate_num,
    rerank_weight: config.rerank_weight ?? DEFAULT_CONFIG.rerank_weight,
    limit: config.limit ?? DEFAULT_CONFIG.limit,
    similarity: config.similarity ?? DEFAULT_CONFIG.similarity,
    query_extension: config.query_extension ?? DEFAULT_CONFIG.query_extension,
    query_extension_model_id: config.query_extension_model_id ?? null,
    query_extension_prompt: config.query_extension_prompt ?? '',
  }
}

export function SearchConfigModal({
  kbId,
  config,
  models,
  providers,
  onClose,
  onSaved,
}: SearchConfigModalProps) {
  const ids = useId()
  const [tab, setTab] = useState<ConfigTab>('searchMode')
  const [draft, setDraft] = useState<ConfigDraft>(() => draftFromConfig(config))
  const [error, setError] = useState<string | null>(null)

  const rerankModels = useMemo(
    () => models.filter((model) => model.type === 'rerank' && isUsableModel(model, providers)),
    [models, providers],
  )
  const chatModels = useMemo(
    () => models.filter((model) => model.type === 'chat' && isUsableModel(model, providers)),
    [models, providers],
  )

  const mutation = useMutation({
    mutationFn: (body: SearchConfigUpdate) => kbApi.updateSearchConfig(kbId, body),
    onMutate: () => setError(null),
    onSuccess: (updated) => onSaved(updated),
    onError: (err) => setError(kbErrorText(err, '保存搜索配置失败，请稍后重试')),
  })

  const patchDraft = (patch: Partial<ConfigDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }))
    if (error) setError(null)
  }

  const toggleRerank = (checked: boolean) => {
    if (checked && !draft.rerank_model_id && rerankModels.length > 0) {
      patchDraft({ using_rerank: true, rerank_model_id: rerankModels[0]!.id })
      return
    }
    patchDraft({ using_rerank: checked })
  }

  const toggleQueryExtension = (checked: boolean) => {
    if (checked && !draft.query_extension_model_id && chatModels.length > 0) {
      patchDraft({ query_extension: true, query_extension_model_id: chatModels[0]!.id })
      return
    }
    patchDraft({ query_extension: checked })
  }

  const validate = (): string | null => {
    if (draft.using_rerank) {
      if (!draft.rerank_model_id) {
        setTab('searchMode')
        return '开启结果重排前，请选择可用的重排模型'
      }
      if (!rerankModels.some((model) => model.id === draft.rerank_model_id)) {
        setTab('searchMode')
        return '所选重排模型当前不可用，请重新选择'
      }
    }
    if (draft.query_extension) {
      if (!draft.query_extension_model_id) {
        setTab('queryExtension')
        return '开启问题优化前，请选择可用的对话模型'
      }
      if (!chatModels.some((model) => model.id === draft.query_extension_model_id)) {
        setTab('queryExtension')
        return '所选问题优化模型当前不可用，请重新选择'
      }
    }
    return null
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (mutation.isPending) return
    const validationError = validate()
    if (validationError) {
      setError(validationError)
      return
    }
    const prompt = draft.query_extension_prompt.trim()
    const body: SearchConfigUpdate = {
      search_mode: draft.search_mode,
      embedding_weight: normalizeDecimal(draft.embedding_weight, 0.1, 0.9),
      using_rerank: draft.using_rerank,
      rerank_model_id: draft.using_rerank ? draft.rerank_model_id : null,
      rerank_candidate_num: normalizeInt(draft.rerank_candidate_num, 10, 100, 10),
      rerank_weight: normalizeDecimal(draft.rerank_weight, 0.1, 1),
      limit: normalizeInt(draft.limit, 100, 20000),
      similarity: normalizeDecimal(draft.similarity, 0, 1),
      query_extension: draft.query_extension,
      query_extension_model_id: draft.query_extension ? draft.query_extension_model_id : null,
      query_extension_prompt: prompt ? prompt : null,
    }
    mutation.mutate(body)
  }

  const fullTextWeight = round2(1 - draft.embedding_weight)
  const showSimilarity = draft.using_rerank || draft.search_mode === 'embedding'

  return (
    <Modal
      open
      title="搜索配置"
      description="配置搜索方式、引用上限、结果重排与问题优化；保存后立即生效并在刷新后保持"
      size="lg"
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
            {mutation.isPending ? '保存中…' : '保存配置'}
          </button>
        </>
      }
    >
      <form id={`${ids}-form`} className={styles.configForm} onSubmit={handleSubmit} noValidate>
        <div className={styles.configTabs} role="tablist" aria-label="搜索配置分类">
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              id={`${ids}-tab-${item.key}`}
              aria-selected={tab === item.key}
              aria-controls={`${ids}-panel-${item.key}`}
              tabIndex={tab === item.key ? 0 : -1}
              className={cn(styles.configTab, tab === item.key && styles.configTabActive)}
              onClick={() => setTab(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {tab === 'searchMode' && (
          <div
            id={`${ids}-panel-searchMode`}
            className={styles.configPanel}
            role="tabpanel"
            aria-labelledby={`${ids}-tab-searchMode`}
          >
            <div className={styles.modeList} role="radiogroup" aria-label="搜索方式">
              {MODE_OPTIONS.map((option) => (
                <label
                  key={option.value}
                  className={cn(
                    styles.modeCard,
                    draft.search_mode === option.value && styles.modeCardActive,
                  )}
                >
                  <input
                    type="radio"
                    name={`${ids}-search-mode`}
                    value={option.value}
                    checked={draft.search_mode === option.value}
                    aria-label={option.title}
                    className={styles.modeInput}
                    onChange={() => patchDraft({ search_mode: option.value })}
                  />
                  <span className={styles.modeRadio} aria-hidden="true" />
                  <span className={styles.modeBody}>
                    <span className={styles.modeTitle}>{option.title}</span>
                    <span className={styles.modeDesc}>{option.description}</span>
                  </span>
                </label>
              ))}
            </div>

            {draft.search_mode === 'mixed' && (
              <div className={styles.configSubPanel}>
                <div className={styles.weightHead}>
                  <span>混合检索权重</span>
                  <span className={styles.weightValues}>
                    语义 <b>{draft.embedding_weight.toFixed(2)}</b> · 全文{' '}
                    <b>{fullTextWeight.toFixed(2)}</b>
                  </span>
                </div>
                <div className={styles.rangeRow}>
                  <input
                    type="range"
                    className={styles.range}
                    aria-label="语义检索权重"
                    min={0.1}
                    max={0.9}
                    step={0.01}
                    value={draft.embedding_weight}
                    onChange={(event) =>
                      patchDraft({
                        embedding_weight: round2(clamp(Number(event.target.value), 0.1, 0.9)),
                      })
                    }
                  />
                  <input
                    type="number"
                    className={cn(ui.input, styles.numInput)}
                    aria-label="语义检索权重数值"
                    min={0.1}
                    max={0.9}
                    step={0.01}
                    value={draft.embedding_weight}
                    onChange={(event) =>
                      patchDraft({
                        embedding_weight: normalizeDecimal(Number(event.target.value), 0.1, 0.9),
                      })
                    }
                    onBlur={(event) =>
                      patchDraft({
                        embedding_weight: normalizeDecimal(Number(event.target.value), 0.1, 0.9),
                      })
                    }
                  />
                </div>
                <p className={ui.hint}>
                  权重越高，语义（向量）结果占比越大；全文权重自动补足为 1 − 语义权重，范围
                  0.1–0.9。
                </p>
              </div>
            )}

            <div className={styles.configSwitchRow}>
              <div className={styles.switchLabel}>
                <span className={styles.switchTitle}>结果重排</span>
                <span className={styles.switchDesc}>
                  使用重排模型对候选分段进行二次排序，可增强综合排名。
                  {rerankModels.length === 0 && (
                    <>
                      {' '}
                      暂无可用的重排模型，
                      <Link
                        to="/models?type=rerank&from=kb-search-config"
                        className={styles.inlineLink}
                      >
                        去模型服务添加
                      </Link>
                      。
                    </>
                  )}
                </span>
              </div>
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  className={styles.switchInput}
                  aria-label="结果重排"
                  checked={draft.using_rerank}
                  disabled={rerankModels.length === 0 && !draft.using_rerank}
                  onChange={(event) => toggleRerank(event.target.checked)}
                />
                <span className={styles.switchTrack} aria-hidden="true" />
              </label>
            </div>

            {draft.using_rerank && (
              <div className={styles.configSubPanel}>
                <div className={styles.configFormRow}>
                  <label className={ui.label} htmlFor={`${ids}-rerank-model`}>
                    重排模型
                  </label>
                  <div className={styles.configControl}>
                    <select
                      id={`${ids}-rerank-model`}
                      className={ui.select}
                      value={draft.rerank_model_id ?? ''}
                      onChange={(event) =>
                        patchDraft({ rerank_model_id: event.target.value || null })
                      }
                    >
                      <option value="">
                        {rerankModels.length > 0 ? '请选择重排模型' : '暂无可用重排模型'}
                      </option>
                      {draft.rerank_model_id &&
                        !rerankModels.some((model) => model.id === draft.rerank_model_id) && (
                          <option value={draft.rerank_model_id}>
                            当前配置的重排模型（不可用）
                          </option>
                        )}
                      {rerankModels.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.name}
                        </option>
                      ))}
                    </select>
                    {rerankModels.length === 0 && (
                      <p className={ui.hint}>
                        暂无可用的重排模型。请先在模型服务添加并启用重排模型，且确保供应商密钥校验通过。
                        <Link
                          to="/models?type=rerank&from=kb-search-config"
                          className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                          style={{ marginLeft: 'var(--as-space-6)' }}
                        >
                          去模型服务添加
                        </Link>
                      </p>
                    )}
                  </div>
                </div>

                <div className={styles.configFormRow}>
                  <label className={ui.label} htmlFor={`${ids}-rerank-candidates`}>
                    重排候选数
                  </label>
                  <div className={styles.configControl}>
                    <div className={styles.rangeRow}>
                      <input
                        type="range"
                        className={styles.range}
                        aria-label="重排候选数滑块"
                        min={10}
                        max={100}
                        step={10}
                        value={draft.rerank_candidate_num}
                        onChange={(event) =>
                          patchDraft({
                            rerank_candidate_num: normalizeInt(
                              Number(event.target.value),
                              10,
                              100,
                              10,
                            ),
                          })
                        }
                      />
                      <input
                        id={`${ids}-rerank-candidates`}
                        type="number"
                        className={cn(ui.input, styles.numInput)}
                        min={10}
                        max={100}
                        step={10}
                        value={draft.rerank_candidate_num}
                        onChange={(event) =>
                          patchDraft({
                            rerank_candidate_num: normalizeInt(
                              Number(event.target.value),
                              10,
                              100,
                              10,
                            ),
                          })
                        }
                        onBlur={(event) =>
                          patchDraft({
                            rerank_candidate_num: normalizeInt(
                              Number(event.target.value),
                              10,
                              100,
                              10,
                            ),
                          })
                        }
                      />
                    </div>
                    <p className={ui.hint}>
                      从召回结果中最多取前 N 条分段送入重排模型，范围 10–100，步长 10。
                    </p>
                  </div>
                </div>

                <div className={styles.configFormRow}>
                  <label className={ui.label} htmlFor={`${ids}-rerank-weight`}>
                    重排权重
                  </label>
                  <div className={styles.configControl}>
                    <div className={styles.rangeRow}>
                      <input
                        type="range"
                        className={styles.range}
                        aria-label="重排权重滑块"
                        min={0.1}
                        max={1}
                        step={0.01}
                        value={draft.rerank_weight}
                        onChange={(event) =>
                          patchDraft({
                            rerank_weight: normalizeDecimal(Number(event.target.value), 0.1, 1),
                          })
                        }
                      />
                      <input
                        id={`${ids}-rerank-weight`}
                        type="number"
                        className={cn(ui.input, styles.numInput)}
                        min={0.1}
                        max={1}
                        step={0.01}
                        value={draft.rerank_weight}
                        onChange={(event) =>
                          patchDraft({
                            rerank_weight: normalizeDecimal(Number(event.target.value), 0.1, 1),
                          })
                        }
                        onBlur={(event) =>
                          patchDraft({
                            rerank_weight: normalizeDecimal(Number(event.target.value), 0.1, 1),
                          })
                        }
                      />
                    </div>
                    <p className={ui.hint}>重排分数与原始召回分数的融合权重，范围 0.1–1。</p>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'limit' && (
          <div
            id={`${ids}-panel-limit`}
            className={styles.configPanel}
            role="tabpanel"
            aria-labelledby={`${ids}-tab-limit`}
          >
            <div className={styles.configFormRow}>
              <label className={ui.label} htmlFor={`${ids}-search-limit`}>
                引用上限（tokens）
              </label>
              <div className={styles.configControl}>
                <div className={styles.rangeRow}>
                  <input
                    type="range"
                    className={styles.range}
                    aria-label="引用上限滑块"
                    min={100}
                    max={20000}
                    step={100}
                    value={draft.limit}
                    onChange={(event) =>
                      patchDraft({
                        limit: normalizeInt(Number(event.target.value), 100, 20000),
                      })
                    }
                  />
                  <input
                    id={`${ids}-search-limit`}
                    type="number"
                    className={cn(ui.input, styles.numInput)}
                    min={100}
                    max={20000}
                    step={100}
                    value={draft.limit}
                    onChange={(event) =>
                      patchDraft({
                        limit: normalizeInt(Number(event.target.value), 100, 20000),
                      })
                    }
                    onBlur={(event) =>
                      patchDraft({
                        limit: normalizeInt(Number(event.target.value), 100, 20000),
                      })
                    }
                  />
                </div>
                <p className={ui.hint}>
                  单次搜索最多引用的 token 数量，范围 100–20000；超出预算的分段按排序依次截断。
                </p>
              </div>
            </div>

            <div className={styles.configFormRow}>
              <span className={ui.label}>最低相关度</span>
              <div className={styles.configControl}>
                {showSimilarity ? (
                  <>
                    <div className={styles.rangeRow}>
                      <input
                        type="range"
                        className={styles.range}
                        aria-label="最低相关度滑块"
                        min={0}
                        max={1}
                        step={0.01}
                        value={draft.similarity}
                        onChange={(event) =>
                          patchDraft({
                            similarity: normalizeDecimal(Number(event.target.value), 0, 1),
                          })
                        }
                      />
                      <input
                        type="number"
                        className={cn(ui.input, styles.numInput)}
                        aria-label="最低相关度数值"
                        min={0}
                        max={1}
                        step={0.01}
                        value={draft.similarity}
                        onChange={(event) =>
                          patchDraft({
                            similarity: normalizeDecimal(Number(event.target.value), 0, 1),
                          })
                        }
                        onBlur={(event) =>
                          patchDraft({
                            similarity: normalizeDecimal(Number(event.target.value), 0, 1),
                          })
                        }
                      />
                    </div>
                    <p className={ui.hint}>
                      0
                      表示不过滤；不同索引模型的相关度有区别，请结合搜索测试调整。混合检索未开启重排时该值不生效。
                    </p>
                  </>
                ) : (
                  <div className={styles.unsupportedBox}>
                    仅使用结果重排或语义检索时，支持相关度过滤
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {tab === 'queryExtension' && (
          <div
            id={`${ids}-panel-queryExtension`}
            className={styles.configPanel}
            role="tabpanel"
            aria-labelledby={`${ids}-tab-queryExtension`}
          >
            <p className={styles.configIntro}>
              开启问题优化功能，可以提高连续对话时知识库搜索的精度。开启后在进行知识库搜索时，会根据对话记录利用
              AI 补全问题缺失的信息。
            </p>
            <div className={styles.configSwitchRow}>
              <div className={styles.switchLabel}>
                <span className={styles.switchTitle}>使用问题优化</span>
                <span className={styles.switchDesc}>使用对话模型补全或扩展当前检索问题。</span>
              </div>
              <label className={styles.switch}>
                <input
                  type="checkbox"
                  className={styles.switchInput}
                  aria-label="使用问题优化"
                  checked={draft.query_extension}
                  onChange={(event) => toggleQueryExtension(event.target.checked)}
                />
                <span className={styles.switchTrack} aria-hidden="true" />
              </label>
            </div>

            {draft.query_extension && (
              <div className={styles.configSubPanel}>
                <div className={styles.configFormRow}>
                  <label className={ui.label} htmlFor={`${ids}-extension-model`}>
                    AI 模型
                  </label>
                  <div className={styles.configControl}>
                    <select
                      id={`${ids}-extension-model`}
                      className={ui.select}
                      value={draft.query_extension_model_id ?? ''}
                      onChange={(event) =>
                        patchDraft({ query_extension_model_id: event.target.value || null })
                      }
                    >
                      <option value="">
                        {chatModels.length > 0 ? '请选择问题优化模型' : '暂无可用对话模型'}
                      </option>
                      {draft.query_extension_model_id &&
                        !chatModels.some(
                          (model) => model.id === draft.query_extension_model_id,
                        ) && (
                          <option value={draft.query_extension_model_id}>
                            当前配置的对话模型（不可用）
                          </option>
                        )}
                      {chatModels.map((model) => (
                        <option key={model.id} value={model.id}>
                          {model.name}
                        </option>
                      ))}
                    </select>
                    {chatModels.length === 0 && (
                      <p className={ui.hint}>
                        暂无可用的对话模型。请先在模型服务添加并启用对话模型，且确保供应商密钥校验通过。
                        <Link
                          to="/models?type=chat&from=kb-search-config"
                          className={cn(ui.btn, ui.btnSm, ui.btnOutline)}
                          style={{ marginLeft: 'var(--as-space-6)' }}
                        >
                          去模型服务添加
                        </Link>
                      </p>
                    )}
                  </div>
                </div>

                <div className={ui.field}>
                  <label className={ui.label} htmlFor={`${ids}-extension-prompt`}>
                    对话背景描述
                  </label>
                  <textarea
                    id={`${ids}-extension-prompt`}
                    className={cn(ui.textarea, styles.configTextarea)}
                    value={draft.query_extension_prompt}
                    maxLength={2000}
                    rows={5}
                    placeholder={'例如：\n关于产品退款与售后服务的问题。\n当前对话与订单售后有关。'}
                    onChange={(event) => patchDraft({ query_extension_prompt: event.target.value })}
                    onBlur={(event) =>
                      patchDraft({ query_extension_prompt: event.target.value.trim() })
                    }
                  />
                  <p className={ui.hint}>
                    描述当前对话的范围，便于 AI 为当前问题补全和扩展；最多 2000 个字符。
                  </p>
                </div>
              </div>
            )}
          </div>
        )}

        {error && (
          <div className={styles.modalError} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>{error}</span>
          </div>
        )}
      </form>
    </Modal>
  )
}
