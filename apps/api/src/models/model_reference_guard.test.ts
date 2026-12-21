import { describe, expect, it } from 'vitest'
import type { PoolClient } from 'pg'
import { AppError } from '../errors.js'
import {
  assertNoKnowledgeBaseModelRefs,
  countKnowledgeBaseModelRefs,
  referenceTableExists,
} from './model_reference_guard.js'

function fakeClient(options: { present: boolean; total?: number }) {
  const queries: Array<{ sql: string; params: unknown[] | undefined }> = []
  const client = {
    async query(sql: string, params?: unknown[]) {
      queries.push({ sql, params })
      if (sql.includes('to_regclass')) {
        return { rows: [{ present: options.present }], rowCount: 1 }
      }
      return { rows: [{ total: options.total ?? 0 }], rowCount: 1 }
    },
  } as unknown as PoolClient
  return { client, queries }
}

describe('knowledge base embedding/rerank reference guard (D03 2.6)', () => {
  it('blocks disabling/deleting a provider or model when a knowledge base uses its embedding model', async () => {
    const { client, queries } = fakeClient({ present: true, total: 1 })
    await expect(
      assertNoKnowledgeBaseModelRefs(
        client,
        'user-1',
        ['model-1'],
        '该供应商的嵌入或重排模型正被知识库使用，无法停用',
      ),
    ).rejects.toMatchObject({ status: 409, code: 'MODEL_IN_USE' })
    expect(queries.length).toBe(2)
    expect(queries[1]!.sql).toContain('embedding_model_id = ANY($2::uuid[])')
    expect(queries[1]!.sql).toContain("(search_config->>'rerank_model_id') = ANY($3::text[])")
    expect(queries[1]!.params).toEqual(['user-1', ['model-1'], ['model-1']])
  })

  it('allows the operation when no knowledge base references the models', async () => {
    const { client } = fakeClient({ present: true, total: 0 })
    await expect(
      assertNoKnowledgeBaseModelRefs(client, 'user-1', ['model-1'], 'blocked'),
    ).resolves.toBeUndefined()
  })

  it('returns zero/allow before the knowledge_bases table exists (M2 stage)', async () => {
    const { client, queries } = fakeClient({ present: false })
    expect(await countKnowledgeBaseModelRefs(client, 'user-1', ['model-1'])).toBe(0)
    await expect(
      assertNoKnowledgeBaseModelRefs(client, 'user-1', ['model-1'], 'blocked'),
    ).resolves.toBeUndefined()
    expect(queries.every((entry) => !entry.sql.includes('FROM knowledge_bases'))).toBe(true)
  })

  it('skips queries for an empty model list and rejects unsupported table names', async () => {
    const { client, queries } = fakeClient({ present: true, total: 5 })
    expect(await countKnowledgeBaseModelRefs(client, 'user-1', [])).toBe(0)
    expect(queries).toHaveLength(0)
    await expect(referenceTableExists(client, 'users' as unknown as 'agents')).rejects.toThrow(
      'unsupported reference table',
    )
    expect(new AppError(409, 'MODEL_IN_USE', 'x').status).toBe(409)
  })
})
