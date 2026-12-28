export {
  buildProjectContextBlock,
  escapeUntrustedBoundary,
  type ProjectPromptContext,
} from '@agentstudio/contracts'

export function mergeKbIds(...lists: Array<string[] | null | undefined>): string[] {
  const merged: string[] = []
  const seen = new Set<string>()
  for (const list of lists) {
    if (!list) continue
    for (const id of list) {
      if (seen.has(id)) continue
      seen.add(id)
      merged.push(id)
      if (merged.length >= 10) return merged
    }
  }
  return merged
}
