import { createHash } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { AuditService } from '../audit/audit.service.js'
import { AppError } from '../errors.js'
import { projectArchivedError } from '../projects/projects_validation.js'
import {
  isUuid,
  nextRepeatDueDate,
  parseTodoIdempotencyKey,
  parseTodoListQuery,
  shanghaiTodayKey,
  todoCreateSchema,
  todoUpdateSchema,
  todoValidationError,
  zodErrorForTodos,
  type TodoPriority,
  type TodoRepeat,
  type TodoSort,
  type TodoStatus,
} from './todos_validation.js'

export interface TodoRequestContext {
  requestId: string
  ip?: string
  userAgent?: string
}

export interface TodoSubtaskView {
  id: string
  title: string
  done: boolean
}

export interface TodoView {
  id: string
  title: string
  notes: string | null
  project_id: string | null
  priority: TodoPriority
  due_date: string | null
  repeat: TodoRepeat
  status: TodoStatus
  completed_at: string | null
  repeat_of: string | null
  linked_conversation_id: string | null
  subtasks: TodoSubtaskView[]
  version: number
  created_at: string
  updated_at: string
}

export interface TodoCompleteResult {
  todo: TodoView
  next_todo: TodoView | null
  next_todo_created: boolean
}

interface TodoRow {
  id: string
  user_id: string
  project_id: string | null
  title: string
  notes: string | null
  status: string
  priority: string
  due_date: Date | string | null
  repeat: string
  repeat_of: string | null
  linked_conversation_id: string | null
  completed_at: Date | string | null
  version: number
  created_at: Date | string
  updated_at: Date | string
}

interface SubtaskRow {
  todo_id: string
  id: string
  title: string
  done: boolean
}

interface SourceTodoRow {
  id: string
  user_id: string
  title: string
  notes: string | null
  project_id: string | null
  priority: string
  due_date: Date | string | null
  repeat: string
}

const TODO_COLUMNS = `t.id, t.user_id, t.project_id, t.title, t.notes, t.status::text AS status,
  t.priority::text AS priority, t.due_date, t.repeat::text AS repeat, t.repeat_of,
  t.linked_conversation_id, t.completed_at, t.version, t.created_at, t.updated_at`

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function dateKey(value: Date | string | null): string | null {
  if (value === null) return null
  if (typeof value === 'string') return value.slice(0, 10)
  const year = value.getFullYear()
  const month = String(value.getMonth() + 1).padStart(2, '0')
  const day = String(value.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
  return `{${entries.join(',')}}`
}

function hashRequest(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex')
}

function mapTodo(row: TodoRow, subtasks: TodoSubtaskView[]): TodoView {
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    project_id: row.project_id,
    priority: row.priority as TodoPriority,
    due_date: dateKey(row.due_date),
    repeat: row.repeat as TodoRepeat,
    status: row.status as TodoStatus,
    completed_at: row.completed_at ? iso(row.completed_at) : null,
    repeat_of: row.repeat_of,
    linked_conversation_id: row.linked_conversation_id,
    subtasks,
    version: row.version,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  }
}

function todoNotFoundError(): AppError {
  return new AppError(404, 'NOT_FOUND', '待办任务不存在或无权访问')
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`)
}

const PRIORITY_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 }
const STATUS_ORDER: Record<string, number> = { doing: 0, todo: 1, done: 2 }

function compareNullableDate(
  a: string | null,
  b: string | null,
  direction: 'asc' | 'desc',
): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return direction === 'asc' ? a.localeCompare(b) : b.localeCompare(a)
}

function compareTodo(a: TodoView, b: TodoView, sort: TodoSort): number {
  if (sort === 'smart') {
    const statusDiff = (STATUS_ORDER[a.status] ?? 1) - (STATUS_ORDER[b.status] ?? 1)
    if (statusDiff !== 0) return statusDiff
    if (a.status === 'done') {
      const aTime = a.completed_at ? Date.parse(a.completed_at) : 0
      const bTime = b.completed_at ? Date.parse(b.completed_at) : 0
      if (aTime !== bTime) return bTime - aTime
      return Date.parse(b.updated_at) - Date.parse(a.updated_at)
    }
    const dueDiff = compareNullableDate(a.due_date, b.due_date, 'asc')
    if (dueDiff !== 0) return dueDiff
    const priorityDiff = (PRIORITY_ORDER[a.priority] ?? 1) - (PRIORITY_ORDER[b.priority] ?? 1)
    if (priorityDiff !== 0) return priorityDiff
    return Date.parse(b.updated_at) - Date.parse(a.updated_at)
  }
  if (sort === 'due_date:asc' || sort === 'due_date:desc') {
    const diff = compareNullableDate(a.due_date, b.due_date, sort.endsWith('asc') ? 'asc' : 'desc')
    if (diff !== 0) return diff
    return Date.parse(b.updated_at) - Date.parse(a.updated_at)
  }
  if (sort === 'priority:desc' || sort === 'priority:asc') {
    const diff = (PRIORITY_ORDER[a.priority] ?? 1) - (PRIORITY_ORDER[b.priority] ?? 1)
    if (diff !== 0) return sort === 'priority:desc' ? diff : -diff
    return compareNullableDate(a.due_date, b.due_date, 'asc')
  }
  const field = sort.startsWith('created_at') ? 'created_at' : 'updated_at'
  const aTime = Date.parse(a[field])
  const bTime = Date.parse(b[field])
  return sort.endsWith('asc') ? aTime - bTime : bTime - aTime
}

export class TodosService {
  constructor(
    private readonly pool: Pool,
    private readonly audit: AuditService,
  ) {}

  private async withUserContext<T>(
    userId: string,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId])
      const result = await fn(client)
      await client.query('COMMIT')
      return result
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw err
    } finally {
      client.release()
    }
  }

  private async loadSubtasks(
    client: PoolClient,
    userId: string,
    todoIds: string[],
  ): Promise<Map<string, TodoSubtaskView[]>> {
    const map = new Map<string, TodoSubtaskView[]>()
    if (todoIds.length === 0) return map
    const res = await client.query<SubtaskRow>(
      `SELECT s.todo_id, s.id, s.title, s.done
       FROM todo_subtasks s
       JOIN todos t ON t.id = s.todo_id AND t.user_id = $1
       WHERE s.todo_id = ANY($2::uuid[])
       ORDER BY s.todo_id ASC, s.position ASC, s.id ASC`,
      [userId, todoIds],
    )
    for (const row of res.rows) {
      const list = map.get(row.todo_id) ?? []
      list.push({ id: row.id, title: row.title, done: row.done })
      map.set(row.todo_id, list)
    }
    return map
  }

  private async loadTodoRow(
    client: PoolClient,
    userId: string,
    todoId: string,
    forUpdate = false,
  ): Promise<TodoRow | null> {
    const res = await client.query<TodoRow>(
      `SELECT ${TODO_COLUMNS} FROM todos t
       WHERE t.id = $1 AND t.user_id = $2
       ${forUpdate ? 'FOR UPDATE OF t' : ''}`,
      [todoId, userId],
    )
    return res.rows[0] ?? null
  }

  private async loadTodo(
    client: PoolClient,
    userId: string,
    todoId: string,
  ): Promise<TodoView | null> {
    const row = await this.loadTodoRow(client, userId, todoId)
    if (!row) return null
    const subtasks = await this.loadSubtasks(client, userId, [todoId])
    return mapTodo(row, subtasks.get(todoId) ?? [])
  }

  private async loadTodos(
    client: PoolClient,
    userId: string,
    rows: TodoRow[],
  ): Promise<TodoView[]> {
    if (rows.length === 0) return []
    const subtasks = await this.loadSubtasks(
      client,
      userId,
      rows.map((row) => row.id),
    )
    return rows.map((row) => mapTodo(row, subtasks.get(row.id) ?? []))
  }

  private async assertProjectUsable(
    client: PoolClient,
    userId: string,
    projectId: string | null | undefined,
  ): Promise<void> {
    if (!projectId) return
    const res = await client.query<{ status: string }>(
      `SELECT status::text AS status FROM projects WHERE id = $1 AND user_id = $2`,
      [projectId, userId],
    )
    const project = res.rows[0]
    if (!project) {
      throw todoValidationError('project_id', 'not_found', '项目不存在或无权访问')
    }
    if (project.status === 'archived') throw projectArchivedError()
  }

  private async assertConversationOwned(
    client: PoolClient,
    userId: string,
    conversationId: string | null | undefined,
  ): Promise<void> {
    if (!conversationId) return
    const res = await client.query<{ id: string }>(
      `SELECT id FROM conversations WHERE id = $1 AND user_id = $2`,
      [conversationId, userId],
    )
    if (res.rowCount === 0) {
      throw todoValidationError('linked_conversation_id', 'not_found', '关联对话不存在或无权访问')
    }
  }

  private async replaceSubtasks(
    client: PoolClient,
    todoId: string,
    subtasks: Array<{ title: string; done: boolean }> | undefined,
  ): Promise<void> {
    if (subtasks === undefined) return
    await client.query(`DELETE FROM todo_subtasks WHERE todo_id = $1`, [todoId])
    for (const [position, subtask] of subtasks.entries()) {
      await client.query(
        `INSERT INTO todo_subtasks (todo_id, title, done, position) VALUES ($1, $2, $3, $4)`,
        [todoId, subtask.title, subtask.done, position],
      )
    }
  }

  private async spawnNextTodo(
    client: PoolClient,
    userId: string,
    source: SourceTodoRow,
  ): Promise<{ id: string; created: boolean } | null> {
    if (source.repeat === 'none') return null
    const dueDate = dateKey(source.due_date)
    if (!dueDate) return null
    const nextDue = nextRepeatDueDate(dueDate, source.repeat as TodoRepeat)
    if (!nextDue) return null
    if (source.project_id) {
      const project = await client.query<{ status: string }>(
        `SELECT status::text AS status FROM projects WHERE id = $1 AND user_id = $2`,
        [source.project_id, userId],
      )
      if (project.rows[0]?.status === 'archived') return null
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO todos
         (user_id, project_id, title, notes, status, priority, due_date, repeat, repeat_of)
       VALUES ($1, $2, $3, $4, 'todo'::todo_status, $5::todo_priority, $6::date, $7::todo_repeat, $8)
       ON CONFLICT (repeat_of, due_date) WHERE repeat_of IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        userId,
        source.project_id,
        source.title,
        source.notes,
        source.priority,
        nextDue,
        source.repeat,
        source.id,
      ],
    )
    const createdId = inserted.rows[0]?.id
    if (createdId) {
      await client.query(
        `INSERT INTO todo_subtasks (todo_id, title, done, position)
         SELECT $1, title, false, position
         FROM todo_subtasks
         WHERE todo_id = $2
         ORDER BY position ASC`,
        [createdId, source.id],
      )
      return { id: createdId, created: true }
    }
    const existing = await client.query<{ id: string }>(
      `SELECT id FROM todos WHERE user_id = $1 AND repeat_of = $2 AND due_date = $3::date`,
      [userId, source.id, nextDue],
    )
    const existingId = existing.rows[0]?.id
    return existingId ? { id: existingId, created: false } : null
  }

  private async readIdempotent(
    client: PoolClient,
    userId: string,
    scope: string,
    key: string,
    requestHash: string,
  ): Promise<unknown | null> {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `${userId}:${scope}:${key}`,
    ])
    const res = await client.query<{ request_hash: string; response: unknown }>(
      `SELECT request_hash, response FROM request_idempotency
       WHERE user_id = $1 AND scope = $2 AND idempotency_key = $3`,
      [userId, scope, key],
    )
    const row = res.rows[0]
    if (!row) return null
    if (row.request_hash !== requestHash) {
      throw new AppError(409, 'CONFLICT', '幂等键已用于不同请求', [
        { field: 'Idempotency-Key', reason: 'reused' },
      ])
    }
    return row.response
  }

  private async storeIdempotent(
    client: PoolClient,
    userId: string,
    scope: string,
    key: string,
    requestHash: string,
    response: unknown,
  ): Promise<void> {
    await client.query(
      `INSERT INTO request_idempotency (user_id, scope, idempotency_key, request_hash, response)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [userId, scope, key, requestHash, JSON.stringify(response)],
    )
  }

  async listTodos(
    userId: string,
    rawQuery: Record<string, unknown>,
  ): Promise<{
    items: TodoView[]
    next_cursor: null
  }> {
    const query = parseTodoListQuery(rawQuery)
    const items = await this.withUserContext(userId, async (client) => {
      const todayRes = await client.query<{ today: string }>(
        `SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date::text AS today`,
      )
      const today = todayRes.rows[0]?.today ?? shanghaiTodayKey()
      const values: unknown[] = [userId]
      const where: string[] = ['t.user_id = $1']
      if (query.scope === 'today') {
        values.push(today)
        where.push(
          `t.status <> 'done' AND t.due_date IS NOT NULL AND t.due_date <= $${values.length}::date`,
        )
      } else if (query.scope === '7d') {
        values.push(today)
        where.push(
          `t.status <> 'done' AND t.due_date >= $${values.length}::date AND t.due_date < ($${values.length}::date + 7)`,
        )
      } else if (query.scope === 'overdue') {
        values.push(today)
        where.push(
          `t.status <> 'done' AND t.due_date IS NOT NULL AND t.due_date < $${values.length}::date`,
        )
      } else if (query.scope === 'done') {
        where.push(`t.status = 'done'`)
      }
      if (query.project_id) {
        values.push(query.project_id)
        where.push(`t.project_id = $${values.length}::uuid`)
      }
      if (query.q) {
        values.push(`%${escapeLike(query.q)}%`)
        const placeholder = `$${values.length}`
        where.push(
          `(t.title ILIKE ${placeholder} ESCAPE '\\' OR COALESCE(t.notes, '') ILIKE ${placeholder} ESCAPE '\\'
            OR COALESCE(p.name, '') ILIKE ${placeholder} ESCAPE '\\'
            OR EXISTS (SELECT 1 FROM todo_subtasks s WHERE s.todo_id = t.id AND s.title ILIKE ${placeholder} ESCAPE '\\'))`,
        )
      }
      const res = await client.query<TodoRow>(
        `SELECT ${TODO_COLUMNS}
         FROM todos t
         LEFT JOIN projects p ON p.id = t.project_id AND p.user_id = t.user_id
         WHERE ${where.join(' AND ')}`,
        values,
      )
      const mapped = await this.loadTodos(client, userId, res.rows)
      mapped.sort((a, b) => compareTodo(a, b, query.sort))
      return mapped
    })
    return { items, next_cursor: null }
  }

  async getTodo(userId: string, todoId: string): Promise<TodoView> {
    if (!isUuid(todoId)) throw todoNotFoundError()
    const todo = await this.withUserContext(userId, async (client) => {
      return this.loadTodo(client, userId, todoId)
    })
    if (!todo) throw todoNotFoundError()
    return todo
  }

  async createTodo(
    userId: string,
    rawBody: unknown,
    rawIdempotencyKey: string | undefined,
    context: TodoRequestContext,
  ): Promise<TodoView> {
    const parsed = todoCreateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodErrorForTodos(parsed.error)
    const input = parsed.data
    const idempotencyKey = parseTodoIdempotencyKey(rawIdempotencyKey)
    const requestHash = hashRequest({
      title: input.title,
      notes: input.notes ?? null,
      project_id: input.project_id ?? null,
      status: input.status ?? 'todo',
      priority: input.priority ?? 'medium',
      due_date: input.due_date ?? null,
      repeat: input.repeat ?? 'none',
      linked_conversation_id: input.linked_conversation_id ?? null,
      subtasks: input.subtasks ?? [],
    })

    let replay = false
    let spawnedDue: string | null = null
    const outcome = await this.withUserContext(userId, async (client) => {
      if (idempotencyKey) {
        const cached = await this.readIdempotent(
          client,
          userId,
          'todos:create',
          idempotencyKey,
          requestHash,
        )
        if (cached) {
          replay = true
          return cached as TodoView
        }
      }
      await this.assertProjectUsable(client, userId, input.project_id)
      await this.assertConversationOwned(client, userId, input.linked_conversation_id)
      const status = input.status ?? 'todo'
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO todos
           (user_id, project_id, title, notes, status, priority, due_date, repeat,
            linked_conversation_id, completed_at)
         VALUES ($1, $2, $3, $4, $5::todo_status, $6::todo_priority, $7::date, $8::todo_repeat,
                 $9, CASE WHEN $5 = 'done' THEN now() ELSE NULL END)
         RETURNING id`,
        [
          userId,
          input.project_id ?? null,
          input.title,
          input.notes ?? null,
          status,
          input.priority ?? 'medium',
          input.due_date ?? null,
          input.repeat ?? 'none',
          input.linked_conversation_id ?? null,
        ],
      )
      const todoId = inserted.rows[0]!.id
      await this.replaceSubtasks(client, todoId, input.subtasks)
      if (status === 'done') {
        const source = await this.loadTodoRow(client, userId, todoId)
        if (source) {
          const next = await this.spawnNextTodo(client, userId, source)
          if (next?.created) {
            const nextView = await this.loadTodo(client, userId, next.id)
            spawnedDue = nextView?.due_date ?? null
          }
        }
      }
      const todo = await this.loadTodo(client, userId, todoId)
      if (!todo) throw todoNotFoundError()
      if (idempotencyKey) {
        await this.storeIdempotent(
          client,
          userId,
          'todos:create',
          idempotencyKey,
          requestHash,
          todo,
        )
      }
      return todo
    })

    if (!replay) {
      await this.audit.log({
        userId,
        category: '任务',
        action: 'todo.create',
        result: 'success',
        requestId: context.requestId,
        target: outcome.title,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: {
          todo_id: outcome.id,
          status: outcome.status,
          priority: outcome.priority,
          due_date: outcome.due_date,
          repeat: outcome.repeat,
          project_id: outcome.project_id,
          ...(spawnedDue ? { next_due_date: spawnedDue } : {}),
        },
      })
    }
    return outcome
  }

  async updateTodo(
    userId: string,
    todoId: string,
    rawBody: unknown,
    ifMatch: string | undefined,
    context: TodoRequestContext,
  ): Promise<TodoView> {
    if (!isUuid(todoId)) throw todoNotFoundError()
    const parsed = todoUpdateSchema.safeParse(rawBody)
    if (!parsed.success) throw zodErrorForTodos(parsed.error)
    const { version: bodyVersion, ...input } = parsed.data
    const changedFields = Object.keys(input).filter(
      (key) => input[key as keyof typeof input] !== undefined,
    )
    if (changedFields.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', '至少提供一个可更新字段', [
        { field: 'body', reason: 'empty' },
      ])
    }
    const headerVersion = parseTodoVersionHeader(ifMatch)
    if (bodyVersion !== undefined && headerVersion !== null && bodyVersion !== headerVersion) {
      throw todoValidationError('version', 'mismatch', '版本参数不一致')
    }
    const expectedVersion = headerVersion ?? bodyVersion ?? null

    let spawnedDue: string | null = null
    const outcome = await this.withUserContext(userId, async (client) => {
      const current = await this.loadTodoRow(client, userId, todoId, true)
      if (!current) throw todoNotFoundError()
      if (expectedVersion !== null && current.version !== expectedVersion) {
        const currentView = await this.loadTodo(client, userId, todoId)
        throw new AppError(409, 'CONFLICT', '待办任务已被更新，请刷新后重试', {
          current: currentView,
        })
      }
      if (input.project_id !== undefined && input.project_id !== current.project_id) {
        await this.assertProjectUsable(client, userId, input.project_id)
      }
      if (
        input.linked_conversation_id !== undefined &&
        input.linked_conversation_id !== current.linked_conversation_id
      ) {
        await this.assertConversationOwned(client, userId, input.linked_conversation_id)
      }
      const oldStatus = current.status
      const nextStatus = input.status ?? oldStatus
      const values: unknown[] = [userId, todoId]
      const sets: string[] = []
      const pushSet = (column: string, value: unknown, cast = ''): void => {
        values.push(value)
        sets.push(`${column} = $${values.length}${cast}`)
      }
      if (input.title !== undefined) pushSet('title', input.title)
      if (input.notes !== undefined) pushSet('notes', input.notes)
      if (input.project_id !== undefined) pushSet('project_id', input.project_id)
      if (input.priority !== undefined) pushSet('priority', input.priority, '::todo_priority')
      if (input.due_date !== undefined) pushSet('due_date', input.due_date, '::date')
      if (input.repeat !== undefined) pushSet('repeat', input.repeat, '::todo_repeat')
      if (input.linked_conversation_id !== undefined) {
        pushSet('linked_conversation_id', input.linked_conversation_id)
      }
      if (input.status !== undefined) pushSet('status', input.status, '::todo_status')
      if (oldStatus !== 'done' && nextStatus === 'done') {
        sets.push('completed_at = now()')
      } else if (oldStatus === 'done' && nextStatus !== 'done') {
        sets.push('completed_at = NULL')
      }
      sets.push('version = version + 1', 'updated_at = now()')
      await client.query(
        `UPDATE todos SET ${sets.join(', ')} WHERE user_id = $1 AND id = $2`,
        values,
      )
      if (input.subtasks !== undefined) {
        await this.replaceSubtasks(client, todoId, input.subtasks)
      }
      if (oldStatus !== 'done' && nextStatus === 'done') {
        const source = await this.loadTodoRow(client, userId, todoId)
        if (source) {
          const next = await this.spawnNextTodo(client, userId, source)
          if (next?.created) {
            const nextView = await this.loadTodo(client, userId, next.id)
            spawnedDue = nextView?.due_date ?? null
          }
        }
      }
      const todo = await this.loadTodo(client, userId, todoId)
      if (!todo) throw todoNotFoundError()
      return { todo, oldStatus, nextStatus }
    })

    await this.audit.log({
      userId,
      category: '任务',
      action: 'todo.update',
      result: 'success',
      requestId: context.requestId,
      target: outcome.todo.title,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: {
        todo_id: outcome.todo.id,
        fields: changedFields,
        ...(outcome.oldStatus !== outcome.nextStatus
          ? { from_status: outcome.oldStatus, to_status: outcome.nextStatus }
          : {}),
        ...(spawnedDue ? { next_due_date: spawnedDue } : {}),
      },
    })
    return outcome.todo
  }

  async deleteTodo(userId: string, todoId: string, context: TodoRequestContext): Promise<void> {
    if (!isUuid(todoId)) throw todoNotFoundError()
    const removed = await this.withUserContext(userId, async (client) => {
      const res = await client.query<{ id: string; title: string; status: string }>(
        `DELETE FROM todos WHERE id = $1 AND user_id = $2
         RETURNING id, title, status::text AS status`,
        [todoId, userId],
      )
      const row = res.rows[0]
      if (!row) throw todoNotFoundError()
      return row
    })
    await this.audit.log({
      userId,
      category: '任务',
      action: 'todo.delete',
      result: 'success',
      requestId: context.requestId,
      target: removed.title,
      ip: context.ip,
      userAgent: context.userAgent,
      metadata: { todo_id: removed.id, status: removed.status },
    })
  }

  async completeTodo(
    userId: string,
    todoId: string,
    rawIdempotencyKey: string | undefined,
    context: TodoRequestContext,
  ): Promise<TodoCompleteResult> {
    if (!isUuid(todoId)) throw todoNotFoundError()
    const idempotencyKey = parseTodoIdempotencyKey(rawIdempotencyKey)
    const requestHash = hashRequest({ todo_id: todoId, action: 'complete' })
    let changed = false
    let replay = false
    let createdNext = false
    const result = await this.withUserContext(userId, async (client) => {
      if (idempotencyKey) {
        const cached = await this.readIdempotent(
          client,
          userId,
          'todos:complete',
          idempotencyKey,
          requestHash,
        )
        if (cached) {
          replay = true
          return cached as TodoCompleteResult
        }
      }
      const current = await this.loadTodoRow(client, userId, todoId, true)
      if (!current) throw todoNotFoundError()
      let nextId: string | null = null
      if (current.status !== 'done') {
        changed = true
        await client.query(
          `UPDATE todos
           SET status = 'done'::todo_status, completed_at = now(), version = version + 1,
               updated_at = now()
           WHERE id = $1 AND user_id = $2`,
          [todoId, userId],
        )
        const updated = await this.loadTodoRow(client, userId, todoId)
        if (updated) {
          const next = await this.spawnNextTodo(client, userId, updated)
          if (next) {
            nextId = next.id
            createdNext = next.created
          }
        }
      } else if (current.repeat !== 'none') {
        const dueDate = dateKey(current.due_date)
        const nextDue = dueDate ? nextRepeatDueDate(dueDate, current.repeat as TodoRepeat) : null
        if (nextDue) {
          const existing = await client.query<{ id: string }>(
            `SELECT id FROM todos WHERE user_id = $1 AND repeat_of = $2 AND due_date = $3::date`,
            [userId, todoId, nextDue],
          )
          nextId = existing.rows[0]?.id ?? null
        }
      }
      const todo = await this.loadTodo(client, userId, todoId)
      if (!todo) throw todoNotFoundError()
      const nextTodo = nextId ? await this.loadTodo(client, userId, nextId) : null
      const response: TodoCompleteResult = {
        todo,
        next_todo: nextTodo,
        next_todo_created: createdNext,
      }
      if (idempotencyKey) {
        await this.storeIdempotent(
          client,
          userId,
          'todos:complete',
          idempotencyKey,
          requestHash,
          response,
        )
      }
      return response
    })
    if (changed && !replay) {
      await this.audit.log({
        userId,
        category: '任务',
        action: 'todo.complete',
        result: 'success',
        requestId: context.requestId,
        target: result.todo.title,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: {
          todo_id: result.todo.id,
          ...(result.next_todo
            ? { next_todo_id: result.next_todo.id, next_due_date: result.next_todo.due_date }
            : {}),
        },
      })
    }
    return result
  }

  async reopenTodo(userId: string, todoId: string, context: TodoRequestContext): Promise<TodoView> {
    if (!isUuid(todoId)) throw todoNotFoundError()
    let changed = false
    const todo = await this.withUserContext(userId, async (client) => {
      const current = await this.loadTodoRow(client, userId, todoId, true)
      if (!current) throw todoNotFoundError()
      if (current.status === 'done') {
        changed = true
        await client.query(
          `UPDATE todos
           SET status = 'todo'::todo_status, completed_at = NULL, version = version + 1,
               updated_at = now()
           WHERE id = $1 AND user_id = $2`,
          [todoId, userId],
        )
      }
      const view = await this.loadTodo(client, userId, todoId)
      if (!view) throw todoNotFoundError()
      return view
    })
    if (changed) {
      await this.audit.log({
        userId,
        category: '任务',
        action: 'todo.reopen',
        result: 'success',
        requestId: context.requestId,
        target: todo.title,
        ip: context.ip,
        userAgent: context.userAgent,
        metadata: { todo_id: todo.id },
      })
    }
    return todo
  }
}

function parseTodoVersionHeader(raw: string | undefined): number | null {
  if (raw === undefined) return null
  let normalized = raw.trim().replace(/^W\//, '')
  if (normalized.length >= 2 && normalized.startsWith('"') && normalized.endsWith('"')) {
    normalized = normalized.slice(1, -1)
  }
  if (!/^\d+$/.test(normalized)) {
    throw todoValidationError('If-Match', 'invalid', '版本参数不正确')
  }
  const value = Number(normalized)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw todoValidationError('If-Match', 'invalid', '版本参数不正确')
  }
  return value
}
