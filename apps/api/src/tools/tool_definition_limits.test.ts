import { describe, expect, it } from 'vitest'
import { measureToolDefinitions, assertToolDefinitionLimits } from './tool_definition_limits.js'

describe('exposed tool definition limits', () => {
  it('measures serialized size and token estimate consistently', () => {
    const usage = measureToolDefinitions([{ name: 'x', description: '中文说明' }])
    expect(usage.count).toBe(1)
    expect(usage.bytes).toBeGreaterThan(20)
    expect(usage.tokens).toBeGreaterThan(0)
  })

  it('throws TOOL_DEFINITION_LIMIT_EXCEEDED with usage details', () => {
    const defs = Array.from({ length: 64 }, (_, index) => ({
      name: `x_${index}`,
      description: '说明',
    }))
    const usage = measureToolDefinitions(defs)
    if (usage.tokens <= 8000) {
      expect(() => assertToolDefinitionLimits(defs)).not.toThrow()
    }
    const over = [...defs, { name: 'extra', description: '说明' }]
    expect(() => assertToolDefinitionLimits(over)).toThrowError(
      expect.objectContaining({
        code: 'TOOL_DEFINITION_LIMIT_EXCEEDED',
        details: expect.objectContaining({ tool_count: 65, max_tools: 64 }),
      }),
    )
  })
})
