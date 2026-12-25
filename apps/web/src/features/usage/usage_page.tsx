import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { useAuth } from '../../auth_context'
import {
  modelsApi,
  newIdempotencyKey,
  settingsApi,
  usageApi,
  waitForDataJob,
  type DataJob,
  type UsageEventItem,
  type UsageRange,
  type UsageSource,
} from '../../api/endpoints'
import { ShellPlaceholder } from '../../components/layout/app_shell'
import { Icon } from '../../components/ui/icon'
import { useToast } from '../../components/ui/toast'
import { errorMessage } from '../../lib/errors'
import { cn } from '../../lib/cn'
import { formatDateTime, formatNumber, formatPercent, formatTokenCount } from '../../lib/format'
import ui from '../../components/ui/ui.module.css'
import { BudgetCard } from '../models/budget_card'
import styles from './usage_page.module.css'
import { ICON_SIZE } from '../../lib/icon_size'

const RANGE_OPTIONS: Array<{ value: UsageRange; label: string; desc: string }> = [
  { value: 'month', label: '本月', desc: '按本月自然月汇总 Token 消耗' },
  { value: '7d', label: '近 7 天', desc: '按最近 7 天汇总 Token 消耗' },
  { value: '30d', label: '近 30 天', desc: '按最近 30 天汇总 Token 消耗' },
]

const SOURCE_LABELS: Record<UsageSource, string> = {
  chat: '对话',
  agent_trial: '智能体试运行',
  scheduled_task: '定时任务',
  model_test: '模型测试',
  kb_ingest_embedding: '知识库嵌入',
  kb_ingest_llm: '知识库解析',
  kb_query_embedding: '知识库检索嵌入',
  kb_rerank: '知识库重排',
  kb_query_optimize: '知识库查询优化',
}

const SOURCE_OPTIONS = Object.entries(SOURCE_LABELS) as Array<[UsageSource, string]>

interface UsageEventRow extends UsageEventItem {
  [key: string]: unknown
}

function eventRows(items: Array<Record<string, unknown>> | undefined): UsageEventRow[] {
  return (items ?? []).map((item) => ({
    id: String(item.id ?? ''),
    ts: String(item.ts ?? ''),
    model_id: typeof item.model_id === 'string' ? item.model_id : null,
    model_name: String(item.model_name ?? '—'),
    provider_name: String(item.provider_name ?? '—'),
    source: String(item.source ?? ''),
    agent_id: typeof item.agent_id === 'string' ? item.agent_id : null,
    task_id: typeof item.task_id === 'string' ? item.task_id : null,
    conversation_id: typeof item.conversation_id === 'string' ? item.conversation_id : null,
    input_tokens: Number(item.input_tokens ?? 0),
    output_tokens: Number(item.output_tokens ?? 0),
    calls: Number(item.calls ?? 0),
    usage_estimated: Boolean(item.usage_estimated),
    cost_estimate: Number(item.cost_estimate ?? 0),
    status: String(item.status ?? 'succeeded'),
  }))
}

function sourceLabel(source: string): string {
  return SOURCE_LABELS[source as UsageSource] ?? source
}

function statusLabel(status: string): string {
  if (status === 'succeeded') return '成功'
  if (status === 'failed') return '失败'
  if (status === 'blocked') return '拦截'
  return status
}

function formatCost(value: number): string {
  if (!Number.isFinite(value)) return '¥0.00'
  if (value > 0 && value < 0.01) return `¥${value.toFixed(4)}`
  return `¥${value.toFixed(2)}`
}

function exportResultOf(job: DataJob | null): {
  downloadUrl: string | null
  rowCount: number | null
} {
  const result = (job?.result ?? {}) as Record<string, unknown>
  return {
    downloadUrl: typeof result.download_url === 'string' ? result.download_url : null,
    rowCount: typeof result.row_count === 'number' ? result.row_count : null,
  }
}

export function UsagePage() {
  const { user } = useAuth()
  const { toast } = useToast()
  const [range, setRange] = useState<UsageRange>('month')
  const [modelFilter, setModelFilter] = useState('')
  const [sourceFilter, setSourceFilter] = useState('')
  const [tableTab, setTableTab] = useState<'summary' | 'detail'>('summary')
  const [budgetOpen, setBudgetOpen] = useState(false)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exportJob, setExportJob] = useState<DataJob | null>(null)

  useEffect(() => {
    setExportJob(null)
    setExportError(null)
  }, [range, modelFilter, sourceFilter])

  const summaryQuery = useQuery({
    queryKey: ['usage', 'summary', user?.id, range, modelFilter, sourceFilter],
    queryFn: () =>
      settingsApi.usageSummary({
        range,
        ...(modelFilter ? { model: modelFilter } : {}),
        ...(sourceFilter ? { source: sourceFilter as UsageSource } : {}),
      }),
    enabled: Boolean(user),
  })

  const modelsQuery = useQuery({
    queryKey: ['models', user?.id],
    queryFn: () => modelsApi.listModels(),
    enabled: Boolean(user),
  })

  const eventsQuery = useInfiniteQuery({
    queryKey: ['usage', 'events', user?.id, range, modelFilter, sourceFilter],
    queryFn: ({ pageParam }) =>
      usageApi.events({
        range,
        ...(modelFilter ? { model: modelFilter } : {}),
        ...(sourceFilter ? { source: sourceFilter as UsageSource } : {}),
        cursor: pageParam,
        limit: 20,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: Boolean(user) && tableTab === 'detail',
  })

  const summary = summaryQuery.data
  const totals = summary?.totals ?? {}
  const totalCalls = totals.calls ?? 0
  const inputTokens = totals.input_tokens ?? 0
  const outputTokens = totals.output_tokens ?? 0
  const totalTokens = inputTokens + outputTokens
  const totalCost = totals.cost_estimate ?? 0
  const estimatedCalls = totals.estimated_calls ?? 0
  const byModel = useMemo(
    () =>
      (summary?.by_model ?? []).map((row) => ({
        modelName: String(row.model_name ?? '—'),
        calls: Number(row.calls ?? 0),
        inputTokens: Number(row.input_tokens ?? 0),
        outputTokens: Number(row.output_tokens ?? 0),
        cost: Number(row.cost_estimate ?? 0),
      })),
    [summary?.by_model],
  )
  const byDay = useMemo(
    () =>
      (summary?.by_day ?? [])
        .map((row) => ({
          date: String(row.date ?? ''),
          tokens: Number(row.input_tokens ?? 0) + Number(row.output_tokens ?? 0),
        }))
        .filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.date)),
    [summary?.by_day],
  )
  const budget = summary?.budget ?? {}
  const budgetStatus = budget.monthly_token_budget ? (budget.status ?? 'normal') : 'normal'
  const modelOptions = useMemo(() => {
    const names = new Set<string>()
    for (const model of modelsQuery.data?.items ?? []) names.add(model.name)
    for (const row of summary?.by_model ?? []) {
      if (typeof row.model_name === 'string') names.add(row.model_name)
    }
    return Array.from(names).sort((left, right) => left.localeCompare(right, 'zh-CN'))
  }, [modelsQuery.data, summary?.by_model])
  const eventItems = useMemo(
    () => eventRows(eventsQuery.data?.pages.flatMap((page) => page.items)),
    [eventsQuery.data],
  )
  const chartMax = Math.max(1, ...byDay.map((row) => row.tokens))
  const rangeMeta = RANGE_OPTIONS.find((option) => option.value === range) ?? RANGE_OPTIONS[0]!
  const budgetPercent = Math.min(100, Math.round((budget.ratio ?? 0) * 100))
  const budgetRemaining =
    budget.remaining_tokens !== undefined && budget.remaining_tokens !== null
      ? budget.remaining_tokens
      : Math.max(0, (budget.monthly_token_budget ?? 0) - (budget.used_tokens ?? 0))
  const exportOutcome = exportResultOf(exportJob)
  // 失败/取消是错误通道，用 alert 立即播报；成功与进行中仍是状态通道（status, polite）。
  const exportJobFailed = exportJob?.status === 'failed' || exportJob?.status === 'canceled'

  const onRangeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    const index = RANGE_OPTIONS.findIndex((option) => option.value === range)
    const delta = event.key === 'ArrowRight' ? 1 : -1
    const next = RANGE_OPTIONS[(index + delta + RANGE_OPTIONS.length) % RANGE_OPTIONS.length]!
    setRange(next.value)
    window.requestAnimationFrame(() =>
      document.getElementById(`usage-range-${next.value}`)?.focus(),
    )
  }

  const onTableKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    const next = tableTab === 'summary' ? 'detail' : 'summary'
    setTableTab(next)
    window.requestAnimationFrame(() => document.getElementById(`usage-tab-${next}`)?.focus())
  }

  const handleExport = async () => {
    if (exportBusy) return
    setExportBusy(true)
    setExportError(null)
    setExportJob(null)
    try {
      const created = await usageApi.exportCsv(
        {
          range,
          ...(modelFilter ? { model: modelFilter } : {}),
          ...(sourceFilter ? { source: sourceFilter as UsageSource } : {}),
        },
        newIdempotencyKey('usage-export'),
      )
      setExportJob(created)
      const finished = await waitForDataJob(created.id)
      setExportJob(finished)
    } catch (err) {
      setExportError(errorMessage(err))
    } finally {
      setExportBusy(false)
    }
  }

  const handleRetryExportJob = async () => {
    if (!exportJob || exportBusy) return
    setExportBusy(true)
    try {
      const finished = await waitForDataJob(exportJob.id)
      setExportJob(finished)
      if (finished.status === 'succeeded') toast('用量 CSV 导出完成')
    } catch (err) {
      // 已有任务时失败只保留在横幅这一处载体，不再额外写行内错误
      setExportJob({ ...exportJob, status: 'failed', error_message: errorMessage(err) })
    } finally {
      setExportBusy(false)
    }
  }

  return (
    <ShellPlaceholder
      title="用量统计"
      description="个人用量看板：看清用了多少、花在哪里"
      actions={
        <div className={styles.headActions}>
          <button
            type="button"
            className={cn(ui.btn, ui.btnOutline, ui.btnSm)}
            onClick={() => setBudgetOpen(true)}
          >
            <Icon name="chart" size={ICON_SIZE.md} />
            设置预算
          </button>
          <button
            type="button"
            className={cn(ui.btn, ui.btnPrimary, ui.btnSm)}
            disabled={exportBusy}
            onClick={() => void handleExport()}
          >
            {exportBusy ? '正在导出…' : '导出 CSV'}
          </button>
        </div>
      }
    >
      <div className={styles.stack}>
        <div className={styles.notice}>
          <Icon name="info" size={ICON_SIZE.md} />
          <span>
            用量口径：记录主页对话、智能体试运行、定时任务与知识库处理中的模型调用；Token
            优先采用供应商返回值，缺失时按文本估算并标注；费用按已配置的估算单价计算，不代表供应商真实账单。
          </span>
        </div>

        <div className={styles.toolbar}>
          <div
            className={styles.segmented}
            role="tablist"
            aria-label="时间范围"
            onKeyDown={onRangeKeyDown}
          >
            {RANGE_OPTIONS.map((option) => (
              <button
                key={option.value}
                id={`usage-range-${option.value}`}
                type="button"
                role="tab"
                aria-selected={range === option.value}
                aria-controls="usage-panel"
                tabIndex={range === option.value ? 0 : -1}
                className={cn(styles.segBtn, range === option.value && styles.segBtnActive)}
                onClick={() => setRange(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <div className={styles.filters}>
            <label className={styles.filterLabel} htmlFor="usage-model-filter">
              <span className={styles.visuallyHidden}>按模型筛选</span>
              <select
                id="usage-model-filter"
                className={styles.select}
                value={modelFilter}
                onChange={(event) => setModelFilter(event.target.value)}
              >
                <option value="">全部模型</option>
                {modelFilter && !modelOptions.includes(modelFilter) && (
                  <option value={modelFilter}>{modelFilter}</option>
                )}
                {modelOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className={styles.filterLabel} htmlFor="usage-source-filter">
              <span className={styles.visuallyHidden}>按来源筛选</span>
              <select
                id="usage-source-filter"
                className={styles.select}
                value={sourceFilter}
                onChange={(event) => setSourceFilter(event.target.value)}
              >
                <option value="">全部来源</option>
                {SOURCE_OPTIONS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {/* 单通道：创建任务失败（还没有 job）走行内错误；任务已有状态时一律由下面的横幅承载 */}
        {exportError && !exportJob && (
          <div className={ui.formError} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>{exportError}</span>
            <button
              type="button"
              className={cn(ui.btn, ui.btnOutline, ui.btnSm, styles.exportRetry)}
              onClick={() => void handleExport()}
            >
              重新导出
            </button>
          </div>
        )}
        {exportJob && (
          <div
            className={cn(styles.exportBanner, exportJobFailed && styles.exportBannerFailed)}
            role={exportJobFailed ? 'alert' : 'status'}
            aria-live={exportJobFailed ? 'assertive' : 'polite'}
          >
            <span>
              {exportJob.status === 'succeeded'
                ? `已按当前筛选导出${exportOutcome.rowCount === null ? '' : ` ${exportOutcome.rowCount} 条`}用量记录`
                : exportJob.status === 'failed'
                  ? `导出失败：${exportJob.error_message || '请重试'}`
                  : exportJob.status === 'canceled'
                    ? '导出已取消，可重新发起'
                    : '正在生成用量 CSV，请稍候…'}
            </span>
            {exportOutcome.downloadUrl && (
              <a
                className={cn(ui.btn, ui.btnOutline, ui.btnSm)}
                href={exportOutcome.downloadUrl}
                download
              >
                下载 CSV
              </a>
            )}
            {(exportJob.status === 'failed' || exportJob.status === 'canceled') && (
              <button
                type="button"
                className={cn(ui.btn, ui.btnOutline, ui.btnSm)}
                onClick={() => void handleExport()}
              >
                重新导出
              </button>
            )}
            {exportJob.status !== 'succeeded' &&
              exportJob.status !== 'failed' &&
              exportJob.status !== 'canceled' && (
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                  onClick={() => void handleRetryExportJob()}
                >
                  刷新导出状态
                </button>
              )}
          </div>
        )}

        {summaryQuery.isLoading ? (
          <div className={styles.stateCard} role="status" aria-busy="true">
            <span className={ui.spinner} aria-hidden="true" />
            <span>正在加载用量统计…</span>
          </div>
        ) : summaryQuery.isError ? (
          <div className={styles.stateCard} role="alert">
            <span className={styles.stateIcon} aria-hidden="true">
              <Icon name="alert" size={ICON_SIZE.xl} />
            </span>
            <h2>用量统计加载失败</h2>
            <p>{errorMessage(summaryQuery.error)}</p>
            <button
              type="button"
              className={cn(ui.btn, ui.btnPrimary, ui.btnSm)}
              onClick={() => void summaryQuery.refetch()}
            >
              重新加载
            </button>
          </div>
        ) : (
          <div
            id="usage-panel"
            role="tabpanel"
            aria-label={`${rangeMeta.label}用量`}
            className={styles.stack}
          >
            <section className={styles.kpiGrid} aria-label="用量概览">
              <article className={styles.kpiCard}>
                <div className={styles.kpiLabel}>
                  <span>调用次数</span>
                  {estimatedCalls > 0 && (
                    <span className={styles.mutedChip}>
                      含估算 {formatNumber(estimatedCalls)} 次
                    </span>
                  )}
                </div>
                <div className={styles.kpiValue}>{formatNumber(totalCalls)} 次</div>
                <div className={styles.kpiSub}>覆盖 {byModel.length} 个模型</div>
              </article>
              <article className={styles.kpiCard}>
                <div className={styles.kpiLabel}>
                  <span>Token 总量</span>
                </div>
                <div className={styles.kpiValue}>{formatNumber(totalTokens)}</div>
                <div className={styles.kpiSub}>
                  输入 {formatNumber(inputTokens)} · 输出 {formatNumber(outputTokens)}
                </div>
              </article>
              <article className={styles.kpiCard}>
                <div className={styles.kpiLabel}>
                  <span>估算费用</span>
                  <span className={cn(ui.badge, ui.badgeGray)}>估算</span>
                </div>
                <div className={styles.kpiValue}>{formatCost(totalCost)}</div>
                <div className={styles.kpiSub}>按已配置估算单价计算，非供应商账单</div>
              </article>
            </section>

            {(budgetStatus === 'warning' ||
              budgetStatus === 'exceeded_soft' ||
              budgetStatus === 'exceeded_hard') && (
              <div
                className={cn(
                  styles.budgetAlert,
                  budgetStatus === 'exceeded_hard'
                    ? styles.budgetAlertDanger
                    : styles.budgetAlertWarn,
                )}
                role={budgetStatus === 'exceeded_hard' ? 'alert' : 'status'}
              >
                <Icon name="alert" size={ICON_SIZE.md} />
                <span>
                  {budgetStatus === 'warning'
                    ? `本月 Token 预算已使用 ${formatPercent(budget.ratio)}，达到 80% 提醒阈值，请留意用量或调整预算。`
                    : budgetStatus === 'exceeded_soft'
                      ? `本月 Token 预算已超出 ${formatNumber((budget.used_tokens ?? 0) - (budget.monthly_token_budget ?? 0))} Token；未开启硬限制，仍可继续调用模型。`
                      : `本月 Token 预算已用完且开启硬限制，新的模型调用已暂停；可提高预算或关闭硬限制后继续使用。`}
                </span>
                <button
                  type="button"
                  className={styles.alertLink}
                  onClick={() => setBudgetOpen(true)}
                >
                  调整预算
                </button>
              </div>
            )}

            <div className={styles.dashGrid}>
              <section className={styles.card} aria-labelledby="usage-trend-title">
                <div className={styles.cardHead}>
                  <div>
                    <h2 id="usage-trend-title" className={styles.cardTitle}>
                      用量趋势
                    </h2>
                    <p className={styles.cardDesc}>{rangeMeta.desc}</p>
                  </div>
                  <div className={styles.legend} aria-hidden="true">
                    <span className={styles.legendDot} />
                    <span>Token</span>
                  </div>
                </div>
                {byDay.length === 0 ? (
                  <div className={styles.chartEmpty}>当前时间范围暂无用量记录</div>
                ) : (
                  <div
                    className={styles.chart}
                    role="img"
                    aria-label={`${rangeMeta.label}用量趋势：共 ${byDay.length} 天有用量，最高 ${formatNumber(Math.max(...byDay.map((row) => row.tokens)))} Token`}
                  >
                    <div className={styles.chartBars}>
                      {byDay.map((row) => {
                        const heightPercent =
                          row.tokens === 0
                            ? 0
                            : Math.max(4, Math.round((row.tokens / chartMax) * 100))
                        return (
                          <div
                            key={row.date}
                            className={styles.barCol}
                            title={`${row.date}：${formatNumber(row.tokens)} Token`}
                            aria-hidden="true"
                          >
                            <span
                              className={cn(styles.bar, row.tokens === 0 && styles.barZero)}
                              style={{ height: `${heightPercent}%` }}
                            />
                          </div>
                        )
                      })}
                    </div>
                    <div className={styles.chartAxis} aria-hidden="true">
                      <span>{byDay[0]?.date.slice(5)}</span>
                      {byDay.length > 2 && (
                        <span>{byDay[Math.floor((byDay.length - 1) / 2)]?.date.slice(5)}</span>
                      )}
                      {byDay.length > 1 && <span>{byDay[byDay.length - 1]?.date.slice(5)}</span>}
                    </div>
                  </div>
                )}
              </section>

              <BudgetCard open={budgetOpen} onOpenChange={setBudgetOpen} />
            </div>

            <section className={styles.tableCard} aria-labelledby="usage-table-title">
              <div className={styles.tableHead}>
                <div>
                  <h2 id="usage-table-title" className={styles.cardTitle}>
                    {tableTab === 'summary' ? '模型用量' : '调用记录'}
                  </h2>
                  <p className={styles.cardDesc}>
                    {tableTab === 'summary'
                      ? '按模型汇总当前范围的调用与 Token 消耗'
                      : '当前筛选范围内最近 20 条调用记录，可继续加载更早记录'}
                  </p>
                </div>
                <div
                  className={styles.tableTabs}
                  role="tablist"
                  aria-label="用量明细视图"
                  onKeyDown={onTableKeyDown}
                >
                  <button
                    id="usage-tab-summary"
                    type="button"
                    role="tab"
                    aria-selected={tableTab === 'summary'}
                    aria-controls="usage-detail-panel"
                    tabIndex={tableTab === 'summary' ? 0 : -1}
                    className={cn(styles.tableTab, tableTab === 'summary' && styles.tableTabActive)}
                    onClick={() => setTableTab('summary')}
                  >
                    模型汇总
                  </button>
                  <button
                    id="usage-tab-detail"
                    type="button"
                    role="tab"
                    aria-selected={tableTab === 'detail'}
                    aria-controls="usage-detail-panel"
                    tabIndex={tableTab === 'detail' ? 0 : -1}
                    className={cn(styles.tableTab, tableTab === 'detail' && styles.tableTabActive)}
                    onClick={() => setTableTab('detail')}
                  >
                    调用记录
                  </button>
                </div>
              </div>

              <div
                id="usage-detail-panel"
                role="tabpanel"
                aria-labelledby={tableTab === 'summary' ? 'usage-tab-summary' : 'usage-tab-detail'}
              >
                {tableTab === 'summary' ? (
                  <table className={styles.table} aria-label="模型用量汇总">
                    <thead>
                      <tr>
                        <th scope="col">模型</th>
                        <th scope="col">调用次数</th>
                        <th scope="col">Token（输入 / 输出）</th>
                        <th scope="col">估算费用</th>
                        <th scope="col">占比</th>
                      </tr>
                    </thead>
                    <tbody>
                      {byModel.length === 0 ? (
                        <tr>
                          <td colSpan={5} className={styles.emptyCell}>
                            <div className={styles.emptyIcon} aria-hidden="true">
                              <Icon name="chart" size={ICON_SIZE.lg} />
                            </div>
                            <div className={styles.emptyTitle}>当前筛选暂无用量</div>
                            <p className={styles.emptyDesc}>
                              完成一次模型调用后，这里会按模型汇总调用次数、Token 与估算费用。
                            </p>
                          </td>
                        </tr>
                      ) : (
                        byModel.map((row) => {
                          const tokens = row.inputTokens + row.outputTokens
                          const share = totalTokens > 0 ? tokens / totalTokens : 0
                          return (
                            <tr key={row.modelName}>
                              <td data-label="模型">
                                <strong className={styles.modelName}>{row.modelName}</strong>
                              </td>
                              <td data-label="调用次数">{formatNumber(row.calls)}</td>
                              <td data-label="Token（输入 / 输出）">
                                <span className={styles.tokenCell}>
                                  <strong>{formatNumber(tokens)}</strong>
                                  <small>
                                    输入 {formatNumber(row.inputTokens)} · 输出{' '}
                                    {formatNumber(row.outputTokens)}
                                  </small>
                                </span>
                              </td>
                              <td data-label="估算费用">{formatCost(row.cost)}</td>
                              <td data-label="占比">
                                <div className={styles.share}>
                                  <div
                                    className={styles.shareTrack}
                                    role="progressbar"
                                    aria-label={`${row.modelName} Token 占比`}
                                    aria-valuemin={0}
                                    aria-valuemax={100}
                                    aria-valuenow={Math.round(share * 100)}
                                  >
                                    <span
                                      className={styles.shareFill}
                                      style={{ width: `${Math.round(share * 100)}%` }}
                                    />
                                  </div>
                                  <span>{formatPercent(share)}</span>
                                </div>
                              </td>
                            </tr>
                          )
                        })
                      )}
                    </tbody>
                  </table>
                ) : eventsQuery.isLoading ? (
                  <div className={styles.inlineState} role="status" aria-busy="true">
                    <span className={ui.spinner} aria-hidden="true" />
                    <span>正在加载调用记录…</span>
                  </div>
                ) : eventsQuery.isError ? (
                  <div className={styles.inlineState} role="alert">
                    <span>调用记录加载失败：{errorMessage(eventsQuery.error)}</span>
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnSm)}
                      onClick={() => void eventsQuery.refetch()}
                    >
                      重试
                    </button>
                  </div>
                ) : (
                  <>
                    <table className={styles.table} aria-label="模型调用记录">
                      <thead>
                        <tr>
                          <th scope="col">时间</th>
                          <th scope="col">模型</th>
                          <th scope="col">来源</th>
                          <th scope="col">Token（输入 / 输出）</th>
                          <th scope="col">估算费用</th>
                          <th scope="col">状态</th>
                        </tr>
                      </thead>
                      <tbody>
                        {eventItems.length === 0 ? (
                          <tr>
                            <td colSpan={6} className={styles.emptyCell}>
                              <div className={styles.emptyIcon} aria-hidden="true">
                                <Icon name="chart" size={ICON_SIZE.lg} />
                              </div>
                              <div className={styles.emptyTitle}>当前筛选暂无调用记录</div>
                              <p className={styles.emptyDesc}>
                                调整时间范围、模型或来源筛选后再查看。
                              </p>
                            </td>
                          </tr>
                        ) : (
                          eventItems.map((row) => (
                            <tr key={row.id}>
                              <td data-label="时间">{formatDateTime(row.ts)}</td>
                              <td data-label="模型">
                                <strong className={styles.modelName}>{row.model_name}</strong>
                              </td>
                              <td data-label="来源">{sourceLabel(row.source)}</td>
                              <td data-label="Token（输入 / 输出）">
                                <span className={styles.tokenCell}>
                                  <strong>
                                    {formatNumber(row.input_tokens + row.output_tokens)}
                                  </strong>
                                  <small>
                                    输入 {formatNumber(row.input_tokens)} · 输出{' '}
                                    {formatNumber(row.output_tokens)}
                                  </small>
                                </span>
                              </td>
                              <td data-label="估算费用">
                                {formatCost(row.cost_estimate)}
                                {row.usage_estimated && (
                                  <span className={cn(ui.badge, ui.badgeGray, styles.estBadge)}>
                                    估算
                                  </span>
                                )}
                              </td>
                              <td data-label="状态">
                                <span
                                  className={cn(
                                    ui.badge,
                                    row.status === 'succeeded'
                                      ? ui.badgeGreen
                                      : row.status === 'failed'
                                        ? ui.badgeRed
                                        : ui.badgeAmber,
                                  )}
                                >
                                  {statusLabel(row.status)}
                                </span>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                    {eventsQuery.hasNextPage && (
                      <div className={styles.tableFoot}>
                        <span>已加载 {eventItems.length} 条，更多更早记录可继续加载</span>
                        <button
                          type="button"
                          className={cn(ui.btn, ui.btnSm)}
                          disabled={eventsQuery.isFetchingNextPage}
                          onClick={() => void eventsQuery.fetchNextPage()}
                        >
                          {eventsQuery.isFetchingNextPage ? '正在加载…' : '加载更多'}
                        </button>
                      </div>
                    )}
                    {!eventsQuery.hasNextPage && eventItems.length > 0 && (
                      <div className={styles.tableFoot}>
                        <span>已显示当前筛选范围内全部 {eventItems.length} 条记录</span>
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>

            {budget.monthly_token_budget ? (
              <div className={styles.budgetFoot}>
                本月预算已用 {budgetPercent}%（{formatNumber(budget.used_tokens ?? 0)} /{' '}
                {formatNumber(budget.monthly_token_budget)} Token），剩余{' '}
                {formatTokenCount(budgetRemaining)} Token
              </div>
            ) : null}
          </div>
        )}
      </div>
    </ShellPlaceholder>
  )
}
