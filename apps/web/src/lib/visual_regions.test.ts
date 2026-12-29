// @vitest-environment node
/**
 * 区域契约判定定向单测（B09 / VQ-04）。
 *
 * 判定逻辑只此一份在 `scripts/visual_regions.mjs`，这里通过 `--self-test` 驱动同一套实现，
 * 覆盖：区域内命中并报区域名+偏移、区域外不比、ignore 遮罩跳过、逐区域容差、未登记屏走全页、
 * 两种模式产物字段互斥、以及非法/混用契约被拒绝。
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'

const REPO = new URL('../../../../', import.meta.url).pathname

describe('visual regions diff', () => {
  it('区域判定自测探针全绿', () => {
    const output = execFileSync(process.execPath, ['scripts/visual_regions.mjs', '--self-test'], {
      cwd: REPO,
      encoding: 'utf8',
    })
    const result = JSON.parse(output) as {
      ok: boolean
      cases: Array<{ name: string; ok: boolean; detail: string }>
    }
    expect(result.cases.map((item) => item.name)).toEqual([
      'region-change-named-with-offset',
      'outside-region-not-judged',
      'ignore-mask-skips-pixel',
      'per-region-tolerance',
      'unregistered-screen-full-page',
      'region-result-has-no-fullpage-fields',
      'mixing-rejected',
      'invalid-contracts-rejected',
      'adjacent-regions-ok',
    ])
    const failed = result.cases.filter((item) => !item.ok)
    expect(failed, JSON.stringify(failed)).toEqual([])
    expect(result.ok).toBe(true)
  })
})
