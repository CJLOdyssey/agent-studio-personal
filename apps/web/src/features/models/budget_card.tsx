import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../../auth_context'
import { settingsApi } from '../../api/endpoints'
import { Modal } from '../../components/ui/modal'
import { ConfirmDialog } from '../../components/ui/confirm_dialog'
import { useToast } from '../../components/ui/toast'
import { Icon } from '../../components/ui/icon'
import { errorMessage, fieldError, isApiError } from '../../lib/errors'
import { formatDateTime, formatNumber } from '../../lib/format'
import { cn } from '../../lib/cn'
import ui from '../../components/ui/ui.module.css'
import styles from './models_page.module.css'
import { ICON_SIZE } from '../../lib/icon_size'

const STATUS_META = {
  normal: { label: '预算正常', tone: styles.badgeNormal },
  warning: { label: '已达 80% 提醒', tone: styles.badgeWarn },
  exceeded_soft: { label: '已超出预算', tone: styles.badgeWarn },
  exceeded_hard: { label: '已触发硬限制', tone: styles.badgeDanger },
} as const

interface BudgetCardProps {
  open?: boolean
  initialHardLimitOff?: boolean
  onOpenChange?: (open: boolean) => void
}

export function BudgetCard({
  open: controlledOpen,
  initialHardLimitOff = false,
  onOpenChange,
}: BudgetCardProps = {}) {
  const { user } = useAuth()
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next)
    onOpenChange?.(next)
  }
  const query = useQuery({
    queryKey: ['usage', 'summary', user?.id],
    queryFn: () => settingsApi.usageSummary(),
    enabled: Boolean(user),
  })

  if (query.isLoading) {
    return (
      <section className={styles.budgetCard} aria-busy="true" aria-label="本月预算">
        <div className={styles.sectionLoading} role="status">
          <span className={ui.spinner} aria-hidden="true" /> 正在加载本月预算…
        </div>
      </section>
    )
  }

  if (query.isError) {
    return (
      <section className={styles.budgetCard} aria-label="本月预算">
        <div className={ui.formError} role="alert">
          <Icon name="alert" size={ICON_SIZE.md} />
          <span>预算信息加载失败：{errorMessage(query.error)}</span>
          <button
            type="button"
            className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
            onClick={() => void query.refetch()}
          >
            重试
          </button>
        </div>
      </section>
    )
  }

  const budget = query.data?.budget ?? {}
  const monthly = budget.monthly_token_budget ?? 0
  const used = budget.used_tokens ?? 0
  const hasBudget = monthly > 0
  const ratio = hasBudget ? (budget.ratio ?? used / monthly) : 0
  const percent = Math.min(100, Math.round(ratio * 100))
  const status = hasBudget ? (budget.status ?? 'normal') : 'normal'
  const meta = STATUS_META[status] ?? STATUS_META.normal
  const remaining =
    budget.remaining_tokens !== undefined && budget.remaining_tokens !== null
      ? budget.remaining_tokens
      : Math.max(0, monthly - used)

  return (
    <>
      <section className={styles.budgetCard} aria-labelledby="budget-card-title">
        <div className={styles.budgetHead}>
          <div>
            <h2 id="budget-card-title" className={styles.cardTitle}>
              本月预算
              {hasBudget && <span className={cn(styles.statusBadge, meta.tone)}>{meta.label}</span>}
              {!hasBudget && (
                <span className={cn(styles.statusBadge, styles.badgeGray)}>未设置预算</span>
              )}
            </h2>
            <p className={styles.cardDesc}>
              {hasBudget
                ? `本月已用 ${formatNumber(used)} / ${formatNumber(monthly)} Token，${budget.hard_limit ? '已开启硬限制' : '未开启硬限制'}`
                : '尚未设置月度 Token 预算；设置后可查看占比并在达到阈值时收到提醒'}
            </p>
          </div>
          <button
            type="button"
            className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
            onClick={() => setOpen(true)}
          >
            {hasBudget ? '调整预算' : '设置预算'}
          </button>
        </div>

        {hasBudget ? (
          <>
            <div
              className={styles.budgetBar}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-label="本月 Token 预算使用进度"
            >
              <span
                className={cn(
                  styles.budgetBarFill,
                  status === 'exceeded_hard' && styles.budgetBarDanger,
                  (status === 'warning' || status === 'exceeded_soft') && styles.budgetBarWarn,
                )}
                style={{ width: `${percent}%` }}
              />
            </div>
            <div className={styles.budgetMeta}>
              <span>
                已用 {percent}%（{formatNumber(used)} Token）
              </span>
              <span>
                {status === 'exceeded_hard'
                  ? '新的模型调用已暂停'
                  : `剩余 ${formatNumber(remaining)} Token`}
              </span>
            </div>
            {status === 'warning' && (
              <p className={cn(styles.budgetAlert, styles.budgetAlertWarn)} role="status">
                <Icon name="info" size={ICON_SIZE.md} />
                <span>本月 Token 预算已使用超过 80%，请留意用量或调整预算。</span>
              </p>
            )}
            {status === 'exceeded_soft' && (
              <p className={cn(styles.budgetAlert, styles.budgetAlertWarn)} role="status">
                <Icon name="alert" size={ICON_SIZE.md} />
                <span>
                  本月 Token 预算已超出；当前未开启硬限制，仍可继续调用模型，建议调整预算。
                </span>
              </p>
            )}
            {status === 'exceeded_hard' && (
              <p className={cn(styles.budgetAlert, styles.budgetAlertDanger)} role="alert">
                <Icon name="alert" size={ICON_SIZE.md} />
                <span>
                  本月 Token
                  预算已用完且开启硬限制，新的模型调用已暂停。可提高预算或关闭硬限制后继续使用。
                </span>
              </p>
            )}
          </>
        ) : (
          <div className={styles.budgetEmptyMeta}>
            <span>本月已用 {formatNumber(used)} Token</span>
            <span>未设置 Token 上限，不会触发预算阻断</span>
          </div>
        )}
      </section>
      {open && (
        <BudgetModal initialHardLimitOff={initialHardLimitOff} onClose={() => setOpen(false)} />
      )}
    </>
  )
}

function BudgetModal({
  initialHardLimitOff,
  onClose,
}: {
  initialHardLimitOff: boolean
  onClose: () => void
}) {
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [amount, setAmount] = useState('')
  const [hardLimit, setHardLimit] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [touched, setTouched] = useState(false)
  const [initialized, setInitialized] = useState(false)
  const [confirmDisable, setConfirmDisable] = useState(false)

  const settingsQuery = useQuery({
    queryKey: ['settings', user?.id],
    queryFn: settingsApi.get,
    enabled: Boolean(user),
  })

  useEffect(() => {
    if (initialized || !settingsQuery.data) return
    const current = settingsQuery.data.monthly_token_budget ?? 0
    setAmount(current > 0 ? String(current) : '')
    setHardLimit(
      current > 0
        ? initialHardLimitOff
          ? false
          : Boolean(settingsQuery.data.budget_hard_limit)
        : true,
    )
    setInitialized(true)
  }, [initialized, initialHardLimitOff, settingsQuery.data])

  const parsed = amount.trim() === '' ? 0 : Number(amount)
  const fieldInvalid =
    amount.trim() !== '' && (!Number.isInteger(parsed) || parsed < 0 || parsed > 1_000_000_000_000)
  const budgetFieldError =
    touched && fieldInvalid ? '请输入 0～1,000,000,000,000 之间的整数；0 表示不限制' : null

  const mutation = useMutation({
    mutationFn: () => {
      const version = settingsQuery.data?.version
      if (version === undefined) throw new Error('设置尚未加载完成，请稍后重试')
      const budget = amount.trim() === '' ? 0 : parsed
      return settingsApi.patch(
        {
          monthly_token_budget: budget,
          budget_hard_limit: budget > 0 ? hardLimit : false,
          confirm: true,
        },
        version,
      )
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(['settings', user?.id], updated)
      void queryClient.invalidateQueries({ queryKey: ['usage'] })
      toast(updated.monthly_token_budget ? '月度预算已更新' : '已取消月度预算限制')
      onClose()
    },
    onError: (err) => {
      if (isApiError(err) && err.status === 409) {
        setError('设置已被其他页面修改，请关闭弹窗刷新后重试。')
        void settingsQuery.refetch()
      } else {
        setError(errorMessage(err))
      }
      void queryClient.invalidateQueries({ queryKey: ['usage'] })
    },
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setTouched(true)
    setError(null)
    if (fieldInvalid) return
    const nextBudget = amount.trim() === '' ? 0 : parsed
    const willDisableHardLimit =
      nextBudget > 0 && Boolean(settingsQuery.data?.budget_hard_limit) && !hardLimit
    if (willDisableHardLimit) {
      setConfirmDisable(true)
      return
    }
    mutation.mutate()
  }

  const budgetPreview = Number.isFinite(parsed) && parsed > 0 ? parsed : 0
  const serverBudgetError = fieldError(mutation.error, 'monthly_token_budget')

  return (
    <>
      <Modal
        open
        onClose={onClose}
        title="设置月度预算"
        description="预算按自然月累计 Token 用量。用量达到 80% 时写入提醒；开启硬限制后，预算用尽会暂停新的模型调用。"
        size="sm"
        busy={mutation.isPending}
      >
        <form className={styles.modalForm} onSubmit={submit} noValidate>
          {settingsQuery.isLoading ? (
            <div className={styles.sectionLoading} role="status">
              <span className={ui.spinner} aria-hidden="true" /> 正在加载当前设置…
            </div>
          ) : settingsQuery.isError ? (
            <div className={ui.formError} role="alert">
              <span>当前设置加载失败：{errorMessage(settingsQuery.error)}</span>
              <button
                type="button"
                className={cn(ui.btn, ui.btnSm, ui.btnGhost)}
                onClick={() => void settingsQuery.refetch()}
              >
                重试
              </button>
            </div>
          ) : (
            <>
              <div className={ui.field}>
                <span className={ui.label}>月度 Token 预算</span>
                <input
                  className={cn(ui.input, (budgetFieldError || serverBudgetError) && ui.inputError)}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  value={amount}
                  placeholder="留空或填 0 表示不限制"
                  aria-label="月度 Token 预算"
                  aria-invalid={Boolean(budgetFieldError || serverBudgetError)}
                  aria-describedby={
                    budgetFieldError || serverBudgetError
                      ? 'budget-amount-error'
                      : 'budget-amount-hint'
                  }
                  disabled={mutation.isPending}
                  onChange={(event) => setAmount(event.target.value)}
                  onBlur={() => setTouched(true)}
                />
                {budgetFieldError || serverBudgetError ? (
                  <span id="budget-amount-error" className={ui.error} role="alert">
                    {budgetFieldError ?? serverBudgetError}
                  </span>
                ) : (
                  <span id="budget-amount-hint" className={ui.hint}>
                    单位：Token；支持填写 0～1 万亿之间的整数
                  </span>
                )}
              </div>

              <label className={styles.checkRow}>
                <input
                  type="checkbox"
                  checked={budgetPreview > 0 ? hardLimit : false}
                  disabled={budgetPreview <= 0 || mutation.isPending}
                  onChange={(event) => setHardLimit(event.target.checked)}
                />
                <span>
                  <strong>启用硬限制</strong>
                  <span className={styles.checkDesc}>
                    预算用尽后暂停新的模型调用；关闭时仅提醒，不阻断调用
                  </span>
                </span>
              </label>

              {settingsQuery.data?.updated_at && (
                <p className={styles.versionHint}>
                  当前设置版本 v{settingsQuery.data.version ?? 1} · 最近更新{' '}
                  {formatDateTime(settingsQuery.data.updated_at)}
                </p>
              )}
            </>
          )}

          {error && (
            <div className={ui.formError} role="alert">
              <Icon name="alert" size={ICON_SIZE.md} />
              <span>{error}</span>
            </div>
          )}

          <div className={styles.modalActions}>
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
              className={cn(ui.btn, ui.btnPrimary)}
              disabled={mutation.isPending || !initialized || settingsQuery.isError}
            >
              {mutation.isPending ? (
                <>
                  <span className={ui.spinner} aria-hidden="true" /> 保存中…
                </>
              ) : (
                '保存预算'
              )}
            </button>
          </div>
        </form>
      </Modal>
      <ConfirmDialog
        open={confirmDisable}
        title="关闭预算硬限制"
        confirmLabel="确认关闭"
        danger
        onClose={() => setConfirmDisable(false)}
        onConfirm={() => {
          setConfirmDisable(false)
          mutation.mutate()
        }}
      >
        <p>
          关闭硬限制后，预算用尽仍可继续调用模型，系统仅保留提醒；本次调整会写入审计记录。确认关闭预算硬限制吗？
        </p>
      </ConfirmDialog>
    </>
  )
}

export function BudgetTopBanner({ onAdjust }: { onAdjust: () => void }) {
  const { user } = useAuth()
  const query = useQuery({
    queryKey: ['usage', 'summary', user?.id],
    queryFn: () => settingsApi.usageSummary(),
    enabled: Boolean(user),
  })
  // The summary payload always carries `budget`, but an older or partially failed response
  // must not blank the whole shell through the error boundary, so the chain stays optional.
  const status = query.data?.budget?.status
  if (!status || status === 'normal') return null
  const meta =
    status === 'warning'
      ? {
          label: '已达 80% 提醒',
          message: '本月 Token 预算已使用超过 80%，请留意用量或调整预算。',
          danger: false,
        }
      : status === 'exceeded_soft'
        ? {
            label: '已超出预算',
            message: '本月 Token 预算已超出；当前未开启硬限制，仍可继续调用模型。',
            danger: false,
          }
        : {
            label: '已触发硬限制',
            message: '本月 Token 预算已用完且已开启硬限制，新的模型调用已暂停。',
            danger: true,
          }
  return (
    <div
      className={cn(styles.topBudgetBanner, meta.danger && styles.topBudgetBannerDanger)}
      role={meta.danger ? 'alert' : 'status'}
    >
      <Icon name="alert" size={ICON_SIZE.md} />
      <span>
        <strong>{meta.label}</strong>：{meta.message}
      </span>
      <button type="button" className={cn(ui.btn, ui.btnSm, ui.btnOutline)} onClick={onAdjust}>
        调整预算
      </button>
    </div>
  )
}
