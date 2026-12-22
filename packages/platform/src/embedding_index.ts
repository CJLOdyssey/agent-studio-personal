export interface EmbeddingIndexSpec {
  expression: string
  opclass: string
  queryCast: string
}

/**
 * pgvector HNSW has different dimension limits per vector type:
 * - vector: 2,000 dims
 * - halfvec: 4,000 dims
 * - sparsevec: up to 1,000,000,000 dims (used only for dense models above 4,000 dims)
 *
 * The expression must stay identical between the partial HNSW index and search SQL so the
 * planner can use the per-dimension expression index while queries still filter on
 * user_id / kb_id / embedding_model_id / embedding_dim.
 */
export function embeddingIndexSpec(dim: number): EmbeddingIndexSpec {
  if (!Number.isInteger(dim) || dim < 1 || dim > 16384) {
    throw new Error('embedding dimension out of range')
  }
  if (dim <= 2000) {
    return {
      expression: `(embedding::vector(${dim}))`,
      opclass: 'vector_cosine_ops',
      queryCast: `($1::vector(${dim}))`,
    }
  }
  if (dim <= 4000) {
    return {
      expression: `(embedding::halfvec(${dim}))`,
      opclass: 'halfvec_cosine_ops',
      queryCast: `(($1::vector)::halfvec(${dim}))`,
    }
  }
  return {
    expression: `(embedding::sparsevec(${dim}))`,
    opclass: 'sparsevec_cosine_ops',
    queryCast: `(($1::vector)::sparsevec(${dim}))`,
  }
}

export function embeddingIndexName(dim: number): string {
  return `kb_chunks_embedding_hnsw_${dim}_idx`
}
