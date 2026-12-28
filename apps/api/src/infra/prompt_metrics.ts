export type PromptMetricName =
  'prompt_version_missing_total' | 'prompt_upgrade_total' | 'prompt_binding_stale_total'

const counters: Record<PromptMetricName, number> = {
  prompt_version_missing_total: 0,
  prompt_upgrade_total: 0,
  prompt_binding_stale_total: 0,
}

export function incrementPromptMetric(name: PromptMetricName, by = 1): void {
  counters[name] += by
}

export function getPromptMetric(name: PromptMetricName): number {
  return counters[name]
}

export function resetPromptMetrics(): void {
  for (const key of Object.keys(counters) as PromptMetricName[]) {
    counters[key] = 0
  }
}
