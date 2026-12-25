#!/usr/bin/env node
/**
 * Frontend bundle budget gate.
 *
 * Budgets come from the enterprise front-end baseline, not from the current build output:
 * - First paint (entry chunk + its modulepreload graph + blocking CSS) must stay within
 *   500 KB uncompressed JS and 120 KB CSS, which keeps the gzip payload near 150 KB and the
 *   LCP/INP work per Core Web Vitals guidance.
 * - No single emitted chunk may exceed 500 KB, the same threshold Vite warns at, so a growth
 *   regression fails the build instead of scrolling past as a warning.
 *
 * Run after `pnpm run build` (CI quality-gate). Exits non-zero with a per-file table on breach.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'apps/web/dist')
const INDEX = join(DIST, 'index.html')

const BUDGETS = {
  firstPaintJs: 500 * 1024,
  firstPaintCss: 120 * 1024,
  singleChunk: 500 * 1024,
}

const kib = (bytes) => `${(bytes / 1024).toFixed(1)} KB`

function assetPath(href) {
  const clean = href.replace(/^\//, '').split('?')[0]
  return join(DIST, clean)
}

function sizeOf(href) {
  const path = assetPath(href)
  try {
    return statSync(path).size
  } catch {
    return null
  }
}

let html
try {
  html = readFileSync(INDEX, 'utf8')
} catch {
  console.error(`bundle budget: ${INDEX} not found — run "pnpm run build" first`)
  process.exit(1)
}

const entryScripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1])
const preloadScripts = [...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)].map(
  (m) => m[1],
)
const stylesheets = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map(
  (m) => m[1],
)

const firstPaintJs = [...new Set([...entryScripts, ...preloadScripts])]
const missing = [...firstPaintJs, ...stylesheets].filter((href) => sizeOf(href) === null)
if (missing.length > 0) {
  console.error(`bundle budget: referenced assets missing from dist: ${missing.join(', ')}`)
  process.exit(1)
}

const jsBytes = firstPaintJs.reduce((total, href) => total + sizeOf(href), 0)
const cssBytes = stylesheets.reduce((total, href) => total + sizeOf(href), 0)

const oversized = new Set()
const assetsDir = join(DIST, 'assets')
for (const file of readdirSync(assetsDir).filter((name) => name.endsWith('.js'))) {
  const bytes = statSync(join(assetsDir, file)).size
  if (bytes > BUDGETS.singleChunk) oversized.add(`${file} ${kib(bytes)}`)
}

console.log('bundle budget — first paint:')
for (const href of firstPaintJs) console.log(`  js  ${kib(sizeOf(href)).padStart(9)}  ${href}`)
for (const href of stylesheets) console.log(`  css ${kib(sizeOf(href)).padStart(9)}  ${href}`)
console.log(`  total js ${kib(jsBytes)} (budget ${kib(BUDGETS.firstPaintJs)})`)
console.log(`  total css ${kib(cssBytes)} (budget ${kib(BUDGETS.firstPaintCss)})`)

const failures = []
if (jsBytes > BUDGETS.firstPaintJs) {
  failures.push(`first paint JS ${kib(jsBytes)} exceeds ${kib(BUDGETS.firstPaintJs)}`)
}
if (cssBytes > BUDGETS.firstPaintCss) {
  failures.push(`first paint CSS ${kib(cssBytes)} exceeds ${kib(BUDGETS.firstPaintCss)}`)
}
if (oversized.size > 0) {
  failures.push(`chunks over ${kib(BUDGETS.singleChunk)}: ${[...oversized].join(', ')}`)
}

if (failures.length > 0) {
  console.error('\nbundle budget: FAILED')
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}

console.log('\nbundle budget: PASSED')
