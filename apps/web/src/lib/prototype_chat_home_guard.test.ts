// @vitest-environment node
/**
 * 原型首页（对话空态）对齐守卫。
 *
 * 原型 `docs/prototype/prototype_baseline.html` 的首页要一直对齐生产实现
 * `apps/web/src/features/chat/chat_page.module.css` / `chat_composer.tsx`：
 * - 品牌图形标必须直接引用验收过的品牌位图（与 public/brand 下的 PNG 逐字节一致），禁止自绘；
 * - 问候语为生产静态文案，无闪烁光标、无副标题；
 * - 输入区为生产几何（textarea 占位符/行数、工具条内「＋ → 模型 → 发送」顺序、发送图标在文字前）。
 * 这里把上述契约钉住，防止后续改动把已对齐的首页再改回去。
 */
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { BRAND_GLYPH } from './brand'

const REPO = resolve(__dirname, '../../../..')
const html = readFileSync(join(REPO, 'docs/prototype/prototype_baseline.html'), 'utf8')
// 品牌资产路径与指纹只认 lib/brand.ts 的常量，不在守卫里另写字面量
const glyphBytes = readFileSync(join(REPO, 'apps/web/public', BRAND_GLYPH.light.src))
const glyphBase64 = glyphBytes.toString('base64')

const chatHome = html.slice(
  html.indexOf('<div class="home show" id="chatHome">'),
  html.indexOf('id="chatThread"'),
)
const styleBlock = html.slice(0, html.indexOf('</style>'))

describe('prototype chat home mirrors production', () => {
  it('首页大图标是验收过的品牌位图（40×40，与 public/brand 下 PNG 逐字节一致），不再自绘', () => {
    expect(createHash('sha256').update(glyphBytes).digest('hex')).toBe(BRAND_GLYPH.light.sha256)
    expect(chatHome).toContain(`class="home-logo-glyph" src="data:image/png;base64,${glyphBase64}"`)
    expect(chatHome).toContain('width="40" height="40"')
    // 72×72 圆角 20 浅蓝底块
    expect(styleBlock).toMatch(
      /#view-chat \.home-logo-box \{[^}]*width: 72px; height: 72px;[^}]*border-radius: 20px;/,
    )
  })

  it('问候语为生产静态文案：无闪烁光标、无副标题', () => {
    expect(chatHome).not.toContain('greetingCaret')
    expect(chatHome).not.toContain('home-subtitle')
    expect(chatHome).toMatch(/<h1 class="greeting" id="greetingText"><\/h1>/)
    expect(html).toContain("return '上午好，想做点什么？'")
    expect(html).toContain("return '晚上好，想做点什么？'")
  })

  it('输入框沿用生产占位符与 3 行 textarea', () => {
    expect(chatHome).toContain('placeholder="输入你的问题，或添加文本/代码附件一起分析…"')
    expect(chatHome).toMatch(/id="homeTextarea" rows="3"/)
  })

  it('工具条顺序与生产一致：＋ 在左组，模型选择与发送在右组，发送图标在文字前', () => {
    const toolbar = chatHome.slice(chatHome.indexOf('<div class="input-toolbar">'))
    const iAttach = toolbar.indexOf('class="attach-btn"')
    const iRight = toolbar.indexOf('class="toolbar-right"')
    const iModel = toolbar.indexOf('class="model-select"')
    const iSend = toolbar.indexOf('class="send-btn"')
    expect(iAttach).toBeGreaterThanOrEqual(0)
    expect(iAttach).toBeLessThan(iRight)
    expect(iRight).toBeLessThan(iModel)
    expect(iModel).toBeLessThan(iSend)
    const send = toolbar.slice(iSend, toolbar.indexOf('</button>', iSend))
    expect(send.indexOf('<svg')).toBeLessThan(send.indexOf('<span>发送</span>'))
  })

  it('输入区几何取自生产实测值', () => {
    expect(styleBlock).toMatch(/#view-chat \.greeting \{[^}]*font-size: 28px; line-height: 35px;/)
    expect(styleBlock).toMatch(
      /#view-chat \.input-textarea \{[^}]*min-height: 84px;[^}]*padding: 12px 16px 8px;[^}]*font-size: 14px; line-height: 1.6;/,
    )
    expect(styleBlock).toMatch(
      /#view-chat \.input-card \{[^}]*border: 1px solid var\(--color-border\); border-radius: 16px;/,
    )
    expect(styleBlock).toMatch(/#view-chat \.input-toolbar \{[^}]*padding: 6px 12px 8px;/)
    expect(styleBlock).toMatch(
      /#view-chat \.attach-btn \{[^}]*width: 32px; height: 32px;[^}]*border: 0; border-radius: 8px; background: transparent;/,
    )
    expect(styleBlock).toMatch(
      /#view-chat \.send-btn \{[^}]*min-height: 36px; padding: 0 16px;[^}]*border-radius: 10px; font-size: 14px; font-weight: 600;/,
    )
  })

  it('侧栏最近对话区为生产扁平列表（无日期分组标签、无置顶徽标），操作为 ⋯ 菜单', () => {
    const render = html.slice(
      html.indexOf('function renderConvList()'),
      html.indexOf('/* ===== 对话区 ===== */'),
    )
    expect(render).not.toContain('conv-group-label')
    expect(render).not.toContain('conv-pin')
    expect(render).toContain('class="conv-more-btn"')
    expect(render).toContain('class="conv-menu"')
    expect(render).toContain('const sub = wsConvTimeLabel(c.updatedAt);')
    expect(render).not.toContain('条消息')
    expect(render).toContain("'查看全部对话（' + convs.length + '）'")
    expect(styleBlock).toMatch(/\.side-scroll > nav \{[^}]*gap: 2px;/)
    expect(styleBlock).toMatch(/\.side-scroll > \.conv-search-wrap \{[^}]*margin-top: 16px;/)
  })
})
