import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { Redis } from 'ioredis'
import { ObjectStorage } from '@agentstudio/platform'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'
const ARCHIVE_ID_PREFIX = process.env.AGENTSTUDIO_SEED_PREFIX ?? ''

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

interface ErrorBody {
  error: { code: string; message: string; request_id: string; details?: unknown }
}

interface VerifyBody {
  access_token: string
  user: { id: string; email_masked: string; status: string }
}

interface JobBody {
  id: string
  type: string
  status: string
  progress: number
  error_code: string | null
  error_message?: string | null
  result: Record<string, unknown> | null
}

interface WorkerDist {
  processDataJob: (input: {
    pool: pg.Pool
    maintenancePool?: pg.Pool
    storage: ObjectStorage
    jobId: string
    userId: string
  }) => Promise<{ processed: boolean; reason?: string; errorCode?: string }>
  readSafeZipEntries: (buffer: Buffer) => Promise<Array<{ name: string; data: Buffer }>>
  buildExportArchive: (input: {
    exportedAt: Date
    account: { status: 'active'; created_at: string }
    memories: Array<{ content: string }>
  }) => Promise<{ buffer: Buffer }>
  cleanupExpiredAuditLogs: (input: {
    maintenancePool: pg.Pool
    now?: Date
    limit?: number
    userId?: string
  }) => Promise<number>
  processCleanupJobs: (input: {
    pool: pg.Pool
    storage: ObjectStorage
    limit?: number
  }) => Promise<{ claimed: number; succeeded: number; failed: number }>
}

const TERMS = {
  agree_terms: true,
  terms_version: '2026-12-01',
  privacy_version: '2026-12-01',
  ai_notice_version: '2026-12-01',
}
const API_KEY = 'sk-m410-test-credential-0123456789abcdef'

function header(res: InjectResult, name: string): string {
  const value = res.headers[name]
  return Array.isArray(value) ? value.join('; ') : (value ?? '')
}

function cookieToken(res: InjectResult): string {
  const match = /refresh_token=([^;]+)/.exec(header(res, 'set-cookie'))
  if (!match?.[1]) throw new Error('refresh token cookie missing')
  return decodeURIComponent(match[1])
}

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 1500)}`)
  }
}

async function loadWorkerDist(): Promise<WorkerDist> {
  const distDir = path.resolve(process.cwd(), 'apps/worker/dist')
  const dataJobs = (await import(pathToFileURL(path.join(distDir, 'data_jobs.js')).href)) as {
    processDataJob: WorkerDist['processDataJob']
  }
  const archive = (await import(pathToFileURL(path.join(distDir, 'backup_archive.js')).href)) as {
    readSafeZipEntries: WorkerDist['readSafeZipEntries']
    buildExportArchive: WorkerDist['buildExportArchive']
  }
  const cleanup = (await import(
    pathToFileURL(path.join(distDir, 'conversation_cleanup.js')).href
  )) as {
    cleanupExpiredAuditLogs: WorkerDist['cleanupExpiredAuditLogs']
  }
  const cleanupJobs = (await import(pathToFileURL(path.join(distDir, 'cleanup_jobs.js')).href)) as {
    processCleanupJobs: WorkerDist['processCleanupJobs']
  }
  return { ...dataJobs, ...archive, ...cleanup, ...cleanupJobs }
}

describe.skipIf(!enabled)(
  'complete export/import, business data clear and audit retention integration',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = `${ARCHIVE_ID_PREFIX}${Date.now().toString(36)}`
    const ipBase = Math.floor(Math.random() * 60) + 180
    const emails: string[] = []
    const ips: string[] = []
    const refreshTokens: string[] = []
    const userIds: string[] = []
    let seq = 0
    let runtime: ApiRuntime
    let instance: TestInstance
    let adminPool: pg.Pool
    let workerPool: pg.Pool
    let maintenancePool: pg.Pool
    let redis: Redis
    let storage: ObjectStorage
    let worker: WorkerDist

    const nextEmail = (tag: string): string => {
      seq += 1
      const email = `m410_${tag}_${stamp}_${seq}@example.test`
      emails.push(email)
      return email
    }

    const nextIp = (): string => {
      const ip = `198.51.100.${((ipBase + ips.length) % 240) + 1}`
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

    const sendCode = async (email: string, ip: string): Promise<string> => {
      const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
      await redis.del(`auth:rl:cooldown:${hash}`)
      const res = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip })
      expectStatus(res, 200)
      const code = capture.lastCodeFor(email, 'login')
      if (!code) throw new Error('captured verification code missing')
      return code
    }

    const sendClearBusinessCode = async (
      email: string,
      token: string,
      ip: string,
    ): Promise<string> => {
      const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
      await redis.del(`auth:rl:cooldown:clear_business:${hash}`)
      const res = await api(
        'POST',
        '/v1/me/email-code',
        token,
        {
          purpose: 'clear_business',
        },
        {},
        ip,
      )
      expectStatus(res, 200)
      const code = capture.lastCodeFor(email, 'clear_business')
      if (!code) throw new Error('captured clear_business code missing')
      return code
    }

    const login = async (
      email: string,
      ip: string,
    ): Promise<VerifyBody & { refreshToken: string }> => {
      const code = await sendCode(email, ip)
      const verify = await inject('POST', '/v1/auth/email/verify', {
        payload: { email, code, ...TERMS },
        ip,
      })
      expectStatus(verify, 200)
      const body = verify.json() as VerifyBody
      const refreshToken = cookieToken(verify)
      refreshTokens.push(refreshToken)
      userIds.push(body.user.id)
      return { ...body, refreshToken }
    }

    const api = (
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT',
      url: string,
      token: string,
      payload?: unknown,
      extraHeaders: Record<string, string> = {},
      ip?: string,
    ) =>
      inject(method, url, {
        payload,
        ip,
        headers: { authorization: `Bearer ${token}`, ...extraHeaders },
      })

    const runJob = async (jobId: string, userId: string) => {
      const result = await worker.processDataJob({
        pool: workerPool,
        maintenancePool,
        storage,
        jobId,
        userId,
      })
      if (!result.processed) {
        const row = await adminPool.query<{
          error_code: string | null
          error_message: string | null
        }>('SELECT error_code, error_message FROM async_jobs WHERE id = $1', [jobId])
        throw new Error(
          `worker did not process job ${jobId}: ${result.reason} (${row.rows[0]?.error_code}: ${row.rows[0]?.error_message})`,
        )
      }
      return result
    }

    const createBackupFile = async (
      userId: string,
      bytes: Buffer,
      originalName: string,
    ): Promise<string> => {
      const fileId = randomUUID()
      const objectKey = `${userId}/backup/${fileId}`
      await storage.putBytes(objectKey, bytes, 'application/zip')
      await adminPool.query(
        `INSERT INTO files
          (id, user_id, purpose, status, object_key, original_name, ext, mime, size_bytes, sha256, expires_at)
         VALUES ($1, $2, 'backup', 'ready', $3, $4, 'zip', 'application/zip', $5, $6, now() + interval '24 hours')`,
        [fileId, userId, objectKey, originalName, bytes.length, sha256Hex(bytes)],
      )
      return fileId
    }

    const createProviderAndModels = async (token: string, suffix: string) => {
      const providerRes = await api('POST', '/v1/providers', token, {
        vendor_option: 'deepseek',
        api_key: API_KEY,
        verify: false,
      })
      expectStatus(providerRes, 201)
      const providerId = (providerRes.json() as { id: string }).id
      await adminPool.query(
        `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
        [providerId],
      )
      const embeddingRes = await api('POST', '/v1/models', token, {
        name: `m410-embed-${stamp}-${suffix}`,
        provider_id: providerId,
        model_key: 'text-embedding-3-small',
        type: 'embedding',
        embedding_dim: 1024,
      })
      expectStatus(embeddingRes, 201)
      const chatRes = await api('POST', '/v1/models', token, {
        name: `m410-chat-${stamp}-${suffix}`,
        provider_id: providerId,
        model_key: 'deepseek-flash',
        type: 'chat',
      })
      expectStatus(chatRes, 201)
      return {
        providerId,
        embeddingId: (embeddingRes.json() as { id: string }).id,
        embeddingName: `m410-embed-${stamp}-${suffix}`,
        chatId: (chatRes.json() as { id: string }).id,
        chatName: `m410-chat-${stamp}-${suffix}`,
      }
    }

    const patchSettings = async (
      token: string,
      patch: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      const current = await api('GET', '/v1/settings', token)
      expectStatus(current, 200)
      const version = (current.json() as { version: number }).version
      const patched = await api('PATCH', '/v1/settings', token, patch, {
        'if-match': String(version),
      })
      expectStatus(patched, 200)
      return patched.json() as Record<string, unknown>
    }

    beforeAll(async () => {
      runtime = await createApp({ mailProvider: capture })
      instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
      await instance.ready()
      const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
      adminPool = new Pool({ connectionString: adminUrl, max: 6 })
      workerPool = new Pool({ connectionString: runtime.config.DATABASE_URL, max: 6 })
      maintenancePool = new Pool({
        connectionString: process.env.MAINTENANCE_DATABASE_URL ?? adminUrl,
        max: 4,
      })
      redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })
      storage = new ObjectStorage({
        endpoint: runtime.config.S3_ENDPOINT,
        bucket: runtime.config.S3_BUCKET,
        region: runtime.config.S3_REGION,
        forcePathStyle: runtime.config.S3_FORCE_PATH_STYLE,
        accessKeyId: runtime.config.S3_ACCESS_KEY_ID,
        secretAccessKey: runtime.config.S3_SECRET_ACCESS_KEY,
      })
      await storage.ensureBucket()
      worker = await loadWorkerDist()
    }, 30_000)

    afterAll(async () => {
      if (adminPool) {
        if (userIds.length > 0) {
          const files = await adminPool
            .query<{ object_key: string }>(
              'SELECT object_key FROM files WHERE user_id = ANY($1::uuid[])',
              [userIds],
            )
            .catch(() => ({ rows: [] as Array<{ object_key: string }> }))
          for (const file of files.rows) {
            await storage?.deleteObject(file.object_key).catch(() => undefined)
          }
          const cleanup = await adminPool
            .query<{ object_key: string | null }>(
              `SELECT object_key FROM cleanup_jobs
               WHERE user_id = ANY($1::uuid[]) AND object_key IS NOT NULL`,
              [userIds],
            )
            .catch(() => ({ rows: [] as Array<{ object_key: string | null }> }))
          for (const row of cleanup.rows) {
            if (row.object_key) await storage?.deleteObject(row.object_key).catch(() => undefined)
          }
          await adminPool
            .query('DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])', [userIds])
            .catch(() => undefined)
          await adminPool
            .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
            .catch(() => undefined)
        }
      }
      if (redis && runtime) {
        const key = runtime.config.EMAIL_HMAC_KEY
        for (const email of emails) {
          const hash = hashEmail(email, key).toString('hex')
          await redis
            .del(
              `auth:code:${hash}`,
              `auth:lock:${hash}`,
              `auth:code:clear_business:${hash}`,
              `auth:lock:clear_business:${hash}`,
              `auth:rl:cooldown:${hash}`,
              `auth:rl:email:hour:${hash}`,
              `auth:rl:email:day:${hash}`,
            )
            .catch(() => undefined)
        }
        for (const ip of ips) {
          const hash = hashValueHex(ip, key, 'ip')
          await redis
            .del(`auth:rl:ip:hour:${hash}`, `auth:rl:ip:day:${hash}`)
            .catch(() => undefined)
        }
        for (const token of refreshTokens) {
          await redis.del(`auth:refresh:used:${sha256Hex(token)}`).catch(() => undefined)
        }
      }
      await redis?.quit().catch(() => undefined)
      await maintenancePool?.end().catch(() => undefined)
      await workerPool?.end().catch(() => undefined)
      await adminPool?.end().catch(() => undefined)
      await runtime?.close().catch(() => undefined)
    })

    it('exports complete archive without secrets and imports it with new ids and safe normalization', async () => {
      const ipA = nextIp()
      const emailA = nextEmail('full-a')
      const emailB = nextEmail('full-b')
      const userA = await login(emailA, ipA)
      const userB = await login(emailB, nextIp())
      const tokenA = userA.access_token
      const tokenB = userB.access_token
      const modelsA = await createProviderAndModels(tokenA, 'a')
      await createProviderAndModels(tokenB, 'a')

      await patchSettings(tokenA, {
        global_instructions: `全局指令-${stamp}`,
        audit_retention_days: 365,
      })
      const memoryContent = `导出记忆-${stamp}`
      expectStatus(
        await api('POST', '/v1/settings/memories', tokenA, { content: memoryContent }),
        201,
      )

      const projectName = `导出项目-${stamp}`
      const projectRes = await api('POST', '/v1/projects', tokenA, {
        name: projectName,
        description: '完整导出项目',
      })
      expectStatus(projectRes, 201)
      const projectId = (projectRes.json() as { id: string }).id
      await adminPool.query(
        `INSERT INTO project_memories (user_id, project_id, content) VALUES ($1, $2, $3)`,
        [userA.user.id, projectId, `项目记忆-${stamp}`],
      )

      const folderRes = await api('POST', '/v1/kb-folders', tokenA, { name: `导出文件夹-${stamp}` })
      expectStatus(folderRes, 201)
      const folderId = (folderRes.json() as { id: string }).id
      const kbName = `导出知识库-${stamp}`
      const kbRes = await api('POST', '/v1/knowledge-bases', tokenA, {
        name: kbName,
        description: '带原始文件与分块的知识库',
        embedding_model_id: modelsA.embeddingId,
      })
      expectStatus(kbRes, 201)
      const kbId = (kbRes.json() as { id: string }).id
      await adminPool.query('UPDATE knowledge_bases SET folder_id = $2 WHERE id = $1', [
        kbId,
        folderId,
      ])
      await adminPool.query(
        `INSERT INTO project_kbs (project_id, kb_id, user_id) VALUES ($1, $2, $3)`,
        [projectId, kbId, userA.user.id],
      )

      // KB document with original file + chunk, and a second text-only document
      const originalContent = `原始文件正文 unique-original-${stamp}`
      const originalFileId = randomUUID()
      const originalObjectKey = `${userA.user.id}/kb/${originalFileId}`
      const originalBytes = Buffer.from(originalContent, 'utf8')
      await storage.putBytes(originalObjectKey, originalBytes, 'text/markdown')
      await adminPool.query(
        `INSERT INTO files
          (id, user_id, purpose, status, object_key, original_name, ext, mime, size_bytes, sha256)
         VALUES ($1, $2, 'kb_document', 'ready', $3, $4, 'md', 'text/markdown', $5, $6)`,
        [
          originalFileId,
          userA.user.id,
          originalObjectKey,
          `原始资料-${stamp}.md`,
          originalBytes.length,
          sha256Hex(originalBytes),
        ],
      )
      const kbDocRes = await adminPool.query<{ id: string }>(
        `INSERT INTO kb_documents
          (user_id, kb_id, file_id, name, source_type, size_bytes, status, enabled, chunk_mode, chunk_count, char_count)
         VALUES ($1, $2, $3, $4, 'upload', $5, 'indexed', true, 'auto', 1, $6)
         RETURNING id`,
        [
          userA.user.id,
          kbId,
          originalFileId,
          `原始资料-${stamp}.md`,
          originalBytes.length,
          originalContent.length,
        ],
      )
      const kbDocId = kbDocRes.rows[0]!.id
      await adminPool.query(
        `INSERT INTO kb_chunks
          (user_id, kb_id, document_id, generation, seq, content, token_count, enabled,
           embedding_model_id, embedding_dim, embedding, metadata, search_tsv)
         VALUES ($1, $2, $3, 1, 1, $4, 8, true, $5, 4, '[0,0,0,0]'::vector, '{"heading":"概述"}'::jsonb,
                 to_tsvector('simple', $4))`,
        [userA.user.id, kbId, kbDocId, originalContent, modelsA.embeddingId],
      )
      const textDocContent = `纯分块文档内容-${stamp}`
      const textDocRes = await adminPool.query<{ id: string }>(
        `INSERT INTO kb_documents
          (user_id, kb_id, name, source_type, size_bytes, status, enabled, chunk_mode, chunk_count, char_count)
         VALUES ($1, $2, $3, 'blank', $4, 'indexed', true, 'auto', 1, $5)
         RETURNING id`,
        [
          userA.user.id,
          kbId,
          `分块文档-${stamp}.md`,
          Buffer.byteLength(textDocContent),
          textDocContent.length,
        ],
      )
      const textDocId = textDocRes.rows[0]!.id
      await adminPool.query(
        `INSERT INTO kb_chunks
          (user_id, kb_id, document_id, generation, seq, content, token_count, enabled,
           embedding_model_id, embedding_dim, embedding, search_tsv)
         VALUES ($1, $2, $3, 1, 1, $4, 8, true, $5, 4, '[0,0,0,0]'::vector,
                 to_tsvector('simple', $4))`,
        [userA.user.id, kbId, textDocId, textDocContent, modelsA.embeddingId],
      )

      // project file that should be skipped on import
      const projectFileId = randomUUID()
      const projectObjectKey = `${userA.user.id}/project/${projectFileId}`
      const projectFileBody = Buffer.from('project file body', 'utf8')
      await storage.putBytes(projectObjectKey, projectFileBody, 'text/plain')
      await adminPool.query(
        `INSERT INTO files
          (id, user_id, purpose, status, object_key, original_name, ext, mime, size_bytes, sha256)
         VALUES ($1, $2, 'project_file', 'ready', $3, '项目资料.txt', 'txt', 'text/plain', $4, $5)`,
        [
          projectFileId,
          userA.user.id,
          projectObjectKey,
          projectFileBody.length,
          sha256Hex(projectFileBody),
        ],
      )
      await adminPool.query(
        `INSERT INTO project_files
          (user_id, project_id, file_id, name, ext, size_bytes, excerpt, readable)
         VALUES ($1, $2, $3, '项目资料.txt', 'txt', $4, 'project file body', true)`,
        [userA.user.id, projectId, projectFileId, projectFileBody.length],
      )

      const promptRes = await api('POST', '/v1/resources', tokenA, {
        type: 'prompt',
        name: `导出提示词-${stamp}`,
        content: '请先给出结论，再给出依据。',
      })
      expectStatus(promptRes, 201)
      const promptId = (promptRes.json() as { id: string }).id
      const skillRes = await api('POST', '/v1/resources', tokenA, {
        type: 'skill',
        name: `导出技能-${stamp}`,
        content: '步骤一：读取资料；步骤二：输出摘要。',
      })
      expectStatus(skillRes, 201)
      const skillId = (skillRes.json() as { id: string }).id
      const exportToolSecret = `export-tool-secret-${stamp}`
      const toolRes = await api('POST', '/v1/resources', tokenA, {
        type: 'tool',
        name: `导出工具-${stamp}`,
        description: '外部工具',
        tool_kind: 'custom',
        source_type: 'manual',
        base_url: 'https://api.example.com',
        auth: {
          type: 'api_key',
          location: 'header',
          key_name: 'X-API-Key',
          value: exportToolSecret,
        },
        tools: [
          {
            name: 'get_weather',
            description: '查询天气',
            method: 'GET',
            path: '/weather',
            parameters_schema: { type: 'object', properties: {} },
          },
        ],
      })
      expectStatus(toolRes, 201)
      const mcpRes = await api('POST', '/v1/resources', tokenA, {
        type: 'mcp',
        name: `导出MCP-${stamp}`,
        description: '外部 MCP 服务',
        transport: 'streamable_http',
        url: 'https://mcp.example.com/mcp',
        auth: { type: 'none' },
      })
      expectStatus(mcpRes, 201)
      expect((mcpRes.json() as { id: string }).id).toBeTruthy()

      const agentRes = await api('POST', '/v1/agents', tokenA, {
        name: `导出智能体-${stamp}`,
        description: '导出用智能体',
        prompt_id: promptId,
      })
      expectStatus(agentRes, 201)
      const agentId = (agentRes.json() as { id: string }).id
      expectStatus(
        await api('PATCH', `/v1/agents/${agentId}`, tokenA, {
          model_id: modelsA.chatId,
          kb_ids: [kbId],
          skill_ids: [skillId],
        }),
        200,
      )

      const todoRes = await api('POST', '/v1/todos', tokenA, {
        title: `导出待办-${stamp}`,
        project_id: projectId,
        subtasks: [
          { title: '子任务一', done: true },
          { title: '子任务二', done: false },
        ],
      })
      expectStatus(todoRes, 201)

      const taskRes = await api('POST', '/v1/scheduled-tasks', tokenA, {
        name: `导出任务-${stamp}`.slice(0, 30),
        schedule_preset: 'daily_0830',
        prompt: '每日生成项目简报',
        project_id: projectId,
        agent_id: agentId,
      })
      expectStatus(taskRes, 201)
      const taskId = (taskRes.json() as { id: string }).id
      await adminPool.query(
        `INSERT INTO task_runs
          (user_id, task_id, status, trigger, attempt, idempotency_key, scheduled_for,
           queued_at, started_at, finished_at, summary)
         VALUES ($1, $2, 'succeeded', 'schedule', 1, $3, now(), now(), now(), now(), '运行成功')`,
        [userA.user.id, taskId, `run-${stamp}`],
      )

      const artifactRes = await api('POST', '/v1/artifacts', tokenA, {
        name: `导出成果-${stamp}.md`,
        content: '第一版成果内容',
        project_id: projectId,
      })
      expectStatus(artifactRes, 201)
      const artifactId = (artifactRes.json() as { id: string }).id
      expectStatus(
        await api(
          'PATCH',
          `/v1/artifacts/${artifactId}`,
          tokenA,
          { content: '第二版成果内容' },
          {},
          ipA,
        ),
        200,
      )

      const convId = randomUUID()
      const userMsgId = randomUUID()
      const assistantMsgId = randomUUID()
      await adminPool.query(
        `INSERT INTO conversations (id, user_id, project_id, agent_id, title, status, kb_ids)
         VALUES ($1, $2, $3, $4, $5, 'replying', $6::uuid[])`,
        [convId, userA.user.id, projectId, agentId, `导出对话-${stamp}`, [kbId]],
      )
      await adminPool.query(
        `INSERT INTO messages
          (id, user_id, conversation_id, role, content, status, attachments, citations, run_steps,
           usage_estimated, attempt)
         VALUES ($1, $2, $3, 'user', $4, 'complete', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, false, 1)`,
        [userMsgId, userA.user.id, convId, '请依据资料回答'],
      )
      await adminPool.query(
        `INSERT INTO messages
          (id, user_id, conversation_id, role, content, status, finish_reason, attachments,
           citations, run_steps, usage_estimated, attempt)
         VALUES ($1, $2, $3, 'assistant', $4, 'streaming', 'stop', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, false, 1)`,
        [assistantMsgId, userA.user.id, convId, '依据资料的回答'],
      )
      await adminPool.query(
        `INSERT INTO message_citations
          (user_id, message_id, ref_index, kb_id, kb_name, doc_id, doc_name, chunk_id,
           chunk_seq, score, excerpt)
         VALUES ($1, $2, 1, $3, $4, $5, $6, (SELECT id FROM kb_chunks WHERE document_id = $7 LIMIT 1),
                 1, 0.92, $8)`,
        [
          userA.user.id,
          assistantMsgId,
          kbId,
          kbName,
          kbDocId,
          `原始资料-${stamp}.md`,
          kbDocId,
          originalContent,
        ],
      )
      await adminPool.query(
        `INSERT INTO tool_calls
          (user_id, conversation_id, message_id, source, tool_name, risk_level, status,
           arguments_hash, duration_ms)
         VALUES ($1, $2, $3, 'builtin', 'calculator', 'read_only', 'succeeded', $4, 12)`,
        [userA.user.id, convId, assistantMsgId, sha256Hex('{"x":1}')],
      )
      await adminPool.query(
        `UPDATE task_runs SET conversation_id = $2, artifact_id = $3
         WHERE user_id = $1 AND idempotency_key = $4`,
        [userA.user.id, convId, artifactId, `run-${stamp}`],
      )
      await adminPool.query(
        `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
         VALUES ($1, '安全', 'secret_probe', 'sensitive-audit-target', 'success', 'req-secret-probe', '{"token":"NOT_FOR_EXPORT"}')`,
        [userA.user.id],
      )

      // B already has a project, KB and memory with same names/content to exercise suffix + dedupe
      const bModels = (await api('GET', '/v1/models', tokenB)).json() as {
        items: Array<{ id: string; name: string; type: string }>
      }
      const bEmbedding = bModels.items.find((m) => m.type === 'embedding')
      const bChat = bModels.items.find((m) => m.type === 'chat')
      expect(bEmbedding).toBeTruthy()
      expect(bChat).toBeTruthy()
      expectStatus(await api('POST', '/v1/projects', tokenB, { name: projectName }), 201)
      expectStatus(
        await api('POST', '/v1/knowledge-bases', tokenB, {
          name: kbName,
          embedding_model_id: bEmbedding!.id,
        }),
        201,
      )
      expectStatus(
        await api('POST', '/v1/settings/memories', tokenB, { content: memoryContent }),
        201,
      )

      // Validation: KB ids require knowledge_base type; unknown fields rejected
      const badKbSelection = await api(
        'POST',
        '/v1/exports',
        tokenA,
        { types: ['user_data'], knowledge_base_ids: [kbId] },
        { 'idempotency-key': `bad-kb-${stamp}` },
      )
      expectStatus(badKbSelection, 400)
      expect((badKbSelection.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR')
      const badExtra = await api(
        'POST',
        '/v1/exports',
        tokenA,
        { types: ['user_data'], include_original_files: true, extra: true },
        { 'idempotency-key': `bad-extra-${stamp}` },
      )
      expectStatus(badExtra, 400)

      const exportRes = await api(
        'POST',
        '/v1/exports',
        tokenA,
        { types: ['user_data'], include_original_files: true },
        { 'idempotency-key': `full-export-${stamp}` },
      )
      expectStatus(exportRes, 202)
      const exportJob = exportRes.json() as JobBody
      expect(exportJob).toMatchObject({ type: 'user_export', status: 'queued' })
      await runJob(exportJob.id, userA.user.id)
      const exportDone = (await api('GET', `/v1/jobs/${exportJob.id}`, tokenA)).json() as JobBody
      expect(exportDone.status).toBe('succeeded')
      expect(exportDone.result).toMatchObject({
        job_type: 'user_export',
        expired: false,
      })
      expect(JSON.stringify(exportDone)).not.toContain(API_KEY)
      expect(JSON.stringify(exportDone)).not.toContain('credential')
      const exportUrl = String(exportDone.result?.download_url)
      const zipResponse = await fetch(exportUrl)
      expect(zipResponse.status).toBe(200)
      const zipBuffer = Buffer.from(await zipResponse.arrayBuffer())
      const entries = await worker.readSafeZipEntries(zipBuffer)
      const names = entries.map((e) => e.name)
      expect(names).toEqual(
        expect.arrayContaining([
          'manifest.json',
          'account.json',
          'settings.json',
          'memories.json',
          'projects.json',
          'todos.json',
          'scheduled_tasks.json',
          'task_runs.json',
          'artifacts.json',
          'agents.json',
          'resources.json',
          'knowledge_bases.json',
          `artifacts/${artifactId}.md`,
          `conversations/${convId}.json`,
          `knowledge_bases/${kbId}.json`,
          expect.stringMatching(new RegExp(`^knowledge_bases/${kbId}/files/${kbDocId}\\.md$`)),
        ]),
      )
      const allArchiveText = entries.map((e) => e.data.toString('utf8')).join('\n')
      expect(allArchiveText).not.toContain(API_KEY)
      expect(allArchiveText).not.toContain('credential_ciphertext')
      expect(allArchiveText).not.toContain('sensitive-audit-target')
      expect(allArchiveText).not.toContain('NOT_FOR_EXPORT')
      const manifest = JSON.parse(
        entries.find((e) => e.name === 'manifest.json')!.data.toString('utf8'),
      ) as { schema_version: number; bundle_id: string; counts: Record<string, number> }
      expect(manifest.schema_version).toBe(1)
      expect(manifest.counts).toMatchObject({
        account: 1,
        memories: 1,
        projects: 1,
        todos: 1,
        scheduled_tasks: 1,
        task_runs: 1,
        artifacts: 1,
        agents: 1,
        resources: 4,
        knowledge_bases: 1,
        kb_folders: 1,
        documents: 2,
        chunks: 2,
        conversations: 1,
        messages: 2,
      })
      expect(manifest.counts.original_files ?? 0).toBe(1)
      const exportedResources = JSON.parse(
        entries.find((e) => e.name === 'resources.json')!.data.toString('utf8'),
      ) as
        | { items?: Array<{ name: string; content: string | null }> }
        | Array<{ name: string; content: string | null }>
      const resourceItems = Array.isArray(exportedResources)
        ? exportedResources
        : (exportedResources.items ?? [])
      const exportedTool = resourceItems.find((r) => r.name === `导出工具-${stamp}`) as
        | {
            content: string | null
            tool?: {
              kind: string
              base_url: string
              auth_type: string
              auth_key_name: string
              tool_definitions: Array<{ name: string }>
            }
          }
        | undefined
      expect(exportedTool?.content).toBeNull()
      expect(exportedTool?.tool).toMatchObject({
        kind: 'custom',
        base_url: 'https://api.example.com',
        auth_type: 'api_key',
        auth_key_name: 'X-API-Key',
        tool_definitions: [{ name: 'get_weather' }],
      })
      expect(JSON.stringify(resourceItems)).not.toContain(exportToolSecret)
      const exportedMcp = resourceItems.find((r) => r.name === `导出MCP-${stamp}`) as
        | {
            content: string | null
            mcp?: {
              transport: string
              endpoint_url: string
              auth_type: string
              tools: unknown[]
            }
          }
        | undefined
      expect(exportedMcp?.content).toBeNull()
      expect(exportedMcp?.mcp).toMatchObject({
        transport: 'streamable_http',
        endpoint_url: 'https://mcp.example.com/mcp',
        auth_type: 'none',
        tools: [],
      })
      const conversationFile = JSON.parse(
        entries.find((e) => e.name === `conversations/${convId}.json`)!.data.toString('utf8'),
      ) as {
        conversation: { status: string }
        messages: Array<{ role: string; status: string; citation_rows: unknown[] }>
        tool_calls: Array<{ tool_name: string; arguments_hash: string }>
      }
      expect(conversationFile.conversation.status).toBe('idle')
      expect(conversationFile.messages.find((m) => m.role === 'assistant')?.status).toBe('stopped')
      expect(conversationFile.tool_calls[0]).toMatchObject({ tool_name: 'calculator' })
      expect(JSON.stringify(conversationFile.tool_calls)).not.toContain('arguments_redacted')

      // Import into B via API + worker
      const importFileId = await createBackupFile(
        userB.user.id,
        zipBuffer,
        `full-backup-${stamp}.zip`,
      )
      const importRes = await api(
        'POST',
        '/v1/imports',
        tokenB,
        { file_id: importFileId },
        { 'idempotency-key': `import-full-${stamp}` },
      )
      expectStatus(importRes, 202)
      const importJob = importRes.json() as JobBody
      expect(importJob.type).toBe('backup_import')
      await runJob(importJob.id, userB.user.id)
      const importDone = (await api('GET', `/v1/jobs/${importJob.id}`, tokenB)).json() as JobBody
      expect(importDone.status).toBe('succeeded')
      const importResult = importDone.result as {
        bundle_id: string
        duplicate_bundle: boolean
        imported_counts: Record<string, number>
        skipped_duplicates: number
        skipped: Record<string, number>
        warnings: string[]
        notes: string[]
      }
      expect(importResult.bundle_id).toBe(manifest.bundle_id)
      expect(importResult.duplicate_bundle).toBe(false)
      expect(importResult.skipped_duplicates).toBe(1)
      expect(importResult.skipped).toMatchObject({ project_files: 1 })
      expect(importResult.warnings).toEqual(expect.arrayContaining(['project_files_excluded']))
      expect(importResult.imported_counts).toMatchObject({
        projects: 1,
        project_memories: 1,
        todos: 1,
        todo_subtasks: 2,
        scheduled_tasks: 1,
        task_runs: 1,
        artifacts: 1,
        artifact_versions: 2,
        agents: 1,
        resources: 4,
        knowledge_bases: 1,
        kb_documents: 2,
        conversations: 1,
        messages: 2,
        message_citations: 1,
      })

      const bProjects = await adminPool.query<{ id: string; name: string }>(
        `SELECT id, name FROM projects WHERE user_id = $1 ORDER BY created_at ASC`,
        [userB.user.id],
      )
      const importedProject = bProjects.rows.find((p) => p.name === `${projectName}（导入）`)
      expect(importedProject).toBeTruthy()
      const bKbs = await adminPool.query<{ id: string; name: string; embedding_model_id: string }>(
        `SELECT id, name, embedding_model_id FROM knowledge_bases WHERE user_id = $1 ORDER BY created_at ASC`,
        [userB.user.id],
      )
      const importedKb = bKbs.rows.find((k) => k.name === `${kbName}（导入）`)
      expect(importedKb).toBeTruthy()
      expect(importedKb?.embedding_model_id).toBe(bEmbedding!.id)
      const bResources = await adminPool.query<{
        id: string
        type: string
        name: string
        status: string
      }>(`SELECT id, type, name, status FROM resources WHERE user_id = $1`, [userB.user.id])
      const importedTool = bResources.rows.find((r) => r.type === 'tool')
      expect(importedTool?.status).toBe('disabled')
      const importedToolExt = await adminPool.query<{
        kind: string
        base_url: string
        auth_type: string
        tool_definitions: Array<{ name: string }>
      }>(
        `SELECT kind::text AS kind, base_url, auth_type::text AS auth_type, tool_definitions
         FROM tools WHERE resource_id = $1 AND user_id = $2`,
        [importedTool?.id, userB.user.id],
      )
      expect(importedToolExt.rows[0]).toMatchObject({
        kind: 'custom',
        base_url: 'https://api.example.com',
        auth_type: 'api_key',
        tool_definitions: [{ name: 'get_weather' }],
      })
      const importedMcp = bResources.rows.find((r) => r.type === 'mcp')
      expect(importedMcp?.status).toBe('enabled')
      const importedMcpExt = await adminPool.query<{
        transport: string
        endpoint_url: string
        connection_status: string
        oauth_status: string
      }>(
        `SELECT transport::text AS transport, endpoint_url,
                connection_status::text AS connection_status, oauth_status::text AS oauth_status
         FROM mcp_servers WHERE resource_id = $1 AND user_id = $2`,
        [importedMcp?.id, userB.user.id],
      )
      expect(importedMcpExt.rows[0]).toEqual({
        transport: 'streamable_http',
        endpoint_url: 'https://mcp.example.com/mcp',
        connection_status: 'pending',
        oauth_status: 'not_required',
      })
      const importedCreds = await adminPool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM integration_credentials WHERE user_id = $1`,
        [userB.user.id],
      )
      expect(importedCreds.rows[0]?.total).toBe('0')
      expect(bResources.rows.find((r) => r.type === 'skill')?.status).toBe('enabled')
      const bPrompt = bResources.rows.find((r) => r.type === 'prompt')
      expect(bPrompt).toBeTruthy()

      const bAgent = await adminPool.query<{
        id: string
        name: string
        prompt_id: string | null
        kb_ids: string[]
        skill_ids: string[]
        model_id: string | null
      }>(`SELECT id, name, prompt_id, kb_ids, skill_ids, model_id FROM agents WHERE user_id = $1`, [
        userB.user.id,
      ])
      expect(bAgent.rows[0]).toMatchObject({
        name: `导出智能体-${stamp}`,
        prompt_id: bPrompt?.id,
        kb_ids: [importedKb!.id],
      })
      expect(bAgent.rows[0]?.skill_ids).toHaveLength(1)
      expect(bAgent.rows[0]?.model_id).toBe(bChat!.id)

      const bTask = await adminPool.query<{
        id: string
        name: string
        status: string
        next_run_at: Date | null
        project_id: string | null
        agent_id: string | null
      }>(
        `SELECT id, name, status, next_run_at, project_id, agent_id FROM scheduled_tasks WHERE user_id = $1`,
        [userB.user.id],
      )
      expect(bTask.rows[0]).toMatchObject({
        status: 'paused',
        next_run_at: null,
        project_id: importedProject!.id,
        agent_id: bAgent.rows[0]!.id,
      })
      const bRun = await adminPool.query<{
        status: string
        idempotency_key: string
        task_id: string
        conversation_id: string | null
        artifact_id: string | null
      }>(
        `SELECT status, idempotency_key, task_id, conversation_id, artifact_id FROM task_runs WHERE user_id = $1`,
        [userB.user.id],
      )
      expect(bRun.rows[0]).toMatchObject({ status: 'succeeded', task_id: bTask.rows[0]!.id })
      expect(bRun.rows[0]?.conversation_id).toBeTruthy()
      expect(bRun.rows[0]?.artifact_id).toBeTruthy()

      const bConv = await adminPool.query<{
        id: string
        status: string
        project_id: string | null
        agent_id: string | null
        kb_ids: string[]
      }>(`SELECT id, status, project_id, agent_id, kb_ids FROM conversations WHERE user_id = $1`, [
        userB.user.id,
      ])
      expect(bConv.rows[0]).toMatchObject({
        status: 'idle',
        project_id: importedProject!.id,
        agent_id: bAgent.rows[0]!.id,
        kb_ids: [importedKb!.id],
      })
      expect(bConv.rows[0]!.id).not.toBe(convId)
      const bMsgs = await adminPool.query<{ id: string; role: string; status: string }>(
        `SELECT id, role, status FROM messages WHERE user_id = $1 ORDER BY created_at ASC`,
        [userB.user.id],
      )
      expect(bMsgs.rows).toHaveLength(2)
      expect(bMsgs.rows.find((m) => m.role === 'assistant')?.status).toBe('stopped')
      const bCitations = await adminPool.query<{
        kb_id: string | null
        doc_id: string | null
        chunk_id: string | null
        ref_index: number
        excerpt: string
      }>(
        `SELECT kb_id, doc_id, chunk_id, ref_index, excerpt FROM message_citations WHERE user_id = $1`,
        [userB.user.id],
      )
      expect(bCitations.rows[0]).toMatchObject({
        kb_id: importedKb!.id,
        doc_id: null,
        chunk_id: null,
        ref_index: 1,
      })
      const bToolCalls = await adminPool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM tool_calls WHERE user_id = $1`,
        [userB.user.id],
      )
      expect(bToolCalls.rows[0]?.total).toBe('0')

      const bDocs = await adminPool.query<{
        id: string
        name: string
        source_type: string
        status: string
        file_id: string | null
      }>(
        `SELECT id, name, source_type, status, file_id FROM kb_documents WHERE user_id = $1 ORDER BY created_at ASC`,
        [userB.user.id],
      )
      expect(bDocs.rows).toHaveLength(2)
      expect(
        bDocs.rows.every((d) => d.status === 'pending' && d.source_type === 'backup_import'),
      ).toBe(true)
      const bKbJobs = await adminPool.query<{
        type: string
        status: string
        payload: { document_id: string }
      }>(`SELECT type, status, payload FROM async_jobs WHERE user_id = $1 AND type = 'kb_ingest'`, [
        userB.user.id,
      ])
      expect(bKbJobs.rows).toHaveLength(2)
      expect(bKbJobs.rows.every((j) => j.status === 'queued' || j.status === 'running')).toBe(true)
      const bOutbox = await adminPool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM outbox WHERE aggregate_id = ANY($1::uuid[])`,
        [bDocs.rows.map((d) => d.id)],
      )
      expect(bOutbox.rows[0]?.total).toBe('2')
      const importedDocs = await adminPool.query<{ object_key: string }>(
        `SELECT f.object_key FROM files f JOIN kb_documents d ON d.file_id = f.id WHERE d.user_id = $1`,
        [userB.user.id],
      )
      for (const doc of importedDocs.rows) {
        const bytes = await storage.getBytes(doc.object_key)
        expect(bytes.length).toBeGreaterThan(0)
      }
      const bProjectKbs = await adminPool.query<{ kb_id: string }>(
        `SELECT kb_id FROM project_kbs WHERE project_id = $1 AND user_id = $2`,
        [importedProject!.id, userB.user.id],
      )
      expect(bProjectKbs.rows).toEqual([{ kb_id: importedKb!.id }])
      const bArtifacts = await adminPool.query<{ id: string; revision: number; name: string }>(
        `SELECT id, revision, name FROM artifacts WHERE user_id = $1`,
        [userB.user.id],
      )
      expect(bArtifacts.rows[0]).toMatchObject({
        revision: 2,
        name: `导出成果-${stamp}.md`,
      })
      const bVersions = await adminPool.query<{ revision: number }>(
        `SELECT revision FROM artifact_versions WHERE artifact_id = $1 ORDER BY revision ASC`,
        [bArtifacts.rows[0]!.id],
      )
      expect(bVersions.rows.map((v) => v.revision)).toEqual([1, 2])

      // Re-import same bundle: duplicate_bundle true, new names, no memory duplicates
      const secondFile = await createBackupFile(
        userB.user.id,
        zipBuffer,
        `full-backup-2-${stamp}.zip`,
      )
      const secondImport = await api(
        'POST',
        '/v1/imports',
        tokenB,
        { file_id: secondFile },
        { 'idempotency-key': `import-full-2-${stamp}` },
      )
      expectStatus(secondImport, 202)
      const secondJob = secondImport.json() as JobBody
      await runJob(secondJob.id, userB.user.id)
      const secondDone = (await api('GET', `/v1/jobs/${secondJob.id}`, tokenB)).json() as JobBody
      expect(secondDone.status).toBe('succeeded')
      const secondResult = secondDone.result as {
        duplicate_bundle: boolean
        imported_counts: Record<string, number>
        skipped_duplicates: number
        warnings: string[]
      }
      expect(secondResult.duplicate_bundle).toBe(true)
      expect(secondResult.warnings).toContain('duplicate_bundle')
      expect(secondResult.imported_counts.memories).toBe(0)
      expect(secondResult.skipped_duplicates).toBe(1)
      const namesAfter = await adminPool.query<{ name: string }>(
        `SELECT name FROM projects WHERE user_id = $1 ORDER BY created_at ASC`,
        [userB.user.id],
      )
      expect(namesAfter.rows.map((r) => r.name)).toEqual([
        projectName,
        `${projectName}（导入）`,
        `${projectName}（导入 2）`,
      ])

      // KB-only export with explicit knowledge base selection
      const kbOnly = await api(
        'POST',
        '/v1/exports',
        tokenA,
        { types: ['knowledge_base'], knowledge_base_ids: [kbId], include_original_files: false },
        { 'idempotency-key': `kb-only-${stamp}` },
      )
      expectStatus(kbOnly, 202)
      const kbJob = kbOnly.json() as JobBody
      expect(kbJob.type).toBe('kb_export')
      await runJob(kbJob.id, userA.user.id)
      const kbDone = (await api('GET', `/v1/jobs/${kbJob.id}`, tokenA)).json() as JobBody
      expect(kbDone.status).toBe('succeeded')
      const kbZip = Buffer.from(
        await (await fetch(String(kbDone.result?.download_url))).arrayBuffer(),
      )
      const kbEntries = await worker.readSafeZipEntries(kbZip)
      const kbNames = kbEntries.map((e) => e.name)
      expect(kbNames).toContain(`knowledge_bases/${kbId}.json`)
      expect(kbNames).not.toContain('projects.json')
      expect(kbNames).not.toContain('conversations.json')
      const kbMem = JSON.parse(
        kbEntries.find((e) => e.name === 'memories.json')!.data.toString('utf8'),
      ) as unknown[]
      expect(kbMem).toEqual({ schema_version: 1, items: [] })
    }, 90_000)

    it('accepts backup uploads end to end and rejects malformed or dangerous archives without partial import', async () => {
      const ip = nextIp()
      const user = await login(nextEmail('backup-guard'), ip)
      const token = user.access_token
      const projectName = `备份防护项目-${stamp}`
      const projectRes = await api('POST', '/v1/projects', token, { name: projectName })
      expectStatus(projectRes, 201)

      const countsFor = async () =>
        (
          await adminPool.query<{ projects: number; memories: number; files: number }>(
            `SELECT
               (SELECT count(*)::int FROM projects WHERE user_id = $1) AS projects,
               (SELECT count(*)::int FROM assistant_memories WHERE user_id = $1) AS memories,
               (SELECT count(*)::int FROM files WHERE user_id = $1) AS files`,
            [user.user.id],
          )
        ).rows[0]!
      expect(await countsFor()).toEqual({ projects: 1, memories: 0, files: 0 })

      const uploadBackup = async (
        name: string,
        content: Buffer,
        fileFirst = false,
      ): Promise<InjectResult> => {
        const boundary = `----backup${randomUUID().replaceAll('-', '')}`
        const purposePart = Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nbackup\r\n`,
        )
        const filePart = Buffer.concat([
          Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/zip\r\n\r\n`,
          ),
          content,
          Buffer.from('\r\n'),
        ])
        const chunks = fileFirst ? [filePart, purposePart] : [purposePart, filePart]
        chunks.push(Buffer.from(`--${boundary}--\r\n`))
        return inject('POST', '/v1/files', {
          payload: Buffer.concat(chunks),
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': `multipart/form-data; boundary=${boundary}`,
          },
          ip,
        })
      }

      const wrongExt = await uploadBackup('backup.txt', Buffer.from('PK\x03\x04notzip'))
      expectStatus(wrongExt, 400)
      expect((wrongExt.json() as ErrorBody).error).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ field: 'file', reason: 'unsupported_type' }],
      })
      const wrongSig = await uploadBackup('backup.zip', Buffer.from('not-a-zip'))
      expectStatus(wrongSig, 400)
      expect((wrongSig.json() as ErrorBody).error).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [{ field: 'file', reason: 'invalid_archive' }],
      })
      expect(await countsFor()).toEqual({ projects: 1, memories: 0, files: 0 })

      const dangerous = await worker.buildExportArchive({
        exportedAt: new Date(),
        account: { status: 'active', created_at: new Date().toISOString() },
        memories: [{ content: '<script>alert(1)</script>' }],
      })
      const uploaded = await uploadBackup('dangerous.zip', dangerous.buffer, true)
      expectStatus(uploaded, 201)
      const uploadedBody = uploaded.json() as {
        id: string
        name: string
        purpose: string
        size: number
        mime: string
      }
      expect(uploadedBody).toMatchObject({
        name: 'dangerous.zip',
        purpose: 'backup',
        size: dangerous.buffer.length,
        mime: 'application/zip',
      })
      const fileRow = await adminPool.query<{
        purpose: string
        status: string
        expires_at: Date
      }>(`SELECT purpose, status, expires_at FROM files WHERE id = $1`, [uploadedBody.id])
      expect(fileRow.rows[0]).toMatchObject({ purpose: 'backup', status: 'ready' })
      expect(
        Math.abs(new Date(fileRow.rows[0]!.expires_at).getTime() - (Date.now() + 24 * 3600 * 1000)),
      ).toBeLessThan(5 * 60_000)

      const foreignUser = await login(nextEmail('backup-foreign'), nextIp())
      const foreignImport = await api(
        'POST',
        '/v1/imports',
        foreignUser.access_token,
        { file_id: uploadedBody.id },
        { 'idempotency-key': `foreign-${stamp}` },
      )
      expectStatus(foreignImport, 404)

      const importRes = await api(
        'POST',
        '/v1/imports',
        token,
        { file_id: uploadedBody.id },
        { 'idempotency-key': `dangerous-${stamp}` },
      )
      expectStatus(importRes, 202)
      const importJob = importRes.json() as JobBody
      const processResult = await worker.processDataJob({
        pool: workerPool,
        maintenancePool,
        storage,
        jobId: importJob.id,
        userId: user.user.id,
      })
      expect(processResult).toMatchObject({
        processed: false,
        reason: 'failed',
        errorCode: 'IMPORT_DANGEROUS_CONTENT',
      })
      const failedJob = (await api('GET', `/v1/jobs/${importJob.id}`, token)).json() as JobBody
      expect(failedJob).toMatchObject({
        status: 'failed',
        error_code: 'IMPORT_DANGEROUS_CONTENT',
      })
      expect(await countsFor()).toEqual({ projects: 1, memories: 0, files: 1 })
      const importedProjects = await adminPool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM projects WHERE user_id = $1 AND name LIKE $2`,
        [user.user.id, `%${projectName}（导入）%`],
      )
      expect(importedProjects.rows[0]?.count).toBe(0)
    }, 60_000)

    it('enforces audit retention across list, CSV export and daily cleanup', async () => {
      const ip = nextIp()
      const user = await login(nextEmail('audit-retention'), ip)
      const token = user.access_token
      const recent = await patchSettings(token, { audit_retention_days: 365 })
      expect(recent.audit_retention_days).toBe(365)
      expectStatus(await api('GET', '/v1/audit-logs?range=365d', token), 200)
      const export365 = await api(
        'POST',
        '/v1/audit-logs/export',
        token,
        { range: '365d' },
        { 'idempotency-key': `audit-365-${stamp}` },
      )
      expectStatus(export365, 202)
      const export365Job = export365.json() as JobBody
      await runJob(export365Job.id, user.user.id)
      const done365 = (await api('GET', `/v1/jobs/${export365Job.id}`, token)).json() as JobBody
      expect(done365.status).toBe('succeeded')

      await adminPool.query(
        `INSERT INTO audit_logs (user_id, ts, category, action, target, result, request_id, metadata)
         VALUES
           ($1, now() - interval '300 days', '安全', 'retention_old_300', 'old-300', 'success', 'req-old-300', '{}'::jsonb),
           ($1, now() - interval '100 days', '安全', 'retention_old_100', 'old-100', 'success', 'req-old-100', '{}'::jsonb)`,
        [user.user.id],
      )
      const cleanedAt365 = await worker.cleanupExpiredAuditLogs({
        maintenancePool,
        userId: user.user.id,
      })
      expect(cleanedAt365).toBe(0)
      const list365 = await api('GET', '/v1/audit-logs?range=365d&q=retention_old', token)
      expectStatus(list365, 200)
      expect((list365.json() as { items: unknown[] }).items).toHaveLength(2)

      await patchSettings(token, { audit_retention_days: 90 })
      const exceeds90 = await api('GET', '/v1/audit-logs?range=365d', token)
      expectStatus(exceeds90, 400)
      expect((exceeds90.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR')
      const exportExceeds90 = await api(
        'POST',
        '/v1/audit-logs/export',
        token,
        { range: '365d' },
        { 'idempotency-key': `audit-exceed-90-${stamp}` },
      )
      expectStatus(exportExceeds90, 400)
      const export90 = await api(
        'POST',
        '/v1/audit-logs/export',
        token,
        { range: '90d' },
        { 'idempotency-key': `audit-90-${stamp}` },
      )
      expectStatus(export90, 202)
      const export90Job = export90.json() as JobBody
      await runJob(export90Job.id, user.user.id)
      const done90 = (await api('GET', `/v1/jobs/${export90Job.id}`, token)).json() as JobBody
      expect(done90.status).toBe('succeeded')

      const cleanedAt90 = await worker.cleanupExpiredAuditLogs({
        maintenancePool,
        userId: user.user.id,
      })
      expect(cleanedAt90).toBe(2)
      const remaining = await adminPool.query<{ action: string }>(
        `SELECT action FROM audit_logs WHERE user_id = $1 AND action LIKE 'retention_old%'`,
        [user.user.id],
      )
      expect(remaining.rows).toHaveLength(0)
      expect((await api('GET', '/v1/audit-logs?range=90d', token)).statusCode).toBe(200)
    }, 60_000)

    it('clears business data only with confirmation + email code, queues object cleanup and retains account/settings/models/audit', async () => {
      const ip = nextIp()
      const email = nextEmail('clear')
      const user = await login(email, ip)
      const token = user.access_token
      const models = await createProviderAndModels(token, 'clear')
      await patchSettings(token, { global_instructions: `清空保留指令-${stamp}` })

      const projectRes = await api('POST', '/v1/projects', token, { name: `待清空项目-${stamp}` })
      expectStatus(projectRes, 201)
      expectStatus(
        await api('POST', '/v1/settings/memories', token, { content: `待清空记忆-${stamp}` }),
        201,
      )
      const kbRes = await api('POST', '/v1/knowledge-bases', token, {
        name: `待清空知识库-${stamp}`,
        embedding_model_id: models.embeddingId,
      })
      expectStatus(kbRes, 201)
      const kbId = (kbRes.json() as { id: string }).id
      const fileId = randomUUID()
      const objectKey = `${user.user.id}/kb/${fileId}`
      const bytes = Buffer.from(`待清空文件-${stamp}`, 'utf8')
      await storage.putBytes(objectKey, bytes, 'text/markdown')
      await adminPool.query(
        `INSERT INTO files
          (id, user_id, purpose, status, object_key, original_name, ext, mime, size_bytes, sha256)
         VALUES ($1, $2, 'kb_document', 'ready', $3, '待清空.md', 'md', 'text/markdown', $4, $5)`,
        [fileId, user.user.id, objectKey, bytes.length, sha256Hex(bytes)],
      )
      const docRes = await adminPool.query<{ id: string }>(
        `INSERT INTO kb_documents
          (user_id, kb_id, file_id, name, source_type, size_bytes, status, enabled, chunk_mode)
         VALUES ($1, $2, $3, '待清空.md', 'upload', $4, 'indexed', true, 'auto') RETURNING id`,
        [user.user.id, kbId, fileId, bytes.length],
      )
      const docId = docRes.rows[0]!.id
      await adminPool.query(
        `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
         VALUES ('kb_document', $1, 'kb.document.ingest', '{"seed":"clear"}'::jsonb)`,
        [docId],
      )

      const wrongConfirm = await api('DELETE', '/v1/data/business', token, {
        confirmation: '删除',
        code: '123456',
      })
      expectStatus(wrongConfirm, 400)
      const missingCode = await api('DELETE', '/v1/data/business', token, {
        confirmation: '清空',
      })
      expectStatus(missingCode, 400)
      const code1 = await sendClearBusinessCode(email, token, ip)
      const wrongCode = await api('DELETE', '/v1/data/business', token, {
        confirmation: '清空',
        code: code1 === '000000' ? '111111' : '000000',
      })
      expectStatus(wrongCode, 400)

      const code2 = await sendClearBusinessCode(email, token, ip)
      const accepted = await api('DELETE', '/v1/data/business', token, {
        confirmation: '清空',
        code: code2,
      })
      expectStatus(accepted, 202)
      const clearJob = accepted.json() as { job_id: string }
      expect(clearJob.job_id).toBeTruthy()
      const queuedJob = await adminPool.query<{
        type: string
        status: string
        payload: Record<string, unknown>
      }>(`SELECT type, status, payload FROM async_jobs WHERE id = $1`, [clearJob.job_id])
      expect(queuedJob.rows[0]).toMatchObject({ type: 'data_clear', status: 'queued' })
      const conflictCode = await sendClearBusinessCode(email, token, ip)
      const second = await api('DELETE', '/v1/data/business', token, {
        confirmation: '清空',
        code: conflictCode,
      })
      expectStatus(second, 409)
      expect((second.json() as ErrorBody).error.code).toBe('CONFLICT')

      await runJob(clearJob.job_id, user.user.id)
      const clearedJob = (await api('GET', `/v1/jobs/${clearJob.job_id}`, token)).json() as JobBody
      expect(clearedJob.status).toBe('succeeded')
      expect(clearedJob.result).toMatchObject({
        job_id: clearJob.job_id,
        queued_object_deletions: 1,
        retained: [
          'users',
          'user_settings',
          'providers',
          'models',
          'auth_sessions',
          'audit_logs',
          'cleanup_jobs',
        ],
      })
      const deleted = clearedJob.result?.deleted_counts as Record<string, number>
      expect(deleted).toMatchObject({
        conversations: 0,
        projects: 1,
        knowledge_bases: 1,
        kb_documents: 1,
        files: 1,
        assistant_memories: 1,
      })

      const counts = await adminPool.query<{
        projects: string
        memories: string
        kbs: string
        files: string
        cleanup_jobs: string
        providers: string
        models: string
        settings: string
        user_rows: string
      }>(
        `SELECT
           (SELECT count(*) FROM projects WHERE user_id = $1)::text AS projects,
           (SELECT count(*) FROM assistant_memories WHERE user_id = $1)::text AS memories,
           (SELECT count(*) FROM knowledge_bases WHERE user_id = $1)::text AS kbs,
           (SELECT count(*) FROM files WHERE user_id = $1)::text AS files,
           (SELECT count(*) FROM cleanup_jobs WHERE user_id = $1 AND status = 'pending')::text AS cleanup_jobs,
           (SELECT count(*) FROM providers WHERE user_id = $1)::text AS providers,
           (SELECT count(*) FROM models WHERE user_id = $1)::text AS models,
           (SELECT count(*) FROM user_settings WHERE user_id = $1)::text AS settings,
           (SELECT count(*) FROM users WHERE id = $1)::text AS user_rows`,
        [user.user.id],
      )
      expect(counts.rows[0]).toEqual({
        projects: '0',
        memories: '0',
        kbs: '0',
        files: '0',
        cleanup_jobs: '1',
        providers: '1',
        models: '2',
        settings: '1',
        user_rows: '1',
      })
      const settingsAfter = (await api('GET', '/v1/settings', token)).json() as Record<
        string,
        unknown
      >
      expect(settingsAfter.global_instructions).toBe(`清空保留指令-${stamp}`)
      expect(settingsAfter.default_model_id).toBeNull()
      const auditActions = await adminPool.query<{
        action: string
        metadata: Record<string, unknown>
      }>(`SELECT action, metadata FROM audit_logs WHERE user_id = $1 ORDER BY ts ASC`, [
        user.user.id,
      ])
      const actions = auditActions.rows.map((r) => r.action)
      expect(actions).toEqual(expect.arrayContaining(['data_clear_requested', 'data_cleared']))
      const clearedAudit = auditActions.rows.find((r) => r.action === 'data_cleared')
      expect(clearedAudit?.metadata).toMatchObject({
        job_type: 'data_clear',
        job_id: clearJob.job_id,
        queued_object_deletions: 1,
      })

      const cleanupResult = await worker.processCleanupJobs({ pool: maintenancePool, storage })
      expect(cleanupResult.succeeded).toBeGreaterThanOrEqual(1)
      const cleanupRow = await adminPool.query<{ status: string }>(
        `SELECT status FROM cleanup_jobs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [user.user.id],
      )
      expect(cleanupRow.rows[0]?.status).toBe('succeeded')
      await expect(storage.getBytes(objectKey)).rejects.toThrow()
    }, 90_000)
  },
)
