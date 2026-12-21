import pg from 'pg'
import { Redis } from 'ioredis'
import { createApp } from '../main.js'
import { CaptureMailProvider } from '../auth/mail-provider.js'
import { hashEmail, hashValueHex } from '../auth/email.js'
import { ProviderCredentialCipher, VaultTransitKms } from './provider_credential_cipher.js'

const { Pool } = pg

interface InjectResult {
  statusCode: number
  headers: Record<string, string | string[] | undefined>
  body: string
  json: () => unknown
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(`assertion failed: ${message}`)
}

function header(res: InjectResult, name: string): string {
  const value = res.headers[name]
  return Array.isArray(value) ? value.join('; ') : (value ?? '')
}

function cookieToken(res: InjectResult): string {
  const match = /refresh_token=([^;]+)/.exec(header(res, 'set-cookie'))
  assert(match?.[1], 'refresh token cookie missing')
  return decodeURIComponent(match[1])
}

function errorCode(res: InjectResult): string {
  const json = res.json() as { error?: { code?: string } }
  return json.error?.code ?? ''
}

const TERMS = {
  agree_terms: true,
  terms_version: '2026-12-01',
  privacy_version: '2026-12-01',
  ai_notice_version: '2026-12-01',
}

async function main(): Promise<void> {
  const capture = new CaptureMailProvider()
  const runtime = await createApp({ mailProvider: capture })
  const instance = runtime.app.getHttpAdapter().getInstance()
  const adminPool = new Pool({
    connectionString: process.env['MIGRATION_DATABASE_URL'] ?? runtime.config.DATABASE_URL,
  })
  const redis = new Redis(runtime.config.REDIS_URL, { maxRetriesPerRequest: 1 })
  const stamp = Date.now().toString(36)
  const checks: string[] = []
  const userIds: string[] = []
  const emails: string[] = []
  const ips: string[] = []
  let refreshToken = ''

  const inject = async (
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
    url: string,
    opts: { payload?: unknown; headers?: Record<string, string>; ip?: string } = {},
  ): Promise<InjectResult> =>
    (await instance.inject({
      method,
      url,
      payload: opts.payload as never,
      headers: opts.headers as never,
      remoteAddress: opts.ip,
    })) as unknown as InjectResult

  const p1 = {
    name: process.env['PROVIDER_1_NAME'] ?? 'provider-1',
    baseUrl: process.env['PROVIDER_1_BASE_URL'] ?? '',
    apiKey: process.env['PROVIDER_1_API_KEY'] ?? '',
    model: process.env['PROVIDER_1_MODEL'] ?? '',
    embeddingModel: process.env['PROVIDER_1_EMBEDDING_MODEL'] ?? '',
  }
  const p2 = {
    name: process.env['PROVIDER_2_NAME'] ?? 'provider-2',
    baseUrl: process.env['PROVIDER_2_BASE_URL'] ?? '',
    apiKey: process.env['PROVIDER_2_API_KEY'] ?? '',
    model: process.env['PROVIDER_2_MODEL'] ?? '',
  }
  assert(p1.baseUrl && p1.apiKey && p1.model, 'PROVIDER_1 env is incomplete')
  assert(p2.baseUrl && p2.apiKey && p2.model, 'PROVIDER_2 env is incomplete')

  try {
    await instance.ready()
    const email = `m201_smoke_${stamp}@example.test`
    emails.push(email)
    const ip = `203.0.113.${Math.floor(Math.random() * 200) + 20}`
    ips.push(ip)
    const hash = hashEmail(email, runtime.config.EMAIL_HMAC_KEY).toString('hex')
    await redis.del(`auth:rl:cooldown:${hash}`)
    const sent = await inject('POST', '/v1/auth/email/send', { payload: { email }, ip })
    assert(sent.statusCode === 200, `send code failed: ${sent.body}`)
    const code = capture.lastCodeFor(email)
    assert(code, 'verification code missing')
    const verify = await inject('POST', '/v1/auth/email/verify', {
      payload: { email, code, ...TERMS },
      ip,
    })
    assert(verify.statusCode === 200, `verify failed: ${verify.body}`)
    const verified = verify.json() as { access_token: string; user: { id: string } }
    const userId = verified.user.id
    userIds.push(userId)
    refreshToken = cookieToken(verify)
    const auth = { authorization: `Bearer ${verified.access_token}` }

    // AC-08: real invalid credential must return PROVIDER_AUTH_FAILED and not persist.
    const invalid = await inject('POST', '/v1/providers', {
      payload: {
        vendor_option: 'custom_openai_compatible',
        alias: `invalid-${stamp}`,
        base_url: p1.baseUrl,
        api_key: `sk-invalid-${stamp}-00000000`,
        verify: true,
      },
      headers: auth,
    })
    assert(
      invalid.statusCode === 502,
      `invalid key expected 502, got ${invalid.statusCode}: ${invalid.body}`,
    )
    assert(errorCode(invalid) === 'PROVIDER_AUTH_FAILED', 'invalid key error code')
    const afterInvalid = await inject('GET', '/v1/providers', { headers: auth })
    assert(
      (afterInvalid.json() as { items: unknown[] }).items.length === 0,
      'invalid key must not be persisted',
    )
    checks.push('ac08_invalid_key_not_saved')

    // AC-07: real key verification (GET /models, fallback to one lightweight model call).
    const create1 = await inject('POST', '/v1/providers', {
      payload: {
        vendor_option: 'custom_openai_compatible',
        alias: `real-one-${stamp}`,
        base_url: p1.baseUrl,
        api_key: p1.apiKey,
        verify: true,
        model: { name: `real-chat-1-${stamp}`, model_key: p1.model, type: 'chat' },
      },
      headers: auth,
    })
    assert(
      create1.statusCode === 201,
      `provider 1 create failed: ${create1.statusCode} ${create1.body}`,
    )
    const provider1 = create1.json() as { id: string; key_status: string; key_hint: string }
    assert(provider1.key_status === 'active', 'provider 1 must be active')
    assert(!create1.body.includes(p1.apiKey), 'provider response leaked API key')
    assert(create1.body.includes('••••'), 'provider response missing key hint')

    const row = await adminPool.query<{
      credential_ciphertext: Buffer | null
      credential_iv: Buffer | null
      credential_tag: Buffer | null
      credential_dek_wrapped: string | null
      credential_kms_key_id: string | null
    }>(
      `SELECT credential_ciphertext, credential_iv, credential_tag, credential_dek_wrapped,
              credential_kms_key_id
       FROM providers WHERE id = $1`,
      [provider1.id],
    )
    const stored = row.rows[0]!
    assert(stored.credential_ciphertext instanceof Buffer, 'ciphertext missing')
    assert(!stored.credential_ciphertext.includes(Buffer.from(p1.apiKey)), 'plaintext key stored')
    assert(stored.credential_dek_wrapped?.startsWith('vault:v'), 'wrapped DEK missing')
    const cipher = new ProviderCredentialCipher(new VaultTransitKms(runtime.config))
    const decrypted = await cipher.decrypt(provider1.id, {
      ciphertext: stored.credential_ciphertext,
      iv: stored.credential_iv,
      tag: stored.credential_tag,
      dekWrapped: stored.credential_dek_wrapped,
      kmsKeyId: stored.credential_kms_key_id,
    })
    assert(decrypted === p1.apiKey, 'KMS envelope decrypt mismatch')
    checks.push('ac07_real_verify_active_kms_envelope')

    const create2 = await inject('POST', '/v1/providers', {
      payload: {
        vendor_option: 'custom_openai_compatible',
        alias: `real-two-${stamp}`,
        base_url: p2.baseUrl,
        api_key: p2.apiKey,
        verify: true,
        model: { name: `real-chat-2-${stamp}`, model_key: p2.model, type: 'chat' },
      },
      headers: auth,
    })
    assert(
      create2.statusCode === 201,
      `provider 2 create failed: ${create2.statusCode} ${create2.body}`,
    )
    const provider2 = create2.json() as { id: string; key_status: string }
    assert(provider2.key_status === 'active', 'provider 2 must be active')
    checks.push('ac07_two_real_providers_verified')

    // Model discovery against the real endpoints; at least one provider must support /models.
    const remote1 = await inject('GET', `/v1/providers/${provider1.id}/remote-models`, {
      headers: auth,
    })
    const remote2 = await inject('GET', `/v1/providers/${provider2.id}/remote-models`, {
      headers: auth,
    })
    const items1 =
      remote1.statusCode === 200
        ? (remote1.json() as { items: Array<{ model_key: string; suggested_type: string }> }).items
        : []
    const items2 =
      remote2.statusCode === 200
        ? (remote2.json() as { items: Array<{ model_key: string; suggested_type: string }> }).items
        : []
    assert(
      items1.length > 0 || items2.length > 0,
      `model discovery failed: ${remote1.statusCode}/${remote2.statusCode}`,
    )
    assert(
      [...items1, ...items2].some(
        (item) => typeof item.model_key === 'string' && item.model_key.length > 0,
      ),
      'discovered model list invalid',
    )
    checks.push('ac09_real_model_discovery')

    const models = (await inject('GET', '/v1/models', { headers: auth })).json() as {
      items: Array<{
        id: string
        name: string
        model_key: string
        type: string
        provider_id: string
      }>
    }
    const chat1 = models.items.find(
      (item) => item.provider_id === provider1.id && item.type === 'chat',
    )!
    assert(chat1, 'chat 1 missing')
    const chat2 = models.items.find(
      (item) => item.provider_id === provider2.id && item.type === 'chat',
    )!
    assert(chat2, 'chat 2 missing')

    const test1 = await inject('POST', `/v1/models/${chat1.id}/test`, { headers: auth })
    assert(test1.statusCode === 200, `chat1 test HTTP failed: ${test1.body}`)
    const test1Body = test1.json() as { ok: boolean; error_code?: string }
    assert(test1Body.ok, `chat1 real test failed: ${test1Body.error_code}`)
    const test2 = await inject('POST', `/v1/models/${chat2.id}/test`, { headers: auth })
    assert(test2.statusCode === 200, `chat2 test HTTP failed: ${test2.body}`)
    const test2Body = test2.json() as { ok: boolean; error_code?: string }
    assert(test2Body.ok, `chat2 real test failed: ${test2Body.error_code}`)
    checks.push('ac10_two_real_chat_model_tests')

    if (p1.embeddingModel) {
      const embed = await inject('POST', '/v1/models', {
        payload: {
          name: `real-embed-1-${stamp}`,
          provider_id: provider1.id,
          model_key: p1.embeddingModel,
          type: 'embedding',
          embedding_dim: 4096,
        },
        headers: auth,
      })
      assert(embed.statusCode === 201, `embedding model create failed: ${embed.body}`)
      const embedModel = embed.json() as { id: string }
      const embedTest = await inject('POST', `/v1/models/${embedModel.id}/test`, { headers: auth })
      assert(embedTest.statusCode === 200, `embedding test HTTP failed: ${embedTest.body}`)
      const embedBody = embedTest.json() as { ok: boolean; error_code?: string }
      assert(embedBody.ok, `embedding real test failed: ${embedBody.error_code}`)
      checks.push('ac09_real_embedding_dim_4096_test')
    }

    // AC-11: a real upstream 401/403 must map to PROVIDER_AUTH_FAILED, mark the key invalid,
    // leave the model untested and record only failed audit (no successful usage).
    const badKey = `sk-invalid-live-${stamp}-00000000`
    const badProviderRes = await inject('POST', '/v1/providers', {
      payload: {
        vendor_option: 'deepseek',
        api_key: badKey,
        verify: false,
      },
      headers: auth,
    })
    assert(
      badProviderRes.statusCode === 201,
      `bad probe provider create failed: ${badProviderRes.statusCode} ${badProviderRes.body}`,
    )
    assert(!badProviderRes.body.includes(badKey), 'bad provider response leaked API key')
    const badProvider = badProviderRes.json() as { id: string; key_status: string }
    assert(badProvider.key_status === 'invalid', 'verify=false provider must be invalid')
    const reactivate = await inject('PATCH', `/v1/providers/${badProvider.id}/credential`, {
      payload: { key_status: 'active' },
      headers: auth,
    })
    assert(
      reactivate.statusCode === 200 &&
        (reactivate.json() as { key_status: string }).key_status === 'active',
      `bad probe provider reactivate failed: ${reactivate.body}`,
    )
    const badModelRes = await inject('POST', '/v1/models', {
      payload: {
        name: `bad-probe-chat-${stamp}`,
        provider_id: badProvider.id,
        model_key: p1.model,
        type: 'chat',
      },
      headers: auth,
    })
    assert(
      badModelRes.statusCode === 201,
      `bad probe model create failed: ${badModelRes.statusCode} ${badModelRes.body}`,
    )
    const badModel = badModelRes.json() as { id: string }
    const badTest = await inject('POST', `/v1/models/${badModel.id}/test`, { headers: auth })
    assert(badTest.statusCode === 200, `bad probe test HTTP failed: ${badTest.body}`)
    const badTestBody = badTest.json() as { ok: boolean; error_code?: string; duration_ms: number }
    assert(
      badTestBody.ok === false && badTestBody.error_code === 'PROVIDER_AUTH_FAILED',
      `AC-11 auth mapping failed: ${badTestBody.error_code ?? 'unknown'}`,
    )
    assert(!badTest.body.includes(badKey), 'model test response leaked API key')
    const badProviderRow = await adminPool.query<{
      key_status: string
      last_error_code: string | null
    }>('SELECT key_status, last_error_code FROM providers WHERE id = $1', [badProvider.id])
    assert(
      badProviderRow.rows[0]?.key_status === 'invalid' &&
        badProviderRow.rows[0]?.last_error_code === 'PROVIDER_AUTH_FAILED',
      'auth failure did not mark provider invalid',
    )
    const badModelRow = await adminPool.query<{ tested_at: Date | null }>(
      'SELECT tested_at FROM models WHERE id = $1',
      [badModel.id],
    )
    assert(badModelRow.rows[0]?.tested_at === null, 'failed model test must not set tested_at')
    const badAudits = await adminPool.query<{
      result: string
      metadata: Record<string, unknown> | null
    }>(
      `SELECT result, metadata FROM audit_logs
       WHERE user_id = $1 AND category = '模型服务' AND action = 'model_tested'
         AND metadata->>'model_id' = $2`,
      [userId, badModel.id],
    )
    assert(
      badAudits.rows.length > 0 && badAudits.rows.every((row) => row.result === 'failed'),
      'failed model test recorded a non-failed audit',
    )
    assert(
      !JSON.stringify(badAudits.rows.map((row) => row.metadata)).includes(badKey),
      'audit metadata leaked API key',
    )
    checks.push('ac11_real_auth_failure_mapping')

    const providersList = await inject('GET', '/v1/providers', { headers: auth })
    assert(providersList.statusCode === 200, 'providers list failed')
    const listBody = providersList.body
    for (const secret of [p1.apiKey, p2.apiKey, badKey]) {
      assert(!listBody.includes(secret), 'providers response leaked API key')
    }
    const allAudit = await adminPool.query<{ metadata: Record<string, unknown> | null }>(
      'SELECT metadata FROM audit_logs WHERE user_id = $1',
      [userId],
    )
    const allAuditText = JSON.stringify(allAudit.rows.map((row) => row.metadata))
    for (const secret of [p1.apiKey, p2.apiKey, badKey]) {
      assert(!allAuditText.includes(secret), 'audit metadata leaked API key')
    }
    checks.push('ac15_no_key_in_responses_audit')

    const removeBad = await inject('DELETE', `/v1/providers/${badProvider.id}`, { headers: auth })
    assert(removeBad.statusCode === 200, `bad probe provider delete failed: ${removeBad.body}`)

    const ssrf = await inject('POST', '/v1/providers', {
      payload: {
        vendor_option: 'custom_openai_compatible',
        alias: `ssrf-${stamp}`,
        base_url: 'https://169.254.169.254/latest',
        api_key: p1.apiKey,
        verify: false,
      },
      headers: auth,
    })
    assert(
      ssrf.statusCode === 400 && errorCode(ssrf) === 'VALIDATION_ERROR',
      'SSRF URL must be rejected',
    )
    checks.push('ac14_ssrf_rejected')

    const duplicate = await inject('POST', '/v1/providers', {
      payload: {
        vendor_option: 'custom_openai_compatible',
        alias: `real-one-${stamp}`,
        base_url: p1.baseUrl,
        api_key: p1.apiKey,
        verify: false,
      },
      headers: auth,
    })
    assert(duplicate.statusCode === 409, 'duplicate provider alias must be 409')
    checks.push('ac07_duplicate_provider_conflict')

    // AC-13: provider delete returns affected count and falls back default to another chat model.
    await adminPool.query(
      `INSERT INTO user_settings (user_id, default_model_id) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET default_model_id = EXCLUDED.default_model_id`,
      [userId, chat1.id],
    )
    const remove1 = await inject('DELETE', `/v1/providers/${provider1.id}`, { headers: auth })
    assert(remove1.statusCode === 200, `provider delete failed: ${remove1.body}`)
    const removeBody = remove1.json() as {
      deleted: boolean
      affected_count: number
      default_model_id: string | null
    }
    assert(
      removeBody.deleted === true && typeof removeBody.affected_count === 'number',
      'affected_count missing',
    )
    assert(removeBody.default_model_id === chat2.id, 'default model fallback mismatch')
    checks.push('ac13_provider_delete_affected_count_and_fallback')

    const protectModel = await inject('DELETE', `/v1/models/${chat2.id}`, { headers: auth })
    assert(
      protectModel.statusCode === 409 && errorCode(protectModel) === 'LAST_CHAT_MODEL_REQUIRED',
      'last chat model delete must be blocked',
    )
    const protectProvider = await inject('DELETE', `/v1/providers/${provider2.id}`, {
      headers: auth,
    })
    assert(
      protectProvider.statusCode === 409 &&
        errorCode(protectProvider) === 'LAST_CHAT_MODEL_REQUIRED',
      'last chat provider delete must be blocked',
    )
    checks.push('ac13_last_chat_model_protection')

    console.log(JSON.stringify({ ok: true, checks }))
  } finally {
    if (userIds.length > 0) {
      await adminPool
        .query('DELETE FROM audit_logs WHERE user_id = ANY($1::uuid[])', [userIds])
        .catch(() => undefined)
      await adminPool
        .query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
        .catch(() => undefined)
    }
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
    if (refreshToken) {
      const { createHash } = await import('node:crypto')
      await redis
        .del(`auth:refresh:used:${createHash('sha256').update(refreshToken).digest('hex')}`)
        .catch(() => undefined)
    }
    await redis.quit().catch(() => undefined)
    await adminPool.end().catch(() => undefined)
    await runtime.close().catch(() => undefined)
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'unknown error'
  console.error(JSON.stringify({ ok: false, error: message }))
  process.exit(1)
})
