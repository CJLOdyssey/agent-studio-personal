import { describe, expect, it } from 'vitest'
import { newIdempotencyKey } from './idempotency'

describe('newIdempotencyKey', () => {
  it('returns RFC 4122 version 4 UUIDs with distinct values', () => {
    const keys = new Set(Array.from({ length: 64 }, () => newIdempotencyKey()))
    expect(keys.size).toBe(64)
    for (const key of keys) {
      expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    }
  })
})
