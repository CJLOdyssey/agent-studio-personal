import { describe, expect, it } from 'vitest'
import { healthResponseSchema, SERVICE_NAME } from './index.js'

describe('contracts', () => {
  it('validates a health response', () => {
    const parsed = healthResponseSchema.parse({
      status: 'ok',
      service: SERVICE_NAME,
      version: '0.1.0',
      uptimeSeconds: 1.5,
    })
    expect(parsed.status).toBe('ok')
  })
  it('rejects invalid health status', () => {
    expect(() =>
      healthResponseSchema.parse({ status: 'bad', service: 'x', version: '0', uptimeSeconds: 0 }),
    ).toThrow()
  })
})
