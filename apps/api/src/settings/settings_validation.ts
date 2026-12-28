import { z } from 'zod'

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const uuidField = z.string().regex(UUID_RE, 'invalid uuid')
const retentionDays = z.union([z.literal(90), z.literal(180), z.literal(365)])

export const settingsPatchSchema = z
  .object({
    theme: z.enum(['light', 'dark', 'system']).optional(),
    default_model_id: uuidField.optional(),
    global_instructions: z.string().max(2000).optional(),
    memory_enabled: z.boolean().optional(),
    sensitive_filter_enabled: z.boolean().optional(),
    auto_cleanup_enabled: z.boolean().optional(),
    auto_cleanup_days: retentionDays.optional(),
    monthly_token_budget: z.number().int().min(0).max(100_000_000_000).optional(),
    budget_hard_limit: z.boolean().optional(),
    audit_retention_days: retentionDays.optional(),
    confirm: z.boolean().optional(),
  })
  .strict()

export type SettingsPatchInput = z.infer<typeof settingsPatchSchema>

export const USAGE_SOURCES = [
  'chat',
  'agent_trial',
  'scheduled_task',
  'model_test',
  'kb_ingest_embedding',
  'kb_ingest_llm',
  'kb_query_embedding',
  'kb_rerank',
  'kb_query_optimize',
] as const

export type UsageSource = (typeof USAGE_SOURCES)[number]

const usageSources = USAGE_SOURCES

export const usageSummaryQuerySchema = z
  .object({
    range: z.enum(['month', '7d', '30d']).default('month'),
    model: z.string().max(100).optional(),
    source: z.enum(usageSources).optional(),
  })
  .strict()

export type UsageSummaryQuery = z.infer<typeof usageSummaryQuerySchema>

export function parseIfMatchVersion(raw: string | undefined): number | null {
  if (raw === undefined) return null
  const trimmed = raw.trim().replace(/^W\//, '')
  const unquoted = trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed
  if (!/^[1-9]\d*$/.test(unquoted)) {
    return Number.NaN
  }
  const value = Number(unquoted)
  return Number.isSafeInteger(value) ? value : Number.NaN
}

export const usageEventsQuerySchema = z
  .object({
    range: z.enum(['month', '7d', '30d']).default('month'),
    model: z.string().max(100).optional(),
    source: z.enum(usageSources).optional(),
    cursor: z.string().min(1).max(512).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export type UsageEventsQuery = z.infer<typeof usageEventsQuerySchema>

export const usageExportBodySchema = z
  .object({
    range: z.enum(['month', '7d', '30d']).default('month'),
    model: z.string().max(100).optional(),
    source: z.enum(usageSources).optional(),
  })
  .strict()

export type UsageExportBody = z.infer<typeof usageExportBodySchema>
