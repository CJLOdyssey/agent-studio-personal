#!/usr/bin/env node
/**
 * 原型基线指纹与回流清单检查。
 *
 * 背景：`docs/prototype/prototype_baseline.html` 是视觉与交互的唯一基线，但它是
 * 一份可以直接手改的单文件 HTML。改完之后如果没有同步实现、文档与截图基线，
 * 就会出现「原型改了、生产没跟、文档还写着旧结构」的三方漂移，而且没有任何
 * 机制能发现——因为没有人记录过原型在某一刻长什么样。
 *
 * 本脚本把「原型指纹」变成硬约束：
 *   1. 清单最后一条的 sha256 必须等于原型文件当前 sha256；
 *   2. 每条变更记录必须写明受影响页面、文档与守卫（回流清单），不允许只改原型；
 *   3. 指纹不得重复，避免「同一版原型登记两次」伪造变更。
 *
 * 用法：
 *   node scripts/check_prototype_baseline.mjs            # 校验（CI 与本地门禁）
 *   node scripts/check_prototype_baseline.mjs --accept \
 *     --summary "知识库列表改双列卡片" \
 *     --pages "knowledge/列表,knowledge/详情" \
 *     --docs "docs/page_inventory.md,docs/ui_system_spec.md" \
 *     --guards "lib/knowledge_layout_guard.test.ts"
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BASELINE_PATH = 'docs/prototype/prototype_baseline.html'
const MANIFEST_PATH = 'docs/prototype/baseline_manifest.json'

export function sha256OfFile(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/**
 * 纯函数判据：给定清单与原型当前指纹，返回违规列表（空数组即通过）。
 * 脚本与 `prototype_baseline_guard.test.ts` 共用这一份判据，避免两处实现分叉。
 */
export function validatePrototypeBaseline(manifest, currentSha) {
  const problems = []
  const entries = Array.isArray(manifest?.entries) ? manifest.entries : []
  if (entries.length === 0) {
    problems.push('清单没有任何记录：原型基线必须先有一条 anchor 记录')
    return problems
  }
  const seen = new Set()
  for (const [index, entry] of entries.entries()) {
    const label = `entries[${index}]`
    if (!/^[0-9a-f]{64}$/.test(String(entry?.sha256 ?? ''))) {
      problems.push(`${label}: sha256 必须是 64 位小写十六进制`)
    } else if (seen.has(entry.sha256)) {
      problems.push(`${label}: sha256 与前面的记录重复（同一版原型不得登记两次）`)
    } else {
      seen.add(entry.sha256)
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(entry?.at ?? ''))) {
      problems.push(`${label}: at 必须是 YYYY-MM-DD`)
    }
    if (!String(entry?.summary ?? '').trim()) {
      problems.push(`${label}: summary 不能为空，要写清这一版原型改了什么`)
    }
    if (entry?.kind === 'anchor') continue
    if (entry?.kind !== 'change') {
      problems.push(`${label}: kind 只能是 anchor 或 change`)
      continue
    }
    const backflow = entry?.backflow ?? {}
    for (const key of ['pages', 'docs', 'guards']) {
      if (!Array.isArray(backflow[key]) || backflow[key].length === 0) {
        problems.push(`${label}: backflow.${key} 不能为空，原型变更必须登记回流范围`)
      }
    }
  }
  const latest = entries.at(-1)
  if (latest?.sha256 && latest.sha256 !== currentSha) {
    problems.push(
      `原型指纹与清单不一致：清单记 ${latest.sha256.slice(0, 12)}…，磁盘为 ${currentSha.slice(0, 12)}…`,
    )
  }
  return problems
}


const KB_SCOPE_SELECTOR = /#view-kb(?:-detail)?\b/
const HEX_COLOR = /#[0-9a-fA-F]{3,8}\b/g

/**
 * 纯函数判据：`#view-kb` / `#view-kb-detail` 范围禁止字面色值，颜色一律走语义令牌。
 *
 * 扫描三处：
 *   1. `<style>` 内选择器命中 `#view-kb` / `#view-kb-detail` 的规则声明（含 @media 嵌套）；
 *   2. `#view-kb` / `#view-kb-detail` 两个视图 section 的内联 HTML；
 *   3. 知识库模块脚本 `<script id="kb-module-js">` 内的颜色字面量。
 * 返回违规列表（空数组即通过）。
 */
export function findKbScopeHexLiterals(html) {
  const problems = []
  const text = String(html ?? '')

  const scanHex = (source, label) => {
    const matches = source.match(HEX_COLOR)
    if (!matches) return
    const uniq = [...new Set(matches.map((m) => m.toLowerCase()))]
    problems.push(`${label}: 出现字面色值 ${uniq.join(', ')}（请改用原型语义令牌）`)
  }

  const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')

  const walkCss = (css, parentScoped, label) => {
    let i = 0
    const len = css.length
    while (i < len) {
      // 找到当前规则的 prelude 与 { 之前的文本
      let brace = css.indexOf('{', i)
      if (brace === -1) break
      const closeParen = css.indexOf('}', i)
      if (closeParen !== -1 && closeParen < brace) {
        i = closeParen + 1
        continue
      }
      const prelude = css.slice(i, brace).trim()
      // 匹配成对花括号
      let depth = 1
      let j = brace + 1
      while (j < len && depth > 0) {
        const ch = css[j]
        if (ch === '{') depth += 1
        else if (ch === '}') depth -= 1
        j += 1
      }
      const body = css.slice(brace + 1, j - 1)
      if (prelude.startsWith('@')) {
        if (/^@(media|supports|layer|container)\b/i.test(prelude)) {
          walkCss(body, parentScoped, label)
        }
      } else {
        const scoped = parentScoped || KB_SCOPE_SELECTOR.test(prelude)
        if (scoped) {
          scanHex(body, `${label} 规则「${prelude.replace(/\s+/g, ' ').slice(0, 60)}」`)
        }
      }
      i = j
    }
  }

  const styleBlocks = text.match(/<style[^>]*>[\s\S]*?<\/style>/gi) ?? []
  for (const block of styleBlocks) {
    const css = stripComments(block.replace(/^<style[^>]*>/i, '').replace(/<\/style>$/i, ''))
    walkCss(css, false, '<style>')
  }

  for (const viewId of ['view-kb', 'view-kb-detail']) {
    const re = new RegExp(`<section[^>]*id="${viewId}"[^>]*>[\\s\\S]*?<\\/section>`, 'i')
    const match = text.match(re)
    if (match) scanHex(match[0], `#${viewId} 视图 HTML`)
  }

  const scriptMatch = text.match(/<script[^>]*id="kb-module-js"[^>]*>([\s\S]*?)<\/script>/i)
  if (scriptMatch) scanHex(scriptMatch[1], '知识库模块脚本 #kb-module-js')

  return problems
}

function parseArgs(argv) {
  const argvList = argv.slice(2)
  const accept = argvList.includes('--accept')
  const read = (flag) => {
    const index = argvList.indexOf(flag)
    return index === -1 ? '' : (argvList[index + 1] ?? '')
  }
  const split = (value) =>
    value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  return {
    accept,
    manifestPath: read('--manifest').trim() || MANIFEST_PATH,
    summary: read('--summary').trim(),
    pages: split(read('--pages')),
    docs: split(read('--docs')),
    guards: split(read('--guards')),
  }
}

function main() {
  const args = parseArgs(process.argv)
  const baselineFile = join(REPO, BASELINE_PATH)
  const manifestFile = isAbsolute(args.manifestPath)
    ? args.manifestPath
    : join(REPO, args.manifestPath)
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  const currentSha = sha256OfFile(baselineFile)
  const kbScopeProblems = findKbScopeHexLiterals(readFileSync(baselineFile, 'utf8'))

  if (args.accept) {
    if (kbScopeProblems.length) {
      console.error('知识库范围存在字面色值，不能登记原型指纹：')
      for (const problem of kbScopeProblems) console.error(`  - ${problem}`)
      process.exit(1)
    }
    const missing = []
    if (!args.summary) missing.push('--summary')
    if (args.pages.length === 0) missing.push('--pages')
    if (args.docs.length === 0) missing.push('--docs')
    if (args.guards.length === 0) missing.push('--guards')
    if (missing.length) {
      console.error(`--accept 缺少参数：${missing.join('、')}`)
      process.exit(1)
    }
    manifest.entries.push({
      kind: 'change',
      sha256: currentSha,
      bytes: readFileSync(baselineFile).byteLength,
      at: new Date().toISOString().slice(0, 10),
      summary: args.summary,
      backflow: { pages: args.pages, docs: args.docs, guards: args.guards },
    })
    writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`)
    console.log(`已登记原型变更：${currentSha.slice(0, 12)}…`)
    return
  }

  const problems = [...validatePrototypeBaseline(manifest, currentSha), ...kbScopeProblems]
  if (problems.length === 0) {
    console.log(`原型基线一致：${currentSha.slice(0, 12)}…（${manifest.entries.length} 条记录）`)
    return
  }
  console.error('原型基线检查未通过：')
  for (const problem of problems) console.error(`  - ${problem}`)
  console.error(
    '\n原型变更后先完成回流（实现 / 文档 / 守卫），再登记：\n' +
      '  node scripts/check_prototype_baseline.mjs --accept --summary "改了什么" \\\n' +
      '    --pages "模块/页面" --docs "docs/xxx.md" --guards "lib/xxx_guard.test.ts"',
  )
  process.exit(1)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main()
}
