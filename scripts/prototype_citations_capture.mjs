#!/usr/bin/env node
/**
 * 原型引用溯源截图采集（m3_09 基线）。
 *
 * 存在理由：m3_09 的 `prototype_*_dark.png` 曾被与浅色图字节相同地入库——深色主题从未生效，
 * 旧采集脚本又不在版本库，图无法复现。本脚本把「同一会话、同一滚动位置、只换主题」固化成
 * 可重跑步骤，并在采集后自检：深色渲染必须与浅色渲染字节不同、引用卡数量必须与场景一致，
 * 否则直接失败而不是写图。
 *
 * 用法：
 *   PROTOTYPE_PATH=/abs/path/docs/prototype/prototype_baseline.html node scripts/prototype_citations_capture.mjs
 *
 * 原型是 M3 阶段的静态高保真稿，不随 apps/web 变化；脚本只往 localStorage 注入两条演示会话
 * （引用命中 / 引用未命中），不改原型文件本身。
 */
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PROTOTYPE =
  process.env.PROTOTYPE_PATH ??
  new URL('../docs/prototype/prototype_baseline.html', import.meta.url).pathname
const OUT = process.env.PROTOTYPE_SCREENS_OUT ?? join(REPO, 'tmp/prototype_screens/m3_09')
const CHROMIUM =
  '/home/user/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'
const STORE_KEY = 'agentstudio.personal.prototype.v1'

const require = createRequire(join(REPO, 'apps/web/package.json'))
const { chromium } = require('@playwright/test')

const CITATION_TITLE = '根据产品知识库，整理「会员积分兑换」…'
const NO_EVIDENCE_TITLE = '根据知识库，说明公司食堂下周菜单和班车时刻表'

const HITS = [
  {
    ref: 1,
    docName: '产品手册 v3.2.pdf',
    section: '积分兑换规则',
    kbName: '产品知识库',
    score: 0.96,
    snippet:
      '会员积分仅支持兑换优惠券与指定权益，不可提现或转赠；首期仅覆盖线上商城订单，单笔订单积分抵扣上限为订单金额的 20%。',
  },
  {
    ref: 2,
    docName: '常见问题汇总.md',
    section: '退款与有效期',
    kbName: '产品知识库',
    score: 0.91,
    snippet:
      '积分兑换成功后不支持直接退回；若订单发生退款，未使用的优惠券自动作废，已消耗积分在退款完成后原路返还。优惠券有效期为 7 天。',
  },
  {
    ref: 3,
    docName: '功能与版本说明.docx',
    section: '并发与风控',
    kbName: '产品知识库',
    score: 0.69,
    snippet:
      'v3.2 新增单用户单日兑换上限 3 次与并发库存校验；同一请求只生成一条兑换记录，库存不足时返回明确的失败提示。',
  },
]

const RUN_STEPS = [
  { label: '解析问题与上下文', detail: '项目 · 会员积分兑换', status: 'done' },
  { label: '检索知识库', detail: '产品知识库 · 命中 3 条', status: 'done' },
  { label: '装配回答与引用', detail: '3 条引用已按相关度排序', status: 'done' },
]

const CITATION_ANSWER = [
  '收到，我先按「根据产品知识库，整理「会员积分兑换」的需求要点与风险」做一版梳理：',
  '',
  '**目标**',
  '会员可用积分兑换优惠券与指定权益，抵扣结构清晰、退款可追溯。',
  '',
  '**建议步骤**',
  '1. 明确兑换范围与单笔抵扣上限（订单金额的 20%）。',
  '2. 定义兑换记录与库存校验规则，保证同一请求只落一条记录。',
  '3. 标注退款路径：优惠券作废、积分原路返还。',
  '',
  '**下一步**',
  '确认优先级后，我可以继续把其中一部分展开成可执行清单。',
  '',
  '**项目资料摘录**',
  '已读取项目资料「积分兑换规则_v1.md」（共 146 字）：',
  '',
  '> # 积分兑换规则 v1',
  '> - 积分仅支持兑换优惠券与指定权益，不可提现或转赠。',
  '> - 首期仅覆盖线上商城订单，线下门店暂不接入。',
  '> - 单笔订单积分抵扣上限为订单金额的 20%。',
  '> - 积…',
  '',
  '依据：[1]积分兑换规则（产品知识库 · 产品手册 v3.2.pdf）；[2]退款与有效期（产品知识库 · 常见问题汇总.md）；[3]并发与风控（产品知识库 · 功能与版本说明.docx）。',
  '',
  '• 依赖的上下游能力需明确负责人。',
].join('\n')

const NO_EVIDENCE_ANSWER = [
  '收到，我先按「根据知识库，说明公司食堂下周菜单和班车时刻表。」做一版初步拆解：',
  '',
  '**目标**',
  '明确要达成的结果与衡量指标。',
  '',
  '**建议步骤**',
  '1. 明确范围与完成标准。',
  '2. 拆分关键步骤与所需材料。',
  '3. 标出依赖与主要风险。',
  '',
  '**下一步**',
  '确认优先级后，我可以继续把其中一部分展开成可执行清单。',
  '',
  '**项目资料摘录**',
  '已读取项目资料「积分兑换规则_v1.md」（共 146 字）：',
  '',
  '> # 积分兑换规则 v1',
  '> - 积分仅支持兑换优惠券与指定权益，不可提现或转赠。',
  '> - 首期仅覆盖线上商城订单，线下门店暂不接入。',
  '> - 单笔订单积分抵扣上限为订单金额的 20%。',
  '> - 积…',
].join('\n')

const SCENES = [
  {
    conv: 'capture-citations',
    name: 'prototype_citations_1440',
    width: 1440,
    height: 900,
    anchor: '.msg-sources',
    block: 'center',
    sources: 3,
  },
  {
    conv: 'capture-citations',
    name: 'prototype_citations_390',
    width: 390,
    height: 844,
    anchor: '.msg-sources',
    block: 'start',
    sources: 3,
  },
  {
    conv: 'capture-no-evidence',
    name: 'prototype_no_evidence_1440',
    width: 1440,
    height: 900,
    anchor: '.msg-run',
    block: 'start',
    sources: 0,
  },
]
const THEMES = ['light', 'dark']

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

if (!existsSync(PROTOTYPE)) {
  console.error(
    `原型不存在：${PROTOTYPE}\n用 PROTOTYPE_PATH 指向 docs/prototype/prototype_baseline.html 后重跑。`,
  )
  process.exit(1)
}
if (!existsSync(CHROMIUM)) {
  console.error(`浏览器不存在：${CHROMIUM}`)
  process.exit(1)
}
mkdirSync(OUT, { recursive: true })

const convs = {
  'capture-citations': {
    id: 'capture-citations',
    title: CITATION_TITLE,
    status: '已回复',
    date: '今天',
    group: '今天',
    agentName: '',
    updatedAt: '2026-12-22T07:40:00.000Z',
    projectId: null,
    messages: [
      { role: 'user', text: '根据产品知识库，整理「会员积分兑换」的需求要点与风险。' },
      {
        role: 'assistant',
        text: CITATION_ANSWER,
        run: {
          status: 'done',
          elapsedMs: 2000,
          model: 'gpt-5.4',
          kbNames: ['产品知识库'],
          contextBits: '知识库 1 · 记忆 2',
          hits: HITS,
          steps: RUN_STEPS,
        },
      },
    ],
  },
  'capture-no-evidence': {
    id: 'capture-no-evidence',
    title: NO_EVIDENCE_TITLE,
    status: '已回复',
    date: '今天',
    group: '今天',
    agentName: '',
    updatedAt: '2026-12-22T07:39:00.000Z',
    projectId: null,
    messages: [
      { role: 'user', text: '根据知识库，说明公司食堂下周菜单和班车时刻表。' },
      {
        role: 'assistant',
        text: NO_EVIDENCE_ANSWER,
        run: {
          status: 'done',
          elapsedMs: 2000,
          model: 'gpt-5.4',
          kbNames: ['产品知识库'],
          contextBits: '知识库 1 · 记忆 2',
          hits: [],
          steps: [
            { label: '解析问题与上下文', detail: '项目 · 会员积分兑换', status: 'done' },
            { label: '检索知识库', detail: '产品知识库 · 未命中', status: 'done' },
            { label: '装配回答与结论', detail: '无可用引用', status: 'done' },
          ],
        },
      },
    ],
  },
}

const browser = await chromium.launch({ executablePath: CHROMIUM })
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
})
const page = await context.newPage()
const errors = []
page.on('pageerror', (error) => errors.push(String(error)))

await page.goto(`file://${PROTOTYPE}`, { waitUntil: 'load' })
await page.waitForSelector('.conv', { timeout: 15000 })

// 原型把 state 封装在脚本作用域里，只有 currentWs()/openConv() 对外；直接把演示会话推进内存，
// 避免写 localStorage 后 reload 被启动逻辑重置。
const injected = await page.evaluate((extra) => {
  if (typeof window.currentWs !== 'function') return { error: 'currentWs 不可用' }
  const ws = window.currentWs()
  const keep = (ws.convs ?? []).filter((c) => !String(c.id).startsWith('capture-'))
  ws.convs = [...extra, ...keep]
  return { convCount: ws.convs.length }
}, Object.values(convs))
if (injected.error) throw new Error(injected.error)

const results = {
  prototype: PROTOTYPE,
  injectedConvs: injected.convCount,
  knownIssues: [
    {
      scope: 'prototype',
      summary:
        '原型（M3 静态稿）的 .msg-sources 引用卡容器在深色主题下仍为白底，卡内标题与片段对比度不足；' +
        '产品实现的同一场景（production_citations_1440_dark.png）为深底浅字。属原型自身主题缺口，不修原型、不 P 图。',
    },
  ],
  shots: [],
}

for (const scene of SCENES) {
  for (const theme of THEMES) {
    await page.setViewportSize({ width: scene.width, height: scene.height })
    const opened = await page.evaluate(
      ({ id, title }) => {
        if (typeof window.openConv !== 'function') return { error: 'openConv 不可用' }
        window.openConv(id)
        const active = document.querySelector('.conv.active')
        return { ok: true, activeTitle: (active?.textContent ?? title).trim().slice(0, 40) }
      },
      { id: scene.conv, title: scene.conv },
    )
    if (opened.error) throw new Error(`${scene.name}: ${opened.error}`)

    await page.evaluate((mode) => {
      if (typeof window.applyTheme !== 'function') throw new Error('applyTheme 不可用')
      window.applyTheme(mode)
    }, theme)
    await page.waitForTimeout(400)

    const state = await page.evaluate(
      ({ anchor, block }) => {
        const node = document.querySelector(anchor === '.msg-sources' ? '.msg-sources' : anchor)
        if (node) node.scrollIntoView({ block })
        const sources = document.querySelectorAll('.msg-source')
        const style = getComputedStyle(document.body)
        return {
          dark: document.body.classList.contains('dark'),
          bodyBackground: style.backgroundColor,
          bodyColor: style.color,
          sourceCards: sources.length,
          firstSourceTitle: sources[0]
            ? (sources[0].querySelector('.msg-source-title')?.textContent ?? '').trim()
            : null,
          anchorFound: Boolean(node),
        }
      },
      { anchor: scene.anchor, block: scene.block },
    )
    await page.waitForTimeout(350)

    if (state.dark !== (theme === 'dark')) {
      throw new Error(`${scene.name}_${theme}: 主题未生效（dark=${state.dark}）`)
    }
    if (state.sourceCards !== scene.sources) {
      throw new Error(
        `${scene.name}_${theme}: 引用卡期望 ${scene.sources} 张，实际 ${state.sourceCards} 张`,
      )
    }

    const file = join(OUT, `${scene.name}_${theme}.png`)
    await page.screenshot({ path: file })
    results.shots.push({
      name: `${scene.name}_${theme}.png`,
      viewport: `${scene.width}x${scene.height}`,
      theme,
      ...state,
      sha256: sha256(file),
    })
  }
}

const collisions = []
for (const shot of results.shots.filter((s) => s.theme === 'dark')) {
  const light = results.shots.find((s) => s.name === shot.name.replace(/_dark\.png$/, '_light.png'))
  if (light && light.sha256 === shot.sha256) collisions.push(shot.name)
}
results.pageErrors = errors
results.collisions = collisions
writeFileSync(join(OUT, 'prototype_capture_results.json'), `${JSON.stringify(results, null, 2)}\n`)
await browser.close()

if (errors.length) {
  console.error(`页面报错：${errors.join(' | ')}`)
  process.exit(1)
}
if (collisions.length) {
  console.error(`深色与浅色截图字节相同，视为深色未生效：${collisions.join(', ')}`)
  process.exit(1)
}
for (const shot of results.shots) {
  console.log(
    `${shot.name} dark=${shot.dark} bg=${shot.bodyBackground} 引用卡=${shot.sourceCards} 首条=${shot.firstSourceTitle ?? '-'}`,
  )
}
console.log('原型引用截图已写入', OUT)
