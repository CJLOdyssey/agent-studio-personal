import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createLogger } from '@agentstudio/platform'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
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
  error: { code: string; message: string; request_id: string; details?: unknown }
}

interface VerifyBody {
  access_token: string
  user: { id: string; email_masked: string; status: string }
}

interface ProviderBody {
  id: string
  name: string
  vendor_option: string
  alias: string | null
  base_url: string | null
  key_hint: string
  key_status: string
  model_count: number
  version: number
}

interface ModelBody {
  id: string
  provider_id: string
  name: string
  model_key: string
  type: string
  embedding_dim: number | null
  capabilities: Record<string, unknown>
  status: string
  tested_at: string | null
}

interface JobBody {
  id: string
  type: string
  status: string
  progress: number
  result: Record<string, unknown> | null
}

interface OpenApiProperty {
  types: string[]
  enumValues?: string[]
  format?: string
}

interface OpenApiSchema {
  required: string[]
  properties: Map<string, OpenApiProperty>
}

interface OpenApiOperation {
  statuses: Set<string>
  hasDefault: boolean
}

const TERMS = {
  agree_terms: true,
  terms_version: '2026-12-01',
  privacy_version: '2026-12-01',
  ai_notice_version: '2026-12-01',
}

const openapiLines = readFileSync(path.resolve(process.cwd(), 'docs/openapi.yaml'), 'utf8').split(
  /\r?\n/,
)

function parseOpenApiOperations(): Map<string, Map<string, OpenApiOperation>> {
  const result = new Map<string, Map<string, OpenApiOperation>>()
  let inPaths = false
  let currentPath: string | null = null
  let currentMethod: string | null = null
  let block: string[] = []
  const flush = () => {
    if (!currentPath || !currentMethod) return
    const statuses = new Set<string>()
    let hasDefault = false
    let inResponses = false
    for (const line of block) {
      if (/^\s{6}responses:\s*$/.test(line)) {
        inResponses = true
        continue
      }
      if (inResponses && /^\s{6}\S/.test(line) && !/^\s{6}responses:/.test(line)) {
        inResponses = false
      }
      if (!inResponses) continue
      const match = /^\s{8}'?([a-z0-9]+)'?:/.exec(line)
      if (!match?.[1]) continue
      if (match[1] === 'default') hasDefault = true
      else statuses.add(match[1])
    }
    result.get(currentPath)?.set(currentMethod, { statuses, hasDefault })
  }
  for (const line of openapiLines) {
    if (line === 'paths:') {
      inPaths = true
      continue
    }
    if (!inPaths) continue
    if (line !== '' && !line.startsWith(' ') && !line.startsWith('#')) break
    const indent = line.length - line.trimStart().length
    const trimmed = line.trim()
    if (indent === 2 && trimmed.endsWith(':')) {
      flush()
      currentPath = trimmed.slice(0, -1).replace(/^['"]|['"]$/g, '')
      currentMethod = null
      block = []
      result.set(currentPath, new Map())
      continue
    }
    if (indent === 4 && currentPath && /^(get|post|patch|delete|put):$/.test(trimmed)) {
      flush()
      currentMethod = trimmed.slice(0, -1)
      block = [line]
      continue
    }
    if (currentMethod) block.push(line)
  }
  flush()
  return result
}

function parseInlineTypes(raw: string): string[] {
  const trimmed = raw.trim()
  const inner = trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed
  return inner
    .split(',')
    .map((part) => part.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)
}

function componentSchema(name: string): OpenApiSchema {
  const componentsIndex = openapiLines.findIndex((line) => line === 'components:')
  const schemasIndex = openapiLines.findIndex(
    (line, index) => index > componentsIndex && line === '  schemas:',
  )
  const start = openapiLines.findIndex(
    (line, index) => index > schemasIndex && line === `    ${name}:`,
  )
  if (start === -1) throw new Error(`OpenAPI schema ${name} missing`)
  const block: string[] = []
  for (let index = start + 1; index < openapiLines.length; index += 1) {
    const line = openapiLines[index]!
    if (line !== '' && line.length - line.trimStart().length <= 4) break
    block.push(line)
  }
  const required: string[] = []
  const properties = new Map<string, OpenApiProperty>()
  let mode: 'none' | 'required' | 'properties' = 'none'
  let currentProperty: string | null = null
  let propertyLines: string[] = []
  const flushProperty = () => {
    if (!currentProperty) return
    const types: string[] = []
    const enumValues: string[] = []
    let format: string | undefined
    let readingTypes = false
    let readingEnum = false
    for (const line of propertyLines) {
      const typeMatch = /^          type:(.*)$/.exec(line)
      if (typeMatch) {
        const rest = typeMatch[1]!.trim()
        readingTypes = rest === ''
        if (rest !== '') types.push(...parseInlineTypes(rest))
        readingEnum = false
        continue
      }
      const formatMatch = /^          format:\s*(.+)$/.exec(line)
      if (formatMatch) {
        format = formatMatch[1]!.trim().replace(/^['"]|['"]$/g, '')
        readingTypes = false
        readingEnum = false
        continue
      }
      if (/^          enum:\s*$/.test(line)) {
        readingEnum = true
        readingTypes = false
        continue
      }
      const itemMatch = /^          - (.+)$/.exec(line)
      if (itemMatch) {
        const value = itemMatch[1]!.trim().replace(/^['"]|['"]$/g, '')
        if (readingTypes) types.push(value)
        if (readingEnum) enumValues.push(value)
        continue
      }
      if (/^          \S/.test(line)) {
        readingTypes = false
        readingEnum = false
      }
    }
    properties.set(currentProperty, {
      types,
      ...(enumValues.length > 0 ? { enumValues } : {}),
      ...(format ? { format } : {}),
    })
    currentProperty = null
    propertyLines = []
  }
  for (const line of block) {
    if (/^      required:\s*$/.test(line)) {
      flushProperty()
      mode = 'required'
      continue
    }
    if (/^      properties:\s*$/.test(line)) {
      flushProperty()
      mode = 'properties'
      continue
    }
    if (mode === 'required') {
      const item = /^      - (.+)$/.exec(line)
      if (item) {
        required.push(item[1]!.trim())
        continue
      }
      if (/^      \S/.test(line)) mode = 'none'
      continue
    }
    if (mode === 'properties') {
      const prop = /^        ([A-Za-z0-9_]+):\s*$/.exec(line)
      if (prop) {
        flushProperty()
        currentProperty = prop[1]!
        continue
      }
      if (/^      \S/.test(line)) {
        flushProperty()
        mode = 'none'
        continue
      }
      if (currentProperty) propertyLines.push(line)
    }
  }
  flushProperty()
  return { required, properties }
}

function assertMatchesSchema(name: string, value: unknown): void {
  const schema = componentSchema(name)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${name} response must be an object`)
  }
  const obj = value as Record<string, unknown>
  for (const key of schema.required) {
    if (!(key in obj)) throw new Error(`${name} missing required field: ${key}`)
  }
  for (const key of Object.keys(obj)) {
    if (!schema.properties.has(key)) throw new Error(`${name} has undocumented field: ${key}`)
  }
  for (const [key, prop] of schema.properties) {
    if (!(key in obj)) continue
    const field = obj[key]
    if (field === null) {
      if (prop.types.length > 0 && !prop.types.includes('null')) {
        throw new Error(`${name}.${key} is null but schema type is ${prop.types.join('|')}`)
      }
      continue
    }
    const actualType = Array.isArray(field)
      ? 'array'
      : typeof field === 'number' && Number.isInteger(field)
        ? 'integer'
        : typeof field
    if (prop.types.length > 0) {
      const accepted = prop.types.map((type) => (type === 'number' ? 'number' : type))
      const typeMatches =
        accepted.includes(actualType) || (actualType === 'integer' && accepted.includes('number'))
      if (!typeMatches) {
        throw new Error(`${name}.${key} expected ${prop.types.join('|')}, got ${actualType}`)
      }
    }
    if (prop.enumValues && !prop.enumValues.includes(String(field))) {
      throw new Error(`${name}.${key} enum mismatch: ${String(field)}`)
    }
    if (prop.format === 'uuid' && !/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(String(field))) {
      throw new Error(`${name}.${key} is not a UUID`)
    }
    if (prop.format === 'date-time' && Number.isNaN(Date.parse(String(field)))) {
      throw new Error(`${name}.${key} is not a date-time`)
    }
  }
}

const openapiOperations = parseOpenApiOperations()

function assertDocumented(method: string, route: string, status: number): void {
  const op = openapiOperations.get(route)?.get(method)
  if (!op) throw new Error(`OpenAPI operation missing: ${method.toUpperCase()} ${route}`)
  if (!op.statuses.has(String(status)) && !op.hasDefault) {
    throw new Error(`OpenAPI does not document ${status} for ${method.toUpperCase()} ${route}`)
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
      logger?: unknown
    }) => Promise<{ processed: boolean; reason?: string; errorCode?: string }>
  }
  const archive = (await import(pathToFileURL(path.join(distDir, 'backup_archive.js')).href)) as {
    readSafeZipEntries: (buffer: Buffer) => Promise<Array<{ name: string; data: Buffer }>>
  }
  return { ...dataJobs, ...archive }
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

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body}`)
  }
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

describe.skipIf(!enabled)(
  'M2-04 OpenAPI contract, cross-user 404 matrix and credential leak scan',
  () => {
    const capture = new CaptureMailProvider()
    const stamp = Date.now().toString(36)
    const ipBase = Math.floor(Math.random() * 80) + 10
    const emails: string[] = []
    const ips: string[] = []
    const refreshTokens: string[] = []
    const userIds: string[] = []
    const capturedLogs: string[] = []
    let seq = 0
    let runtime: ApiRuntime
    let instance: TestInstance
    let adminPool: pg.Pool
    let appPool: pg.Pool
    let workerPool: pg.Pool
    let redis: Redis
    let storage: ObjectStorage
    let worker: Awaited<ReturnType<typeof loadWorkerDist>>
    let captureLogger: ReturnType<typeof createLogger>

    const nextEmail = (tag: string): string => {
      seq += 1
      const email = `m204_${tag}_${stamp}_${seq}@example.test`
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
        headers: opts.headers as Record<string, string> | undefined,
        remoteAddress: opts.ip,
      })

    const login = async (email: string, ip: string) => {
      const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
      await redis.del(`auth:rl:cooldown:${hash}`)
      const sent = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip })
      expectStatus(sent, 200)
      const code = capture.lastCodeFor(email)
      if (!code) throw new Error('captured verification code missing')
      const verify = await inject('POST', '/v1/auth/email/verify', {
        payload: { email, code, ...TERMS },
        ip,
      })
      expectStatus(verify, 200)
      const body = verify.json() as VerifyBody
      refreshTokens.push(cookieToken(verify))
      userIds.push(body.user.id)
      return { accessToken: body.access_token, userId: body.user.id }
    }

    beforeAll(async () => {
      const destination = {
        write(message: string) {
          capturedLogs.push(message)
        },
      }
      captureLogger = createLogger({
        service: 'agentstudio-api',
        env: 'test',
        level: 'info',
        destination,
      })
      runtime = await createApp({ mailProvider: capture, logger: captureLogger })
      instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
      await instance.ready()
      const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
      adminPool = new Pool({ connectionString: adminUrl, max: 6 })
      appPool = new Pool({ connectionString: runtime.config.DATABASE_URL, max: 6 })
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
        await redis?.del(`auth:refresh:used:${sha256Hex(token)}`).catch(() => undefined)
      }
      await redis?.quit().catch(() => undefined)
      await appPool?.end().catch(() => undefined)
      await workerPool?.end().catch(() => undefined)
      await adminPool?.end().catch(() => undefined)
      await runtime?.close().catch(() => undefined)
    })

    it('validates OpenAPI responses, returns 404 across users and never leaks secrets', async () => {
      const SECRET = 'sk-m204-plaintext-secret-1234567890'
      const userA = await login(nextEmail('a'), nextIp())
      const userB = await login(nextEmail('b'), nextIp())
      const authA = { authorization: `Bearer ${userA.accessToken}` }
      const authB = { authorization: `Bearer ${userB.accessToken}` }
      const responseBodies: Array<{ label: string; status: number; body: string }> = []
      const record = (label: string, res: InjectResult) => {
        responseBodies.push({ label, status: res.statusCode, body: res.body })
        return res
      }
      const expectError = (res: InjectResult, status: number, code: string): ErrorBody => {
        expectStatus(res, status)
        const body = res.json() as ErrorBody
        expect(body.error.code).toBe(code)
        expect(typeof body.error.message).toBe('string')
        expect(body.error.request_id).toMatch(/^[0-9a-f-]{36}$/i)
        return body
      }

      // 1) Provider/model requests and responses match OpenAPI schemas.
      const alias = `m204-${stamp}-${Math.floor(Math.random() * 1000)}`
      const createProvider = record(
        'create provider',
        await inject('POST', '/v1/providers', {
          payload: {
            vendor_option: 'custom_openai_compatible',
            alias,
            base_url: 'https://api.deepseek.com/v1',
            api_key: SECRET,
            verify: false,
          },
          headers: authA,
        }),
      )
      expectStatus(createProvider, 201)
      assertDocumented('post', '/providers', 201)
      assertMatchesSchema('Provider', createProvider.json())
      const provider = createProvider.json() as ProviderBody
      expect(provider.key_hint).toBe('••••7890')
      expect(provider.key_status).toBe('invalid')

      const listProvidersA = record(
        'list providers A',
        await inject('GET', '/v1/providers', { headers: authA }),
      )
      expectStatus(listProvidersA, 200)
      assertDocumented('get', '/providers', 200)
      const providerList = listProvidersA.json() as { items: ProviderBody[] }
      expect(providerList.items.map((item) => item.id)).toContain(provider.id)
      for (const item of providerList.items) assertMatchesSchema('Provider', item)

      const patchProvider = record(
        'patch provider A',
        await inject('PATCH', `/v1/providers/${provider.id}`, {
          payload: { base_url: 'https://api.deepseek.com/v1' },
          headers: authA,
        }),
      )
      expectStatus(patchProvider, 200)
      assertDocumented('patch', '/providers/{id}', 200)
      assertMatchesSchema('Provider', patchProvider.json())

      const createModel = record(
        'create model',
        await inject('POST', '/v1/models', {
          payload: {
            name: `M204 约束模型 ${stamp}`,
            provider_id: provider.id,
            model_key: 'm204-chat',
            type: 'chat',
          },
          headers: authA,
        }),
      )
      expectStatus(createModel, 201)
      assertDocumented('post', '/models', 201)
      assertMatchesSchema('Model', createModel.json())
      const model = createModel.json() as ModelBody

      const listModelsA = record(
        'list models A',
        await inject('GET', '/v1/models?type=chat', { headers: authA }),
      )
      expectStatus(listModelsA, 200)
      assertDocumented('get', '/models', 200)
      const modelList = listModelsA.json() as { items: ModelBody[] }
      expect(modelList.items.map((item) => item.id)).toContain(model.id)
      for (const item of modelList.items) assertMatchesSchema('Model', item)

      const patchModel = record(
        'patch model A',
        await inject('PATCH', `/v1/models/${model.id}`, {
          payload: { name: `M204 约束模型已更新 ${stamp}` },
          headers: authA,
        }),
      )
      expectStatus(patchModel, 200)
      assertDocumented('patch', '/models/{id}', 200)
      assertMatchesSchema('Model', patchModel.json())

      const testModelA = record(
        'test invalid model A',
        await inject('POST', `/v1/models/${model.id}/test`, { headers: authA }),
      )
      expectStatus(testModelA, 200)
      assertDocumented('post', '/models/{id}/test', 200)
      expect(testModelA.json()).toMatchObject({ ok: false, duration_ms: 0 })

      // 2) Cross-user access to every provider/model endpoint returns 404 with no mutation.
      const crossProviderRequests: Array<{
        label: string
        method: 'GET' | 'POST' | 'DELETE' | 'PATCH'
        url: string
        payload?: unknown
        route: string
        methodName: 'get' | 'post' | 'delete' | 'patch'
      }> = [
        {
          label: 'cross patch provider',
          method: 'PATCH',
          url: `/v1/providers/${provider.id}`,
          payload: { base_url: 'https://api.deepseek.com/v1' },
          route: '/providers/{id}',
          methodName: 'patch',
        },
        {
          label: 'cross delete provider',
          method: 'DELETE',
          url: `/v1/providers/${provider.id}`,
          route: '/providers/{id}',
          methodName: 'delete',
        },
        {
          label: 'cross patch credential',
          method: 'PATCH',
          url: `/v1/providers/${provider.id}/credential`,
          payload: { key_status: 'disabled' },
          route: '/providers/{id}/credential',
          methodName: 'patch',
        },
        {
          label: 'cross verify provider',
          method: 'POST',
          url: `/v1/providers/${provider.id}/verify`,
          payload: {},
          route: '/providers/{id}/verify',
          methodName: 'post',
        },
        {
          label: 'cross remote models',
          method: 'GET',
          url: `/v1/providers/${provider.id}/remote-models`,
          route: '/providers/{id}/remote-models',
          methodName: 'get',
        },
        {
          label: 'cross patch model',
          method: 'PATCH',
          url: `/v1/models/${model.id}`,
          payload: { name: 'hijacked-model' },
          route: '/models/{id}',
          methodName: 'patch',
        },
        {
          label: 'cross delete model',
          method: 'DELETE',
          url: `/v1/models/${model.id}`,
          route: '/models/{id}',
          methodName: 'delete',
        },
        {
          label: 'cross test model',
          method: 'POST',
          url: `/v1/models/${model.id}/test`,
          route: '/models/{id}/test',
          methodName: 'post',
        },
      ]
      for (const request of crossProviderRequests) {
        const res = record(
          request.label,
          await inject(request.method, request.url, {
            payload: request.payload,
            headers: authB,
          }),
        )
        expectError(res, 404, 'NOT_FOUND')
        assertDocumented(request.methodName, request.route, 404)
        assertMatchesSchema('Error', res.json())
      }

      const listProvidersB = record(
        'list providers B',
        await inject('GET', '/v1/providers', { headers: authB }),
      )
      expectStatus(listProvidersB, 200)
      expect((listProvidersB.json() as { items: ProviderBody[] }).items).toHaveLength(0)
      const listModelsB = record(
        'list models B',
        await inject('GET', '/v1/models', { headers: authB }),
      )
      expectStatus(listModelsB, 200)
      expect((listModelsB.json() as { items: ModelBody[] }).items).toHaveLength(0)

      const ownerProviders = (await inject('GET', '/v1/providers', { headers: authA })).json() as {
        items: ProviderBody[]
      }
      const ownerProvider = ownerProviders.items.find((item) => item.id === provider.id)
      expect(ownerProvider).toMatchObject({
        alias,
        key_status: 'invalid',
        model_count: 1,
      })
      const ownerModels = (await inject('GET', '/v1/models', { headers: authA })).json() as {
        items: ModelBody[]
      }
      expect(ownerModels.items.find((item) => item.id === model.id)).toMatchObject({
        name: `M204 约束模型已更新 ${stamp}`,
        model_key: 'm204-chat',
        status: 'enabled',
      })

      // 3) Export/import/job endpoints: owner export succeeds, other users get 404.
      const backupFileId = randomUUID()
      const dummyBackup = Buffer.from('not-a-real-backup')
      await adminPool.query(
        `INSERT INTO files
          (id, user_id, purpose, status, object_key, original_name, ext, mime, size_bytes, sha256, expires_at)
         VALUES ($1, $2, 'backup', 'ready', $3, 'm204-dummy.zip', 'zip', 'application/zip', $4, $5, now() + interval '24 hours')`,
        [
          backupFileId,
          userA.userId,
          `m204/${userA.userId}/backup/${backupFileId}.zip`,
          dummyBackup.length,
          sha256Hex(dummyBackup.toString('utf8')),
        ],
      )
      const exportRes = record(
        'create export A',
        await inject('POST', '/v1/exports', {
          payload: { types: ['user_data'] },
          headers: { ...authA, 'idempotency-key': `m204-export-${stamp}` },
        }),
      )
      expectStatus(exportRes, 202)
      assertDocumented('post', '/exports', 202)
      assertMatchesSchema('Job', exportRes.json())
      const queuedJob = exportRes.json() as JobBody
      expect(queuedJob.type).toBe('user_export')
      expect(queuedJob.result).toBeNull()

      const crossJob = record(
        'cross get job',
        await inject('GET', `/v1/jobs/${queuedJob.id}`, { headers: authB }),
      )
      expectError(crossJob, 404, 'NOT_FOUND')
      assertDocumented('get', '/jobs/{id}', 404)
      assertMatchesSchema('Error', crossJob.json())

      const crossImport = record(
        'cross create import',
        await inject('POST', '/v1/imports', {
          payload: { file_id: backupFileId },
          headers: { ...authB, 'idempotency-key': `m204-import-${stamp}` },
        }),
      )
      expectError(crossImport, 404, 'NOT_FOUND')
      assertDocumented('post', '/imports', 404)
      assertMatchesSchema('Error', crossImport.json())

      const ownImportQueued = record(
        'own import of backup file',
        await inject('POST', '/v1/imports', {
          payload: { file_id: backupFileId },
          headers: { ...authA, 'idempotency-key': `m204-own-import-${stamp}` },
        }),
      )
      // A real backup file owned by A is accepted as a queued import job (documented 202).
      expectStatus(ownImportQueued, 202)
      assertDocumented('post', '/imports', 202)
      assertMatchesSchema('Job', ownImportQueued.json())

      const processed = await worker.processDataJob({
        pool: workerPool,
        storage,
        jobId: queuedJob.id,
        userId: userA.userId,
        logger: captureLogger,
      })
      expect(processed.processed).toBe(true)
      const succeededRes = record(
        'export job succeeded A',
        await inject('GET', `/v1/jobs/${queuedJob.id}`, { headers: authA }),
      )
      expectStatus(succeededRes, 200)
      assertDocumented('get', '/jobs/{id}', 200)
      assertMatchesSchema('Job', succeededRes.json())
      const succeeded = succeededRes.json() as JobBody
      expect(succeeded.status).toBe('succeeded')
      const downloadUrl = String(succeeded.result?.download_url)
      const zipRes = await fetch(downloadUrl)
      expect(zipRes.status).toBe(200)
      const zipBytes = Buffer.from(await zipRes.arrayBuffer())
      const entries = await worker.readSafeZipEntries(zipBytes)
      expect(entries.map((entry) => entry.name)).toEqual(
        expect.arrayContaining([
          'manifest.json',
          'account.json',
          'memories.json',
          'settings.json',
          'projects.json',
          'todos.json',
          'scheduled_tasks.json',
          'task_runs.json',
          'artifacts.json',
          'agents.json',
          'resources.json',
          'knowledge_bases.json',
        ]),
      )
      const manifest = JSON.parse(
        entries.find((entry) => entry.name === 'manifest.json')!.data.toString('utf8'),
      ) as { excluded: string[] }
      expect(manifest.excluded).toContain('provider_credentials')
      expect(manifest.excluded).toContain('tool_mcp_credentials')

      // 4) Scan responses, captured logs, audit rows and export archive for plaintext credentials.
      for (const item of responseBodies) {
        expect(item.body, `response ${item.label} leaked provider secret`).not.toContain(SECRET)
        expect(item.body, `response ${item.label} leaked ciphertext`).not.toMatch(
          /credential_ciphertext|credential_dek_wrapped|vault:v\d+:/,
        )
      }
      const archiveText = entries.map((entry) => entry.data.toString('utf8')).join('\n')
      expect(archiveText).not.toContain(SECRET)
      expect(archiveText).not.toMatch(/credential_ciphertext|credential_dek_wrapped|vault:v\d+:/)
      expect(archiveText).not.toContain('"api_key"')

      const auditRows = await adminPool.query<{ row_text: string }>(
        `SELECT row_to_json(a)::text AS row_text
         FROM audit_logs a
         WHERE user_id = ANY($1::uuid[])`,
        [userIds],
      )
      expect(auditRows.rowCount).toBeGreaterThan(0)
      const auditText = auditRows.rows.map((row) => row.row_text).join('\n')
      expect(auditText).not.toContain(SECRET)
      expect(auditText).not.toMatch(/credential_ciphertext|credential_dek_wrapped|vault:v\d+:/)

      const stored = await adminPool.query<{
        credential_ciphertext: Buffer | null
        credential_dek_wrapped: string | null
      }>('SELECT credential_ciphertext, credential_dek_wrapped FROM providers WHERE id = $1', [
        provider.id,
      ])
      expect(stored.rows[0]?.credential_ciphertext?.toString('utf8')).not.toContain(SECRET)
      expect(stored.rows[0]?.credential_dek_wrapped).toMatch(/^vault:v\d+:/)

      expect(capturedLogs.length).toBeGreaterThan(0)
      const logsText = capturedLogs.join('\n')
      expect(logsText).not.toContain(SECRET)
      expect(logsText).not.toMatch(/credential_ciphertext|credential_dek_wrapped|vault:v\d+:/)
      expect(logsText).not.toContain('Bearer ')
    })
  },
)
