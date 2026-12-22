import type { PoolClient } from 'pg'
import { AppError } from '../errors.js'

/**
 * Monthly token budget accounting with warning and hard-limit thresholds.
 *
 * `usage_monthly_budget_counters.tokens_used` stores completed billable tokens and
 * `reserved_tokens` stores in-flight reservations. Preflight runs under the user_settings row
 * lock, reconciles the counter with usage_events, expires stale reservations, rejects when a
 * hard limit is reached, and reserves a bounded slice of the remaining budget so concurrent
 * requests cannot all slip past the limit. Completion converts the reservation into actual
 * usage in the same transaction that writes usage_events; failures/stops release it.
 */

export type BudgetStatus = 'normal' | 'warning' | 'exceeded_hard' | 'exceeded_soft'

export interface BudgetSnapshot {
  monthly_token_budget: number
  used_tokens: number
  hard_limit: boolean
  ratio: number
  status: BudgetStatus
  remaining_tokens: number | null
}

export interface BudgetReservation {
  month: string
  reserved_tokens: number
}

const MONTH_EXPR = `to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM')`
const MONTH_START_EXPR = `(date_trunc('month', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')`
const DAY_EXPR = `to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')`
const STALE_RESERVATION_MINUTES = 15

export function mapBudgetSnapshot(
  monthlyBudget: number,
  usedTokens: number,
  hardLimit: boolean,
): BudgetSnapshot {
  const budget = Math.max(0, Math.floor(monthlyBudget))
  const used = Math.max(0, Math.floor(usedTokens))
  if (budget === 0) {
    return {
      monthly_token_budget: 0,
      used_tokens: used,
      hard_limit: false,
      ratio: 0,
      status: 'normal',
      remaining_tokens: null,
    }
  }
  const ratio = Math.round((used / budget) * 1_000_000) / 1_000_000
  let status: BudgetStatus = 'normal'
  if (used >= budget) status = hardLimit ? 'exceeded_hard' : 'exceeded_soft'
  else if (used / budget >= 0.8) status = 'warning'
  return {
    monthly_token_budget: budget,
    used_tokens: used,
    hard_limit: hardLimit,
    ratio,
    status,
    remaining_tokens: Math.max(0, budget - used),
  }
}

export function quotaExceededError(
  budget: BudgetSnapshot,
  reason: 'budget_exhausted' | 'budget_reserved' = 'budget_exhausted',
): AppError {
  return new AppError(
    429,
    'QUOTA_EXCEEDED',
    '本月 Token 预算已用完，新的模型调用已暂停。可提高预算、关闭预算硬限制或更换模型。',
    { budget, reason },
  )
}

export async function ensureCurrentMonth(client: PoolClient): Promise<string> {
  const res = await client.query<{ month: string }>(`SELECT ${MONTH_EXPR} AS month`)
  return res.rows[0]!.month
}

async function readMonthUsage(client: PoolClient, userId: string): Promise<number> {
  const res = await client.query<{ used: string }>(
    `SELECT COALESCE(sum(input_tokens + output_tokens), 0)::bigint AS used
       FROM usage_events
      WHERE user_id = $1 AND ts >= ${MONTH_START_EXPR}`,
    [userId],
  )
  return Number(res.rows[0]?.used ?? 0)
}

async function readSettingsBudget(
  client: PoolClient,
  userId: string,
): Promise<{ monthly: number; hardLimit: boolean }> {
  await client.query(
    `INSERT INTO user_settings (user_id) VALUES ($1)
     ON CONFLICT (user_id) DO NOTHING`,
    [userId],
  )
  const res = await client.query<{ monthly_token_budget: string; budget_hard_limit: boolean }>(
    `SELECT monthly_token_budget, budget_hard_limit
       FROM user_settings
      WHERE user_id = $1
      FOR UPDATE`,
    [userId],
  )
  const row = res.rows[0]
  return {
    monthly: Number(row?.monthly_token_budget ?? 0),
    hardLimit: Boolean(row?.budget_hard_limit),
  }
}

export async function reserveBudget(
  client: PoolClient,
  userId: string,
  estimatedPromptTokens: number,
): Promise<BudgetReservation> {
  const month = await ensureCurrentMonth(client)
  const settings = await readSettingsBudget(client, userId)
  if (settings.monthly <= 0 || !settings.hardLimit) {
    return { month, reserved_tokens: 0 }
  }

  const initial = await client.query<{ tokens_used: string }>(
    `INSERT INTO usage_monthly_budget_counters (user_id, month, tokens_used)
     VALUES ($1, $2, 0)
     ON CONFLICT (user_id, month) DO NOTHING
     RETURNING tokens_used`,
    [userId, month],
  )
  void initial
  const counterRes = await client.query<{
    tokens_used: string
    reserved_tokens: string
    reserved_stale: boolean
  }>(
    `SELECT tokens_used, reserved_tokens,
            (reserved_updated_at IS NOT NULL
             AND reserved_updated_at < now() - make_interval(mins => $3)) AS reserved_stale
       FROM usage_monthly_budget_counters
      WHERE user_id = $1 AND month = $2
      FOR UPDATE`,
    [userId, month, STALE_RESERVATION_MINUTES],
  )
  const counter = counterRes.rows[0]!
  let tokensUsed = Number(counter.tokens_used)
  let reservedTokens = counter.reserved_stale ? 0 : Number(counter.reserved_tokens)
  if (counter.reserved_stale) {
    await client.query(
      `UPDATE usage_monthly_budget_counters
          SET reserved_tokens = 0, reserved_updated_at = NULL, updated_at = now()
        WHERE user_id = $1 AND month = $2`,
      [userId, month],
    )
  }

  // Reconcile against the append-only ledger so direct ledger writes or crashed processes
  // cannot leave the counter below actual usage.
  const ledgerUsed = await readMonthUsage(client, userId)
  if (ledgerUsed > tokensUsed) {
    tokensUsed = ledgerUsed
    await client.query(
      `UPDATE usage_monthly_budget_counters
          SET tokens_used = $3, updated_at = now()
        WHERE user_id = $1 AND month = $2`,
      [userId, month, tokensUsed],
    )
  }

  const snapshot = mapBudgetSnapshot(settings.monthly, tokensUsed, settings.hardLimit)
  if (tokensUsed >= settings.monthly) {
    throw quotaExceededError(snapshot, 'budget_exhausted')
  }
  const available = settings.monthly - tokensUsed - reservedTokens
  if (available <= 0) {
    throw quotaExceededError(snapshot, 'budget_reserved')
  }

  const requested = Math.max(1, Math.floor(estimatedPromptTokens))
  const reserveAmount = Math.min(available, requested)
  await client.query(
    `UPDATE usage_monthly_budget_counters
        SET reserved_tokens = $3, reserved_updated_at = now(), updated_at = now()
      WHERE user_id = $1 AND month = $2`,
    [userId, month, reservedTokens + reserveAmount],
  )
  return { month, reserved_tokens: reserveAmount }
}

export async function releaseBudgetReservation(
  client: PoolClient,
  userId: string,
  reservation: BudgetReservation,
): Promise<void> {
  if (reservation.reserved_tokens <= 0) return
  await client.query(
    `UPDATE usage_monthly_budget_counters
        SET reserved_tokens = GREATEST(0, reserved_tokens - $3),
            reserved_updated_at = CASE
              WHEN reserved_tokens - $3 <= 0 THEN NULL
              ELSE reserved_updated_at
            END,
            updated_at = now()
      WHERE user_id = $1 AND month = $2`,
    [userId, reservation.month, reservation.reserved_tokens],
  )
}

export interface UsageNotificationSummary {
  budget: BudgetSnapshot
  warned: boolean
  danger: boolean
}

/**
 * Records completed usage on the counter inside the same transaction as the usage_events insert,
 * then writes at most one warning (>=80%) and one danger (>=100% with hard limit) notification
 * per user per day (Asia/Shanghai).
 */
export async function applyBudgetUsage(
  client: PoolClient,
  userId: string,
  reservation: BudgetReservation,
  actualTokens: number,
): Promise<UsageNotificationSummary> {
  const tokens = Math.max(0, Math.floor(actualTokens))
  const month = reservation.month
  const settings = await readSettingsBudget(client, userId)
  const inserted = await client.query<{ tokens_used: string }>(
    `INSERT INTO usage_monthly_budget_counters (user_id, month, tokens_used, reserved_tokens)
     SELECT $1, $2,
            GREATEST(0, COALESCE((
              SELECT sum(input_tokens + output_tokens)
                FROM usage_events
               WHERE user_id = $1 AND ts >= ${MONTH_START_EXPR}
            ), 0)::bigint - $3::bigint),
            0
     ON CONFLICT (user_id, month) DO NOTHING
     RETURNING tokens_used`,
    [userId, month, tokens],
  )
  void inserted
  const updated = await client.query<{ tokens_used: string }>(
    `UPDATE usage_monthly_budget_counters
        SET tokens_used = tokens_used + $3,
            reserved_tokens = GREATEST(0, reserved_tokens - $4),
            reserved_updated_at = CASE
              WHEN reserved_tokens - $4 <= 0 THEN NULL
              ELSE reserved_updated_at
            END,
            updated_at = now()
      WHERE user_id = $1 AND month = $2
      RETURNING tokens_used`,
    [userId, month, tokens, reservation.reserved_tokens],
  )
  const tokensUsed = Number(updated.rows[0]?.tokens_used ?? tokens)
  const snapshot = mapBudgetSnapshot(settings.monthly, tokensUsed, settings.hardLimit)

  let warned = false
  let danger = false
  if (settings.monthly > 0) {
    const dayRes = await client.query<{ day: string }>(`SELECT ${DAY_EXPR} AS day`)
    const day = dayRes.rows[0]!.day
    if (settings.hardLimit && tokensUsed >= settings.monthly) {
      const notification = await client.query(
        `INSERT INTO notifications
           (user_id, type, title, body, link, idempotency_key)
         VALUES ($1, 'danger', $2, $3, $4::jsonb, $5)
         ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [
          userId,
          '已达到本月预算上限',
          '新的模型调用已暂停。可提高预算、关闭预算硬限制或更换模型。',
          JSON.stringify({ view: 'usage' }),
          `budget:${day}:100`,
        ],
      )
      danger = (notification.rowCount ?? 0) > 0
    } else if (tokensUsed / settings.monthly >= 0.8) {
      const notification = await client.query(
        `INSERT INTO notifications
           (user_id, type, title, body, link, idempotency_key)
         VALUES ($1, 'warning', $2, $3, $4::jsonb, $5)
         ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [
          userId,
          '已接近本月预算（达到 80%）',
          '本月 Token 预算已使用 80%，请留意用量。费用为估算值，实际扣费以供应商账单为准。',
          JSON.stringify({ view: 'usage' }),
          `budget:${day}:80`,
        ],
      )
      warned = (notification.rowCount ?? 0) > 0
    }
  }
  return { budget: snapshot, warned, danger }
}
