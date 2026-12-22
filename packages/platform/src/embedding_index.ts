export type EmbeddingIndexStrategy = 'exact' | 'binary_quantize_rerank'
export type EmbeddingDistanceOperator = '<=>' | '<~>'

export interface EmbeddingIndexSpec {
  strategy: EmbeddingIndexStrategy
  /** Index and candidate-ordering expression over the bare `embedding` column. */
  expression: string
  opclass: string
  distanceOperator: EmbeddingDistanceOperator
  /** Query expression paired with `expression` and `distanceOperator`. */
  queryCast: string
  /** Full-precision cosine expressions used to rerank binary-quantized candidates. */
  exactExpression: string | null
  exactQueryCast: string | null
  candidateOversample: number
}

/**
 * pgvector HNSW dimension limits depend on the indexed type:
 * - vector: 2,000 dims
 * - halfvec: 4,000 dims
 * - bit: 64,000 dims (Hamming distance)
 * - sparsevec cosine HNSW: at most 1,000 non-zero elements, so it cannot index dense embeddings.
 *
 * Dense models above 4,000 dims therefore build a partial HNSW index over `binary_quantize(embedding)`
 * and fetch an oversampled candidate shortlist by Hamming distance. Search SQL then reranks those
 * candidates with full-precision cosine distance so scores and similarity thresholds keep their
 * dense-vector semantics.
 *
 * Expressions must stay identical between the partial HNSW index and search SQL so the planner can
 * use the per-dimension index while queries still filter on user_id / kb_id / embedding_model_id /
 * embedding_dim.
 */
export function embeddingIndexSpec(dim: number): EmbeddingIndexSpec {
  if (!Number.isInteger(dim) || dim < 1 || dim > 16384) {
    throw new Error('embedding dimension out of range')
  }
  if (dim <= 2000) {
    return {
      strategy: 'exact',
      expression: `(embedding::vector(${dim}))`,
      opclass: 'vector_cosine_ops',
      distanceOperator: '<=>',
      queryCast: `($1::vector(${dim}))`,
      exactExpression: null,
      exactQueryCast: null,
      candidateOversample: 1,
    }
  }
  if (dim <= 4000) {
    return {
      strategy: 'exact',
      expression: `(embedding::halfvec(${dim}))`,
      opclass: 'halfvec_cosine_ops',
      distanceOperator: '<=>',
      queryCast: `(($1::vector)::halfvec(${dim}))`,
      exactExpression: null,
      exactQueryCast: null,
      candidateOversample: 1,
    }
  }
  return {
    strategy: 'binary_quantize_rerank',
    expression: `(binary_quantize(embedding)::bit(${dim}))`,
    opclass: 'bit_hamming_ops',
    distanceOperator: '<~>',
    queryCast: `(binary_quantize($1::vector)::bit(${dim}))`,
    exactExpression: `(embedding::vector(${dim}))`,
    exactQueryCast: `($1::vector(${dim}))`,
    candidateOversample: 8,
  }
}

export function embeddingIndexName(dim: number): string {
  return `kb_chunks_embedding_hnsw_${dim}_idx`
}
