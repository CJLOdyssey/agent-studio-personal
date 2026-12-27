import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'
import { ObjectStorage } from '../infra/object-storage.js'

const { Pool } = pg
const enabled = process.env.RUN_INTEGRATION === '1'
const KB_MAX_BYTES = 1024 * 1024
const UPLOAD_QUOTA_BYTES = 4_000_000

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
  error: { code: string; message: string; request_id: string; details?: unknown }
}

interface FileBody {
  id: string
  name: string
  purpose: string
  size: number
  mime: string
  created_at: string
  object_key?: string
}

interface DocumentBody {
  id: string
  kb_id: string
  name: string
  file_id: string | null
  size_bytes: number
  source_type: string
  status: string
  enabled: boolean
  chunk_mode: string
  chunk_size: number | null
  chunk_overlap: number | null
  chunk_count: number
  char_count: number
  generation: number
  created_at: string
  updated_at: string
}

interface KnowledgeBaseBody {
  id: string
  name: string
  description: string | null
  embedding_model_id: string
  status: string
  document_count: number
  chunk_count: number
}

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
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 400)}`)
  }
}

function multipartBody(input: {
  name: string
  mime: string
  content: Buffer | string
  purpose?: string
  omitPurpose?: boolean
  fileFirst?: boolean
}): { payload: Buffer; contentType: string } {
  const boundary = `----m301${randomUUID().replaceAll('-', '')}`
  const content =
    typeof input.content === 'string' ? Buffer.from(input.content, 'utf8') : input.content
  const purposePart = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\n${input.purpose ?? 'kb_document'}\r\n`,
  )
  const filePart = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${input.name}"\r\nContent-Type: ${input.mime}\r\n\r\n`,
    ),
    content,
    Buffer.from('\r\n'),
  ])
  const end = Buffer.from(`--${boundary}--\r\n`)
  const chunks: Buffer[] = []
  if (input.fileFirst) {
    chunks.push(filePart)
    if (!input.omitPurpose) chunks.push(purposePart)
  } else {
    if (!input.omitPurpose) chunks.push(purposePart)
    chunks.push(filePart)
  }
  chunks.push(end)
  return {
    payload: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  }
}

describe.skipIf(!enabled)('M3-01 KB upload, validation, storage and ownership', () => {
  const capture = new CaptureMailProvider()
  const stamp = Date.now().toString(36)
  const ipBase = Math.floor(Math.random() * 80) + 100
  const emails: string[] = []
  const ips: string[] = []
  const refreshTokens: string[] = []
  const userIds: string[] = []
  const docIds: string[] = []
  let seq = 0
  let runtime: ApiRuntime
  let instance: TestInstance
  let adminPool: pg.Pool
  let redis: Redis
  let storage: ObjectStorage
  let tokenA = ''
  let tokenB = ''
  let userAId = ''
  let userBId = ''
  let kbId = ''
  let invalidCount = 0
  let parserFileId = ''
  let docxFileId = ''
  let csvFileId = ''
  let longMdFileId = ''
  let pdfContent = Buffer.alloc(0)
  let longMdContent = Buffer.alloc(0)
  let quotaFileId = ''
  let primaryDocId = ''
  let primaryFileId = ''
  let embeddingModelId = ''

  const nextEmail = (tag: string): string => {
    seq += 1
    const email = `m301_${tag}_${stamp}_${seq}@example.test`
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

  const upload = (
    token: string,
    input: {
      name: string
      mime: string
      content: Buffer | string
      purpose?: string
      omitPurpose?: boolean
      fileFirst?: boolean
    },
  ): Promise<InjectResult> => {
    const body = multipartBody(input)
    return inject('POST', '/v1/files', {
      payload: body.payload,
      headers: authHeaders(token, { 'content-type': body.contentType }),
    })
  }

  const createDocument = (
    token: string,
    targetKbId: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<InjectResult> =>
    inject('POST', `/v1/knowledge-bases/${targetKbId}/documents`, {
      payload,
      headers: authHeaders(token, {
        'content-type': 'application/json',
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
      }),
    })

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

    const a = await login(nextEmail('a'), nextIp())
    const b = await login(nextEmail('b'), nextIp())
    tokenA = a.accessToken
    userAId = a.userId
    tokenB = b.accessToken
    userBId = b.userId

    const providerRes = await inject('POST', '/v1/providers', {
      payload: {
        vendor_option: 'deepseek',
        api_key: 'm301-placeholder-provider-key-0123456789',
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
        name: 'M3-01 嵌入模型',
        provider_id: provider.id,
        model_key: 'm301-embed',
        type: 'embedding',
        embedding_dim: 8,
      },
      headers: authHeaders(tokenA),
    })
    expectStatus(embeddingRes, 201)
    const embeddingModel = embeddingRes.json() as { id: string }
    embeddingModelId = embeddingModel.id
    const chatRes = await inject('POST', '/v1/models', {
      payload: {
        name: 'M3-01 对话模型',
        provider_id: provider.id,
        model_key: 'm301-chat',
        type: 'chat',
      },
      headers: authHeaders(tokenA),
    })
    expectStatus(chatRes, 201)
    const chatModel = chatRes.json() as { id: string }

    const badEmbedding = await inject('POST', '/v1/knowledge-bases', {
      payload: { name: '错误模型知识库', embedding_model_id: chatModel.id },
      headers: authHeaders(tokenA),
    })
    expectStatus(badEmbedding, 400)
    expect((badEmbedding.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR')

    const badVision = await inject('POST', '/v1/knowledge-bases', {
      payload: {
        name: '错误视觉模型',
        embedding_model_id: embeddingModel.id,
        vlm_model_id: chatModel.id,
      },
      headers: authHeaders(tokenA),
    })
    expectStatus(badVision, 400)

    const created = await inject('POST', '/v1/knowledge-bases', {
      payload: {
        name: 'M3-01 测试知识库',
        description: '上传与对象存储验收',
        embedding_model_id: embeddingModel.id,
        agent_model_id: chatModel.id,
      },
      headers: authHeaders(tokenA),
    })
    expectStatus(created, 201)
    const kb = created.json() as KnowledgeBaseBody
    kbId = kb.id
    expect(kb.name).toBe('M3-01 测试知识库')
    expect(kb.status).toBe('ready')
    expect(kb.document_count).toBe(0)
    expect(kb.chunk_count).toBe(0)
    expect(kb).not.toHaveProperty('search_config')
  }, 45_000)

  afterAll(async () => {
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
    await adminPool?.end().catch(() => undefined)
    await runtime?.close().catch(() => undefined)
  })

  it('enforces KB name uniqueness, ownership and model rules', async () => {
    const duplicate = await inject('POST', '/v1/knowledge-bases', {
      payload: {
        name: '  m3-01 测试知识库  ',
        embedding_model_id: embeddingModelId,
      },
      headers: authHeaders(tokenA),
    })
    expectStatus(duplicate, 409)
    expect((duplicate.json() as ErrorBody).error.code).toBe('CONFLICT')

    const crossUser = await inject('GET', `/v1/knowledge-bases/${kbId}`, {
      headers: authHeaders(tokenB),
    })
    expectStatus(crossUser, 404)

    const detailA = await inject('GET', `/v1/knowledge-bases/${kbId}`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(detailA, 200)
    expect((detailA.json() as KnowledgeBaseBody).id).toBe(kbId)

    const listB = await inject('GET', '/v1/knowledge-bases', {
      headers: authHeaders(tokenB),
    })
    expectStatus(listB, 200)
    expect((listB.json() as { items: KnowledgeBaseBody[] }).items).toHaveLength(0)

    const listA = await inject('GET', '/v1/knowledge-bases?q=M3-01', {
      headers: authHeaders(tokenA),
    })
    expectStatus(listA, 200)
    expect((listA.json() as { items: KnowledgeBaseBody[] }).items.map((item) => item.id)).toContain(
      kbId,
    )

    const blankName = await inject('POST', '/v1/knowledge-bases', {
      payload: { name: '   ', embedding_model_id: randomUUID() },
      headers: authHeaders(tokenA),
    })
    expectStatus(blankName, 400)
    expect(userBId).not.toBe(userAId)
  })

  it('uploads valid kb documents to object storage and rejects invalid/oversize files without DB rows', async () => {
    pdfContent = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'latin1')
    const pdfRes = await upload(tokenA, {
      name: 'handbook.pdf',
      mime: 'application/pdf',
      content: pdfContent,
    })
    expectStatus(pdfRes, 201)
    const pdfFile = pdfRes.json() as FileBody
    expect(pdfFile.purpose).toBe('kb_document')
    expect(pdfFile.name).toBe('handbook.pdf')
    expect(pdfFile.mime).toBe('application/pdf')
    expect(pdfFile.size).toBe(pdfContent.byteLength)
    expect(pdfFile).not.toHaveProperty('object_key')
    parserFileId = pdfFile.id
    primaryFileId = pdfFile.id

    const docxContent = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.from('m301-docx-placeholder-container'),
    ])
    const docxRes = await upload(tokenA, {
      name: 'manual.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      content: docxContent,
    })
    expectStatus(docxRes, 201)
    docxFileId = (docxRes.json() as FileBody).id

    const longText = `# 大文档\n${'a'.repeat(600 * 1024)}`
    longMdContent = Buffer.from(longText, 'utf8')
    const mdRes = await upload(tokenA, {
      name: 'large.md',
      mime: 'text/markdown',
      content: longMdContent,
    })
    expectStatus(mdRes, 201)
    const mdFile = mdRes.json() as FileBody
    expect(mdFile.size).toBe(longMdContent.byteLength)
    expect(mdFile.size).toBeGreaterThan(512 * 1024)
    longMdFileId = mdFile.id

    const fileFirstRes = await upload(tokenA, {
      name: 'rows.csv',
      mime: 'text/csv',
      content: 'question,answer\nq1,a1\n',
      fileFirst: true,
    })
    expectStatus(fileFirstRes, 201)
    const csvFile = fileFirstRes.json() as FileBody
    csvFileId = csvFile.id

    const dbFiles = await adminPool.query<{
      id: string
      purpose: string
      object_key: string
      status: string
      sha256: string
      size_bytes: string
      user_id: string
    }>(
      'SELECT id, purpose, object_key, status, sha256, size_bytes, user_id FROM files WHERE id = ANY($1::uuid[]) ORDER BY id',
      [[parserFileId, docxFileId, longMdFileId, csvFileId]],
    )
    expect(dbFiles.rows).toHaveLength(4)
    for (const row of dbFiles.rows) {
      expect(row.purpose).toBe('kb_document')
      expect(row.status).toBe('ready')
      expect(row.user_id).toBe(userAId)
      expect(row.object_key).toBe(`${userAId}/kb_document/${row.id}`)
      expect(row.object_key).not.toContain('handbook.pdf')
      expect(row.sha256).toMatch(/^[0-9a-f]{64}$/)
    }
    const pdfRow = dbFiles.rows.find((row) => row.id === parserFileId)!
    expect(pdfRow.sha256).toBe(createHash('sha256').update(pdfContent).digest('hex'))
    expect(Buffer.compare(await storage.getBytes(pdfRow.object_key), pdfContent)).toBe(0)
    const mdRow = dbFiles.rows.find((row) => row.id === longMdFileId)!
    expect(Buffer.compare(await storage.getBytes(mdRow.object_key), longMdContent)).toBe(0)

    const before = await adminPool.query<{ total: string }>(
      'SELECT count(*)::text AS total FROM files WHERE user_id = $1',
      [userAId],
    )
    const invalidCases: Array<{
      name: string
      mime: string
      content: Buffer | string
      purpose?: string
      omitPurpose?: boolean
      status: number
      code: string
    }> = [
      {
        name: 'payload.exe',
        mime: 'application/octet-stream',
        content: 'MZ payload',
        status: 400,
        code: 'UNSUPPORTED_FILE_TYPE',
      },
      {
        name: 'wrong-mime.pdf',
        mime: 'text/plain',
        content: pdfContent,
        status: 400,
        code: 'UNSUPPORTED_FILE_TYPE',
      },
      {
        name: 'fake.pdf',
        mime: 'application/pdf',
        content: 'not actually pdf',
        status: 400,
        code: 'UNSUPPORTED_FILE_TYPE',
      },
      {
        name: 'fake.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        content: 'not a zip',
        status: 400,
        code: 'UNSUPPORTED_FILE_TYPE',
      },
      {
        name: 'empty.md',
        mime: 'text/markdown',
        content: '',
        status: 400,
        code: 'VALIDATION_ERROR',
      },
      {
        name: 'oversize.md',
        mime: 'text/markdown',
        content: Buffer.alloc(KB_MAX_BYTES + 1, 0x61),
        status: 413,
        code: 'FILE_TOO_LARGE',
      },
      {
        name: 'notes.md',
        mime: 'text/markdown',
        content: '# hello',
        purpose: 'export',
        status: 400,
        code: 'VALIDATION_ERROR',
      },
      {
        name: 'notes.md',
        mime: 'text/markdown',
        content: '# hello',
        omitPurpose: true,
        status: 400,
        code: 'VALIDATION_ERROR',
      },
    ]
    for (const item of invalidCases) {
      const res = await upload(tokenA, item)
      expectStatus(res, item.status)
      expect((res.json() as ErrorBody).error.code, item.name).toBe(item.code)
    }
    const after = await adminPool.query<{ total: string }>(
      'SELECT count(*)::text AS total FROM files WHERE user_id = $1',
      [userAId],
    )
    expect(after.rows[0]?.total).toBe(before.rows[0]?.total)

    quotaFileId = randomUUID()
    await adminPool.query(
      `INSERT INTO files (id, user_id, purpose, object_key, original_name, ext, mime,
                          size_bytes, sha256, status)
       VALUES ($1, $2, 'kb_document', $3, 'quota.md', 'md', 'text/markdown', $4, $5, 'ready')`,
      [
        quotaFileId,
        userAId,
        `${userAId}/kb_document/${quotaFileId}-quota`,
        UPLOAD_QUOTA_BYTES,
        'a'.repeat(64),
      ],
    )
    const quotaBefore = await adminPool.query<{ total: string }>(
      'SELECT count(*)::text AS total FROM files WHERE user_id = $1',
      [userAId],
    )
    const quotaRes = await upload(tokenA, {
      name: 'over-quota.md',
      mime: 'text/markdown',
      content: '# quota',
    })
    expectStatus(quotaRes, 403)
    expect((quotaRes.json() as ErrorBody).error.code).toBe('FORBIDDEN')
    const quotaAfter = await adminPool.query<{ total: string }>(
      'SELECT count(*)::text AS total FROM files WHERE user_id = $1',
      [userAId],
    )
    expect(quotaAfter.rows[0]?.total).toBe(quotaBefore.rows[0]?.total)
    await adminPool.query('DELETE FROM files WHERE id = $1', [quotaFileId])
    quotaFileId = ''
    invalidCount = Number(after.rows[0]?.total ?? 0)
    expect(invalidCount).toBe(4)
  })

  it('creates pending documents transactionally with outbox and idempotency', async () => {
    const missingKey = await createDocument(tokenA, kbId, { file_id: parserFileId })
    expectStatus(missingKey, 400)
    const missingDetails = (missingKey.json() as ErrorBody).error.details as Array<{
      field: string
      reason: string
    }>
    expect(missingDetails[0]?.field).toBe('Idempotency-Key')
    expect(missingDetails[0]?.reason).toBe('required')

    const createRes = await createDocument(
      tokenA,
      kbId,
      { file_id: parserFileId },
      `m301-doc-${stamp}-1`,
    )
    expectStatus(createRes, 202)
    const doc = createRes.json() as DocumentBody
    primaryDocId = doc.id
    docIds.push(doc.id)
    expect(doc).not.toHaveProperty('object_key')
    expect(doc.kb_id).toBe(kbId)
    expect(doc.name).toBe('handbook.pdf')
    expect(doc.file_id).toBe(parserFileId)
    expect(doc.status).toBe('pending')
    expect(doc.source_type).toBe('upload')
    expect(doc.enabled).toBe(true)
    expect(doc.chunk_mode).toBe('auto')
    expect(doc.chunk_size).toBeNull()
    expect(doc.chunk_overlap).toBeNull()
    expect(doc.size_bytes).toBe(pdfContent.byteLength)
    expect(doc.generation).toBe(1)

    const dbDoc = await adminPool.query<{
      id: string
      user_id: string
      status: string
      file_id: string
      chunk_count: number
    }>('SELECT id, user_id, status, file_id, chunk_count FROM kb_documents WHERE id = $1', [doc.id])
    expect(dbDoc.rows[0]).toMatchObject({
      id: doc.id,
      user_id: userAId,
      status: 'pending',
      file_id: parserFileId,
      chunk_count: 0,
    })

    const job = await adminPool.query<{
      id: string
      type: string
      status: string
      payload: Record<string, unknown>
    }>(
      `SELECT id, type, status, payload FROM async_jobs
       WHERE user_id = $1 AND type = 'kb_ingest' AND payload->>'document_id' = $2`,
      [userAId, doc.id],
    )
    expect(job.rows).toHaveLength(1)
    expect(job.rows[0]?.status).toBe('queued')
    expect(job.rows[0]?.payload.kb_id).toBe(kbId)
    expect(job.rows[0]?.payload.idempotency_key).toBe(`m301-doc-${stamp}-1`)
    expect(job.rows[0]?.payload.request_hash).toMatch(/^[0-9a-f]{64}$/)

    const outbox = await adminPool.query<{
      id: string
      aggregate_type: string
      event_type: string
      status: string
      payload: Record<string, unknown>
    }>(
      `SELECT id, aggregate_type, event_type, status, payload
       FROM outbox WHERE aggregate_type = 'kb_document' AND aggregate_id = $1`,
      [doc.id],
    )
    expect(outbox.rows).toHaveLength(1)
    expect(outbox.rows[0]).toMatchObject({
      aggregate_type: 'kb_document',
      event_type: 'kb.document.ingest',
      status: 'pending',
    })
    expect(outbox.rows[0]?.payload).toEqual({
      job_id: job.rows[0]!.id,
      document_id: doc.id,
      kb_id: kbId,
    })

    const repeat = await createDocument(
      tokenA,
      kbId,
      { file_id: parserFileId },
      `m301-doc-${stamp}-1`,
    )
    expectStatus(repeat, 202)
    expect((repeat.json() as DocumentBody).id).toBe(doc.id)
    const counts = await adminPool.query<{ docs: string; jobs: string; outbox: string }>(
      `SELECT
         (SELECT count(*) FROM kb_documents WHERE kb_id = $1)::text AS docs,
         (SELECT count(*) FROM async_jobs WHERE user_id = $2 AND type = 'kb_ingest')::text AS jobs,
         (SELECT count(*) FROM outbox WHERE aggregate_id = $3)::text AS outbox`,
      [kbId, userAId, doc.id],
    )
    expect(counts.rows[0]).toEqual({ docs: '1', jobs: '1', outbox: '1' })

    const conflict = await createDocument(
      tokenA,
      kbId,
      { file_id: docxFileId },
      `m301-doc-${stamp}-1`,
    )
    expectStatus(conflict, 409)
    expect((conflict.json() as ErrorBody).error.code).toBe('CONFLICT')

    const secondRes = await createDocument(
      tokenA,
      kbId,
      { file_id: longMdFileId, chunk_mode: 'custom', chunk_size: 500, chunk_overlap: 100 },
      `m301-doc-${stamp}-2`,
    )
    expectStatus(secondRes, 202)
    const second = secondRes.json() as DocumentBody
    docIds.push(second.id)
    expect(second.name).toBe('large.md')
    expect(second.chunk_mode).toBe('custom')
    expect(second.chunk_size).toBe(500)
    expect(second.chunk_overlap).toBe(100)

    const blankNameRes = await createDocument(
      tokenA,
      kbId,
      { file_id: csvFileId, name: '年度报告' },
      `m301-doc-${stamp}-3`,
    )
    expectStatus(blankNameRes, 202)
    const csvDoc = blankNameRes.json() as DocumentBody
    docIds.push(csvDoc.id)
    expect(csvDoc.name).toBe('年度报告.csv')

    const extraPdfContent = Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1')
    const extraPdf = await upload(tokenA, {
      name: 'handbook.pdf',
      mime: 'application/pdf',
      content: extraPdfContent,
    })
    expectStatus(extraPdf, 201)
    const extraPdfId = (extraPdf.json() as FileBody).id
    const duplicateNameRes = await createDocument(
      tokenA,
      kbId,
      { file_id: extraPdfId },
      `m301-doc-${stamp}-4`,
    )
    expectStatus(duplicateNameRes, 202)
    const duplicateDoc = duplicateNameRes.json() as DocumentBody
    docIds.push(duplicateDoc.id)
    expect(duplicateDoc.name).toBe('handbook (2).pdf')

    const badOverlap = await createDocument(
      tokenA,
      kbId,
      { file_id: docxFileId, chunk_mode: 'custom', chunk_size: 400, chunk_overlap: 201 },
      `m301-doc-${stamp}-5`,
    )
    expectStatus(badOverlap, 400)
    const autoWithSize = await createDocument(
      tokenA,
      kbId,
      { file_id: docxFileId, chunk_mode: 'auto', chunk_size: 800 },
      `m301-doc-${stamp}-6`,
    )
    expectStatus(autoWithSize, 400)

    const sameFileAgain = await createDocument(
      tokenA,
      kbId,
      { file_id: parserFileId },
      `m301-doc-${stamp}-7`,
    )
    expectStatus(sameFileAgain, 409)

    const crossUserCreate = await createDocument(
      tokenB,
      kbId,
      { file_id: parserFileId },
      `m301-doc-${stamp}-8`,
    )
    expectStatus(crossUserCreate, 404)

    const detail = await inject('GET', `/v1/documents/${doc.id}`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(detail, 200)
    expect((detail.json() as DocumentBody).id).toBe(doc.id)
    const crossDetail = await inject('GET', `/v1/documents/${doc.id}`, {
      headers: authHeaders(tokenB),
    })
    expectStatus(crossDetail, 404)

    const listRes = await inject('GET', `/v1/knowledge-bases/${kbId}/documents`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(listRes, 200)
    const list = listRes.json() as { items: DocumentBody[]; next_cursor: string | null }
    expect(list.items.map((item) => item.id)).toContain(doc.id)
    expect(list.items).toHaveLength(4)

    const kbDetail = await inject('GET', `/v1/knowledge-bases/${kbId}`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(kbDetail, 200)
    expect((kbDetail.json() as KnowledgeBaseBody).document_count).toBe(4)

    const unknownField = await createDocument(
      tokenA,
      kbId,
      { file_id: docxFileId, object_key: '/etc/passwd' },
      `m301-doc-${stamp}-9`,
    )
    expectStatus(unknownField, 400)
  })

  it('imports template CSV as kb_ingest job and rejects non-csv files', async () => {
    const csvContent = '问题,答案,来源\n如何退款,联系客服,帮助中心\n'
    const csvRes = await upload(tokenA, {
      name: 'faq_template.csv',
      mime: 'text/csv',
      content: csvContent,
    })
    expectStatus(csvRes, 201)
    const csvFile = csvRes.json() as FileBody
    expect(csvFile.purpose).toBe('kb_document')

    const importCsv = (
      targetKbId: string,
      payload: Record<string, unknown>,
      idempotencyKey?: string,
    ): Promise<InjectResult> =>
      inject('POST', `/v1/knowledge-bases/${targetKbId}/documents/import-csv`, {
        payload,
        headers: authHeaders(tokenA, {
          'content-type': 'application/json',
          ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
        }),
      })

    const idemKey = `m301-csv-${stamp}-1`
    const first = await importCsv(kbId, { file_id: csvFile.id }, idemKey)
    expectStatus(first, 202)
    const job = first.json() as {
      id: string
      type: string
      status: string
      progress: number
      attempt: number
      max_attempts: number
      created_at: string
    }
    expect(job.type).toBe('kb_ingest')
    expect(job.status).toBe('queued')
    expect(job.progress).toBe(0)
    expect(job.attempt).toBe(0)
    expect(job.max_attempts).toBe(3)

    const csvDoc = await adminPool.query<{
      id: string
      source_type: string
      status: string
      file_id: string
      name: string
    }>('SELECT id, source_type, status, file_id, name FROM kb_documents WHERE file_id = $1', [
      csvFile.id,
    ])
    expect(csvDoc.rows[0]).toMatchObject({
      source_type: 'csv_import',
      status: 'pending',
      file_id: csvFile.id,
      name: 'faq_template.csv',
    })
    const csvDocId = csvDoc.rows[0]!.id
    docIds.push(csvDocId)

    const jobRow = await adminPool.query<{ type: string; status: string }>(
      'SELECT type, status FROM async_jobs WHERE id = $1',
      [job.id],
    )
    expect(jobRow.rows[0]).toMatchObject({ type: 'kb_ingest', status: 'queued' })

    const audit = await adminPool.query<{ action: string; metadata: Record<string, unknown> }>(
      `SELECT action, metadata FROM audit_logs
       WHERE user_id = $1 AND action LIKE 'kb.document%'
       ORDER BY ts DESC LIMIT 5`,
      [userAId],
    )
    const csvAudit = audit.rows.find((row) => row.action === 'kb.document.import_csv')
    expect(csvAudit).toBeTruthy()
    expect(csvAudit?.metadata).toMatchObject({
      kb_id: kbId,
      document_id: csvDocId,
      source_type: 'csv_import',
    })

    const repeat = await importCsv(kbId, { file_id: csvFile.id }, idemKey)
    expectStatus(repeat, 202)
    expect((repeat.json() as { id: string }).id).toBe(job.id)
    const repeatCount = await adminPool.query<{ docs: string; jobs: string }>(
      `SELECT
         (SELECT count(*) FROM kb_documents WHERE file_id = $1)::text AS docs,
         (SELECT count(*) FROM async_jobs WHERE payload->>'document_id' = $2)::text AS jobs`,
      [csvFile.id, csvDocId],
    )
    expect(repeatCount.rows[0]).toEqual({ docs: '1', jobs: '1' })

    const conflict = await importCsv(kbId, { file_id: csvFile.id }, `${idemKey}-other`)
    expectStatus(conflict, 409)

    const notCsv = await importCsv(kbId, { file_id: parserFileId }, `m301-csv-${stamp}-2`)
    expectStatus(notCsv, 400)
    const notCsvBody = notCsv.json() as ErrorBody
    expect(notCsvBody.error.code).toBe('VALIDATION_ERROR')
    expect(notCsvBody.error.message).toBe('模板导入仅支持 CSV 文件')
    const notCsvDetails = notCsvBody.error.details as Array<{ field: string; reason: string }>
    expect(notCsvDetails[0]).toMatchObject({ field: 'file_id', reason: 'unsupported_type' })

    const missingKey = await importCsv(kbId, { file_id: csvFile.id })
    expectStatus(missingKey, 400)
    const missingDetails = (missingKey.json() as ErrorBody).error.details as Array<{
      field: string
      reason: string
    }>
    expect(missingDetails[0]).toMatchObject({ field: 'Idempotency-Key', reason: 'required' })
  })

  it('enforces ownership on download/delete and cleans up object storage with compensation audit', async () => {
    const download = await inject('GET', `/v1/files/${parserFileId}/download`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(download, 302)
    expect(download.headers['cache-control']).toBe('no-store')
    const location = String(download.headers.location ?? '')
    expect(location).toContain(runtime.config.S3_ENDPOINT.replace(/\/$/, ''))
    const fetched = await fetch(location)
    expect(fetched.status).toBe(200)
    expect(Buffer.compare(Buffer.from(await fetched.arrayBuffer()), pdfContent)).toBe(0)

    const withArbitraryPath = await inject(
      'GET',
      `/v1/files/${parserFileId}/download?path=${encodeURIComponent('/etc/passwd')}`,
      { headers: authHeaders(tokenA) },
    )
    expectStatus(withArbitraryPath, 302)
    const fetched2 = await fetch(String(withArbitraryPath.headers.location ?? ''))
    expect(Buffer.compare(Buffer.from(await fetched2.arrayBuffer()), pdfContent)).toBe(0)

    const crossDownload = await inject('GET', `/v1/files/${parserFileId}/download`, {
      headers: authHeaders(tokenB),
    })
    expectStatus(crossDownload, 404)
    const badIdDownload = await inject('GET', '/v1/files/../../etc/passwd/download', {
      headers: authHeaders(tokenA),
    })
    expectStatus(badIdDownload, 404)
    const invalidUuidDownload = await inject('GET', '/v1/files/not-a-uuid/download', {
      headers: authHeaders(tokenA),
    })
    expectStatus(invalidUuidDownload, 404)

    const crossDelete = await inject('DELETE', `/v1/documents/${primaryDocId}`, {
      headers: authHeaders(tokenB),
    })
    expectStatus(crossDelete, 404)
    const stillThere = await inject('GET', `/v1/documents/${primaryDocId}`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(stillThere, 200)

    const pdfRow = await adminPool.query<{ object_key: string }>(
      'SELECT object_key FROM files WHERE id = $1',
      [primaryFileId],
    )
    const objectKey = pdfRow.rows[0]!.object_key

    const deleted = await inject('DELETE', `/v1/documents/${primaryDocId}`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(deleted, 204)
    const gone = await inject('GET', `/v1/documents/${primaryDocId}`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(gone, 404)
    const fileAfter = await adminPool.query<{ status: string }>(
      'SELECT status FROM files WHERE id = $1',
      [primaryFileId],
    )
    expect(fileAfter.rows[0]?.status).toBe('deleted')
    const cleanup = await adminPool.query<{
      status: string
      resource_type: string
      resource_id: string
      object_key: string
      attempt: number
    }>(
      `SELECT status, resource_type, resource_id, object_key, attempt
       FROM cleanup_jobs WHERE user_id = $1 AND resource_id = $2`,
      [userAId, primaryFileId],
    )
    expect(cleanup.rows).toHaveLength(1)
    expect(cleanup.rows[0]).toMatchObject({
      status: 'succeeded',
      resource_type: 'file',
      resource_id: primaryFileId,
      object_key: objectKey,
      attempt: 0,
    })
    await expect(storage.getBytes(objectKey)).rejects.toThrow()

    const canceledJob = await adminPool.query<{ status: string }>(
      `SELECT status FROM async_jobs WHERE user_id = $1 AND type = 'kb_ingest'
         AND payload->>'document_id' = $2`,
      [userAId, primaryDocId],
    )
    expect(canceledJob.rows[0]?.status).toBe('canceled')
    const outboxGone = await adminPool.query(
      `SELECT 1 FROM outbox WHERE aggregate_type = 'kb_document' AND aggregate_id = $1`,
      [primaryDocId],
    )
    expect(outboxGone.rowCount).toBe(0)
    const afterDownload = await inject('GET', `/v1/files/${primaryFileId}/download`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(afterDownload, 404)
    const deleteAgain = await inject('DELETE', `/v1/documents/${primaryDocId}`, {
      headers: authHeaders(tokenA),
    })
    expectStatus(deleteAgain, 404)

    docIds.splice(docIds.indexOf(primaryDocId), 1)
  })
})
