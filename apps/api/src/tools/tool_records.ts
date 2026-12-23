import type { ToolDefinition } from '../resources/integration_resources.js'
export type { ToolDefinition }

export const TOOL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

export function parseToolDefinitionList(raw: unknown): ToolDefinition[] {
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return []
    }
  }
  return Array.isArray(value) ? (value as ToolDefinition[]) : []
}
