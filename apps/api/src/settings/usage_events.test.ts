import type { Pool } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import type { AuditService } from '../audit/audit.service.js'
import { SettingsService } from './settings.service.js'

function serviceWithPool(connect: Pool['connect']) {
  return new SettingsService({
    pool: { connect } as unknown as Pool,
    audit: {} as AuditService,
  })
}

function clientWithRows(rows: unknown[]) {
  const queries: Array<{ sql: string; params?: unknown[] }> = []
  const client = {
    query: vi.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params })
      if (sql.startsWith('SELECT id, ts, model_id')) return { rows }
      return { rows: [] }
    }),
    release: vi.fn(),
  }
  return { client, queries }
}

describe('usage events query', () => {
  it('rejects invalid filters and malformed cursors before opening a database connection', async () => {
    const connect = vi.fn(async () => {
      throw new Error('database should not be reached')
    })
    const service = serviceWithPool(connect as unknown as Pool['connect'])
    await expect(
      service.listUsageEvents('user-1', { source: 'not-a-source' }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })
    await expect(service.listUsageEvents('user-1', { limit: '101' })).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    })
    await expect(
      service.listUsageEvents('user-1', { cursor: 'not-a-valid-cursor' }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR' })
    expect(connect).not.toHaveBeenCalled()
  })

  it('maps event rows and returns an opaque cursor only when another page exists', async () => {
    const newer = {
      id: '11111111-1111-4111-8111-111111111111',
      ts: new Date('2026-12-23T08:00:00.000Z'),
      model_id: '22222222-2222-4222-8222-222222222222',
      model_name: 'deepseek-flash',
      provider_name: 'AMD',
      source: 'chat',
      agent_id: null,
      task_id: null,
      conversation_id: '33333333-3333-4333-8333-333333333333',
      input_tokens: '120',
      output_tokens: '30',
      calls: 1,
      usage_estimated: false,
      cost_estimate: '0.0012',
      status: 'succeeded',
    }
    const older = { ...newer, id: '44444444-4444-4444-8444-444444444444' }
    const { client, queries } = clientWithRows([newer, older])
    const service = serviceWithPool((async () => client) as unknown as Pool['connect'])

    const page = await service.listUsageEvents('user-1', { limit: '1', model: 'deepseek-flash' })
    expect(page.items).toEqual([
      {
        id: newer.id,
        ts: newer.ts.toISOString(),
        model_id: newer.model_id,
        model_name: newer.model_name,
        provider_name: newer.provider_name,
        source: newer.source,
        agent_id: null,
        task_id: null,
        conversation_id: newer.conversation_id,
        input_tokens: 120,
        output_tokens: 30,
        calls: 1,
        usage_estimated: false,
        cost_estimate: 0.0012,
        status: 'succeeded',
      },
    ])
    expect(page.next_cursor).toEqual(
      Buffer.from(JSON.stringify({ ts: newer.ts.toISOString(), id: newer.id })).toString(
        'base64url',
      ),
    )
    const select = queries.find((entry) => entry.sql.startsWith('SELECT id, ts, model_id'))
    expect(select?.params?.[0]).toBe('user-1')
    expect(select?.params).toContain('deepseek-flash')
    expect(select?.params?.at(-1)).toBe(2)
  })

  it('returns no cursor when the result fits in one page and ignores another user filter', async () => {
    const { client, queries } = clientWithRows([])
    const service = serviceWithPool((async () => client) as unknown as Pool['connect'])
    const page = await service.listUsageEvents('user-2', { range: '7d' })
    expect(page).toEqual({ items: [], next_cursor: null })
    const select = queries.find((entry) => entry.sql.startsWith('SELECT id, ts, model_id'))
    expect(select?.sql).toContain('user_id = $1')
    expect(select?.params?.[0]).toBe('user-2')
  })
})
