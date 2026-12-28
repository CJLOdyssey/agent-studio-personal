import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import pg from 'pg'
import { Redis } from 'ioredis'
import { createApp, type ApiRuntime } from '../main.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'
import { ProviderCredentialCipher, VaultTransitKms } from './provider_credential_cipher.js'
import { AuditService } from '../audit/audit.service.js'
import { ProviderModelsService } from './provider_models.service.js'
import { OpenAICompatibleAdapter, type HttpTransport } from './provider_adapter.js'
import { OutboundRequestError } from './outbound_url.js'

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
  key_hint: string | null
  key_status: string
  verified_at: string | null
  last_error_code: string | null
  model_count: number
  version: number
  affected_count?: number
  default_model_id?: string | null
  affected_knowledge_bases?: number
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

function expectStatus(res: InjectResult, status: number): void {
  if (res.statusCode !== status) {
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.body}`)
  }
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

describe.skipIf(!enabled)('M2-01 providers, models, KMS credentials and SSRF integration', () => {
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
  let redis: Redis
  let tokenA: string
  let tokenB: string
  let userAId: string
  let userBId: string
  const API_KEY = 'sk-local-test-key-abcdefghijklmnop9876'

  const nextEmail = (tag: string): string => {
    seq += 1
    const email = `m201_${tag}_${stamp}_${seq}@example.test`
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

  const activateProvider = async (providerId: string) => {
    await adminPool.query(
      `UPDATE providers SET key_status = 'active', verified_at = now()
       WHERE id = $1 AND user_id = ANY($2::uuid[])`,
      [providerId, userIds],
    )
  }

  const createProvider = async (payload: Record<string, unknown>, token = tokenA) => {
    const res = await inject('POST', '/v1/providers', {
      payload,
      headers: { authorization: `Bearer ${token}` },
    })
    return res
  }

  const createModel = async (payload: Record<string, unknown>, token = tokenA) => {
    const res = await inject('POST', '/v1/models', {
      payload,
      headers: { authorization: `Bearer ${token}` },
    })
    return res
  }

  beforeAll(async () => {
    runtime = await createApp({ mailProvider: capture })
    instance = runtime.app.getHttpAdapter().getInstance() as unknown as TestInstance
    await instance.ready()
    const adminUrl = process.env.MIGRATION_DATABASE_URL ?? runtime.config.DATABASE_URL
    adminPool = new Pool({ connectionString: adminUrl, max: 4 })
    appPool = new Pool({ connectionString: runtime.config.DATABASE_URL, max: 4 })
    redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })
    const a = await login(nextEmail('a'), nextIp())
    const b = await login(nextEmail('b'), nextIp())
    tokenA = a.accessToken
    tokenB = b.accessToken
    userAId = a.userId
    userBId = b.userId
  }, 30_000)

  afterAll(async () => {
    if (adminPool) {
      if (userIds.length > 0) {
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
        await redis.del(`auth:rl:ip:hour:${hash}`, `auth:rl:ip:day:${hash}`).catch(() => undefined)
      }
    }
    for (const token of refreshTokens) {
      await redis?.del(`auth:refresh:used:${sha256Hex(token)}`).catch(() => undefined)
    }
    await redis?.quit().catch(() => undefined)
    await appPool?.end().catch(() => undefined)
    await adminPool?.end().catch(() => undefined)
    await runtime?.close().catch(() => undefined)
  })

  it('rejects SSRF base URLs, stores KMS envelope ciphertext and never returns secrets', async () => {
    const auth = { authorization: `Bearer ${tokenA}` }
    for (const baseUrl of [
      'http://127.0.0.1:8080/v1',
      'https://127.0.0.1/v1',
      'https://169.254.169.254/latest',
      'https://localhost/v1',
      'https://user:pass@api.example.com/v1',
      'https://api.example.com:8443/v1',
      'https://localtest.me/v1',
    ]) {
      const res = await createProvider({
        vendor_option: 'custom_openai_compatible',
        alias: `ssrf-${stamp}`,
        base_url: baseUrl,
        api_key: API_KEY,
        verify: false,
      })
      expectStatus(res, 400)
      const body = res.json() as ErrorBody
      expect(body.error.code).toBe('VALIDATION_ERROR')
    }

    const created = await createProvider({
      vendor_option: 'deepseek',
      api_key: API_KEY,
      verify: false,
    })
    expectStatus(created, 201)
    const provider = created.json() as ProviderBody
    expect(provider.key_status).toBe('invalid')
    expect(provider.key_hint).toBe('••••9876')
    expect(provider.model_count).toBe(0)
    expect(created.body).not.toContain(API_KEY)
    expect(created.body).not.toContain('credential_ciphertext')
    expect(created.body).not.toContain('credential_dek_wrapped')

    const row = await adminPool.query<{
      credential_ciphertext: Buffer | null
      credential_iv: Buffer | null
      credential_tag: Buffer | null
      credential_dek_wrapped: string | null
      credential_kms_key_id: string | null
      key_hint: string | null
    }>(
      `SELECT credential_ciphertext, credential_iv, credential_tag, credential_dek_wrapped,
              credential_kms_key_id, key_hint
       FROM providers WHERE id = $1`,
      [provider.id],
    )
    const stored = row.rows[0]!
    expect(stored.credential_ciphertext).toBeInstanceOf(Buffer)
    expect(stored.credential_ciphertext?.includes(Buffer.from(API_KEY))).toBe(false)
    expect(stored.credential_iv).toHaveLength(12)
    expect(stored.credential_tag).toHaveLength(16)
    expect(stored.credential_dek_wrapped).toMatch(/^vault:v\d+:/)
    expect(stored.credential_kms_key_id).toBe(runtime.config.KMS_KEY_ID)
    expect(stored.key_hint).toBe('••••9876')

    const cipher = new ProviderCredentialCipher(new VaultTransitKms(runtime.config))
    const envelope = {
      ciphertext: stored.credential_ciphertext!,
      iv: stored.credential_iv!,
      tag: stored.credential_tag!,
      dekWrapped: stored.credential_dek_wrapped!,
      kmsKeyId: stored.credential_kms_key_id!,
    }
    const decrypted = await cipher.decrypt(provider.id, envelope)
    expect(decrypted).toBe(API_KEY)

    // M2-03: real Vault + AES-GCM rejects row swaps, tampered payloads and tampered DEKs.
    await expect(cipher.decrypt('00000000-0000-7000-8000-000000000000', envelope)).rejects.toThrow()
    const tamperedCipher = Buffer.from(envelope.ciphertext)
    tamperedCipher[0] = (tamperedCipher[0] ?? 0) ^ 1
    await expect(
      cipher.decrypt(provider.id, { ...envelope, ciphertext: tamperedCipher }),
    ).rejects.toThrow()
    const tamperedTag = Buffer.from(envelope.tag)
    tamperedTag[0] = (tamperedTag[0] ?? 0) ^ 1
    await expect(cipher.decrypt(provider.id, { ...envelope, tag: tamperedTag })).rejects.toThrow()
    const tamperedDek = `${envelope.dekWrapped.slice(0, -2)}xx`
    await expect(
      cipher.decrypt(provider.id, { ...envelope, dekWrapped: tamperedDek }),
    ).rejects.toThrow()

    const duplicate = await createProvider({
      vendor_option: 'deepseek',
      api_key: API_KEY,
      verify: false,
    })
    expectStatus(duplicate, 409)
    expect((duplicate.json() as ErrorBody).error.code).toBe('CONFLICT')

    const audit = await adminPool.query<{ metadata: Record<string, unknown> | null }>(
      `SELECT metadata FROM audit_logs
       WHERE user_id = $1 AND action = 'provider_added' AND result = 'success'`,
      [userAId],
    )
    expect(audit.rowCount).toBeGreaterThan(0)
    expect(JSON.stringify(audit.rows.map((item) => item.metadata))).not.toContain(API_KEY)
    expect(JSON.stringify(audit.rows.map((item) => item.metadata))).not.toContain('9876')

    const list = await inject('GET', '/v1/providers', { headers: auth })
    expectStatus(list, 200)
    expect(list.body).not.toContain(API_KEY)
    expect(list.body).not.toContain('credential_ciphertext')

    const other = await inject('GET', '/v1/providers', {
      headers: { authorization: `Bearer ${tokenB}` },
    })
    expectStatus(other, 200)
    expect((other.json() as { items: unknown[] }).items).toHaveLength(0)
    const cross = await inject('PATCH', `/v1/providers/${provider.id}`, {
      payload: { base_url: 'https://api.deepseek.com/v1' },
      headers: { authorization: `Bearer ${tokenB}` },
    })
    expectStatus(cross, 404)
  })

  it('validates models, enforces same-name cross-type 409 and blocks invalid-key calls', async () => {
    const auth = { authorization: `Bearer ${tokenA}` }
    const providers = await inject('GET', '/v1/providers', { headers: auth })
    const providerA = (providers.json() as { items: ProviderBody[] }).items[0]!

    const chat = await createModel({
      name: '对话模型 A',
      provider_id: providerA.id,
      model_key: 'chat-a',
      type: 'chat',
      capabilities: {
        context_window: 128000,
        max_output_tokens: 8192,
        supports_reasoning: true,
        reasoning_levels: [{ value: 'high', label: '高' }],
        supports_temperature: true,
        supports_streaming: true,
        supports_tools: false,
      },
    })
    expectStatus(chat, 201)
    const chatModel = chat.json() as ModelBody
    expect(chatModel.type).toBe('chat')
    expect(chatModel.embedding_dim).toBeNull()

    const embed = await createModel({
      name: '嵌入模型 A',
      provider_id: providerA.id,
      model_key: 'embed-a',
      type: 'embedding',
      embedding_dim: 1024,
    })
    expectStatus(embed, 201)
    const embedModel = embed.json() as ModelBody
    expect(embedModel.embedding_dim).toBe(1024)

    const crossTypeDup = await createModel({
      name: '对话模型 A',
      provider_id: providerA.id,
      model_key: 'chat-a2',
      type: 'chat',
    })
    expectStatus(crossTypeDup, 409)
    expect((crossTypeDup.json() as ErrorBody).error.code).toBe('CONFLICT')

    const badDim = await createModel({
      name: '坏维度',
      provider_id: providerA.id,
      model_key: 'bad-dim',
      type: 'embedding',
      embedding_dim: 0,
    })
    expectStatus(badDim, 400)
    expect((badDim.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR')

    const missingDim = await createModel({
      name: '缺维度',
      provider_id: providerA.id,
      model_key: 'missing-dim',
      type: 'embedding',
    })
    expectStatus(missingDim, 400)

    const chatWithDim = await createModel({
      name: '对话带维度',
      provider_id: providerA.id,
      model_key: 'chat-with-dim',
      type: 'chat',
      embedding_dim: 1024,
    })
    expectStatus(chatWithDim, 400)

    const immutable = await inject('PATCH', `/v1/models/${embedModel.id}`, {
      payload: { type: 'chat' },
      headers: auth,
    })
    expectStatus(immutable, 400)
    const immutableDim = await inject('PATCH', `/v1/models/${embedModel.id}`, {
      payload: { embedding_dim: 2048 },
      headers: auth,
    })
    expectStatus(immutableDim, 400)

    const dupKey = await createModel({
      name: '重复标识',
      provider_id: providerA.id,
      model_key: 'chat-a',
      type: 'chat',
    })
    expectStatus(dupKey, 409)

    const filtered = await inject('GET', '/v1/models?type=embedding&q=%E5%B5%8C%E5%85%A5', {
      headers: auth,
    })
    expectStatus(filtered, 200)
    const items = (filtered.json() as { items: ModelBody[] }).items
    expect(items).toHaveLength(1)
    expect(items[0]!.id).toBe(embedModel.id)

    const otherModels = await inject('GET', '/v1/models', {
      headers: { authorization: `Bearer ${tokenB}` },
    })
    expectStatus(otherModels, 200)
    expect((otherModels.json() as { items: ModelBody[] }).items).toHaveLength(0)

    const blockedTest = await inject('POST', `/v1/models/${chatModel.id}/test`, { headers: auth })
    expectStatus(blockedTest, 200)
    expect(blockedTest.json()).toMatchObject({
      ok: false,
      duration_ms: 0,
      error_code: 'PROVIDER_AUTH_FAILED',
    })

    const blockedRemote = await inject('GET', `/v1/providers/${providerA.id}/remote-models`, {
      headers: auth,
    })
    expectStatus(blockedRemote, 502)
    expect((blockedRemote.json() as ErrorBody).error.code).toBe('PROVIDER_AUTH_FAILED')

    const badVerify = await inject('POST', `/v1/providers/${providerA.id}/verify`, {
      payload: { api_key: 'short' },
      headers: auth,
    })
    expectStatus(badVerify, 400)
    expect((badVerify.json() as ErrorBody).error.code).toBe('VALIDATION_ERROR')
  })

  it('protects the last chat model and returns affected count/default fallback on provider delete', async () => {
    const auth = { authorization: `Bearer ${tokenA}` }
    const providers = await inject('GET', '/v1/providers', { headers: auth })
    const providerA = (providers.json() as { items: ProviderBody[] }).items[0]!
    const models = (await inject('GET', '/v1/models', { headers: auth })).json() as {
      items: ModelBody[]
    }
    const chatA = models.items.find((item) => item.model_key === 'chat-a')!
    await activateProvider(providerA.id)

    const second = await createProvider({
      vendor_option: 'custom_openai_compatible',
      alias: '备用通道',
      base_url: 'https://api.deepseek.com/v1',
      api_key: 'sk-backup-test-1234567890',
      verify: false,
    })
    expectStatus(second, 201)
    const providerB = second.json() as ProviderBody
    await activateProvider(providerB.id)
    const chatBRes = await createModel({
      name: '备用对话模型',
      provider_id: providerB.id,
      model_key: 'chat-b',
      type: 'chat',
    })
    expectStatus(chatBRes, 201)
    const chatB = chatBRes.json() as ModelBody

    await adminPool.query(
      `INSERT INTO user_settings (user_id, default_model_id) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET default_model_id = EXCLUDED.default_model_id`,
      [userAId, chatA.id],
    )

    // Disabling provider A is allowed because chat B remains available; default falls back.
    const disabled = await inject('PATCH', `/v1/providers/${providerA.id}/credential`, {
      payload: { key_status: 'disabled' },
      headers: auth,
    })
    expectStatus(disabled, 200)
    const disabledBody = disabled.json() as ProviderBody
    expect(disabledBody.key_status).toBe('disabled')
    expect(disabledBody.affected_count).toBe(0)
    expect(disabledBody.default_model_id).toBe(chatB.id)
    const settings = await adminPool.query<{ default_model_id: string | null }>(
      'SELECT default_model_id FROM user_settings WHERE user_id = $1',
      [userAId],
    )
    expect(settings.rows[0]?.default_model_id).toBe(chatB.id)

    const reenabled = await inject('PATCH', `/v1/providers/${providerA.id}/credential`, {
      payload: { key_status: 'active' },
      headers: auth,
    })
    expectStatus(reenabled, 200)
    expect((reenabled.json() as ProviderBody).key_status).toBe('active')

    await adminPool.query('UPDATE user_settings SET default_model_id = $2 WHERE user_id = $1', [
      userAId,
      chatA.id,
    ])
    const deleted = await inject('DELETE', `/v1/providers/${providerA.id}`, { headers: auth })
    expectStatus(deleted, 200)
    const deletedBody = deleted.json() as {
      deleted: boolean
      affected_count: number
      default_model_id: string
      affected_knowledge_bases: number
    }
    expect(deletedBody).toEqual({
      deleted: true,
      affected_count: 0,
      default_model_id: chatB.id,
      affected_knowledge_bases: 0,
    })
    const gone = await inject('GET', '/v1/models', { headers: auth })
    expect((gone.json() as { items: ModelBody[] }).items.map((item) => item.id)).toEqual([chatB.id])

    // Provider B now owns the only available chat model: delete/disable model or provider blocked.
    const deleteLastModel = await inject('DELETE', `/v1/models/${chatB.id}`, { headers: auth })
    expectStatus(deleteLastModel, 409)
    expect((deleteLastModel.json() as ErrorBody).error.code).toBe('LAST_CHAT_MODEL_REQUIRED')
    const disableLastModel = await inject('PATCH', `/v1/models/${chatB.id}`, {
      payload: { status: 'disabled' },
      headers: auth,
    })
    expectStatus(disableLastModel, 409)
    expect((disableLastModel.json() as ErrorBody).error.code).toBe('LAST_CHAT_MODEL_REQUIRED')
    const disableLastProvider = await inject('PATCH', `/v1/providers/${providerB.id}/credential`, {
      payload: { key_status: 'disabled' },
      headers: auth,
    })
    expectStatus(disableLastProvider, 409)
    expect((disableLastProvider.json() as ErrorBody).error.code).toBe('LAST_CHAT_MODEL_REQUIRED')
    const deleteLastProvider = await inject('DELETE', `/v1/providers/${providerB.id}`, {
      headers: auth,
    })
    expectStatus(deleteLastProvider, 409)
    expect((deleteLastProvider.json() as ErrorBody).error.code).toBe('LAST_CHAT_MODEL_REQUIRED')

    // Adding a third provider allows deleting B (non-last) and provider-level cleanup.
    const third = await createProvider({
      vendor_option: 'custom_openai_compatible',
      alias: '租户隔离校验',
      base_url: 'https://api.deepseek.com/v1',
      api_key: 'sk-third-test-1234567890',
      verify: false,
    })
    expectStatus(third, 201)
    const providerC = third.json() as ProviderBody
    await activateProvider(providerC.id)
    const chatCRes = await createModel({
      name: '第三对话模型',
      provider_id: providerC.id,
      model_key: 'chat-c',
      type: 'chat',
    })
    expectStatus(chatCRes, 201)
    const chatC = chatCRes.json() as ModelBody

    const deleteB = await inject('DELETE', `/v1/providers/${providerB.id}`, { headers: auth })
    expectStatus(deleteB, 200)
    expect((deleteB.json() as { default_model_id: string }).default_model_id).toBe(chatC.id)
    const remaining = await inject('GET', '/v1/models', { headers: auth })
    expect((remaining.json() as { items: ModelBody[] }).items.map((item) => item.id)).toEqual([
      chatC.id,
    ])
    const lastAgain = await inject('DELETE', `/v1/providers/${providerC.id}`, { headers: auth })
    expectStatus(lastAgain, 409)
    const lastAgainModel = await inject('DELETE', `/v1/models/${chatC.id}`, { headers: auth })
    expectStatus(lastAgainModel, 409)
  })

  it('blocks calls for disabled providers and validates duplicate custom aliases', async () => {
    const auth = { authorization: `Bearer ${tokenA}` }
    const dupAlias = await createProvider({
      vendor_option: 'custom_openai_compatible',
      alias: '租户隔离校验',
      base_url: 'https://api.deepseek.com/v1',
      api_key: 'sk-dup-test-1234567890',
      verify: false,
    })
    expectStatus(dupAlias, 409)

    const custom = await createProvider({
      vendor_option: 'custom_openai_compatible',
      alias: '停用嵌入供应商',
      base_url: 'https://api.deepseek.com/v1',
      api_key: 'sk-disabled-test-1234567890',
      verify: false,
    })
    expectStatus(custom, 201)
    const provider = custom.json() as ProviderBody
    const embedRes = await createModel({
      name: '停用嵌入模型',
      provider_id: provider.id,
      model_key: 'embed-disabled',
      type: 'embedding',
      embedding_dim: 768,
    })
    expectStatus(embedRes, 201)
    const embed = embedRes.json() as ModelBody
    const disable = await inject('PATCH', `/v1/providers/${provider.id}/credential`, {
      payload: { key_status: 'disabled' },
      headers: auth,
    })
    expectStatus(disable, 200)
    expect((disable.json() as ProviderBody).key_status).toBe('disabled')

    const remote = await inject('GET', `/v1/providers/${provider.id}/remote-models`, {
      headers: auth,
    })
    expectStatus(remote, 503)
    expect((remote.json() as ErrorBody).error.code).toBe('MODEL_UNAVAILABLE')
    const test = await inject('POST', `/v1/models/${embed.id}/test`, { headers: auth })
    expectStatus(test, 200)
    expect(test.json()).toMatchObject({
      ok: false,
      duration_ms: 0,
      error_code: 'MODEL_UNAVAILABLE',
    })
    const verify = await inject('POST', `/v1/providers/${provider.id}/verify`, {
      headers: auth,
    })
    expectStatus(verify, 200)
    expect(verify.json()).toMatchObject({ ok: false, key_status: 'disabled' })

    const badPatch = await inject('PATCH', `/v1/providers/${provider.id}`, {
      payload: { base_url: 'https://10.0.0.5/v1' },
      headers: auth,
    })
    expectStatus(badPatch, 400)

    const removed = await inject('DELETE', `/v1/providers/${provider.id}`, { headers: auth })
    expectStatus(removed, 200)
    expect((removed.json() as { affected_count: number }).affected_count).toBe(0)
    expect(userBId).not.toBe(userAId)
  })

  it('maps provider auth/rate-limit/timeout errors and never records success', async () => {
    const secret = 'sk-error-map-secret-1234567890'
    const providerRes = await createProvider({
      vendor_option: 'deepseek',
      api_key: secret,
      verify: false,
    })
    expectStatus(providerRes, 201)
    const provider = providerRes.json() as ProviderBody
    await activateProvider(provider.id)
    const modelName = `错误映射模型-${stamp}`
    const modelRes = await createModel({
      name: modelName,
      provider_id: provider.id,
      model_key: 'deepseek-flash',
      type: 'chat',
    })
    expectStatus(modelRes, 201)
    const model = modelRes.json() as ModelBody

    let mode: 'auth' | 'rate' | 'timeout' | 'server' = 'auth'
    const transport: HttpTransport = async () => {
      if (mode === 'timeout') {
        throw new OutboundRequestError('TIMEOUT', 'upstream request timeout')
      }
      if (mode === 'rate') {
        return {
          status: 429,
          headers: { 'retry-after': '3' },
          body: Buffer.from('{}'),
        }
      }
      if (mode === 'server') {
        return { status: 503, headers: {}, body: Buffer.from('{}') }
      }
      return { status: 401, headers: {}, body: Buffer.from('{}') }
    }
    const service = new ProviderModelsService({
      pool: appPool,
      audit: new AuditService({
        config: runtime.config,
        pool: appPool,
        logger: {
          error: () => undefined,
        } as unknown as import('pino').Logger,
      }),
      config: runtime.config,
      adapter: new OpenAICompatibleAdapter(transport),
    })

    const context = { requestId: `m202-${stamp}` }
    const rate = { ok: false, error_code: 'PROVIDER_RATE_LIMITED' }
    const authResult = await service.testModel(userAId, model.id, context)
    expect(authResult).toMatchObject({ ok: false, error_code: 'PROVIDER_AUTH_FAILED' })
    let providerRow = await adminPool.query<{ key_status: string; last_error_code: string | null }>(
      'SELECT key_status, last_error_code FROM providers WHERE id = $1',
      [provider.id],
    )
    expect(providerRow.rows[0]).toEqual({
      key_status: 'invalid',
      last_error_code: 'PROVIDER_AUTH_FAILED',
    })

    await activateProvider(provider.id)
    await adminPool.query('UPDATE providers SET last_error_code = NULL WHERE id = $1', [
      provider.id,
    ])
    mode = 'rate'
    expect(await service.testModel(userAId, model.id, context)).toMatchObject(rate)
    providerRow = await adminPool.query(
      'SELECT key_status, last_error_code FROM providers WHERE id = $1',
      [provider.id],
    )
    expect(providerRow.rows[0]).toEqual({
      key_status: 'active',
      last_error_code: 'PROVIDER_RATE_LIMITED',
    })

    mode = 'timeout'
    expect(await service.testModel(userAId, model.id, context)).toMatchObject({
      ok: false,
      error_code: 'PROVIDER_TIMEOUT',
    })
    mode = 'server'
    expect(await service.testModel(userAId, model.id, context)).toMatchObject({
      ok: false,
      error_code: 'PROVIDER_UNAVAILABLE',
    })

    const tested = await adminPool.query<{ tested_at: Date | null }>(
      'SELECT tested_at FROM models WHERE id = $1',
      [model.id],
    )
    expect(tested.rows[0]?.tested_at).toBeNull()
    const audits = await adminPool.query<{
      result: string
      metadata: Record<string, unknown> | null
    }>(
      `SELECT result, metadata FROM audit_logs
       WHERE user_id = $1 AND category = '模型服务' AND action = 'model_tested' AND target = $2`,
      [userAId, modelName],
    )
    expect(audits.rows.map((row) => row.result)).toEqual(['failed', 'failed', 'failed', 'failed'])
    const serialized = JSON.stringify(audits.rows.map((row) => row.metadata))
    expect(serialized).not.toContain(secret)
    expect(audits.rows.some((row) => row.result === 'success')).toBe(false)
    expect(secret).not.toBe('')
  })

  it('rejects an invalid key on verified provider creation without persisting it', async () => {
    const secret = 'sk-invalid-create-secret-1234567890'
    const alias = `invalid-verify-${stamp}`
    let verifyCalls = 0
    const transport: HttpTransport = async () => {
      verifyCalls += 1
      return {
        status: 401,
        headers: {},
        body: Buffer.from('{"error":{"message":"invalid api key"}}'),
      }
    }
    const service = new ProviderModelsService({
      pool: appPool,
      audit: new AuditService({
        config: runtime.config,
        pool: appPool,
        logger: {
          error: () => undefined,
        } as unknown as import('pino').Logger,
      }),
      config: runtime.config,
      adapter: new OpenAICompatibleAdapter(transport),
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    })

    await expect(
      service.createProvider(
        userAId,
        {
          vendor_option: 'custom_openai_compatible',
          alias,
          base_url: 'https://api.example.com/v1',
          api_key: secret,
          verify: true,
        },
        { requestId: `m203-${stamp}` },
      ),
    ).rejects.toMatchObject({ status: 502, code: 'PROVIDER_AUTH_FAILED' })
    expect(verifyCalls).toBe(1)

    const rows = await adminPool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM providers WHERE user_id = $1 AND name = $2',
      [userAId, alias],
    )
    expect(rows.rows[0]?.count).toBe(0)

    const audits = await adminPool.query<{
      result: string
      metadata: Record<string, unknown> | null
    }>(
      `SELECT result, metadata FROM audit_logs
       WHERE user_id = $1 AND action = 'provider_added' AND target = $2`,
      [userAId, alias],
    )
    expect(audits.rows).toHaveLength(1)
    expect(audits.rows[0]?.result).toBe('failed')
    expect(audits.rows[0]?.metadata).toMatchObject({
      vendor_option: 'custom_openai_compatible',
      error_code: 'PROVIDER_AUTH_FAILED',
    })
    expect(JSON.stringify(audits.rows[0]?.metadata)).not.toContain(secret)
  })
})
