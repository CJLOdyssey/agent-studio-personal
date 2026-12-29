#!/usr/bin/env node
/**
 * 区域契约（Regions Only）的注册表校验、模式解析与像素判定。
 *
 * 高动态页（对话流、用量图表）不拿整页当一个断言对象：按屏幕登记 regions（归一化 box +
 * 区域容差）与 ignore 遮罩区，只对约定区域判定，失败时直接报「哪个区域、偏移多少」。
 * 模式由注册表唯一决定——某屏登记了 regions，它的默认态与归属关键态全部走区域判定；
 * 没登记就全部走全页判定；两种模式互斥、禁止混用（ignore 只许依附于 regions，关键态
 * 不许单独声明 regions）。
 *
 * 判定逻辑只此一份：visual_diff_changed.mjs 的 compare-only 与对 golden 两条路都调
 * evaluateImages，守卫与单测通过 `--validate` / `--self-test` 校验本文同一套实现。
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import {
  decodePng,
  diffPixels,
  diffPixelsByRegions,
  encodePng,
  normalizedBoxToRect,
} from './png_pixels.mjs'
import { REGISTRY, captureTargets } from './visual_screens.mjs'

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)

function boxProblems(box, label) {
  const problems = []
  if (!Array.isArray(box) || box.length !== 4 || !box.every(isFiniteNumber)) {
    problems.push(`${label} 的 box 必须是 4 个数字 [x0,y0,x1,y1]`)
    return problems
  }
  const [x0, y0, x1, y1] = box
  if (!(x0 >= 0 && y0 >= 0 && x1 <= 1 && y1 <= 1)) {
    problems.push(`${label} 的 box 超出 0~1：${JSON.stringify(box)}`)
  }
  if (!(x0 < x1 && y0 < y1)) {
    problems.push(`${label} 的 box 必须满足 x0<x1 且 y0<y1：${JSON.stringify(box)}`)
  }
  return problems
}

const boxesOverlap = (a, b) =>
  Math.max(a[0], b[0]) < Math.min(a[2], b[2]) && Math.max(a[1], b[1]) < Math.min(a[3], b[3])

/** 单屏契约的结构校验（不依赖视口尺寸）。 */
export function validateScreenContract(screen) {
  const problems = []
  if (!Array.isArray(screen.regions) || screen.regions.length === 0) {
    problems.push(`屏 ${screen.name} 的 regions 必须是非空数组`)
    return problems
  }
  const regionNames = new Set()
  for (const region of screen.regions) {
    if (typeof region?.name !== 'string' || !region.name.trim()) {
      problems.push(`屏 ${screen.name} 存在缺少 name 的 region`)
      continue
    }
    if (regionNames.has(region.name)) {
      problems.push(`屏 ${screen.name} 的 region 名称重复：${region.name}`)
    }
    regionNames.add(region.name)
    problems.push(...boxProblems(region.box, `屏 ${screen.name} 区域 ${region.name}`))
    if (!isFiniteNumber(region.tolerance) || region.tolerance < 0 || region.tolerance > 255) {
      problems.push(`屏 ${screen.name} 区域 ${region.name} 的 tolerance 必须是 0~255 的数字`)
    }
  }
  for (let i = 0; i < screen.regions.length; i += 1) {
    for (let j = i + 1; j < screen.regions.length; j += 1) {
      const left = screen.regions[i]
      const right = screen.regions[j]
      if (
        Array.isArray(left.box) &&
        Array.isArray(right.box) &&
        boxesOverlap(left.box, right.box)
      ) {
        problems.push(
          `屏 ${screen.name} 的区域 ${left.name} 与 ${right.name} 重叠，像素归属会不唯一`,
        )
      }
    }
  }
  const ignore = screen.ignore ?? []
  if (!Array.isArray(ignore)) {
    problems.push(`屏 ${screen.name} 的 ignore 必须是数组`)
    return problems
  }
  const ignoreNames = new Set()
  for (const area of ignore) {
    if (typeof area?.name !== 'string' || !area.name.trim()) {
      problems.push(`屏 ${screen.name} 存在缺少 name 的 ignore 区`)
      continue
    }
    if (ignoreNames.has(area.name)) {
      problems.push(`屏 ${screen.name} 的 ignore 区名称重复：${area.name}`)
    }
    ignoreNames.add(area.name)
    problems.push(...boxProblems(area.box, `屏 ${screen.name} ignore 区 ${area.name}`))
  }
  return problems
}

/** 在给定视口下，某区域是否还有不被遮罩覆盖的像素（整块被 ignore 吃掉的区域是无效契约）。 */
function regionJudgedPixels(regionBox, ignoreRects, width, height) {
  const [rx0, ry0, rx1, ry1] = normalizedBoxToRect(regionBox, width, height)
  let judged = 0
  for (let y = ry0; y < ry1; y += 1) {
    const covered = ignoreRects
      .map(([ix0, iy0, ix1, iy1]) => (y >= iy0 && y < iy1 ? [ix0, ix1] : null))
      .filter(Boolean)
      .sort((a, b) => a[0] - b[0])
    let x = rx0
    for (const [ix0, ix1] of covered) {
      if (ix1 <= x) continue
      if (ix0 >= rx1) break
      if (ix0 > x) judged += Math.min(ix0, rx1) - x
      x = Math.max(x, Math.min(ix1, rx1))
      if (x >= rx1) break
    }
    if (x < rx1) judged += rx1 - x
  }
  return judged
}

/** 全注册表校验：结构、互斥（ignore 依附 regions、关键态不单独声明）与各档位至少有 1 个判定像素。 */
export function validateRegistryRegions(registry) {
  const problems = []
  const screens = []
  const widths = registry.widths ?? []
  for (const screen of registry.screens) {
    const hasRegions = Object.hasOwn(screen, 'regions')
    const hasIgnore = Object.hasOwn(screen, 'ignore')
    if (hasIgnore && !hasRegions) {
      problems.push(`屏 ${screen.name} 只登记了 ignore 却没有 regions，区域契约不完整`)
      continue
    }
    if (!hasRegions) continue
    const screenProblems = validateScreenContract(screen)
    problems.push(...screenProblems)
    if (!screenProblems.length) {
      const ignore = screen.ignore ?? []
      for (const width of widths) {
        const height = registry.heights?.[String(width)] ?? 900
        const ignoreRects = ignore.map((area) => normalizedBoxToRect(area.box, width, height))
        for (const region of screen.regions) {
          if (regionJudgedPixels(region.box, ignoreRects, width, height) === 0) {
            problems.push(
              `屏 ${screen.name} 区域 ${region.name} 在 ${width}x${height} 下被 ignore 全部遮住，没有可判定像素`,
            )
          }
        }
      }
      screens.push({
        name: screen.name,
        regions: screen.regions.map((region) => region.name),
        ignore: ignore.map((area) => area.name),
      })
    }
  }
  for (const state of registry.states ?? []) {
    if (Object.hasOwn(state, 'regions') || Object.hasOwn(state, 'ignore')) {
      problems.push(`关键态 ${state.name} 不允许单独声明 regions/ignore：区域契约按屏统一登记`)
    }
  }
  return { ok: problems.length === 0, problems, screens }
}

/**
 * 屏 → 判定模式解析（唯一入口）。
 * 返回 null 表示走全页；返回 { mode:'regions', regions, ignore } 表示走区域判定。
 * 契约残缺（只有 ignore、结构非法）直接抛错，不允许静默退回全页造成混用。
 */
export function comparisonContract(registry, screenName) {
  const screen = registry.screens.find((item) => item.name === screenName)
  if (!screen) throw new Error(`屏 ${screenName} 不在注册表里`)
  if (!Object.hasOwn(screen, 'regions')) {
    if (Object.hasOwn(screen, 'ignore')) {
      throw new Error(`屏 ${screenName} 只登记了 ignore 却没有 regions，禁止退回全页判定`)
    }
    return null
  }
  const problems = validateScreenContract(screen)
  if (problems.length) {
    throw new Error(`屏 ${screenName} 的区域契约非法：${problems.join('；')}`)
  }
  return { mode: 'regions', regions: screen.regions, ignore: screen.ignore ?? [] }
}

export function comparisonModeForScreen(registry, screenName) {
  return comparisonContract(registry, screenName) ? 'regions' : 'full_page'
}

function formatRegionFailure(region) {
  const bbox = region.bbox
  const offset = region.offset
  return (
    `区域 ${region.name} 偏移 x=+${offset.x}px y=+${offset.y}px` +
    `（bbox ${bbox.width}x${bbox.height}，ratio=${(region.ratio * 100).toFixed(3)}%，` +
    `changed=${region.changed_pixels}/${region.judged_pixels}，maxΔ=${region.max_delta}，容差 ${region.tolerance}/255）`
  )
}

/**
 * 对一对已解码的 PNG 执行判定。
 *
 * 返回的行对象按模式互斥：
 *  - full_page：只有整页 ratio/changed_pixels/total_pixels/max_delta/bbox，没有 regions；
 *  - regions：只有 regions/failed_regions/failures，没有整页 ratio/bbox。
 */
export function evaluateImages(
  expected,
  actual,
  { registry, screenName, tolerance = 12, threshold = 0.001, diffImage = true } = {},
) {
  const contract = comparisonContract(registry, screenName)
  if (!contract) {
    const diff = diffPixels(expected, actual, { tolerance, diffImage })
    return {
      comparison: 'full_page',
      status: diff.ratio > threshold ? 'changed' : 'same',
      size_mismatch: diff.sizeMismatch,
      ratio: Number(diff.ratio.toFixed(6)),
      changed_pixels: diff.changed,
      total_pixels: diff.total,
      max_delta: diff.maxDelta,
      bbox: diff.bbox,
      image: diff.image,
    }
  }
  const diff = diffPixelsByRegions(expected, actual, {
    regions: contract.regions,
    ignore: contract.ignore,
    threshold,
    diffImage,
  })
  if (diff.sizeMismatch) {
    return {
      comparison: 'regions',
      status: 'changed',
      size_mismatch: true,
      regions: diff.regions.map((region) => ({
        ...region,
        ratio: Number(region.ratio.toFixed(6)),
      })),
      failed_regions: diff.failed,
      failures: [`区域判定不成立：尺寸不一致（golden ${diff.expected}，actual ${diff.actual}）`],
      image: null,
    }
  }
  const regions = diff.regions.map((region) => ({
    ...region,
    ratio: Number(region.ratio.toFixed(6)),
  }))
  const failed = regions.filter((region) => region.status === 'changed')
  return {
    comparison: 'regions',
    status: failed.length ? 'changed' : 'same',
    size_mismatch: false,
    regions,
    failed_regions: failed.map((region) => region.name),
    failures: failed.map(formatRegionFailure),
    image: diff.image,
  }
}

/** 控制台摘要：全页一行；区域模式一行汇总 + 每个失败区域一行「区域名 + 偏移」。 */
export function summarizeEvaluation(targetName, evaluation) {
  const name = targetName.padEnd(32)
  if (evaluation.comparison === 'full_page') {
    return [
      `  ${name} ratio=${(evaluation.ratio * 100).toFixed(3)}% ` +
        `changed=${evaluation.changed_pixels} maxΔ=${evaluation.max_delta} → ${evaluation.status}`,
    ]
  }
  const parts = evaluation.regions
    .map((region) => `${region.name}:${(region.ratio * 100).toFixed(3)}%`)
    .join(' ')
  const lines = [`  ${name} 区域判定(${evaluation.regions.length}) ${parts} → ${evaluation.status}`]
  for (const failure of evaluation.failures) lines.push(`    ✗ ${failure}`)
  return lines
}

function buildSelfTest() {
  const cases = []
  const record = (name, ok, detail) => cases.push({ name, ok: Boolean(ok), detail })

  const makeImage = (width, height, paint = () => null) => {
    const data = Buffer.alloc(width * height * 4, 255)
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const value = paint(x, y)
        if (value === null) continue
        const o = (y * width + x) * 4
        data[o] = value[0]
        data[o + 1] = value[1]
        data[o + 2] = value[2]
        data[o + 3] = 255
      }
    }
    return decodePng(encodePng({ width, height, data }))
  }

  const baseRegistry = {
    widths: [100],
    heights: { 100: 100 },
    screens: [
      {
        name: 'region_screen',
        regions: [
          { name: 'main', box: [0.5, 0, 1, 1], tolerance: 12 },
          { name: 'side', box: [0, 0, 0.5, 1], tolerance: 30 },
        ],
        ignore: [{ name: 'mask', box: [0.72, 0, 0.8, 1] }],
      },
      { name: 'full_screen' },
    ],
    states: [{ name: 'state_a', screen: 'region_screen' }],
  }

  // 1) 区域内变化：命中区域名，并给出相对区域原点的偏移
  {
    const expected = makeImage(100, 100)
    const actual = makeImage(100, 100, (x, y) => (x === 60 && y === 20 ? [0, 0, 0] : null))
    const result = evaluateImages(expected, actual, {
      registry: baseRegistry,
      screenName: 'region_screen',
      threshold: 0,
    })
    const main = result.regions.find((region) => region.name === 'main')
    record(
      'region-change-named-with-offset',
      result.comparison === 'regions' &&
        result.status === 'changed' &&
        result.failed_regions.join(',') === 'main' &&
        main.offset.x === 10 &&
        main.offset.y === 20 &&
        result.failures[0].includes('区域 main') &&
        result.failures[0].includes('偏移 x=+10px y=+20px'),
      JSON.stringify(result.failures),
    )
  }

  // 2) 区域外变化不算失败（区域契约不做全页断言）
  {
    const expected = makeImage(100, 100)
    const actual = makeImage(100, 100, (x, y) => (x === 10 && y === 10 ? [0, 0, 0] : null))
    const onlyMain = {
      ...baseRegistry,
      screens: [
        {
          ...baseRegistry.screens[0],
          regions: [{ name: 'main', box: [0.5, 0, 1, 1], tolerance: 12 }],
        },
        baseRegistry.screens[1],
      ],
    }
    const result = evaluateImages(expected, actual, {
      registry: onlyMain,
      screenName: 'region_screen',
      threshold: 0,
    })
    record(
      'outside-region-not-judged',
      result.status === 'same' && result.failed_regions.length === 0,
      JSON.stringify(result.failures),
    )
  }

  // 3) 区域内但落在 ignore 遮罩区：跳过
  {
    const expected = makeImage(100, 100)
    const actual = makeImage(100, 100, (x, y) => (x === 75 && y === 20 ? [0, 0, 0] : null))
    const result = evaluateImages(expected, actual, {
      registry: baseRegistry,
      screenName: 'region_screen',
      threshold: 0,
    })
    record('ignore-mask-skips-pixel', result.status === 'same', JSON.stringify(result.failures))
  }

  // 4) 每区域各自容差：同一 Δ=30 的变化在容差 30 的区域不报，在容差 12 的区域报
  {
    const expected = makeImage(100, 100)
    const actual = makeImage(100, 100, (x, y) =>
      (x === 60 || x === 20) && y === 20 ? [225, 225, 225] : null,
    )
    const result = evaluateImages(expected, actual, {
      registry: baseRegistry,
      screenName: 'region_screen',
      threshold: 0,
    })
    record(
      'per-region-tolerance',
      result.failed_regions.length === 1 && result.failed_regions[0] === 'main',
      JSON.stringify(
        result.regions.map((region) => [region.name, region.max_delta, region.status]),
      ),
    )
  }

  // 5) 未登记 regions 的屏走全页判定，结果里没有 regions 字段
  {
    const expected = makeImage(100, 100)
    const actual = makeImage(100, 100, (x, y) => (x === 10 && y === 10 ? [0, 0, 0] : null))
    const result = evaluateImages(expected, actual, {
      registry: baseRegistry,
      screenName: 'full_screen',
      threshold: 0,
    })
    record(
      'unregistered-screen-full-page',
      result.comparison === 'full_page' &&
        result.status === 'changed' &&
        !Object.hasOwn(result, 'regions') &&
        typeof result.ratio === 'number',
      JSON.stringify(Object.keys(result)),
    )
  }

  // 6) 区域模式结果里没有整页 ratio/bbox（两种口径不混用）
  {
    const image = makeImage(100, 100)
    const result = evaluateImages(image, image, {
      registry: baseRegistry,
      screenName: 'region_screen',
    })
    record(
      'region-result-has-no-fullpage-fields',
      result.comparison === 'regions' &&
        !Object.hasOwn(result, 'ratio') &&
        !Object.hasOwn(result, 'bbox') &&
        !Object.hasOwn(result, 'changed_pixels'),
      JSON.stringify(Object.keys(result)),
    )
  }

  // 7) 互斥约束：只有 ignore 没有 regions 抛错；关键态单独声明 regions 被判非法
  {
    let threw = false
    try {
      comparisonContract(
        {
          ...baseRegistry,
          screens: [{ name: 'bad', ignore: [{ name: 'x', box: [0, 0, 0.5, 1] }] }],
        },
        'bad',
      )
    } catch {
      threw = true
    }
    const stateProblems = validateRegistryRegions({
      ...baseRegistry,
      states: [{ name: 'state_bad', screen: 'region_screen', regions: [] }],
    })
    record(
      'mixing-rejected',
      threw && stateProblems.problems.some((problem) => problem.includes('关键态 state_bad')),
      JSON.stringify(stateProblems.problems),
    )
  }

  // 8) 非法契约校验：越界 / 重叠 / 整块被遮罩
  {
    const malformed = validateRegistryRegions({
      widths: [100],
      heights: { 100: 100 },
      screens: [
        {
          name: 'bad',
          regions: [
            { name: 'a', box: [0, 0, 0.6, 1], tolerance: 12 },
            { name: 'b', box: [0.5, 0, 1, 1], tolerance: 12 },
            { name: 'c', box: [0, 0, 1.2, 1], tolerance: 12 },
          ],
        },
      ],
    })
    const maskedOut = validateRegistryRegions({
      widths: [100],
      heights: { 100: 100 },
      screens: [
        {
          name: 'masked',
          regions: [{ name: 'a', box: [0, 0, 1, 1], tolerance: 12 }],
          ignore: [{ name: 'all', box: [0, 0, 1, 1] }],
        },
      ],
    })
    record(
      'invalid-contracts-rejected',
      !malformed.ok &&
        malformed.problems.some((problem) => problem.includes('重叠')) &&
        malformed.problems.some((problem) => problem.includes('超出')) &&
        !maskedOut.ok &&
        maskedOut.problems.some((problem) => problem.includes('全部遮住')),
      JSON.stringify([...malformed.problems, ...maskedOut.problems]),
    )
  }

  // 9) 相邻边界不算重叠：左右拼满全页的两块区域合法
  {
    const adjacent = validateRegistryRegions({
      widths: [100],
      heights: { 100: 100 },
      screens: [
        {
          name: 'ok',
          regions: [
            { name: 'left', box: [0, 0, 0.5, 1], tolerance: 12 },
            { name: 'right', box: [0.5, 0, 1, 1], tolerance: 12 },
          ],
        },
      ],
    })
    record('adjacent-regions-ok', adjacent.ok, JSON.stringify(adjacent.problems))
  }

  return { ok: cases.every((item) => item.ok), cases }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  if (args.includes('--self-test')) {
    const result = buildSelfTest()
    console.log(JSON.stringify(result, null, 2))
    process.exit(result.ok ? 0 : 1)
  }
  if (args.includes('--validate')) {
    const registry = JSON.parse(readFileSync(REGISTRY, 'utf8'))
    const validation = validateRegistryRegions(registry)
    const modes = []
    let modeProblems = []
    try {
      for (const target of captureTargets(registry)) {
        modes.push({
          name: target.name,
          screen: target.screen,
          kind: target.kind,
          mode: comparisonModeForScreen(registry, target.screen),
        })
      }
    } catch (error) {
      modeProblems = [error instanceof Error ? error.message : String(error)]
    }
    const result = {
      ...validation,
      ok: validation.ok && modeProblems.length === 0,
      problems: [...validation.problems, ...modeProblems],
      modes,
    }
    console.log(JSON.stringify(result, null, 2))
    process.exit(result.ok ? 0 : 1)
  }
  console.error('用法：node scripts/visual_regions.mjs --validate | --self-test')
  process.exit(64)
}
