import type { PoolClient } from 'pg'
import { AppError } from '../errors.js'

type Queryable = Pick<PoolClient, 'query'>

export async function referenceTableExists(
  client: Queryable,
  tableName: 'agents' | 'knowledge_bases',
): Promise<boolean> {
  if (tableName !== 'agents' && tableName !== 'knowledge_bases') {
    throw new Error('unsupported reference table')
  }
  const res = await client.query<{ present: boolean }>(
    'SELECT to_regclass($1) IS NOT NULL AS present',
    [`public.${tableName}`],
  )
  return res.rows[0]?.present === true
}

/**
 * Counts knowledge bases whose embedding or rerank model references one of the supplied model
 * ids. M3-01 creates knowledge_bases; before that migration the table is absent and the guard
 * safely returns 0. The SQL is fixed (no identifier/user interpolation) and user-scoped.
 */
export async function countKnowledgeBaseModelRefs(
  client: Queryable,
  userId: string,
  embeddingOrRerankModelIds: string[],
): Promise<number> {
  if (embeddingOrRerankModelIds.length === 0) return 0
  if (!(await referenceTableExists(client, 'knowledge_bases'))) return 0
  const res = await client.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM knowledge_bases
     WHERE user_id = $1
       AND (
         embedding_model_id = ANY($2::uuid[])
         OR (search_config->>'rerank_model_id') = ANY($3::text[])
       )`,
    [userId, embeddingOrRerankModelIds, embeddingOrRerankModelIds],
  )
  return res.rows[0]?.total ?? 0
}

export async function assertNoKnowledgeBaseModelRefs(
  client: Queryable,
  userId: string,
  embeddingOrRerankModelIds: string[],
  message: string,
): Promise<void> {
  const total = await countKnowledgeBaseModelRefs(client, userId, embeddingOrRerankModelIds)
  if (total > 0) {
    throw new AppError(409, 'MODEL_IN_USE', message)
  }
}
