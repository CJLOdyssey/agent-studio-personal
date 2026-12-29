import { describe, expect, it, vi } from 'vitest'
import {
  OutboundRequestError,
  type AppConfig,
  type DnsLookupFn,
  type SafeHttpResponse,
} from '@agentstudio/platform'
import type { AuditService } from '../audit/audit.service.js'
import type { ObjectStorage } from '../infra/object-storage.js'
import { KnowledgeBasesService } from './knowledge_bases_service.js'

interface DocRow {
  id: string
  user_id: string
  kb_id: string
  name: string
  status: string
  generation: number
  char_count: number
  size_bytes: number
}
interface WebsiteRow {
  id: string
  user_id: string
  kb_id: string
  url: string
  normalized_url: string
  selector: string | null
  document_id: string | null
  content_hash: string | null
  last_status: string | null
  last_error_code: string | null
  last_error_message: string | null
  last_attempt_at: Date | null
  last_synced_at: Date | null
  created_at: Date
  updated_at: Date
}

class FakeDb {
  docs = new Map<string, DocRow>()
  websites: WebsiteRow[] = []
  staging = new Map<string, { generation: number; extracted_text: string }>()
  jobs: Array<{ id: string; user_id: string; status: string; payload: Record<string, unknown> }> =
    []
  outbox: Array<Record<string, unknown>> = []
  private seq = 0

  private nextId(prefix: string): string {
    this.seq += 1
    return `${prefix}-${this.seq}`
  }

  async query(sql: string, params: unknown[] = []): Promise<{ rows: unknown[]; rowCount: number }> {
    const q = sql.replace(/\s+/g, ' ').trim()
    const ok = (rows: unknown[]) => ({ rows, rowCount: rows.length })
    if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return ok([])
    if (q.startsWith('SELECT set_config')) return ok([])
    if (q.startsWith('SELECT id FROM knowledge_bases WHERE id = $1 AND user_id = $2')) {
      return ok(params[0] === KB && params[1] === 'user1' ? [{ id: KB }] : [])
    }
    if (
      q.startsWith(
        'SELECT id, document_id, content_hash FROM kb_websites WHERE kb_id = $1 AND normalized_url = $2 AND user_id = $3 FOR UPDATE',
      )
    ) {
      const found = this.websites.find(
        (w) => w.kb_id === params[0] && w.normalized_url === params[1] && w.user_id === params[2],
      )
      return ok(
        found
          ? [{ id: found.id, document_id: found.document_id, content_hash: found.content_hash }]
          : [],
      )
    }
    if (
      q.startsWith(
        'SELECT id, generation FROM kb_documents WHERE id = $1 AND user_id = $2 FOR UPDATE',
      )
    ) {
      const doc = this.docs.get(String(params[0]))
      return ok(
        doc && doc.user_id === params[1] ? [{ id: doc.id, generation: doc.generation }] : [],
      )
    }
    if (q.startsWith("UPDATE kb_websites SET url = $3, selector = $4, last_status = 'unchanged'")) {
      const w = this.websites.find((row) => row.id === params[0])
      if (w) {
        w.url = String(params[2])
        w.selector = (params[3] as string | null) ?? null
        w.last_status = 'unchanged'
        w.last_error_code = null
        w.last_error_message = null
      }
      return ok([])
    }
    if (q.startsWith("UPDATE async_jobs SET status = 'canceled'")) {
      for (const job of this.jobs) {
        if (
          job.user_id === params[0] &&
          job.payload['document_id'] === params[1] &&
          job.status === 'queued'
        ) {
          job.status = 'canceled'
        }
      }
      return ok([])
    }
    if (q.startsWith("UPDATE kb_documents SET status = 'pending'")) {
      const doc = this.docs.get(String(params[0]))
      if (doc) {
        doc.status = 'pending'
        doc.char_count = Number(params[2])
        doc.size_bytes = Number(params[3])
        doc.generation += 1
      }
      return ok([])
    }
    if (q.startsWith('INSERT INTO kb_document_staging') && q.includes('ON CONFLICT')) {
      const doc = this.docs.get(String(params[0]))
      if (doc) {
        this.staging.set(doc.id, { generation: doc.generation, extracted_text: String(params[2]) })
      }
      return ok([])
    }
    if (q.startsWith('SELECT lower(btrim(name)) AS normalized FROM kb_documents')) {
      const names = [...this.docs.values()]
        .filter((d) => d.kb_id === params[0] && d.user_id === params[1])
        .map((d) => ({ normalized: d.name.trim().toLowerCase() }))
      return ok(names)
    }
    if (q.startsWith('INSERT INTO kb_documents') && q.includes("'website'")) {
      const id = this.nextId('doc')
      this.docs.set(id, {
        id,
        user_id: String(params[0]),
        kb_id: String(params[1]),
        name: String(params[2]),
        status: 'pending',
        generation: 1,
        char_count: 0,
        size_bytes: Number(params[3]),
      })
      return ok([{ id }])
    }
    if (q.startsWith('INSERT INTO kb_document_staging') && q.includes("'website'")) {
      this.staging.set(String(params[0]), { generation: 1, extracted_text: String(params[3]) })
      return ok([])
    }
    if (q.startsWith('INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)')) {
      const id = this.nextId('job')
      this.jobs.push({
        id,
        user_id: String(params[0]),
        status: 'queued',
        payload: JSON.parse(String(params[1])) as Record<string, unknown>,
      })
      return ok([{ id }])
    }
    if (q.startsWith('INSERT INTO outbox')) {
      this.outbox.push({ aggregate_id: params[0], payload: JSON.parse(String(params[1])) })
      return ok([])
    }
    if (
      q.startsWith(
        "UPDATE kb_websites SET url = $3, selector = $4, document_id = $5, content_hash = $6, last_status = 'synced'",
      )
    ) {
      const w = this.websites.find((row) => row.id === params[0])
      if (w) {
        w.url = String(params[2])
        w.selector = (params[3] as string | null) ?? null
        w.document_id = params[4] as string
        w.content_hash = params[5] as string
        w.last_status = 'synced'
        w.last_error_code = null
        w.last_error_message = null
      }
      return ok([])
    }
    if (
      q.startsWith(
        'INSERT INTO kb_websites (user_id, kb_id, url, normalized_url, selector, document_id, content_hash',
      )
    ) {
      const row: WebsiteRow = {
        id: this.nextId('site'),
        user_id: String(params[0]),
        kb_id: String(params[1]),
        url: String(params[2]),
        normalized_url: String(params[3]),
        selector: (params[4] as string | null) ?? null,
        document_id: params[5] as string,
        content_hash: params[6] as string,
        last_status: 'synced',
        last_error_code: null,
        last_error_message: null,
        last_attempt_at: new Date('2026-12-29T10:00:00Z'),
        last_synced_at: new Date('2026-12-29T10:00:00Z'),
        created_at: new Date('2026-12-29T10:00:00Z'),
        updated_at: new Date('2026-12-29T10:00:00Z'),
      }
      this.websites.push(row)
      return ok([])
    }
    if (
      q.startsWith(
        'UPDATE kb_websites SET url = $3, selector = $4, last_status = $5, last_error_code = $6',
      )
    ) {
      const w = this.websites.find((row) => row.id === params[0])
      if (w) {
        w.url = String(params[2])
        w.selector = (params[3] as string | null) ?? null
        w.last_status = String(params[4])
        w.last_error_code = String(params[5])
        w.last_error_message = String(params[6])
      }
      return ok([])
    }
    if (
      q.startsWith(
        'INSERT INTO kb_websites (user_id, kb_id, url, normalized_url, selector, last_status',
      )
    ) {
      const row: WebsiteRow = {
        id: this.nextId('site'),
        user_id: String(params[0]),
        kb_id: String(params[1]),
        url: String(params[2]),
        normalized_url: String(params[3]),
        selector: (params[4] as string | null) ?? null,
        document_id: null,
        content_hash: null,
        last_status: String(params[5]),
        last_error_code: String(params[6]),
        last_error_message: String(params[7]),
        last_attempt_at: new Date('2026-12-29T10:00:00Z'),
        last_synced_at: null,
        created_at: new Date('2026-12-29T10:00:00Z'),
        updated_at: new Date('2026-12-29T10:00:00Z'),
      }
      const conflict = this.websites.find(
        (w) => w.kb_id === row.kb_id && w.normalized_url === row.normalized_url,
      )
      if (conflict) Object.assign(conflict, row, { id: conflict.id })
      else this.websites.push(row)
      return ok([])
    }
    if (q.startsWith('SELECT id, kb_id, url, normalized_url, selector, document_id, last_status')) {
      const kbId = String(params[0])
      return ok(
        this.websites
          .filter((w) => w.kb_id === kbId && w.user_id === params[1])
          .map((w) => ({ ...w })),
      )
    }
    throw new Error(`unexpected sql: ${q.slice(0, 120)}`)
  }
}

const publicDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }]

function htmlResponse(body: string): SafeHttpResponse {
  return {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    body: Buffer.from(body, 'utf8'),
  }
}

function makeService(db: FakeDb, request: (url: string) => Promise<SafeHttpResponse>) {
  const service = new KnowledgeBasesService({
    pool: {
      connect: async () => ({ query: db.query.bind(db), release: () => undefined }),
    } as never,
    storage: {} as ObjectStorage,
    audit: { log: vi.fn(async () => undefined) } as unknown as AuditService,
    config: {} as AppConfig,
    websiteRequest: (url: string) => request(url),
    websiteDnsLookup: publicDns,
  })
  return service
}

const KB = '11111111-1111-4111-8111-111111111111'
const ctx = { requestId: 'req-1', ip: '127.0.0.1', userAgent: 'vitest' }

describe('网站抓取同步服务：去重 / 增量 / 站点隔离 / 重试', () => {
  it('新站点抓取成功建文档并入队；内容未变返回 unchanged 不重跑；内容变化递增代次重跑', async () => {
    const db = new FakeDb()
    let body = '<html><body><h1>标题</h1><p>版本一</p></body></html>'
    const service = makeService(db, async () => htmlResponse(body))

    const first = await service.syncWebsites(
      'user1',
      KB,
      { url: 'https://docs.example.com/a#x' },
      ctx,
    )
    expect(first.items).toHaveLength(1)
    expect(first.items[0]).toMatchObject({
      status: 'synced',
      normalized_url: 'https://docs.example.com/a',
      retryable: false,
    })
    const docId = first.items[0]!.document_id!
    expect(db.docs.get(docId)).toMatchObject({ name: 'docs.example.com - 网站同步' })
    expect(db.jobs).toHaveLength(1)
    expect(db.outbox).toHaveLength(1)
    expect(db.websites[0]).toMatchObject({ last_status: 'synced', document_id: docId })

    const second = await service.syncWebsites(
      'user1',
      KB,
      { url: 'https://docs.example.com/a' },
      ctx,
    )
    expect(second.items[0]).toMatchObject({ status: 'unchanged', document_id: docId })
    expect(db.jobs).toHaveLength(1)
    expect(db.docs.get(docId)!.generation).toBe(1)

    body = '<html><body><h1>标题</h1><p>版本二</p></body></html>'
    const third = await service.syncWebsites(
      'user1',
      KB,
      { url: 'https://docs.example.com/a' },
      ctx,
    )
    expect(third.items[0]).toMatchObject({ status: 'synced', document_id: docId })
    expect(db.docs.get(docId)!.generation).toBe(2)
    expect(db.jobs).toHaveLength(2)
    expect(db.jobs[0]!.status).toBe('canceled')
    expect(db.jobs[1]!.status).toBe('queued')
    expect(db.staging.get(docId)!.extracted_text).toContain('版本二')
  })

  it('同一请求内归一化后重复地址只抓取一次', async () => {
    const db = new FakeDb()
    const request = vi.fn(async () => htmlResponse('<body><p>正文</p></body>'))
    const service = makeService(db, request)
    const res = await service.syncWebsites(
      'user1',
      KB,
      {
        sites: [
          { url: 'https://docs.example.com/guide#one' },
          { url: 'https://docs.example.com/guide/' },
        ],
      },
      ctx,
    )
    expect(res.items).toHaveLength(1)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('单站点失败不影响其它站点，错误定位到站点；失败后再次提交可重试成功', async () => {
    const db = new FakeDb()
    let failOnce = true
    const service = makeService(db, async (url) => {
      if (url.includes('flaky')) {
        if (failOnce) {
          failOnce = false
          throw new OutboundRequestError('NETWORK', 'connect failed')
        }
        return htmlResponse('<body><p>恢复后的正文</p></body>')
      }
      return htmlResponse('<body><p>正常站点正文</p></body>')
    })

    const res = await service.syncWebsites(
      'user1',
      KB,
      {
        sites: [
          { url: 'http://insecure.example.com/' },
          { url: 'https://flaky.example.com/page' },
          { url: 'https://ok.example.com/page' },
        ],
      },
      ctx,
    )
    expect(res.items.map((item) => item.status)).toEqual(['failed', 'failed', 'synced'])
    expect(res.items[0]).toMatchObject({ error_code: 'OUTBOUND_BLOCKED', retryable: false })
    expect(res.items[1]).toMatchObject({ error_code: 'FETCH_NETWORK', retryable: true })
    expect(res.items[2]!.document_id).toBeTruthy()
    expect(db.websites.find((w) => w.url.includes('flaky'))).toMatchObject({
      last_status: 'failed',
      last_error_code: 'FETCH_NETWORK',
    })
    expect(db.jobs).toHaveLength(1)

    const retry = await service.syncWebsites(
      'user1',
      KB,
      { url: 'https://flaky.example.com/page' },
      ctx,
    )
    expect(retry.items[0]).toMatchObject({
      status: 'synced',
      normalized_url: 'https://flaky.example.com/page',
    })
    expect(db.websites.find((w) => w.url.includes('flaky'))).toMatchObject({
      last_status: 'synced',
    })
    expect(db.jobs).toHaveLength(2)
  })

  it('提取为空记为 empty 且不建文档；站点列表返回状态映射', async () => {
    const db = new FakeDb()
    const service = makeService(db, async () =>
      htmlResponse('<body><script>only()</script></body>'),
    )
    const res = await service.syncWebsites('user1', KB, { url: 'https://empty.example.com/' }, ctx)
    expect(res.items[0]).toMatchObject({
      status: 'empty',
      error_code: 'EMPTY_CONTENT',
      document_id: null,
    })
    expect(db.docs.size).toBe(0)

    const list = await service.listWebsites('user1', KB)
    expect(list.items).toHaveLength(1)
    expect(list.items[0]).toMatchObject({
      url: 'https://empty.example.com/',
      normalized_url: 'https://empty.example.com/',
      last_status: 'empty',
      last_error_code: 'EMPTY_CONTENT',
    })
    expect(typeof list.items[0]!.last_attempt_at).toBe('string')
  })

  it('请求体校验：url 与 sites 不可同时提供，非法时抛 400', async () => {
    const db = new FakeDb()
    const service = makeService(db, async () => htmlResponse('<body><p>x</p></body>'))
    await expect(
      service.syncWebsites(
        'user1',
        KB,
        { url: 'https://a.example.com', sites: [{ url: 'https://b.example.com' }] },
        ctx,
      ),
    ).rejects.toMatchObject({ status: 400 })
  })
})
