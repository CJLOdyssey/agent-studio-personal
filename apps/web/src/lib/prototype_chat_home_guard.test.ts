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

  it('输入框采用 RagBase 参考口径：问点什么吧…占位符、3 行 textarea、附件卡在输入框上方', () => {
    expect(chatHome).toContain('placeholder="问点什么吧..."')
    expect(chatHome).toMatch(/id="homeTextarea" rows="3"/)
    expect(chatHome).toMatch(
      /<div class="chat-attach-list" data-chat-attachments><\/div>\s*<div class="input-card">/,
    )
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
    expect(send.indexOf('ico-send')).toBeGreaterThanOrEqual(0)
    expect(send.indexOf('ico-send')).toBeLessThan(send.indexOf('<span>发送</span>'))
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

  it('对话消息参考对齐：用户暖米灰气泡+附件卡+时间，模型无头像、思考块、正文 [n] 标记与底部引用文件卡片', () => {
    expect(styleBlock).toContain('--color-user-bubble: #ece9e2;')
    expect(styleBlock).toMatch(
      /#view-chat \.msg-user \.msg-bubble \{[^}]*background: var\(--color-user-bubble\);[^}]*color: var\(--color-text-primary\)/,
    )
    expect(html).toContain('window.chatAttachCardHtml = chatAttachCardHtml;')
    expect(html).toContain('class="msg-user-atts"')
    expect(html).toContain('class="msg-time"')
    expect(html).toContain('class="msg-thinking-head"')
    expect(html).toContain('class="msg-cite-box"')
    expect(html).toContain('class="msg-cite-ref"')
    expect(html).toContain("renderMarkdown(m.text) + '</div>'")
    expect(html).not.toContain('class="msg-inline-cite"')
    expect(html).not.toContain('<span class="msg-avatar"')
  })

  it('附件与引用文件卡逻辑：上传不设数量上限、状态/异常提示、发送后全部展示附件、编辑保留附件、引用卡桌面 3 / 手机 2 超出 +N 展开', () => {
    expect(html).not.toContain('CHAT_ATTACHMENT_LIMIT')
    expect(html).not.toContain('超出上限已忽略')
    expect(html).toContain("status: 'reading'")
    expect(html).toContain("status: 'onlyName'")
    expect(html).toContain("' · 通用附件 · ' + stateText")
    expect(html).toContain('个同名附件')
    expect(html).toContain('个空文件')
    expect(html).toContain("btn.title = reading ? '附件读取中，请稍候' : '';")
    expect(html).toContain("toast('附件仍在读取中，请稍候')")
    expect(html).not.toContain('.msg-user-atts-toggle')
    expect(html).not.toContain('userAtts.slice(0, 2)')
    expect(html).toContain('userAtts.map(function (att) {')
    expect(html).toContain('function renderMarkdown(src)')
    expect(html).toContain('function renderCitationsHtml(m)')
    expect(html).toContain('function updateCitationLayouts()')
    expect(html).toContain('function toggleCiteFiles(btn)')
    expect(html).toContain('class="msg-cite-box"')
    expect(html).toContain('引用文件 · ')
    expect(html).toContain('class="msg-cite-ref"')
    expect(html).toContain('class="msg-cite-num"')
    expect(html).toContain(
      '.msg-cite-num { flex: none; min-width: 0; padding: 0; border-radius: 0; background: transparent;',
    )
    expect(html).toContain(
      'border-radius: 4px; background: transparent; color: var(--color-text-muted);',
    )
    expect(html).toContain('class="msg-cite-tags"')
    expect(html).toContain('class="msg-cite-more"')
    expect(html).toContain('class="msg-cite-collapse"')
    expect(html).toContain('条引用</span>')
    expect(html).toContain('条上下文</span>')
    expect(html).toContain("citeContexts: 2, citeElapsed: '19.66s'")
    expect(html).toContain("window.matchMedia('(max-width: 640px)').matches) ? 2 : 3;")
    expect(html).toContain('chips.length > limit')
    expect(html).not.toContain('class="msg-inline-cite"')
    expect(html).not.toContain('cite-preview-card')
    expect(html).not.toContain('function citationPreviewHref(c)')
    expect(html).not.toContain('function showCitePreview(tag)')
    expect(html).toContain('const editAtts = Array.isArray(old.atts) ? old.atts.slice() : [];')
    expect(html).toContain('attsSnapshot: editAtts')
  })

  it('智能体思考流以 Claude 为唯一参考：思考摘要条 + 能力盒内思考行与能力调用行交错，不显示第 N 轮/观察或调用计数', () => {
    expect(html).toContain('function renderThinkingFlowHtml(trace)')
    expect(html).toContain('function renderTraceActionHtml(call)')
    expect(html).toContain('function renderThinkRowHtml(step)')
    expect(html).toContain('function toggleThinkRow(btn)')
    expect(html).toContain("kind: 'skill', kindLabel: '技能'")
    expect(html).toContain("icon: 'ico-scroll'")
    expect(html).toContain("icon: 'ico-book-open', name: '产品知识库'")
    expect(html).toContain("icon: 'ico-globe'")
    expect(html).toContain("icon: 'ico-connector'")
    expect(html).toContain('.ico-scroll{--ico:')
    expect(html).toContain('.ico-connector{--ico:')
    expect(html).not.toContain('.ico-project{--ico:')
    expect(html).not.toContain("icon: 'ico-sparkle', name: '需求拆解'")
    expect(html).toContain("kind: 'kb', kindLabel: '知识库'")
    expect(html).toContain("kind: 'tool', kindLabel: '工具'")
    expect(html).toContain("kind: 'mcp', kindLabel: '外部服务'")
    expect(html).toContain("title: '梳理「会员积分兑换」需求并核对规则'")
    expect(html).toContain("lead: '我先用「需求拆解」技能梳理框架，再核对积分规则和项目边界。'")
    expect(html).toContain("thought: '技能框架有了")
    expect(html).toContain("thought: '知识库确认了抵扣上限")
    expect(html).toContain('class="think-flow"')
    expect(html).toContain('class="think-item think-item-thought"')
    expect(html).toContain('class="think-row"')
    expect(html).toContain('class="think-node is-dot"')
    expect(html).toContain('class="msg-thinking-title"')
    expect(html).toContain('class="think-row-meta"')
    expect(html).toContain('trace.steps.map(function (step)')
    expect(html).not.toContain('class="msg-thinking-count"')
    expect(html).not.toContain('class="think-step"')
    expect(html).not.toContain('class="think-text"')
    expect(html).not.toContain('class="trace-round"')
    expect(html).not.toContain('class="trace-obs"')
    expect(html).not.toContain("flow: '思考 → 调用技能 → 观察'")
    expect(html).toContain("kind: '技能', name: sk.id")
    expect(html).toMatch(/#view-chat \.think-flow::before \{[^}]*left: 24px/)
    expect(html).toMatch(/#view-chat \.think-row-label \{[^}]*text-overflow: ellipsis/)
    expect(html).toMatch(/#view-chat \.think-row-main \{[^}]*min-width: 0/)
    expect(html).toMatch(/#view-chat \.trace-detail-val \{[^}]*overflow-wrap: anywhere/)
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
