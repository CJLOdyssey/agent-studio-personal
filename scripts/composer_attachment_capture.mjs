#!/usr/bin/env node
/**
 * 对话输入区（composer）改造视觉证据采集。
 *
 * 覆盖：默认输入区、附件卡片轨道（上传成功）、＋主菜单、知识库二级多选、
 * 知识库空态、模型下拉、模型空态（含发送禁用原因）、深色主题。
 *
 * 所有数据均为网络桩，不依赖真实数据库 / Redis / 邮件；附件上传走
 * POST /v1/files（multipart），脚本解析文件名并回传与本地一致的大小。
 *
 * 运行前：
 *   cd apps/web && ../../node_modules/.bin/vite build
 *   cd apps/web && ../../node_modules/.bin/vite preview --port 5199 --strictPort
 *   node scripts/composer_attachment_capture.mjs
 */
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync, writeFileSync as writeFile } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const OUT = process.env.CAPTURE_OUT ?? '/tmp/agentstudio_visual/composer_attachments'
const FIXTURE_DIR = join(REPO, 'tmp/composer_fixtures')
mkdirSync(OUT, { recursive: true })
mkdirSync(FIXTURE_DIR, { recursive: true })

const requireWeb = createRequire(join(REPO, 'apps/web/package.json'))
const { chromium } = requireWeb('@playwright/test')
const BASE = process.env.CAPTURE_BASE || 'http://127.0.0.1:5199'
const EXEC =
  '/home/user/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'

const USER = {
  id: 'user-1',
  email_masked: 't***@example.com',
  status: 'active',
  created_at: '2026-12-01T00:00:00.000Z',
}

const PROVIDERS = [
  {
    id: 'prov-1',
    name: '主力供应商',
    type: 'openai',
    base_url: 'https://api.example.com',
    key_status: 'active',
    key_masked: 'sk-***',
    model_count: 2,
    affected_count: 0,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
  },
]

const MODELS = [
  {
    id: 'model-1',
    name: '通用对话模型',
    model_key: 'gpt-chat-standard',
    provider_id: 'prov-1',
    type: 'chat',
    status: 'enabled',
    context_window: 128000,
    max_output_tokens: 4096,
    supports_vision: false,
    supports_tools: true,
    params: {},
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
  },
  {
    id: 'model-2',
    name: '长文分析模型',
    model_key: 'gpt-chat-long',
    provider_id: 'prov-1',
    type: 'chat',
    status: 'enabled',
    context_window: 256000,
    max_output_tokens: 8192,
    supports_vision: false,
    supports_tools: true,
    params: {},
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
  },
]

const KNOWLEDGE_BASES = [
  {
    id: 'kb-1',
    name: '季度复盘资料库',
    description: '季度经营数据与复盘文档',
    status: 'ready',
    embedding_model_id: 'model-1',
    document_count: 12,
    chunk_count: 340,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
  },
  {
    id: 'kb-2',
    name: '产品需求与 PRD',
    description: '需求文档、原型与评审记录',
    status: 'ready',
    embedding_model_id: 'model-1',
    document_count: 8,
    chunk_count: 210,
    created_at: '2026-12-02T00:00:00.000Z',
    updated_at: '2026-12-21T00:00:00.000Z',
  },
  {
    id: 'kb-3',
    name: '客服话术与 FAQ',
    status: 'ready',
    embedding_model_id: 'model-1',
    document_count: 26,
    chunk_count: 520,
    created_at: '2026-12-03T00:00:00.000Z',
    updated_at: '2026-12-22T00:00:00.000Z',
  },
  {
    id: 'kb-4',
    name: '历史合同归档',
    status: 'reindexing',
    embedding_model_id: 'model-1',
    document_count: 4,
    chunk_count: 90,
    created_at: '2026-12-04T00:00:00.000Z',
    updated_at: '2026-12-26T00:00:00.000Z',
  },
]

// 上传夹具：文件名 -> 精确字节数（用于回传 size，避免副行大小漂移）。
const FIXTURES = [
  {
    file: '季度复盘_2026_q4_summary.md',
    bytes: 1024,
    content: '# 季度复盘\n\n' + '复盘内容。\n'.repeat(60),
  },
  {
    file: 'orders_export.json',
    bytes: 2048,
    content: JSON.stringify({
      orders: Array.from({ length: 40 }, (_, i) => ({ id: i, amount: i * 17 })),
    }),
  },
]

function writeFixtures() {
  for (const item of FIXTURES) {
    writeFile(join(FIXTURE_DIR, item.file), item.content, 'utf8')
  }
}

writeFixtures()

const json = (route, body, status = 200) =>
  route.fulfill({
    status,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify(body),
  })

function parseUploadName(request) {
  const body = request.postDataBuffer()
  if (!body) return null
  const text = body.toString('utf8')
  const star = text.match(/filename\*=UTF-8''([^;\r\n]+)/i)
  if (star) {
    try {
      return decodeURIComponent(star[1])
    } catch {
      return star[1]
    }
  }
  const plain = text.match(/filename="([^"]+)"/i)
  return plain ? plain[1] : null
}

async function installStubs(
  page,
  { models = MODELS, knowledge = KNOWLEDGE_BASES, theme = 'light' } = {},
) {
  await page.route('**/v1/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/v1/auth/refresh') return json(route, { access_token: 'stub-token' })
    if (path === '/v1/me') return json(route, USER)
    if (path === '/v1/settings') {
      return json(route, { theme, default_model_id: 'model-1' })
    }
    if (path === '/v1/providers') return json(route, { items: PROVIDERS, next_cursor: null })
    if (path === '/v1/models') return json(route, { items: models, next_cursor: null })
    if (path === '/v1/agents') return json(route, { items: [], next_cursor: null })
    if (path === '/v1/knowledge-bases') {
      return json(route, { items: knowledge, next_cursor: null, total: knowledge.length })
    }
    if (path.startsWith('/v1/conversations')) {
      return json(route, { items: [], next_cursor: null })
    }
    if (path === '/v1/usage/summary') {
      return json(route, {
        totals: { calls: 0, input_tokens: 0, output_tokens: 0, cost_estimate: 0 },
        budget: {
          monthly_token_budget: 1000000,
          used_tokens: 0,
          remaining_tokens: 1000000,
          ratio: 0,
          status: 'normal',
        },
        by_model: [],
        by_source: [],
        series: [],
      })
    }
    if (path === '/v1/files' && req.method() === 'POST') {
      const name = parseUploadName(req) ?? 'attachment.txt'
      const meta = FIXTURES.find((item) => item.file === name)
      const size = meta?.bytes ?? req.postDataBuffer()?.length ?? 0
      return json(route, {
        id: `file-${Math.random().toString(36).slice(2, 10)}`,
        name,
        size,
        mime_type: 'text/plain',
        created_at: new Date().toISOString(),
      })
    }
    if (req.method() === 'GET') return json(route, { items: [], next_cursor: null })
    return json(route, {})
  })
}

const SCENES = [
  {
    id: 'composer_default_light',
    theme: 'light',
    viewport: { width: 1440, height: 900 },
    run: async (page) => {
      await page.waitForSelector('[data-testid="chat-model-select"]')
      await page.waitForTimeout(400)
    },
    probe: () => {
      const trigger = document.querySelector('[data-testid="chat-model-select"]')
      const textarea = document.querySelector('#chat-input-home')
      const send = [...document.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === '发送',
      )
      const card = document.querySelector('[class*="composerCard"]')
      const rect = card?.getBoundingClientRect()
      return {
        modelText: trigger?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        placeholder: textarea?.getAttribute('placeholder') ?? '',
        sendDisabled: send?.disabled ?? null,
        cardWidth: rect ? Math.round(rect.width) : null,
      }
    },
    assert: (p) => ({
      modelSelected: p.modelText.includes('通用对话模型'),
      placeholder: p.placeholder.includes('文本/代码附件'),
      sendDisabledWhenEmpty: p.sendDisabled === true,
      cardWide: typeof p.cardWidth === 'number' && p.cardWidth > 700,
    }),
  },
  {
    id: 'composer_attachments_light',
    theme: 'light',
    viewport: { width: 1440, height: 960 },
    run: async (page) => {
      await page.waitForSelector('[data-testid="chat-file-input"]')
      await page.setInputFiles(
        '[data-testid="chat-file-input"]',
        FIXTURES.map((f) => join(FIXTURE_DIR, f.file)),
      )
      await page.waitForSelector('[data-status="ready"]', { state: 'attached' })
      await page.waitForFunction(
        () => document.querySelectorAll('[data-status="ready"]').length === 2,
        null,
        {
          timeout: 8000,
        },
      )
      await page.waitForTimeout(300)
    },
    probe: () => {
      const cards = [...document.querySelectorAll('[data-status="ready"]')].map((node) => ({
        name: node.querySelector('[class*="attName"]')?.textContent?.trim() ?? '',
        sub:
          node.querySelector('[class*="attSub"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        hasRemove: Boolean(node.querySelector('[class*="attRemove"]')),
      }))
      const rail = document.querySelector('[class*="attRail"]')
      const rect = rail?.getBoundingClientRect()
      return { cards, railWidth: rect ? Math.round(rect.width) : null }
    },
    assert: (p) => ({
      twoReady: p.cards.length === 2,
      names:
        p.cards.some((c) => c.name.includes('季度复盘')) &&
        p.cards.some((c) => c.name.includes('orders_export')),
      uploadedText: p.cards.every((c) => c.sub.includes('已上传')),
      sizes:
        p.cards.some((c) => c.sub.includes('1 KB')) && p.cards.some((c) => c.sub.includes('2 KB')),
      removable: p.cards.every((c) => c.hasRemove),
      railWide: typeof p.railWidth === 'number' && p.railWidth > 700,
    }),
  },
  {
    id: 'composer_attach_menu_light',
    theme: 'light',
    viewport: { width: 1440, height: 900 },
    run: async (page) => {
      await page.waitForSelector('[data-testid="composer-attach-trigger"]')
      await page.click('[data-testid="composer-attach-trigger"]')
      await page.waitForSelector('[data-testid="composer-upload-action"]')
      await page.waitForTimeout(250)
    },
    probe: () => {
      const upload = document.querySelector('[data-testid="composer-upload-action"]')
      const kb = document.querySelector('[data-testid="composer-kb-entry"]')
      const panel = document.querySelector('[role="dialog"][aria-label="添加内容"]')
      return {
        uploadText: upload?.textContent?.trim() ?? '',
        kbText: kb?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        hasPanel: Boolean(panel),
      }
    },
    assert: (p) => ({
      uploadAction: p.uploadText.includes('上传文本/代码文件'),
      kbEntry: p.kbText.includes('选择知识库') && p.kbText.includes('未选择'),
      panel: p.hasPanel,
    }),
  },
  {
    id: 'composer_kb_picker_light',
    theme: 'light',
    viewport: { width: 1440, height: 960 },
    run: async (page) => {
      await page.waitForSelector('[data-testid="composer-attach-trigger"]')
      await page.click('[data-testid="composer-attach-trigger"]')
      await page.waitForSelector('[data-testid="composer-kb-entry"]')
      await page.click('[data-testid="composer-kb-entry"]')
      await page.waitForSelector('[data-testid="composer-kb-option"]')
      await page.click('[data-kb-id="kb-1"]')
      await page.click('[data-kb-id="kb-2"]')
      await page.waitForFunction(
        () =>
          document.querySelector('[class*="kbFooterCount"]')?.textContent?.includes('已选 2 个'),
        null,
        { timeout: 5000 },
      )
      await page.waitForTimeout(250)
    },
    probe: () => {
      const options = [...document.querySelectorAll('[data-testid="composer-kb-option"]')].map(
        (node) => ({
          id: node.getAttribute('data-kb-id'),
          checked: node.getAttribute('aria-checked'),
          text: node.textContent?.replace(/\s+/g, ' ').trim() ?? '',
          disabled: node.disabled,
        }),
      )
      const count = document.querySelector('[class*="kbFooterCount"]')?.textContent?.trim() ?? ''
      const done = document.querySelector('[data-testid="composer-kb-done"]')
      const back = document.querySelector('[data-testid="composer-kb-back"]')
      return { options, count, hasDone: Boolean(done), hasBack: Boolean(back) }
    },
    assert: (p) => ({
      fourOptions: p.options.length === 4,
      twoChecked: p.options.filter((o) => o.checked === 'true').length === 2,
      statusMeta:
        p.options.some((o) => o.text.includes('可检索')) &&
        p.options.some((o) => o.text.includes('索引中')),
      countText: p.count.includes('已选 2 个') && p.count.includes('最多 10 个'),
      doneAndBack: p.hasDone && p.hasBack,
    }),
  },
  {
    id: 'composer_kb_empty_light',
    theme: 'light',
    viewport: { width: 1440, height: 900 },
    knowledge: [],
    run: async (page) => {
      await page.waitForSelector('[data-testid="composer-attach-trigger"]')
      await page.click('[data-testid="composer-attach-trigger"]')
      await page.waitForSelector('[data-testid="composer-kb-entry"]')
      await page.click('[data-testid="composer-kb-entry"]')
      await page.waitForSelector('[class*="pickerEmptyTitle"]')
      await page.waitForTimeout(250)
    },
    probe: () => {
      const title = document.querySelector('[class*="pickerEmptyTitle"]')?.textContent?.trim() ?? ''
      const desc = document.querySelector('[class*="pickerEmptyDesc"]')?.textContent?.trim() ?? ''
      const action = [...document.querySelectorAll('[class*="pickerEmptyAction"]')].find((b) =>
        b.textContent?.includes('去创建知识库'),
      )
      return { title, desc, hasAction: Boolean(action) }
    },
    assert: (p) => ({
      emptyTitle: p.title === '还没有知识库',
      emptyDesc: p.desc.includes('创建知识库'),
      createAction: p.hasAction,
    }),
  },
  {
    id: 'composer_model_menu_light',
    theme: 'light',
    viewport: { width: 1440, height: 900 },
    run: async (page) => {
      await page.waitForSelector('[data-testid="chat-model-select"]')
      await page.click('[data-testid="chat-model-select"]')
      await page.waitForSelector('[role="listbox"] [data-model-id]')
      await page.waitForTimeout(250)
    },
    probe: () => {
      const options = [...document.querySelectorAll('[role="listbox"] [data-model-id]')].map(
        (node) => ({
          id: node.getAttribute('data-model-id'),
          selected: node.getAttribute('aria-selected'),
          text: node.textContent?.replace(/\s+/g, ' ').trim() ?? '',
        }),
      )
      const add = [...document.querySelectorAll('[class*="pickerFooterAction"]')].find((b) =>
        b.textContent?.includes('添加模型'),
      )
      const panel = document.querySelector('[role="listbox"][aria-label="选择模型"]')
      return { options, hasAdd: Boolean(add), hasPanel: Boolean(panel) }
    },
    assert: (p) => ({
      twoModels: p.options.length === 2,
      firstSelected: p.options[0]?.selected === 'true',
      modelKey: p.options.some((o) => o.text.includes('gpt-chat-standard')),
      addAction: p.hasAdd,
      panel: p.hasPanel,
    }),
  },
  {
    id: 'composer_model_empty_light',
    theme: 'light',
    viewport: { width: 1440, height: 900 },
    models: [],
    run: async (page) => {
      await page.waitForSelector('[data-testid="chat-model-select"]')
      await page.waitForTimeout(400)
      await page.click('[data-testid="chat-model-select"]')
      await page.waitForSelector('[class*="pickerEmptyTitle"]')
      await page.waitForTimeout(250)
    },
    probe: () => {
      const title = document.querySelector('[class*="pickerEmptyTitle"]')?.textContent?.trim() ?? ''
      const desc = document.querySelector('[class*="pickerEmptyDesc"]')?.textContent?.trim() ?? ''
      const action = [...document.querySelectorAll('[class*="pickerEmptyAction"]')].find((b) =>
        b.textContent?.includes('去配置模型服务'),
      )
      const send = [...document.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === '发送',
      )
      const reasonId = send?.getAttribute('aria-describedby')
      const reason = reasonId ? (document.getElementById(reasonId)?.textContent?.trim() ?? '') : ''
      return {
        title,
        desc,
        hasAction: Boolean(action),
        sendDisabled: send?.disabled ?? null,
        reason,
      }
    },
    assert: (p) => ({
      emptyTitle: p.title === '还没有可用模型',
      emptyDesc: p.desc.includes('模型服务'),
      configureAction: p.hasAction,
      sendDisabled: p.sendDisabled === true,
      reasonLinked: p.reason.includes('模型'),
    }),
  },
  {
    id: 'composer_kb_picker_dark',
    theme: 'dark',
    viewport: { width: 1440, height: 960 },
    run: async (page) => {
      await page.waitForSelector('[data-testid="composer-attach-trigger"]')
      await page.click('[data-testid="composer-attach-trigger"]')
      await page.waitForSelector('[data-testid="composer-kb-entry"]')
      await page.click('[data-testid="composer-kb-entry"]')
      await page.waitForSelector('[data-testid="composer-kb-option"]')
      await page.click('[data-kb-id="kb-1"]')
      await page.waitForTimeout(300)
    },
    probe: () => {
      const panel = document.querySelector('[role="dialog"][aria-label="选择知识库"]')
      const card = document.querySelector('[class*="composerCard"]')
      const panelBg = panel ? getComputedStyle(panel).backgroundColor : null
      const cardBg = card ? getComputedStyle(card).backgroundColor : null
      return {
        panelBg,
        cardBg,
        theme: document.documentElement.dataset.theme ?? document.body.dataset.theme ?? null,
      }
    },
    assert: (p) => ({
      darkTheme: p.theme === 'dark',
      panelDark: p.panelBg ? !p.panelBg.includes('255, 255, 255') : false,
      cardDark: p.cardBg ? !p.cardBg.includes('255, 255, 255') : false,
    }),
  },
  {
    id: 'composer_mobile_light',
    theme: 'light',
    viewport: { width: 390, height: 844 },
    run: async (page) => {
      await page.waitForSelector('[data-testid="chat-model-select"]')
      await page.waitForTimeout(400)
    },
    probe: () => {
      const vw = window.innerWidth
      const card = document.querySelector('[class*="composerCard"]')
      const model = document.querySelector('[data-testid="chat-model-select"]')
      const send = [...document.querySelectorAll('button')].find(
        (b) => b.textContent?.trim() === '发送',
      )
      const c = card?.getBoundingClientRect()
      const m = model?.getBoundingClientRect()
      const s = send?.getBoundingClientRect()
      return {
        vw,
        docWidth: document.documentElement.scrollWidth,
        overflowX: document.documentElement.scrollWidth - vw,
        cardLeft: c ? Math.round(c.left) : null,
        cardRight: c ? Math.round(c.right) : null,
        modelLeft: m ? Math.round(m.left) : null,
        modelRight: m ? Math.round(m.right) : null,
        sendLeft: s ? Math.round(s.left) : null,
        sendRight: s ? Math.round(s.right) : null,
        sendTop: s ? Math.round(s.top) : null,
        modelTop: m ? Math.round(m.top) : null,
      }
    },
    assert: (p) => ({
      noHorizontalOverflow: p.overflowX <= 1,
      cardWithinViewport: p.cardLeft !== null && p.cardLeft >= 0 && p.cardRight <= p.vw + 1,
      modelWithinViewport: p.modelLeft !== null && p.modelLeft >= 0 && p.modelRight <= p.vw + 1,
      sendWithinViewport: p.sendLeft !== null && p.sendLeft >= 0 && p.sendRight <= p.vw + 1,
    }),
  },
  {
    id: 'composer_mobile_model_menu',
    theme: 'light',
    viewport: { width: 390, height: 844 },
    run: async (page) => {
      await page.waitForSelector('[data-testid="chat-model-select"]')
      await page.click('[data-testid="chat-model-select"]')
      await page.waitForSelector('[role="listbox"][aria-label="选择模型"]')
      await page.waitForTimeout(250)
    },
    probe: () => {
      const vw = window.innerWidth
      const panel = document.querySelector('[role="listbox"][aria-label="选择模型"]')
      const r = panel?.getBoundingClientRect()
      return {
        vw,
        panelLeft: r ? Math.round(r.left) : null,
        panelRight: r ? Math.round(r.right) : null,
        panelWidth: r ? Math.round(r.width) : null,
        docOverflow: document.documentElement.scrollWidth - vw,
      }
    },
    assert: (p) => ({
      panelInViewport: p.panelLeft !== null && p.panelLeft >= 0 && p.panelRight <= p.vw + 1,
      panelFitsWidth: p.panelWidth !== null && p.panelWidth <= p.vw + 1,
      noPageOverflow: p.docOverflow <= 1,
    }),
  },
  {
    id: 'composer_mobile_kb_menu',
    theme: 'light',
    viewport: { width: 390, height: 844 },
    run: async (page) => {
      await page.waitForSelector('[data-testid="composer-attach-trigger"]')
      await page.click('[data-testid="composer-attach-trigger"]')
      await page.waitForSelector('[data-testid="composer-kb-entry"]')
      await page.click('[data-testid="composer-kb-entry"]')
      await page.waitForSelector('[data-testid="composer-kb-option"]')
      await page.waitForTimeout(250)
    },
    probe: () => {
      const vw = window.innerWidth
      const panel = document.querySelector('[role="dialog"][aria-label="选择知识库"]')
      const r = panel?.getBoundingClientRect()
      return {
        vw,
        panelLeft: r ? Math.round(r.left) : null,
        panelRight: r ? Math.round(r.right) : null,
        panelWidth: r ? Math.round(r.width) : null,
        docOverflow: document.documentElement.scrollWidth - vw,
      }
    },
    assert: (p) => ({
      panelInViewport: p.panelLeft !== null && p.panelLeft >= 0 && p.panelRight <= p.vw + 1,
      panelFitsWidth: p.panelWidth !== null && p.panelWidth <= p.vw + 1,
      noPageOverflow: p.docOverflow <= 1,
    }),
  },
]

const results = []
const browser = await chromium.launch({ executablePath: EXEC })
try {
  for (const scene of SCENES) {
    const context = await browser.newContext({
      viewport: scene.viewport,
      deviceScaleFactor: 2,
      colorScheme: scene.theme === 'dark' ? 'dark' : 'light',
    })
    const page = await context.newPage()
    await page.addInitScript(
      (theme) => localStorage.setItem('agentstudio.theme', theme),
      scene.theme,
    )
    const pageErrors = []
    page.on('pageerror', (err) => pageErrors.push(String(err)))
    page.on('console', (msg) => {
      if (msg.type() === 'error') pageErrors.push(`console.error: ${msg.text()}`)
    })
    let probe = {}
    let assertions = {}
    let passed = false
    let error = null
    try {
      await installStubs(page, scene)
      await page.goto(`${BASE}/chat`, { waitUntil: 'domcontentloaded' })
      await scene.run(page)
      probe = await page.evaluate(scene.probe)
      assertions = scene.assert(probe)
      passed = Object.values(assertions).every(Boolean) && pageErrors.length === 0
    } catch (err) {
      error = err?.stack || String(err)
    }
    await page.screenshot({ path: join(OUT, `${scene.id}.png`), fullPage: false })
    results.push({
      id: scene.id,
      url: '/chat',
      viewport: scene.viewport,
      theme: scene.theme,
      probe,
      assertions,
      passed,
      pageErrors,
      error,
    })
    console.log(
      `${scene.id}: ${passed ? 'PASS' : 'FAIL'} ${JSON.stringify(assertions)}${error ? `\n  ERROR: ${error.split('\n')[0]}` : ''}`,
    )
    await context.close()
  }
} finally {
  await browser.close()
}

const failed = results.filter((r) => !r.passed)
writeFileSync(
  join(OUT, 'capture_results.json'),
  `${JSON.stringify({ capturedAt: new Date().toISOString(), base: BASE, results }, null, 2)}\n`,
)
const metaByFile = Object.fromEntries(
  results.map((r) => [
    `${r.id}.png`,
    {
      viewport: `${r.viewport.width}x${r.viewport.height}@2x`,
      theme: r.theme,
      source: 'composer_attachment_capture.mjs @ vite preview',
    },
  ]),
)
writeFileSync(join(OUT, 'meta.json'), `${JSON.stringify(metaByFile, null, 2)}\n`)
console.log(`\n${results.length - failed.length}/${results.length} scenes passed`)
if (failed.length) {
  console.error('failed:', failed.map((r) => r.id).join(', '))
  process.exitCode = 1
}
