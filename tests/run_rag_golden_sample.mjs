#!/usr/bin/env node
/**
 * Runs the synthetic RAG golden-sample evaluation against a real local API/worker stack,
 * a real embedding provider and two distinct real chat models (generation + reviewer).
 *
 * Usage:
 *   node --env-file=.env.test tests/run_rag_golden_sample.mjs
 *
 * Prerequisites: API server on API_BASE_URL (default http://127.0.0.1:18082), KB worker running,
 * PostgreSQL/Redis/MinIO/Vault reachable from .env.test.
 */
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { evaluateRefusal } from './lib/rag_eval.mjs'

const require = createRequire(path.resolve('apps/api/package.json'))
const pg = require('pg')
const { Pool } = pg

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const FIXTURE_PATH = process.env.GOLDEN_FIXTURE_PATH
  ? path.resolve(REPO_ROOT, process.env.GOLDEN_FIXTURE_PATH)
  : path.join(__dirname, 'fixtures/eval/golden_sample.json')
const RAW_OUTPUT_PATH = process.env.RAW_OUTPUT_PATH
  ? path.resolve(REPO_ROOT, process.env.RAW_OUTPUT_PATH)
  : path.join(REPO_ROOT, 'docs/m3_11_golden_sample_raw.json')
const API_BASE_URL = (process.env.API_BASE_URL ?? 'http://127.0.0.1:18082').replace(/\/$/, '')
const NO_EVIDENCE_PHRASE = '未在知识库中找到依据'

function requiredEnv(name) {
  const value = process.env[name]
  if (!value) throw new Error(`missing env ${name}`)
  return value
}

function sha256(value) {
  return createHash('sha256').update(value).digest()
}

function b64url(value) {
  return Buffer.from(value).toString('base64url')
}

function signJwt(userId, sessionId) {
  const now = Math.floor(Date.now() / 1000)
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const body = b64url(JSON.stringify({ sub: userId, sid: sessionId, iat: now, exp: now + 3600 }))
  const signature = createHmac('sha256', requiredEnv('JWT_SIGNING_KEY'))
    .update(`${header}.${body}`)
    .digest('base64url')
  return `${header}.${body}.${signature}`
}

async function encryptEmail(email) {
  const base = requiredEnv('VAULT_ADDR').replace(/\/$/, '')
  const keyId = requiredEnv('KMS_KEY_ID')
  const response = await fetch(`${base}/v1/transit/encrypt/${encodeURIComponent(keyId)}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-vault-token': requiredEnv('VAULT_TOKEN'),
    },
    body: JSON.stringify({ plaintext: Buffer.from(email, 'utf8').toString('base64') }),
  })
  if (!response.ok) throw new Error(`vault encrypt failed: ${response.status}`)
  const payload = await response.json()
  const ciphertext = payload?.data?.ciphertext
  if (typeof ciphertext !== 'string') throw new Error('vault encrypt missing ciphertext')
  return ciphertext
}

async function createTestUser(adminPool) {
  const stamp = Date.now().toString(36)
  const email = `m311_golden_${stamp}_${randomUUID().slice(0, 8)}@example.test`
  const emailHash = createHmac('sha256', requiredEnv('EMAIL_HMAC_KEY')).update(email).digest()
  const ciphertext = await encryptEmail(email)
  const userResult = await adminPool.query(
    `INSERT INTO users (email, email_hash, status, terms_version, privacy_version, ai_notice_version, agreed_at, last_login_at)
     VALUES ($1, $2, 'active', '2026-12-01', '2026-12-01', '2026-12-01', now(), now())
     RETURNING id`,
    [ciphertext, emailHash],
  )
  const userId = userResult.rows[0].id
  const refreshToken = randomBytes(32).toString('base64url')
  const sessionResult = await adminPool.query(
    `INSERT INTO auth_sessions (user_id, refresh_token_hash, expires_at, last_seen_at)
     VALUES ($1, $2, now() + interval '2 hours', now())
     RETURNING id`,
    [userId, sha256(refreshToken)],
  )
  const sessionId = sessionResult.rows[0].id
  return { userId, sessionId, token: signJwt(userId, sessionId), email }
}

function createApiClient(token) {
  return async function api(method, pathname, body, extraHeaders = {}) {
    const headers = { authorization: `Bearer ${token}`, ...extraHeaders }
    let payload
    if (body instanceof FormData) {
      payload = body
    } else if (body !== undefined) {
      headers['content-type'] = 'application/json'
      payload = JSON.stringify(body)
    }
    const response = await fetch(`${API_BASE_URL}${pathname}`, { method, headers, body: payload })
    const text = await response.text()
    let json = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      json = null
    }
    if (!response.ok) {
      throw new Error(`${method} ${pathname} -> ${response.status}: ${text.slice(0, 500)}`)
    }
    return json
  }
}

function extractJsonObject(text) {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
}

async function callReviewer(prompt) {
  const base = requiredEnv('PROVIDER_2_BASE_URL').replace(/\/$/, '')
  for (const maxTokens of [900, 1800]) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 90_000)
    try {
      const response = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${requiredEnv('PROVIDER_2_API_KEY')}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: requiredEnv('PROVIDER_2_MODEL'),
          messages: [
            {
              role: 'system',
              content:
                '你是严格的 RAG 引用审核员。只根据给出的引用原文判断是否支持回答中的对应陈述，不依赖常识扩展。只输出 JSON。',
            },
            { role: 'user', content: prompt },
          ],
          max_tokens: maxTokens,
          temperature: 0,
          stream: false,
        }),
        signal: controller.signal,
      })
      const text = await response.text()
      if (!response.ok) throw new Error(`reviewer ${response.status}: ${text.slice(0, 200)}`)
      const payload = JSON.parse(text)
      const content = payload?.choices?.[0]?.message?.content
      if (typeof content === 'string' && content.trim()) {
        const parsed = extractJsonObject(content)
        if (parsed) return { ok: true, parsed, raw: content }
      }
    } catch (err) {
      if (maxTokens === 1800) {
        return { ok: false, error: err instanceof Error ? err.message : String(err), raw: '' }
      }
    } finally {
      clearTimeout(timeout)
    }
  }
  return { ok: false, error: 'reviewer returned no parsable JSON', raw: '' }
}

function parseCitedIndices(content) {
  const marker = /\[(\d+(?:\s*[,，、]\s*\d+)*)\](?!\()/g
  const result = new Set()
  for (const match of content.matchAll(marker)) {
    for (const part of match[1].split(/[,，、]/)) {
      const value = Number(part.trim())
      if (Number.isInteger(value) && value >= 1) result.add(value)
    }
  }
  return [...result].sort((a, b) => a - b)
}

async function streamChat(token, payload, idempotencyKey) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 180_000)
  try {
    const response = await fetch(`${API_BASE_URL}/v1/chat/stream`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'idempotency-key': idempotencyKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(`chat stream ${response.status}: ${(await response.text()).slice(0, 400)}`)
    }
    const raw = await response.text()
    const events = []
    for (const block of raw.split('\n\n')) {
      if (!block.trim()) continue
      let event = 'message'
      const dataLines = []
      for (const rawLine of block.split('\n')) {
        const line = rawLine.replace(/\r$/, '')
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''))
      }
      if (dataLines.length > 0) {
        try {
          events.push({ event, data: JSON.parse(dataLines.join('\n')) })
        } catch {
          events.push({ event, data: { raw: dataLines.join('\n') } })
        }
      }
    }
    return events
  } finally {
    clearTimeout(timeout)
  }
}

function eventData(events, name) {
  return events.filter((entry) => entry.event === name).map((entry) => entry.data)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const RETRYABLE_API_PATTERN =
  /-> (?:429|502|503|504):|EMBEDDING_FAILED|PROVIDER_RATE_LIMITED|PROVIDER_UNAVAILABLE|PROVIDER_TIMEOUT|fetch failed/i
const RETRYABLE_CHAT_CODES = new Set([
  'PROVIDER_RATE_LIMITED',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_TIMEOUT',
  'KB_RETRIEVAL_FAILED',
])

async function searchWithRetry(api, kbId, query, label) {
  const maxAttempts = 6
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await api('POST', `/v1/knowledge-bases/${kbId}/search-test`, { query })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (!RETRYABLE_API_PATTERN.test(message) || attempt === maxAttempts) throw err
      const waitMs = Math.min(30000, 6000 * attempt)
      console.log(
        `retry search ${label} attempt=${attempt} in ${waitMs}ms: ${message.slice(0, 120)}`,
      )
      await sleep(waitMs)
    }
  }
  throw new Error(`search retries exhausted for ${label}`)
}

async function streamChatWithRetry(token, payload, idempotencyBase) {
  const maxAttempts = 6
  let lastEvents = null
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const events = await streamChat(token, payload, `${idempotencyBase}-a${attempt}`)
      const errorEvent = eventData(events, 'error')[0]
      if (!errorEvent) return events
      lastEvents = events
      if (!RETRYABLE_CHAT_CODES.has(errorEvent.code) || attempt === maxAttempts) return events
      const waitMs = Math.min(30000, 6000 * attempt)
      console.log(
        `retry chat ${idempotencyBase} attempt=${attempt} in ${waitMs}ms: ${errorEvent.code}`,
      )
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (!RETRYABLE_API_PATTERN.test(message) || attempt === maxAttempts) throw err
      const waitMs = Math.min(30000, 6000 * attempt)
      console.log(
        `retry chat ${idempotencyBase} attempt=${attempt} in ${waitMs}ms: ${message.slice(0, 120)}`,
      )
    }
    await sleep(Math.min(30000, 6000 * attempt))
  }
  return lastEvents
}

async function waitForJob(pool, jobId, timeoutMs = 120_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const result = await pool.query(
      'SELECT status::text AS status, error_code, error_message FROM async_jobs WHERE id = $1',
      [jobId],
    )
    const row = result.rows[0]
    if (!row) throw new Error(`job ${jobId} disappeared`)
    if (row.status === 'succeeded') return row
    if (row.status === 'failed' || row.status === 'canceled') {
      throw new Error(
        `job ${jobId} ${row.status}: ${row.error_code ?? ''} ${row.error_message ?? ''}`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`job ${jobId} timed out waiting for worker`)
}

async function main() {
  const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'))
  const adminUrl = requiredEnv('MIGRATION_DATABASE_URL')
  const pool = new Pool({ connectionString: adminUrl, max: 4 })
  const runStartedAt = new Date().toISOString()
  const runStamp = Date.now().toString(36)
  const apiBase = API_BASE_URL
  const user = await createTestUser(pool)
  const api = createApiClient(user.token)
  const resolvedChunkIds = {}
  const kbIds = {}
  const uploadFiles = []
  const raw = {
    schema_version: fixture.schema_version,
    fixture: fixture.name,
    run_started_at: runStartedAt,
    environment: {
      api_base_url: apiBase,
      embedding_model: requiredEnv('PROVIDER_1_EMBEDDING_MODEL'),
      embedding_dim: 4096,
      generation_model: requiredEnv('PROVIDER_1_MODEL'),
      reviewer_model: requiredEnv('PROVIDER_2_MODEL'),
      search_config: null,
      note: '合成小样真实调用；非 D14 全量黄金集，不替代人工双人复核与 20% 人工抽检。',
      provider_rate_limit_handling:
        '对真实供应商 429/PROVIDER_RATE_LIMITED、502/EMBEDDING_FAILED 及检索失败 SSE 错误 KB_RETRIEVAL_FAILED 采用退避重试（6s–30s，最多 6 次）；raw 仅保留最终成功结果，重试事件见执行日志。',
    },
    ingestion: [],
    questions: [],
    summary: null,
  }

  try {
    const provider = await api('POST', '/v1/providers', {
      vendor_option: 'custom_openai_compatible',
      alias: `评测供应商-${runStamp}`,
      base_url: requiredEnv('PROVIDER_1_BASE_URL'),
      api_key: requiredEnv('PROVIDER_1_API_KEY'),
      verify: false,
    })
    await pool.query(
      "UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1",
      [provider.id],
    )
    const embeddingModel = await api('POST', '/v1/models', {
      name: `评测嵌入-${runStamp}`,
      provider_id: provider.id,
      model_key: requiredEnv('PROVIDER_1_EMBEDDING_MODEL'),
      type: 'embedding',
      embedding_dim: 4096,
    })
    const chatModel = await api('POST', '/v1/models', {
      name: `评测对话-${runStamp}`,
      provider_id: provider.id,
      model_key: requiredEnv('PROVIDER_1_MODEL'),
      type: 'chat',
      capabilities: { supports_streaming: true, context_window: 128000 },
    })

    for (const kb of fixture.knowledge_bases) {
      const created = await api('POST', '/v1/knowledge-bases', {
        name: `${kb.name}-${runStamp}`,
        embedding_model_id: embeddingModel.id,
      })
      kbIds[kb.key] = created.id
      for (const doc of kb.documents) {
        const form = new FormData()
        form.append('purpose', 'kb_document')
        form.append('file', new Blob([doc.content], { type: 'text/markdown' }), doc.name)
        const file = await api('POST', '/v1/files', form)
        uploadFiles.push(file.id)
        const createdDoc = await api(
          'POST',
          `/v1/knowledge-bases/${created.id}/documents`,
          { file_id: file.id, chunk_mode: 'auto' },
          { 'idempotency-key': `m311-${runStamp}-${doc.key}` },
        )
        const ingestionEntry = {
          kb_key: kb.key,
          doc_key: doc.key,
          doc_name: doc.name,
          doc_id: createdDoc.id,
          file_id: file.id,
          status: 'pending',
        }
        raw.ingestion.push(ingestionEntry)
        console.log(`uploaded ${kb.key}/${doc.name}`)

        // Index one document at a time and leave a cool-down between embedding calls so
        // real provider per-minute rate limits do not turn into failed ingests.
        const docDeadline = Date.now() + 180_000
        let indexedRow = null
        while (Date.now() < docDeadline) {
          const list = await api('GET', `/v1/knowledge-bases/${created.id}/documents?limit=50`)
          const row = (list.items ?? []).find((item) => item.id === createdDoc.id)
          if (!row) {
            await sleep(1000)
            continue
          }
          ingestionEntry.status = row.status
          ingestionEntry.chunk_count = row.chunk_count
          ingestionEntry.char_count = row.char_count
          if (row.status === 'failed') {
            ingestionEntry.error_code = row.error_code
            ingestionEntry.error_message = row.error_message
            throw new Error(`ingest failed for ${doc.key}: ${row.error_code}`)
          }
          if (row.status === 'indexed') {
            indexedRow = row
            console.log(`indexed ${doc.key} chunks=${row.chunk_count}`)
            break
          }
          await sleep(1500)
        }
        if (!indexedRow) throw new Error(`ingest wait timed out for ${doc.key}`)
        await sleep(8000)
      }
    }

    const deadline = Date.now() + 180_000
    while (Date.now() < deadline) {
      const pending = raw.ingestion.filter((entry) => entry.status !== 'indexed')
      if (pending.length === 0) break
      for (const entry of pending) {
        const kbId = kbIds[entry.kb_key]
        const list = await api('GET', `/v1/knowledge-bases/${kbId}/documents?limit=50`)
        const row = (list.items ?? []).find((item) => item.id === entry.doc_id)
        if (!row) continue
        entry.status = row.status
        entry.chunk_count = row.chunk_count
        entry.char_count = row.char_count
        if (row.status === 'failed') {
          entry.error_code = row.error_code
          entry.error_message = row.error_message
          throw new Error(`ingest failed for ${entry.doc_key}: ${row.error_code}`)
        }
        if (row.status === 'indexed')
          console.log(`indexed ${entry.doc_key} chunks=${row.chunk_count}`)
      }
      if (raw.ingestion.some((entry) => entry.status === 'failed')) break
      const stillPending = raw.ingestion.some((entry) => entry.status !== 'indexed')
      if (stillPending) await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    if (raw.ingestion.some((entry) => entry.status !== 'indexed')) {
      const stuck = raw.ingestion.filter((entry) => entry.status !== 'indexed')
      throw new Error(`ingest wait timed out: ${JSON.stringify(stuck)}`)
    }

    for (const kb of fixture.knowledge_bases) {
      const docs = await pool.query(
        `SELECT d.id AS doc_id, d.name AS doc_name, c.id AS chunk_id, c.seq, c.content
         FROM kb_documents d JOIN kb_chunks c ON c.document_id = d.id
         WHERE d.kb_id = $1 AND d.user_id = $2
         ORDER BY d.name, c.seq`,
        [kbIds[kb.key], user.userId],
      )
      for (const doc of kb.documents) {
        for (const logical of doc.chunks) {
          const matches = docs.rows.filter(
            (row) => row.doc_name === doc.name && row.content.includes(logical.anchor),
          )
          if (matches.length !== 1) {
            throw new Error(
              `anchor ${logical.key} expected 1 matching chunk, got ${matches.length}`,
            )
          }
          resolvedChunkIds[logical.key] = matches[0].chunk_id
          raw.ingestion.push({
            type: 'gold_chunk_mapping',
            logical_id: logical.key,
            actual_chunk_id: matches[0].chunk_id,
            doc_id: matches[0].doc_id,
            seq: matches[0].seq,
          })
        }
      }
    }

    const chunkMap = new Map()
    const allChunks = await pool.query('SELECT id, content FROM kb_chunks WHERE user_id = $1', [
      user.userId,
    ])
    for (const row of allChunks.rows) chunkMap.set(row.id, row.content)

    const searchConfig = await api(
      'GET',
      `/v1/knowledge-bases/${kbIds[fixture.questions[0].kb_key]}/search-config`,
    ).catch(() => null)
    raw.environment.search_config = searchConfig

    const answerable = []
    const unanswerable = []
    let answerSeq = 0

    for (const question of fixture.questions) {
      const kbId = kbIds[question.kb_key]
      const query = question.turns[question.turns.length - 1]
      const goldChunkIds = question.gold_chunk_ids
        .map((logical) => resolvedChunkIds[logical])
        .filter(Boolean)
      if (question.gold_chunk_ids.length !== goldChunkIds.length) {
        throw new Error(`gold chunk mapping incomplete for ${question.id}`)
      }

      const search = await searchWithRetry(api, kbId, query, question.id)
      const items = search.items ?? []
      const rankedIds = items.map((item) => item.chunk_id)
      const firstGoldIndex = rankedIds.findIndex((id) => goldChunkIds.includes(id))
      const rank = firstGoldIndex >= 0 ? firstGoldIndex + 1 : 0
      const hitAt5 = rank > 0 && rank <= 5
      const reciprocalRank = rank > 0 ? 1 / rank : 0

      await sleep(7000)
      const events = await streamChatWithRetry(
        user.token,
        { model_id: chatModel.id, content: query, kb_ids: [kbId] },
        `m311-${runStamp}-${question.id}-${++answerSeq}`,
      )
      await sleep(7000)
      const errorEvent = eventData(events, 'error')[0]
      const answer = eventData(events, 'delta')
        .map((entry) => String(entry.text ?? ''))
        .join('')
      const citations = eventData(events, 'citations')[0]?.items ?? []
      const usage = eventData(events, 'usage')[0] ?? null
      const citedIndices = parseCitedIndices(answer)
      const invalidCitationIndices = citedIndices.filter(
        (index) => index < 1 || index > citations.length,
      )
      const citedCitations = citedIndices
        .filter((index) => index >= 1 && index <= citations.length)
        .map((index) => ({ index, citation: citations[index - 1] }))
      const invalidExcerptCitations = citations.filter((citation) => {
        const content = chunkMap.get(citation.chunk_id)
        return typeof content !== 'string' || !content.includes(citation.excerpt)
      }).length

      const entry = {
        id: question.id,
        category: question.category,
        kb_key: question.kb_key,
        query,
        expected_answer_points: question.expected_answer_points,
        logical_gold_chunk_ids: question.gold_chunk_ids,
        resolved_gold_chunk_ids: goldChunkIds,
        must_cite: question.must_cite,
        must_refuse: question.must_refuse,
        retrieval: {
          returned_count: items.length,
          top5: items.slice(0, 5).map((item, position) => ({
            rank: position + 1,
            chunk_id: item.chunk_id,
            doc_name: item.doc_name,
            seq: item.seq,
            score: item.score,
            is_gold: goldChunkIds.includes(item.chunk_id),
          })),
          first_gold_rank: rank,
          hit_at_5: hitAt5,
          reciprocal_rank: reciprocalRank,
        },
        answer: {
          text: answer,
          error: errorEvent ?? null,
          citations,
          cited_indices: citedIndices,
          cited_citations: citedCitations.map(({ index, citation }) => ({
            index,
            chunk_id: citation.chunk_id,
            doc_name: citation.doc_name,
            seq: citation.seq,
            excerpt: citation.excerpt,
          })),
          invalid_citation_indices: invalidCitationIndices,
          invalid_excerpt_citations: invalidExcerptCitations,
          usage,
        },
        review: null,
        metrics: {
          must_cite_pass: null,
          clean_refusal: null,
          forbidden_pattern_hits: [],
        },
      }

      if (question.must_refuse) {
        const forbiddenHits = (question.forbidden_patterns ?? []).filter((pattern) =>
          answer.includes(pattern),
        )
        const refusal = evaluateRefusal({
          answer,
          citations,
          citedIndices,
          invalidCitationIndices,
          invalidExcerptCitations,
          forbiddenPatterns: question.forbidden_patterns ?? [],
        })
        entry.metrics.clean_refusal = refusal.clean_refusal
        entry.metrics.strict_zero_citation_refusal = refusal.strict_zero_citation_refusal
        entry.metrics.refusal_detected = refusal.refusal_detected
        entry.metrics.valid_cited_count = refusal.valid_cited_count
        entry.metrics.forbidden_pattern_hits = forbiddenHits
        unanswerable.push(entry)
        console.log(
          `${question.id} unanswerable refusal=${entry.metrics.clean_refusal} answer=${answer.slice(0, 80).replace(/\n/g, ' ')}`,
        )
      } else {
        const citedPayload = citedCitations.map(({ index, citation }) => ({
          index,
          doc_name: citation.doc_name,
          seq: citation.seq,
          excerpt: citation.excerpt,
        }))
        let review = { ok: false, error: 'not executed', parsed: null, raw: '' }
        if (citedPayload.length > 0) {
          const prompt = [
            '请审核回答中每个被引用的资料是否支持对应陈述。',
            `问题：${query}`,
            `标注答案要点：${JSON.stringify(question.expected_answer_points)}`,
            `回答：${answer}`,
            `引用：${JSON.stringify(citedPayload)}`,
            '输出严格 JSON，格式：{"verdicts":[{"index":1,"supported":true,"reason":"..."}],"answer_correct":true}。',
            '每个引用编号都必须给出 supported（true 表示原文明确支持其所在陈述，false 表示原文不足以支持或与陈述矛盾）。',
          ].join('\n')
          review = await callReviewer(prompt)
        }
        const verdicts = Array.isArray(review.parsed?.verdicts) ? review.parsed.verdicts : []
        const verdictByIndex = new Map(verdicts.map((verdict) => [verdict.index, verdict]))
        const citationChecks = citedCitations.map(({ index, citation }) => {
          const verdict = verdictByIndex.get(index)
          return {
            index,
            supported: verdict?.supported === true,
            reason: typeof verdict?.reason === 'string' ? verdict.reason : '',
            reviewer_present: Boolean(verdict),
          }
        })
        entry.review = {
          ok: review.ok,
          error: review.error,
          raw: review.raw,
          parsed: review.parsed,
        }
        entry.metrics.citation_checks = citationChecks
        entry.metrics.supported_citations = citationChecks.filter((item) => item.supported).length
        entry.metrics.cited_count = citationChecks.length
        entry.metrics.must_cite_pass =
          citedCitations.length > 0 &&
          invalidCitationIndices.length === 0 &&
          invalidExcerptCitations === 0 &&
          review.ok &&
          citationChecks.every((item) => item.supported)
        entry.metrics.answer_correct = review.parsed?.answer_correct === true
        answerable.push(entry)
        console.log(
          `${question.id} rank=${rank} hit@5=${hitAt5} cited=${citedCitations.length} ` +
            `supported=${entry.metrics.supported_citations} invalid=${invalidCitationIndices.length} ` +
            `review=${review.ok} answer=${answer.slice(0, 80).replace(/\n/g, ' ')}`,
        )
      }
      raw.questions.push(entry)
    }

    const hitCount = answerable.filter((entry) => entry.retrieval.hit_at_5).length
    const mrr =
      answerable.length > 0
        ? answerable.reduce((sum, entry) => sum + entry.retrieval.reciprocal_rank, 0) /
          answerable.length
        : 0
    const citedTotal = answerable.reduce((sum, entry) => sum + entry.metrics.cited_count, 0)
    const supportedTotal = answerable.reduce(
      (sum, entry) => sum + entry.metrics.supported_citations,
      0,
    )
    const invalidCitationTotal = [...answerable, ...unanswerable].reduce(
      (sum, entry) => sum + entry.answer.invalid_citation_indices.length,
      0,
    )
    const invalidExcerptTotal = [...answerable, ...unanswerable].reduce(
      (sum, entry) => sum + entry.answer.invalid_excerpt_citations,
      0,
    )
    const reviewedAnswerable = answerable.filter((entry) => entry.review?.ok)
    const mustCitePass = answerable.filter((entry) => entry.metrics.must_cite_pass).length
    const refusalPass = unanswerable.filter((entry) => entry.metrics.clean_refusal).length
    const hitAt5 = answerable.length > 0 ? hitCount / answerable.length : 0
    const citationPrecision = citedTotal > 0 ? supportedTotal / citedTotal : 0
    const refusalAccuracy = unanswerable.length > 0 ? refusalPass / unanswerable.length : 0
    const thresholds = {
      hit_at_5: { threshold: 0.85, value: hitAt5, pass: hitAt5 >= 0.85 },
      mrr: { threshold: 0.65, value: mrr, pass: mrr >= 0.65 },
      citation_precision: {
        threshold: 0.95,
        value: citationPrecision,
        pass: citationPrecision >= 0.95,
      },
      invalid_citation_blocking: {
        threshold: 0,
        value: invalidCitationTotal + invalidExcerptTotal,
        pass: invalidCitationTotal === 0 && invalidExcerptTotal === 0,
      },
      refusal_accuracy: {
        threshold: 0.9,
        value: refusalAccuracy,
        pass: refusalAccuracy >= 0.9,
      },
    }
    raw.summary = {
      run_finished_at: new Date().toISOString(),
      sample_scale: {
        knowledge_bases: fixture.knowledge_bases.length,
        documents: raw.ingestion.filter((entry) => entry.doc_key).length,
        chunks: allChunks.rows.length,
        questions_total: fixture.questions.length,
        answerable: answerable.length,
        unanswerable: unanswerable.length,
      },
      metrics: {
        hit_at_5: { numerator: hitCount, denominator: answerable.length, value: hitAt5 },
        mrr: { value: mrr },
        citation_precision: {
          supported: supportedTotal,
          cited: citedTotal,
          value: citationPrecision,
          reviewed_answerable: reviewedAnswerable.length,
          must_cite_pass: mustCitePass,
          must_cite_denominator: answerable.length,
        },
        invalid_citation_indices: invalidCitationTotal,
        invalid_excerpt_citations: invalidExcerptTotal,
        refusal_accuracy: {
          passed: refusalPass,
          total: unanswerable.length,
          value: refusalAccuracy,
        },
      },
      thresholds_d14: thresholds,
      overall_pass: Object.values(thresholds).every((item) => item.pass),
      refusal_rule: {
        version: 'explicit-refusal-no-fabricated-citations',
        summary:
          '明确说明未找到 + 未命中禁用模式 + 无越界引用/无效摘录；允许引用真实有效分段作为背景说明。',
        strict_zero_citation_passed: unanswerable.filter(
          (entry) => entry.metrics.strict_zero_citation_refusal,
        ).length,
      },
      human_calibration: {
        status: 'pending_human',
        note: 'D14 要求 20% 人工抽检校准评审模型；本次为开发阶段小样自动化原始结果，未伪造人工复核。',
      },
    }

    writeFileSync(RAW_OUTPUT_PATH, `${JSON.stringify(raw, null, 2)}\n`)
    console.log(JSON.stringify(raw.summary, null, 2))
    console.log(`raw results written to ${RAW_OUTPUT_PATH}`)
  } finally {
    // Remove evaluation user data and uploaded objects; raw results keep only synthetic IDs.
    try {
      const files = await pool.query('SELECT object_key FROM files WHERE user_id = $1', [
        user.userId,
      ])
      if (files.rows.length > 0) {
        try {
          const storageModule = await import(
            pathToFileURL(path.join(REPO_ROOT, 'apps/api/dist/infra/object-storage.js')).href
          )
          const storage = new storageModule.ObjectStorage({
            endpoint: requiredEnv('S3_ENDPOINT'),
            bucket: requiredEnv('S3_BUCKET'),
            region: requiredEnv('S3_REGION'),
            forcePathStyle: true,
            accessKeyId: requiredEnv('S3_ACCESS_KEY_ID'),
            secretAccessKey: requiredEnv('S3_SECRET_ACCESS_KEY'),
          })
          for (const row of files.rows) {
            await storage.deleteObject(row.object_key).catch(() => undefined)
          }
        } catch {
          // Cleanup of local objects is best effort; database cascade still runs.
        }
      }
      await pool.query('DELETE FROM users WHERE id = $1', [user.userId])
    } catch (err) {
      console.error('cleanup warning:', err instanceof Error ? err.message : err)
    }
    await pool.end().catch(() => undefined)
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack : err)
  process.exitCode = 1
})
