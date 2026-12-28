import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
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

interface ErrorBody {
  error: {
    code: string
    message: string
    request_id: string
    details?: Array<Record<string, unknown>> | Record<string, unknown>
  }
}

interface ResourceView {
  id: string
  type: string
  name: string
  description: string | null
  content: string | null
  status: 'enabled' | 'disabled'
  tool: { tool_kind: string } | null
  mcp: null
  reference_count: number
  version: number
  created_at: string
  updated_at: string
}

interface AgentView {
  id: string
  name: string
  version: number
  prompt_id: string | null
  prompt_version: number | null
  skill_ids: string[]
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 800)}`)
  }
}

function errorBody(res: InjectResult): ErrorBody['error'] {
  return (res.json() as ErrorBody).error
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
  'skill and prompt resource CRUD, template validation, references and unbinding',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = Date.now().toString(36)
    const ipBase = Math.floor(Math.random() * 80) + 120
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

    const nextEmail = (tag: string): string => {
      seq += 1
      const email = `res_${tag}_${stamp}_${seq}@example.test`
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

    const login = async (
      email: string,
      ip: string,
    ): Promise<{ accessToken: string; userId: string }> => {
      const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
      await redis.del(`auth:rl:cooldown:${hash}`)
      const sent = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip })
      expect(sent.statusCode).toBe(200)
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
      expect(verify.statusCode).toBe(200)
      const body = verify.json() as { access_token: string; user: { id: string } }
      refreshTokens.push(cookieToken(verify))
      userIds.push(body.user.id)
      return { accessToken: body.access_token, userId: body.user.id }
    }

    const api = (
      method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
      url: string,
      token: string,
      payload?: unknown,
      headers: Record<string, string> = {},
    ): Promise<InjectResult> =>
      inject(method, url, {
        payload,
        headers: { authorization: `Bearer ${token}`, ...headers },
      })

    const createResource = async (
      token: string,
      payload: Record<string, unknown>,
    ): Promise<ResourceView> => {
      const res = await api('POST', '/v1/resources', token, payload)
      expectStatus(res, 201)
      return res.json() as ResourceView
    }

    const listResources = async (token: string, query = ''): Promise<{ items: ResourceView[] }> => {
      const res = await api('GET', `/v1/resources${query}`, token)
      expectStatus(res, 200)
      return res.json() as { items: ResourceView[] }
    }

    beforeAll(async () => {
      const logger = createLogger({
        service: 'agentstudio-api',
        env: 'test',
        level: 'info',
        destination: { write() {} },
      })
      runtime = await createApp({ mailProvider: capture, logger })
      instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
      await instance.ready()
      await runtime.app.listen(0, '127.0.0.1')
      const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
      adminPool = new Pool({ connectionString: adminUrl, max: 6 })
      redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })

      const a = await login(nextEmail('a'), nextIp())
      const b = await login(nextEmail('b'), nextIp())
      tokenA = a.accessToken
      userAId = a.userId
      tokenB = b.accessToken
      userBId = b.userId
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

    it('creates, filters and isolates skill and prompt resources with per-type name uniqueness', async () => {
      const suffix = randomUUID().slice(0, 8)
      const sharedName = `需求拆解-${suffix}`
      const skill = await createResource(tokenA, {
        type: 'skill',
        name: `  ${sharedName}  `,
        description: '  把用户需求拆成步骤  ',
        content: '步骤一：读取输入\n步骤二：输出结果',
      })
      expect(skill).toMatchObject({
        type: 'skill',
        name: sharedName,
        description: '把用户需求拆成步骤',
        content: '步骤一：读取输入\n步骤二：输出结果',
        status: 'enabled',
        tool: null,
        mcp: null,
        reference_count: 0,
        version: 1,
      })

      const prompt = await createResource(tokenA, {
        type: 'prompt',
        name: sharedName,
        content: '请围绕 {{topic}} 输出提纲。',
      })
      expect(prompt).toMatchObject({ type: 'prompt', name: sharedName, reference_count: 0 })

      const duplicateSkill = await api('POST', '/v1/resources', tokenA, {
        type: 'skill',
        name: ` ${sharedName} `,
        content: '重复技能',
      })
      expectStatus(duplicateSkill, 409)
      expect(errorBody(duplicateSkill)).toMatchObject({
        code: 'CONFLICT',
        message: '技能名称已存在',
        details: [{ field: 'name', reason: 'duplicate' }],
      })

      const duplicatePrompt = await api('POST', '/v1/resources', tokenA, {
        type: 'prompt',
        name: sharedName,
        content: '重复提示词',
      })
      expectStatus(duplicatePrompt, 409)
      expect(errorBody(duplicatePrompt)).toMatchObject({
        code: 'CONFLICT',
        message: '提示词名称已存在',
        details: [{ field: 'name', reason: 'duplicate' }],
      })

      const reportPrompt = await createResource(tokenA, {
        type: 'prompt',
        name: `Report Outline ${suffix}`,
        content: '输出大纲',
        status: 'disabled',
      })
      const caseDuplicate = await api('POST', '/v1/resources', tokenA, {
        type: 'prompt',
        name: ` report outline ${suffix} `,
        content: '大小写重名',
      })
      expectStatus(caseDuplicate, 409)

      const filteredByType = await listResources(
        tokenA,
        `?type=prompt&q=${encodeURIComponent(suffix)}`,
      )
      expect(filteredByType.items.map((item) => item.type)).toEqual(
        expect.arrayContaining(['prompt']),
      )
      expect(filteredByType.items.every((item) => item.type === 'prompt')).toBe(true)
      const disabledOnly = await listResources(tokenA, `?type=prompt&status=disabled&q=${suffix}`)
      expect(disabledOnly.items.map((item) => item.id)).toEqual([reportPrompt.id])
      const searchByContent = await listResources(tokenA, `?q=${encodeURIComponent('输出结果')}`)
      expect(searchByContent.items.map((item) => item.id)).toEqual([skill.id])

      const otherUserList = await listResources(tokenB, `?q=${encodeURIComponent(suffix)}`)
      expect(otherUserList.items).toEqual([])
      for (const [method, url, payload] of [
        ['GET', `/v1/resources/${skill.id}`, undefined],
        ['PATCH', `/v1/resources/${skill.id}`, { name: '越权修改' }],
        ['DELETE', `/v1/resources/${skill.id}`, undefined],
        ['GET', `/v1/resources/${skill.id}/references`, undefined],
        ['POST', '/v1/resources/bulk', { action: 'disable', ids: [skill.id] }],
      ] as const) {
        const res = await api(method, url, tokenB, payload)
        expectStatus(res, 404)
        expect(errorBody(res).code).toBe('NOT_FOUND')
      }
      expectStatus(await api('GET', `/v1/resources/${randomUUID()}`, tokenA), 404)
      expectStatus(await api('GET', '/v1/resources/not-a-uuid', tokenA), 404)

      for (const type of ['tool', 'mcp'] as const) {
        const invalid = await api('POST', '/v1/resources', tokenA, {
          type,
          name: `${type}-${suffix}`,
          description: '缺少类型专属配置',
        })
        expectStatus(invalid, 400)
        const error = errorBody(invalid)
        expect(error.code).toBe('VALIDATION_ERROR')
        expect(error.code).not.toBe('FEATURE_DISABLED')
        const list = await api('GET', `/v1/resources?type=${type}`, tokenA)
        expectStatus(list, 200)
        expect(
          (list.json() as { items: ResourceView[] }).items.every((item) => item.type === type),
        ).toBe(true)
      }
    })

    it('validates prompt placeholders, updates with optimistic locking and audits changes', async () => {
      const suffix = randomUUID().slice(0, 8)
      for (const [content, reason] of [
        ['请分析 {{ bad-name }}', 'invalid_variable_name'],
        ['请分析 {{}}', 'empty_variable'],
        ['请分析 {{topic', 'unclosed_variable'],
        ['请分析 topic }}', 'unmatched_closing_braces'],
      ] as const) {
        const res = await api('POST', '/v1/resources', tokenA, {
          type: 'prompt',
          name: `非法变量-${suffix}`,
          content,
        })
        expectStatus(res, 400)
        const error = errorBody(res)
        expect(error.code).toBe('VALIDATION_ERROR')
        expect(error.message).toContain('个字符')
        expect(error.details).toEqual([
          expect.objectContaining({ field: 'content', reason, position: expect.any(Number) }),
        ])
      }
      const tooMany = Array.from({ length: 21 }, () => '{{topic}}').join(' ')
      const tooManyRes = await api('POST', '/v1/resources', tokenA, {
        type: 'prompt',
        name: `超次变量-${suffix}`,
        content: tooMany,
      })
      expectStatus(tooManyRes, 400)
      expect(errorBody(tooManyRes).details).toEqual([
        expect.objectContaining({
          field: 'content',
          reason: 'too_many_occurrences',
          variable: 'topic',
        }),
      ])
      const sortedAfterInvalid = await listResources(tokenA, `?q=${encodeURIComponent(suffix)}`)
      expect(sortedAfterInvalid.items).toEqual([])

      const created = await createResource(tokenA, {
        type: 'prompt',
        name: `周报生成-${suffix}`,
        content: '请围绕 {{topic}} 与 {{ audience }} 组织周报，再强调 {{ topic }}。',
      })
      expect(created.content).toBe(
        '请围绕 {{topic}} 与 {{ audience }} 组织周报，再强调 {{ topic }}。',
      )

      const patchedRes = await api('PATCH', `/v1/resources/${created.id}`, tokenA, {
        name: `周报生成器-${suffix}`,
        description: '整理团队周报',
        content: '请围绕 {{topic}} 输出周报。',
        status: 'disabled',
        version: 1,
      })
      expectStatus(patchedRes, 200)
      const patched = patchedRes.json() as ResourceView
      expect(patched).toMatchObject({
        id: created.id,
        name: `周报生成器-${suffix}`,
        description: '整理团队周报',
        content: '请围绕 {{topic}} 输出周报。',
        status: 'disabled',
        version: 2,
      })

      const byHeader = await api(
        'PATCH',
        `/v1/resources/${created.id}`,
        tokenA,
        { status: 'enabled' },
        { 'if-match': 'W/"2"' },
      )
      expectStatus(byHeader, 200)
      expect(byHeader.json()).toMatchObject({ status: 'enabled', version: 2 })

      const stale = await api('PATCH', `/v1/resources/${created.id}`, tokenA, {
        name: '不应覆盖',
        expected_version: 1,
      })
      expectStatus(stale, 409)
      expect(errorBody(stale)).toMatchObject({
        code: 'RESOURCE_VERSION_CONFLICT',
        details: { field: 'version', current: 2 },
      })

      const mismatch = await api(
        'PATCH',
        `/v1/resources/${created.id}`,
        tokenA,
        { name: '版本不一致', version: 3 },
        { 'if-match': '2' },
      )
      expectStatus(mismatch, 400)
      expect(errorBody(mismatch).details).toEqual([
        expect.objectContaining({ field: 'version', reason: 'mismatch' }),
      ])

      const empty = await api('PATCH', `/v1/resources/${created.id}`, tokenA, {})
      expectStatus(empty, 400)
      expect(errorBody(empty).details).toEqual([
        expect.objectContaining({ field: 'body', reason: 'empty' }),
      ])

      const typeChange = await api('PATCH', `/v1/resources/${created.id}`, tokenA, {
        type: 'skill',
      })
      expectStatus(typeChange, 400)
      expect(errorBody(typeChange).details).toEqual([
        expect.objectContaining({ field: 'type', reason: 'immutable' }),
      ])

      const toolField = await api('PATCH', `/v1/resources/${created.id}`, tokenA, {
        tool: { command: 'echo' },
      })
      expectStatus(toolField, 400)
      expect(errorBody(toolField).details).toEqual([
        expect.objectContaining({ field: 'tool', reason: 'unsupported_field' }),
      ])

      const otherPrompt = await createResource(tokenA, {
        type: 'prompt',
        name: `另一个提示词-${suffix}`,
        content: '内容',
      })
      const duplicateRename = await api('PATCH', `/v1/resources/${otherPrompt.id}`, tokenA, {
        name: `周报生成器-${suffix}`,
        version: 1,
      })
      expectStatus(duplicateRename, 409)
      expect(errorBody(duplicateRename).message).toBe('提示词名称已存在')

      const persisted = await api('GET', `/v1/resources/${created.id}`, tokenA)
      expectStatus(persisted, 200)
      expect(persisted.json()).toMatchObject({
        id: created.id,
        name: `周报生成器-${suffix}`,
        status: 'enabled',
        version: 2,
        reference_count: 0,
      })

      const audits = await adminPool.query<{
        action: string
        metadata: Record<string, unknown>
      }>(
        `SELECT action, metadata FROM audit_logs
         WHERE user_id = $1 AND category = '知识库与资源'
           AND metadata->>'resource_id' = $2
         ORDER BY ts ASC, id ASC`,
        [userAId, created.id],
      )
      expect(audits.rows.map((row) => row.action)).toEqual([
        'resource.create',
        'resource.update',
        'resource.update',
      ])
      expect(audits.rows[1]?.metadata).toMatchObject({
        resource_type: 'prompt',
        changed_fields: expect.arrayContaining(['name', 'content', 'status']),
      })
      expect(JSON.stringify(audits.rows.map((row) => row.metadata))).not.toContain('输出周报')
    })

    it('reports referencing agents and unbinds deleted resources with version bumps', async () => {
      const suffix = randomUUID().slice(0, 8)
      const skill = await createResource(tokenA, {
        type: 'skill',
        name: `绑定技能-${suffix}`,
        description: '供智能体引用的技能',
        content: '按清单执行',
      })
      const prompt = await createResource(tokenA, {
        type: 'prompt',
        name: `绑定提示词-${suffix}`,
        content: '你是助理，请围绕 {{topic}} 回答。',
      })
      const agentRes = await api('POST', '/v1/agents', tokenA, {
        name: `资源引用智能体-${suffix}`,
        description: '引用资源测试',
      })
      expectStatus(agentRes, 201)
      const agent = agentRes.json() as AgentView
      const bindRes = await api('PATCH', `/v1/agents/${agent.id}`, tokenA, {
        prompt_id: prompt.id,
        skill_ids: [skill.id],
        version: 1,
      })
      expectStatus(bindRes, 200)
      expect(bindRes.json()).toMatchObject({
        version: 2,
        prompt_id: prompt.id,
        skill_ids: [skill.id],
      })

      const skillDetail = await api('GET', `/v1/resources/${skill.id}`, tokenA)
      expectStatus(skillDetail, 200)
      expect(skillDetail.json()).toMatchObject({ reference_count: 1 })
      const promptDetail = await api('GET', `/v1/resources/${prompt.id}`, tokenA)
      expectStatus(promptDetail, 200)
      expect(promptDetail.json()).toMatchObject({ reference_count: 1 })

      for (const resource of [skill, prompt]) {
        const refsRes = await api('GET', `/v1/resources/${resource.id}/references`, tokenA)
        expectStatus(refsRes, 200)
        const refs = refsRes.json() as {
          items: Array<{
            id: string
            name: string
            description: string | null
            icon: string | null
          }>
        }
        expect(refs.items).toEqual([
          {
            id: agent.id,
            name: `资源引用智能体-${suffix}`,
            description: '引用资源测试',
            icon: '资',
          },
        ])
      }

      expectStatus(await api('DELETE', `/v1/resources/${skill.id}`, tokenB), 404)
      expectStatus(await api('DELETE', `/v1/resources/${skill.id}`, tokenA), 204)
      const agentAfterSkill = (
        await api('GET', `/v1/agents/${agent.id}`, tokenA)
      ).json() as AgentView
      expect(agentAfterSkill).toMatchObject({
        version: 3,
        skill_ids: [],
        prompt_id: prompt.id,
      })
      expectStatus(await api('GET', `/v1/resources/${skill.id}`, tokenA), 404)
      expectStatus(await api('GET', `/v1/resources/${skill.id}/references`, tokenA), 404)

      const recreated = await createResource(tokenA, {
        type: 'skill',
        name: `绑定技能-${suffix}`,
        content: '重新创建',
      })
      expect(recreated.id).not.toBe(skill.id)

      expectStatus(await api('DELETE', `/v1/resources/${prompt.id}`, tokenA), 204)
      const agentAfterPrompt = (
        await api('GET', `/v1/agents/${agent.id}`, tokenA)
      ).json() as AgentView
      expect(agentAfterPrompt).toMatchObject({ version: 4, prompt_id: null, skill_ids: [] })
      expectStatus(await api('GET', `/v1/resources/${prompt.id}`, tokenA), 404)

      const deleteAudits = await adminPool.query<{
        target: string
        metadata: Record<string, unknown>
      }>(
        `SELECT target, metadata FROM audit_logs
         WHERE user_id = $1 AND action = 'resource.delete' AND metadata->>'resource_id' = ANY($2::text[])
         ORDER BY ts ASC, id ASC`,
        [userAId, [skill.id, prompt.id]],
      )
      expect(deleteAudits.rows).toEqual([
        expect.objectContaining({
          target: `绑定技能-${suffix}`,
          metadata: expect.objectContaining({
            resource_type: 'skill',
            unbound_agent_count: 1,
          }),
        }),
        expect.objectContaining({
          target: `绑定提示词-${suffix}`,
          metadata: expect.objectContaining({
            resource_type: 'prompt',
            unbound_agent_count: 1,
          }),
        }),
      ])
    })

    it('bulk enables, disables and deletes resources atomically while unbinding agents once', async () => {
      const suffix = randomUUID().slice(0, 8)
      const skillOne = await createResource(tokenA, {
        type: 'skill',
        name: `批量技能一-${suffix}`,
        content: '技能一',
      })
      const skillTwo = await createResource(tokenA, {
        type: 'skill',
        name: `批量技能二-${suffix}`,
        content: '技能二',
      })
      const promptOne = await createResource(tokenA, {
        type: 'prompt',
        name: `批量提示词一-${suffix}`,
        content: '提示词一',
      })

      const agentOne = (
        await api('POST', '/v1/agents', tokenA, { name: `批量智能体一-${suffix}` })
      ).json() as AgentView
      expectStatus(
        await api('PATCH', `/v1/agents/${agentOne.id}`, tokenA, {
          skill_ids: [skillOne.id, skillTwo.id],
          prompt_id: promptOne.id,
          version: 1,
        }),
        200,
      )

      const disableRes = await api('POST', '/v1/resources/bulk', tokenA, {
        action: 'disable',
        ids: [skillOne.id, skillTwo.id],
      })
      expectStatus(disableRes, 200)
      expect(disableRes.json()).toEqual({ affected: 2 })
      for (const id of [skillOne.id, skillTwo.id]) {
        const item = (await api('GET', `/v1/resources/${id}`, tokenA)).json() as ResourceView
        expect(item).toMatchObject({ status: 'disabled', version: 2 })
      }

      const enableRes = await api('POST', '/v1/resources/bulk', tokenA, {
        action: 'enable',
        ids: [skillOne.id, skillTwo.id],
      })
      expectStatus(enableRes, 200)
      expect(enableRes.json()).toEqual({ affected: 2 })
      for (const id of [skillOne.id, skillTwo.id]) {
        const item = (await api('GET', `/v1/resources/${id}`, tokenA)).json() as ResourceView
        expect(item).toMatchObject({ status: 'enabled', version: 3 })
      }

      const foreignBulk = await api('POST', '/v1/resources/bulk', tokenA, {
        action: 'disable',
        ids: [skillOne.id, randomUUID()],
      })
      expectStatus(foreignBulk, 404)
      expect(errorBody(foreignBulk).code).toBe('NOT_FOUND')
      const unchanged = (
        await api('GET', `/v1/resources/${skillOne.id}`, tokenA)
      ).json() as ResourceView
      expect(unchanged).toMatchObject({ status: 'enabled', version: 3 })

      const emptyBulk = await api('POST', '/v1/resources/bulk', tokenA, {
        action: 'delete',
        ids: [],
      })
      expectStatus(emptyBulk, 400)

      const deleteRes = await api('POST', '/v1/resources/bulk', tokenA, {
        action: 'delete',
        ids: [skillOne.id, skillTwo.id, promptOne.id],
      })
      expectStatus(deleteRes, 200)
      expect(deleteRes.json()).toEqual({ affected: 3 })
      const agentAfter = (await api('GET', `/v1/agents/${agentOne.id}`, tokenA)).json() as AgentView
      expect(agentAfter).toMatchObject({
        version: 3,
        skill_ids: [],
        prompt_id: null,
        prompt_version: null,
      })
      for (const id of [skillOne.id, skillTwo.id, promptOne.id]) {
        expectStatus(await api('GET', `/v1/resources/${id}`, tokenA), 404)
      }
      const bulkAudit = await adminPool.query<{ metadata: Record<string, unknown> }>(
        `SELECT metadata FROM audit_logs
         WHERE user_id = $1 AND action = 'resource.bulk_delete'
           AND metadata->>'resource_ids' IS NOT NULL
         ORDER BY ts DESC, id DESC LIMIT 1`,
        [userAId],
      )
      expect(bulkAudit.rows[0]?.metadata).toMatchObject({
        affected: 3,
        unbound_agent_count: 1,
      })

      const toolRes = await api('POST', '/v1/resources', tokenA, {
        type: 'tool',
        name: `工具记录-${suffix}`,
        tool_kind: 'custom',
        base_url: 'https://api.example.com',
        tools: [
          {
            name: 'ping',
            description: 'Ping',
            method: 'GET',
            path: '/ping',
            parameters_schema: { type: 'object', properties: {} },
          },
        ],
      })
      expectStatus(toolRes, 201)
      const toolId = (toolRes.json() as ResourceView).id
      const enableBulk = await api('POST', '/v1/resources/bulk', tokenA, {
        action: 'enable',
        ids: [toolId],
      })
      expectStatus(enableBulk, 200)
      const toolGet = await api('GET', `/v1/resources/${toolId}`, tokenA)
      expectStatus(toolGet, 200)
      expect((toolGet.json() as ResourceView).tool?.tool_kind).toBe('custom')
    })

    it('appends immutable prompt versions and rejects stale expected versions', async () => {
      const suffix = randomUUID().slice(0, 8)
      const prompt = await createResource(tokenA, {
        type: 'prompt',
        name: `版本历史-${suffix}`,
        description: '第一版说明',
        content: '第一版 {{topic}}',
      })
      expect(prompt.version).toBe(1)

      const history = async (
        resourceId: string,
      ): Promise<
        Array<{ version: number; name: string; description: string | null; content: string }>
      > => {
        const res = await adminPool.query<{
          version: number
          name: string
          description: string | null
          content: string
        }>(
          `SELECT version, name, description, content FROM resource_versions
           WHERE resource_id = $1 AND user_id = $2 ORDER BY version ASC`,
          [resourceId, userAId],
        )
        return res.rows
      }

      expect(await history(prompt.id)).toEqual([
        {
          version: 1,
          name: `版本历史-${suffix}`,
          description: '第一版说明',
          content: '第一版 {{topic}}',
        },
      ])

      const secondRes = await api('PATCH', `/v1/resources/${prompt.id}`, tokenA, {
        name: `版本历史改名-${suffix}`,
        description: '第二版说明',
        content: '第二版 {{topic}}',
        expected_version: 1,
      })
      expectStatus(secondRes, 200)
      expect(secondRes.json()).toMatchObject({
        version: 2,
        name: `版本历史改名-${suffix}`,
        description: '第二版说明',
        content: '第二版 {{topic}}',
      })

      const thirdRes = await api('PATCH', `/v1/resources/${prompt.id}`, tokenA, {
        content: '第三版 {{topic}}',
        expected_version: 2,
      })
      expectStatus(thirdRes, 200)
      expect(thirdRes.json()).toMatchObject({
        version: 3,
        name: `版本历史改名-${suffix}`,
        description: '第二版说明',
        content: '第三版 {{topic}}',
      })
      expect(await history(prompt.id)).toEqual([
        {
          version: 1,
          name: `版本历史-${suffix}`,
          description: '第一版说明',
          content: '第一版 {{topic}}',
        },
        {
          version: 2,
          name: `版本历史改名-${suffix}`,
          description: '第二版说明',
          content: '第二版 {{topic}}',
        },
        {
          version: 3,
          name: `版本历史改名-${suffix}`,
          description: '第二版说明',
          content: '第三版 {{topic}}',
        },
      ])

      const stale = await api('PATCH', `/v1/resources/${prompt.id}`, tokenA, {
        content: '不应覆盖 {{topic}}',
        expected_version: 2,
      })
      expectStatus(stale, 409)
      expect(errorBody(stale)).toMatchObject({
        code: 'RESOURCE_VERSION_CONFLICT',
        details: { field: 'version', current: 3 },
      })
      expect(await history(prompt.id)).toHaveLength(3)
      const unchanged = (
        await api('GET', `/v1/resources/${prompt.id}`, tokenA)
      ).json() as ResourceView
      expect(unchanged).toMatchObject({
        version: 3,
        content: '第三版 {{topic}}',
        status: 'enabled',
      })

      const statusOnly = await api('PATCH', `/v1/resources/${prompt.id}`, tokenA, {
        status: 'disabled',
        expected_version: 3,
      })
      expectStatus(statusOnly, 200)
      expect(statusOnly.json()).toMatchObject({ status: 'disabled', version: 3 })
      expect(await history(prompt.id)).toHaveLength(3)

      const [left, right] = await Promise.all([
        api('PATCH', `/v1/resources/${prompt.id}`, tokenA, {
          content: '并发甲 {{topic}}',
          expected_version: 3,
        }),
        api('PATCH', `/v1/resources/${prompt.id}`, tokenA, {
          content: '并发乙 {{topic}}',
          expected_version: 3,
        }),
      ])
      const results = [left, right]
      const succeeded = results.filter((res) => res.statusCode === 200)
      const conflicts = results.filter((res) => res.statusCode === 409)
      expect(succeeded).toHaveLength(1)
      expect(conflicts).toHaveLength(1)
      expect(errorBody(conflicts[0]!)).toMatchObject({
        code: 'RESOURCE_VERSION_CONFLICT',
        details: { field: 'version', current: 4 },
      })
      const winner = succeeded[0]!.json() as ResourceView
      expect(winner.version).toBe(4)
      const finalHistory = await history(prompt.id)
      expect(finalHistory.map((row) => row.version)).toEqual([1, 2, 3, 4])
      expect(finalHistory[3]).toEqual({
        version: 4,
        name: `版本历史改名-${suffix}`,
        description: '第二版说明',
        content: winner.content,
      })

      expectStatus(await api('DELETE', `/v1/resources/${prompt.id}`, tokenA), 204)
      expect(await history(prompt.id)).toHaveLength(4)

      const skill = await createResource(tokenA, {
        type: 'skill',
        name: `技能版本-${suffix}`,
        content: '技能一',
      })
      expectStatus(
        await api('PATCH', `/v1/resources/${skill.id}`, tokenA, { content: '技能二' }),
        200,
      )
      const skillHistory = await adminPool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM resource_versions WHERE resource_id = $1`,
        [skill.id],
      )
      expect(skillHistory.rows[0]?.total).toBe('0')
    })

    it('lists prompt versions, returns read-only details and hides them from other users', async () => {
      const suffix = randomUUID().slice(0, 8)
      const prompt = await createResource(tokenA, {
        type: 'prompt',
        name: `版本接口-${suffix}`,
        description: '第一版说明',
        content: '第一版 {{topic}}',
      })
      expectStatus(
        await api('PATCH', `/v1/resources/${prompt.id}`, tokenA, {
          name: `版本接口改名-${suffix}`,
          description: '第二版说明',
          content: '第二版 {{topic}}',
          expected_version: 1,
        }),
        200,
      )
      expectStatus(
        await api('PATCH', `/v1/resources/${prompt.id}`, tokenA, {
          content: '第三版 {{topic}}',
          expected_version: 2,
        }),
        200,
      )

      const listRes = await api('GET', `/v1/resources/${prompt.id}/versions`, tokenA)
      expectStatus(listRes, 200)
      const listBody = listRes.json() as {
        items: Array<{
          version: number
          created_at: string
          is_current: boolean
          name: string
          preview: string
        }>
      }
      expect(listBody.items.map((item) => item.version)).toEqual([3, 2, 1])
      expect(listBody.items).toEqual([
        {
          version: 3,
          created_at: expect.any(String),
          is_current: true,
          name: `版本接口改名-${suffix}`,
          preview: '第三版 {{topic}}',
        },
        {
          version: 2,
          created_at: expect.any(String),
          is_current: false,
          name: `版本接口改名-${suffix}`,
          preview: '第二版 {{topic}}',
        },
        {
          version: 1,
          created_at: expect.any(String),
          is_current: false,
          name: `版本接口-${suffix}`,
          preview: '第一版 {{topic}}',
        },
      ])

      const detailRes = await api('GET', `/v1/resources/${prompt.id}/versions/1`, tokenA)
      expectStatus(detailRes, 200)
      expect(detailRes.json()).toMatchObject({
        version: 1,
        name: `版本接口-${suffix}`,
        description: '第一版说明',
        content: '第一版 {{topic}}',
        is_current: false,
        created_at: expect.any(String),
      })
      const currentDetail = await api('GET', `/v1/resources/${prompt.id}/versions/3`, tokenA)
      expectStatus(currentDetail, 200)
      expect(currentDetail.json()).toMatchObject({
        version: 3,
        name: `版本接口改名-${suffix}`,
        description: '第二版说明',
        content: '第三版 {{topic}}',
        is_current: true,
      })

      expectStatus(await api('GET', `/v1/resources/${prompt.id}/versions/99`, tokenA), 404)
      expectStatus(await api('GET', `/v1/resources/${prompt.id}/versions/abc`, tokenA), 404)
      expectStatus(await api('GET', `/v1/resources/${prompt.id}/versions`, tokenB), 404)
      expectStatus(await api('GET', `/v1/resources/${prompt.id}/versions/1`, tokenB), 404)

      const longContent = `${'长'.repeat(130)}`
      const longPrompt = await createResource(tokenA, {
        type: 'prompt',
        name: `长预览-${suffix}`,
        content: longContent,
      })
      const longList = await api('GET', `/v1/resources/${longPrompt.id}/versions`, tokenA)
      expectStatus(longList, 200)
      const longItem = (longList.json() as { items: Array<{ preview: string }> }).items[0]!
      expect(Array.from(longItem.preview)).toHaveLength(121)
      expect(longItem.preview.endsWith('…')).toBe(true)

      const skill = await createResource(tokenA, {
        type: 'skill',
        name: `技能无版本-${suffix}`,
        content: '技能正文',
      })
      const skillVersions = await api('GET', `/v1/resources/${skill.id}/versions`, tokenA)
      expectStatus(skillVersions, 400)
      expect(errorBody(skillVersions).details).toEqual([
        expect.objectContaining({ field: 'type', reason: 'unsupported_type' }),
      ])
    })

    it('isolates prompt version history by owner through row level security', async () => {
      const suffix = randomUUID().slice(0, 8)
      const prompt = await createResource(tokenA, {
        type: 'prompt',
        name: `RLS 版本-${suffix}`,
        content: '仅本人可见',
      })
      const appPool = new Pool({ connectionString: runtime.config.DATABASE_URL, max: 1 })
      const readHistoryCount = async (userId: string): Promise<string | undefined> => {
        const client = await appPool.connect()
        try {
          await client.query('BEGIN')
          await client.query("SELECT set_config('app.user_id', $1, true)", [userId])
          const res = await client.query<{ total: string }>(
            `SELECT count(*)::text AS total FROM resource_versions WHERE resource_id = $1`,
            [prompt.id],
          )
          await client.query('COMMIT')
          return res.rows[0]?.total
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined)
          throw err
        } finally {
          client.release()
        }
      }
      try {
        expect(await readHistoryCount(userAId)).toBe('1')
        expect(await readHistoryCount(userBId)).toBe('0')
      } finally {
        await appPool.end().catch(() => undefined)
      }
    })
  },
)
