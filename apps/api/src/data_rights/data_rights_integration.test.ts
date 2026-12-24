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
  user: { id: string; email_masked: string; status: string; deletion_due_at: string | null }
}

interface JobBody {
  id: string
  type: string
  status: string
  progress: number
  error_code: string | null
  result: Record<string, unknown> | null
}

interface AuditItem {
  id: string
  ts: string
  category: string
  action: string
  target: string | null
  result: string
  request_id: string
  metadata: Record<string, unknown> | null
}

const TERMS = {
  agree_terms: true,
  terms_version: '2026-12-01',
  privacy_version: '2026-12-01',
  ai_notice_version: '2026-12-01',
}

function header(res: InjectResult, name: string): string {
  const value = res.headers[name]
  return Array.isArray(value) ? value.join('; ') : (value ?? '')
}

function cookieToken(res: InjectResult): string {
  const match = /refresh_token=([^;]+)/.exec(header(res, 'set-cookie'))
  if (!match?.[1]) throw new Error('refresh token cookie missing')
  return decodeURIComponent(match[1])
}

function csrfTokenFrom(res: InjectResult): string {
  const match = /(?:^|; |, )csrf_token=([^;]+)/.exec(header(res, 'set-cookie'))
  if (!match?.[1]) throw new Error('csrf token cookie missing')
  return decodeURIComponent(match[1])
}

function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body}`)
  }
}

async function loadWorkerDist() {
  const distDir = path.resolve(process.cwd(), 'apps/worker/dist')
  const dataJobs = (await import(pathToFileURL(path.join(distDir, 'data_jobs.js')).href)) as {
    processDataJob: (input: {
      pool: pg.Pool
      storage: ObjectStorage
      jobId: string
      userId: string
    }) => Promise<{ processed: boolean; reason?: string; errorCode?: string }>
    cleanupExpiredFiles: (input: {
      pool: pg.Pool
      storage: ObjectStorage
    }) => Promise<{ expired: number; failed: number }>
  }
  const archive = (await import(pathToFileURL(path.join(distDir, 'backup_archive.js')).href)) as {
    readSafeZipEntries: (buffer: Buffer) => Promise<Array<{ name: string; data: Buffer }>>
  }
  return { ...dataJobs, ...archive }
}

describe.skipIf(!enabled)(
  'M1-08 audit, export/import, CSRF and security baseline integration',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = Date.now().toString(36)
    const ipBase = Math.floor(Math.random() * 80) + 10
    const emails: string[] = []
    const ips: string[] = []
    const refreshTokens: string[] = []
    const userIds: string[] = []
    let seq = 0
    let runtime: ApiRuntime
    let instance: TestInstance
    let adminPool: pg.Pool
    let appPool: pg.Pool
    let workerPool: pg.Pool
    let redis: Redis
    let storage: ObjectStorage
    let worker: Awaited<ReturnType<typeof loadWorkerDist>>

    const nextEmail = (tag: string): string => {
      seq += 1
      const email = `m108_${tag}_${stamp}_${seq}@example.test`
      emails.push(email)
      return email
    }

    const nextIp = (): string => {
      const ip = `192.0.2.${ipBase + ips.length}`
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
      const code = capture.lastCodeFor(email)
      if (!code) throw new Error('captured verification code missing')
      return code
    }

    const sendDeletionCode = async (
      email: string,
      accessToken: string,
      ip: string,
    ): Promise<string> => {
      const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
      await redis.del(`auth:rl:cooldown:account_delete:${hash}`)
      const res = await inject('POST', '/v1/me/email-code', {
        payload: { purpose: 'account_delete' },
        ip,
        headers: { authorization: `Bearer ${accessToken}` },
      })
      expectStatus(res, 200)
      const code = capture.lastCodeFor(email, 'account_delete')
      if (!code) throw new Error('captured account_delete code missing')
      return code
    }

    const login = async (
      email: string,
      ip: string,
    ): Promise<VerifyBody & { refreshToken: string; csrfToken: string }> => {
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
      return { ...body, refreshToken, csrfToken: csrfTokenFrom(verify) }
    }

    const runJob = async (jobId: string, userId: string) => {
      const result = await worker.processDataJob({ pool: workerPool, storage, jobId, userId })
      if (!result.processed) {
        throw new Error(`worker did not process job ${jobId}: ${result.reason}`)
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

    beforeAll(async () => {
      runtime = await createApp({ mailProvider: capture })
      instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
      await instance.ready()
      const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
      adminPool = new Pool({ connectionString: adminUrl, max: 6 })
      appPool = new Pool({ connectionString: runtime.config.DATABASE_URL, max: 4 })
      workerPool = new Pool({ connectionString: runtime.config.DATABASE_URL, max: 6 })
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
      }
      for (const token of refreshTokens) {
        await redis?.del(`auth:refresh:used:${sha256Hex(token)}`).catch(() => undefined)
      }
      await redis?.quit().catch(() => undefined)
      await appPool?.end().catch(() => undefined)
      await workerPool?.end().catch(() => undefined)
      await adminPool?.end().catch(() => undefined)
      await runtime?.close().catch(() => undefined)
    })

    it('lists audit logs with filters/cursor, is read-only, and exports consistent CSV', async () => {
      const ip = nextIp()
      const userA = await login(nextEmail('audit-a'), ip)
      const tokenA = { authorization: `Bearer ${userA.access_token}` }
      const userB = await login(nextEmail('audit-b'), nextIp())
      const tokenB = { authorization: `Bearer ${userB.access_token}` }

      const content1 = `审计记忆A1-${stamp}`
      const content2 = `审计记忆A2-${stamp}`
      for (const content of [content1, content2]) {
        const created = await inject('POST', '/v1/settings/memories', {
          payload: { content },
          ip,
          headers: tokenA,
        })
        expectStatus(created, 201)
      }
      const formulaAudit = await adminPool.query<{ id: string }>(
        `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
       VALUES ($1, '安全', 'csv_test', '=SUM(1,1)', 'success', 'req-csv', '{"note":"x"}')
       RETURNING id`,
        [userA.user.id],
      )

      const firstPage = await inject(
        'GET',
        `/v1/audit-logs?range=30d&category=${encodeURIComponent('助手')}&q=memory&limit=1`,
        { ip, headers: tokenA },
      )
      expectStatus(firstPage, 200)
      const page1 = firstPage.json() as { items: AuditItem[]; next_cursor: string | null }
      expect(page1.items).toHaveLength(1)
      expect(page1.items[0]).toMatchObject({
        category: '助手',
        action: 'memory_create',
        result: 'success',
      })
      expect(page1.items[0]?.request_id).toBeTruthy()
      expect(page1.next_cursor).toBeTruthy()

      const secondPage = await inject(
        'GET',
        `/v1/audit-logs?range=30d&category=${encodeURIComponent('助手')}&q=memory&limit=1&cursor=${encodeURIComponent(page1.next_cursor!)}`,
        { ip, headers: tokenA },
      )
      expectStatus(secondPage, 200)
      const page2 = secondPage.json() as { items: AuditItem[]; next_cursor: string | null }
      expect(page2.items).toHaveLength(1)
      expect(page2.items[0]?.id).not.toBe(page1.items[0]?.id)
      expect(page2.next_cursor).toBeNull()

      const distinct = await inject(
        'GET',
        `/v1/audit-logs?range=30d&category=${encodeURIComponent('助手')}&q=memory&limit=100`,
        { ip, headers: tokenA },
      )
      expectStatus(distinct, 200)
      const listItems = (distinct.json() as { items: AuditItem[] }).items
      expect(listItems).toHaveLength(2)

      const exceedsRetention = await inject('GET', '/v1/audit-logs?range=365d', {
        ip,
        headers: tokenA,
      })
      expectStatus(exceedsRetention, 400)
      expect((exceedsRetention.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR')
      expect((exceedsRetention.json() as ErrorBody).error.details).toEqual([
        { field: 'range', reason: 'exceeds_retention' },
      ])

      const invalidCategory = await inject('GET', '/v1/audit-logs?category=bad', {
        ip,
        headers: tokenA,
      })
      expectStatus(invalidCategory, 400)
      const invalidCursor = await inject('GET', '/v1/audit-logs?cursor=bad', {
        ip,
        headers: tokenA,
      })
      expectStatus(invalidCursor, 400)

      const userBList = await inject(
        'GET',
        `/v1/audit-logs?range=30d&category=${encodeURIComponent('助手')}&q=memory`,
        { ip, headers: tokenB },
      )
      expectStatus(userBList, 200)
      expect((userBList.json() as { items: AuditItem[] }).items).toHaveLength(0)

      const auditId = listItems[0]!.id
      const patchAudit = await inject('PATCH', `/v1/audit-logs/${auditId}`, {
        payload: { action: 'tampered' },
        ip,
        headers: tokenA,
      })
      expect([404, 405]).toContain(patchAudit.statusCode)
      const deleteAudit = await inject('DELETE', `/v1/audit-logs/${auditId}`, {
        ip,
        headers: tokenA,
      })
      expect([404, 405]).toContain(deleteAudit.statusCode)
      const retained = await adminPool.query<{ action: string }>(
        'SELECT action FROM audit_logs WHERE id = $1',
        [auditId],
      )
      expect(retained.rows[0]?.action).toBe('memory_create')
      await expect(
        appPool.query(`UPDATE audit_logs SET action = 'tampered' WHERE id = $1`, [auditId]),
      ).rejects.toThrow(/permission denied/i)
      await expect(
        appPool.query('DELETE FROM audit_logs WHERE id = $1', [auditId]),
      ).rejects.toThrow(/permission denied/i)
      await expect(appPool.query('TRUNCATE audit_logs')).rejects.toThrow(/permission denied/i)

      const noIdempotency = await inject('POST', '/v1/audit-logs/export', {
        payload: { range: '30d' },
        ip,
        headers: tokenA,
      })
      expectStatus(noIdempotency, 400)
      expect((noIdempotency.json() as ErrorBody).error.details).toEqual([
        { field: 'Idempotency-Key', reason: 'required' },
      ])
      const audit365 = await inject('POST', '/v1/audit-logs/export', {
        payload: { range: '365d' },
        ip,
        headers: { ...tokenA, 'idempotency-key': `audit-365-${stamp}` },
      })
      expectStatus(audit365, 400)

      const exportKey = `audit-export-${stamp}`
      const createdAuditExport = await inject('POST', '/v1/audit-logs/export', {
        payload: { range: '30d', category: '助手', q: 'memory' },
        ip,
        headers: { ...tokenA, 'idempotency-key': exportKey },
      })
      expectStatus(createdAuditExport, 202)
      const createdAuditJob = createdAuditExport.json() as JobBody
      expect(createdAuditJob).toMatchObject({ type: 'audit_export', status: 'queued', progress: 0 })
      const auditJobId = createdAuditJob.id
      const replay = await inject('POST', '/v1/audit-logs/export', {
        payload: { range: '30d', category: '助手', q: 'memory' },
        ip,
        headers: { ...tokenA, 'idempotency-key': exportKey },
      })
      expectStatus(replay, 202)
      expect((replay.json() as JobBody).id).toBe(auditJobId)
      const auditRequestedRows = await adminPool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM audit_logs
       WHERE user_id = $1 AND action = 'audit_export_requested' AND target = $2`,
        [userA.user.id, auditJobId],
      )
      expect(auditRequestedRows.rows[0]?.total).toBe('1')
      const conflict = await inject('POST', '/v1/audit-logs/export', {
        payload: { range: '7d', category: '助手', q: 'memory' },
        ip,
        headers: { ...tokenA, 'idempotency-key': exportKey },
      })
      expectStatus(conflict, 409)
      expect((conflict.json() as ErrorBody).error.code).toBe('CONFLICT')

      await runJob(auditJobId, userA.user.id)
      const jobRes = await inject('GET', `/v1/jobs/${auditJobId}`, { ip, headers: tokenA })
      expectStatus(jobRes, 200)
      const job = jobRes.json() as JobBody
      expect(job.status).toBe('succeeded')
      expect(job.type).toBe('audit_export')
      expect(job.result).toMatchObject({
        expired: false,
        row_count: 2,
        filter: { range: '30d', category: '助手', q: 'memory' },
      })
      const downloadUrl = String(job.result?.download_url)
      const url = new URL(downloadUrl)
      expect(Number(url.searchParams.get('X-Amz-Expires'))).toBeLessThanOrEqual(600)
      expect(Number(url.searchParams.get('X-Amz-Expires'))).toBe(600)
      const expiresAtMs = new Date(String(job.result?.expires_at)).getTime()
      expect(Math.abs(expiresAtMs - (Date.now() + 24 * 3600 * 1000))).toBeLessThan(5 * 60_000)
      const signedExpire = new Date(String(job.result?.download_url_expires_at)).getTime()
      expect(Math.abs(signedExpire - (Date.now() + 600 * 1000))).toBeLessThan(10_000)
      const fileId = String(job.result?.file_id)
      const fileRow = await adminPool.query<{
        purpose: string
        status: string
        ext: string
        mime: string
        expires_at: Date
        object_key: string
      }>('SELECT purpose, status, ext, mime, expires_at, object_key FROM files WHERE id = $1', [
        fileId,
      ])
      expect(fileRow.rows[0]).toMatchObject({
        purpose: 'export',
        status: 'ready',
        ext: 'csv',
        mime: 'text/csv; charset=utf-8',
      })
      expect(
        Math.abs(new Date(fileRow.rows[0]!.expires_at).getTime() - (Date.now() + 24 * 3600 * 1000)),
      ).toBeLessThan(5 * 60_000)

      const download = await fetch(downloadUrl)
      expect(download.status).toBe(200)
      const csv = await download.text()
      const lines = csv.trimEnd().split('\n')
      expect(lines[0]).toBe('id,ts,category,action,target,result,request_id,metadata')
      expect(lines).toHaveLength(3)
      const csvItems = lines.slice(1).map((line) => {
        const cols = line.split(',')
        return {
          id: cols[0],
          ts: cols[1],
          category: cols[2],
          action: cols[3],
          target: cols[4],
          result: cols[5],
          request_id: cols[6],
        }
      })
      expect(csvItems.map((item) => item.id)).toEqual(listItems.map((item) => item.id))
      expect(csvItems[0]).toMatchObject({
        ts: listItems[0]!.ts,
        category: '助手',
        action: 'memory_create',
        target: listItems[0]!.target,
        result: 'success',
        request_id: listItems[0]!.request_id,
      })

      // Formula injection guard on another filtered CSV export
      const formulaJobRes = await inject('POST', '/v1/audit-logs/export', {
        payload: { range: '30d', category: '安全', q: 'csv_test' },
        ip,
        headers: { ...tokenA, 'idempotency-key': `audit-formula-${stamp}` },
      })
      expectStatus(formulaJobRes, 202)
      const formulaJobId = (formulaJobRes.json() as { id: string }).id
      await runJob(formulaJobId, userA.user.id)
      const formulaJob = (
        await inject('GET', `/v1/jobs/${formulaJobId}`, { ip, headers: tokenA })
      ).json() as JobBody
      const formulaCsv = await (await fetch(String(formulaJob.result?.download_url))).text()
      expect(formulaCsv).toContain("'=SUM(1,1)")
      expect(formulaCsv).not.toContain(',=SUM(1,1),')
      expect(formulaAudit.rows[0]?.id).toBeTruthy()

      // Cross-user job access is hidden by RLS
      const otherUserJob = await inject('GET', `/v1/jobs/${auditJobId}`, { ip, headers: tokenB })
      expectStatus(otherUserJob, 404)
    }, 30_000)

    it('creates export jobs with idempotency/rate limits, real signed links, expiry cleanup and import', async () => {
      const ip = nextIp()
      const emailA = nextEmail('data-a')
      const userA = await login(emailA, ip)
      const tokenA = { authorization: `Bearer ${userA.access_token}` }
      const contentA = `导出记忆A-${stamp}`
      const createdMemory = await inject('POST', '/v1/settings/memories', {
        payload: { content: contentA },
        ip,
        headers: tokenA,
      })
      expectStatus(createdMemory, 201)
      const memoryAId = (createdMemory.json() as { id: string }).id

      const missingKey = await inject('POST', '/v1/exports', {
        payload: { types: ['user_data'] },
        ip,
        headers: tokenA,
      })
      expectStatus(missingKey, 400)
      const kbExport = await inject('POST', '/v1/exports', {
        payload: { types: ['knowledge_base'], extra: true },
        ip,
        headers: { ...tokenA, 'idempotency-key': `kb-${stamp}` },
      })
      expectStatus(kbExport, 400)
      const originalFiles = await inject('POST', '/v1/exports', {
        payload: { types: ['user_data'], include_original_files: true, extra: true },
        ip,
        headers: { ...tokenA, 'idempotency-key': `orig-${stamp}` },
      })
      expectStatus(originalFiles, 400)
      const emptyTypes = await inject('POST', '/v1/exports', {
        payload: { types: [] },
        ip,
        headers: { ...tokenA, 'idempotency-key': `empty-${stamp}` },
      })
      expectStatus(emptyTypes, 400)

      const exportKey = `export-a-${stamp}`
      const created = await inject('POST', '/v1/exports', {
        payload: { types: ['user_data'] },
        ip,
        headers: { ...tokenA, 'idempotency-key': exportKey },
      })
      expectStatus(created, 202)
      const jobId = (created.json() as { id: string }).id
      const replay = await inject('POST', '/v1/exports', {
        payload: { types: ['user_data'] },
        ip,
        headers: { ...tokenA, 'idempotency-key': exportKey },
      })
      expectStatus(replay, 202)
      expect((replay.json() as { id: string }).id).toBe(jobId)
      const unknownField = await inject('POST', '/v1/exports', {
        payload: { types: ['user_data'], extra: 1 },
        ip,
        headers: { ...tokenA, 'idempotency-key': exportKey },
      })
      expectStatus(unknownField, 400)
      const queuedJob = await inject('GET', `/v1/jobs/${jobId}`, { ip, headers: tokenA })
      expectStatus(queuedJob, 200)
      expect((queuedJob.json() as JobBody).status).toBe('queued')
      expect((queuedJob.json() as JobBody).result).toBeNull()

      await runJob(jobId, userA.user.id)
      const succeeded = (
        await inject('GET', `/v1/jobs/${jobId}`, { ip, headers: tokenA })
      ).json() as JobBody
      expect(succeeded.status).toBe('succeeded')
      expect(succeeded.type).toBe('user_export')
      expect(succeeded.error_code).toBeNull()
      const fileId = String(succeeded.result?.file_id)
      const downloadUrl = String(succeeded.result?.download_url)
      expect(new URL(downloadUrl).searchParams.get('X-Amz-Expires')).toBe('600')
      expect(succeeded.result).toMatchObject({ expired: false, bundle_id: expect.any(String) })

      const zipResponse = await fetch(downloadUrl)
      expect(zipResponse.status).toBe(200)
      const zipBytes = Buffer.from(await zipResponse.arrayBuffer())
      const entries = await worker.readSafeZipEntries(zipBytes)
      expect(entries.map((entry) => entry.name)).toEqual([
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
      ])
      const byName = new Map(entries.map((entry) => [entry.name, entry.data.toString('utf8')]))
      const manifest = JSON.parse(byName.get('manifest.json')!) as {
        product: string
        schema_version: number
        bundle_id: string
        counts: Record<string, number>
        excluded: string[]
      }
      expect(manifest.product).toBe('agentstudio')
      expect(manifest.schema_version).toBe(1)
      expect(manifest.counts).toMatchObject({ account: 1, memories: 1, projects: 0 })
      expect(manifest.excluded).toContain('provider_credentials')
      const accountText = byName.get('account.json')!
      expect(accountText).not.toContain(emailA)
      expect(accountText).not.toContain('vault:v1:')
      expect(accountText).not.toContain(userA.user.id)
      const memoriesDoc = JSON.parse(byName.get('memories.json')!) as {
        items: Array<{ id: string; content: string }>
      }
      expect(memoriesDoc.items).toHaveLength(1)
      expect(memoriesDoc.items[0]?.content).toBe(contentA)
      expect(memoriesDoc.items[0]?.id).toBe(memoryAId)

      const fileRow = await adminPool.query<{
        purpose: string
        status: string
        ext: string
        mime: string
        expires_at: Date
        object_key: string
        size_bytes: string
      }>(
        'SELECT purpose, status, ext, mime, expires_at, object_key, size_bytes FROM files WHERE id = $1',
        [fileId],
      )
      expect(fileRow.rows[0]).toMatchObject({
        purpose: 'export',
        status: 'ready',
        ext: 'zip',
        mime: 'application/zip',
      })
      expect(Number(fileRow.rows[0]!.size_bytes)).toBe(zipBytes.length)
      expect(
        Math.abs(new Date(fileRow.rows[0]!.expires_at).getTime() - (Date.now() + 24 * 3600 * 1000)),
      ).toBeLessThan(5 * 60_000)

      // Second and third exports consume the 24h quota; fourth is rate limited.
      const second = await inject('POST', '/v1/exports', {
        payload: { types: ['user_data'] },
        ip,
        headers: { ...tokenA, 'idempotency-key': `export-a2-${stamp}` },
      })
      expectStatus(second, 202)
      const third = await inject('POST', '/v1/exports', {
        payload: { types: ['user_data'] },
        ip,
        headers: { ...tokenA, 'idempotency-key': `export-a3-${stamp}` },
      })
      expectStatus(third, 202)
      const replayAtLimit = await inject('POST', '/v1/exports', {
        payload: { types: ['user_data'] },
        ip,
        headers: { ...tokenA, 'idempotency-key': exportKey },
      })
      expectStatus(replayAtLimit, 202)
      expect((replayAtLimit.json() as JobBody).id).toBe(jobId)
      const exportRequestedRows = await adminPool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM audit_logs
       WHERE user_id = $1 AND action = 'export_requested' AND target = $2`,
        [userA.user.id, jobId],
      )
      expect(exportRequestedRows.rows[0]?.total).toBe('1')
      const limited = await inject('POST', '/v1/exports', {
        payload: { types: ['user_data'] },
        ip,
        headers: { ...tokenA, 'idempotency-key': `export-a4-${stamp}` },
      })
      expectStatus(limited, 429)
      const limitedError = (limited.json() as ErrorBody).error
      expect(limitedError.code).toBe('RATE_LIMITED')
      expect(limitedError.details).toMatchObject({ scope: 'export_rate_limit' })
      expect(Number(header(limited, 'retry-after'))).toBeGreaterThan(0)

      // Expired file: API hides the download link and cleanup removes the object.
      await adminPool.query(
        `UPDATE files SET expires_at = now() - interval '1 minute' WHERE id = $1`,
        [fileId],
      )
      const expiredJob = (
        await inject('GET', `/v1/jobs/${jobId}`, { ip, headers: tokenA })
      ).json() as JobBody
      expect(expiredJob.result?.expired).toBe(true)
      expect(expiredJob.result?.download_url).toBeUndefined()
      const cleanup = await worker.cleanupExpiredFiles({ pool: adminPool, storage })
      expect(cleanup.expired).toBeGreaterThanOrEqual(1)
      expect(cleanup.failed).toBe(0)
      const expiredFile = await adminPool.query<{ status: string }>(
        'SELECT status FROM files WHERE id = $1',
        [fileId],
      )
      expect(expiredFile.rows[0]?.status).toBe('expired')
      const afterCleanupDownload = await fetch(downloadUrl)
      expect(afterCleanupDownload.ok).toBe(false)

      // Import the exported archive into a fresh user; IDs are regenerated and duplicates skipped.
      const userC = await login(nextEmail('data-c'), nextIp())
      const tokenC = { authorization: `Bearer ${userC.access_token}` }
      const backupFileId = await createBackupFile(userC.user.id, zipBytes, 'backup-export.zip')
      const importMissingKey = await inject('POST', '/v1/imports', {
        payload: { file_id: backupFileId },
        ip: nextIp(),
        headers: tokenC,
      })
      expectStatus(importMissingKey, 400)
      const crossUserFile = await inject('POST', '/v1/imports', {
        payload: { file_id: backupFileId },
        ip: nextIp(),
        headers: { ...tokenA, 'idempotency-key': `cross-import-${stamp}` },
      })
      expectStatus(crossUserFile, 404)
      const exportFileAsImport = await inject('POST', '/v1/imports', {
        payload: { file_id: fileId },
        ip: nextIp(),
        headers: { ...tokenC, 'idempotency-key': `wrong-purpose-${stamp}` },
      })
      expectStatus(exportFileAsImport, 404)
      const missingFile = await inject('POST', '/v1/imports', {
        payload: { file_id: randomUUID() },
        ip: nextIp(),
        headers: { ...tokenC, 'idempotency-key': `missing-${stamp}` },
      })
      expectStatus(missingFile, 404)

      const importKey = `import-c-${stamp}`
      const importRes = await inject('POST', '/v1/imports', {
        payload: { file_id: backupFileId },
        ip: nextIp(),
        headers: { ...tokenC, 'idempotency-key': importKey },
      })
      expectStatus(importRes, 202)
      const importJobId = (importRes.json() as { id: string }).id
      const importReplay = await inject('POST', '/v1/imports', {
        payload: { file_id: backupFileId },
        ip: nextIp(),
        headers: { ...tokenC, 'idempotency-key': importKey },
      })
      expectStatus(importReplay, 202)
      expect((importReplay.json() as { id: string }).id).toBe(importJobId)
      await runJob(importJobId, userC.user.id)
      const importJob = (
        await inject('GET', `/v1/jobs/${importJobId}`, { ip: nextIp(), headers: tokenC })
      ).json() as JobBody
      expect(importJob.status).toBe('succeeded')
      expect(importJob.type).toBe('backup_import')
      expect(importJob.result).toMatchObject({
        imported_counts: { memories: 1 },
        skipped_duplicates: 0,
        duplicate_bundle: false,
      })
      expect(importJob.result?.bundle_id).toBe(manifest.bundle_id)

      const cMemories = await inject('GET', '/v1/settings/memories', {
        ip: nextIp(),
        headers: tokenC,
      })
      expectStatus(cMemories, 200)
      const importedItems = (cMemories.json() as { items: Array<{ id: string; content: string }> })
        .items
      expect(importedItems).toHaveLength(1)
      expect(importedItems[0]?.content).toBe(contentA)
      expect(importedItems[0]?.id).not.toBe(memoryAId)
      const cAudit = await adminPool.query<{ action: string }>(
        `SELECT action FROM audit_logs WHERE user_id = $1 ORDER BY ts ASC`,
        [userC.user.id],
      )
      expect(cAudit.rows.map((row) => row.action)).toContain('import_completed')
      expect(cAudit.rows.map((row) => row.action)).not.toContain('memory_create')
      const cAuditOtherUser = await adminPool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM audit_logs WHERE user_id = $1 AND action = 'memory_create'`,
        [userC.user.id],
      )
      expect(cAuditOtherUser.rows[0]?.total).toBe('0')

      // Re-import same bundle: allowed, but duplicate memories are skipped.
      const secondImport = await inject('POST', '/v1/imports', {
        payload: { file_id: backupFileId },
        ip: nextIp(),
        headers: { ...tokenC, 'idempotency-key': `import-c2-${stamp}` },
      })
      expectStatus(secondImport, 202)
      const secondImportJobId = (secondImport.json() as { id: string }).id
      await runJob(secondImportJobId, userC.user.id)
      const secondImportJob = (
        await inject('GET', `/v1/jobs/${secondImportJobId}`, { ip: nextIp(), headers: tokenC })
      ).json() as JobBody
      expect(secondImportJob.result).toMatchObject({
        imported_counts: { memories: 0 },
        skipped_duplicates: 1,
        duplicate_bundle: true,
      })

      // Invalid archive fails the job without partial imports.
      const invalidFileId = await createBackupFile(
        userC.user.id,
        Buffer.from('this is not a zip archive', 'utf8'),
        'invalid.zip',
      )
      const invalidImport = await inject('POST', '/v1/imports', {
        payload: { file_id: invalidFileId },
        ip: nextIp(),
        headers: { ...tokenC, 'idempotency-key': `import-invalid-${stamp}` },
      })
      expectStatus(invalidImport, 202)
      const invalidJobId = (invalidImport.json() as { id: string }).id
      const invalidResult = await worker.processDataJob({
        pool: workerPool,
        storage,
        jobId: invalidJobId,
        userId: userC.user.id,
      })
      expect(invalidResult).toMatchObject({
        processed: false,
        reason: 'failed',
        errorCode: 'IMPORT_INVALID_ARCHIVE',
      })
      const failedJob = (
        await inject('GET', `/v1/jobs/${invalidJobId}`, { ip: nextIp(), headers: tokenC })
      ).json() as JobBody
      expect(failedJob.status).toBe('failed')
      expect(failedJob.error_code).toBe('IMPORT_INVALID_ARCHIVE')
      const cMemoriesAfterFailure = await adminPool.query<{ total: string }>(
        'SELECT count(*)::text AS total FROM assistant_memories WHERE user_id = $1',
        [userC.user.id],
      )
      expect(cMemoriesAfterFailure.rows[0]?.total).toBe('1')

      // Pending deletion can export and read job status, but cannot import or read audit logs.
      const emailD = nextEmail('data-d')
      const userD = await login(emailD, nextIp())
      const deleteCode = await sendDeletionCode(emailD, userD.access_token, nextIp())
      const deletion = await inject('DELETE', '/v1/me', {
        payload: { code: deleteCode },
        ip: nextIp(),
        headers: { authorization: `Bearer ${userD.access_token}` },
      })
      expectStatus(deletion, 202)
      const pendingLogin = await login(emailD, nextIp())
      expect(pendingLogin.user.status).toBe('pending_deletion')
      const pendingToken = { authorization: `Bearer ${pendingLogin.access_token}` }

      const pendingExport = await inject('POST', '/v1/exports', {
        payload: { types: ['user_data'] },
        ip: nextIp(),
        headers: { ...pendingToken, 'idempotency-key': `pending-export-${stamp}` },
      })
      expectStatus(pendingExport, 202)
      const pendingExportJobId = (pendingExport.json() as { id: string }).id
      const pendingJob = await inject('GET', `/v1/jobs/${pendingExportJobId}`, {
        ip: nextIp(),
        headers: pendingToken,
      })
      expectStatus(pendingJob, 200)
      expect((pendingJob.json() as JobBody).status).toBe('queued')
      await runJob(pendingExportJobId, userD.user.id)
      const pendingJobDone = (
        await inject('GET', `/v1/jobs/${pendingExportJobId}`, {
          ip: nextIp(),
          headers: pendingToken,
        })
      ).json() as JobBody
      expect(pendingJobDone.status).toBe('succeeded')
      expect(pendingJobDone.result?.file_id).toBeTruthy()

      const pendingImport = await inject('POST', '/v1/imports', {
        payload: { file_id: randomUUID() },
        ip: nextIp(),
        headers: { ...pendingToken, 'idempotency-key': `pending-import-${stamp}` },
      })
      expectStatus(pendingImport, 403)
      expect((pendingImport.json() as ErrorBody).error.code).toBe('ACCOUNT_PENDING_DELETION')
      const pendingAuditList = await inject('GET', '/v1/audit-logs?range=30d', {
        ip: nextIp(),
        headers: pendingToken,
      })
      expectStatus(pendingAuditList, 403)
      expect((pendingAuditList.json() as ErrorBody).error.code).toBe('ACCOUNT_PENDING_DELETION')
      const pendingAuditExport = await inject('POST', '/v1/audit-logs/export', {
        payload: { range: '30d' },
        ip: nextIp(),
        headers: { ...pendingToken, 'idempotency-key': `pending-audit-export-${stamp}` },
      })
      expectStatus(pendingAuditExport, 202)
    }, 60_000)
  },
)
