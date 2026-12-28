import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'
import { launchOptions, loadPlaywright } from '../../scripts/visual_screens.mjs'

/**
 * 组件层（L1）Showcase 的浏览器模式配置。
 *
 * 与页面层采集共用同一颗浏览器二进制（`scripts/visual_screens.mjs` 的 headless shell 选取），
 * 阈值按 `docs/visual_testing_strategy.md` §6 分档：threshold 0.1 / 允许差异像素 0。
 * 参考图直接落在 `docs/visual_baselines/components/`（与页面 golden 同一套清单与签署）。
 */
const REPO = resolve(import.meta.dirname, '../..')
const COMPONENTS_DIR = resolve(REPO, 'docs/visual_baselines/components')
const DIFF_DIR = resolve(REPO, 'tmp/visual_components')

const chromium = loadPlaywright()
const launch = launchOptions(chromium)

export default defineConfig({
  plugins: [react()],
  server: { port: 5298, strictPort: true },
  test: {
    include: ['src/showcase/**/*.showcase.tsx'],
    setupFiles: ['src/showcase/showcase_setup.ts'],
    browser: {
      enabled: true,
      headless: true,
      screenshotFailures: false,
      provider: playwright({
        launchOptions: launch,
        contextOptions: { deviceScaleFactor: 2 },
      }),
      instances: [
        {
          browser: 'chromium',
          viewport: { width: 1600, height: 1000 },
        },
      ],
      expect: {
        toMatchScreenshot: {
          comparatorName: 'pixelmatch',
          comparatorOptions: {
            threshold: 0.1,
            allowedMismatchedPixels: 0,
          },
          resolveScreenshotPath: ({ arg, ext }) => resolve(COMPONENTS_DIR, `${arg}${ext}`),
          resolveDiffPath: ({ arg, ext }) => resolve(DIFF_DIR, `${arg}-diff${ext}`),
        },
      },
    },
  },
})
