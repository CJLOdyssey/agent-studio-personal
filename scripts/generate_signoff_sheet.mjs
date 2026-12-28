#!/usr/bin/env node
/**
 * 视觉基线确认清单生成器。
 *
 * 为什么需要它：`signoff_sheet.md` 是人工签署时逐条对照的表，之前是手写的，
 * 重采一次基线后表里的视口与采集日就全部过期——「表说 1280x900、图实际 1440x900」
 * 这种不一致会让人签错东西。表必须从 `manifest.json`（唯一真值）生成。
 *
 * 用法：
 *   node scripts/generate_signoff_sheet.mjs          # 重写 docs/visual_baselines/signoff_sheet.md
 *   node scripts/generate_signoff_sheet.mjs --check  # 只校验，过期即退出码 1
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const REPO = resolve(import.meta.dirname, '..')
const BASE = join(REPO, 'docs/visual_baselines')
const MANIFEST = join(BASE, 'manifest.json')
const SHEET = join(BASE, 'signoff_sheet.md')
const CHECK = process.argv.includes('--check')

/** 每组的覆盖范围（人工撰写的判据说明，不由数据推导） */
const SCOPE_NOTE = {
  feedback_ui: '错误 / 成功 / 加载 / 空态的反馈形态',
  typography: '字号标尺与文字层级在各页面的实际呈现',
  external_standards: '按外部体系判据对齐后的表单、表格、对话框形态',
  composer_attachments: '输入区附件回显、模型与知识库选择的浮层几何',
  state_expression: '禁用原因、骨架、空态与品牌位的状态表达',
  token_scale: '色阶、文字色与状态色在真实页面上的对比度',
  layout_breakpoints: '五档断点下的栅格与溢出',
  floating_overlay: '浮层翻转、贴合与滚动容器内的定位',
  icon_states: '图标静 / 悬停 / 按下三态与配对色',
  copy_noise: '常驻说明文案清理后的页面留白',
  nav_toggle: '侧栏折叠入口与抽屉的桌面 / 窄屏形态',
  components:
    '组件层 Showcase：按钮 / 图标按钮 / 输入框 / 列表项 / 卡片 / 弹窗外壳 / 表格行的组合态与暗色',
}

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
const entries = manifest.entries ?? []
const scopeOf = (path) => path.split('/')[0]
const groups = new Map()
for (const entry of entries) {
  const scope = scopeOf(entry.path)
  if (!groups.has(scope)) groups.set(scope, [])
  groups.get(scope).push(entry)
}

const human = entries.filter((entry) => entry.signature_kind === 'human').length
const signed = entries.filter((entry) => entry.status === 'signed').length
const clipNote = (entry) => (entry.kind === 'clip' ? `裁剪样张 ${entry.crop ?? ''}`.trim() : '')

const lines = [
  '# 视觉基线确认清单',
  '',
  '> 用途：基线的两重确认——人类确认「这张图仍代表当前实现」，机器确认「这张图本身站得住」。',
  '> 发现某条已过期时，指出文件名，按 `docs/ui_system_spec.md` 的口径重采并作废旧条目。',
  '> 本文件由 `scripts/generate_signoff_sheet.mjs` 从 `manifest.json` 生成，手改会在 `--check` 里判红。',
  '',
  `共 ${entries.length} 条、${groups.size} 组。**签署：${manifest.signed_by ?? '未签署'}（${human}/${entries.length} 条 \`signature_kind: human\`，状态 signed ${signed} 条）；清单生成于 ${manifest.generated_at ?? '未知'}**（机器复核报告见 \`machine_check_report.json\`）。`,
  '',
  '| 组 | 条数 | 覆盖内容 |',
  '|---|---|---|',
  ...[...groups.entries()].map(
    ([scope, list]) => `| \`${scope}\` | ${list.length} | ${SCOPE_NOTE[scope] ?? ''} |`,
  ),
  '',
]

for (const [scope, list] of groups) {
  lines.push(`## ${scope}（${list.length} 条）`, '')
  lines.push('| 文件 | 视口 | 主题 | 采集日 | 备注 |', '|---|---|---|---|---|')
  for (const entry of list) {
    const name = entry.path.slice(scope.length + 1)
    lines.push(
      `| \`${name}\` | ${entry.viewport} | ${entry.theme} | ${entry.captured_at} | ${clipNote(entry)} |`,
    )
  }
  lines.push('')
}

const output = `${lines.join('\n')}\n`
if (CHECK) {
  const current = readFileSync(SHEET, 'utf8')
  if (current !== output) {
    console.error('确认清单与 manifest 不一致，请运行 node scripts/generate_signoff_sheet.mjs')
    process.exit(1)
  }
  console.log(`确认清单与 manifest 一致：${entries.length} 条`)
} else {
  writeFileSync(SHEET, output)
  console.log(`确认清单已重写：${entries.length} 条、${groups.size} 组`)
}
