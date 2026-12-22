import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createLogger } from '@agentstudio/platform'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'
import { addDays, shanghaiTodayKey } from './todos_validation.js'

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

interface TodoView {
  id: string
  title: string
  notes: string | null
  project_id: string | null
  priority: 'high' | 'medium' | 'low'
  due_date: string | null
  repeat: 'none' | 'daily' | 'weekly' | 'monthly'
  status: 'todo' | 'doing' | 'done'
  completed_at: string | null
  repeat_of: string | null
  linked_conversation_id: string | null
  subtasks: Array<{ id: string; title: string; done: boolean }>
  version: number
  created_at: string
  updated_at: string
}

interface TodoComplete {
  todo: TodoView
  next_todo: TodoView | null
  next_todo_created: boolean
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 1200)}`)
  }
}

function errorOf(res: InjectResult): {
  code: string
  message: string
  details?: Array<{ field: string; reason: string }> | { current?: TodoView }
} {
  return (res.json() as { error: { code: string; message: string; details?: never } }).error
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

describe.skipIf(!enabled)('todo lifecycle, recurrence uniqueness and project counters', () => {
  const capture = new CaptureMailProvider()
  const stamp = Date.now().toString(36)
  const ipBase = Math.floor(Math.random() * 60) + 100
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
  let userBId = ''
  let projectId = ''
  let fillProjectId = ''
  let archivedProjectId = ''
  let otherProjectId = ''
  let conversationId = ''
  const today = shanghaiTodayKey()

  const nextEmail = (tag: string): string => {
    seq += 1
    const email = `m404_${tag}_${stamp}_${seq}@example.test`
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

  const createTodo = (
    token: string,
    payload: Record<string, unknown>,
    idem?: string,
  ): Promise<InjectResult> =>
    api('POST', '/v1/todos', token, payload, idem ? { 'idempotency-key': idem } : {})

  const listTodos = async (token: string, query = ''): Promise<TodoView[]> => {
    const res = await api('GET', `/v1/todos${query}`, token)
    expectStatus(res, 200)
    return (res.json() as { items: TodoView[] }).items
  }

  const auditRows = async (action?: string) => {
    const res = await adminPool.query<{
      action: string
      category: string
      metadata: Record<string, unknown> | null
    }>(
      `SELECT action, category, metadata FROM audit_logs
       WHERE user_id = $1 ${action ? 'AND action = $2' : ''}
       ORDER BY ts ASC, id ASC`,
      action ? [userAId, action] : [userAId],
    )
    return res.rows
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
    userBId = b.userId

    const p = await api('POST', '/v1/projects', tokenA, { name: `待办项目-${stamp}` })
    expectStatus(p, 201)
    projectId = (p.json() as { id: string }).id
    const p2 = await api('POST', '/v1/projects', tokenA, { name: `归档项目-${stamp}` })
    expectStatus(p2, 201)
    archivedProjectId = (p2.json() as { id: string }).id
    const p3 = await api('POST', '/v1/projects', tokenA, { name: `计数项目-${stamp}` })
    expectStatus(p3, 201)
    fillProjectId = (p3.json() as { id: string }).id
    const pa = await api('POST', '/v1/projects', tokenA, { name: `归档前-${stamp}` })
    expectStatus(pa, 201)
    const paId = (pa.json() as { id: string }).id
    const pOther = await api('POST', '/v1/projects', tokenB, { name: `他人项目-${stamp}` })
    expectStatus(pOther, 201)
    otherProjectId = (pOther.json() as { id: string }).id

    const conv = await adminPool.query<{ id: string }>(
      `INSERT INTO conversations (user_id, title) VALUES ($1, '关联对话') RETURNING id`,
      [userAId],
    )
    conversationId = conv.rows[0]!.id

    const archive = await api('POST', `/v1/projects/${paId}/archive`, tokenA)
    expectStatus(archive, 200)
    archivedProjectId = paId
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

  it('validates create/update inputs, ownership, idempotency and audit metadata', async () => {
    const invalidCases: Array<Record<string, unknown>> = [
      { title: '   ' },
      { title: '控制\u0007字符' },
      { title: '甲'.repeat(81) },
      { title: '合法', due_date: '2027-02-30' },
      { title: '合法', project_id: otherProjectId },
      { title: '合法', linked_conversation_id: '00000000-0000-7000-8000-000000000099' },
      { title: '合法', subtasks: Array.from({ length: 21 }, () => ({ title: '子', done: false })) },
      { title: '合法', extra: true },
    ]
    for (const payload of invalidCases) {
      const res = await createTodo(tokenA, payload)
      expectStatus(res, 400)
      expect(errorOf(res).code).toBe('VALIDATION_ERROR')
    }
    const archived = await createTodo(tokenA, {
      title: '归档项目待办',
      project_id: archivedProjectId,
    })
    expectStatus(archived, 409)
    expect(errorOf(archived).code).toBe('PROJECT_ARCHIVED')

    const createPayload = {
      title: '  撰写周报  ',
      notes: '  第一段\r\n第二段  ',
      project_id: projectId,
      priority: 'high',
      due_date: today,
      repeat: 'weekly',
      linked_conversation_id: conversationId,
      subtasks: [
        { title: ' 收集数据 ', done: true },
        { title: '输出结论', done: false },
      ],
    }
    const created = await createTodo(tokenA, createPayload, 'create-weekly-1')
    expectStatus(created, 201)
    const todo = created.json() as TodoView
    expect(todo).toMatchObject({
      title: '撰写周报',
      notes: '第一段\n第二段',
      project_id: projectId,
      priority: 'high',
      due_date: today,
      repeat: 'weekly',
      status: 'todo',
      completed_at: null,
      repeat_of: null,
      linked_conversation_id: conversationId,
      version: 1,
      subtasks: [
        { title: '收集数据', done: true },
        { title: '输出结论', done: false },
      ],
    })

    const replay = await createTodo(tokenA, createPayload, 'create-weekly-1')
    expectStatus(replay, 201)
    expect((replay.json() as TodoView).id).toBe(todo.id)
    const reuse = await createTodo(
      tokenA,
      { ...createPayload, title: '不同标题' },
      'create-weekly-1',
    )
    expectStatus(reuse, 409)
    expect(errorOf(reuse).code).toBe('CONFLICT')
    const badKey = await createTodo(tokenA, { title: '幂等键错误' }, 'x'.repeat(121))
    expectStatus(badKey, 400)

    const otherGet = await api('GET', `/v1/todos/${todo.id}`, tokenB)
    expectStatus(otherGet, 404)
    const otherPatch = await api('PATCH', `/v1/todos/${todo.id}`, tokenB, { title: '越权' })
    expectStatus(otherPatch, 404)
    const otherDelete = await api('DELETE', `/v1/todos/${todo.id}`, tokenB)
    expectStatus(otherDelete, 404)
    const otherComplete = await api('POST', `/v1/todos/${todo.id}/complete`, tokenB)
    expectStatus(otherComplete, 404)
    const otherReopen = await api('POST', `/v1/todos/${todo.id}/reopen`, tokenB)
    expectStatus(otherReopen, 404)
    expect(await listTodos(tokenB)).toEqual([])

    const emptyPatch = await api('PATCH', `/v1/todos/${todo.id}`, tokenA, {})
    expectStatus(emptyPatch, 400)
    const unknownPatch = await api('PATCH', `/v1/todos/${todo.id}`, tokenA, { reminder: '09:00' })
    expectStatus(unknownPatch, 400)
    const mismatch = await api(
      'PATCH',
      `/v1/todos/${todo.id}`,
      tokenA,
      { title: '冲突更新', version: 1 },
      { 'if-match': '2' },
    )
    expectStatus(mismatch, 400)
    const stale = await api(
      'PATCH',
      `/v1/todos/${todo.id}`,
      tokenA,
      { title: '过期更新' },
      { 'if-match': '2' },
    )
    expectStatus(stale, 409)
    const staleDetails = errorOf(stale).details as { current?: TodoView }
    expect(staleDetails.current?.version).toBe(1)

    const updated = await api(
      'PATCH',
      `/v1/todos/${todo.id}`,
      tokenA,
      {
        title: '  周报更新  ',
        notes: null,
        project_id: null,
        linked_conversation_id: null,
        priority: 'low',
        due_date: null,
        repeat: 'none',
        status: 'doing',
        subtasks: [{ title: '只保留一条', done: false }],
        version: 1,
      },
      { 'if-match': 'W/"1"' },
    )
    expectStatus(updated, 200)
    const updatedTodo = updated.json() as TodoView
    expect(updatedTodo).toMatchObject({
      id: todo.id,
      title: '周报更新',
      notes: null,
      project_id: null,
      linked_conversation_id: null,
      priority: 'low',
      due_date: null,
      repeat: 'none',
      status: 'doing',
      version: 2,
    })
    expect(updatedTodo.subtasks).toHaveLength(1)

    const archivedMove = await api('PATCH', `/v1/todos/${todo.id}`, tokenA, {
      project_id: archivedProjectId,
    })
    expectStatus(archivedMove, 409)
    expect(errorOf(archivedMove).code).toBe('PROJECT_ARCHIVED')

    const creates = await auditRows('todo.create')
    const firstCreateAudit = creates.find(
      (row) => (row.metadata as { todo_id?: string } | null)?.todo_id === todo.id,
    )
    expect(firstCreateAudit?.category).toBe('任务')
    expect(JSON.stringify(firstCreateAudit?.metadata)).not.toContain('第一段')
    expect((await auditRows('todo.update')).some((row) => row.category === '任务')).toBe(true)

    const deleted = await api('DELETE', `/v1/todos/${todo.id}`, tokenA)
    expectStatus(deleted, 204)
    const gone = await api('GET', `/v1/todos/${todo.id}`, tokenA)
    expectStatus(gone, 404)
    expect((await auditRows('todo.delete')).length).toBe(1)
  })

  it('filters, searches, sorts and aggregates project counters while preserving isolation', async () => {
    const p1 = await createTodo(tokenA, {
      title: `逾期整理-${stamp}`,
      notes: '包含备注关键字 zebra',
      due_date: addDays(today, -1),
      priority: 'medium',
    })
    expectStatus(p1, 201)
    const todoOverdue = p1.json() as TodoView

    const p1b = await createTodo(tokenA, {
      title: `逾期未处理-${stamp}`,
      due_date: addDays(today, -2),
      priority: 'low',
    })
    expectStatus(p1b, 201)
    const todoOpenOverdue = p1b.json() as TodoView

    const p2 = await createTodo(tokenA, {
      title: `今日跟进-${stamp}`,
      project_id: fillProjectId,
      due_date: today,
      priority: 'high',
      subtasks: [{ title: '专属子任务 unique-sub', done: false }],
    })
    expectStatus(p2, 201)
    const todoToday = p2.json() as TodoView

    const p3 = await createTodo(tokenA, {
      title: `三日后交付-${stamp}`,
      project_id: fillProjectId,
      due_date: addDays(today, 3),
      priority: 'low',
    })
    expectStatus(p3, 201)
    const todoSoon = p3.json() as TodoView

    const p4 = await createTodo(tokenA, {
      title: `七日后任务-${stamp}`,
      due_date: addDays(today, 7),
      priority: 'medium',
    })
    expectStatus(p4, 201)
    const todoLater = p4.json() as TodoView

    const p5 = await createTodo(tokenA, {
      title: `进行中任务-${stamp}`,
      project_id: fillProjectId,
      priority: 'high',
      status: 'doing',
      subtasks: [{ title: '查找用关键词', done: false }],
    })
    expectStatus(p5, 201)
    const todoDoing = p5.json() as TodoView

    const completing = await api(
      'POST',
      `/v1/todos/${todoOverdue.id}/complete`,
      tokenA,
      undefined,
      { 'idempotency-key': 'complete-filter-1' },
    )
    expectStatus(completing, 200)
    expect((completing.json() as TodoComplete).next_todo).toBeNull()
    const todoDone = (await api('GET', `/v1/todos/${todoOverdue.id}`, tokenA)).json() as TodoView

    const all = await listTodos(tokenA)
    expect(new Set(all.map((item) => item.id))).toEqual(
      new Set([
        todoOverdue.id,
        todoOpenOverdue.id,
        todoToday.id,
        todoSoon.id,
        todoLater.id,
        todoDoing.id,
      ]),
    )
    const todayItems = await listTodos(tokenA, '?scope=today')
    expect(new Set(todayItems.map((item) => item.id))).toEqual(
      new Set([todoOpenOverdue.id, todoToday.id]),
    )
    const sevenDayItems = await listTodos(tokenA, '?scope=7d')
    expect(new Set(sevenDayItems.map((item) => item.id))).toEqual(
      new Set([todoToday.id, todoSoon.id]),
    )
    const overdueItems = await listTodos(tokenA, '?scope=overdue')
    expect(overdueItems.map((item) => item.id)).toEqual([todoOpenOverdue.id])
    const doneItems = await listTodos(tokenA, '?scope=done')
    expect(doneItems.map((item) => item.id)).toEqual([todoDone.id])

    const projectItems = await listTodos(tokenA, `?project_id=${fillProjectId}`)
    expect(new Set(projectItems.map((item) => item.id))).toEqual(
      new Set([todoToday.id, todoSoon.id, todoDoing.id]),
    )
    expect((await listTodos(tokenA, '?q=zebra')).map((item) => item.id)).toEqual([todoOverdue.id])
    expect((await listTodos(tokenA, '?q=unique-sub')).map((item) => item.id)).toEqual([
      todoToday.id,
    ])
    expect((await listTodos(tokenA, `?q=${encodeURIComponent('计数项目')}`)).length).toBe(3)
    const escaped = await listTodos(tokenA, '?q=%25')
    expect(escaped).toEqual([])
    const highFirst = await listTodos(tokenA, '?sort=priority:desc')
    expect(highFirst[0]!.priority).toBe('high')
    expect(highFirst.at(-1)!.priority).toBe('low')
    const smart = await listTodos(tokenA, '?sort=smart')
    expect(smart[0]!.id).toBe(todoDoing.id)
    expect(smart.at(-1)!.id).toBe(todoOverdue.id)

    const invalidScope = await api('GET', '/v1/todos?scope=bad', tokenA)
    expectStatus(invalidScope, 400)
    const invalidProject = await api('GET', '/v1/todos?project_id=bad', tokenA)
    expectStatus(invalidProject, 400)
    const invalidSort = await api('GET', '/v1/todos?sort=bad', tokenA)
    expectStatus(invalidSort, 400)

    const project = await api('GET', `/v1/projects/${fillProjectId}`, tokenA)
    expectStatus(project, 200)
    expect((project.json() as { counts: Record<string, number> }).counts).toMatchObject({
      total_todos: 3,
      todo: 2,
      doing: 1,
      done: 0,
    })
    const allProjects = await api('GET', '/v1/projects', tokenA)
    expectStatus(allProjects, 200)
    const listed = (
      allProjects.json() as { items: Array<{ id: string; counts: Record<string, number> }> }
    ).items.find((item) => item.id === fillProjectId)
    expect(listed?.counts.total_todos).toBe(3)

    expect((await api('GET', `/v1/todos/${todoToday.id}`, tokenB)).statusCode).toBe(404)
    expect((await listTodos(tokenB)).every((item) => item.id !== todoToday.id)).toBe(true)
    expect(userBId).not.toBe(userAId)

    // Archive keeps existing rows readable but rejects creating new project todos.
    const archive = await api('POST', `/v1/projects/${projectId}/archive`, tokenA)
    expectStatus(archive, 200)
    const blocked = await createTodo(tokenA, { title: '归档后禁止', project_id: projectId })
    expectStatus(blocked, 409)
    expect(errorOf(blocked).code).toBe('PROJECT_ARCHIVED')

    const restore = await api('POST', `/v1/projects/${projectId}/restore`, tokenA)
    expectStatus(restore, 200)
    const afterRestore = await createTodo(tokenA, {
      title: `恢复后任务-${stamp}`,
      project_id: projectId,
    })
    expectStatus(afterRestore, 201)
    const restoredTodo = afterRestore.json() as TodoView
    const removeProject = await api('DELETE', `/v1/projects/${projectId}`, tokenA)
    expectStatus(removeProject, 204)
    const unbound = (await api('GET', `/v1/todos/${restoredTodo.id}`, tokenA)).json() as TodoView
    expect(unbound.project_id).toBeNull()
    const deleteAudit = await auditRows('project.delete')
    const lastDelete = deleteAudit.at(-1)
    expect(lastDelete?.metadata).toMatchObject({ project_id: projectId, unbound_todo_count: 1 })
  })

  it('completes recurring todos idempotently and clamps month-end dates', async () => {
    const monthlyRes = await createTodo(tokenA, {
      title: `月度对账-${stamp}`,
      notes: '复制备注',
      project_id: fillProjectId,
      priority: 'high',
      due_date: '2027-01-31',
      repeat: 'monthly',
      subtasks: [
        { title: '核对账单', done: true },
        { title: '发送确认', done: false },
      ],
    })
    expectStatus(monthlyRes, 201)
    const monthly = monthlyRes.json() as TodoView

    const first = await api('POST', `/v1/todos/${monthly.id}/complete`, tokenA, undefined, {
      'idempotency-key': 'complete-monthly-1',
    })
    expectStatus(first, 200)
    const firstBody = first.json() as TodoComplete
    expect(firstBody.todo.status).toBe('done')
    expect(firstBody.todo.completed_at).toBeTruthy()
    expect(firstBody.next_todo_created).toBe(true)
    expect(firstBody.next_todo).toMatchObject({
      title: monthly.title,
      notes: '复制备注',
      project_id: fillProjectId,
      priority: 'high',
      due_date: '2027-02-28',
      repeat: 'monthly',
      status: 'todo',
      repeat_of: monthly.id,
      linked_conversation_id: null,
      completed_at: null,
      version: 1,
    })
    expect(firstBody.next_todo?.subtasks.map((s) => ({ title: s.title, done: s.done }))).toEqual([
      { title: '核对账单', done: false },
      { title: '发送确认', done: false },
    ])
    const firstNextId = firstBody.next_todo!.id

    const replay = await api('POST', `/v1/todos/${monthly.id}/complete`, tokenA, undefined, {
      'idempotency-key': 'complete-monthly-1',
    })
    expectStatus(replay, 200)
    expect(replay.json()).toEqual(firstBody)

    const repeatNoKey = await api('POST', `/v1/todos/${monthly.id}/complete`, tokenA)
    expectStatus(repeatNoKey, 200)
    const repeatBody = repeatNoKey.json() as TodoComplete
    expect(repeatBody.next_todo?.id).toBe(firstNextId)
    expect(repeatBody.next_todo_created).toBe(false)
    const generatedCount = await adminPool.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM todos WHERE repeat_of = $1`,
      [monthly.id],
    )
    expect(generatedCount.rows[0]?.total).toBe(1)

    const reopen = await api('POST', `/v1/todos/${monthly.id}/reopen`, tokenA)
    expectStatus(reopen, 200)
    expect(reopen.json()).toMatchObject({ status: 'todo', completed_at: null, version: 3 })
    const nextStillThere = await api('GET', `/v1/todos/${firstNextId}`, tokenA)
    expectStatus(nextStillThere, 200)
    const completedAgain = await api('POST', `/v1/todos/${monthly.id}/complete`, tokenA)
    expectStatus(completedAgain, 200)
    const againBody = completedAgain.json() as TodoComplete
    expect(againBody.next_todo?.id).toBe(firstNextId)
    expect(againBody.next_todo_created).toBe(false)
    const generatedAfterReopen = await adminPool.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM todos WHERE repeat_of = $1`,
      [monthly.id],
    )
    expect(generatedAfterReopen.rows[0]?.total).toBe(1)

    const nextComplete = await api('POST', `/v1/todos/${firstNextId}/complete`, tokenA)
    expectStatus(nextComplete, 200)
    const nextBody = nextComplete.json() as TodoComplete
    expect(nextBody.next_todo?.due_date).toBe('2027-03-28')
    expect(nextBody.next_todo?.repeat_of).toBe(firstNextId)

    const leapCase = await createTodo(tokenA, {
      title: `闰年账单-${stamp}`,
      due_date: '2028-01-31',
      repeat: 'monthly',
    })
    expectStatus(leapCase, 201)
    const leapComplete = await api(
      'POST',
      `/v1/todos/${(leapCase.json() as TodoView).id}/complete`,
      tokenA,
    )
    expectStatus(leapComplete, 200)
    expect((leapComplete.json() as TodoComplete).next_todo?.due_date).toBe('2028-02-29')

    const daily = await createTodo(tokenA, {
      title: `每日复盘-${stamp}`,
      due_date: '2027-12-31',
      repeat: 'daily',
    })
    expectStatus(daily, 201)
    const dailyComplete = await api(
      'POST',
      `/v1/todos/${(daily.json() as TodoView).id}/complete`,
      tokenA,
    )
    expectStatus(dailyComplete, 200)
    expect((dailyComplete.json() as TodoComplete).next_todo?.due_date).toBe('2028-01-01')

    const weekly = await createTodo(tokenA, {
      title: `每周同步-${stamp}`,
      due_date: '2027-12-28',
      repeat: 'weekly',
    })
    expectStatus(weekly, 201)
    const weeklyComplete = await api(
      'POST',
      `/v1/todos/${(weekly.json() as TodoView).id}/complete`,
      tokenA,
    )
    expectStatus(weeklyComplete, 200)
    expect((weeklyComplete.json() as TodoComplete).next_todo?.due_date).toBe('2028-01-04')

    const concurrentRes = await createTodo(tokenA, {
      title: `并发完成-${stamp}`,
      due_date: '2027-05-31',
      repeat: 'monthly',
    })
    expectStatus(concurrentRes, 201)
    const concurrentTodo = concurrentRes.json() as TodoView
    const concurrentCompletes = await Promise.all(
      [1, 2, 3, 4].map((attempt) =>
        api('POST', `/v1/todos/${concurrentTodo.id}/complete`, tokenA, undefined, {
          'idempotency-key': `complete-concurrent-${stamp}-${attempt}`,
        }),
      ),
    )
    for (const res of concurrentCompletes) expectStatus(res, 200)
    const concurrentBodies = concurrentCompletes.map((res) => res.json() as TodoComplete)
    expect(new Set(concurrentBodies.map((body) => body.next_todo?.id)).size).toBe(1)
    expect(concurrentBodies.filter((body) => body.next_todo_created)).toHaveLength(1)
    expect(concurrentBodies[0]?.next_todo).toMatchObject({
      due_date: '2027-06-30',
      repeat_of: concurrentTodo.id,
      status: 'todo',
    })
    const concurrentGenerated = await adminPool.query<{ total: number; next_id: string | null }>(
      `SELECT count(*)::int AS total, min(id::text) AS next_id FROM todos WHERE repeat_of = $1`,
      [concurrentTodo.id],
    )
    expect(concurrentGenerated.rows[0]).toEqual({
      total: 1,
      next_id: concurrentBodies[0]?.next_todo?.id ?? null,
    })

    const repeatWithoutDue = await createTodo(tokenA, {
      title: `未设截止-${stamp}`,
      repeat: 'daily',
    })
    expectStatus(repeatWithoutDue, 201)
    const noDueComplete = await api(
      'POST',
      `/v1/todos/${(repeatWithoutDue.json() as TodoView).id}/complete`,
      tokenA,
    )
    expectStatus(noDueComplete, 200)
    expect((noDueComplete.json() as TodoComplete).next_todo).toBeNull()

    const patchDone = await createTodo(tokenA, {
      title: `编辑完成触发-${stamp}`,
      due_date: '2027-04-30',
      repeat: 'monthly',
    })
    expectStatus(patchDone, 201)
    const patchDoneView = patchDone.json() as TodoView
    const patchResult = await api('PATCH', `/v1/todos/${patchDoneView.id}`, tokenA, {
      status: 'done',
      title: `编辑完成触发-改名-${stamp}`,
      version: patchDoneView.version,
    })
    expectStatus(patchResult, 200)
    expect((patchResult.json() as TodoView).status).toBe('done')
    const children = await listTodos(
      tokenA,
      `?q=${encodeURIComponent(`编辑完成触发-改名-${stamp}`)}`,
    )
    expect(children.length).toBe(2)
    const spawned = children.find((item) => item.repeat_of === patchDoneView.id)
    expect(spawned?.due_date).toBe('2027-05-30')
    expect(spawned?.status).toBe('todo')

    // Reopening never removes the generated instance; deleting the source only clears repeat_of.
    const childId = firstNextId
    const sourceDelete = await api('DELETE', `/v1/todos/${monthly.id}`, tokenA)
    expectStatus(sourceDelete, 204)
    const orphan = (await api('GET', `/v1/todos/${childId}`, tokenA)).json() as TodoView
    expect(orphan.repeat_of).toBeNull()
  })
})
