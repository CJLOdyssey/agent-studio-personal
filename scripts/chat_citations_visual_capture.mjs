import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import { buildSearchTsv, estimateTokens } from '../packages/platform/dist/index.js'

// Captures chat citation states against the real API/PostgreSQL stack while a local
// OpenAI-compatible contract server supplies deterministic chat completions. Chunk rows are
// seeded with real search_tsv values so retrieval, citation persistence and detail reads are real.
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.M3_09_VISUAL_OUT ?? '/tmp/agentstudio_visual/m3_09'
const WEB = process.env.M3_09_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.M3_09_API_URL ?? 'http://127.0.0.1:18082'
const PROTOTYPE =
  process.env.M3_09_PROTOTYPE ??
  new URL('../docs/prototype/prototype_baseline.html', import.meta.url).pathname
const requireWeb = createRequire(ROOT + '/apps/web/package.json')
const { chromium } = requireWeb('@playwright/test')
const apiRequire = createRequire(ROOT + '/apps/api/package.json')
const { Pool } = apiRequire('pg')
const { Redis } = apiRequire('ioredis')

const env = {}
for (const line of readFileSync(ROOT + '/.env.test', 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
  if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '')
}
const PROTO_OUT =
  process.env.PROTOTYPE_SCREENS_OUT ?? `${ROOT}/tmp/prototype_screens/chat_citations`
mkdirSync(PROTO_OUT, { recursive: true })
mkdirSync(OUT, { recursive: true })

const stamp = Date.now().toString(36)
const results = {
  started_at: new Date().toISOString(),
  stamp,
  screenshots: [],
  checks: {},
  console_errors: [],
  page_errors: [],
  http_failures: [],
}
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
const adminPool = new Pool({ connectionString: env.MIGRATION_DATABASE_URL, max: 4 })
let auth = null
let browser

async function apiCall(path, options = {}, token = auth?.accessToken) {
  const method =
    options.method ?? (options.body && !(options.body instanceof FormData) ? 'POST' : 'GET')
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    'X-Request-Id': randomUUID(),
    ...(options.body && !(options.body instanceof FormData)
      ? { 'Content-Type': 'application/json' }
      : {}),
    ...(method !== 'GET' && method !== 'HEAD' ? { 'Idempotency-Key': randomUUID() } : {}),
    ...(options.headers || {}),
  }
  const res = await fetch(API + path, {
    ...options,
    method,
    headers,
    signal: AbortSignal.timeout(60000),
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }
  return { status: res.status, json, text, headers: res.headers }
}

function cookiesFrom(res, email) {
  const getSetCookie = res.headers.getSetCookie?.bind(res.headers)
  const raw = getSetCookie ? getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean)
  const cookies = []
  for (const entry of raw) {
    const [nameValue] = String(entry).split(';')
    const eq = nameValue.indexOf('=')
    if (eq <= 0) continue
    cookies.push({
      name: nameValue.slice(0, eq),
      value: decodeURIComponent(nameValue.slice(eq + 1)),
      path: '/',
      domain: '127.0.0.1',
    })
  }
  return { email, accessToken: res.json?.access_token, user: res.json?.user, cookies }
}

async function loginFresh(email) {
  const ip = `198.51.100.${Math.floor(Math.random() * 60) + 20}`
  const sent = await fetch(API + '/v1/auth/email/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': randomUUID(),
      'X-Forwarded-For': ip,
    },
    body: JSON.stringify({ email }),
  })
  if (sent.status !== 200) throw new Error(`send failed ${sent.status}`)
  const emailHashHex = createHmac('sha256', env.EMAIL_HMAC_KEY).update(email).digest('hex')
  const raw = await redis.get(`auth:code:${emailHashHex}`)
  if (!raw) throw new Error('login code missing')
  const record = JSON.parse(raw)
  let code = null
  for (let i = 0; i < 1_000_000; i += 1) {
    const candidate = String(i).padStart(6, '0')
    const digest = createHmac('sha256', env.EMAIL_HMAC_KEY)
      .update(`email_code:login:${emailHashHex}:${candidate}`)
      .digest('hex')
    if (digest === record.hash) {
      code = candidate
      break
    }
  }
  if (!code) throw new Error('login code not found')
  const verify = await fetch(API + '/v1/auth/email/verify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': randomUUID(),
      'X-Forwarded-For': ip,
    },
    body: JSON.stringify({
      email,
      code,
      agree_terms: true,
      terms_version: '2026-12-01',
      privacy_version: '2026-12-01',
      ai_notice_version: '2026-12-01',
    }),
  })
  if (verify.status !== 200) throw new Error(`verify failed ${verify.status}`)
  const json = await verify.json()
  return cookiesFrom({ headers: verify.headers, json }, email)
}

function parseSse(text) {
  const events = []
  let currentEvent = 'message'
  let dataLines = []
  const flush = () => {
    if (dataLines.length === 0) return
    const raw = dataLines.join('\n')
    let data = raw
    try {
      data = JSON.parse(raw)
    } catch {}
    events.push({ event: currentEvent, data })
    currentEvent = 'message'
    dataLines = []
  }
  for (const line of text.split('\n')) {
    if (line === '') {
      flush()
    } else if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }
  flush()
  return events
}

async function streamChat(payload) {
  const res = await apiCall('/v1/chat/stream', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  if (res.status !== 200) {
    throw new Error(`chat stream ${res.status} ${res.text.slice(0, 240)}`)
  }
  const events = parseSse(res.text)
  const meta = events.find((item) => item.event === 'meta')?.data
  const citationsEvent = events.find((item) => item.event === 'citations')?.data
  const deltaText = events
    .filter((item) => item.event === 'delta')
    .map((item) => item.data?.delta ?? item.data?.text ?? '')
    .join('')
  return { events, meta, citationsEvent, deltaText, raw: res.text }
}

async function seedDocument(userId, kbId, embeddingModelId, name, content) {
  const doc = await adminPool.query(
    `INSERT INTO kb_documents (user_id, kb_id, name, source_type, size_bytes, status, enabled, chunk_mode, chunk_count, char_count, generation)
     VALUES ($1, $2, $3, 'upload', $4, 'indexed', true, 'auto', 1, $5, 1)
     RETURNING id`,
    [userId, kbId, name, Buffer.byteLength(content, 'utf8'), Array.from(content).length],
  )
  const documentId = doc.rows[0].id
  const chunk = await adminPool.query(
    `INSERT INTO kb_chunks (user_id, kb_id, document_id, generation, seq, content, token_count, enabled, embedding_model_id, embedding_dim, embedding, metadata, search_tsv)
     VALUES ($1, $2, $3, 1, 1, $4, $5, true, $6, 4, '[1,0,0,0]'::vector, '{}'::jsonb, $7::tsvector)
     RETURNING id`,
    [
      userId,
      kbId,
      documentId,
      content,
      estimateTokens(content),
      embeddingModelId,
      buildSearchTsv(content),
    ],
  )
  return { documentId, chunkId: chunk.rows[0].id }
}

async function main() {
  const email = `m309.visual.${stamp}@example.test`
  auth = await loginFresh(email)
  const userId = auth.user.id

  const providerRes = await apiCall('/v1/providers', {
    method: 'POST',
    body: JSON.stringify({
      vendor_option: 'custom_openai_compatible',
      alias: `引用溯源截图供应商-${stamp}`,
      base_url: env.PROVIDER_1_BASE_URL,
      api_key: env.PROVIDER_1_API_KEY,
      verify: false,
    }),
  })
  if (![200, 201].includes(providerRes.status))
    throw new Error(`provider create ${providerRes.status} ${providerRes.text.slice(0, 200)}`)
  const provider = providerRes.json?.provider ?? providerRes.json
  await adminPool.query(
    `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
    [provider.id],
  )

  const createModel = async (payload) => {
    const res = await apiCall('/v1/models', { method: 'POST', body: JSON.stringify(payload) })
    if (![200, 201].includes(res.status))
      throw new Error(`model create ${res.status} ${res.text.slice(0, 200)}`)
    return res.json?.model ?? res.json
  }
  const embedding = await createModel({
    name: `引用溯源截图嵌入-${stamp}`,
    provider_id: provider.id,
    model_key: 'mock-embedding',
    type: 'embedding',
    embedding_dim: 4,
    status: 'enabled',
  })
  const chat = await createModel({
    name: `引用溯源截图对话-${stamp}`,
    provider_id: provider.id,
    model_key: 'mock-chat',
    type: 'chat',
    capabilities: { supports_vision: false },
    status: 'enabled',
  })

  const createKb = async (name, description) => {
    const res = await apiCall('/v1/knowledge-bases', {
      method: 'POST',
      body: JSON.stringify({ name, description, embedding_model_id: embedding.id }),
    })
    if (res.status !== 201) throw new Error(`kb create ${res.status} ${res.text.slice(0, 200)}`)
    const kb = res.json
    const configRes = await apiCall(`/v1/knowledge-bases/${kb.id}/search-config`, {
      method: 'PATCH',
      body: JSON.stringify({
        search_mode: 'full_text',
        embedding_weight: 0.5,
        using_rerank: false,
        rerank_model_id: null,
        rerank_candidate_num: 10,
        rerank_weight: 0.5,
        limit: 5000,
        similarity: 0,
        query_extension: false,
        query_extension_model_id: null,
        query_extension_prompt: null,
      }),
    })
    if (configRes.status !== 200)
      throw new Error(`search config patch ${configRes.status} ${configRes.text.slice(0, 200)}`)
    return kb
  }
  const kb = await createKb(`售后知识库-${stamp}`, '退款政策与售后流程（引用溯源截图）')
  const emptyKb = await createKb(`空知识库-${stamp}`, '未上传任何文档')

  const refundDoc = await seedDocument(
    userId,
    kb.id,
    embedding.id,
    '退款政策.md',
    '退款政策说明：退款申请需要在签收后七日内提交，退款审核通过后金额原路退回支付账户。',
  )
  const serviceDoc = await seedDocument(
    userId,
    kb.id,
    embedding.id,
    '售后流程.md',
    '售后流程说明：退款审核优先处理，审核通过后原路退回；如有异常将转人工复核。',
  )
  results.seeded = {
    kb_id: kb.id,
    empty_kb_id: emptyKb.id,
    documents: [
      { ...refundDoc, name: '退款政策.md' },
      { ...serviceDoc, name: '售后流程.md' },
    ],
  }

  const mainChat = await streamChat({
    model_id: chat.id,
    content: '退款',
    kb_ids: [kb.id],
  })
  if (mainChat.citationsEvent?.items?.length !== 2) {
    throw new Error(`expected 2 citations, got ${JSON.stringify(mainChat.citationsEvent)}`)
  }
  results.chat = {
    conversation_id: mainChat.meta?.conversation_id,
    message_id: mainChat.meta?.message_id,
    event_types: mainChat.events.map((item) => item.event),
    citations: mainChat.citationsEvent.items,
    answer: mainChat.deltaText,
  }
  const conversationId = mainChat.meta?.conversation_id
  const messageId = mainChat.meta?.message_id
  if (!conversationId || !messageId) throw new Error('meta ids missing')

  const detailRes = await apiCall(
    `/v1/conversations/${conversationId}/messages/${messageId}/citations/1`,
  )
  if (detailRes.status !== 200) throw new Error(`citation detail ${detailRes.status}`)
  results.checks.citation_detail_api_source = detailRes.json?.content_source
  results.checks.citation_detail_api_content = detailRes.json?.content
  if (detailRes.json?.content_source !== 'current') {
    throw new Error(`unexpected detail source ${detailRes.json?.content_source}`)
  }

  const noEvidenceChat = await streamChat({
    model_id: chat.id,
    content: '发票怎么开？',
    kb_ids: [emptyKb.id],
  })
  results.no_evidence_chat = {
    conversation_id: noEvidenceChat.meta?.conversation_id,
    message_id: noEvidenceChat.meta?.message_id,
    event_types: noEvidenceChat.events.map((item) => item.event),
    citations: noEvidenceChat.citationsEvent?.items,
    answer: noEvidenceChat.deltaText,
  }
  if (!noEvidenceChat.deltaText.includes('未在知识库中找到依据。')) {
    throw new Error(`missing no-evidence disclosure: ${noEvidenceChat.deltaText}`)
  }
  if ((noEvidenceChat.citationsEvent?.items ?? []).length !== 0) {
    throw new Error('empty KB must yield zero citations')
  }

  browser = await chromium.launch({
    executablePath: '/usr/local/bin/chromium',
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  await context.addCookies(auth.cookies)
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  page.on('console', (msg) => {
    if (msg.type() === 'error') results.console_errors.push(msg.text().slice(0, 260))
  })
  page.on('pageerror', (err) => results.page_errors.push(err.message.slice(0, 260)))
  page.on('response', async (res) => {
    let url
    try {
      url = new URL(res.url())
    } catch {
      return
    }
    if (url.pathname.startsWith('/v1/') && res.status() >= 400) {
      results.http_failures.push({
        status: res.status(),
        method: res.request().method(),
        path: url.pathname + url.search,
      })
    }
  })

  const setTheme = async (theme) => {
    await page.evaluate((value) => {
      try {
        window.localStorage.setItem('agentstudio.theme', value)
      } catch {}
      document.documentElement.dataset.theme = value
      document.documentElement.dataset.themePreference = value
    }, theme)
    await page.waitForTimeout(180)
  }
  const setViewport = async (width, height, theme) => {
    await page.setViewportSize({ width, height })
    await setTheme(theme)
    await page.waitForTimeout(220)
  }
  const shot = async (name, checkOverflow = false) => {
    await page.waitForTimeout(180)
    if (checkOverflow) {
      const overflow = await page.evaluate(() => {
        const root = document.documentElement
        return { page: root.scrollWidth > root.clientWidth + 1 }
      })
      results.checks[`no_overflow_${name}`] = !overflow.page
      if (overflow.page)
        throw new Error(`horizontal overflow in ${name}: ${JSON.stringify(overflow)}`)
    }
    await page.screenshot({ path: `${OUT}/${name}.png` })
    results.screenshots.push(name)
  }
  const scrollTo = async (locator) => {
    await locator.evaluate((node) => node.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(120)
  }

  await page.goto(`${WEB}/chat/${conversationId}`, { waitUntil: 'networkidle' })
  const citationsRegion = page.getByRole('region', { name: '知识库引用' })
  await citationsRegion.waitFor()
  const cards = citationsRegion.getByRole('button')
  await cards.first().waitFor()
  results.checks.citation_card_count = await cards.count()
  if (results.checks.citation_card_count !== 2) {
    throw new Error(`expected 2 citation cards in UI, got ${results.checks.citation_card_count}`)
  }
  results.checks.citation_region_text = (await citationsRegion.innerText()).slice(0, 800)
  if (!results.checks.citation_region_text.includes('退款政策.md')) {
    throw new Error('doc name missing in citation card')
  }
  if (!results.checks.citation_region_text.includes('相对得分')) {
    throw new Error('relative score missing in citation card')
  }
  const stepsSummary = page.getByText(/执行步骤（\d+）/)
  results.checks.execution_steps_visible = await stepsSummary.count()
  if (results.checks.execution_steps_visible < 1) throw new Error('run steps section missing')

  await setViewport(1440, 900, 'light')
  await page.evaluate(() => window.scrollTo(0, 0))
  await scrollTo(citationsRegion)
  await shot('production_citations_1440_light', true)
  await setTheme('dark')
  await shot('production_citations_1440_dark', true)
  await setViewport(390, 844, 'light')
  await scrollTo(citationsRegion)
  await shot('production_citations_390_light', true)
  await setTheme('dark')
  await shot('production_citations_390_dark', true)

  await setViewport(1440, 900, 'light')
  await scrollTo(citationsRegion)
  await cards.first().click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  const dialogTitle = await dialog.getByRole('heading').first().innerText()
  results.checks.citation_dialog_title = dialogTitle
  const originalText = dialog.getByLabel('引用原文')
  await originalText.waitFor()
  await page.waitForFunction(() => {
    const nodes = Array.from(document.querySelectorAll('[aria-label="引用原文"]'))
    return nodes.some((node) => node.textContent?.includes('退款政策说明'))
  })
  const fullDetail = await originalText.innerText()
  results.checks.citation_dialog_content = fullDetail
  if (!fullDetail.includes('退款政策说明') || !fullDetail.includes('原路退回')) {
    throw new Error('citation detail content missing in dialog')
  }
  await shot('production_citation_detail_1440_light', true)
  await setTheme('dark')
  await shot('production_citation_detail_1440_dark', true)
  await setViewport(390, 844, 'light')
  await shot('production_citation_detail_390_light', true)
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })

  await setViewport(1440, 900, 'light')
  await page.evaluate((id) => {
    const link = Array.from(document.querySelectorAll('a')).find((node) =>
      node.getAttribute('href')?.includes(id),
    )
    link?.click()
  }, noEvidenceChat.meta.conversation_id)
  try {
    await page.getByText('未在知识库中找到依据。').waitFor({ timeout: 12000 })
  } catch (error) {
    const bodyText = await page.locator('body').innerText()
    results.checks.no_evidence_page_text = bodyText.slice(0, 1200)
    await page.screenshot({ path: `${OUT}/debug_no_evidence_failed.png` })
    throw new Error(`no-evidence text not visible: ${bodyText.slice(0, 500)}`)
  }
  results.checks.no_evidence_visible = await page.getByText('未在知识库中找到依据。').count()
  results.checks.no_evidence_citation_region = await page
    .getByRole('region', { name: '知识库引用' })
    .count()
  if (results.checks.no_evidence_citation_region !== 0) {
    throw new Error('no-evidence conversation must not show citation cards')
  }
  const noEvidenceArticle = page.locator('article[data-role="assistant"]').last()
  await scrollTo(noEvidenceArticle)
  await setViewport(1440, 900, 'light')
  await scrollTo(noEvidenceArticle)
  await shot('production_no_evidence_1440_light', true)
  await setTheme('dark')
  await shot('production_no_evidence_1440_dark', true)
  await setViewport(390, 844, 'light')
  await scrollTo(noEvidenceArticle)
  await shot('production_no_evidence_390_light', true)

  const protoContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  const proto = await protoContext.newPage()
  proto.setDefaultTimeout(20000)
  await proto.goto('file://' + PROTOTYPE, { waitUntil: 'load' })
  await proto.waitForTimeout(500)
  const protoTheme = async (theme) => {
    await proto.evaluate((value) => {
      const root = document.documentElement
      root.dataset.theme = value
      root.dataset.themePreference = value
      try {
        window.localStorage.setItem('agentstudio.theme', value)
      } catch {}
      const toggle = document.getElementById('themeToggle')
      if (toggle) toggle.setAttribute('aria-pressed', value === 'dark' ? 'true' : 'false')
    }, theme)
    await proto.waitForTimeout(2400)
  }
  const protoShot = async (name) => {
    await proto.screenshot({ path: `${PROTO_OUT}/${name}.png` })
    results.screenshots.push(name)
  }
  await proto.evaluate(() => {
    if (typeof runDemoAction === 'function') runDemoAction('chat')
  })
  await proto.locator('.msg-sources').first().waitFor({ timeout: 15000 })
  await proto.waitForTimeout(1200)
  results.checks.prototype_citation_cards = await proto.locator('.msg-source').count()
  results.checks.prototype_citation_text = (
    await proto.locator('.msg-sources').first().innerText()
  ).slice(0, 600)
  await proto.evaluate(() => {
    const node = document.querySelector('.msg-sources')
    node?.scrollIntoView({ block: 'center' })
  })
  await protoTheme('light')
  await protoShot('prototype_citations_1440_light')
  await protoTheme('dark')
  await protoShot('prototype_citations_1440_dark')
  await proto.setViewportSize({ width: 390, height: 844 })
  await protoTheme('light')
  await proto.evaluate(() => {
    document.querySelector('.msg-sources')?.scrollIntoView({ block: 'center' })
  })
  await protoShot('prototype_citations_390_light')
  await protoTheme('dark')
  await proto.evaluate(() => {
    document.querySelector('.msg-sources')?.scrollIntoView({ block: 'center' })
  })
  await protoShot('prototype_citations_390_dark')
  await proto.setViewportSize({ width: 1440, height: 900 })
  await protoTheme('light')
  await proto.locator('.msg-source').first().click()
  await proto.getByText('知识库引用 [1]').waitFor()
  await proto.waitForTimeout(300)
  await protoShot('prototype_citation_modal_1440_light')
  await proto.evaluate(() => {
    if (typeof closeModal === 'function') closeModal()
  })
  await proto.evaluate(() => {
    if (typeof runDemoAction === 'function') runDemoAction('no-hit-chat')
  })
  await proto.waitForFunction(
    () => {
      const panels = Array.from(document.querySelectorAll('.msg-run'))
      const last = panels[panels.length - 1]
      return Boolean(
        last &&
        last.textContent?.includes('知识库未命中') &&
        last.textContent?.includes('执行已完成'),
      )
    },
    { timeout: 20000 },
  )
  await proto.waitForTimeout(500)
  results.checks.prototype_no_evidence_text = (
    await proto.locator('.msg-run').last().innerText()
  ).slice(0, 700)
  await proto.evaluate(() => {
    const panels = Array.from(document.querySelectorAll('.msg-run'))
    const last = panels[panels.length - 1]
    last?.scrollIntoView({ block: 'center' })
  })
  await protoTheme('light')
  await protoShot('prototype_no_evidence_1440_light')
  await protoTheme('dark')
  await protoShot('prototype_no_evidence_1440_dark')
  await proto.setViewportSize({ width: 390, height: 844 })
  await protoTheme('light')
  await proto.evaluate(() => {
    const panels = Array.from(document.querySelectorAll('.msg-run'))
    panels[panels.length - 1]?.scrollIntoView({ block: 'center' })
  })
  await protoShot('prototype_no_evidence_390_light')
  await protoContext.close()

  results.checks.no_console_errors = results.console_errors.length === 0
  results.checks.no_page_errors = results.page_errors.length === 0
  results.checks.no_http_failures = results.http_failures.length === 0
  if (!results.checks.no_console_errors) throw new Error('browser console errors detected')
  if (!results.checks.no_page_errors) throw new Error('browser page errors detected')
  if (!results.checks.no_http_failures) throw new Error('browser HTTP failures detected')
}

try {
  await main()
} catch (error) {
  results.error = error instanceof Error ? error.message : String(error)
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => undefined)
  if (auth?.user?.id) {
    await adminPool.query('DELETE FROM users WHERE id = $1', [auth.user.id]).catch(() => undefined)
  }
  if (auth?.email) {
    const hash = createHmac('sha256', env.EMAIL_HMAC_KEY).update(auth.email).digest('hex')
    await redis
      .del([`auth:code:${hash}`, `auth:lock:${hash}`, `auth:rl:cooldown:${hash}`])
      .catch(() => undefined)
  }
  await redis.quit().catch(() => undefined)
  await adminPool.end().catch(() => undefined)
  writeFileSync(`${OUT}/capture_results.json`, JSON.stringify(results, null, 2))
  console.log(
    JSON.stringify(
      {
        ok: !results.error,
        shots: results.screenshots.length,
        checks: results.checks,
        error: results.error,
      },
      null,
      2,
    ),
  )
}
