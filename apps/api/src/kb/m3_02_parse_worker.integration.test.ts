import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'
import { ObjectStorage } from '../infra/object-storage.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'
const KB_MAX_BYTES = 1024 * 1024
const UPLOAD_QUOTA_BYTES = 8_000_000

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

interface DocumentBody {
  id: string
  kb_id: string
  name: string
  file_id: string | null
  status: string
  chunk_count: number
  char_count: number
  error_code: string | null
  error_message: string | null
  progress: number
  generation: number
  updated_at: string
}

interface KbProcessResult {
  processed: boolean
  jobId: string
  documentId?: string
  status?: 'indexed'
  reason?: string
  errorCode?: string
}

interface KbRunner {
  sweep: () => Promise<{ recovered: number; published: number; enqueued: number }>
  processJob: (jobId: string, userId: string) => Promise<KbProcessResult>
  close: () => Promise<void>
}

interface KbWorkerDist {
  createKbIngestRunner: (input: {
    pool: pg.Pool
    sweepPool: pg.Pool
    storage: ObjectStorage
    redisUrl: string
    timeoutMs?: number
    memoryMb?: number
    concurrency?: number
    retryBackoffSeconds?: readonly number[]
    embedTexts?: EmbedTextsStub
  }) => KbRunner
  processKbIngestJob: (input: {
    pool: pg.Pool
    storage: ObjectStorage
    redis: Redis
    jobId: string
    userId: string
    timeoutMs?: number
    memoryMb?: number
    retryBackoffSeconds?: readonly number[]
    embedTexts?: EmbedTextsStub
  }) => Promise<KbProcessResult>
}

type EmbedTextsStub = (call: {
  connection: { embeddingDim: number }
  texts: string[]
  timeoutMs: number
}) => Promise<{ vectors: number[][]; promptTokens: number | null; usageEstimated: boolean }>

function deterministicEmbedding(dim: number, text: string): number[] {
  const vector = Array.from({ length: dim }, (): number => 0)
  vector[0] = 1
  let hash = 0
  for (const char of text) hash = (hash * 31 + char.codePointAt(0)!) % 9973
  if (dim > 1) vector[1] = hash / 9973
  return vector
}

const embedTextsStub: EmbedTextsStub = async ({ connection, texts }) => ({
  vectors: texts.map((text) => deterministicEmbedding(connection.embeddingDim, text)),
  promptTokens: texts.reduce((sum, text) => sum + Math.max(1, Math.ceil(text.length / 4)), 0),
  usageEstimated: false,
})

function cookieToken(res: InjectResult): string {
  const raw = res.headers['set-cookie']
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  for (const entry of list) {
    const match = /refresh_token=([^;]+)/.exec(entry)
    if (match?.[1]) return decodeURIComponent(match[1])
  }
  throw new Error('refresh token cookie missing')
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 500)}`)
  }
}

function multipartBody(input: { name: string; mime: string; content: Buffer | string }): {
  payload: Buffer
  contentType: string
} {
  const boundary = `----m302${randomUUID().replaceAll('-', '')}`
  const content =
    typeof input.content === 'string' ? Buffer.from(input.content, 'utf8') : input.content
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nkb_document\r\n`,
    ),
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${input.name}"\r\nContent-Type: ${input.mime}\r\n\r\n`,
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  return { payload, contentType: `multipart/form-data; boundary=${boundary}` }
}

function buildPdf(pages: string[]): Buffer {
  const objects: string[] = []
  objects.push('<< /Type /Catalog /Pages 2 0 R >>')
  const pageNumbers = pages.map((_page, index) => 4 + index * 2)
  objects.push(
    `<< /Type /Pages /Kids [${pageNumbers.map((n) => `${n} 0 R`).join(' ')}] /Count ${pages.length} >>`,
  )
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  pages.forEach((text, index) => {
    const pageId = 4 + index * 2
    const contentId = pageId + 1
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`,
    )
    const lines = text ? text.split('\n') : []
    const ops = lines
      .map((line, lineIndex) => {
        const escaped = line.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
        return `${lineIndex === 0 ? '' : '0 -16 Td '}(${escaped}) Tj`
      })
      .join(' ')
    const stream = ops ? `BT /F1 12 Tf 72 720 Td ${ops} ET` : ''
    objects.push(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    )
  })
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'))
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xrefOffset = Buffer.byteLength(pdf, 'latin1')
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0000000000')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}

async function loadKbWorkerDist(): Promise<KbWorkerDist> {
  const distDir = path.resolve(process.cwd(), 'apps/worker/dist')
  return (await import(pathToFileURL(path.join(distDir, 'kb_ingest.js')).href)) as KbWorkerDist
}

describe.skipIf(!enabled)('M3-02 document parsing worker, retry and error report', () => {
  const capture = new CaptureMailProvider()
  const stamp = Date.now().toString(36)
  const ipBase = Math.floor(Math.random() * 60) + 140
  const emails: string[] = []
  const ips: string[] = []
  const refreshTokens: string[] = []
  const userIds: string[] = []
  const docIds: string[] = []
  let seq = 0
  let runtime: ApiRuntime
  let instance: TestInstance
  let adminPool: pg.Pool
  let workerPool: pg.Pool
  let sweepPool: pg.Pool
  let redis: Redis
  let storage: ObjectStorage
  let workerDist: KbWorkerDist
  let runner: KbRunner | undefined
  let tokenA = ''
  let tokenB = ''
  let userAId = ''
  let kbId = ''

  const nextEmail = (tag: string): string => {
    seq += 1
    const email = `m302_${tag}_${stamp}_${seq}@example.test`
    emails.push(email)
    return email
  }

  const nextIp = (): string => {
    const ip = `203.0.113.${ipBase + ips.length}`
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
      headers: opts.headers,
      remoteAddress: opts.ip,
    })

  const authHeaders = (token: string, extra: Record<string, string> = {}) => ({
    authorization: `Bearer ${token}`,
    ...extra,
  })

  const login = async (
    email: string,
    ip: string,
  ): Promise<{ accessToken: string; userId: string }> => {
    const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
    await redis.del(`auth:rl:cooldown:${hash}`)
    const sent = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip })
    expectStatus(sent, 200)
    const code = capture.lastCodeFor(email)
    if (!code) throw new Error('captured code missing')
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

  const upload = (token: string, name: string, mime: string, content: Buffer | string) => {
    const body = multipartBody({ name, mime, content })
    return inject('POST', '/v1/files', {
      payload: body.payload,
      headers: authHeaders(token, { 'content-type': body.contentType }),
    })
  }

  const createDoc = async (token: string, fileId: string, key: string): Promise<DocumentBody> => {
    const res = await inject('POST', `/v1/knowledge-bases/${kbId}/documents`, {
      payload: { file_id: fileId },
      headers: authHeaders(token, {
        'content-type': 'application/json',
        'idempotency-key': key,
      }),
    })
    expectStatus(res, 202)
    const doc = res.json() as DocumentBody
    docIds.push(doc.id)
    return doc
  }

  const createUploadedDoc = async (
    name: string,
    mime: string,
    content: Buffer | string,
    key: string,
  ): Promise<{ doc: DocumentBody; fileId: string }> => {
    const up = await upload(tokenA, name, mime, content)
    expectStatus(up, 201)
    const file = up.json() as { id: string }
    return { doc: await createDoc(tokenA, file.id, key), fileId: file.id }
  }

  const waitDoc = async (
    docId: string,
    predicate: (doc: DocumentBody) => boolean,
    timeoutMs = 20_000,
  ): Promise<DocumentBody> => {
    const deadline = Date.now() + timeoutMs
    let last: DocumentBody | undefined
    while (Date.now() < deadline) {
      const res = await inject('GET', `/v1/documents/${docId}`, {
        headers: authHeaders(tokenA),
      })
      expectStatus(res, 200)
      last = res.json() as DocumentBody
      if (predicate(last)) return last
      await delay(100)
    }
    throw new Error(`document ${docId} did not reach expected state: ${JSON.stringify(last)}`)
  }

  const latestJob = async (docId: string) =>
    (
      await adminPool.query<{
        id: string
        status: string
        attempt: number
        max_attempts: number
        progress: number
        error_code: string | null
        run_after: Date
      }>(
        `SELECT id, status, attempt, max_attempts, progress, error_code, run_after
         FROM async_jobs
         WHERE type = 'kb_ingest' AND payload->>'document_id' = $1
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [docId],
      )
    ).rows[0]!

  beforeAll(async () => {
    const prevKbMax = process.env.KB_DOCUMENT_MAX_BYTES
    const prevQuota = process.env.UPLOAD_QUOTA_BYTES
    process.env.KB_DOCUMENT_MAX_BYTES = String(KB_MAX_BYTES)
    process.env.UPLOAD_QUOTA_BYTES = String(UPLOAD_QUOTA_BYTES)
    try {
      runtime = await createApp({ mailProvider: capture })
    } finally {
      if (prevKbMax === undefined) delete process.env.KB_DOCUMENT_MAX_BYTES
      else process.env.KB_DOCUMENT_MAX_BYTES = prevKbMax
      if (prevQuota === undefined) delete process.env.UPLOAD_QUOTA_BYTES
      else process.env.UPLOAD_QUOTA_BYTES = prevQuota
    }
    instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
    await instance.ready()
    const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
    adminPool = new Pool({ connectionString: adminUrl, max: 6 })
    workerPool = new Pool({ connectionString: runtime.config.DATABASE_URL, max: 6 })
    sweepPool = new Pool({
      connectionString:
        process.env.MAINTENANCE_DATABASE_URL ??
        runtime.config.MAINTENANCE_DATABASE_URL ??
        runtime.config.DATABASE_URL,
      max: 2,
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
    workerDist = await loadKbWorkerDist()

    const a = await login(nextEmail('a'), nextIp())
    const b = await login(nextEmail('b'), nextIp())
    tokenA = a.accessToken
    tokenB = b.accessToken
    userAId = a.userId

    const providerRes = await inject('POST', '/v1/providers', {
      payload: {
        vendor_option: 'deepseek',
        api_key: 'm302-placeholder-provider-key-0123456789',
        verify: false,
      },
      headers: authHeaders(tokenA),
    })
    expectStatus(providerRes, 201)
    const provider = providerRes.json() as { id: string }
    await adminPool.query(
      `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
      [provider.id],
    )
    const embeddingRes = await inject('POST', '/v1/models', {
      payload: {
        name: 'M3-02 嵌入模型',
        provider_id: provider.id,
        model_key: 'm302-embed',
        type: 'embedding',
        embedding_dim: 8,
      },
      headers: authHeaders(tokenA),
    })
    expectStatus(embeddingRes, 201)
    const embedding = embeddingRes.json() as { id: string }
    const kbRes = await inject('POST', '/v1/knowledge-bases', {
      payload: { name: 'M3-02 解析测试知识库', embedding_model_id: embedding.id },
      headers: authHeaders(tokenA),
    })
    expectStatus(kbRes, 201)
    kbId = (kbRes.json() as { id: string }).id

    runner = workerDist.createKbIngestRunner({
      pool: workerPool,
      sweepPool,
      storage,
      redisUrl: runtime.config.REDIS_URL,
      timeoutMs: 15_000,
      memoryMb: 512,
      concurrency: 2,
      embedTexts: embedTextsStub,
    })
  }, 60_000)

  afterAll(async () => {
    await runner?.close().catch(() => undefined)
    if (adminPool && userIds.length > 0) {
      const files = await adminPool
        .query<{ object_key: string }>(
          'SELECT object_key FROM files WHERE user_id = ANY($1::uuid[])',
          [userIds],
        )
        .catch(() => ({ rows: [] as Array<{ object_key: string }> }))
      for (const row of files.rows) {
        await storage?.deleteObject(row.object_key).catch(() => undefined)
      }
      if (docIds.length > 0) {
        await adminPool
          .query('DELETE FROM outbox WHERE aggregate_id = ANY($1::uuid[])', [docIds])
          .catch(() => undefined)
      }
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
            `auth:rl:ip:hour:${hash}`,
          )
          .catch(() => undefined)
      }
      for (const ip of ips) {
        const hash = hashValueHex(ip, runtime.config.EMAIL_HMAC_KEY, 'ip')
        await redis.del(`auth:rl:ip:hour:${hash}`, `auth:rl:ip:day:${hash}`).catch(() => undefined)
      }
    }
    for (const token of refreshTokens) {
      const hash = createHash('sha256').update(token).digest('hex')
      await redis?.del(`auth:refresh:used:${hash}`).catch(() => undefined)
    }
    await redis?.quit().catch(() => undefined)
    await Promise.all([
      workerPool?.end().catch(() => undefined),
      sweepPool?.end().catch(() => undefined),
    ])
    await adminPool?.end().catch(() => undefined)
    await runtime?.close().catch(() => undefined)
  })

  it('parses PDF through outbox + BullMQ worker, records staging/progress/audit and is idempotent', async () => {
    const pdf = buildPdf(['M3-02 PDF Body Page One', 'Second Page Body'])
    const { doc, fileId } = await createUploadedDoc(
      'm302-text.pdf',
      'application/pdf',
      pdf,
      `m302-text-${stamp}`,
    )
    expect(doc.status).toBe('pending')
    expect(doc.progress).toBe(0)

    const sweep = await runner!.sweep()
    expect(sweep.published).toBeGreaterThanOrEqual(1)
    expect(sweep.enqueued).toBeGreaterThanOrEqual(1)
    const indexed = await waitDoc(doc.id, (d) => d.status === 'indexed')
    expect(indexed.progress).toBe(100)
    expect(indexed.char_count).toBeGreaterThan(0)
    expect(indexed.chunk_count).toBeGreaterThan(0)
    expect(indexed.error_code).toBeNull()
    expect(indexed.error_message).toBeNull()

    const job = await latestJob(doc.id)
    expect(job.status).toBe('succeeded')
    expect(job.attempt).toBe(1)
    expect(job.progress).toBe(100)

    const staging = await adminPool.query<{
      generation: number
      extracted_text: string
      char_count: number
      metadata: Record<string, unknown>
      parser: string
      parser_version: string
    }>(
      `SELECT generation, extracted_text, char_count, metadata, parser, parser_version
       FROM kb_document_staging WHERE document_id = $1`,
      [doc.id],
    )
    expect(staging.rows).toHaveLength(1)
    expect(staging.rows[0]).toMatchObject({
      generation: 1,
      char_count: indexed.char_count,
      parser: 'agentstudio-kb-parser',
    })
    expect(staging.rows[0]?.extracted_text).toContain('M3-02 PDF Body Page One')
    expect(staging.rows[0]?.extracted_text).toContain('Second Page Body')
    expect(staging.rows[0]?.metadata.page_count).toBe(2)

    const outbox = await adminPool.query<{ status: string }>(
      `SELECT status FROM outbox WHERE aggregate_type = 'kb_document' AND aggregate_id = $1`,
      [doc.id],
    )
    expect(outbox.rows).toHaveLength(1)
    expect(outbox.rows[0]?.status).toBe('published')
    const audit = await adminPool.query<{ result: string }>(
      `SELECT result FROM audit_logs WHERE user_id = $1 AND action = 'kb.document.indexed'
       AND metadata->>'document_id' = $2`,
      [userAId, doc.id],
    )
    expect(audit.rows[0]?.result).toBe('success')

    // Duplicate delivery / repeated sweep must not create documents or overwrite indexed state.
    const again = await runner!.processJob(job.id, userAId)
    expect(again).toMatchObject({ processed: false, reason: 'not_due_or_claimed' })
    await runner!.sweep()
    const docsCount = await adminPool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM kb_documents WHERE file_id = $1`,
      [fileId],
    )
    expect(docsCount.rows[0]?.total).toBe('1')
    const list = await inject('GET', `/v1/knowledge-bases/${kbId}/documents`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(list, 200)
    const item = (list.json() as { items: DocumentBody[] }).items.find((d) => d.id === doc.id)
    expect(item?.progress).toBe(100)
    expect(item?.status).toBe('indexed')

    const reportIndexed = await inject('GET', `/v1/documents/${doc.id}/error-report`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(reportIndexed, 409)
  }, 30_000)

  it('fails corrupted and scanned PDFs with clear reasons, leaves no staging, supports error report and manual retry', async () => {
    const corruptPdf = Buffer.from('%PDF-1.4\nthis is definitely corrupted\n%%EOF\n', 'latin1')
    const corrupt = await createUploadedDoc(
      'm302-corrupt.pdf',
      'application/pdf',
      corruptPdf,
      `m302-corrupt-${stamp}`,
    )
    await runner!.sweep()
    const failedCorrupt = await waitDoc(corrupt.doc.id, (d) => d.status === 'failed')
    expect(failedCorrupt.error_code).toBe('PARSE_CORRUPTED')
    expect(failedCorrupt.error_message).toContain('损坏')
    expect(failedCorrupt.progress).toBe(20)
    expect(failedCorrupt.generation).toBe(1)
    const corruptJob = await latestJob(corrupt.doc.id)
    expect(corruptJob.status).toBe('failed')
    expect(corruptJob.attempt).toBe(1)
    expect(
      (
        await adminPool.query('SELECT 1 FROM kb_document_staging WHERE document_id = $1', [
          corrupt.doc.id,
        ])
      ).rowCount,
    ).toBe(0)

    // Original file unchanged and downloadable.
    const originalDownload = await inject('GET', `/v1/files/${corrupt.fileId}/download`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(originalDownload, 302)
    const fetched = await fetch(String(originalDownload.headers.location ?? ''))
    expect(Buffer.compare(Buffer.from(await fetched.arrayBuffer()), corruptPdf)).toBe(0)

    const report = await inject('GET', `/v1/documents/${corrupt.doc.id}/error-report`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(report, 200)
    expect(String(report.headers['content-type'])).toContain('text/markdown')
    expect(String(report.headers['content-disposition'])).toContain('attachment')
    expect(report.body).toContain('文档解析失败说明')
    expect(report.body).toContain(`文档名称：${failedCorrupt.name}`)
    expect(report.body).toContain('PARSE_CORRUPTED')
    expect(report.body).toContain('文件已损坏或受密码保护')
    expect(report.body).toContain('原始文件：m302-corrupt.pdf')
    expect(report.body).toContain('文档代次：1')

    const crossReport = await inject('GET', `/v1/documents/${corrupt.doc.id}/error-report`, {
      headers: authHeaders(tokenB),
    })
    expectStatus(crossReport, 404)
    const crossRetry = await inject('POST', `/v1/documents/${corrupt.doc.id}/retry`, {
      headers: authHeaders(tokenB),
    })
    expectStatus(crossRetry, 404)

    const beforeCount = await adminPool.query<{ total: string }>(
      'SELECT count(*)::text AS total FROM kb_documents WHERE user_id = $1',
      [userAId],
    )
    const retryRes = await inject('POST', `/v1/documents/${corrupt.doc.id}/retry`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(retryRes, 202)
    const retrying = retryRes.json() as DocumentBody
    expect(retrying.id).toBe(corrupt.doc.id)
    expect(retrying.status).toBe('processing')
    expect(retrying.generation).toBe(2)
    expect(retrying.error_code).toBeNull()
    expect(retrying.error_message).toBeNull()
    expect(retrying.chunk_count).toBe(0)
    expect(retrying.char_count).toBe(0)
    expect(retrying.progress).toBe(0)
    const retryJob = await latestJob(corrupt.doc.id)
    expect(retryJob.status).toBe('queued')
    expect(retryJob.attempt).toBe(0)
    expect(retryJob.max_attempts).toBe(3)
    const retryOutbox = await adminPool.query<{ status: string; payload: { job_id: string } }>(
      `SELECT status, payload FROM outbox WHERE aggregate_type = 'kb_document' AND aggregate_id = $1
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      [corrupt.doc.id],
    )
    expect(retryOutbox.rows[0]).toMatchObject({ status: 'pending' })
    expect(retryOutbox.rows[0]?.payload.job_id).toBe(retryJob.id)
    const afterCount = await adminPool.query<{ total: string }>(
      'SELECT count(*)::text AS total FROM kb_documents WHERE user_id = $1',
      [userAId],
    )
    expect(afterCount.rows[0]?.total).toBe(beforeCount.rows[0]?.total)

    const concurrentRetry = await inject('POST', `/v1/documents/${corrupt.doc.id}/retry`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(concurrentRetry, 409)

    await runner!.sweep()
    const failedAgain = await waitDoc(
      corrupt.doc.id,
      (d) => d.status === 'failed' && d.generation === 2,
    )
    expect(failedAgain.error_code).toBe('PARSE_CORRUPTED')
    expect((await latestJob(corrupt.doc.id)).attempt).toBe(1)
    const reportGen2 = await inject('GET', `/v1/documents/${corrupt.doc.id}/error-report`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(reportGen2, 200)
    expect(reportGen2.body).toContain('文档代次：2')

    // Scanned PDF with no text layer.
    const scanned = await createUploadedDoc(
      'm302-scan.pdf',
      'application/pdf',
      buildPdf(['']),
      `m302-scan-${stamp}`,
    )
    await runner!.sweep()
    const failedScan = await waitDoc(scanned.doc.id, (d) => d.status === 'failed')
    expect(failedScan.error_code).toBe('PARSE_EMPTY_TEXT')
    expect(failedScan.error_message).toContain('扫描件')
    expect((await latestJob(scanned.doc.id)).attempt).toBe(1)
    const scanReport = await inject('GET', `/v1/documents/${scanned.doc.id}/error-report`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(scanReport, 200)
    expect(scanReport.body).toContain('PARSE_EMPTY_TEXT')
    expect(scanReport.body).toContain('扫描件')
  }, 30_000)

  it('recovers stale running jobs and re-enqueues without creating duplicate documents', async () => {
    const stale = await createUploadedDoc(
      'm302-stale.md',
      'text/markdown',
      '# 卡死恢复测试\n正文内容',
      `m302-stale-${stamp}`,
    )
    const job = await latestJob(stale.doc.id)
    await adminPool.query(
      `UPDATE async_jobs
       SET status = 'running', attempt = 1, progress = 20,
           started_at = now() - interval '2 hours'
       WHERE id = $1`,
      [job.id],
    )
    await adminPool.query(
      `UPDATE kb_documents SET status = 'processing', updated_at = now() WHERE id = $1`,
      [stale.doc.id],
    )
    const sweep = await runner!.sweep()
    expect(sweep.recovered).toBeGreaterThanOrEqual(1)
    const indexed = await waitDoc(stale.doc.id, (d) => d.status === 'indexed')
    expect(indexed.progress).toBe(100)
    expect(indexed.char_count).toBeGreaterThan(0)
    const recovered = await latestJob(stale.doc.id)
    expect(recovered.status).toBe('succeeded')
    expect(recovered.attempt).toBe(2)
    const count = await adminPool.query<{ total: string }>(
      'SELECT count(*)::text AS total FROM kb_documents WHERE file_id = $1',
      [stale.fileId],
    )
    expect(count.rows[0]?.total).toBe('1')
  }, 30_000)

  it('auto-retries INGEST_TIMEOUT with backoff up to 3 attempts and manual retry resets attempts', async () => {
    const retryDoc = await createUploadedDoc(
      'm302-retry.md',
      'text/markdown',
      '# 超时重试测试\n正文内容',
      `m302-retry-${stamp}`,
    )
    const job = await latestJob(retryDoc.doc.id)
    expect(job.attempt).toBe(0)

    const first = await workerDist.processKbIngestJob({
      pool: workerPool,
      storage,
      redis,
      jobId: job.id,
      userId: userAId,
      timeoutMs: 5,
      memoryMb: 256,
      embedTexts: embedTextsStub,
    })
    expect(first).toMatchObject({
      processed: false,
      reason: 'retry_scheduled',
      errorCode: 'INGEST_TIMEOUT',
    })
    let row = await adminPool.query<{
      status: string
      attempt: number
      error_code: string | null
      run_after: Date
      finished_at: Date | null
    }>(`SELECT status, attempt, error_code, run_after, finished_at FROM async_jobs WHERE id = $1`, [
      job.id,
    ])
    expect(row.rows[0]?.status).toBe('queued')
    expect(row.rows[0]?.attempt).toBe(1)
    expect(row.rows[0]?.error_code).toBe('INGEST_TIMEOUT')
    expect(row.rows[0]?.run_after.getTime()).toBeGreaterThan(Date.now())
    const docProcessing = await inject('GET', `/v1/documents/${retryDoc.doc.id}`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(docProcessing, 200)
    expect((docProcessing.json() as DocumentBody).status).toBe('processing')
    expect((docProcessing.json() as DocumentBody).progress).toBe(5)

    await adminPool.query(
      `UPDATE async_jobs SET run_after = now() - interval '1 second' WHERE id = $1`,
      [job.id],
    )
    const second = await workerDist.processKbIngestJob({
      pool: workerPool,
      storage,
      redis,
      jobId: job.id,
      userId: userAId,
      timeoutMs: 5,
      memoryMb: 256,
      embedTexts: embedTextsStub,
    })
    expect(second).toMatchObject({ reason: 'retry_scheduled', errorCode: 'INGEST_TIMEOUT' })
    expect((await latestJob(retryDoc.doc.id)).attempt).toBe(2)

    await adminPool.query(
      `UPDATE async_jobs SET run_after = now() - interval '1 second' WHERE id = $1`,
      [job.id],
    )
    const third = await workerDist.processKbIngestJob({
      pool: workerPool,
      storage,
      redis,
      jobId: job.id,
      userId: userAId,
      timeoutMs: 5,
      memoryMb: 256,
      embedTexts: embedTextsStub,
    })
    expect(third).toMatchObject({ processed: false, reason: 'failed', errorCode: 'INGEST_TIMEOUT' })
    row = await adminPool.query(
      `SELECT status, attempt, error_code, run_after, finished_at FROM async_jobs WHERE id = $1`,
      [job.id],
    )
    expect(row.rows[0]?.status).toBe('failed')
    expect(row.rows[0]?.attempt).toBe(3)
    expect(row.rows[0]?.error_code).toBe('INGEST_TIMEOUT')
    expect(row.rows[0]?.finished_at).not.toBeNull()
    const failedDoc = await waitDoc(retryDoc.doc.id, (d) => d.status === 'failed')
    expect(failedDoc.error_code).toBe('INGEST_TIMEOUT')
    expect(failedDoc.error_message).toContain('超时')

    const retryRes = await inject('POST', `/v1/documents/${retryDoc.doc.id}/retry`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(retryRes, 202)
    const retrying = retryRes.json() as DocumentBody
    expect(retrying.status).toBe('processing')
    expect(retrying.generation).toBe(2)
    const newJob = await latestJob(retryDoc.doc.id)
    expect(newJob.id).not.toBe(job.id)
    expect(newJob.status).toBe('queued')
    expect(newJob.attempt).toBe(0)
    expect(newJob.max_attempts).toBe(3)
    const jobCount = await adminPool.query<{ total: string }>(
      `SELECT count(*)::text AS total FROM async_jobs WHERE type = 'kb_ingest' AND payload->>'document_id' = $1`,
      [retryDoc.doc.id],
    )
    expect(jobCount.rows[0]?.total).toBe('2')

    const deleted = await inject('DELETE', `/v1/documents/${retryDoc.doc.id}`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(deleted, 204)
    docIds.splice(docIds.indexOf(retryDoc.doc.id), 1)
    const canceled = await adminPool.query<{ status: string }>(
      `SELECT status FROM async_jobs WHERE id = $1`,
      [newJob.id],
    )
    expect(canceled.rows[0]?.status).toBe('canceled')
  })
})
