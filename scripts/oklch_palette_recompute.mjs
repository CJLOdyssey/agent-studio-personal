#!/usr/bin/env node
/**
 * P2 色彩重算：把调色板从「按 sRGB 手挑」改成「按 OKLCH 感知阶梯校准」。
 *
 * 为什么需要它：sRGB 十六进制值不代表人眼看到的明度与色差。实测现调色板存在「假档位」——
 * `slate.300 → 400` 相邻 ΔE 只有 0.9、`green.500 → 600` 只有 1.9、`amber.50 → 100` 只有 1.5，
 * 两档在屏幕上是同一个颜色，组件挑档等于抛硬币；而 `neutral.600 → 700` 一次跳 31.1（那是
 * 深色主题阶梯的设计意图，属于合法大跳）。OKLCH 的 L 是感知明度，按它校准档距，档位才可比。
 *
 * 判据（与 docs/ui_system_spec.md P2 一致）：
 *   1. 族内 L 严格单调（浅 → 深递减）；
 *   2. 相邻档 ΔE_ok 不得低于本族中位档距的 60%（低于即「假档位」）；
 *   3. 单档改动 ΔE_ok ≤ 5（超出即视为换色；P2 只做校准，不做换色）。
 * 大跳不修：`neutral.700` 这类是深色阶梯的层级台阶，均分会让深色层级塌掉。
 *
 * 用法：
 *   node scripts/oklch_palette_recompute.mjs             # 出报告，不写文件
 *   node scripts/oklch_palette_recompute.mjs --write      # 写回 design_tokens.json（含 oklch）
 *   node scripts/oklch_palette_recompute.mjs --json       # 机器可读报告
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { clampChroma, deltaEok, formatOklch, hexToOklch, oklchToHex } from './oklch_color.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
const TOKENS_PATH = join(REPO, 'docs/design_tokens.json')
const WRITE = process.argv.includes('--write')
const JSON_OUT = process.argv.includes('--json')

/** 相邻档最小可辨色差 = 本族中位档距 × 该比例。 */
const MIN_DISTINCT_RATIO = 0.6
/** 单档允许的最大改动，超出即换色。 */
const DELTA_E_BUDGET = 5
/** 单调性留白：相邻档 L 至少差这么多，避免求解后回落成等值。 */
const MONOTONE_MARGIN = 0.004
/**
 * 收敛容差：sRGB 只有 256 级，ΔE 的量化步长约 0.1–0.2，门槛附近追最后 0.01
 * 会变成「每次重算都改一档」——求解必须幂等，否则 --check 与守卫永远对不上。
 */
const GAP_TOLERANCE = 0.08

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}

const stepOrder = (key) => Number.parseInt(key, 10)

/* ---------- 阶梯求解 ---------- */

/**
 * 对一族的 L 序列做「最小位移 + 拉开假档位」求解。
 *
 * 只处理「相邻 ΔE 过小」的相邻对：把后一档压深、前一档提亮，各挪一半缺口；
 * 每档累计位移受 ΔE ≤ 5 约束，且不得越过邻居（留 MONOTONE_MARGIN 单调留白）。
 * 迭代若干轮直到没有可动的缺口或达到位移上限。大跳（相邻 ΔE 远高于中位）不动。
 */
/**
 * 被冻结、不许求解器改动的档位：`slate.100` 是深色主文字色，深色品牌字标位图
 * （`agentstudio_wordmark_dark.png`，sha256 已冻结）的墨色就是这颗色值。品牌资产
 * 只许换文件、不许自绘，所以档距模型在它面前让位——求解器把这档当不动点，其余档照常拉齐。
 */
const PINNED_STEPS = { slate: ['100'] }

/**
 * 不参与「假档位」计数的相邻对：`slate.50`（纯白锚点，浅色占位符用它）与 `slate.100`
 * 的 ΔE 是 3.00，比中位档距 5.21 的 60% 线（3.12）短一点点。模型当年就是靠把 100 压深
 * 才凑够这条线的；100 现在被品牌位图冻住，所以这一对按「白到近白」的既定锚点组合豁免，
 * 并单独列在报告的 `exemptGaps` 里——豁免必须点名，不许泛化。
 */
const EXEMPT_GAPS = ['slate:50-100']

function solveLadder(entries, pinned = []) {
  const L = entries.map((entry) => entry.oklch.L)
  const original = entries.map((entry) => entry.oklch)
  const gaps = original.slice(0, -1).map((item, index) => deltaEok(item, original[index + 1]))
  const target = median(gaps)
  const minimum = target * MIN_DISTINCT_RATIO

  // 一切度量都走「最终会写进 tokens 的那颗 sRGB 色」：先在 OKLCH 里定 L，再圆整成
  // 十六进制，然后回到 OKLCH 量。否则求解器会拿浮点 L 自证达标，而实际发货的色差
  // 因 sRGB 量化回落一档（实测蓝 200/300 就这样从 3.64 掉到 3.52）。
  const withL = (index, value) => {
    const { C, H } = original[index]
    return hexToOklch(oklchToHex(value, clampChroma(value, C, H), H))
  }

  const deltaVsOriginal = (index, candidateL) => deltaEok(original[index], withL(index, candidateL))

  /** 把某档往 targetL 挪，受 ΔE 预算与单调边界约束。 */
  const nudge = (index, targetL) => {
    // 被冻结的档（品牌位图墨色、已验收的锚点）不动：改它会让一棵冻结的资产说谎。
    if (pinned.includes(index)) return false
    const lower = index + 1 < L.length ? L[index + 1] + MONOTONE_MARGIN : Number.NEGATIVE_INFINITY
    const upper = index > 0 ? L[index - 1] - MONOTONE_MARGIN : Number.POSITIVE_INFINITY
    const clamped = Math.min(upper, Math.max(lower, targetL))
    if (Math.abs(clamped - L[index]) < 1e-6) return false
    let next = clamped
    if (deltaVsOriginal(index, clamped) > DELTA_E_BUDGET) {
      // 预算内二分：挪到还剩预算的位置
      let low = 0
      let high = 1
      for (let i = 0; i < 18; i += 1) {
        const ratio = (low + high) / 2
        const candidate = L[index] + (clamped - L[index]) * ratio
        if (deltaVsOriginal(index, candidate) <= DELTA_E_BUDGET) low = ratio
        else high = ratio
      }
      next = L[index] + (clamped - L[index]) * low
    }
    if (Math.abs(next - L[index]) < 1e-6) return false
    L[index] = next
    return true
  }

  /**
   * 对一对相邻档求「两侧各挪 t」使 ΔE 恰好等于 minimum 的 t（二分）。
   * 缺口太大时返回上限，剩下的交给 ΔE 预算与邻居边界。
   */
  const solveOffset = (index) => {
    const target = minimum // 目标：把缺口补到设计线
    const gapAt = (offset) =>
      deltaEok(withL(index, L[index] + offset), withL(index + 1, L[index + 1] - offset))
    if (gapAt(0) >= target - GAP_TOLERANCE) return 0
    const limit = 0.12
    if (gapAt(limit) <= target) return limit
    let low = 0
    let high = limit
    for (let i = 0; i < 24; i += 1) {
      const mid = (low + high) / 2
      if (gapAt(mid) < target) low = mid
      else high = mid
    }
    return high
  }

  // 扫到不动为止：拉开一对会改变相邻档距，必须回头处理新出现的过挤，
  // 否则每跑一次都会「又发现一档要调」，重算不幂等。
  for (let pass = 0; pass < 8; pass += 1) {
    let moved = false
    for (let index = 0; index + 1 < L.length; index += 1) {
      const offset = solveOffset(index)
      if (offset <= 0) continue
      moved = nudge(index, L[index] + offset) || moved
      moved = nudge(index + 1, L[index + 1] - offset) || moved
    }
    if (!moved) break
  }
  return { L, target, minimum }
}

export function analyseFamily(name, steps) {
  const keys = Object.keys(steps)
    .filter((key) => !key.startsWith('$'))
    .sort((a, b) => stepOrder(a) - stepOrder(b))
  const entries = keys.map((key) => ({
    key,
    hex: steps[key].$value,
    oklch: hexToOklch(steps[key].$value),
  }))
  const pinned = PINNED_STEPS[name] ?? []
  const pinnedIndexes = keys
    .map((key, index) => (pinned.includes(key) ? index : -1))
    .filter((index) => index >= 0)
  const { L, target, minimum } = solveLadder(entries, pinnedIndexes)

  const rows = entries.map((entry, index) => {
    const chroma = clampChroma(L[index], entry.oklch.C, entry.oklch.H)
    const hex = oklchToHex(L[index], chroma, entry.oklch.H)
    const after = hexToOklch(hex)
    return {
      key: entry.key,
      before: entry.hex,
      after: hex,
      changed: hex.toLowerCase() !== entry.hex.toLowerCase(),
      oklchBefore: entry.oklch,
      oklch: { L: after.L, C: after.C, H: entry.oklch.H },
      delta: Number(deltaEok(entry.oklch, after).toFixed(2)),
    }
  })

  const gapsAfter = rows
    .slice(0, -1)
    .map((row, index) => Number(deltaEok(row.oklch, rows[index + 1].oklch).toFixed(2)))
  const exemptGaps = rows.slice(0, -1).flatMap((row, index) => {
    const pair = `${name}:${row.key}-${rows[index + 1].key}`
    return EXEMPT_GAPS.includes(pair) ? [pair] : []
  })
  const gapsBefore = entries
    .slice(0, -1)
    .map((entry, index) => Number(deltaEok(entry.oklch, entries[index + 1].oklch).toFixed(2)))
  return {
    family: name,
    medianGap: Number(target.toFixed(2)),
    minimum: Number(minimum.toFixed(2)),
    rows,
    gapsBefore,
    gapsAfter,
    falseStepsBefore: gapsBefore.filter((gap) => gap < minimum - GAP_TOLERANCE).length,
    falseStepsAfter: gapsAfter.filter(
      (gap, index) =>
        gap < minimum - GAP_TOLERANCE &&
        !EXEMPT_GAPS.includes(`${name}:${keys[index]}-${keys[index + 1]}`),
    ).length,
    exemptGaps,
    monotonic: gapsAfter.every((gap) => gap > 0),
  }
}

export function loadTokens() {
  return JSON.parse(readFileSync(TOKENS_PATH, 'utf8'))
}

function main() {
  const tokens = loadTokens()
  const families = Object.keys(tokens.palette)
    .filter((key) => !key.startsWith('$'))
    .map((name) => analyseFamily(name, tokens.palette[name]))

  const allRows = families.flatMap((family) => family.rows)
  const maxDelta = Math.max(...allRows.map((row) => row.delta))
  const overBudget = allRows.filter((row) => row.delta > DELTA_E_BUDGET)
  const notMonotonic = families.filter((family) => !family.monotonic).map((family) => family.family)
  const changed = allRows.filter((row) => row.changed).length
  const falseBefore = families.reduce((sum, family) => sum + family.falseStepsBefore, 0)
  const falseAfter = families.reduce((sum, family) => sum + family.falseStepsAfter, 0)

  if (JSON_OUT) {
    console.log(
      JSON.stringify(
        {
          families: families.map(
            ({ family, medianGap, minimum, gapsBefore, gapsAfter, rows, exemptGaps }) => ({
              family,
              medianGap,
              minimum,
              exemptGaps,
              gapsBefore,
              gapsAfter,
              rows: rows.map(({ key, before, after, delta }) => ({ key, before, after, delta })),
            }),
          ),
          summary: {
            changed,
            maxDelta,
            overBudget: overBudget.map((row) => `${row.before}→${row.after}`),
            notMonotonic,
            falseStepsBefore: falseBefore,
            falseStepsAfter: falseAfter,
          },
        },
        null,
        2,
      ),
    )
  } else {
    for (const family of families) {
      const moved = family.rows.filter((row) => row.changed)
      console.log(
        `\n${family.family}  中位档距 ${family.medianGap}  假档位阈值 ${family.minimum}  ` +
          `改动 ${moved.length}/${family.rows.length}  假档位 ${family.falseStepsBefore} → ${family.falseStepsAfter}` +
          `${family.monotonic ? '' : '  ✗ 非单调'}`,
      )
      for (const row of moved) {
        console.log(
          `  ${row.key.padStart(4)}  ${row.before} → ${row.after}  ` +
            `L ${row.oklchBefore.L.toFixed(4)} → ${row.oklch.L.toFixed(4)}  ΔE ${row.delta}`,
        )
      }
    }
    console.log(
      `\n合计改动 ${changed} 档，最大 ΔE ${maxDelta.toFixed(2)}（预算 ${DELTA_E_BUDGET}），` +
        `假档位 ${falseBefore} → ${falseAfter}` +
        `${notMonotonic.length ? `，非单族：${notMonotonic.join(', ')}` : '，全部单调'}`,
    )
  }

  if (overBudget.length > 0) {
    console.error(
      `超出 ΔE 预算：${overBudget.map((row) => `${row.before}→${row.after} ΔE ${row.delta}`).join('；')}`,
    )
    process.exitCode = 1
  }

  if (WRITE) {
    for (const family of families) {
      for (const row of family.rows) {
        const leaf = tokens.palette[family.family][row.key]
        leaf.$value = row.after
        leaf.$extensions = leaf.$extensions ?? {}
        leaf.$extensions.agentstudio = {
          ...(leaf.$extensions.agentstudio ?? {}),
          oklch: formatOklch(row.oklch),
        }
      }
    }
    writeFileSync(TOKENS_PATH, `${JSON.stringify(tokens, null, 2)}\n`)
    console.log('\n已写回 docs/design_tokens.json（含 oklch 扩展）')
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
