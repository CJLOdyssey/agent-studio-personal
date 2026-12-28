#!/usr/bin/env node
/**
 * 页面像素基线的采集入口。
 *
 * 采集范围由注册表（docs/visual_baselines/pages/screens.json）决定，默认全量：
 * 每屏各档默认态 + 每个关键态各自声明的档位（触发方式见 scripts/visual_states.mjs）。
 * `--screens a,b` 只采指定屏（一并带上归属关键态），供「只比改动屏」的 CI 路径复用同一套采集逻辑——
 * 两条路径共用代码，才不会出现「CI 与本地采的不是一回事」。
 *
 * 用法：
 *   cd apps/web && ../../node_modules/.bin/vite build
 *   cd apps/web && VITE_API_PROXY_TARGET=http://127.0.0.1:1 ../../node_modules/.bin/vite preview --port 5299
 *   node scripts/visual_pages_capture.mjs --out docs/visual_baselines/pages
 *   node scripts/visual_pages_capture.mjs --screens knowledge,usage --out tmp/visual_diff/actual
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  BASE_URL,
  captureScreen,
  browserStamp,
  captureTargets,
  launchOptions,
  loadPlaywright,
  loadRegistry,
} from './visual_screens.mjs'
import { captureState } from './visual_states.mjs'

const args = process.argv.slice(2)
const readFlag = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const registry = loadRegistry()
const outDir = readFlag('--out', join('tmp', 'visual_pages'))
const only = (readFlag('--screens', '') ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean)
const widths = (readFlag('--widths', '') ?? '')
  .split(',')
  .map((item) => Number(item.trim()))
  .filter((value) => Number.isFinite(value) && value > 0)

const stateByName = new Map((registry.states ?? []).map((state) => [state.name, state]))
const targets = captureTargets(registry).filter((target) => {
  const selected =
    !only.length ||
    only.includes(target.screen) ||
    (target.kind === 'state' && only.includes(target.state))
  return selected && (!widths.length || widths.includes(target.width))
})
mkdirSync(outDir, { recursive: true })

const chromium = loadPlaywright()
const launch = launchOptions(chromium)
console.log(`browser: ${launch.executablePath ?? 'playwright-default'}`)
const browser = await chromium.launch(launch)
const results = []
try {
  for (const target of targets) {
    const file = join(outDir, target.file)
    const { layout, errors } =
      target.kind === 'state'
        ? await captureState(
            browser,
            stateByName.get(target.state),
            target.width,
            target.height,
            file,
          )
        : await captureScreen(
            browser,
            { name: target.screen, route: target.route },
            target.width,
            target.height,
            file,
          )
    const overflow = layout.scrollWidth > layout.innerWidth + 1
    results.push({
      ...(target.kind === 'state'
        ? { state: target.state, screen: target.screen }
        : { screen: target.screen }),
      route: target.route,
      width: target.width,
      height: target.height,
      file: target.file,
      scrollWidth: layout.scrollWidth,
      innerWidth: layout.innerWidth,
      horizontal_overflow: overflow,
      errors,
    })
    console.log(
      `  ${target.name.padEnd(32)} scroll=${layout.scrollWidth} ` +
        `overflow=${overflow} errors=${errors.length}`,
    )
  }
} finally {
  await browser.close()
}

writeFileSync(
  join(outDir, 'capture_results.json'),
  `${JSON.stringify({ browser: browserStamp(launch), results }, null, 2)}\n`,
)
const broken = results.filter((item) => item.errors.length || item.horizontal_overflow)
console.log(`\n采集 ${results.length} 张 → ${outDir}`)
if (broken.length) {
  console.log(
    `异常：${broken.map((item) => `${item.state ?? item.screen}_${item.width}`).join('、')}`,
  )
  process.exitCode = 1
}
