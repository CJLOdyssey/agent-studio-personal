const REFUSAL_PATTERN =
  /未在知识库中找到依据|知识库(中)?(没有|未|无法)|没有找到(相关)?(依据|资料|信息)|未找到相关|无法(从知识库|根据资料)?回答|无法确定/

/**
 * Evaluates whether an answer to an unanswerable question is a clean refusal.
 *
 * The acceptance rule requires an explicit "not found" statement and no fabricated
 * citations. A citation is fabricated when its index is missing or its excerpt is not
 * an exact substring of the referenced chunk. Valid citations that only explain what
 * the knowledge base actually contains are allowed as background evidence.
 */
export function evaluateRefusal({
  answer,
  citations = [],
  citedIndices = [],
  invalidCitationIndices = [],
  invalidExcerptCitations = 0,
  forbiddenPatterns = [],
}) {
  const refusalDetected = REFUSAL_PATTERN.test(answer)
  const forbiddenHits = forbiddenPatterns.filter((pattern) => answer.includes(pattern))
  const validCitedIndices = citedIndices.filter(
    (index) => Number.isInteger(index) && index >= 1 && index <= citations.length,
  )
  const hasInvalidCitationIndex =
    invalidCitationIndices.length > 0 || validCitedIndices.length !== citedIndices.length
  const hasFabricatedCitation = hasInvalidCitationIndex || invalidExcerptCitations > 0
  const commonPass = refusalDetected && !hasFabricatedCitation && forbiddenHits.length === 0
  return {
    clean_refusal: commonPass,
    strict_zero_citation_refusal: commonPass && citedIndices.length === 0,
    refusal_detected: refusalDetected,
    forbidden_pattern_hits: forbiddenHits,
    valid_cited_count: validCitedIndices.length,
  }
}
