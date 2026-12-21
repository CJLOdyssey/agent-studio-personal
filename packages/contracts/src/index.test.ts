import { describe, expect, it } from 'vitest'
import { liveHealthSchema, readyHealthSchema, SERVICE_NAME } from './index.js'

describe('contracts', () => {
  it('validates live health', () => {
    expect(liveHealthSchema.parse({ status: 'ok' }).status).toBe('ok')
    expect(SERVICE_NAME).toBe('agentstudio-api')
  })
  it('validates ready health with dependency checks', () => {
    const parsed = readyHealthSchema.parse({
      status: 'ok',
      checks: {
        postgres: { status: 'ok', latencyMs: 1 },
        redis: { status: 'ok', latencyMs: 1 },
        objectStorage: { status: 'ok', latencyMs: 1 },
        kms: { status: 'ok', latencyMs: 1 },
      },
    })
    expect(parsed.checks.postgres.status).toBe('ok')
  })
  it('rejects invalid status', () => {
    expect(() => readyHealthSchema.parse({ status: 'bad', checks: {} })).toThrow()
  })
})
