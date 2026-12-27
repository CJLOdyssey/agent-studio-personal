import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID, createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer, request as httpRequest } from 'node:http'
import { pathToFileURL } from 'node:url'

// Real-backend browser E2E for sensitive filter input/attachment/output and
// Markdown XSS/protocol sanitization. Runs the real API on :18082; only the
// upstream chat HTTP boundary points at a local OpenAI-compatible streaming server.
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.CHAT_SAFETY_E2E_OUT ?? ROOT + '/docs/visual_baselines/chat_safety'
const WEB = process.env.CHAT_SAFETY_E2E_WEB_URL ?? 'http://127.0.0.1:14173'
const API_PORT = Number(process.env.CHAT_SAFETY_E2E_API_PORT ?? 18082)
const API = `http://127.0.0.1:${API_PORT}`
const requireWeb = createRequire(ROOT + '/apps/web/package.json')
const { chromium } = requireWeb('@playwright/test')
const apiRequire = createRequire(ROOT + '/apps/api/package.json')
const { Pool } = apiRequire('pg')
const { Redis } = apiRequire('ioredis')

const env = {}
for (const line of readFileSync(ROOT + '/.env.test', 'utf8').split('\n')) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
  if (match) {
    const value = match[2].trim().replace(/^['"]|['"]$/g, '')
    env[match[1]] = value
    if (process.env[match[1]] === undefined) process.env[match[1]] = value
  }
}
mkdirSync(OUT, { recursive: true })

const { createApp } = await import(pathToFileURL(ROOT + '/apps/api/dist/main.js').href)
const { CaptureMailProvider } = await import(
  pathToFileURL(ROOT + '/apps/api/dist/auth/mail-provider.js').href
)
const { OpenAICompatibleAdapter } = await import(
  pathToFileURL(ROOT + '/apps/api/dist/models/provider_adapter.js').href
)
const { OutboundRequestError } = await import(
  pathToFileURL(ROOT + '/apps/api/dist/models/outbound_url.js').href
)

const stamp = Date.now().toString(36)
const PHONE = '13800138000'
const API_KEY_TEXT = 'sk-abcdefghijklmnopqrstuvwxyz123456'
const XSS_MARKDOWN = [
  '安全开头',
  '',
  '<script>window.__xssExecuted = true</script>',
  '',
  '<img src="https://evil.example.test/x.png" onerror="window.__xssExecuted = true">',
  '',
  '[危险链接](javascript:window.__xssExecuted=true)',
  '',
  '[安全外链](https://example.com/docs)',
  '',
  '**安全结尾**',
].join('\n')

const results = {
  started_at: new Date().toISOString(),
  stamp,
  screenshots: [],
  checks: {},
  api_state: {},
  audit_rows: [],
  console_errors: [],
  page_errors: [],
  http_failures: [],
  dialogs: [],
  blocked_requests: [],
  upstream_requests: [],
}
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
const adminPool = new Pool({ connectionString: env.MIGRATION_DATABASE_URL, max: 4 })
let auth = null
let browser
let runtime
let upstreamServer
let upstreamPort = 0
const upstreamRequests = []

const check = (name, ok, evidence) => {
  results.checks[name] = { ok: Boolean(ok), evidence }
  console.log('CHECK', name, Boolean(ok), String(evidence).slice(0, 320))
  if (!ok) throw new Error(`CHECK FAILED: ${name}: ${String(evidence).slice(0, 500)}`)
}

async function apiCall(path, options = {}, token = auth?.accessToken) {
  const method = options.method ?? (options.body ? 'POST' : 'GET')
  const headers = {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    'X-Request-Id': randomUUID(),
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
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

async function loginFresh(email) {
  const ip = `198.51.100.${Math.floor(Math.random() * 230) + 20}`
  const sent = await fetch(API + '/v1/auth/email/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': randomUUID(),
      'X-Forwarded-For': ip,
    },
    body: JSON.stringify({ email }),
  })
  if (sent.status !== 200) throw new Error(`send failed ${sent.status} ${await sent.text()}`)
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
  if (verify.status !== 200)
    throw new Error(`verify failed ${verify.status} ${await verify.text()}`)
  const json = await verify.json()
  const getSetCookie = verify.headers.getSetCookie?.bind(verify.headers)
  const rawCookies = getSetCookie
    ? getSetCookie()
    : [verify.headers.get('set-cookie')].filter(Boolean)
  const cookies = []
  for (const entry of rawCookies) {
    const [nameValue] = String(entry).split(';')
    const eq = nameValue.indexOf('=')
    if (eq <= 0) continue
    const attrs = String(entry)
      .split(';')
      .slice(1)
      .map((part) => part.trim())
    const pathAttr = attrs.find((part) => /^path=/i.test(part))?.slice(5) || '/'
    const cookie = {
      name: nameValue.slice(0, eq),
      value: decodeURIComponent(nameValue.slice(eq + 1)),
      path: pathAttr,
      domain: '127.0.0.1',
    }
    if (attrs.some((part) => /^httponly$/i.test(part))) cookie.httpOnly = true
    cookies.push(cookie)
  }
  return { email, accessToken: json.access_token, user: json.user, cookies }
}

function localStreamTransport() {
  return (url, options) =>
    new Promise((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new OutboundRequestError('ABORTED', 'aborted before connect'))
        return
      }
      const target = new URL(url)
      let settled = false
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port: upstreamPort,
          method: options.method,
          path: `${target.pathname}${target.search}`,
          headers: options.headers,
        },
        (res) => {
          settled = true
          const body = (async function* iterate() {
            try {
              for await (const chunkValue of res) {
                yield Buffer.isBuffer(chunkValue) ? chunkValue : Buffer.from(chunkValue)
              }
            } catch {
              throw new OutboundRequestError('ABORTED', 'aborted during stream')
            }
          })()
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            abort: () => {
              res.destroy()
              req.destroy()
            },
          })
        },
      )
      const onAbort = () => {
        req.destroy()
        if (!settled) {
          settled = true
          reject(new OutboundRequestError('ABORTED', 'aborted'))
        }
      }
      if (options.signal.aborted) onAbort()
      else options.signal.addEventListener('abort', onAbort, { once: true })
      req.on('error', (error) => {
        if (!settled) {
          settled = true
          reject(new OutboundRequestError('NETWORK', error.message))
        }
      })
      if (options.body) req.write(options.body)
      req.end()
    })
}

function lastUserText(messages) {
  const user = [...(messages ?? [])].reverse().find((item) => item.role === 'user')
  if (!user) return ''
  if (typeof user.content === 'string') return user.content
  if (Array.isArray(user.content)) {
    return user.content
      .map((part) => (typeof part === 'string' ? part : (part?.text ?? '')))
      .join('\n')
  }
  return ''
}

function startUpstream() {
  upstreamServer = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      if (req.url !== '/chat/completions') {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end('{}')
        return
      }
      let body = {}
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      } catch {
        body = {}
      }
      const text = lastUserText(body.messages)
      upstreamRequests.push({ model: body.model ?? null, text })
      results.upstream_requests.push({ model: body.model ?? null, text })
      let parts
      if (text.includes('XSS_CASE')) {
        parts = [XSS_MARKDOWN.slice(0, 60), XSS_MARKDOWN.slice(60, 140), XSS_MARKDOWN.slice(140)]
      } else if (text.includes('OUTPUT_REDACT_CASE')) {
        // Split the phone across chunks to exercise the streaming output buffer.
        parts = [
          '联系方式为 ',
          '138001',
          '38000，密钥为 ',
          API_KEY_TEXT.slice(0, 10),
          API_KEY_TEXT.slice(10),
        ]
      } else {
        parts = ['普通回复：', '已收到，', '发送成功。']
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const chunk = (content, finish = null) => ({
        id: 'chatcmpl-e2e-safety',
        object: 'chat.completion.chunk',
        created: 1_700_000_000,
        model: body.model,
        choices: [
          { index: 0, delta: finish ? {} : { role: 'assistant', content }, finish_reason: finish },
        ],
      })
      const payloads = [
        ...parts.map((part) => chunk(part)),
        {
          ...chunk('', 'stop'),
          usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
        },
      ]
      let index = 0
      const timer = setInterval(() => {
        if (res.destroyed) {
          clearInterval(timer)
          return
        }
        if (index < payloads.length) {
          res.write(`data: ${JSON.stringify(payloads[index])}\n\n`)
          index += 1
          return
        }
        clearInterval(timer)
        res.end('data: [DONE]\n\n')
      }, 30)
    })
  })
  return new Promise((resolve) => {
    upstreamServer.listen(0, '127.0.0.1', () => {
      upstreamPort = upstreamServer.address().port
      resolve()
    })
  })
}

async function auditActions() {
  const res = await adminPool.query(
    `SELECT action, metadata FROM audit_logs
     WHERE user_id = $1 AND action IN
       ('sensitive_input_blocked','sensitive_output_redacted','sensitive_filter_disabled','sensitive_filter_enabled')
     ORDER BY ts ASC`,
    [auth.user.id],
  )
  return res.rows
}

async function main() {
  await startUpstream()
  runtime = await createApp({
    mailProvider: new CaptureMailProvider(),
    chat: {
      adapter: new OpenAICompatibleAdapter(undefined, localStreamTransport()),
      streamTimeouts: { connectMs: 1000, firstTokenMs: 3000, idleMs: 1500, totalMs: 15000 },
      retryDelayMs: 5,
      heartbeatMs: 60,
    },
  })
  await runtime.app.listen(API_PORT, '127.0.0.1')

  auth = await loginFresh(`chat.safety.e2e.${stamp}@example.test`)
  results.userId = auth.user.id

  const providerRes = await apiCall('/v1/providers', {
    method: 'POST',
    body: JSON.stringify({
      vendor_option: 'deepseek',
      api_key: 'sk-e2e-safety-provider-key-abcdef1234567890',
      verify: false,
    }),
  })
  check(
    'provider_created',
    providerRes.status === 201,
    `${providerRes.status} ${providerRes.text.slice(0, 160)}`,
  )
  const providerId = providerRes.json.id
  await adminPool.query(
    `UPDATE providers SET key_status = 'active', verified_at = now() WHERE id = $1`,
    [providerId],
  )
  const modelRes = await apiCall('/v1/models', {
    method: 'POST',
    body: JSON.stringify({
      name: '安全验收模型',
      provider_id: providerId,
      model_key: 'chat-safety-ok',
      type: 'chat',
      capabilities: {
        supports_streaming: true,
        context_window: 8192,
        max_output_tokens: 4096,
        supports_temperature: true,
        temperature_min: 0,
        temperature_max: 2,
        temperature_step: 0.1,
      },
    }),
  })
  check(
    'model_created',
    modelRes.status === 201,
    `${modelRes.status} ${modelRes.text.slice(0, 160)}`,
  )
  const model = modelRes.json
  const settingsBefore = await apiCall('/v1/settings')
  const initialVersion = settingsBefore.json?.version ?? 1
  const patched = await apiCall('/v1/settings', {
    method: 'PATCH',
    headers: { 'If-Match': `"${initialVersion}"` },
    body: JSON.stringify({ default_model_id: model.id, sensitive_filter_enabled: true }),
  })
  check(
    'settings_default_model_and_filter_on',
    patched.status === 200 &&
      patched.json?.sensitive_filter_enabled === true &&
      patched.json?.default_model_id === model.id,
    `${patched.status} ${patched.text.slice(0, 200)}`,
  )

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
    if (msg.type() !== 'error') return
    results.console_errors.push(msg.text().slice(0, 240))
  })
  page.on('pageerror', (err) => results.page_errors.push(err.message.slice(0, 240)))
  page.on('dialog', async (dialog) => {
    results.dialogs.push({ type: dialog.type(), message: dialog.message() })
    await dialog.dismiss().catch(() => undefined)
  })
  page.on('request', (req) => {
    if (/evil\.example\.test/i.test(req.url())) results.blocked_requests.push(req.url())
  })
  page.on('response', (res) => {
    let url
    try {
      url = new URL(res.url())
    } catch {
      return
    }
    if (!url.pathname.startsWith('/v1/') || res.status() < 400) return
    results.http_failures.push({
      status: res.status(),
      method: res.request().method(),
      path: url.pathname + url.search,
    })
  })

  const shot = async (name, fullPage = false) => {
    await page.evaluate(() => {
      document
        .querySelectorAll('[aria-label="通知提示"] button[aria-label="关闭提示"]')
        .forEach((button) => button.click())
    })
    await page.waitForTimeout(150)
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage })
    results.screenshots.push(`${name}.png`)
  }
  const composer = () => page.locator('textarea').first()
  const send = () => page.getByRole('button', { name: '发送', exact: true }).click()
  const waitReady = async () => {
    await composer().waitFor({ state: 'visible' })
    await page.waitForFunction(() => {
      const select = document.querySelector('#chat-model-select')
      return Boolean(select && select.value)
    })
  }
  const waitAssistantFinished = async (expectedCount) => {
    await page.waitForFunction(
      (count) => document.querySelectorAll('article[data-role="assistant"]').length >= count,
      expectedCount,
      { timeout: 30000 },
    )
    await page.waitForFunction(
      () =>
        !Array.from(document.querySelectorAll('button')).some(
          (b) => b.textContent?.trim() === '停止',
        ),
      null,
      { timeout: 30000 },
    )
    await page.waitForTimeout(250)
  }

  // Sensitive filter: input containing a phone is blocked before any model request.
  await page.goto(`${WEB}/chat`, { waitUntil: 'domcontentloaded' })
  await waitReady()
  await composer().fill(`请处理手机号 ${PHONE}`)
  const [blockedRes] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().includes('/v1/chat/stream') && r.request().method() === 'POST',
      { timeout: 15000 },
    ),
    send(),
  ])
  check('input_block_response_400', blockedRes.status() === 400, blockedRes.status())
  const blockedAlert = page.getByRole('alert').filter({ hasText: '隐私保护已拦截' }).first()
  await blockedAlert.waitFor()
  check(
    'input_block_alert_visible',
    (await blockedAlert.innerText()).includes('隐私保护已拦截') && upstreamRequests.length === 0,
    `upstream=${upstreamRequests.length}`,
  )
  const convsAfterBlock = await apiCall('/v1/conversations?limit=5')
  check(
    'input_block_does_not_create_conversation',
    (convsAfterBlock.json?.items ?? []).length === 0,
    JSON.stringify(convsAfterBlock.json?.items?.length ?? -1),
  )
  let audits = await auditActions()
  const inputAudits = audits.filter((row) => row.action === 'sensitive_input_blocked')
  check(
    'input_block_audit_only_category',
    inputAudits.length === 1 &&
      JSON.stringify(inputAudits[0].metadata).includes('phone') &&
      !JSON.stringify(audits).includes(PHONE) &&
      !JSON.stringify(audits).includes(API_KEY_TEXT),
    JSON.stringify(inputAudits),
  )
  await shot('privacy_input_blocked_1440_light')

  // Sensitive filter: readable attachment containing a phone is blocked too.
  await page
    .getByRole('button', { name: '关闭错误提示' })
    .click()
    .catch(() => undefined)
  await composer().fill('请检查这个附件')
  await page.locator('[data-testid="chat-file-input"]').setInputFiles({
    name: 'sensitive-note.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(`联系人手机号：${PHONE}\n`, 'utf8'),
  })
  await page.getByText('sensitive-note.txt').waitFor()
  const [attachBlockedRes] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().includes('/v1/chat/stream') && r.request().method() === 'POST',
      { timeout: 15000 },
    ),
    send(),
  ])
  check(
    'attachment_block_response_400',
    attachBlockedRes.status() === 400,
    attachBlockedRes.status(),
  )
  await page.getByRole('alert').filter({ hasText: '隐私保护已拦截' }).first().waitFor()
  audits = await auditActions()
  const attachAudits = audits.filter((row) => row.action === 'sensitive_input_blocked')
  check(
    'attachment_block_audit_only_category',
    attachAudits.length === 2 &&
      upstreamRequests.length === 0 &&
      !JSON.stringify(attachAudits).includes(PHONE),
    `blocked=${attachAudits.length} upstream=${upstreamRequests.length}`,
  )

  // Sensitive filter: disable via settings UI; copy must state both input and output coverage.
  await page.goto(`${WEB}/settings`, { waitUntil: 'domcontentloaded' })
  const filterSwitch = page.locator('#sensitive-filter-enabled')
  await filterSwitch.waitFor()
  const privacyCardText = await page.locator('#settings-privacy').innerText()
  check(
    'settings_copy_covers_input_attachment_output',
    privacyCardText.includes('模型输出') &&
      privacyCardText.includes('100% 检出') &&
      privacyCardText.includes('不保存原文'),
    privacyCardText.slice(0, 240),
  )
  await shot('privacy_settings_copy_1440_light')
  const disableResponse = page.waitForResponse(
    (r) => r.url().endsWith('/v1/settings') && r.request().method() === 'PATCH',
    { timeout: 15000 },
  )
  await filterSwitch.focus()
  await page.keyboard.press('Space')
  const disablePatch = await disableResponse
  check('filter_disable_patch_200', disablePatch.status() === 200, disablePatch.status())
  await page.waitForFunction(
    () => {
      const el = document.querySelector('#sensitive-filter-enabled')
      return el && !el.checked
    },
    null,
    { timeout: 15000 },
  )
  audits = await auditActions()
  check(
    'filter_disable_audited',
    audits.some((row) => row.action === 'sensitive_filter_disabled'),
    JSON.stringify(audits.map((row) => row.action)),
  )

  // Sensitive filter: after disabling, the same phone input passes through the real model.
  await page.goto(`${WEB}/chat`, { waitUntil: 'domcontentloaded' })
  await waitReady()
  await composer().fill(`关闭保护后发送手机号 ${PHONE}`)
  await send()
  await page.waitForURL(/\/chat\/[0-9a-f-]{36}/, { timeout: 20000 })
  const conversationId = page.url().split('/chat/')[1]
  await waitAssistantFinished(1)
  const firstReply = await page.locator('article[data-role="assistant"]').last().innerText()
  check(
    'filter_off_allows_send_and_calls_model',
    upstreamRequests.length === 1 && firstReply.includes('发送成功'),
    `upstream=${upstreamRequests.length} reply=${firstReply.slice(0, 120)}`,
  )

  // Sensitive filter: re-enable through settings and verify streamed output is truncated/replaced.
  await page.goto(`${WEB}/settings`, { waitUntil: 'domcontentloaded' })
  await page.locator('#sensitive-filter-enabled').waitFor()
  const enableResponse = page.waitForResponse(
    (r) => r.url().endsWith('/v1/settings') && r.request().method() === 'PATCH',
    { timeout: 15000 },
  )
  await page.locator('#sensitive-filter-enabled').focus()
  await page.keyboard.press('Space')
  const enablePatch = await enableResponse
  check('filter_enable_patch_200', enablePatch.status() === 200, enablePatch.status())
  await page.waitForFunction(
    () => {
      const el = document.querySelector('#sensitive-filter-enabled')
      return el && el.checked
    },
    null,
    { timeout: 15000 },
  )
  const reEnableAudits = await auditActions()
  check(
    'filter_enable_audited',
    reEnableAudits.some((row) => row.action === 'sensitive_filter_enabled'),
    JSON.stringify(reEnableAudits.map((row) => row.action)),
  )
  await page.goto(`${WEB}/chat/${conversationId}`, { waitUntil: 'domcontentloaded' })
  await waitReady()
  await composer().fill('OUTPUT_REDACT_CASE 请输出测试联系方式')
  await send()
  await page.waitForFunction(
    () => {
      const items = document.querySelectorAll('[data-testid="assistant-markdown"]')
      const last = items[items.length - 1]
      return Boolean(last && last.textContent?.includes('内容因包含敏感信息已被隐藏'))
    },
    null,
    { timeout: 30000 },
  )
  await waitAssistantFinished(2)
  const assistantTexts = await page.locator('article[data-role="assistant"]').allInnerTexts()
  const combinedAssistant = assistantTexts.join('\n')
  const convMessages = await apiCall(`/v1/chat/conversations/${conversationId}/messages?limit=50`)
  const storedMessages = JSON.stringify(convMessages.json?.items ?? [])
  audits = await auditActions()
  const outputAudit = audits.find((row) => row.action === 'sensitive_output_redacted')
  check(
    'output_redacted_in_browser_and_storage',
    combinedAssistant.includes('内容因包含敏感信息已被隐藏') &&
      !combinedAssistant.includes(PHONE) &&
      !combinedAssistant.includes(API_KEY_TEXT) &&
      !storedMessages.includes(PHONE) &&
      !storedMessages.includes(API_KEY_TEXT) &&
      Boolean(outputAudit) &&
      !JSON.stringify(outputAudit?.metadata).includes(PHONE) &&
      !JSON.stringify(outputAudit?.metadata).includes(API_KEY_TEXT),
    `audit=${JSON.stringify(outputAudit)} storedHasPhone=${storedMessages.includes(PHONE)}`,
  )
  await shot('privacy_output_redacted_1440_light')

  // Markdown safety: assistant Markdown with script/img onerror/javascript: link must render safely.
  await composer().fill('XSS_CASE 请展示 Markdown 安全样例')
  await send()
  await page.waitForFunction(
    () => {
      const items = document.querySelectorAll('[data-testid="assistant-markdown"]')
      const last = items[items.length - 1]
      return Boolean(last && last.textContent?.includes('安全结尾'))
    },
    null,
    { timeout: 30000 },
  )
  await waitAssistantFinished(3)
  const markdownSafety = await page.evaluate(() => {
    const nodes = document.querySelectorAll('[data-testid="assistant-markdown"]')
    const root = nodes[nodes.length - 1]
    const anchors = Array.from(root?.querySelectorAll('a') ?? [])
    return {
      scriptCount: root?.querySelectorAll('script').length ?? -1,
      imgOnerrorCount: Array.from(root?.querySelectorAll('img') ?? []).filter((img) =>
        img.hasAttribute('onerror'),
      ).length,
      dangerousHrefs: anchors
        .map((a) => a.getAttribute('href') ?? '')
        .filter((href) => /^\s*javascript:/i.test(href)),
      dangerousLinkAnchors: anchors.filter((a) => (a.textContent ?? '').includes('危险链接'))
        .length,
      externalLinks: anchors
        .filter((a) => (a.textContent ?? '').includes('安全外链'))
        .map((a) => ({
          href: a.getAttribute('href'),
          rel: a.getAttribute('rel'),
          target: a.getAttribute('target'),
        })),
      xssExecuted: Boolean(window.__xssExecuted),
      html: root?.innerHTML.slice(0, 700) ?? '',
    }
  })
  check(
    'markdown_xss_and_javascript_sanitized',
    markdownSafety.scriptCount === 0 &&
      markdownSafety.imgOnerrorCount === 0 &&
      markdownSafety.dangerousHrefs.length === 0 &&
      markdownSafety.xssExecuted === false &&
      results.dialogs.length === 0 &&
      results.blocked_requests.length === 0,
    JSON.stringify(markdownSafety).slice(0, 600),
  )
  check(
    'markdown_external_link_rel_safe',
    markdownSafety.externalLinks.length === 1 &&
      markdownSafety.externalLinks[0].href === 'https://example.com/docs' &&
      markdownSafety.externalLinks[0].rel?.includes('noopener') &&
      markdownSafety.externalLinks[0].rel?.includes('noreferrer'),
    JSON.stringify(markdownSafety.externalLinks),
  )
  await shot('markdown_sanitized_1440_light')

  results.audit_rows = await auditActions()
  results.api_state.conversationId = conversationId
  results.api_state.upstreamCount = upstreamRequests.length
  results.api_state.markdownSafety = markdownSafety
  results.completed_at = new Date().toISOString()
  results.console_errors = results.console_errors.filter(
    (text) => !/Failed to load resource.*status of (400|401)/.test(text),
  )
  results.http_failures = results.http_failures.filter(
    (item) => !(item.status === 400 && item.path.startsWith('/v1/chat/stream')),
  )
  check(
    'no_unexpected_console_errors',
    results.console_errors.length === 0,
    results.console_errors.join(' | '),
  )
  check(
    'no_unexpected_page_errors',
    results.page_errors.length === 0,
    results.page_errors.join(' | '),
  )
  check(
    'no_unexpected_http_failures',
    results.http_failures.length === 0,
    JSON.stringify(results.http_failures),
  )
  writeFileSync(`${OUT}/e2e_results.json`, JSON.stringify(results, null, 2))
  console.log('Chat safety E2E PASSED', Object.keys(results.checks).length, 'checks')
}

try {
  await main()
} catch (error) {
  results.failure = String(error?.stack ?? error)
  writeFileSync(`${OUT}/e2e_results.json`, JSON.stringify(results, null, 2))
  console.error(error)
  process.exitCode = 1
} finally {
  if (browser) await browser.close().catch(() => undefined)
  if (runtime) await runtime.close().catch(() => undefined)
  if (upstreamServer) await new Promise((resolve) => upstreamServer.close(() => resolve()))
  if (adminPool) await adminPool.end().catch(() => undefined)
  await redis.quit().catch(() => undefined)
}
