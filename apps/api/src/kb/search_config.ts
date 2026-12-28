import { z } from 'zod'

const nullableUuid = z.string().uuid().nullable()

export const searchConfigUpdateSchema = z
  .object({
    search_mode: z.enum(['embedding', 'full_text', 'mixed']).optional(),
    embedding_weight: z.number().min(0.1).max(0.9).optional(),
    using_rerank: z.boolean().optional(),
    rerank_model_id: nullableUuid.optional(),
    rerank_candidate_num: z.number().int().min(10).max(100).multipleOf(10).optional(),
    rerank_weight: z.number().min(0.1).max(1).optional(),
    limit: z.number().int().min(100).max(20000).optional(),
    similarity: z.number().min(0).max(1).optional(),
    query_extension: z.boolean().optional(),
    query_extension_model_id: nullableUuid.optional(),
    query_extension_prompt: z.string().max(2000).nullable().optional(),
  })
  .strict()

export type SearchConfigUpdate = z.infer<typeof searchConfigUpdateSchema>

export interface SearchConfigData {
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
  query_extension_prompt: string | null
}

export const DEFAULT_SEARCH_CONFIG: Readonly<SearchConfigData> = Object.freeze({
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
  query_extension_prompt: null,
})

export function normalizeSearchConfig(raw: unknown): SearchConfigData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_SEARCH_CONFIG }
  const parsed = searchConfigUpdateSchema.safeParse(raw)
  if (!parsed.success) return { ...DEFAULT_SEARCH_CONFIG }
  return mergeSearchConfig(DEFAULT_SEARCH_CONFIG, parsed.data)
}

export function mergeSearchConfig(
  current: Readonly<SearchConfigData>,
  patch: SearchConfigUpdate,
): SearchConfigData {
  const merged: SearchConfigData = { ...current, ...patch }
  if (merged.query_extension_prompt !== null) {
    const trimmed = merged.query_extension_prompt.trim()
    merged.query_extension_prompt = trimmed === '' ? null : trimmed
  }
  return merged
}

export function resolveCandidateLimit(
  config: Pick<SearchConfigData, 'using_rerank' | 'rerank_candidate_num'>,
): number {
  return config.using_rerank ? Math.max(50, config.rerank_candidate_num * 2) : 50
}

/**
 * 搜索配置键 → 真实消费点（`文件:行`）。
 *
 * 守卫：`kb_config_consumers.test.ts` 断言「schema 键集合 === 本表键集合」，
 * 并逐个校验消费点在仓库中存在且行号有效；新增配置键不登记即红。
 */
export const SEARCH_CONFIG_CONSUMERS: Readonly<Record<keyof SearchConfigData, string>> =
  Object.freeze({
    search_mode: 'apps/api/src/kb/kb_retrieval.ts:348',
    embedding_weight: 'apps/api/src/kb/kb_retrieval.ts:408',
    using_rerank: 'apps/api/src/kb/kb_retrieval.ts:358',
    rerank_model_id: 'apps/api/src/kb/kb_retrieval.ts:459',
    rerank_candidate_num: 'apps/api/src/kb/kb_retrieval.ts:739',
    rerank_weight: 'apps/api/src/kb/kb_retrieval.ts:499',
    limit: 'apps/api/src/kb/kb_retrieval.ts:978',
    similarity: 'apps/api/src/kb/kb_retrieval.ts:358',
    query_extension: 'apps/api/src/kb/kb_retrieval.ts:662',
    query_extension_model_id: 'apps/api/src/kb/kb_retrieval.ts:662',
    query_extension_prompt: 'apps/api/src/kb/kb_retrieval.ts:669',
  })
