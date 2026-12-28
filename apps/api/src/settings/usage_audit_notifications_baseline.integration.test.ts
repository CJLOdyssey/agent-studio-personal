import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'

interface InjectResult {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
  json: () => unknown
}

interface TestInstance {
  ready: () => Promise<void>
  inject: (options: {
    method: 'GET' | 'POST'
    url: string
    payload?: unknown
    headers?: Record<string, string>
    remoteAddress?: string
  }) => Promise<InjectResult>
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 300)}`)
  }
}

describe.skipIf(!enabled)('notifications, usage and audit query baselines', () => {
  const capture = new CaptureMailProvider()
  const stamp = Date.now().toString(36)
  const userIds: string[] = []
  let runtime: ApiRuntime
  let instance: TestInstance
  let adminPool: pg.Pool
  let redis: Redis
  let token = ''
  let userId = ''

  const inject = (
    method: 'GET' | 'POST',
    url: string,
    opts: { payload?: unknown; headers?: Record<string, string> } = {},
  ): Promise<InjectResult> =>
    instance.inject({
      method,
      url,
      payload: opts.payload,
      headers: opts.headers,
    })

  const api = (method: 'GET' | 'POST', url: string, authToken = token): Promise<InjectResult> =>
    inject(method, url, { headers: { authorization: `Bearer ${authToken}` } })

  const login = async (email: string): Promise<{ accessToken: string; userId: string }> => {
    const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
    await redis.del(`auth:rl:cooldown:${hash}`)
    const sent = await inject('POST', '/v1/auth/email/send', { payload: { email } })
    expectStatus(sent, 200)
    const code = capture.lastCodeFor(email)
    if (!code) throw new Error('captured verification code missing')
    const verify = await inject('POST', '/v1/auth/email/verify', {
      payload: {
        email,
        code,
        agree_terms: true,
        terms_version: '2026-12-01',
        privacy_version: '2026-12-01',
        ai_notice_version: '2026-12-01',
      },
    })
    expectStatus(verify, 200)
    const body = verify.json() as { access_token: string; user: { id: string } }
    userIds.push(body.user.id)
    return { accessToken: body.access_token, userId: body.user.id }
  }

  beforeAll(async () => {
    runtime = await createApp({ mailProvider: capture })
    instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
    await instance.ready()

    const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
    adminPool = new Pool({ connectionString: adminUrl, max: 4 })
    redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })

    const account = await login(`baseline_${stamp}@example.test`)
    token = account.accessToken
    userId = account.userId
  })

  afterAll(async () => {
    if (runtime) await runtime.app.close().catch(() => undefined)
    if (adminPool) {
      for (const id of userIds) {
        await adminPool.query('DELETE FROM usage_events WHERE user_id = $1', [id])
        await adminPool.query('DELETE FROM audit_logs WHERE user_id = $1', [id])
        await adminPool.query('DELETE FROM notifications WHERE user_id = $1', [id])
      }
      await adminPool.end()
    }
    if (redis) redis.disconnect()
  })

  it('persists one notification for a repeated idempotency key and reflects read state', async () => {
    const insert = async (type: string, title: string, key: string | null) => {
      await adminPool.query(
        `INSERT INTO notifications (user_id, type, title, body, link, idempotency_key)
         VALUES ($1, $2::notification_type, $3, '基线正文', '{"view":"usage"}'::jsonb, $4)
         ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [userId, type, title, key],
      )
    }
    const warningTitle = `预算提醒 ${stamp}`
    await insert('warning', warningTitle, `budget-warning-${stamp}`)
    await insert('warning', warningTitle, `budget-warning-${stamp}`)
    await insert('info', `普通通知 ${stamp}`, `info-${stamp}`)

    const duplicates = await adminPool.query<{ count: string }>(
      `SELECT count(*) FROM notifications WHERE user_id = $1 AND idempotency_key = $2`,
      [userId, `budget-warning-${stamp}`],
    )
    expect(duplicates.rows[0]!.count).toBe('1')

    const all = await api('GET', '/v1/notifications?filter=all&limit=50')
    expectStatus(all, 200)
    const allItems = (all.json() as { items: Array<{ id: string; type: string; title: string }> })
      .items
    expect(allItems.filter((item) => item.type === 'warning')).toHaveLength(1)
    expect(allItems.some((item) => item.title === warningTitle)).toBe(true)

    expect(
      (await api('GET', '/v1/notifications/unread-count')).json() as { count: number },
    ).toEqual({ count: 2 })

    const warnings = await api('GET', '/v1/notifications?filter=warning')
    expectStatus(warnings, 200)
    const warningItems = (warnings.json() as { items: Array<{ id: string; title: string }> }).items
    expect(warningItems).toHaveLength(1)
    expect(warningItems[0]!.title).toBe(warningTitle)

    expectStatus(await api('POST', `/v1/notifications/${warningItems[0]!.id}/read`), 204)
    expect(
      (await api('GET', '/v1/notifications/unread-count')).json() as { count: number },
    ).toEqual({ count: 1 })
    const unread = await api('GET', '/v1/notifications?filter=unread')
    const unreadItems = (unread.json() as { items: Array<{ type: string }> }).items
    expect(unreadItems).toHaveLength(1)
    expect(unreadItems[0]!.type).toBe('info')

    expectStatus(await api('POST', '/v1/notifications/read-all'), 204)
    expect(
      (await api('GET', '/v1/notifications/unread-count')).json() as { count: number },
    ).toEqual({ count: 0 })
  })

  it('filters usage summary and event list on the server by range, model and source', async () => {
    await adminPool.query(
      `INSERT INTO usage_events (user_id, model_name, provider_name, source, input_tokens, output_tokens, ts)
       VALUES
         ($1, 'AlphaChat', 'deepseek', 'chat'::usage_source, 10, 5, now() - interval '1 day'),
         ($1, 'AlphaChat', 'deepseek', 'agent_trial'::usage_source, 7, 3, now() - interval '2 days'),
         ($1, 'BetaEmbed', 'qwen', 'kb_ingest_embedding'::usage_source, 100, 0, now() - interval '20 days'),
         ($1, 'GammaOld', 'qwen', 'chat'::usage_source, 1, 1, now() - interval '40 days')`,
      [userId],
    )

    const recent = await api('GET', '/v1/usage/events?range=7d&limit=100')
    expectStatus(recent, 200)
    const recentItems = (recent.json() as { items: Array<{ model_name: string; source: string }> })
      .items
    expect(recentItems.map((item) => item.source).sort()).toEqual(['agent_trial', 'chat'])
    expect(recentItems.some((item) => item.model_name === 'GammaOld')).toBe(false)

    const bySource = await api('GET', '/v1/usage/events?range=7d&source=chat&limit=100')
    const sourceItems = (bySource.json() as { items: Array<{ source: string }> }).items
    expect(sourceItems).toHaveLength(1)
    expect(sourceItems[0]!.source).toBe('chat')

    const removedSource = await api('GET', '/v1/usage/events?range=7d&source=model_test&limit=100')
    expectStatus(removedSource, 400)

    const byModel = await api('GET', '/v1/usage/events?range=30d&model=BetaEmbed&limit=100')
    const modelItems = (byModel.json() as { items: Array<{ model_name: string }> }).items
    expect(modelItems).toHaveLength(1)
    expect(modelItems[0]!.model_name).toBe('BetaEmbed')

    const firstPage = await api('GET', '/v1/usage/events?range=30d&limit=1')
    expectStatus(firstPage, 200)
    const firstBody = firstPage.json() as {
      items: Array<{ id: string }>
      next_cursor: string | null
    }
    expect(firstBody.items).toHaveLength(1)
    expect(firstBody.next_cursor).toBeTruthy()
    const secondPage = await api(
      'GET',
      `/v1/usage/events?range=30d&limit=1&cursor=${encodeURIComponent(firstBody.next_cursor!)}`,
    )
    const secondBody = secondPage.json() as { items: Array<{ id: string }> }
    expect(secondBody.items).toHaveLength(1)
    expect(secondBody.items[0]!.id).not.toBe(firstBody.items[0]!.id)

    const weekSummary = await api('GET', '/v1/usage/summary?range=7d&source=chat')
    expectStatus(weekSummary, 200)
    const weekTotals = (weekSummary.json() as { totals: { calls: number; input_tokens: number } })
      .totals
    expect(weekTotals).toMatchObject({ calls: 1, input_tokens: 10 })

    const monthSummary = await api('GET', '/v1/usage/summary?range=30d')
    const monthTotals = (
      monthSummary.json() as {
        totals: { calls: number; input_tokens: number; output_tokens: number }
      }
    ).totals
    expect(monthTotals).toMatchObject({ calls: 3, input_tokens: 117, output_tokens: 8 })
  })

  it('filters audit logs on the server by range, category, q and cursor', async () => {
    await adminPool.query(
      `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, ts)
       VALUES
         ($1, '助手', 'memory_marker_update', '记忆条目', 'success', 'req-marker', now() - interval '1 day'),
         ($1, '安全', 'login_blocked', '登录', 'blocked', 'req-sec', now() - interval '2 days'),
         ($1, '助手', 'old_action', '旧记录', 'success', 'req-old', now() - interval '40 days')`,
      [userId],
    )

    const month = await api('GET', '/v1/audit-logs?range=30d&limit=100')
    expectStatus(month, 200)
    const monthItems = (month.json() as { items: Array<{ action: string }> }).items
    expect(
      monthItems
        .map((item) => item.action)
        .filter((action) => action !== 'login')
        .sort(),
    ).toEqual(['login_blocked', 'memory_marker_update'])

    const assistantOnly = await api(
      'GET',
      `/v1/audit-logs?range=30d&category=${encodeURIComponent('助手')}&limit=100`,
    )
    const assistantActions = (assistantOnly.json() as { items: Array<{ action: string }> }).items
    expect(assistantActions.map((item) => item.action)).toEqual(['memory_marker_update'])

    const byQ = await api('GET', '/v1/audit-logs?range=30d&q=marker&limit=100')
    const qItems = (byQ.json() as { items: Array<{ action: string }> }).items
    expect(qItems.map((item) => item.action)).toEqual(['memory_marker_update'])

    const week = await api('GET', '/v1/audit-logs?range=7d&limit=100')
    const weekItems = (week.json() as { items: Array<{ action: string }> }).items
    expect(weekItems.every((item) => item.action !== 'old_action')).toBe(true)

    const pageOne = await api('GET', '/v1/audit-logs?range=30d&limit=1')
    expectStatus(pageOne, 200)
    const pageOneBody = pageOne.json() as {
      items: Array<{ id: string }>
      next_cursor: string | null
    }
    expect(pageOneBody.items).toHaveLength(1)
    expect(pageOneBody.next_cursor).toBeTruthy()
    const pageTwo = await api(
      'GET',
      `/v1/audit-logs?range=30d&limit=1&cursor=${encodeURIComponent(pageOneBody.next_cursor!)}`,
    )
    const pageTwoBody = pageTwo.json() as { items: Array<{ id: string }> }
    expect(pageTwoBody.items).toHaveLength(1)
    expect(pageTwoBody.items[0]!.id).not.toBe(pageOneBody.items[0]!.id)
  })
})
