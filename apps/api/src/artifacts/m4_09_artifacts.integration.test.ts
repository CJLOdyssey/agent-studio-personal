import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createLogger } from '@agentstudio/platform'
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
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH'
    url: string
    payload?: unknown
    headers?: Record<string, string>
    remoteAddress?: string
  }) => Promise<InjectResult>
}

interface ArtifactView {
  id: string
  name: string
  type: 'markdown'
  summary: string | null
  project_id: string | null
  project_name: string | null
  source_conversation_id: string | null
  source_conversation_title: string | null
  source_todo_id: string | null
  source_todo_title: string | null
  source_task_id: string | null
  source_task_name: string | null
  agent_id: string | null
  agent_name_snapshot: string | null
  revision: number
  version_count: number
  version: number
  content?: string
  created_at: string
  updated_at: string
}

interface ArtifactVersionView {
  id: string
  artifact_id: string
  revision: number
  summary: string | null
  content_chars: number
  content?: string
  source: 'create' | 'edit' | 'restore' | 'import'
  created_at: string
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 1200)}`)
  }
}

function errorOf(res: InjectResult): {
  code: string
  message: string
  details?: Array<{ field: string; reason: string }> | { current?: ArtifactView }
} {
  return (res.json() as { error: { code: string; message: string; details?: never } }).error
}

function headerValue(res: InjectResult, name: string): string {
  const value = res.headers[name]
  return Array.isArray(value) ? value.join('; ') : (value ?? '')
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

describe.skipIf(!enabled)(
  'artifact CRUD, versions, restore, download metadata and delete cascade',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = Date.now().toString(36)
    const ipBase = Math.floor(Math.random() * 60) + 160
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
    let projectId = ''
    let otherProjectId = ''
    let conversationId = ''
    let todoId = ''
    let taskId = ''
    let agentId = ''
    let otherArtifactId = ''

    const nextEmail = (tag: string): string => {
      seq += 1
      const email = `m409_${tag}_${stamp}_${seq}@example.test`
      emails.push(email)
      return email
    }
    const nextIp = (): string => {
      const ip = `198.51.100.${ipBase + ips.length}`
      ips.push(ip)
      return ip
    }
    const inject = async (
      method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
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
      method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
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
    const createArtifact = (token: string, payload: Record<string, unknown>) =>
      api('POST', '/v1/artifacts', token, payload)
    const auditRows = async (action: string) => {
      const res = await adminPool.query<{
        action: string
        category: string
        metadata: Record<string, unknown> | null
      }>(
        `SELECT action, category, metadata FROM audit_logs
          WHERE user_id = $1 AND action = $2 ORDER BY ts ASC, id ASC`,
        [userAId, action],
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

      const project = await api('POST', '/v1/projects', tokenA, { name: `成果项目-${stamp}` })
      expectStatus(project, 201)
      projectId = (project.json() as { id: string }).id
      const otherProject = await api('POST', '/v1/projects', tokenB, {
        name: `他人成果项目-${stamp}`,
      })
      expectStatus(otherProject, 201)
      otherProjectId = (otherProject.json() as { id: string }).id

      const conv = await adminPool.query<{ id: string }>(
        `INSERT INTO conversations (user_id, project_id, title)
         VALUES ($1, $2, '成果来源对话') RETURNING id`,
        [userAId, projectId],
      )
      conversationId = conv.rows[0]!.id
      await adminPool.query(
        `INSERT INTO messages (user_id, conversation_id, role, content, status)
         VALUES ($1, $2, 'user', '请生成周报', 'complete')`,
        [userAId, conversationId],
      )

      const todo = await api('POST', '/v1/todos', tokenA, {
        title: `成果来源待办-${stamp}`,
        project_id: projectId,
      })
      expectStatus(todo, 201)
      todoId = (todo.json() as { id: string }).id

      const agent = await api('POST', '/v1/agents', tokenA, { name: `成果助手-${stamp}` })
      expectStatus(agent, 201)
      agentId = (agent.json() as { id: string }).id

      const task = await api('POST', '/v1/scheduled-tasks', tokenA, {
        name: `成果任务-${stamp}`.slice(0, 30),
        schedule_preset: 'daily_0830',
        prompt: '生成周报成果',
        project_id: projectId,
        agent_id: agentId,
      })
      expectStatus(task, 201)
      taskId = (task.json() as { id: string }).id

      const otherArtifact = await createArtifact(tokenB, {
        name: `他人成果-${stamp}`,
        content: '他人的正文',
      })
      expectStatus(otherArtifact, 201)
      otherArtifactId = (otherArtifact.json() as ArtifactView).id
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
          await redis
            .del(`auth:rl:ip:hour:${hash}`, `auth:rl:ip:day:${hash}`)
            .catch(() => undefined)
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

    it('validates names/content/ownership and creates normalized versioned artifacts', async () => {
      const unauthenticated = await inject('GET', '/v1/artifacts')
      expectStatus(unauthenticated, 401)

      const invalidCases: Array<Record<string, unknown>> = [
        { name: '  合法.md', content: '甲'.repeat(200_001) },
        { name: '控制\u0007字符', content: '合法正文' },
        { name: '合法.md', content: '正文\u0000非法' },
        { name: '合法.md', content: '正文', project_id: otherProjectId },
        { name: '合法.md', content: '正文', source_conversation_id: otherArtifactId },
        { name: '合法.md', content: '正文', source_todo_id: otherArtifactId },
        { name: '合法.md', content: '正文', source_task_id: otherArtifactId },
        { name: '合法.md', content: '正文', agent_id: otherArtifactId },
        { name: '合法.md', content: '正文', extra: true },
      ]
      for (const payload of invalidCases) {
        const res = await createArtifact(tokenA, payload)
        expectStatus(res, 400)
        expect(errorOf(res).code).toBe('VALIDATION_ERROR')
      }

      const blank = await createArtifact(tokenA, {
        name: '   ',
        content: '# 标题\n\n**加粗** 正文',
        summary: '客户端伪造摘要',
      })
      expectStatus(blank, 201)
      const blankView = blank.json() as ArtifactView
      expect(blankView).toMatchObject({
        name: '未命名成果.md',
        type: 'markdown',
        revision: 1,
        version_count: 1,
        version: 1,
        summary: '标题 加粗 正文',
        project_id: null,
        source_conversation_id: null,
        agent_id: null,
        content: '# 标题\n\n**加粗** 正文',
      })

      const longName = '甲'.repeat(70)
      const rich = await createArtifact(tokenA, {
        name: `  ${longName}.markdown  `,
        content: '第一段内容，包含唯一检索词。',
        project_id: projectId,
        source_conversation_id: conversationId,
        source_todo_id: todoId,
        source_task_id: taskId,
        agent_id: agentId,
      })
      expectStatus(rich, 201)
      const richView = rich.json() as ArtifactView
      expect(richView.name).toBe(`${'甲'.repeat(57)}.md`)
      expect(Array.from(richView.name)).toHaveLength(60)
      expect(richView).toMatchObject({
        project_id: projectId,
        project_name: `成果项目-${stamp}`,
        source_conversation_id: conversationId,
        source_conversation_title: '成果来源对话',
        source_todo_id: todoId,
        source_todo_title: `成果来源待办-${stamp}`,
        source_task_id: taskId,
        source_task_name: `成果任务-${stamp}`.slice(0, 30),
        agent_id: agentId,
        agent_name_snapshot: `成果助手-${stamp}`,
      })

      const withoutSuffix = await createArtifact(tokenA, {
        name: '  项目周报  ',
        content: '乙'.repeat(250),
      })
      expectStatus(withoutSuffix, 201)
      const withoutSuffixView = withoutSuffix.json() as ArtifactView
      expect(withoutSuffixView.name).toBe('项目周报.md')
      expect(withoutSuffixView.summary).toBe('乙'.repeat(200))

      const projectRes = await api('GET', `/v1/projects/${projectId}`, tokenA)
      expectStatus(projectRes, 200)
      expect((projectRes.json() as { counts: { artifacts: number } }).counts.artifacts).toBe(1)

      const audits = await auditRows('artifact.create')
      expect(audits).toHaveLength(3)
      const richAudit = audits.find((row) => row.metadata?.artifact_id === richView.id)
      expect(richAudit?.category).toBe('项目')
      expect(richAudit?.metadata).toMatchObject({
        artifact_id: richView.id,
        revision: 1,
        project_id: projectId,
      })
      expect(JSON.stringify(richAudit?.metadata)).not.toContain('第一段内容')
    })

    it('edits with optimistic locking, keeps edit history, restores and caps versions at 20', async () => {
      const created = await createArtifact(tokenA, {
        name: `版本演练-${stamp}.md`,
        content: '第一版正文',
      })
      expectStatus(created, 201)
      const v1 = created.json() as ArtifactView

      const nameOnly = await api('PATCH', `/v1/artifacts/${v1.id}`, tokenA, {
        name: `版本演练改名-${stamp}`,
      })
      expectStatus(nameOnly, 200)
      const renamed = nameOnly.json() as ArtifactView
      expect(renamed.name).toBe(`版本演练改名-${stamp}.md`)
      expect(renamed.revision).toBe(1)
      expect(renamed.version_count).toBe(1)

      const stale = await api('PATCH', `/v1/artifacts/${v1.id}`, tokenA, {
        content: '陈旧版本不应生效',
        version: 1,
      })
      expectStatus(stale, 409)
      expect(errorOf(stale).code).toBe('CONFLICT')
      expect((errorOf(stale).details as { current?: ArtifactView }).current?.revision).toBe(1)

      const v2Res = await api(
        'PATCH',
        `/v1/artifacts/${v1.id}`,
        tokenA,
        { content: '# 第二版\n\n更新后的正文' },
        { 'if-match': `"${renamed.version}"` },
      )
      expectStatus(v2Res, 200)
      const v2 = v2Res.json() as ArtifactView
      expect(v2).toMatchObject({
        revision: 2,
        version_count: 2,
        content: '# 第二版\n\n更新后的正文',
        summary: '第二版 更新后的正文',
      })

      const badHeader = await api(
        'PATCH',
        `/v1/artifacts/${v1.id}`,
        tokenA,
        { content: '不应生效' },
        { 'if-match': 'abc' },
      )
      expectStatus(badHeader, 400)
      const emptyPatch = await api('PATCH', `/v1/artifacts/${v1.id}`, tokenA, {})
      expectStatus(emptyPatch, 400)

      const sameContent = await api('PATCH', `/v1/artifacts/${v1.id}`, tokenA, {
        content: '# 第二版\n\n更新后的正文',
      })
      expectStatus(sameContent, 200)
      expect((sameContent.json() as ArtifactView).revision).toBe(2)

      const versionsNoContent = await api('GET', `/v1/artifacts/${v1.id}/versions`, tokenA)
      expectStatus(versionsNoContent, 200)
      const versions = (versionsNoContent.json() as { items: ArtifactVersionView[] }).items
      expect(versions.map((item) => item.revision)).toEqual([2, 1])
      expect(versions.map((item) => item.source)).toEqual(['edit', 'create'])
      expect(versions[0]?.content).toBeUndefined()
      expect(versions[0]?.content_chars).toBe(Array.from('# 第二版\n\n更新后的正文').length)
      expect(versions[1]?.summary).toBe('第一版正文')

      const versionsWithContent = await api(
        'GET',
        `/v1/artifacts/${v1.id}/versions?include_content=true`,
        tokenA,
      )
      expectStatus(versionsWithContent, 200)
      expect(
        (versionsWithContent.json() as { items: ArtifactVersionView[] }).items.map(
          (item) => item.content,
        ),
      ).toEqual(['# 第二版\n\n更新后的正文', '第一版正文'])

      const restore = await api('POST', `/v1/artifacts/${v1.id}/versions/1/restore`, tokenA)
      expectStatus(restore, 200)
      const restored = restore.json() as ArtifactView
      expect(restored).toMatchObject({
        revision: 3,
        version_count: 3,
        content: '第一版正文',
        summary: '第一版正文',
      })
      const restoreAudits = await auditRows('artifact.restore')
      expect(restoreAudits).toHaveLength(1)
      expect(restoreAudits[0]?.metadata).toMatchObject({
        artifact_id: v1.id,
        restored_from: 1,
        from_revision: 2,
        to_revision: 3,
      })
      const afterRestoreVersions = await api('GET', `/v1/artifacts/${v1.id}/versions`, tokenA)
      expect(
        (afterRestoreVersions.json() as { items: ArtifactVersionView[] }).items[0]?.source,
      ).toBe('restore')
      const restoreCurrent = await api('POST', `/v1/artifacts/${v1.id}/versions/3/restore`, tokenA)
      expectStatus(restoreCurrent, 200)
      expect((restoreCurrent.json() as ArtifactView).revision).toBe(3)
      const missingRestore = await api('POST', `/v1/artifacts/${v1.id}/versions/99/restore`, tokenA)
      expectStatus(missingRestore, 404)
      const badRevision = await api('POST', `/v1/artifacts/${v1.id}/versions/abc/restore`, tokenA)
      expectStatus(badRevision, 400)

      const retention = await createArtifact(tokenA, {
        name: `版本上限-${stamp}.md`,
        content: '内容-0',
      })
      expectStatus(retention, 201)
      let latest = retention.json() as ArtifactView
      for (let index = 1; index <= 20; index += 1) {
        const res = await api('PATCH', `/v1/artifacts/${latest.id}`, tokenA, {
          content: `内容-${index}`,
        })
        expectStatus(res, 200)
        latest = res.json() as ArtifactView
      }
      expect(latest.revision).toBe(21)
      expect(latest.version_count).toBe(20)
      const retainedVersions = await api('GET', `/v1/artifacts/${latest.id}/versions`, tokenA)
      expectStatus(retainedVersions, 200)
      const retained = (retainedVersions.json() as { items: ArtifactVersionView[] }).items
      expect(retained).toHaveLength(20)
      expect(retained[0]?.revision).toBe(21)
      expect(retained.at(-1)?.revision).toBe(2)
      const dbVersions = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM artifact_versions WHERE artifact_id = $1`,
        [latest.id],
      )
      expect(dbVersions.rows[0]?.total).toBe(20)

      // Restoring from the retained window at capacity adds a new revision and drops the oldest.
      const restoredAtCapRes = await api(
        'POST',
        `/v1/artifacts/${latest.id}/versions/2/restore`,
        tokenA,
      )
      expectStatus(restoredAtCapRes, 200)
      const restoredAtCap = restoredAtCapRes.json() as ArtifactView
      expect(restoredAtCap).toMatchObject({
        revision: 22,
        version_count: 20,
        content: '内容-1',
      })
      const versionsAfterRestore = await api('GET', `/v1/artifacts/${latest.id}/versions`, tokenA)
      expectStatus(versionsAfterRestore, 200)
      const afterRestore = (versionsAfterRestore.json() as { items: ArtifactVersionView[] }).items
      expect(afterRestore).toHaveLength(20)
      expect(afterRestore[0]).toMatchObject({ revision: 22, source: 'restore' })
      expect(afterRestore.at(-1)?.revision).toBe(3)
      const prunedRestore = await api(
        'POST',
        `/v1/artifacts/${latest.id}/versions/1/restore`,
        tokenA,
      )
      expectStatus(prunedRestore, 404)
    })

    it('lists/filters/searches with cursor pagination and isolates other users', async () => {
      const list = await api('GET', '/v1/artifacts?limit=100', tokenA)
      expectStatus(list, 200)
      const items = (list.json() as { items: ArtifactView[]; next_cursor: string | null }).items
      expect(items.length).toBeGreaterThanOrEqual(4)
      expect(items.every((item) => item.content === undefined)).toBe(true)
      expect(items.some((item) => item.id === otherArtifactId)).toBe(false)

      const byProject = await api('GET', `/v1/artifacts?project_id=${projectId}`, tokenA)
      expectStatus(byProject, 200)
      const projectItems = (byProject.json() as { items: ArtifactView[] }).items
      expect(projectItems.map((item) => item.project_name)).toEqual([`成果项目-${stamp}`])

      const searchBody = await api(
        'GET',
        `/v1/artifacts?q=${encodeURIComponent('唯一检索词')}`,
        tokenA,
      )
      expectStatus(searchBody, 200)
      expect((searchBody.json() as { items: ArtifactView[] }).items).toHaveLength(1)

      const literalPercent = await createArtifact(tokenA, {
        name: `百分比-${stamp}.md`,
        content: '完成度 100% 验收',
      })
      expectStatus(literalPercent, 201)
      const percentageSearch = await api('GET', '/v1/artifacts?q=100%25', tokenA)
      expectStatus(percentageSearch, 200)
      const percentItems = (percentageSearch.json() as { items: ArtifactView[] }).items
      expect(percentItems).toHaveLength(1)
      expect(percentItems[0]?.name).toBe(`百分比-${stamp}.md`)

      const firstPage = await api('GET', '/v1/artifacts?limit=1', tokenA)
      expectStatus(firstPage, 200)
      const firstBody = firstPage.json() as { items: ArtifactView[]; next_cursor: string | null }
      expect(firstBody.items).toHaveLength(1)
      expect(firstBody.next_cursor).toBeTruthy()
      const secondPage = await api(
        'GET',
        `/v1/artifacts?limit=1&cursor=${encodeURIComponent(firstBody.next_cursor!)}`,
        tokenA,
      )
      expectStatus(secondPage, 200)
      const secondBody = secondPage.json() as { items: ArtifactView[]; next_cursor: string | null }
      expect(secondBody.items[0]?.id).not.toBe(firstBody.items[0]?.id)

      for (const query of [
        'project_id=bad',
        'limit=0',
        'limit=101',
        'cursor=bad',
        `q=${'甲'.repeat(201)}`,
      ]) {
        const res = await api('GET', `/v1/artifacts?${query}`, tokenA)
        expectStatus(res, 400)
      }

      const foreignRead = await api('GET', `/v1/artifacts/${otherArtifactId}`, tokenA)
      expectStatus(foreignRead, 404)
      const foreignPatch = await api('PATCH', `/v1/artifacts/${otherArtifactId}`, tokenA, {
        name: '越权',
      })
      expectStatus(foreignPatch, 404)
      const foreignVersions = await api('GET', `/v1/artifacts/${otherArtifactId}/versions`, tokenA)
      expectStatus(foreignVersions, 404)
      const foreignRestore = await api(
        'POST',
        `/v1/artifacts/${otherArtifactId}/versions/1/restore`,
        tokenA,
      )
      expectStatus(foreignRestore, 404)
      const foreignDownload = await api('GET', `/v1/artifacts/${otherArtifactId}/download`, tokenA)
      expectStatus(foreignDownload, 404)
      const foreignDelete = await api('DELETE', `/v1/artifacts/${otherArtifactId}`, tokenA)
      expectStatus(foreignDelete, 404)
    })

    it('downloads markdown with AI implicit metadata and correct headers', async () => {
      const created = await createArtifact(tokenA, {
        name: `季度总结.markdown`,
        content: '# 季度总结\n\n真实正文',
      })
      expectStatus(created, 201)
      const artifact = created.json() as ArtifactView
      expect(artifact.name).toBe('季度总结.md')

      const download = await api('GET', `/v1/artifacts/${artifact.id}/download`, tokenA)
      expectStatus(download, 200)
      expect(headerValue(download, 'content-type')).toContain('text/markdown')
      expect(headerValue(download, 'content-disposition')).toContain('attachment;')
      expect(headerValue(download, 'content-disposition')).toContain(
        `filename*=UTF-8''${encodeURIComponent('季度总结.md')}`,
      )
      expect(headerValue(download, 'x-content-type-options')).toBe('nosniff')
      expect(headerValue(download, 'cache-control')).toBe('no-store')
      expect(download.body.startsWith('<!--')).toBe(true)
      expect(download.body).toContain('AI 生成内容隐式标识')
      expect(download.body).toContain('服务提供者：AgentStudio Personal')
      expect(download.body).toContain(`内容 ID：${artifact.id}:1`)
      expect(download.body).toContain('# 季度总结\n\n真实正文')
      const audits = await auditRows('artifact.download')
      expect(audits.some((row) => row.metadata?.artifact_id === artifact.id)).toBe(true)
    })

    it('deletes artifact and versions while preserving sources, clearing runs and removing notifications', async () => {
      const created = await createArtifact(tokenA, {
        name: `级联删除-${stamp}.md`,
        content: '待删除成果正文',
        project_id: projectId,
        source_conversation_id: conversationId,
        source_todo_id: todoId,
        source_task_id: taskId,
        agent_id: agentId,
      })
      expectStatus(created, 201)
      const artifact = created.json() as ArtifactView
      const edit = await api('PATCH', `/v1/artifacts/${artifact.id}`, tokenA, {
        content: '第二版用于验证版本级联',
      })
      expectStatus(edit, 200)

      const run = await adminPool.query<{ id: string }>(
        `INSERT INTO task_runs (user_id, task_id, "trigger", idempotency_key, artifact_id)
         VALUES ($1, $2, 'manual', $3, $4) RETURNING id`,
        [userAId, taskId, `artifact-delete-${stamp}`, artifact.id],
      )
      const linkedNotification = await adminPool.query<{ id: string }>(
        `INSERT INTO notifications (user_id, type, title, body, link)
         VALUES ($1, 'success', '成果已生成', '点击查看', $2::jsonb) RETURNING id`,
        [userAId, JSON.stringify({ view: 'artifacts', artifact_id: artifact.id })],
      )
      const unrelatedNotification = await adminPool.query<{ id: string }>(
        `INSERT INTO notifications (user_id, type, title, body, link)
         VALUES ($1, 'info', '无关通知', '应被保留', $2::jsonb) RETURNING id`,
        [userAId, JSON.stringify({ view: 'usage' })],
      )

      const deleted = await api('DELETE', `/v1/artifacts/${artifact.id}`, tokenA)
      expectStatus(deleted, 204)

      const artifactRow = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM artifacts WHERE id = $1`,
        [artifact.id],
      )
      expect(artifactRow.rows[0]?.total).toBe(0)
      const versionRows = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM artifact_versions WHERE artifact_id = $1`,
        [artifact.id],
      )
      expect(versionRows.rows[0]?.total).toBe(0)
      const runRow = await adminPool.query<{ artifact_id: string | null }>(
        `SELECT artifact_id FROM task_runs WHERE id = $1`,
        [run.rows[0]!.id],
      )
      expect(runRow.rows[0]?.artifact_id).toBeNull()
      const deletedNotification = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM notifications WHERE id = $1`,
        [linkedNotification.rows[0]!.id],
      )
      expect(deletedNotification.rows[0]?.total).toBe(0)
      const keptNotification = await adminPool.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM notifications WHERE id = $1`,
        [unrelatedNotification.rows[0]!.id],
      )
      expect(keptNotification.rows[0]?.total).toBe(1)

      const sourceChecks = await Promise.all([
        adminPool.query(`SELECT 1 FROM conversations WHERE id = $1`, [conversationId]),
        adminPool.query(`SELECT 1 FROM messages WHERE conversation_id = $1`, [conversationId]),
        adminPool.query(`SELECT 1 FROM todos WHERE id = $1`, [todoId]),
        adminPool.query(`SELECT 1 FROM scheduled_tasks WHERE id = $1`, [taskId]),
        adminPool.query(`SELECT 1 FROM agents WHERE id = $1`, [agentId]),
      ])
      expect(sourceChecks.every((res) => (res.rowCount ?? 0) === 1)).toBe(true)

      for (const [method, url] of [
        ['GET', `/v1/artifacts/${artifact.id}`],
        ['PATCH', `/v1/artifacts/${artifact.id}`],
        ['GET', `/v1/artifacts/${artifact.id}/versions`],
        ['GET', `/v1/artifacts/${artifact.id}/download`],
        ['POST', `/v1/artifacts/${artifact.id}/versions/1/restore`],
        ['DELETE', `/v1/artifacts/${artifact.id}`],
      ] as const) {
        const res = await api(method, url, tokenA, method === 'PATCH' ? { name: 'x' } : undefined)
        expectStatus(res, 404)
      }

      const audits = await auditRows('artifact.delete')
      expect(audits.at(-1)?.metadata).toMatchObject({
        artifact_id: artifact.id,
        unlinked_task_runs: 1,
        deleted_notifications: 1,
      })
      const projectRes = await api('GET', `/v1/projects/${projectId}`, tokenA)
      expectStatus(projectRes, 200)
      expect((projectRes.json() as { counts: { artifacts: number } }).counts.artifacts).toBe(1)
    })
  },
)
