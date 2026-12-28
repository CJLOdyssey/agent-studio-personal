#!/usr/bin/env node
/**
 * 页面关键态（状态）的触发与采集。
 *
 * 默认屏只截「进入路由后的初态」，弹窗、深色主题、有数据的列表、视图切换这些
 * 需要额外入口才能到达的画面靠这里触发：注册表（screens.json）里每个关键态写一条，
 * `entry` 描述怎么进入；本脚本负责解释 entry、装夹具、逐步操作并记录失败。
 *
 * entry 字段（全部可选，组合使用）：
 *   local_storage  加载前写入的 localStorage 键值
 *   fixture        本脚本 STATE_FIXTURES 里的夹具名，按接口路径覆盖默认桩
 *   stub           内联覆盖的接口应答（按路径名精确匹配，优先于 fixture）
 *   steps          加载后的操作序列：{ click } / { wait_for } / { wait }
 *   ready          操作完成后等待出现的元素，用来确认真的进入了目标态
 *
 * 选择器写法：CSS 字符串，或 { role, name, exact? }（按可访问角色 + 名称定位，默认精确匹配）。
 * 触发失败不抛出中断整轮采集，而是写入该态的 errors，由调用方汇总判红。
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { BASE_URL, REGISTRY, preparePage } from './visual_screens.mjs'

const STEP_TIMEOUT_MS = 5000
export const ENTRY_KEYS = ['local_storage', 'fixture', 'stub', 'steps', 'ready']
export const STEP_KEYS = ['click', 'wait_for', 'wait']

/**
 * 大体积数据夹具：放脚本里而不是 screens.json，避免注册表被样例数据淹没。
 * 形状与生成的接口类型一致，时间固定以保证两次采集字节一致。
 */
export const STATE_FIXTURES = {
  notifications_populated: {
    '/v1/notifications': {
      items: [
        {
          id: 'n1',
          type: 'success',
          title: '周报已生成',
          body: '定时任务「客户成功周报」运行成功，可前往成果查看。',
          read_at: null,
          link: { view: 'workspace', tab: 'artifacts', artifact_id: 'a1' },
          target_status: 'available',
          created_at: '2026-12-06T09:30:00.000Z',
        },
        {
          id: 'n2',
          type: 'warning',
          title: '本月预算已使用 82%',
          body: '已达到 80% 提醒阈值，请留意后续用量或调整预算。',
          read_at: null,
          link: { view: 'usage' },
          target_status: 'available',
          created_at: '2026-12-06T08:10:00.000Z',
        },
        {
          id: 'n3',
          type: 'info',
          title: '知识库解析完成',
          body: '「产品手册」的新增文件已完成解析与索引。',
          read_at: '2026-12-05T10:15:00.000Z',
          link: { view: 'knowledge', kb_id: 'kb1' },
          target_status: 'available',
          created_at: '2026-12-05T09:20:00.000Z',
        },
        {
          id: 'n4',
          type: 'danger',
          title: '定时任务运行失败',
          body: '「客户续费周报」执行超时，已保留上次成功结果。',
          read_at: '2026-12-04T12:05:00.000Z',
          link: { view: 'workspace', tab: 'scheduled', task_id: 'st1' },
          target_status: 'deleted',
          created_at: '2026-12-04T11:40:00.000Z',
        },
      ],
      next_cursor: null,
    },
    '/v1/notifications/unread-count': { unread_count: 2 },
  },
}

function selectorProblem(spec, label, problems) {
  if (typeof spec === 'string') {
    if (!spec.trim()) problems.push(`${label} 选择器为空`)
    return
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    problems.push(`${label} 必须是 CSS 字符串或 { role, name } 对象`)
    return
  }
  const keys = Object.keys(spec)
  const allowed = ['role', 'name', 'exact']
  for (const key of keys) {
    if (!allowed.includes(key)) problems.push(`${label} 含未知字段 ${key}`)
  }
  if (typeof spec.role !== 'string' || !spec.role) problems.push(`${label} 缺少 role`)
  if (typeof spec.name !== 'string' || !spec.name) problems.push(`${label} 缺少 name`)
  if (spec.exact !== undefined && typeof spec.exact !== 'boolean') {
    problems.push(`${label} 的 exact 必须是布尔值`)
  }
}

/** 返回 entry 的全部问题；空数组表示合法。守卫与采集端共用同一套校验。 */
export function validateStateEntry(state) {
  const problems = []
  const entry = state?.entry
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return ['entry 必须是对象']
  }
  for (const key of Object.keys(entry)) {
    if (!ENTRY_KEYS.includes(key)) problems.push(`entry 含未知字段 ${key}`)
  }
  if (entry.local_storage !== undefined) {
    if (
      !entry.local_storage ||
      typeof entry.local_storage !== 'object' ||
      Array.isArray(entry.local_storage)
    ) {
      problems.push('local_storage 必须是键值对象')
    } else {
      for (const [key, value] of Object.entries(entry.local_storage)) {
        if (typeof value !== 'string') problems.push(`local_storage.${key} 必须是字符串`)
      }
    }
  }
  if (entry.fixture !== undefined && !Object.hasOwn(STATE_FIXTURES, entry.fixture)) {
    problems.push(`fixture 未定义：${entry.fixture}`)
  }
  if (
    entry.stub !== undefined &&
    (!entry.stub || typeof entry.stub !== 'object' || Array.isArray(entry.stub))
  ) {
    problems.push('stub 必须是 路径 → 应答体 的对象')
  }
  if (entry.steps !== undefined) {
    if (!Array.isArray(entry.steps)) {
      problems.push('steps 必须是数组')
    } else {
      entry.steps.forEach((step, index) => {
        if (!step || typeof step !== 'object' || Array.isArray(step)) {
          problems.push(`steps[${index}] 必须是对象`)
          return
        }
        const keys = Object.keys(step)
        if (keys.length !== 1) {
          problems.push(`steps[${index}] 必须且只能含一个动作`)
          return
        }
        const action = keys[0]
        if (!STEP_KEYS.includes(action)) {
          problems.push(`steps[${index}] 动作非法：${action}`)
          return
        }
        if (action === 'wait') {
          if (typeof step.wait !== 'number' || !Number.isFinite(step.wait) || step.wait < 0) {
            problems.push(`steps[${index}].wait 必须是非负数`)
          }
        } else {
          selectorProblem(step[action], `steps[${index}].${action}`, problems)
        }
      })
    }
  }
  if (entry.ready !== undefined) selectorProblem(entry.ready, 'ready', problems)
  return problems
}

function resolveStubs(entry) {
  const fixture = entry.fixture ? STATE_FIXTURES[entry.fixture] : undefined
  return { ...(fixture ?? {}), ...(entry.stub ?? {}) }
}

function toLocator(page, spec) {
  if (typeof spec === 'string') return page.locator(spec).first()
  return page.getByRole(spec.role, { name: spec.name, exact: spec.exact ?? true }).first()
}

async function waitFor(page, spec) {
  await toLocator(page, spec).waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
}

/** 在已加载的页面上执行 entry 的操作序列并确认就绪；每步失败都记入 errors 后继续后续步骤。 */
export async function applyStateEntry(page, entry, errors) {
  for (const [index, step] of (entry.steps ?? []).entries()) {
    try {
      if (step.click !== undefined) {
        await toLocator(page, step.click).click({ timeout: STEP_TIMEOUT_MS })
      } else if (step.wait_for !== undefined) {
        await waitFor(page, step.wait_for)
      } else if (step.wait !== undefined) {
        await page.waitForTimeout(step.wait)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message.split('\n')[0] : String(error)
      errors.push(`step ${index + 1} 失败：${message}`)
      return
    }
  }
  if (entry.ready !== undefined) {
    try {
      await waitFor(page, entry.ready)
    } catch (error) {
      const message = error instanceof Error ? error.message.split('\n')[0] : String(error)
      errors.push(`未进入目标态：${message}`)
    }
  }
}

/**
 * 采集一个关键态的一张图。失败不抛出，统一落进 errors，便于一轮里把多个态的问题一次看全。
 */
export async function captureState(browser, state, width, height, filePath) {
  const errors = []
  const entry = state.entry && typeof state.entry === 'object' ? state.entry : {}
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(String(error)))
  let layout = { scrollWidth: width, innerWidth: width, text: '' }
  try {
    const problems = validateStateEntry(state)
    if (problems.length) throw new Error(`entry 配置不合法：${problems.join('；')}`)
    await preparePage(page, {
      local_storage: entry.local_storage ?? {},
      stubs: resolveStubs(entry),
    })
    await page.goto(`${BASE_URL()}${state.route}`, { waitUntil: 'networkidle' })
    await page.waitForTimeout(400)
    await applyStateEntry(page, entry, errors)
    await page.waitForTimeout(300)
    layout = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      text: document.body.innerText.slice(0, 200),
    }))
    await page.screenshot({ path: filePath, fullPage: false, animations: 'disabled' })
  } catch (error) {
    const message = error instanceof Error ? error.message.split('\n')[0] : String(error)
    errors.push(`采集失败：${message}`)
  } finally {
    await context.close()
  }
  return { layout, errors }
}

// 供守卫调用：`node scripts/visual_states.mjs --validate` 打印注册表里全部关键态 entry 的校验结果。
// 校验逻辑只在这里实现一次，守卫与采集端不会各判一套。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--validate')) {
    const registry = JSON.parse(readFileSync(REGISTRY, 'utf8'))
    const problems = []
    for (const state of registry.states ?? []) {
      if (!state.name) problems.push('关键态缺少 name')
      for (const problem of validateStateEntry(state)) {
        problems.push(`${state.name ?? '(未命名)'}：${problem}`)
      }
    }
    console.log(JSON.stringify({ states: (registry.states ?? []).length, problems }))
    process.exit(problems.length ? 1 : 0)
  }
}
