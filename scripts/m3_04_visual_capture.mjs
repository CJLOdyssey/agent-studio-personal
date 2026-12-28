import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'

// M3-04 V-01 prototype visual capture: high-fidelity HTML knowledge list/detail/create-modal matrix.
// Usage: node scripts/m3_04_visual_capture.mjs
const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const OUT = process.env.M304_VISUAL_OUT ?? '/tmp/agentstudio_visual/m304_prototype'
const PROTOTYPE =
  process.env.M304_PROTOTYPE ??
  new URL('../docs/prototype/prototype_baseline.html', import.meta.url).pathname
const PROTO_OUT = process.env.PROTOTYPE_SCREENS_OUT ?? `${ROOT}/tmp/prototype_screens/m3_04`
mkdirSync(PROTO_OUT, { recursive: true })
mkdirSync(OUT, { recursive: true })
const { chromium } = createRequire(ROOT + '/apps/web/package.json')('@playwright/test')

const shots = []
let browser
try {
  browser = await chromium.launch({
    executablePath: '/usr/local/bin/chromium',
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  await page.goto('file://' + PROTOTYPE, { waitUntil: 'load' })
  await page.waitForTimeout(600)
  const info = await page.evaluate(() => ({
    title: document.title,
    viewKb: Boolean(document.getElementById('view-kb')),
    kbNames: typeof KBS !== 'undefined' ? KBS.map((k) => k.name) : null,
    fnShowView: typeof showView,
    fnSetTheme: typeof setTheme,
    fnOpenDetail: typeof openKbDetail,
    fnOpenModal: typeof openKbModal,
  }))
  console.log('PROTOTYPE', JSON.stringify(info))
  const kbName = info.kbNames?.[0] ?? null
  const setTheme = async (theme) => {
    await page.evaluate((t) => setTheme(t), theme)
    await page.waitForTimeout(220)
  }
  const setViewport = async (w, h, theme) => {
    await page.setViewportSize({ width: w, height: h })
    await setTheme(theme)
    await page.waitForTimeout(220)
  }
  const shot = async (name) => {
    await page.waitForTimeout(150)
    await page.screenshot({ path: `${name.startsWith('prototype') ? PROTO_OUT : OUT}/${name}.png` })
    shots.push(name)
  }
  const matrix = async (base) => {
    await setViewport(1440, 900, 'light')
    await shot(`${base}_1440_light`)
    await setTheme('dark')
    await shot(`${base}_1440_dark`)
    await setViewport(390, 844, 'light')
    await shot(`${base}_390_light`)
    await setTheme('dark')
    await shot(`${base}_390_dark`)
    await setViewport(1440, 900, 'light')
  }

  // list
  await page.evaluate(() => {
    closeModal?.()
    showView('kb')
  })
  await page.waitForTimeout(300)
  await matrix('prototype_list')

  // create modal
  await page.evaluate(() => openKbModal())
  await page.waitForTimeout(350)
  await matrix('prototype_create_modal')
  await page.evaluate(() => closeModal?.())
  await page.waitForTimeout(200)

  // detail files
  if (kbName) {
    await page.evaluate((name) => openKbDetail(name), kbName)
    await page.waitForTimeout(400)
    await matrix('prototype_detail_files')
    await page.evaluate(() => showKbDetailTab('test'))
    await page.waitForTimeout(350)
    await matrix('prototype_detail_search')
  } else {
    console.log('NO_KB_DETAIL_AVAILABLE')
  }
  writeFileSync(`${OUT}/shots.json`, JSON.stringify({ info, kbName, shots }, null, 2))
  console.log('DONE', shots.length)
} finally {
  await browser?.close().catch(() => {})
}
