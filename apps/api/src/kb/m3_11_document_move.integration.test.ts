import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'
import { ObjectStorage } from '../infra/object-storage.js'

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
  error: { code: string; message: string; request_id: string }
}

interface DocumentBody {
  id: string
  kb_id: string
  name: string
  status: string
  chunk_count: number
  generation: number
}

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body.slice(0, 400)}`)
  }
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

function multipartBody(input: { name: string; content: string }): {
  payload: Buffer
  contentType: string
} {
  const boundary = `----m311${randomUUID().replaceAll('-', '')}`
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nkb_document\r\n`,
    ),
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${input.name}"\r\nContent-Type: text/markdown\r\n\r\n`,
    ),
    Buffer.from(input.content, 'utf8'),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  return { payload, contentType: `multipart/form-data; boundary=${boundary}` }
}

describe.skipIf(!enabled)('M3-11 KB document move', () => {
  const capture = new CaptureMailProvider()
  const stamp = Date.now().toString(36)
  const emails: string[] = []
  const refreshTokens: string[] = []
  const userIds: string[] = []
  const docIds: string[] = []
  let runtime: ApiRuntime
  let instance: TestInstance
  let adminPool: pg.Pool
  let redis: Redis
  let storage: ObjectStorage
  let token = ''
  let userId = ''
  let kbSrcId = ''
  let kbSameId = ''
  let kbOtherId = ''
  let embedSrcModelId = ''
  let embedOtherModelId = ''
  let docSameId = ''
  let docCrossId = ''
  let docDupeId = ''
  let docBlankId = ''

  const inject = async (
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
    url: string,
    opts: { payload?: unknown; headers?: Record<string, string> } = {},
  ): Promise<InjectResult> =>
    instance.inject({ method, url, payload: opts.payload, headers: opts.headers })

  const authHeaders = (extra: Record<string, string> = {}) => ({
    authorization: `Bearer ${token}`,
    ...extra,
  })

  const login = async (email: string): Promise<{ accessToken: string; id: string }> => {
    emails.push(email)
    const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
    await redis.del(`auth:rl:cooldown:${hash}`)
    const sent = await inject('POST', '/v1/auth/email/send', { payload: { email } })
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
    })
    expectStatus(verify, 200)
    const body = verify.json() as { access_token: string; user: { id: string } }
    refreshTokens.push(cookieToken(verify))
    userIds.push(body.user.id)
    return { accessToken: body.access_token, id: body.user.id }
  }

  const uploadFile = async (name: string, content: string): Promise<string> => {
    const body = multipartBody({ name, content })
    const res = await inject('POST', '/v1/files', {
      payload: body.payload,
      headers: authHeaders({ 'content-type': body.contentType }),
    })
    expectStatus(res, 201)
    return (res.json() as { id: string }).id
  }

  /** 直接落库造一份已索引文档，避免 worker 介入影响移动前置状态断言。 */
  const seedDocument = async (input: {
    kbId: string
    name: string
    embeddingModelId: string
    sourceType: 'upload' | 'blank'
    chunks: number
    generation?: number
  }): Promise<string> => {
    const fileId =
      input.sourceType === 'upload' ? await uploadFile(input.name, '移动用例内容') : null
    const generation = input.generation ?? 1
    const inserted = await adminPool.query<{ id: string }>(
      `INSERT INTO kb_documents
         (user_id, kb_id, file_id, name, source_type, size_bytes, status, chunk_mode,
          chunk_count, char_count, generation)
       VALUES ($1, $2, $3, $4, $5::document_source_type, $6, 'indexed'::document_status, 'auto',
               $7, $8, $9)
       RETURNING id`,
      [
        userId,
        input.kbId,
        fileId,
        input.name,
        input.sourceType,
        fileId ? 24 : 0,
        input.chunks,
        input.chunks * 10,
        generation,
      ],
    )
    const documentId = inserted.rows[0]!.id
    docIds.push(documentId)
    for (let index = 1; index <= input.chunks; index += 1) {
      const content = `${input.name} 第 ${index} 段内容`
      await adminPool.query(
        `INSERT INTO kb_chunks
           (user_id, kb_id, document_id, generation, seq, content, token_count,
            embedding_model_id, embedding_dim, embedding, search_tsv)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::vector, to_tsvector('simple', $6))`,
        [
          userId,
          input.kbId,
          documentId,
          generation,
          index,
          content,
          3,
          input.embeddingModelId,
          8,
          '[0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8]',
        ],
      )
    }
    return documentId
  }

  const move = (documentId: string, targetKbId: string): Promise<InjectResult> =>
    inject('POST', `/v1/documents/${documentId}/move`, {
      payload: { target_kb_id: targetKbId },
      headers: authHeaders({ 'content-type': 'application/json' }),
    })

  beforeAll(async () => {
    runtime = await createApp({ mailProvider: capture })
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

    const account = await login(`m311_move_${stamp}@example.test`)
    token = account.accessToken
    userId = account.id

    const providerRes = await inject('POST', '/v1/providers', {
      payload: {
        vendor_option: 'deepseek',
        api_key: 'm311-placeholder-provider-key-0123456789',
        verify: false,
      },
      headers: authHeaders({ 'content-type': 'application/json' }),
    })
    expectStatus(providerRes, 201)
    const provider = providerRes.json() as { id: string }
    await adminPool.query(
      `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
      [provider.id],
    )

    const createModel = async (name: string, key: string): Promise<string> => {
      const res = await inject('POST', '/v1/models', {
        payload: {
          name,
          provider_id: provider.id,
          model_key: key,
          type: 'embedding',
          embedding_dim: 8,
        },
        headers: authHeaders({ 'content-type': 'application/json' }),
      })
      expectStatus(res, 201)
      return (res.json() as { id: string }).id
    }
    embedSrcModelId = await createModel('M3-11 嵌入模型 A', `m311-embed-a-${stamp}`)
    embedOtherModelId = await createModel('M3-11 嵌入模型 B', `m311-embed-b-${stamp}`)

    const createKb = async (name: string, embeddingModelId: string): Promise<string> => {
      const res = await inject('POST', '/v1/knowledge-bases', {
        payload: { name, embedding_model_id: embeddingModelId },
        headers: authHeaders({ 'content-type': 'application/json' }),
      })
      expectStatus(res, 201)
      return (res.json() as { id: string }).id
    }
    kbSrcId = await createKb(`M3-11 源库 ${stamp}`, embedSrcModelId)
    kbSameId = await createKb(`M3-11 同模型目标库 ${stamp}`, embedSrcModelId)
    kbOtherId = await createKb(`M3-11 异模型目标库 ${stamp}`, embedOtherModelId)

    docSameId = await seedDocument({
      kbId: kbSrcId,
      name: '同模型移动.md',
      embeddingModelId: embedSrcModelId,
      sourceType: 'upload',
      chunks: 2,
    })
    docCrossId = await seedDocument({
      kbId: kbSrcId,
      name: '跨模型移动.md',
      embeddingModelId: embedSrcModelId,
      sourceType: 'upload',
      chunks: 2,
    })
    docDupeId = await seedDocument({
      kbId: kbSrcId,
      name: '冲突文档.md',
      embeddingModelId: embedSrcModelId,
      sourceType: 'upload',
      chunks: 1,
    })
    await seedDocument({
      kbId: kbSameId,
      name: '冲突文档.md',
      embeddingModelId: embedSrcModelId,
      sourceType: 'upload',
      chunks: 1,
    })
    docBlankId = await seedDocument({
      kbId: kbSrcId,
      name: '空白文档.md',
      embeddingModelId: embedSrcModelId,
      sourceType: 'blank',
      chunks: 1,
    })
  }, 60_000)

  afterAll(async () => {
    if (adminPool && userIds.length > 0) {
      const files = await adminPool
        .query<{ object_key: string }>('SELECT object_key FROM files WHERE user_id = $1', [userId])
        .catch(() => ({ rows: [] as Array<{ object_key: string }> }))
      for (const row of files.rows) {
        await storage?.deleteObject(row.object_key).catch(() => undefined)
      }
      await adminPool
        .query('DELETE FROM outbox WHERE aggregate_id = ANY($1::uuid[])', [docIds])
        .catch(() => undefined)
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
          .del(`auth:code:${hash}`, `auth:lock:${hash}`, `auth:rl:cooldown:${hash}`)
          .catch(() => undefined)
      }
    }
    for (const refresh of refreshTokens) {
      await redis?.del(`auth:refresh:used:${refresh}`).catch(() => undefined)
    }
    await redis?.quit().catch(() => undefined)
    await adminPool?.end().catch(() => undefined)
    await runtime?.close().catch(() => undefined)
  })

  it('同模型移动只改归属，不触发重算', async () => {
    const res = await move(docSameId, kbSameId)
    expectStatus(res, 200)
    const body = res.json() as DocumentBody
    expect(body.kb_id).toBe(kbSameId)
    expect(body.status).toBe('indexed')
    expect(body.generation).toBe(1)
    expect(body.chunk_count).toBe(2)

    const chunks = await adminPool.query<{ kb_id: string }>(
      'SELECT kb_id FROM kb_chunks WHERE document_id = $1',
      [docSameId],
    )
    expect(chunks.rowCount).toBe(2)
    expect(new Set(chunks.rows.map((row) => row.kb_id))).toEqual(new Set([kbSameId]))

    const jobs = await adminPool.query(
      `SELECT id FROM async_jobs WHERE payload->>'document_id' = $1`,
      [docSameId],
    )
    expect(jobs.rowCount).toBe(0)
  })

  it('目标库同名文档时拒绝并保持原归属', async () => {
    const res = await move(docDupeId, kbSameId)
    expectStatus(res, 409)
    expect((res.json() as ErrorBody).error.code).toBe('DOCUMENT_NAME_CONFLICT')

    const row = await adminPool.query<{ kb_id: string }>(
      'SELECT kb_id FROM kb_documents WHERE id = $1',
      [docDupeId],
    )
    expect(row.rows[0]!.kb_id).toBe(kbSrcId)
  })

  it('异模型目标库下非上传文档要求重新导入', async () => {
    const res = await move(docBlankId, kbOtherId)
    expectStatus(res, 409)
    expect((res.json() as ErrorBody).error.code).toBe('DOCUMENT_MOVE_REQUIRES_REUPLOAD')

    const row = await adminPool.query<{ kb_id: string; status: string }>(
      'SELECT kb_id, status::text AS status FROM kb_documents WHERE id = $1',
      [docBlankId],
    )
    expect(row.rows[0]!.kb_id).toBe(kbSrcId)
    expect(row.rows[0]!.status).toBe('indexed')
  })

  it('异模型移动清旧分块并按目标模型重建入队', async () => {
    const res = await move(docCrossId, kbOtherId)
    expectStatus(res, 200)
    const body = res.json() as DocumentBody
    expect(body.kb_id).toBe(kbOtherId)
    expect(body.status).toBe('processing')
    expect(body.generation).toBe(2)
    expect(body.chunk_count).toBe(0)

    const chunks = await adminPool.query('SELECT id FROM kb_chunks WHERE document_id = $1', [
      docCrossId,
    ])
    expect(chunks.rowCount).toBe(0)

    const jobs = await adminPool.query<{ status: string }>(
      `SELECT status::text AS status FROM async_jobs
       WHERE type = 'kb_ingest' AND payload->>'document_id' = $1`,
      [docCrossId],
    )
    expect(jobs.rowCount).toBe(1)
    expect(jobs.rows[0]!.status).toBe('queued')

    const outbox = await adminPool.query(
      `SELECT id FROM outbox WHERE event_type = 'kb.document.ingest' AND payload->>'document_id' = $1`,
      [docCrossId],
    )
    expect(outbox.rowCount).toBe(1)
  })

  it('移到自己库、目标不存在、文档不存在均被拒', async () => {
    const self = await move(docSameId, kbSameId)
    expectStatus(self, 409)

    const missingTarget = await move(docSameId, randomUUID())
    expectStatus(missingTarget, 404)

    const missingDoc = await move(randomUUID(), kbSrcId)
    expectStatus(missingDoc, 404)
  })
})
