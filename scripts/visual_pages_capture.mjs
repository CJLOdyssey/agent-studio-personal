#!/usr/bin/env node
/**
 * 页面像素基线的采集入口。
 *
 * 采集范围由屏注册表（docs/visual_baselines/pages/screens.json）决定，默认全量；
 * `--screens a,b` 只采指定屏，供「只比改动屏」的 CI 路径复用同一套采集逻辑——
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
  launchOptions,
  loadPlaywright,
  loadRegistry,
} from './visual_screens.mjs'

const args = process.argv.slice(2)
const readFlag = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}
const registry = loadRegistry()
const outDir = readFlag('--out', join('tmp/visual_pages'))
const only = (readFlag('--screens', '') ?? '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean)
const widths = (readFlag('--widths', '') ?? '')
  .split(',')
  .map((item) => Number(item.trim()))
  .filter((value) => Number.isFinite(value) && value > 0)

const screens = registry.screens.filter((screen) => !only.length || only.includes(screen.name))
const useWidths = widths.length ? widths : registry.widths
mkdirSync(outDir, { recursive: true })

const chromium = loadPlaywright()
const launch = launchOptions(chromium)
console.log(`browser: ${launch.executablePath ?? 'playwright-default'}`)
const browser = await chromium.launch(launch)
const results = []
try {
  for (const screen of screens) {
    for (const width of useWidths) {
      const height = registry.heights[String(width)] ?? 900
      const file = join(outDir, `${screen.name}_${width}.png`)
      const { layout, errors } = await captureScreen(browser, screen, width, height, file)
      const overflow = layout.scrollWidth > layout.innerWidth + 1
      results.push({
        screen: screen.name,
        route: screen.route,
        width,
        height,
        file: `${screen.name}_${width}.png`,
        scrollWidth: layout.scrollWidth,
        innerWidth: layout.innerWidth,
        horizontal_overflow: overflow,
        errors,
      })
      console.log(
        `  ${`${screen.name}_${width}`.padEnd(22)} scroll=${layout.scrollWidth} ` +
          `overflow=${overflow} errors=${errors.length}`,
      )
    }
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
  console.log(`异常：${broken.map((item) => `${item.screen}_${item.width}`).join('、')}`)
  process.exitCode = 1
}
