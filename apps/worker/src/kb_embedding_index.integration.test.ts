import { afterAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { embeddingIndexName } from '@agentstudio/platform'
import { ensureKbChunkEmbeddingIndex } from './kb_embedding.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'
const adminUrl = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL
const schema = `embedding_index_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`
const dim = 4096

function denseVector(flippedPrefix: number): number[] {
  return Array.from({ length: dim }, (_, index) => {
    const base = index % 3 === 0 ? 0.002 : -0.002
    const sign = index < flippedPrefix ? -1 : 1
    return base * sign + 0.000001 * ((index % 5) + 1)
  })
}

describe.skipIf(!enabled)('dense high-dimensional embedding index integration', () => {
  let adminPool: pg.Pool | undefined
  let testPool: pg.Pool | undefined

  afterAll(async () => {
    await testPool?.end().catch(() => undefined)
    if (adminPool) {
      await adminPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined)
      await adminPool.end().catch(() => undefined)
    }
  })

  it('replaces a legacy sparsevec index with binary HNSW and reranks dense vectors exactly', async () => {
    if (!adminUrl) throw new Error('MIGRATION_DATABASE_URL or DATABASE_URL is required')
    adminPool = new Pool({ connectionString: adminUrl, max: 2 })
    await adminPool.query(`CREATE SCHEMA ${schema}`)
    await adminPool.query(
      `CREATE TABLE ${schema}.kb_chunks (
         id uuid PRIMARY KEY,
         embedding vector,
         embedding_dim integer NOT NULL
       )`,
    )
    const name = embeddingIndexName(dim)
    await adminPool.query(
      `CREATE INDEX ${name}
         ON ${schema}.kb_chunks USING hnsw ((embedding::sparsevec(${dim})) sparsevec_cosine_ops)
         WITH (m = 16, ef_construction = 64)
         WHERE embedding_dim = ${dim}`,
    )
    testPool = new Pool({
      connectionString: adminUrl,
      max: 1,
      options: `-c search_path=${schema},public`,
    })

    await expect(ensureKbChunkEmbeddingIndex(testPool, dim)).resolves.toEqual({
      created: true,
      name,
    })
    await expect(ensureKbChunkEmbeddingIndex(testPool, dim)).resolves.toEqual({
      created: false,
      name,
    })
    const indexRow = await testPool.query<{ indexdef: string }>(
      'SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND indexname = $2',
      [schema, name],
    )
    expect(indexRow.rows[0]?.indexdef).toContain('bit_hamming_ops')
    expect(indexRow.rows[0]?.indexdef).toContain('binary_quantize(embedding)')
    expect(indexRow.rows[0]?.indexdef).toContain(`::bit(${dim})`)

    const queryVector = denseVector(0)
    const queryText = `[${queryVector.join(',')}]`
    const targetId = randomUUID()
    const rows: Array<{ id: string; flippedPrefix: number }> = [
      { id: targetId, flippedPrefix: 0 },
      ...Array.from({ length: 24 }, (_, index) => ({
        id: randomUUID(),
        flippedPrefix: (index + 1) * 60,
      })),
    ]
    for (const row of rows) {
      await testPool.query(
        'INSERT INTO kb_chunks (id, embedding, embedding_dim) VALUES ($1, $2::vector, $3)',
        [row.id, `[${denseVector(row.flippedPrefix).join(',')}]`, dim],
      )
    }
    await testPool.query('ANALYZE kb_chunks')
    await testPool.query('SET enable_seqscan = off')

    const plan = await testPool.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN (COSTS OFF)
       SELECT id FROM kb_chunks
       WHERE embedding_dim = $2
       ORDER BY (binary_quantize(embedding)::bit(${dim})) <~>
                (binary_quantize($1::vector)::bit(${dim})) ASC
       LIMIT 40`,
      [queryText, dim],
    )
    expect(plan.rows.map((row) => row['QUERY PLAN']).join('\n')).toContain(name)

    const ranked = await testPool.query<{ id: string; score: number }>(
      `WITH candidates AS MATERIALIZED (
         SELECT id, embedding
         FROM kb_chunks
         WHERE embedding_dim = $2
         ORDER BY (binary_quantize(embedding)::bit(${dim})) <~>
                  (binary_quantize($1::vector)::bit(${dim})) ASC, id ASC
         LIMIT $3
       )
       SELECT id, 1 - ((embedding::vector(${dim})) <=> ($1::vector(${dim}))) AS score
       FROM candidates
       ORDER BY score DESC, id ASC
       LIMIT $4`,
      [queryText, dim, 40, 5],
    )
    expect(ranked.rows[0]?.id).toBe(targetId)
    expect(Number(ranked.rows[0]?.score)).toBeGreaterThan(0.999)
  }, 30_000)
})
