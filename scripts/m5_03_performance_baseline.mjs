#!/usr/bin/env node
/**
 * Performance and capacity baseline for chat streaming, tools, sandbox, parsing and retrieval.
 * Drives the real API process over HTTP with real PostgreSQL/Redis/Vault/MinIO and real ECS
 * gVisor tool-runner. External model and HTTP/MCP contract services are deterministic local
 * test doubles supplied by m5_03_perf_api_harness.mjs (allowed for load tests only).
 */
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { parseDocumentFile } from '../apps/worker/dist/kb_parser.js'

const require = createRequire(path.resolve('apps/api/package.json'))
const pg = require('pg')
const { Redis } = require('ioredis')
const { Pool } = pg

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const API = (process.env.API_BASE_URL ?? 'http://127.0.0.1:18082').replace(/\/$/, '')
const LOAD_SECONDS = Number(process.env.PERF_LOAD_SECONDS ?? 600)
const SAMPLES = Number(process.env.PERF_LATENCY_SAMPLES ?? 20)
const OUTPUT = path.resolve(
  REPO_ROOT,
  process.env.PERF_OUTPUT ?? 'docs/m5_03_performance_baseline.json',
)
const USER_COUNT = 50
const TOOL_DELAY_MS = 200
const EMBED_DIM = 256

function env(name) {
  const value = process.env[name]
  if (!value) throw new Error(`missing env ${name}`)
  return value
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sha256 = (value) => createHash('sha256').update(value).digest()
const b64url = (value) => Buffer.from(value).toString('base64url')
function signJwt(userId, sessionId) {
  const now = Math.floor(Date.now() / 1000)
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = b64url(JSON.stringify({ sub: userId, sid: sessionId, iat: now, exp: now + 7200 }))
  const sig = createHmac('sha256', env('JWT_SIGNING_KEY'))
    .update(`${header}.${body}`)
    .digest('base64url')
  return `${header}.${body}.${sig}`
}
async function encryptEmail(email) {
  const base = env('VAULT_ADDR').replace(/\/$/, '')
  const response = await fetch(
    `${base}/v1/transit/encrypt/${encodeURIComponent(env('KMS_KEY_ID'))}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-vault-token': env('VAULT_TOKEN') },
      body: JSON.stringify({ plaintext: Buffer.from(email, 'utf8').toString('base64') }),
    },
  )
  if (!response.ok) throw new Error(`vault encrypt failed: ${response.status}`)
  return (await response.json())?.data?.ciphertext
}
function stat(values) {
  if (!values.length) return { n: 0, p50: null, p95: null, p99: null, avg: null, max: null }
  const sorted = [...values].sort((a, b) => a - b)
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]
  return {
    n: sorted.length,
    p50: Math.round(pick(0.5) * 100) / 100,
    p95: Math.round(pick(0.95) * 100) / 100,
    p99: Math.round(pick(0.99) * 100) / 100,
    avg: Math.round((sorted.reduce((a, b) => a + b, 0) / sorted.length) * 100) / 100,
    max: Math.round(sorted[sorted.length - 1] * 100) / 100,
  }
}
async function api(token, method, pathname, body, headers = {}, timeoutMs = 30_000) {
  const started = performance.now()
  const h = { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }
  let payload
  if (body instanceof FormData) payload = body
  else if (body !== undefined) {
    h['content-type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const response = await fetch(`${API}${pathname}`, {
    method,
    headers: h,
    body: payload,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return {
    status: response.status,
    json,
    text,
    ms: performance.now() - started,
    headers: response.headers,
  }
}
async function readSse(response, started) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const events = []
  let buffer = ''
  let firstDeltaMs = null
  let firstDeltaAt = null
  let lastDeltaAt = null
  let chunkCount = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let split
    while ((split = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, split)
      buffer = buffer.slice(split + 2)
      let name = 'message'
      const dataLines = []
      for (const raw of block.split('\n')) {
        if (raw.startsWith('event:')) name = raw.slice(6).trim()
        else if (raw.startsWith('data:')) dataLines.push(raw.slice(5).replace(/^ /, ''))
      }
      if (!dataLines.length) continue
      let data
      try {
        data = JSON.parse(dataLines.join('\n'))
      } catch {
        data = { raw: dataLines.join('\n') }
      }
      const now = performance.now()
      events.push({ event: name, data })
      if (name === 'delta' && firstDeltaMs === null) {
        firstDeltaMs = now - started
        firstDeltaAt = now
      }
      if (name === 'delta') {
        lastDeltaAt = now
        chunkCount += 1
      }
    }
  }
  const chunkTailOverheadMs =
    chunkCount > 1 ? (lastDeltaAt - firstDeltaAt) / (chunkCount - 1) - 50 : null
  return {
    events,
    ttftMs: firstDeltaMs,
    totalMs: performance.now() - started,
    chunkCount,
    chunkTailOverheadMs,
  }
}
async function chatStream(token, payload, timeoutMs = 60_000) {
  const started = performance.now()
  const response = await fetch(`${API}/v1/chat/stream`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'idempotency-key': `perf-${randomUUID()}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (response.status !== 200) {
    return {
      status: response.status,
      error: (await response.text()).slice(0, 300),
      started,
      ...(await readErrorBody(response.text ? response : null).catch(() => ({}))),
    }
  }
  const parsed = await readSse(response, started)
  const errorEvent = parsed.events.find((e) => e.event === 'error')
  const meta = parsed.events.find((e) => e.event === 'meta')
  return { status: 200, ...parsed, errorEvent: errorEvent?.data ?? null, meta: meta?.data ?? null }
}
async function readErrorBody() {
  return {}
}
async function waitForPendingCall(token, payload, timeoutMs = 30_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${API}/v1/chat/stream`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'idempotency-key': `perf-confirm-${randomUUID()}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    if (response.status !== 200 || !response.body) return null
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return null
      buffer += decoder.decode(value, { stream: true })
      let split
      while ((split = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, split)
        buffer = buffer.slice(split + 2)
        const event = /(?:^|\n)event:\s*(.+)/.exec(block)?.[1]?.trim()
        const data = /(?:^|\n)data:\s*(.+)/.exec(block)?.[1]?.trim()
        if (event === 'tool_call_pending' && data) {
          try {
            const parsed = JSON.parse(data)
            if (parsed.call_id) {
              await reader.cancel().catch(() => undefined)
              return parsed.call_id
            }
          } catch {}
        }
      }
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

const pool = new Pool({ connectionString: env('MIGRATION_DATABASE_URL'), max: 8 })
const redis = new Redis(env('REDIS_URL'), { maxRetriesPerRequest: 2 })
const stamp = Date.now().toString(36)
const users = []
const createdUserIds = []

async function createUser(tag) {
  const email = `perf_${tag}_${stamp}_${randomUUID().slice(0, 6)}@example.test`
  const emailHash = createHmac('sha256', env('EMAIL_HMAC_KEY')).update(email).digest()
  const ciphertext = await encryptEmail(email)
  const userRes = await pool.query(
    `INSERT INTO users (email, email_hash, status, terms_version, privacy_version, ai_notice_version, agreed_at, last_login_at)
     VALUES ($1, $2, 'active', '2026-12-01', '2026-12-01', '2026-12-01', now(), now()) RETURNING id`,
    [ciphertext, emailHash],
  )
  const userId = userRes.rows[0].id
  const refreshToken = randomBytes(32).toString('base64url')
  const sessionRes = await pool.query(
    `INSERT INTO auth_sessions (user_id, refresh_token_hash, expires_at, last_seen_at)
     VALUES ($1, $2, now() + interval '4 hours', now()) RETURNING id`,
    [userId, sha256(refreshToken)],
  )
  const entry = { userId, email, token: signJwt(userId, sessionRes.rows[0].id), refreshToken }
  createdUserIds.push(userId)
  return entry
}

async function seedUserInfra(user, index) {
  const provider = await api(user.token, 'POST', '/v1/providers', {
    vendor_option: 'custom_openai_compatible',
    alias: `性能供应商-${index}`,
    base_url: 'https://api.deepseek.com/v1',
    api_key: `sk-perf-${index}-${stamp}-abcdef123456`,
    verify: false,
  })
  if (provider.status !== 201)
    throw new Error(`provider create ${provider.status}: ${provider.text.slice(0, 200)}`)
  await pool.query(
    "UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1",
    [provider.json.id],
  )
  const model = await api(user.token, 'POST', '/v1/models', {
    name: `性能对话-${index}`,
    provider_id: provider.json.id,
    model_key: 'perf-chat',
    type: 'chat',
    capabilities: {
      supports_streaming: true,
      supports_tools: true,
      context_window: 8192,
      max_output_tokens: 256,
    },
  })
  if (model.status !== 201)
    throw new Error(`model create ${model.status}: ${model.text.slice(0, 200)}`)
  user.providerId = provider.json.id
  user.modelId = model.json.id
}
async function seedTool(user, name) {
  const res = await api(user.token, 'POST', '/v1/resources', {
    type: 'tool',
    name,
    tool_kind: 'custom',
    source_type: 'manual',
    base_url: 'https://example.com',
    auth: { type: 'none' },
    tools: [
      {
        name: 'echo',
        description: '性能测试回显工具',
        method: 'POST',
        path: '/api/echo',
        parameters_schema: {
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text'],
          additionalProperties: false,
        },
      },
      {
        name: 'write_item',
        description: '性能测试写入工具',
        method: 'POST',
        path: '/api/write',
        parameters_schema: {
          type: 'object',
          properties: { name: { type: 'string' } },
          required: ['name'],
          additionalProperties: false,
        },
      },
    ],
  })
  if (res.status !== 201) throw new Error(`tool create ${res.status}: ${res.text.slice(0, 300)}`)
  return res.json.id
}

async function runLatencySuite(primary) {
  const results = {}
  const measure = async (name, fn, n = SAMPLES) => {
    const samples = []
    const failures = []
    for (let i = 0; i < n; i += 1) {
      try {
        const r = await fn(i)
        if (r && r.failed) failures.push(r.failed)
        samples.push(r?.ms ?? 0)
      } catch (err) {
        failures.push(String(err.message ?? err).slice(0, 200))
      }
    }
    results[name] = {
      ...stat(samples),
      failures: failures.length,
      failure_samples: failures.slice(0, 3),
    }
    console.log(
      `latency ${name}: p95=${results[name].p95}ms n=${samples.length} failures=${failures.length}`,
    )
  }
  await measure('crud_list_resources', async () => {
    const r = await api(primary.token, 'GET', '/v1/resources?limit=20')
    return { ms: r.ms, ...(r.status === 200 ? {} : { failed: `${r.status}` }) }
  })
  await measure('crud_detail_resource', async () => {
    const r = await api(primary.token, 'GET', `/v1/resources/${primary.toolId}`)
    return { ms: r.ms, ...(r.status === 200 ? {} : { failed: `${r.status}` }) }
  })
  await measure('crud_patch_resource', async (i) => {
    const r = await api(primary.token, 'PATCH', `/v1/resources/${primary.toolId}`, {
      description: `perf-update-${i}`,
    })
    return {
      ms: r.ms,
      ...(r.status === 200 ? {} : { failed: `${r.status}:${r.text.slice(0, 100)}` }),
    }
  })
  await measure('search_filter_list', async () => {
    const r = await api(primary.token, 'GET', '/v1/resources?q=perf&limit=20')
    return { ms: r.ms, ...(r.status === 200 ? {} : { failed: `${r.status}` }) }
  })
  await measure(
    'auth_refresh',
    async () => {
      const csrf = randomBytes(16).toString('base64url')
      const r = await api(null, 'POST', '/v1/auth/refresh', undefined, {
        cookie: `refresh_token=${primary.refreshToken}; csrf_token=${csrf}`,
        'x-csrf-token': csrf,
        origin: API,
      })
      if (r.status !== 200) return { ms: r.ms, failed: `${r.status}:${r.text.slice(0, 120)}` }
      primary.token = r.json.access_token
      const raw = r.headers.getSetCookie?.() ?? []
      for (const c of raw) {
        const match = /refresh_token=([^;]+)/.exec(c)
        if (match) primary.refreshToken = decodeURIComponent(match[1])
      }
      return { ms: r.ms }
    },
    Math.min(SAMPLES, 10),
  )
  await measure('usage_summary_30d', async () => {
    const r = await api(primary.token, 'GET', '/v1/usage/summary?range=30d')
    return { ms: r.ms, ...(r.status === 200 ? {} : { failed: `${r.status}` }) }
  })
  await measure('kb_search_test', async () => {
    const r = await api(primary.token, 'POST', `/v1/knowledge-bases/${primary.kbId}/search-test`, {
      query: '整机保修期限',
    })
    return {
      ms: r.ms,
      ...(r.status === 200 ? {} : { failed: `${r.status}:${r.text.slice(0, 160)}` }),
    }
  })
  const mcp = await api(primary.token, 'POST', '/v1/resources', {
    type: 'mcp',
    name: `性能MCP-${stamp}`,
    url: 'https://example.com/mcp',
    transport: 'streamable_http',
    auth: { type: 'api_key', location: 'header', key_name: 'X-API-Key', value: 'perf-mcp-secret' },
  })
  if (mcp.status !== 201) throw new Error(`mcp create ${mcp.status}: ${mcp.text.slice(0, 300)}`)
  await measure(
    'mcp_test_and_tools_list',
    async () => {
      const r = await api(
        primary.token,
        'POST',
        `/v1/resources/${mcp.json.id}/mcp/refresh-tools`,
        {},
      )
      return {
        ms: r.ms,
        ...(r.status === 200 ? {} : { failed: `${r.status}:${r.text.slice(0, 160)}` }),
      }
    },
    Math.min(SAMPLES, 10),
  )
  await measure('tool_debug_end_to_end_200ms_contract', async () => {
    const r = await api(primary.token, 'POST', `/v1/resources/${primary.toolId}/tools/test`, {
      tool_name: 'echo',
      arguments: { text: `perf-${randomUUID().slice(0, 8)}` },
    })
    if (r.status !== 200) return { ms: r.ms, failed: `${r.status}:${r.text.slice(0, 160)}` }
    results.tool_debug_platform_overhead = results.tool_debug_platform_overhead ?? []
    results.tool_debug_platform_overhead.push(Math.max(0, r.ms - TOOL_DELAY_MS))
    return { ms: r.ms }
  })
  results.tool_platform_overhead_estimate = {
    ...stat(results.tool_debug_platform_overhead ?? []),
    note: 'end-to-end debug call minus 200ms contract service delay',
  }
  delete results.tool_debug_platform_overhead
  // SSE TTFT and configurable mock stream: 200ms first token, 20 tokens/s.
  const sseSamples = []
  const sseChunkOverheads = []
  for (let i = 0; i < Math.min(SAMPLES, 10); i += 1) {
    const r = await chatStream(primary.token, {
      model_id: primary.modelId,
      content: `性能基线问题 ${i}`,
    })
    if (r.status !== 200 || r.errorEvent) {
      sseSamples.push({ failed: r.errorEvent?.code ?? r.status })
      continue
    }
    sseSamples.push(r.ttftMs ?? 0)
    if (r.chunkTailOverheadMs !== null) sseChunkOverheads.push(Math.max(0, r.chunkTailOverheadMs))
  }
  results.sse_ttft_ms = {
    ...stat(sseSamples.filter((x) => typeof x === 'number')),
    failed: sseSamples.filter((x) => typeof x !== 'number').length,
    note: 'first delta event; mock upstream waits 200ms before first token',
  }
  results.sse_chunk_forwarding_overhead_ms = {
    ...stat(sseChunkOverheads),
    note: 'client-observed mean interval between 40 deltas minus upstream 50ms token interval; includes network/event-loop scheduling',
  }
  // Confirm endpoint latency: mock tool model returns one tool_call, deny without external request.
  const toolModel = await api(primary.token, 'POST', '/v1/models', {
    name: '性能工具模型',
    provider_id: primary.providerId,
    model_key: 'perf-tool-chat',
    type: 'chat',
    capabilities: {
      supports_streaming: true,
      supports_tools: true,
      context_window: 8192,
      max_output_tokens: 256,
    },
  })
  if (toolModel.status !== 201)
    throw new Error(`tool model create ${toolModel.status}: ${toolModel.text.slice(0, 200)}`)
  const agent = await api(primary.token, 'POST', '/v1/agents', { name: `性能确认代理-${stamp}` })
  if (agent.status !== 201)
    throw new Error(`agent create ${agent.status}: ${agent.text.slice(0, 200)}`)
  const patched = await api(primary.token, 'PATCH', `/v1/agents/${agent.json.id}`, {
    system_prompt: '你是性能基线代理。',
    model_id: toolModel.json.id,
    tool_ids: [primary.toolId],
    model_params: { temperature: 0.2, max_tokens: 128 },
  })
  if (patched.status !== 200)
    throw new Error(`agent patch ${patched.status}: ${patched.text.slice(0, 200)}`)
  await measure(
    'tool_confirm_deny',
    async () => {
      const callId = await waitForPendingCall(primary.token, {
        agent_id: agent.json.id,
        content: `请写入一条记录 ${randomUUID()}`,
      })
      if (!callId) return { ms: 0, failed: 'no tool_call_pending event' }
      const confirm = await api(primary.token, 'POST', `/v1/tool-calls/${callId}/confirm`, {
        decision: 'deny',
      })
      return {
        ms: confirm.ms,
        ...(confirm.status === 200
          ? {}
          : { failed: `${confirm.status}:${confirm.text.slice(0, 120)}` }),
      }
    },
    Math.min(SAMPLES, 10),
  )
  // Real ECS gVisor sandbox cold-start proxy (minimal Python execution).
  const sandbox = await api(primary.token, 'POST', '/v1/resources', {
    type: 'tool',
    name: `性能沙箱-${stamp}`,
    tool_kind: 'sandbox',
  })
  if (sandbox.status !== 201)
    throw new Error(`sandbox create ${sandbox.status}: ${sandbox.text.slice(0, 200)}`)
  primary.sandboxId = sandbox.json.id
  await measure(
    'sandbox_minimal_run_e2e',
    async () => {
      const r = await api(
        primary.token,
        'POST',
        `/v1/resources/${primary.sandboxId}/tools/test`,
        {
          tool_name: 'run_code',
          arguments: { language: 'python3.12', code: 'print("perf-ok")' },
        },
        {},
        70_000,
      )
      return {
        ms: r.ms,
        ...(r.status === 200 ? {} : { failed: `${r.status}:${r.text.slice(0, 160)}` }),
      }
    },
    5,
  )
  return { results, mcpId: mcp.json.id, agentId: agent.json.id }
}

async function main() {
  const runStartedAt = new Date().toISOString()
  const report = {
    schema_version: 1,
    task: 'performance and capacity baseline',
    run_started_at: runStartedAt,
    environment: {
      api_base_url: API,
      host_cpu_count: os.cpus().length,
      host_total_memory_mb: Math.round(os.totalmem() / 1024 / 1024),
      node_version: process.version,
      load_seconds: LOAD_SECONDS,
      model_mock: '200ms first token, 20 tokens/s, 40 tokens per response',
      tool_contract_mock: `${TOOL_DELAY_MS}ms delay`,
      sandbox_runner: 'real ECS gVisor mTLS (TOOL_RUNNER_MAX_CONCURRENCY=1)',
      limitations: [
        'API/DB/Redis/object storage/KMS share one 2 vCPU / 4 GiB cloud VM, not the 4C8G independent reference environment.',
        'Document parsing baseline exercises the real parser module concurrently; KB ingest queue + embedding provider are not included in the mixed load.',
        'Tool load uses 10 independent users and resets per-user hourly quota keys periodically to isolate infrastructure capacity from the intentional 120 calls/hour per-user quota.',
      ],
    },
    latency_budgets: {},
    load: {},
    deviations: [],
    cleanup: {},
  }
  try {
    // Seed 50 users for 50 concurrent SSE (<=30 chat req/min/user) and 50 RPS API.
    const seeding = Date.now()
    for (let i = 0; i < USER_COUNT; i += 1) users.push(await createUser(`u${i}`))
    for (let offset = 0; offset < users.length; offset += 10) {
      await Promise.all(
        users.slice(offset, offset + 10).map((u, j) => seedUserInfra(u, offset + j)),
      )
    }
    console.log(`seeded ${users.length} users in ${Date.now() - seeding}ms`)
    const primary = users[0]
    // Embedding model + KB with a directly seeded chunk for real search-test vector/BM25 path.
    const embedModel = await api(primary.token, 'POST', '/v1/models', {
      name: '性能嵌入模型',
      provider_id: primary.providerId,
      model_key: 'perf-embed',
      type: 'embedding',
      embedding_dim: EMBED_DIM,
    })
    if (embedModel.status !== 201)
      throw new Error(`embed model ${embedModel.status}: ${embedModel.text.slice(0, 200)}`)
    const kb = await api(primary.token, 'POST', '/v1/knowledge-bases', {
      name: `性能知识库-${stamp}`,
      embedding_model_id: embedModel.json.id,
    })
    if (kb.status !== 201) throw new Error(`kb create ${kb.status}: ${kb.text.slice(0, 200)}`)
    primary.kbId = kb.json.id
    const docRes = await pool.query(
      `INSERT INTO kb_documents (user_id, kb_id, name, source_type, size_bytes, status, chunk_count, char_count, generation)
       VALUES ($1, $2, '性能手册.md', 'blank', 120, 'indexed', 1, 30, 1) RETURNING id`,
      [primary.userId, primary.kbId],
    )
    const docId = docRes.rows[0].id
    const vec = `[${Array.from({ length: EMBED_DIM }, (_, i) => (0.01 + i * 0.0001).toFixed(5)).join(',')}]`
    await pool.query(
      `INSERT INTO kb_chunks (user_id, kb_id, document_id, generation, seq, content, token_count, embedding_model_id, embedding_dim, embedding, metadata, search_tsv)
       VALUES ($1, $2, $3, 1, 1, '星云X1整机保修期为24个月，内置电池保修期为12个月。', 24, $4, $5, $6::vector, '{}'::jsonb, to_tsvector('simple', '星云X1整机保修期为24个月 内置电池保修期为12个月'))`,
      [primary.userId, primary.kbId, docId, embedModel.json.id, EMBED_DIM, vec],
    )
    primary.toolId = await seedTool(primary, `性能工具-${stamp}`)
    const latency = await runLatencySuite(primary)
    report.latency_budgets = latency.results
    report.mcp_id = latency.mcpId

    // Load phase: 50 SSE workers, 50 RPS API, 10 HTTP tool workers, 10 ECS sandbox workers, 5 parser workers.
    const toolUsers = users.slice(0, 10)
    for (let i = 0; i < toolUsers.length; i += 1)
      toolUsers[i].toolId =
        i === 0 ? primary.toolId : await seedTool(toolUsers[i], `性能工具-${i}-${stamp}`)
    const sandboxUsers = users.slice(10, 20)
    for (const u of sandboxUsers) {
      const r = await api(u.token, 'POST', '/v1/resources', {
        type: 'tool',
        name: `性能沙箱-${u.userId.slice(0, 6)}`,
        tool_kind: 'sandbox',
      })
      if (r.status !== 201) throw new Error(`sandbox seed ${r.status}: ${r.text.slice(0, 200)}`)
      u.sandboxId = r.json.id
    }
    const tempDir = mkdtempSync(path.join(os.tmpdir(), 'm503-parse-'))
    const parseText = '性能基线文档段落，包含数字 12345 与日期 2026-12-24。\n'.repeat(12_000)
    const parsePath = path.join(tempDir, 'perf.txt')
    writeFileSync(parsePath, parseText)

    const loadStart = performance.now()
    const loadEndAt = loadStart + LOAD_SECONDS * 1000
    let stop = false
    const phase = { started_at: new Date().toISOString(), seconds: LOAD_SECONDS }
    const sse = { requests: 0, errors: 0, error_samples: [], ttft: [], total: [], deltas: 0 }
    const apiLoad = { requests: 0, errors: 0, error_samples: [], latency: [] }
    const toolLoad = { requests: 0, errors: 0, error_samples: [], latency: [], status_counts: {} }
    const sandboxLoad = {
      requests: 0,
      errors: 0,
      error_samples: [],
      latency: [],
      status_counts: {},
      successes: 0,
      busy: 0,
    }
    const parseLoad = { batches: 0, documents: 0, errors: 0, latency: [] }
    let toolQuotaResets = 0
    const quotaTimer = setInterval(async () => {
      try {
        for (const u of [...toolUsers, ...sandboxUsers])
          await redis.del(`tool:quota:user:${u.userId}`)
        toolQuotaResets += 1
      } catch {}
    }, 5000)

    const sseWorkers = Array.from({ length: USER_COUNT }, async (_, index) => {
      const u = users[index]
      while (!stop && performance.now() < loadEndAt) {
        sse.requests += 1
        try {
          const r = await chatStream(
            u.token,
            { model_id: u.modelId, content: `持续性能测试 ${index}` },
            60_000,
          )
          if (r.status !== 200 || r.errorEvent) {
            sse.errors += 1
            const code = r.errorEvent?.code ?? r.status
            if (sse.error_samples.length < 10)
              sse.error_samples.push(
                `${code}:${r.errorEvent?.message ?? r.error ?? ''}`.slice(0, 160),
              )
            if (r.status === 429 || code === 'RATE_LIMITED') await sleep(1000)
            continue
          }
          if (typeof r.ttftMs === 'number') sse.ttft.push(r.ttftMs)
          sse.total.push(r.totalMs)
          sse.deltas += r.chunkCount
        } catch (err) {
          sse.errors += 1
          if (sse.error_samples.length < 10)
            sse.error_samples.push(String(err.message ?? err).slice(0, 160))
        }
      }
    })

    const apiScheduler = (async () => {
      let tick = 0
      const intervalMs = 20
      let nextAt = performance.now()
      while (!stop && performance.now() < loadEndAt) {
        const u = users[tick % USER_COUNT]
        tick += 1
        apiLoad.requests += 1
        void api(u.token, 'GET', '/v1/resources?limit=20', undefined, {}, 20_000)
          .then((r) => {
            apiLoad.latency.push(r.ms)
            if (r.status !== 200) {
              apiLoad.errors += 1
              if (apiLoad.error_samples.length < 10)
                apiLoad.error_samples.push(`${r.status}:${r.text.slice(0, 100)}`)
            }
          })
          .catch((err) => {
            apiLoad.errors += 1
            if (apiLoad.error_samples.length < 10)
              apiLoad.error_samples.push(String(err.message ?? err).slice(0, 120))
          })
        nextAt += intervalMs
        const wait = nextAt - performance.now()
        if (wait > 0) await sleep(wait)
      }
    })()

    const toolWorkers = Array.from({ length: 10 }, async (_, index) => {
      const u = toolUsers[index]
      while (!stop && performance.now() < loadEndAt) {
        toolLoad.requests += 1
        try {
          const r = await api(
            u.token,
            'POST',
            `/v1/resources/${u.toolId}/tools/test`,
            {
              tool_name: 'echo',
              arguments: { text: `tool-${index}` },
            },
            {},
            10_000,
          )
          toolLoad.status_counts[r.status] = (toolLoad.status_counts[r.status] ?? 0) + 1
          if (r.status !== 200) {
            toolLoad.errors += 1
            if (toolLoad.error_samples.length < 10)
              toolLoad.error_samples.push(`${r.status}:${r.text.slice(0, 100)}`)
          } else {
            toolLoad.latency.push(r.ms)
          }
        } catch (err) {
          toolLoad.errors += 1
          if (toolLoad.error_samples.length < 10)
            toolLoad.error_samples.push(String(err.message ?? err).slice(0, 120))
        }
      }
    })

    const sandboxWorkers = Array.from({ length: 10 }, async (_, index) => {
      const u = sandboxUsers[index]
      while (!stop && performance.now() < loadEndAt) {
        sandboxLoad.requests += 1
        try {
          const r = await api(
            u.token,
            'POST',
            `/v1/resources/${u.sandboxId}/tools/test`,
            {
              tool_name: 'run_code',
              arguments: { language: 'python3.12', code: 'print("sandbox-perf")' },
            },
            {},
            70_000,
          )
          sandboxLoad.status_counts[r.status] = (sandboxLoad.status_counts[r.status] ?? 0) + 1
          if (r.status === 200) {
            sandboxLoad.successes += 1
            sandboxLoad.latency.push(r.ms)
          } else {
            sandboxLoad.errors += 1
            if (r.status === 429) sandboxLoad.busy += 1
            if (sandboxLoad.error_samples.length < 10)
              sandboxLoad.error_samples.push(`${r.status}:${r.text.slice(0, 120)}`)
          }
        } catch (err) {
          sandboxLoad.errors += 1
          if (sandboxLoad.error_samples.length < 10)
            sandboxLoad.error_samples.push(String(err.message ?? err).slice(0, 120))
        }
        await sleep(100)
      }
    })

    const parseWorkers = Array.from({ length: 5 }, async () => {
      while (!stop && performance.now() < loadEndAt) {
        parseLoad.batches += 1
        try {
          const started = performance.now()
          await Promise.all(Array.from({ length: 1 }, () => parseDocumentFile(parsePath, 'txt')))
          parseLoad.documents += 1
          parseLoad.latency.push(performance.now() - started)
        } catch {
          parseLoad.errors += 1
        }
        await sleep(2000)
      }
    })

    const progress = setInterval(() => {
      const elapsed = Math.round((performance.now() - loadStart) / 1000)
      console.log(
        JSON.stringify({
          progress_seconds: elapsed,
          sse: sse.requests,
          api: apiLoad.requests,
          tool: toolLoad.requests,
          sandbox: sandboxLoad.requests,
          parse: parseLoad.documents,
        }),
      )
    }, 30_000)
    await sleep(LOAD_SECONDS * 1000)
    stop = true
    clearInterval(progress)
    clearInterval(quotaTimer)
    await Promise.allSettled([
      ...sseWorkers,
      apiScheduler,
      ...toolWorkers,
      ...sandboxWorkers,
      ...parseWorkers,
    ])
    const loadElapsedSeconds = (performance.now() - loadStart) / 1000
    phase.elapsed_seconds = Math.round(loadElapsedSeconds * 100) / 100
    phase.tool_quota_resets = toolQuotaResets
    report.load = {
      phase,
      sse: {
        requests: sse.requests,
        errors: sse.errors,
        error_rate_pct: sse.requests ? Math.round((sse.errors / sse.requests) * 10000) / 100 : 0,
        error_samples: sse.error_samples,
        ttft_ms: stat(sse.ttft),
        total_ms: stat(sse.total),
        total_deltas: sse.deltas,
      },
      api: {
        requests: apiLoad.requests,
        errors: apiLoad.errors,
        error_rate_pct: apiLoad.requests
          ? Math.round((apiLoad.errors / apiLoad.requests) * 10000) / 100
          : 0,
        achieved_rps: Math.round((apiLoad.requests / loadElapsedSeconds) * 100) / 100,
        error_samples: apiLoad.error_samples,
        latency_ms: stat(apiLoad.latency),
      },
      tool: {
        requests: toolLoad.requests,
        errors: toolLoad.errors,
        error_rate_pct: toolLoad.requests
          ? Math.round((toolLoad.errors / toolLoad.requests) * 10000) / 100
          : 0,
        status_counts: toolLoad.status_counts,
        error_samples: toolLoad.error_samples,
        latency_ms: stat(toolLoad.latency),
      },
      sandbox: {
        requests: sandboxLoad.requests,
        successes: sandboxLoad.successes,
        busy_429: sandboxLoad.busy,
        errors: sandboxLoad.errors,
        status_counts: sandboxLoad.status_counts,
        error_samples: sandboxLoad.error_samples,
        success_latency_ms: stat(sandboxLoad.latency),
      },
      parsing: {
        batches: parseLoad.batches,
        documents: parseLoad.documents,
        errors: parseLoad.errors,
        document_bytes: parseText.length,
        latency_ms: stat(parseLoad.latency),
        note: '5 concurrent workers, real parser module; 2s spacing between batches',
      },
    }
    rmSync(tempDir, { recursive: true, force: true })

    // Evaluate latency and capacity targets and record deviations.
    const budgets = report.latency_budgets
    const checks = [
      ['crud_list_resources', 300],
      ['crud_detail_resource', 300],
      ['crud_patch_resource', 300],
      ['search_filter_list', 500],
      ['auth_refresh', 500],
      ['kb_search_test', 3000],
      ['usage_summary_30d', 800],
      ['mcp_test_and_tools_list', 10000],
      ['tool_confirm_deny', 300],
    ]
    const budgetRows = []
    for (const [name, target] of checks) {
      const s = budgets[name]
      const pass = s && s.p95 !== null && s.failures === 0 && s.p95 <= target
      budgetRows.push({
        metric: name,
        target_ms: target,
        p95_ms: s?.p95 ?? null,
        failures: s?.failures ?? null,
        pass,
      })
      if (!pass)
        report.deviations.push({
          metric: name,
          target_ms: target,
          observed_p95_ms: s?.p95 ?? null,
          failures: s?.failures ?? null,
          remediation:
            'profile under reference 4C8G API/DB split; verify endpoint plan and pool sizing',
        })
    }
    const platform = budgets.tool_platform_overhead_estimate
    const platformPass = platform && platform.p95 !== null && platform.p95 <= 150
    budgetRows.push({
      metric: 'tool_platform_overhead_estimate',
      target_ms: 150,
      p95_ms: platform?.p95 ?? null,
      failures: budgets.tool_debug_end_to_end_200ms_contract?.failures ?? null,
      pass: platformPass,
    })
    if (!platformPass)
      report.deviations.push({
        metric: 'tool_platform_overhead_estimate',
        target_ms: 150,
        observed_p95_ms: platform?.p95 ?? null,
        remediation: 'reduce auth/quota/audit DB round trips or run reference 4C8G environment',
      })
    const sseTtft = budgets.sse_ttft_ms
    const ttftPass = sseTtft && sseTtft.p95 !== null && sseTtft.failed === 0 && sseTtft.p95 <= 3000
    budgetRows.push({
      metric: 'sse_ttft_ms (mock 200ms upstream)',
      target_ms: 3000,
      p95_ms: sseTtft?.p95 ?? null,
      failures: sseTtft?.failed ?? null,
      pass: ttftPass,
    })
    if (!ttftPass)
      report.deviations.push({
        metric: 'sse_ttft_ms',
        target_ms: 3000,
        observed_p95_ms: sseTtft?.p95 ?? null,
      })
    const fwd = budgets.sse_chunk_forwarding_overhead_ms
    const fwdPass = fwd && fwd.p95 !== null && fwd.p95 <= 20
    budgetRows.push({
      metric: 'sse_chunk_forwarding_overhead_ms (client approximation)',
      target_ms: 20,
      p95_ms: fwd?.p95 ?? null,
      pass: fwdPass,
    })
    if (!fwdPass)
      report.deviations.push({
        metric: 'sse_chunk_forwarding_overhead_ms',
        target_ms: 20,
        observed_p95_ms: fwd?.p95 ?? null,
        remediation:
          'measure server-side sink timing in reference environment; current client-interval approximation includes scheduling noise',
      })
    const sandbox = budgets.sandbox_minimal_run_e2e
    const sandboxPass =
      sandbox && sandbox.p95 !== null && sandbox.failures === 0 && sandbox.p95 <= 5000
    budgetRows.push({
      metric: 'sandbox_minimal_run_e2e (cold-start proxy)',
      target_ms: 5000,
      p95_ms: sandbox?.p95 ?? null,
      failures: sandbox?.failures ?? null,
      pass: sandboxPass,
    })
    if (!sandboxPass)
      report.deviations.push({
        metric: 'sandbox_minimal_run_e2e',
        target_ms: 5000,
        observed_p95_ms: sandbox?.p95 ?? null,
      })
    report.latency_budget_results = budgetRows

    if (report.load.sse.error_rate_pct > 1)
      report.deviations.push({
        metric: 'sse_load_error_rate',
        target_pct: 1,
        observed_pct: report.load.sse.error_rate_pct,
        remediation: 'scale API replicas / DB pool; rerun on reference 4C8G environment',
      })
    if (report.load.api.error_rate_pct > 1)
      report.deviations.push({
        metric: 'api_50rps_error_rate',
        target_pct: 1,
        observed_pct: report.load.api.error_rate_pct,
        remediation: 'scale API replicas / DB pool; inspect error samples',
      })
    if (report.load.sandbox.busy_429 > 0)
      report.deviations.push({
        metric: 'sandbox_10_concurrency',
        target: '10 并发全部可服务',
        observed: `success=${report.load.sandbox.successes}, 429_SANDBOX_BUSY=${report.load.sandbox.busy_429}`,
        remediation:
          'deploy tool-runner node pool / raise per-node concurrency beyond ECS test node MAX_CONCURRENCY=1 (P2-22-01)',
      })
    report.conclusion = {
      overall_pass: report.deviations.length === 0,
      note: 'No failure is rounded to pass; this is a baseline on the current single 2 vCPU / 4 GiB VM with ECS MAX_CONCURRENCY=1, not a reference 4C8G capacity sign-off.',
    }
    report.run_finished_at = new Date().toISOString()
    writeFileSync(OUTPUT, `${JSON.stringify(report, null, 2)}\n`)
    console.log(`wrote ${OUTPUT} deviations=${report.deviations.length}`)
  } finally {
    try {
      clearInterval(globalThis.__perfTimer)
      if (createdUserIds.length)
        await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds])
      for (const u of users) {
        await redis.del(`chat:rl:${u.userId}`, `tool:quota:user:${u.userId}`).catch(() => undefined)
      }
      report.cleanup = { users_deleted: createdUserIds.length }
    } catch (err) {
      report.cleanup = { error: String(err.message ?? err) }
    }
    try {
      writeFileSync(OUTPUT, `${JSON.stringify(report, null, 2)}\n`)
    } catch {}
    await pool.end().catch(() => undefined)
    await redis.quit().catch(() => undefined)
  }
}
main()
  .catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
  .finally(() => setTimeout(() => process.exit(process.exitCode ?? 0), 100).unref())
