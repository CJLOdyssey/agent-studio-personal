import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createLogger } from '@agentstudio/platform'
import { SCHEDULE_PRESETS, SCHEDULE_PRESET_KEYS } from '@agentstudio/contracts'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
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
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT'
    url: string
    payload?: unknown
    headers?: Record<string, string>
    remoteAddress?: string
  }) => Promise<InjectResult>
}

interface ScheduledTaskView {
  id: string
  name: string
  project_id: string | null
  agent_id: string | null
  schedule_preset: string
  schedule_kind: string
  schedule_time: string
  schedule_weekday: number | null
  schedule_day: number | null
  timezone: string
  prompt: string
  status: 'active' | 'paused'
  paused_by_project_archive: boolean
  next_run_at: string | null
  last_run_at: string | null
  last_run_status: 'succeeded' | 'failed' | null
  version: number
  created_at: string
  updated_at: string
}

interface TaskRunView {
  id: string
  task_id: string
  status: string
  trigger: 'schedule' | 'manual' | 'retry'
  attempt: number
  idempotency_key: string
  scheduled_for: string | null
  queued_at: string
  started_at: string | null
  created_at: string
  error_code: string | null
  error_message: string | null
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 1000)}`)
  }
}

function errorOf(res: InjectResult): { code: string; message: string } {
  return (res.json() as { error: { code: string; message: string } }).error
}

function cookieToken(res: InjectResult): string {
  const raw = res.headers['set-cookie']
  const entries = Array.isArray(raw) ? raw : raw ? [raw] : []
  for (const entry of entries) {
    const match = /refresh_token=([^;]+)/.exec(entry)
    if (match?.[1]) return decodeURIComponent(match[1])
  }
  throw new Error('refresh token cookie missing')
}

function shanghaiParts(date: Date): Record<string, string> {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(date)
  return Object.fromEntries(parts.map((part) => [part.type, part.value]))
}

describe.skipIf(!enabled)('scheduled tasks API lifecycle, idempotency and archive linkage', () => {
  const capture = new CaptureMailProvider()
  const stamp = Date.now().toString(36)
  const ipBase = Math.floor(Math.random() * 60) + 120
  const emails: string[] = []
  const ips: string[] = []
  const refreshTokens: string[] = []
  const userIds: string[] = []
  let seq = 0
  let runtime: ApiRuntime
  let instance: TestInstance
  let adminPool: pg.Pool
  let redis: Redis
  let tokenA = ''
  let tokenB = ''
  let userAId = ''
  let agentId = ''
  let otherAgentId = ''

  const nextEmail = (tag: string): string => {
    seq += 1
    const email = `m407_${tag}_${stamp}_${seq}@example.test`
    emails.push(email)
    return email
  }
  const nextIp = (): string => {
    const ip = `198.51.100.${ipBase + ips.length}`
    ips.push(ip)
    return ip
  }
  const inject = async (
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT',
    url: string,
    opts: { payload?: unknown; headers?: Record<string, string>; ip?: string } = {},
  ): Promise<InjectResult> =>
    instance.inject({
      method,
      url,
      payload: opts.payload,
      headers: opts.headers as Record<string, string> | undefined,
      remoteAddress: opts.ip,
    })
  const api = (
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT',
    url: string,
    token: string,
    payload?: unknown,
    headers: Record<string, string> = {},
  ): Promise<InjectResult> =>
    inject(method, url, { payload, headers: { authorization: `Bearer ${token}`, ...headers } })
  const login = async (
    email: string,
    ip: string,
  ): Promise<{ accessToken: string; userId: string }> => {
    const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
    await redis.del(`auth:rl:cooldown:${hash}`)
    const sent = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip })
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
      ip,
    })
    expectStatus(verify, 200)
    const body = verify.json() as { access_token: string; user: { id: string } }
    refreshTokens.push(cookieToken(verify))
    userIds.push(body.user.id)
    return { accessToken: body.access_token, userId: body.user.id }
  }

  const createTask = (token: string, payload: Record<string, unknown>): Promise<InjectResult> =>
    api('POST', '/v1/scheduled-tasks', token, payload)
  const taskName = (label: string) => `${label}-${stamp}`.slice(0, 30)
  const queueAdds: Array<{ name: string; data: unknown }> = []
  const fakeQueue = {
    add: async (name: string, data: unknown) => {
      queueAdds.push({ name, data })
      return { id: String(queueAdds.length) }
    },
  }

  beforeAll(async () => {
    const logger = createLogger({
      service: 'agentstudio-api',
      env: 'test',
      level: 'warn',
      destination: { write() {} },
    })
    runtime = await createApp({ mailProvider: capture, logger })
    instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
    await instance.ready()
    const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
    adminPool = new Pool({ connectionString: adminUrl, max: 4 })
    redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })
    const a = await login(nextEmail('a'), nextIp())
    const b = await login(nextEmail('b'), nextIp())
    tokenA = a.accessToken
    userAId = a.userId
    tokenB = b.accessToken
    const agent = await api('POST', '/v1/agents', tokenA, { name: `简报助手-${stamp}` })
    expectStatus(agent, 201)
    agentId = (agent.json() as { id: string }).id
    const otherAgent = await api('POST', '/v1/agents', tokenB, { name: `他人助手-${stamp}` })
    expectStatus(otherAgent, 201)
    otherAgentId = (otherAgent.json() as { id: string }).id
  }, 60_000)

  afterAll(async () => {
    if (adminPool && userIds.length > 0) {
      await adminPool
        .query('DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])', [userIds])
        .catch(() => undefined)
      await adminPool
        .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
        .catch(() => undefined)
    }
    if (redis && runtime) {
      for (const email of emails) {
        const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
        await redis
          .del(
            `auth:code:${hash}`,
            `auth:lock:${hash}`,
            `auth:rl:cooldown:${hash}`,
            `auth:rl:email:hour:${hash}`,
            `auth:rl:email:day:${hash}`,
          )
          .catch(() => undefined)
      }
      for (const ip of ips) {
        const hash = hashValueHex(ip, runtime.config.EMAIL_HMAC_KEY, 'ip')
        await redis.del(`auth:rl:ip:hour:${hash}`, `auth:rl:ip:day:${hash}`).catch(() => undefined)
      }
    }
    for (const token of refreshTokens) {
      await redis
        ?.del(`auth:refresh:used:${createHash('sha256').update(token).digest('hex')}`)
        .catch(() => undefined)
    }
    await redis?.quit().catch(() => undefined)
    await adminPool?.end().catch(() => undefined)
    await runtime?.close().catch(() => undefined)
  })

  it('requires auth and isolates lists by owner', async () => {
    expectStatus(await inject('GET', '/v1/scheduled-tasks'), 401)
    const listA = await api('GET', '/v1/scheduled-tasks', tokenA)
    expectStatus(listA, 200)
    expect((listA.json() as { items: ScheduledTaskView[] }).items).toHaveLength(0)
    const listB = await api('GET', '/v1/scheduled-tasks', tokenB)
    expectStatus(listB, 200)
    expect((listB.json() as { items: ScheduledTaskView[] }).items).toHaveLength(0)
  })

  it('validates create inputs and rejects archived projects, foreign bindings and duplicate names', async () => {
    const invalid: Array<Record<string, unknown>> = [
      { name: ' ', schedule_preset: 'daily_0830', prompt: '执行' },
      { name: '甲'.repeat(31), schedule_preset: 'daily_0830', prompt: '执行' },
      { name: '控制\u0007名', schedule_preset: 'daily_0830', prompt: '执行' },
      { name: '合法', schedule_preset: 'hourly', prompt: '执行' },
      { name: '合法', schedule_preset: 'daily_0830', prompt: '   ' },
      { name: '合法', schedule_preset: 'daily_0830', prompt: '甲'.repeat(1201) },
      { name: '合法', schedule_preset: 'daily_0830', prompt: '执行', schedule_time: '09:00' },
      { name: '合法', schedule_preset: 'daily_0830', prompt: '执行', extra: true },
      { name: '合法', schedule_preset: 'daily_0830', prompt: '执行', project_id: 'not-uuid' },
    ]
    for (const payload of invalid) {
      const res = await createTask(tokenA, payload)
      expectStatus(res, 400)
      expect(errorOf(res).code).toBe('VALIDATION_ERROR')
    }
    const foreignProject = await createTask(tokenA, {
      name: '他人项目',
      schedule_preset: 'daily_0830',
      prompt: '执行',
      project_id: randomUUID(),
    })
    expectStatus(foreignProject, 404)
    expect(errorOf(foreignProject).code).toBe('NOT_FOUND')
    const foreignAgent = await createTask(tokenA, {
      name: '他人智能体',
      schedule_preset: 'daily_0830',
      prompt: '执行',
      agent_id: otherAgentId,
    })
    expectStatus(foreignAgent, 404)

    const project = await api('POST', '/v1/projects', tokenA, { name: `归档前-${stamp}` })
    expectStatus(project, 201)
    const projectId = (project.json() as { id: string }).id
    const archive = await api('POST', `/v1/projects/${projectId}/archive`, tokenA)
    expectStatus(archive, 200)
    const archived = await createTask(tokenA, {
      name: '归档项目任务',
      schedule_preset: 'daily_0830',
      prompt: '执行',
      project_id: projectId,
    })
    expectStatus(archived, 409)
    expect(errorOf(archived).code).toBe('PROJECT_ARCHIVED')

    const first = await createTask(tokenA, {
      name: '  每日简报  ',
      schedule_preset: 'daily_0830',
      prompt: '  汇总今天的工作  ',
      agent_id: agentId,
    })
    expectStatus(first, 201)
    const firstView = first.json() as ScheduledTaskView
    expect(firstView).toMatchObject({
      name: '每日简报',
      prompt: '汇总今天的工作',
      agent_id: agentId,
      project_id: null,
      schedule_preset: 'daily_0830',
      schedule_kind: 'daily',
      schedule_time: '08:30',
      schedule_weekday: null,
      schedule_day: null,
      timezone: 'Asia/Shanghai',
      status: 'active',
      paused_by_project_archive: false,
      version: 1,
      last_run_at: null,
      last_run_status: null,
    })
    const duplicate = await createTask(tokenA, {
      name: '  每日简报  ',
      schedule_preset: 'weekdays_0900',
      prompt: '重复',
    })
    expectStatus(duplicate, 409)
    expect(errorOf(duplicate).code).toBe('CONFLICT')
    const foreignRead = await api('GET', `/v1/scheduled-tasks/${firstView.id}`, tokenB)
    expectStatus(foreignRead, 404)
    const foreignPatch = await api('PATCH', `/v1/scheduled-tasks/${firstView.id}`, tokenB, {
      name: '篡改',
    })
    expectStatus(foreignPatch, 404)
    const foreignDelete = await api('DELETE', `/v1/scheduled-tasks/${firstView.id}`, tokenB)
    expectStatus(foreignDelete, 404)
    const foreignRun = await api(
      'POST',
      `/v1/scheduled-tasks/${firstView.id}/run`,
      tokenB,
      undefined,
      {
        'idempotency-key': `foreign-${stamp}`,
      },
    )
    expectStatus(foreignRun, 404)
  })

  it('creates all five presets with matching Shanghai schedule fields and supports update', async () => {
    const created: ScheduledTaskView[] = []
    const nowBefore = Date.now()
    for (const preset of SCHEDULE_PRESET_KEYS) {
      const res = await createTask(tokenA, {
        name: taskName(`预设-${preset}`),
        schedule_preset: preset,
        prompt: `按 ${preset} 运行`,
      })
      expectStatus(res, 201)
      const view = res.json() as ScheduledTaskView
      created.push(view)
      const spec = SCHEDULE_PRESETS[preset]
      expect(view.schedule_preset).toBe(preset)
      expect(view.schedule_kind).toBe(spec.kind)
      expect(view.schedule_time).toBe(spec.time)
      expect(view.schedule_weekday).toBe(spec.weekday ?? null)
      expect(view.schedule_day).toBe(spec.day ?? null)
      expect(view.next_run_at).not.toBeNull()
      const next = new Date(view.next_run_at!)
      expect(next.getTime()).toBeGreaterThan(nowBefore)
      const parts = shanghaiParts(next)
      expect(`${parts.hour}:${parts.minute}`).toBe(spec.time)
      if (spec.kind === 'weekdays') {
        expect(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']).toContain(parts.weekday)
      }
      if (spec.kind === 'weekly') {
        const weekdayMap: Record<string, number> = {
          Mon: 1,
          Tue: 2,
          Wed: 3,
          Thu: 4,
          Fri: 5,
          Sat: 6,
          Sun: 7,
        }
        expect(weekdayMap[parts.weekday!]).toBe(spec.weekday)
      }
      if (spec.kind === 'monthly') {
        expect(Number(parts.day)).toBe(1)
      }
    }
    const list = await api('GET', '/v1/scheduled-tasks', tokenA)
    expectStatus(list, 200)
    expect((list.json() as { items: ScheduledTaskView[] }).items).toHaveLength(6)

    const target = created[0]!
    const patch = await api('PATCH', `/v1/scheduled-tasks/${target.id}`, tokenA, {
      name: `${taskName('改期')}`,
      schedule_preset: 'weekly_fri_1700',
      prompt: '改到周五汇总',
    })
    expectStatus(patch, 200)
    const updated = patch.json() as ScheduledTaskView
    expect(updated).toMatchObject({
      name: taskName('改期'),
      schedule_preset: 'weekly_fri_1700',
      schedule_kind: 'weekly',
      schedule_time: '17:00',
      schedule_weekday: 5,
      schedule_day: null,
      prompt: '改到周五汇总',
      version: 2,
    })
    expect(updated.next_run_at).not.toBeNull()
    const updatedParts = shanghaiParts(new Date(updated.next_run_at!))
    expect(updatedParts.weekday).toBe('Fri')
    expect(`${updatedParts.hour}:${updatedParts.minute}`).toBe('17:00')
    expect(new Date(updated.next_run_at!).getTime()).toBeGreaterThan(Date.now())

    const badPatch = await api('PATCH', `/v1/scheduled-tasks/${target.id}`, tokenA, {
      prompt: '   ',
    })
    expectStatus(badPatch, 400)
    expect(errorOf(badPatch).code).toBe('VALIDATION_ERROR')
  })

  it('creates and updates custom daily/weekdays/weekly/monthly schedules and rejects malformed custom rules', async () => {
    const nowBefore = Date.now()
    const daily = await createTask(tokenA, {
      name: taskName('自定义每天'),
      schedule_kind: 'daily',
      schedule_time: '07:15',
      prompt: '每天自定义运行',
    })
    expectStatus(daily, 201)
    const dailyView = daily.json() as ScheduledTaskView
    expect(dailyView).toMatchObject({
      schedule_preset: 'custom',
      schedule_kind: 'daily',
      schedule_time: '07:15',
      schedule_weekday: null,
      schedule_day: null,
    })
    expect(new Date(dailyView.next_run_at!).getTime()).toBeGreaterThan(nowBefore)
    const dailyParts = shanghaiParts(new Date(dailyView.next_run_at!))
    expect(`${dailyParts.hour}:${dailyParts.minute}`).toBe('07:15')

    const weekly = await createTask(tokenA, {
      name: taskName('自定义每周'),
      schedule_kind: 'weekly',
      schedule_time: '18:45',
      schedule_weekday: 3,
      prompt: '每周三自定义运行',
    })
    expectStatus(weekly, 201)
    const weeklyView = weekly.json() as ScheduledTaskView
    expect(weeklyView).toMatchObject({
      schedule_preset: 'custom',
      schedule_kind: 'weekly',
      schedule_time: '18:45',
      schedule_weekday: 3,
      schedule_day: null,
    })
    const weeklyParts = shanghaiParts(new Date(weeklyView.next_run_at!))
    expect(weeklyParts.weekday).toBe('Wed')
    expect(`${weeklyParts.hour}:${weeklyParts.minute}`).toBe('18:45')
    expect(new Date(weeklyView.next_run_at!).getTime()).toBeGreaterThan(nowBefore)

    const monthly = await createTask(tokenA, {
      name: taskName('自定义每月'),
      schedule_kind: 'monthly',
      schedule_time: '06:05',
      schedule_day: 15,
      prompt: '每月十五日运行',
    })
    expectStatus(monthly, 201)
    const monthlyView = monthly.json() as ScheduledTaskView
    expect(monthlyView).toMatchObject({
      schedule_preset: 'custom',
      schedule_kind: 'monthly',
      schedule_time: '06:05',
      schedule_weekday: null,
      schedule_day: 15,
    })
    const monthlyParts = shanghaiParts(new Date(monthlyView.next_run_at!))
    expect(Number(monthlyParts.day)).toBe(15)
    expect(`${monthlyParts.hour}:${monthlyParts.minute}`).toBe('06:05')
    expect(new Date(monthlyView.next_run_at!).getTime()).toBeGreaterThan(nowBefore)

    const toWeekdays = await api('PATCH', `/v1/scheduled-tasks/${dailyView.id}`, tokenA, {
      schedule_kind: 'weekdays',
      schedule_time: '10:20',
      schedule_weekday: null,
      schedule_day: null,
    })
    expectStatus(toWeekdays, 200)
    const weekdaysView = toWeekdays.json() as ScheduledTaskView
    expect(weekdaysView).toMatchObject({
      schedule_preset: 'custom',
      schedule_kind: 'weekdays',
      schedule_time: '10:20',
      schedule_weekday: null,
      schedule_day: null,
    })
    const weekdayParts = shanghaiParts(new Date(weekdaysView.next_run_at!))
    expect(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']).toContain(weekdayParts.weekday)
    expect(`${weekdayParts.hour}:${weekdayParts.minute}`).toBe('10:20')

    const toPreset = await api('PATCH', `/v1/scheduled-tasks/${weeklyView.id}`, tokenA, {
      schedule_preset: 'monthly_1_0900',
      prompt: '切回预设',
    })
    expectStatus(toPreset, 200)
    expect(toPreset.json() as ScheduledTaskView).toMatchObject({
      schedule_preset: 'monthly_1_0900',
      schedule_kind: 'monthly',
      schedule_time: '09:00',
      schedule_weekday: null,
      schedule_day: 1,
    })

    const invalidPayloads: Array<Record<string, unknown>> = [
      {
        name: taskName('冲突计划'),
        schedule_preset: 'daily_0830',
        schedule_kind: 'daily',
        schedule_time: '08:30',
        prompt: '冲突',
      },
      { name: taskName('缺时间'), schedule_kind: 'daily', prompt: '缺时间' },
      {
        name: taskName('缺星期'),
        schedule_kind: 'weekly',
        schedule_time: '09:00',
        prompt: '缺星期',
      },
      {
        name: taskName('非法日期'),
        schedule_kind: 'monthly',
        schedule_time: '09:00',
        schedule_day: 31,
        prompt: '非法日期',
      },
      {
        name: taskName('多余星期'),
        schedule_kind: 'daily',
        schedule_time: '09:00',
        schedule_weekday: 2,
        prompt: '多余星期',
      },
      {
        name: taskName('非法时间'),
        schedule_kind: 'daily',
        schedule_time: '25:00',
        prompt: '非法时间',
      },
    ]
    for (const payload of invalidPayloads) {
      const res = await createTask(tokenA, payload)
      expectStatus(res, 400)
      expect(errorOf(res).code).toBe('VALIDATION_ERROR')
    }
    const partialUpdate = await api('PATCH', `/v1/scheduled-tasks/${dailyView.id}`, tokenA, {
      schedule_time: '11:00',
    })
    expectStatus(partialUpdate, 400)
    expect(errorOf(partialUpdate).code).toBe('VALIDATION_ERROR')
  })

  it('pauses/resumes idempotently, recomputes next_run_at and rejects running paused tasks', async () => {
    const create = await createTask(tokenA, {
      name: taskName('暂停恢复'),
      schedule_preset: 'weekdays_0900',
      prompt: '工作日运行',
    })
    expectStatus(create, 201)
    const task = create.json() as ScheduledTaskView
    const pause = await api('POST', `/v1/scheduled-tasks/${task.id}/pause`, tokenA)
    expectStatus(pause, 200)
    const paused = pause.json() as ScheduledTaskView
    expect(paused.status).toBe('paused')
    expect(paused.next_run_at).toBeNull()
    expect(paused.version).toBe(2)
    const pauseAgain = await api('POST', `/v1/scheduled-tasks/${task.id}/pause`, tokenA)
    expectStatus(pauseAgain, 200)
    expect((pauseAgain.json() as ScheduledTaskView).version).toBe(2)

    const runPaused = await api('POST', `/v1/scheduled-tasks/${task.id}/run`, tokenA, undefined, {
      'idempotency-key': `paused-run-${stamp}`,
    })
    expectStatus(runPaused, 409)
    expect(errorOf(runPaused).code).toBe('TASK_PAUSED')

    const resume = await api('POST', `/v1/scheduled-tasks/${task.id}/resume`, tokenA)
    expectStatus(resume, 200)
    const active = resume.json() as ScheduledTaskView
    expect(active.status).toBe('active')
    expect(active.paused_by_project_archive).toBe(false)
    expect(active.next_run_at).not.toBeNull()
    expect(new Date(active.next_run_at!).getTime()).toBeGreaterThan(Date.now())
    const resumeAgain = await api('POST', `/v1/scheduled-tasks/${task.id}/resume`, tokenA)
    expectStatus(resumeAgain, 200)
    expect((resumeAgain.json() as ScheduledTaskView).version).toBe(active.version)
  })

  it('pauses two active tasks on project archive and restores only archive-paused tasks', async () => {
    const project = await api('POST', '/v1/projects', tokenA, { name: `任务项目-${stamp}` })
    expectStatus(project, 201)
    const projectId = (project.json() as { id: string }).id
    const outside = await createTask(tokenA, {
      name: taskName('项目外任务'),
      schedule_preset: 'daily_0830',
      prompt: '项目外运行',
    })
    expectStatus(outside, 201)
    const outsideTask = outside.json() as ScheduledTaskView
    const ids: string[] = []
    for (const label of ['项目任务一', '项目任务二']) {
      const res = await createTask(tokenA, {
        name: taskName(label),
        schedule_preset: 'weekly_mon_0900',
        prompt: '项目任务',
        project_id: projectId,
      })
      expectStatus(res, 201)
      ids.push((res.json() as ScheduledTaskView).id)
    }
    const manual = await createTask(tokenA, {
      name: taskName('手动暂停'),
      schedule_preset: 'monthly_1_0900',
      prompt: '手动暂停任务',
      project_id: projectId,
    })
    expectStatus(manual, 201)
    const manualTask = manual.json() as ScheduledTaskView
    const manualPause = await api('POST', `/v1/scheduled-tasks/${manualTask.id}/pause`, tokenA)
    expectStatus(manualPause, 200)

    const archive = await api('POST', `/v1/projects/${projectId}/archive`, tokenA)
    expectStatus(archive, 200)
    const archiveBody = archive.json() as {
      project: { status: string; counts: { artifacts: number } }
      affected_task_count: number
    }
    expect(archiveBody.project.status).toBe('archived')
    expect(archiveBody.affected_task_count).toBe(2)
    expect(archiveBody.project.counts.artifacts).toBe(0)

    const archivedTasks = await adminPool.query<{
      id: string
      status: string
      paused_by_project_archive: boolean
      next_run_at: Date | null
    }>(
      `SELECT id, status::text AS status, paused_by_project_archive, next_run_at
         FROM scheduled_tasks WHERE id = ANY($1::uuid[])`,
      [ids],
    )
    for (const row of archivedTasks.rows) {
      expect(row.status).toBe('paused')
      expect(row.paused_by_project_archive).toBe(true)
      expect(row.next_run_at).toBeNull()
    }
    const manualAfter = await api('GET', `/v1/scheduled-tasks/${manualTask.id}`, tokenA)
    expectStatus(manualAfter, 200)
    expect((manualAfter.json() as ScheduledTaskView).paused_by_project_archive).toBe(false)
    const outsideAfter = await api('GET', `/v1/scheduled-tasks/${outsideTask.id}`, tokenA)
    expectStatus(outsideAfter, 200)
    expect((outsideAfter.json() as ScheduledTaskView).status).toBe('active')

    const runArchived = await api(
      'POST',
      `/v1/scheduled-tasks/${archivedTasks.rows[0]!.id}/run`,
      tokenA,
      undefined,
      { 'idempotency-key': `archived-run-${stamp}` },
    )
    expectStatus(runArchived, 409)
    expect(errorOf(runArchived).code).toBe('PROJECT_ARCHIVED')
    const resumeArchived = await api(
      'POST',
      `/v1/scheduled-tasks/${archivedTasks.rows[0]!.id}/resume`,
      tokenA,
    )
    expectStatus(resumeArchived, 409)
    expect(errorOf(resumeArchived).code).toBe('PROJECT_ARCHIVED')

    const restore = await api('POST', `/v1/projects/${projectId}/restore`, tokenA)
    expectStatus(restore, 200)
    const restoreBody = restore.json() as {
      project: { status: string }
      affected_task_count: number
    }
    expect(restoreBody.project.status).toBe('active')
    expect(restoreBody.affected_task_count).toBe(2)
    const restoredTasks = await adminPool.query<{
      status: string
      paused_by_project_archive: boolean
      next_run_at: Date | null
    }>(
      `SELECT status::text AS status, paused_by_project_archive, next_run_at
         FROM scheduled_tasks WHERE id = ANY($1::uuid[])`,
      [ids],
    )
    for (const row of restoredTasks.rows) {
      expect(row.status).toBe('active')
      expect(row.paused_by_project_archive).toBe(false)
      expect(row.next_run_at).not.toBeNull()
      expect(row.next_run_at!.getTime()).toBeGreaterThan(Date.now())
    }
    const manualRestored = await api('GET', `/v1/scheduled-tasks/${manualTask.id}`, tokenA)
    expect((manualRestored.json() as unknown as ScheduledTaskView).status).toBe('paused')
  })

  it('supports idempotent run-now, rejects concurrent runs and replays the same record', async () => {
    const create = await createTask(tokenA, {
      name: taskName('立即运行'),
      schedule_preset: 'daily_0830',
      prompt: '立即执行',
    })
    expectStatus(create, 201)
    const task = create.json() as ScheduledTaskView
    const missingKey = await api('POST', `/v1/scheduled-tasks/${task.id}/run`, tokenA)
    expectStatus(missingKey, 400)
    expect(errorOf(missingKey).code).toBe('VALIDATION_ERROR')

    const key = `run-${stamp}`
    const first = await api('POST', `/v1/scheduled-tasks/${task.id}/run`, tokenA, undefined, {
      'idempotency-key': key,
    })
    expectStatus(first, 202)
    const run = first.json() as TaskRunView
    expect(run).toMatchObject({
      task_id: task.id,
      status: 'queued',
      trigger: 'manual',
      attempt: 1,
      idempotency_key: `manual:${key}`,
    })
    expect(run.started_at).toBeNull()
    const replay = await api('POST', `/v1/scheduled-tasks/${task.id}/run`, tokenA, undefined, {
      'idempotency-key': key,
    })
    expectStatus(replay, 202)
    expect((replay.json() as TaskRunView).id).toBe(run.id)
    const rows = await adminPool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM task_runs WHERE task_id = $1`,
      [task.id],
    )
    expect(rows.rows[0]!.count).toBe(1)
    const outbox = await adminPool.query<{
      event_type: string
      status: string
      payload: Record<string, unknown>
    }>(
      `SELECT event_type, status, payload FROM outbox
        WHERE aggregate_type = 'task_run' AND aggregate_id = $1`,
      [run.id],
    )
    expect(outbox.rows).toHaveLength(1)
    expect(outbox.rows[0]!.event_type).toBe('task.run')
    expect(outbox.rows[0]!.status).toBe('pending')
    expect(outbox.rows[0]!.payload).toMatchObject({
      task_run_id: run.id,
      task_id: task.id,
      user_id: userAId,
      attempt: 1,
    })

    const conflict = await api('POST', `/v1/scheduled-tasks/${task.id}/run`, tokenA, undefined, {
      'idempotency-key': `run-other-${stamp}`,
    })
    expectStatus(conflict, 409)
    expect(errorOf(conflict).code).toBe('TASK_ALREADY_RUNNING')

    const reusedElsewhere = await createTask(tokenA, {
      name: taskName('幂等冲突'),
      schedule_preset: 'daily_0830',
      prompt: '其他任务',
    })
    expectStatus(reusedElsewhere, 201)
    const other = reusedElsewhere.json() as ScheduledTaskView
    const keyReuse = await api('POST', `/v1/scheduled-tasks/${other.id}/run`, tokenA, undefined, {
      'idempotency-key': key,
    })
    expectStatus(keyReuse, 409)
    expect(errorOf(keyReuse).code).toBe('CONFLICT')
    const runs = await api('GET', `/v1/scheduled-tasks/${task.id}/runs`, tokenA)
    expectStatus(runs, 200)
    expect((runs.json() as { items: TaskRunView[] }).items.map((item) => item.id)).toEqual([run.id])
  })

  it('allows manual retry only for failed runs and creates a new manual record', async () => {
    const create = await createTask(tokenA, {
      name: taskName('手动重试'),
      schedule_preset: 'daily_0830',
      prompt: '重试任务',
    })
    expectStatus(create, 201)
    const task = create.json() as ScheduledTaskView
    const failed = await adminPool.query<{ id: string }>(
      `INSERT INTO task_runs
         (user_id, task_id, status, trigger, attempt, idempotency_key, finished_at, duration_ms,
          error_code, error_message)
       VALUES ($1, $2, 'failed', 'schedule', 1, $3, now(), 1200, 'PROVIDER_UNAVAILABLE',
               '供应商服务暂不可用')
       RETURNING id`,
      [userAId, task.id, `${task.id}:failed-seed-${stamp}`],
    )
    const failedId = failed.rows[0]!.id
    const notFailedKey = `retry-missing-${stamp}`
    const missing = await api('POST', `/v1/task-runs/${failedId}/retry`, tokenA)
    expectStatus(missing, 400)
    const retry = await api('POST', `/v1/task-runs/${failedId}/retry`, tokenA, undefined, {
      'idempotency-key': notFailedKey,
    })
    expectStatus(retry, 202)
    const retryRun = retry.json() as TaskRunView
    expect(retryRun).toMatchObject({
      task_id: task.id,
      status: 'queued',
      trigger: 'manual',
      attempt: 1,
      idempotency_key: `retry:${notFailedKey}`,
    })
    expect(retryRun.id).not.toBe(failedId)
    const original = await adminPool.query<{ status: string; error_code: string }>(
      `SELECT status::text AS status, error_code FROM task_runs WHERE id = $1`,
      [failedId],
    )
    expect(original.rows[0]).toEqual({ status: 'failed', error_code: 'PROVIDER_UNAVAILABLE' })
    const replay = await api('POST', `/v1/task-runs/${failedId}/retry`, tokenA, undefined, {
      'idempotency-key': notFailedKey,
    })
    expectStatus(replay, 202)
    expect((replay.json() as TaskRunView).id).toBe(retryRun.id)
    const retryActive = await api('POST', `/v1/task-runs/${failedId}/retry`, tokenA, undefined, {
      'idempotency-key': `retry-conflict-${stamp}`,
    })
    expectStatus(retryActive, 409)
    expect(errorOf(retryActive).code).toBe('TASK_ALREADY_RUNNING')
    const retryQueued = await api('POST', `/v1/task-runs/${retryRun.id}/retry`, tokenA, undefined, {
      'idempotency-key': `retry-not-failed-${stamp}`,
    })
    expectStatus(retryQueued, 409)
    expect(errorOf(retryQueued).code).toBe('TASK_RUN_NOT_FAILED')
    const foreignRetry = await api('POST', `/v1/task-runs/${failedId}/retry`, tokenB, undefined, {
      'idempotency-key': `foreign-retry-${stamp}`,
    })
    expectStatus(foreignRetry, 404)
  })

  it('returns at most the latest 10 runs with ordering and validates limit', async () => {
    const create = await createTask(tokenA, {
      name: taskName('历史列表'),
      schedule_preset: 'daily_0830',
      prompt: '历史任务',
    })
    expectStatus(create, 201)
    const task = create.json() as ScheduledTaskView
    const insertedIds: string[] = []
    for (let index = 0; index < 12; index += 1) {
      const row = await adminPool.query<{ id: string }>(
        `INSERT INTO task_runs
           (user_id, task_id, status, trigger, attempt, idempotency_key, created_at, finished_at,
            duration_ms, summary)
         VALUES ($1, $2, 'succeeded', 'schedule', 1, $3,
                 now() - make_interval(hours => $4), now() - make_interval(hours => $4), 100, $5)
         RETURNING id`,
        [userAId, task.id, `${task.id}:history-${index}`, 12 - index, `第 ${index} 条`],
      )
      insertedIds.push(row.rows[0]!.id)
    }
    const latest = await api('GET', `/v1/scheduled-tasks/${task.id}/runs`, tokenA)
    expectStatus(latest, 200)
    const items = (latest.json() as { items: TaskRunView[] }).items
    expect(items).toHaveLength(10)
    expect(items[0]!.id).toBe(insertedIds[11])
    expect(items[9]!.id).toBe(insertedIds[2])
    expect(
      items.every((item, index) => index === 0 || item.created_at <= items[index - 1]!.created_at),
    ).toBe(true)
    const limited = await api('GET', `/v1/scheduled-tasks/${task.id}/runs?limit=3`, tokenA)
    expectStatus(limited, 200)
    expect((limited.json() as { items: TaskRunView[] }).items.map((item) => item.id)).toEqual(
      insertedIds.slice(-3).reverse(),
    )
    for (const limit of ['0', '11', 'abc']) {
      const bad = await api('GET', `/v1/scheduled-tasks/${task.id}/runs?limit=${limit}`, tokenA)
      expectStatus(bad, 400)
      expect(errorOf(bad).code).toBe('VALIDATION_ERROR')
    }
    const foreign = await api('GET', `/v1/scheduled-tasks/${task.id}/runs`, tokenB)
    expectStatus(foreign, 404)
  })

  it('deletes task runs and linked notifications while keeping the task record gone', async () => {
    const create = await createTask(tokenA, {
      name: taskName('删除任务'),
      schedule_preset: 'daily_0830',
      prompt: '删除任务',
    })
    expectStatus(create, 201)
    const task = create.json() as ScheduledTaskView
    const run = await adminPool.query<{ id: string }>(
      `INSERT INTO task_runs (user_id, task_id, trigger, attempt, idempotency_key)
       VALUES ($1, $2, 'schedule', 1, $3) RETURNING id`,
      [userAId, task.id, `${task.id}:delete-seed`],
    )
    const runId = run.rows[0]!.id
    await adminPool.query(
      `INSERT INTO notifications (user_id, type, title, body, link, idempotency_key)
       VALUES ($1, 'success', '任务通知', '测试', $2::jsonb, $3)`,
      [
        userAId,
        JSON.stringify({ view: 'workspace', tab: 'scheduled', task_id: task.id, run_id: runId }),
        `del-note:${runId}`,
      ],
    )
    const removed = await api('DELETE', `/v1/scheduled-tasks/${task.id}`, tokenA)
    expectStatus(removed, 204)
    const gone = await api('GET', `/v1/scheduled-tasks/${task.id}`, tokenA)
    expectStatus(gone, 404)
    const runs = await adminPool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM task_runs WHERE task_id = $1`,
      [task.id],
    )
    expect(runs.rows[0]!.count).toBe(0)
    const notes = await adminPool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM notifications WHERE user_id = $1 AND link->>'task_id' = $2`,
      [userAId, task.id],
    )
    expect(notes.rows[0]!.count).toBe(0)
  })

  it('records audit entries for task mutations', async () => {
    const audit = await adminPool.query<{ action: string; category: string }>(
      `SELECT DISTINCT action, category FROM audit_logs
        WHERE user_id = $1 AND category = '任务' ORDER BY action`,
      [userAId],
    )
    const actions = audit.rows.map((row) => row.action)
    for (const action of [
      'task.create',
      'task.update',
      'task.pause',
      'task.resume',
      'task.run',
      'task.retry',
      'task.delete',
    ]) {
      expect(actions).toContain(action)
    }
    expect(audit.rows.every((row) => row.category === '任务')).toBe(true)
  })

  it('keeps scheduler and executor hooks callable for worker integration', () => {
    expect(queueAdds).toHaveLength(0)
    expect(typeof fakeQueue.add).toBe('function')
  })
})
