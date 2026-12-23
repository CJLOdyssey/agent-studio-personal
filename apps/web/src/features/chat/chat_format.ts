function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

const STATUS_LABELS: Record<string, string> = {
  done: '完成',
  skipped: '跳过',
  failed: '失败',
  denied: '已拒绝',
  pending: '待确认',
  approved: '已允许',
  running: '执行中',
  succeeded: '成功',
  blocked: '已阻断',
  expired: '已超时',
  canceled: '已取消',
}

/** Formats persisted or streamed run_step payloads into a concise user-facing label. */
export function formatRunStepLabel(input: unknown): string | null {
  if (typeof input === 'string') return input.trim().length > 0 ? input : null
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  const data = input as Record<string, unknown>
  const step = asString(data.step)
  const status = asString(data.status)
  const statusLabel = status ? (STATUS_LABELS[status] ?? status) : undefined
  const label = asString(data.label) ?? asString(data.title) ?? asString(data.summary)
  if (label) return label
  if (!step && !statusLabel) return null

  if (step === 'retrieve_knowledge') {
    const parts = ['检索知识库']
    if (statusLabel) parts.push(statusLabel)
    const kbNames = Array.isArray(data.kb_names)
      ? data.kb_names.filter((name): name is string => typeof name === 'string')
      : []
    if (kbNames.length > 0) parts.push(kbNames.join('、'))
    const hitCount = asNumber(data.hit_count)
    if (hitCount !== undefined) parts.push(`命中 ${hitCount} 条`)
    const skipped = asNumber(data.skipped_kb_count) ?? 0
    if (skipped > 0) parts.push(`跳过 ${skipped} 个知识库`)
    const failed = asNumber(data.failed_kb_count) ?? 0
    if (failed > 0) parts.push(`失败 ${failed} 个知识库`)
    return parts.join(' · ')
  }
  if (step === 'tool_call') {
    const parts = ['调用工具']
    const toolName = asString(data.tool_name)
    if (toolName) parts.push(toolName)
    if (statusLabel) parts.push(statusLabel)
    return parts.join(' · ')
  }
  if (step === 'rerank') {
    const parts = ['重排序结果']
    if (statusLabel) parts.push(statusLabel)
    const modelName = asString(data.model_name)
    if (modelName) parts.push(modelName)
    if (statusLabel === '失败') parts.push('已降级为未重排结果')
    return parts.join(' · ')
  }
  return [step, statusLabel].filter(Boolean).join(' · ') || null
}
