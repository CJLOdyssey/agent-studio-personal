import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import {
  auditApi,
  newIdempotencyKey,
  settingsApi,
  waitForDataJob,
  type AuditExportBody,
  type AuditListQuery,
  type AuditLogItem,
  type DataJob,
} from '../api/endpoints'
import { ShellPlaceholder } from '../components/layout/app_shell'
import { Icon } from '../components/ui/icon'
import { errorMessage } from '../lib/errors'
import { formatDateTime } from '../lib/format'
import { cn } from '../lib/cn'
import ui from '../components/ui/ui.module.css'
import styles from './audit_page.module.css'
import { ICON_SIZE } from '../lib/icon_size'

type AuditRange = NonNullable<AuditListQuery['range']>

const RANGE_OPTIONS: Array<{ value: AuditRange; label: string; days: number }> = [
  { value: '7d', label: '近 7 天', days: 7 },
  { value: '30d', label: '近 30 天', days: 30 },
  { value: '90d', label: '近 90 天', days: 90 },
  { value: '180d', label: '近 180 天', days: 180 },
  { value: '365d', label: '近 365 天', days: 365 },
]

const CATEGORIES = [
  '项目',
  '任务',
  '模型服务',
  '智能体',
  '知识库与资源',
  '工具与外部服务',
  '助手',
  '安全',
  '用量统计',
  '账号',
  '系统',
] as const

const ACTION_LABELS: Record<string, string> = {
  'auth.login': '登录账号',
  'auth.email_code_sent': '发送登录验证码',
  'auth.email_verified': '验证邮箱并登录',
  'auth.logout': '退出登录',
  login: '登录账号',
  logout: '退出登录',
  login_failed: '登录失败',
  email_sent: '发送邮箱验证码',
  email_verified: '验证邮箱并登录',
  'settings.updated': '更新系统设置',
  settings_updated: '更新系统设置',
  settings_reset: '恢复默认设置',
  'settings.reset': '恢复默认设置',
  cleanup_completed: '清理过期对话',
  'settings.cleanup': '清理过期对话',
  memory_created: '新增长期记忆',
  memory_create: '新增长期记忆',
  memory_delete: '删除长期记忆',
  memory_deleted: '删除长期记忆',
  session_refresh: '刷新登录会话',
  'data.export_requested': '创建数据导出任务',
  data_export_requested: '创建数据导出任务',
  export_requested: '创建数据导出任务',
  export_completed: '导出任务完成',
  export_failed: '导出任务失败',
  'data.import_started': '提交数据导入',
  data_import_requested: '提交数据导入',
  import_started: '提交数据导入',
  import_requested: '提交数据导入',
  import_completed: '导入备份完成',
  import_failed: '导入备份失败',
  'data.clear_requested': '提交清空业务数据',
  data_clear_requested: '提交清空业务数据',
  data_cleared: '清空业务数据完成',
  data_clear_completed: '清空业务数据完成',
  data_clear_failed: '清空业务数据失败',
  audit_export_requested: '创建审计导出任务',
  audit_export_completed: '审计 CSV 导出完成',
  audit_export_failed: '审计 CSV 导出失败',
  usage_export_requested: '创建用量导出任务',
  usage_export_completed: '用量导出完成',
  usage_export_failed: '用量导出失败',
  conversation_created: '新建对话',
  conversation_deleted: '删除对话',
  provider_created: '新建模型供应商',
  provider_updated: '更新模型供应商',
  provider_deleted: '删除模型供应商',
  model_created: '新建模型',
  model_updated: '更新模型',
  model_deleted: '删除模型',
}

const RESULT_LABELS: Record<string, string> = {
  success: '成功',
  failed: '失败',
  blocked: '已拦截',
}

const RESULT_CLASS: Record<string, string | undefined> = {
  success: styles.resultSuccess,
  failed: styles.resultFailed,
  blocked: styles.resultBlocked,
}

function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action
}

function targetLabel(item: AuditLogItem): string {
  if (item.target) return item.target
  const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata : null
  if (!metadata) return '—'
  for (const key of ['target_name', 'name', 'email_masked', 'file_name', 'job_id']) {
    const value = metadata[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return '—'
}

function formatMetadata(item: AuditLogItem): string | null {
  const metadata = item.metadata
  if (!metadata || typeof metadata !== 'object') return null
  const entries = Object.entries(metadata).filter(
    ([key, value]) =>
      !['request_id', 'ip', 'user_agent'].includes(key) &&
      (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'),
  )
  if (entries.length === 0) return null
  return entries
    .slice(0, 3)
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join(' · ')
}

export function AuditPage() {
  const [range, setRange] = useState<AuditRange>('30d')
  const [category, setCategory] = useState<string>('')
  const [keyword, setKeyword] = useState('')
  const [appliedQ, setAppliedQ] = useState('')
  const [exportJob, setExportJob] = useState<DataJob | null>(null)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  const settingsQuery = useQuery({
    queryKey: ['settings', 'audit-page'],
    queryFn: settingsApi.get,
  })
  const retentionDays = settingsQuery.data?.audit_retention_days ?? 180

  useEffect(() => {
    const current = RANGE_OPTIONS.find((option) => option.value === range)
    if (current && current.days > retentionDays) {
      const next = RANGE_OPTIONS.filter((option) => option.days <= retentionDays).at(-1)
      setRange(next?.value ?? '90d')
    }
  }, [range, retentionDays])

  const allowedRanges = RANGE_OPTIONS.filter((option) => option.days <= retentionDays)

  const auditQuery = useInfiniteQuery({
    queryKey: ['audit-logs', range, category, appliedQ],
    queryFn: ({ pageParam }) =>
      auditApi.list({
        range,
        category: category || undefined,
        q: appliedQ || undefined,
        cursor: pageParam,
        limit: 20,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  })

  const items = auditQuery.data?.pages.flatMap((page) => page.items) ?? []

  const applySearch = () => {
    setAppliedQ(keyword.trim())
  }

  const resetFilters = () => {
    setRange('30d')
    setCategory('')
    setKeyword('')
    setAppliedQ('')
  }

  const handleExport = async () => {
    if (exportBusy) return
    setExportBusy(true)
    setExportError(null)
    setExportJob(null)
    try {
      const body: AuditExportBody = {
        range,
        category: category || undefined,
        q: appliedQ || undefined,
      }
      const created = await auditApi.exportCsv(body, newIdempotencyKey('audit-export'))
      setExportJob(created)
      const finished = await waitForDataJob(created.id)
      setExportJob(finished)
    } catch (err) {
      setExportError(errorMessage(err))
    } finally {
      setExportBusy(false)
    }
  }

  const exportResult = (exportJob?.result ?? {}) as Record<string, unknown>
  const downloadUrl =
    typeof exportResult.download_url === 'string' ? exportResult.download_url : null
  const exportPending =
    exportJob?.status === 'queued' || exportJob?.status === 'running' || exportBusy

  return (
    <ShellPlaceholder
      title="操作记录"
      description={`记录你的登录、配置变更与资源操作，留存 ${retentionDays} 天`}
      actions={
        <div className={styles.headActions}>
          <Link to="/settings#settings-privacy" className={cn(ui.btn, ui.btnGhost, ui.btnSm)}>
            调整留存期
          </Link>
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
        {settingsQuery.isSuccess && retentionDays < 365 && (
          <p className={styles.retentionNote}>
            当前留存期为 {retentionDays} 天：超出该范围的筛选会被拒绝，CSV
            导出与列表范围一致。如需查看更早记录，请先在系统设置中调整留存期。
          </p>
        )}

        <section className={styles.filters} aria-label="操作记录筛选">
          <label className={styles.filterField} htmlFor="audit-range">
            <span className={styles.filterLabel}>时间范围</span>
            <select
              id="audit-range"
              className={styles.select}
              value={range}
              onChange={(event) => setRange(event.target.value as AuditRange)}
            >
              {allowedRanges.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.filterField} htmlFor="audit-category">
            <span className={styles.filterLabel}>类别</span>
            <select
              id="audit-category"
              className={styles.select}
              value={category}
              onChange={(event) => setCategory(event.target.value)}
            >
              <option value="">全部类别</option>
              {CATEGORIES.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </label>
          <form
            className={styles.searchForm}
            onSubmit={(event) => {
              event.preventDefault()
              applySearch()
            }}
          >
            <label className={styles.filterField} htmlFor="audit-q">
              <span className={styles.filterLabel}>关键词</span>
              <input
                id="audit-q"
                className={styles.input}
                type="search"
                maxLength={100}
                placeholder="搜索动作或对象"
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
              />
            </label>
            <div className={styles.searchActions}>
              <button type="submit" className={cn(ui.btn, ui.btnSm)}>
                查询
              </button>
              {(category || appliedQ || range !== '30d') && (
                <button
                  type="button"
                  className={cn(ui.btn, ui.btnGhost, ui.btnSm)}
                  onClick={resetFilters}
                >
                  重置
                </button>
              )}
            </div>
          </form>
        </section>

        {exportError && (
          <p className={ui.formError} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>{exportError}</span>
          </p>
        )}
        {/* 失败/取消直接渲染错误块本身，不再套一层状态容器：错误块自带边框与底色，
            套两层会出现「浅蓝容器里嵌红块」的双层边框（docs/component_spec.md 第 3 节第 16 条）。 */}
        {exportJob && (exportJob.status === 'failed' || exportJob.status === 'canceled') && (
          <div className={cn(ui.formError, styles.exportFailed)} role="alert">
            <Icon name="alert" size={ICON_SIZE.md} />
            <span>
              {exportJob.status === 'canceled'
                ? '导出已取消，可重新发起'
                : `导出失败：${exportJob.error_message ?? exportJob.error_code ?? '请稍后重试'}`}
            </span>
            <button
              type="button"
              className={cn(ui.btn, ui.btnOutline, ui.btnSm, styles.exportRetry)}
              onClick={() => void handleExport()}
            >
              重新导出
            </button>
          </div>
        )}
        {exportJob && exportJob.status !== 'failed' && exportJob.status !== 'canceled' && (
          <div className={styles.exportBanner} role="status">
            {exportPending && (
              <p className={styles.exportPending}>
                <span className={ui.spinner} aria-hidden="true" /> 正在生成审计 CSV（
                {exportJob.progress ?? 0}%）…
              </p>
            )}
            {exportJob.status === 'succeeded' && (
              <>
                <p>
                  审计 CSV 已生成，筛选范围与当前列表一致
                  {typeof exportResult.count === 'number' ? `，共 ${exportResult.count} 条` : ''}。
                </p>
                {downloadUrl ? (
                  <a
                    className={cn(ui.btn, ui.btnPrimary, ui.btnSm)}
                    href={downloadUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    下载 CSV
                  </a>
                ) : (
                  <p className={styles.muted}>
                    下载链接已过期，请重新导出。
                    <button
                      type="button"
                      className={cn(ui.btn, ui.btnGhost, ui.btnSm, styles.exportRetry)}
                      onClick={() => void handleExport()}
                    >
                      重新导出
                    </button>
                  </p>
                )}
              </>
            )}
          </div>
        )}

        <section
          className={styles.tableCard}
          aria-label="操作记录列表"
          aria-busy={auditQuery.isLoading}
        >
          {auditQuery.isLoading ? (
            <div className={styles.stateBox} role="status">
              <span className={ui.spinner} aria-hidden="true" /> 正在加载操作记录…
            </div>
          ) : auditQuery.isError ? (
            <div className={styles.stateBox} role="alert">
              <Icon name="alert" size={ICON_SIZE.xl} />
              <p>{errorMessage(auditQuery.error)}</p>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm)}
                onClick={() => void auditQuery.refetch()}
              >
                重试
              </button>
            </div>
          ) : items.length === 0 ? (
            <div className={styles.stateBox} role="status">
              <span className={styles.emptyIcon} aria-hidden="true">
                <Icon name="settings" size={ICON_SIZE.xl} />
              </span>
              <h2>没有符合条件的操作记录</h2>
              <p>尝试调整时间范围、类别或关键词；新的登录、配置变更与资源操作会自动记录在这里。</p>
            </div>
          ) : (
            <>
              <div
                className={styles.tableScroll}
                role="region"
                aria-label="操作记录，可横向滚动"
                tabIndex={0}
              >
                <table className={styles.table} aria-label="操作记录">
                  <thead>
                    <tr>
                      <th scope="col">时间</th>
                      <th scope="col">动作</th>
                      <th scope="col">对象</th>
                      <th scope="col">结果</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => {
                      const meta = formatMetadata(item)
                      return (
                        <tr key={item.id}>
                          <td className={styles.timeCell}>
                            <time dateTime={item.ts}>{formatDateTime(item.ts)}</time>
                          </td>
                          <td>
                            <div className={styles.actionCell}>
                              <span className={styles.actionName}>{actionLabel(item.action)}</span>
                              <span className={styles.categoryChip}>{item.category}</span>
                              {actionLabel(item.action) !== item.action && (
                                <span className={styles.actionCode}>{item.action}</span>
                              )}
                            </div>
                          </td>
                          <td>
                            <div className={styles.targetCell}>
                              <span>{targetLabel(item)}</span>
                              {meta && <span className={styles.metaText}>{meta}</span>}
                            </div>
                          </td>
                          <td>
                            <span
                              className={cn(
                                styles.resultChip,
                                RESULT_CLASS[item.result] ?? styles.resultBlocked,
                              )}
                            >
                              {RESULT_LABELS[item.result] ?? item.result}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {auditQuery.hasNextPage && (
                <div className={styles.loadMoreWrap}>
                  <button
                    type="button"
                    className={cn(ui.btn, ui.btnSm)}
                    onClick={() => void auditQuery.fetchNextPage()}
                    disabled={auditQuery.isFetchingNextPage}
                  >
                    {auditQuery.isFetchingNextPage ? '加载中…' : '加载更多'}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </ShellPlaceholder>
  )
}
