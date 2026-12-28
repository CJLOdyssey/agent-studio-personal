import { createHmac, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

// Real-backend browser regression for agent prompt-template binding, version history,
// version listing/detail endpoints and explicit upgrade interaction.
// Requires local API (18082), web preview (14173) and PostgreSQL/Redis.
// Usage: node scripts/prompt_binding_e2e.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.PROMPT_BINDING_E2E_OUT ?? '/tmp/agentstudio_visual/prompt_binding'
const WEB = process.env.PROMPT_BINDING_E2E_WEB_URL ?? 'http://127.0.0.1:14173'
const API = process.env.PROMPT_BINDING_E2E_API_URL ?? 'http://127.0.0.1:18082'
const requireWeb = createRequire(ROOT + '/apps/web/package.json')
const { chromium } = requireWeb('@playwright/test')
const apiRequire = createRequire(ROOT + '/apps/api/package.json')
const { Redis } = apiRequire('ioredis')

const env = {}
for (const line of readFileSync(ROOT + '/.env.test', 'utf8').split('\n')) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
  if (match) env[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, '')
}
mkdirSync(OUT, { recursive: true })

const stamp = Date.now().toString(36)
const results = {
  started_at: new Date().toISOString(),
  stamp,
  screenshots: [],
  checks: {},
  seeded: {},
  console_errors: [],
  page_errors: [],
  http_failures: [],
}
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 })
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
  return cookiesFrom({ headers: verify.headers, json }, email)
}

const check = (name, ok, evidence) => {
  results.checks[name] = { ok: Boolean(ok), evidence }
  console.log('CHECK', name, Boolean(ok), String(evidence).slice(0, 300))
  if (!ok) throw new Error(`CHECK FAILED: ${name}: ${String(evidence).slice(0, 400)}`)
}

async function main() {
  const email = `prompt.binding.e2e.${stamp}@example.test`
  auth = await loginFresh(email)
  results.userId = auth.user.id

  const promptName = `周报模板-${stamp}`
  const createdPrompt = await apiCall('/v1/resources', {
    method: 'POST',
    body: JSON.stringify({
      type: 'prompt',
      name: promptName,
      description: '按主题生成周报',
      content: '版本一：请围绕 {{topic}} 输出周报。',
    }),
  })
  if (createdPrompt.status !== 201)
    throw new Error(`prompt create ${createdPrompt.status} ${createdPrompt.text}`)
  const promptId = createdPrompt.json.id
  for (const version of [1, 2]) {
    const updated = await apiCall(`/v1/resources/${promptId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        content: `版本${version + 1}：请围绕 {{topic}} 输出周报。`,
        expected_version: version,
      }),
    })
    if (updated.status !== 200)
      throw new Error(`prompt update v${version + 1} ${updated.status} ${updated.text}`)
  }

  const createdAgent = await apiCall('/v1/agents', {
    method: 'POST',
    body: JSON.stringify({
      name: `模板助手-${stamp}`.slice(0, 30),
      description: '验证提示词模板绑定与升级',
    }),
  })
  if (createdAgent.status !== 201)
    throw new Error(`agent create ${createdAgent.status} ${createdAgent.text}`)
  const agent = createdAgent.json
  results.seeded = { prompt_id: promptId, agent_id: agent.id, prompt_name: promptName }

  const versionsRes = await apiCall(`/v1/resources/${promptId}/versions`)
  check(
    'versions_endpoint_lists_newest_current',
    versionsRes.status === 200 &&
      versionsRes.json?.items?.length === 3 &&
      versionsRes.json.items[0]?.version === 3 &&
      versionsRes.json.items[0]?.is_current === true,
    JSON.stringify(versionsRes.json?.items?.map((item) => [item.version, item.is_current])),
  )
  const detailRes = await apiCall(`/v1/resources/${promptId}/versions/1`)
  check(
    'version_detail_endpoint_returns_readonly_content',
    detailRes.status === 200 &&
      detailRes.json?.version === 1 &&
      detailRes.json.is_current === false &&
      String(detailRes.json?.content).includes('版本一'),
    JSON.stringify(detailRes.json),
  )

  browser = await chromium.launch({
    executablePath: process.env.E2E_CHROMIUM_PATH || undefined,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  await context.addCookies(auth.cookies)
  const watchPage = (target) => {
    target.setDefaultTimeout(25000)
    target.on('console', (msg) => {
      if (msg.type() === 'error') results.console_errors.push(msg.text().slice(0, 240))
    })
    target.on('pageerror', (err) => results.page_errors.push(err.message.slice(0, 240)))
    target.on('response', async (res) => {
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
  }
  let page = await context.newPage()
  watchPage(page)

  const shot = async (name) => {
    await page.evaluate(() => {
      document
        .querySelectorAll('[aria-label="通知提示"] button[aria-label="关闭提示"]')
        .forEach((button) => button.click())
    })
    await page.waitForTimeout(180)
    await page.screenshot({ path: `${OUT}/${name}.png` })
    results.screenshots.push(name)
  }

  await page.goto(`${WEB}/agents/${agent.id}`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: createdAgent.json.name, level: 1 }).waitFor()

  const select = page.getByLabel('提示词模板', { exact: true })
  await select.waitFor()
  const bindResponse = page.waitForResponse(
    (res) => res.url().endsWith(`/v1/agents/${agent.id}`) && res.request().method() === 'PATCH',
  )
  await select.selectOption(promptId)
  const boundRes = await bindResponse
  const boundBody = await boundRes.json()
  check(
    'browser_bind_patches_latest_version',
    boundRes.status() === 200 &&
      boundBody?.prompt_id === promptId &&
      boundBody?.prompt_version === 3 &&
      boundBody?.prompt_latest_version === 3,
    JSON.stringify(boundBody),
  )
  await page.getByTestId('prompt-binding-status').filter({ hasText: '已绑定 v3 · 模板现有 v3' }).waitFor()
  const versionList = page.getByLabel('提示词模板版本列表')
  await versionList.waitFor()
  check(
    'version_list_shows_all_versions_and_current',
    (await versionList.getByRole('button').count()) === 3 &&
      (await versionList.getByText('当前版本', { exact: true }).count()) === 1 &&
      (await versionList.getByText('已绑定', { exact: true }).count()) === 1,
    await versionList.innerText(),
  )
  await page
    .getByTestId('prompt-version-detail-content')
    .filter({ hasText: '版本3：请围绕 {{topic}} 输出周报。' })
    .waitFor()
  const boundAgent = await apiCall(`/v1/agents/${agent.id}`)
  check(
    'agent_persisted_locked_version',
    boundAgent.status === 200 &&
      boundAgent.json.prompt_id === promptId &&
      boundAgent.json.prompt_version === 3 &&
      boundAgent.json.prompt_latest_version === 3,
    JSON.stringify(boundAgent.json),
  )
  await page.getByTestId('prompt-template-section').scrollIntoViewIfNeeded()
  await shot('prompt_bound_1440')

  const edited = await apiCall(`/v1/resources/${promptId}`, {
    method: 'PATCH',
    body: JSON.stringify({
      content: '版本四：请围绕 {{topic}} 输出周报，先给结论再列风险。',
      expected_version: 3,
    }),
  })
  if (edited.status !== 200) throw new Error(`prompt update v4 ${edited.status} ${edited.text}`)

  // 用 SPA 导航离开再进入（等价于用户稍后重新打开详情），触发超过 staleTime 后的重新拉取。
  const spaNavigate = async (path) => {
    await page.evaluate((target) => {
      window.history.pushState({}, '', target)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, path)
    await page.waitForTimeout(320)
  }
  await page.waitForTimeout(10_500)
  await spaNavigate('/agents')
  await page.getByRole('heading', { name: '我的智能体', level: 1 }).waitFor()
  await spaNavigate(`/agents/${agent.id}`)
  await page.getByRole('heading', { name: createdAgent.json.name, level: 1 }).waitFor()
  await page.getByTestId('prompt-binding-status').filter({ hasText: '已绑定 v3 · 模板现有 v4' }).waitFor()
  const upgradeButton = page.getByRole('button', { name: '升级到 v4' })
  await upgradeButton.waitFor()
  await shot('prompt_upgrade_available_1440')

  await upgradeButton.click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  check(
    'upgrade_requires_confirmation',
    (await dialog.innerText()).includes('从 v3 升级到 v4'),
    await dialog.innerText(),
  )
  const upgradeResponse = page.waitForResponse(
    (res) =>
      res.url().endsWith(`/v1/agents/${agent.id}/prompt-upgrade`) &&
      res.request().method() === 'POST',
  )
  await dialog.getByRole('button', { name: '升级到 v4' }).click()
  const upgradeRes = await upgradeResponse
  const upgradeBody = await upgradeRes.json()
  check(
    'browser_upgrade_posts_and_returns_versions',
    upgradeRes.status() === 200 && upgradeBody?.from === 3 && upgradeBody?.to === 4,
    JSON.stringify(upgradeBody),
  )
  await page.getByTestId('prompt-binding-status').filter({ hasText: '已绑定 v4 · 模板现有 v4' }).waitFor()
  await page.getByText('已是最新版本', { exact: true }).waitFor()
  const upgradedAgent = await apiCall(`/v1/agents/${agent.id}`)
  check(
    'agent_persisted_upgraded_version',
    upgradedAgent.status === 200 &&
      upgradedAgent.json.prompt_id === promptId &&
      upgradedAgent.json.prompt_version === 4 &&
      upgradedAgent.json.prompt_latest_version === 4 &&
      upgradedAgent.json.version === boundAgent.json.version + 1,
    JSON.stringify(upgradedAgent.json),
  )
  await shot('prompt_upgraded_1440')

  const unbindResponse = page.waitForResponse(
    (res) => res.url().endsWith(`/v1/agents/${agent.id}`) && res.request().method() === 'PATCH',
  )
  await page.getByLabel('提示词模板', { exact: true }).selectOption('')
  const unboundRes = await unbindResponse
  const unboundBody = await unboundRes.json()
  check(
    'browser_unbind_clears_binding',
    unboundRes.status() === 200 &&
      unboundBody?.prompt_id === null &&
      unboundBody?.prompt_version === null,
    JSON.stringify(unboundBody),
  )
  await page.getByTestId('prompt-binding-status').waitFor({ state: 'detached' })

  check(
    'no_console_errors',
    results.console_errors.length === 0,
    results.console_errors.join(' | '),
  )
  check('no_page_errors', results.page_errors.length === 0, results.page_errors.join(' | '))
  check(
    'no_http_failures',
    results.http_failures.length === 0,
    JSON.stringify(results.http_failures),
  )

  results.finished_at = new Date().toISOString()
  writeFileSync(`${OUT}/capture_results.json`, JSON.stringify(results, null, 2))
  console.log('WROTE', `${OUT}/capture_results.json`)
}

main()
  .catch(async (error) => {
    results.finished_at = new Date().toISOString()
    results.failure = String(error?.stack || error)
    try {
      writeFileSync(`${OUT}/capture_results.json`, JSON.stringify(results, null, 2))
    } catch {}
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await browser?.close().catch(() => {})
    await redis.quit().catch(() => {})
  })