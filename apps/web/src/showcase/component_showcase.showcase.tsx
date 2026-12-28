import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'
import { page } from 'vitest/browser'
import type { KnowledgeBase } from '../api/api_types'
import '../styles/tokens.css'
import '../styles/base.css'
import ui from '../components/ui/ui.module.css'
import chatStyles from '../features/chat/chat_page.module.css'
import kbStyles from '../features/knowledge/knowledge.module.css'
import modelsStyles from '../features/models/models_page.module.css'
import { Icon } from '../components/ui/icon'
import { KbCard } from '../features/knowledge/kb_card'
import { KbCheck, type KbMenuItem } from '../features/knowledge/kb_controls'
import { ICON_SIZE } from '../lib/icon_size'
import { cn } from '../lib/cn'
import { ShowcaseBoard, ShowcaseCell } from './showcase_board'
import { DocTableRow, ModalShell, NotificationRow, type DocRowSpec } from './showcase_specimens'
import {
  computedStyle,
  forcePseudoStates,
  resolveCssColor,
  resolveTokenColor,
} from './showcase_states'
import showcaseStyles from './showcase.module.css'

afterEach(() => {
  cleanup()
  document.documentElement.removeAttribute('data-theme')
})

/** 等字体就绪后截「展示板」这一块（1440×900 CSS 像素，@2x = 2880×1800）。 */
async function snap(name: string) {
  await document.fonts.ready
  await expect.element(page.getByTestId('showcase-board')).toMatchScreenshot(name)
}

const KB_MENU: KbMenuItem[] = [
  { key: 'edit', label: '编辑信息', onSelect: () => undefined },
  { key: 'move', label: '移动', onSelect: () => undefined },
  { key: 'delete', label: '删除', danger: true, onSelect: () => undefined },
]

function makeKb(overrides: Partial<KnowledgeBase> & { id: string; name: string }): KnowledgeBase {
  return {
    embedding_model_id: 'emb-1',
    status: 'ready',
    description: '收集产品手册、接口文档与常见问题，供客服与研发问答时引用。',
    agent_count: 3,
    updated_at: '2026-12-28T09:30:00+08:00',
    ...overrides,
  }
}

function renderKb(id: string, kb: KnowledgeBase, selecting = false, selected = false) {
  return (
    <div id={id}>
      <KbCard
        kb={kb}
        selecting={selecting}
        selected={selected}
        menuItems={KB_MENU}
        onOpen={() => undefined}
        onToggleSelect={() => undefined}
      />
    </div>
  )
}

describe('组件层 Showcase', () => {
  test('01 按钮 · 变体与尺寸', async () => {
    render(
      <ShowcaseBoard
        index={1}
        title="按钮 · 变体与尺寸"
        subtitle="主 / 次 / 幽灵 / 强调描边 / 危险实底 / 危险文字 / 小号 / 整宽 / 禁用 共 9 种变体同屏"
      >
        <ShowcaseCell label="主按钮" hint="btnPrimary">
          <button type="button" id="btn-primary" className={cn(ui.btn, ui.btnPrimary)}>
            新建知识库
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="次按钮" hint="btn">
          <button type="button" className={ui.btn}>
            取消
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="幽灵按钮" hint="btnGhost">
          <button type="button" className={cn(ui.btn, ui.btnGhost)}>
            测试连接
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="强调描边" hint="btnOutline">
          <button type="button" className={cn(ui.btn, ui.btnOutline)}>
            导入文件
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="危险实底" hint="btnDanger">
          <button type="button" className={cn(ui.btn, ui.btnDanger)}>
            删除项目
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="危险文字" hint="btnDangerLink">
          <button type="button" className={cn(ui.btn, ui.btnDangerLink)}>
            移除
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="小号主按钮" hint="btnSm + icon-sm">
          <button type="button" className={cn(ui.btn, ui.btnPrimary, ui.btnSm)}>
            <Icon name="plus" size={ICON_SIZE.sm} />
            新建
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="整宽按钮" hint="btnBlock">
          <button type="button" className={cn(ui.btn, ui.btnBlock)}>
            保存并继续
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="禁用主按钮" hint="btnPrimary:disabled">
          <button type="button" id="btn-disabled" className={cn(ui.btn, ui.btnPrimary)} disabled>
            部署中…
          </button>
        </ShowcaseCell>
      </ShowcaseBoard>,
    )
    expect(computedStyle('#btn-primary').backgroundColor).toBe(
      resolveTokenColor('--as-color-accent-solid'),
    )
    expect(computedStyle('#btn-disabled').opacity).toBe('0.55')
    expect((document.querySelector('#btn-disabled') as HTMLButtonElement).disabled).toBe(true)
    await snap('button_variants')
  })

  test('02 按钮 · 交互态', async () => {
    render(
      <ShowcaseBoard
        index={2}
        title="按钮 · 交互态"
        subtitle="悬停 / 按下 / 聚焦 / 禁用 / 展开 逐态对照：主按钮、次按钮、幽灵按钮"
      >
        <ShowcaseCell label="主按钮 · 默认" hint="accent-solid">
          <button type="button" className={cn(ui.btn, ui.btnPrimary)}>
            保存配置
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="主按钮 · 悬停" hint=":hover → accent-solid-hover">
          <button type="button" id="btn-p-hover" className={cn(ui.btn, ui.btnPrimary)}>
            保存配置
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="主按钮 · 按下" hint=":active → accent-solid-pressed">
          <button type="button" id="btn-p-active" className={cn(ui.btn, ui.btnPrimary)}>
            保存配置
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="主按钮 · 聚焦" hint=":focus-visible → focus-ring">
          <button type="button" id="btn-p-focus" className={cn(ui.btn, ui.btnPrimary)}>
            保存配置
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="主按钮 · 禁用" hint=":disabled → opacity 0.55">
          <button type="button" id="btn-p-disabled" className={cn(ui.btn, ui.btnPrimary)} disabled>
            提交中…
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="次按钮 · 悬停" hint=":hover → surface-hover">
          <button type="button" id="btn-s-hover" className={ui.btn}>
            取消
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="次按钮 · 聚焦" hint=":focus-visible → focus-ring">
          <button type="button" id="btn-s-focus" className={ui.btn}>
            取消
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="次按钮 · 禁用" hint=":disabled → opacity 0.55">
          <button type="button" id="btn-s-disabled" className={ui.btn} disabled>
            取消
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="幽灵按钮 · 展开" hint="aria-expanded=true → surface-hover">
          <button
            type="button"
            id="btn-g-expanded"
            className={cn(ui.btn, ui.btnGhost)}
            aria-expanded="true"
          >
            更多操作
          </button>
        </ShowcaseCell>
      </ShowcaseBoard>,
    )
    await forcePseudoStates([
      { selector: '#btn-p-hover', states: ['hover'] },
      { selector: '#btn-p-active', states: ['active'] },
      { selector: '#btn-p-focus', states: ['focus-visible'] },
      { selector: '#btn-s-hover', states: ['hover'] },
      { selector: '#btn-s-focus', states: ['focus-visible'] },
    ])
    expect(computedStyle('#btn-p-hover').backgroundColor).toBe(
      resolveTokenColor('--as-color-accent-solid-hover'),
    )
    expect(computedStyle('#btn-p-active').backgroundColor).toBe(
      resolveTokenColor('--as-color-accent-solid-pressed'),
    )
    expect(computedStyle('#btn-p-focus').boxShadow).toContain(resolveTokenColor('--as-focus-color'))
    expect(computedStyle('#btn-s-hover').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-hover'),
    )
    expect(computedStyle('#btn-s-focus').boxShadow).toContain(resolveTokenColor('--as-focus-color'))
    expect(computedStyle('#btn-g-expanded').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-hover'),
    )
    expect(computedStyle('#btn-g-expanded').color).toBe(
      resolveTokenColor('--as-color-text-primary'),
    )
    expect(computedStyle('#btn-p-disabled').opacity).toBe('0.55')
    expect((document.querySelector('#btn-p-disabled') as HTMLButtonElement).disabled).toBe(true)
    await snap('button_states')
  })

  test('03 图标按钮 · 六态与描边变体', async () => {
    render(
      <ShowcaseBoard
        index={3}
        title="图标按钮 · 六态与描边变体"
        subtitle="静 / 悬停 / 按下 / 展开 / 选中 / 禁用，以及 outlined 变体（输入区「+」同款）"
      >
        <ShowcaseCell label="静" hint="transparent · icon-muted">
          <button type="button" id="ic-idle" className={ui.btnIcon} aria-label="更多操作">
            <Icon name="more" size={ICON_SIZE.md} />
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="悬停" hint=":hover → surface-hover · icon-default">
          <button type="button" id="ic-hover" className={ui.btnIcon} aria-label="更多操作">
            <Icon name="more" size={ICON_SIZE.md} />
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="按下" hint=":active → surface-pressed · icon-default">
          <button type="button" id="ic-active" className={ui.btnIcon} aria-label="更多操作">
            <Icon name="more" size={ICON_SIZE.md} />
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="展开" hint="aria-expanded=true → surface-hover">
          <button
            type="button"
            id="ic-expanded"
            className={ui.btnIcon}
            aria-label="更多操作"
            aria-expanded="true"
          >
            <Icon name="more" size={ICON_SIZE.md} />
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="选中" hint="aria-pressed=true → accent-soft · accent">
          <button
            type="button"
            id="ic-pressed"
            className={ui.btnIcon}
            aria-label="固定到侧栏"
            aria-pressed="true"
          >
            <Icon name="spark" size={ICON_SIZE.md} />
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="禁用" hint=":disabled → icon-disabled，不灰化">
          <button
            type="button"
            id="ic-disabled"
            className={ui.btnIcon}
            aria-label="更多操作"
            disabled
          >
            <Icon name="more" size={ICON_SIZE.md} />
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="outlined · 静" hint="attachTrigger → surface-card + border">
          <button
            type="button"
            id="ic-attach-idle"
            className={chatStyles.attachTrigger}
            aria-label="添加附件"
          >
            <Icon name="plus" size={ICON_SIZE.md} />
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="outlined · 悬停" hint=":hover → surface-hover">
          <button
            type="button"
            id="ic-attach-hover"
            className={chatStyles.attachTrigger}
            aria-label="添加附件"
          >
            <Icon name="plus" size={ICON_SIZE.md} />
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="outlined · 禁用" hint=":disabled → icon-disabled，保持白底描边">
          <button
            type="button"
            id="ic-attach-disabled"
            className={chatStyles.attachTrigger}
            aria-label="添加附件"
            disabled
          >
            <Icon name="plus" size={ICON_SIZE.md} />
          </button>
        </ShowcaseCell>
      </ShowcaseBoard>,
    )
    await forcePseudoStates([
      { selector: '#ic-hover', states: ['hover'] },
      { selector: '#ic-active', states: ['active'] },
      { selector: '#ic-attach-hover', states: ['hover'] },
    ])
    expect(computedStyle('#ic-idle').color).toBe(resolveTokenColor('--as-color-icon-muted'))
    expect(computedStyle('#ic-idle').backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(computedStyle('#ic-hover').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-hover'),
    )
    expect(computedStyle('#ic-hover').color).toBe(resolveTokenColor('--as-color-icon-default'))
    expect(computedStyle('#ic-active').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-pressed'),
    )
    expect(computedStyle('#ic-expanded').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-hover'),
    )
    expect(computedStyle('#ic-pressed').backgroundColor).toBe(
      resolveTokenColor('--as-color-accent-soft'),
    )
    expect(computedStyle('#ic-pressed').color).toBe(resolveTokenColor('--as-color-accent'))
    expect(computedStyle('#ic-disabled').color).toBe(resolveTokenColor('--as-color-icon-disabled'))
    expect(computedStyle('#ic-disabled').opacity).toBe('1')
    expect(computedStyle('#ic-attach-idle').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-card'),
    )
    expect(computedStyle('#ic-attach-idle').borderTopColor).toBe(
      resolveTokenColor('--as-color-border'),
    )
    expect(computedStyle('#ic-attach-hover').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-hover'),
    )
    expect(computedStyle('#ic-attach-disabled').color).toBe(
      resolveTokenColor('--as-color-icon-disabled'),
    )
    await snap('icon_button_states')
  })

  test('04 输入框 · 单行与校验', async () => {
    render(
      <ShowcaseBoard
        index={4}
        title="输入框 · 单行与校验"
        subtitle="默认 / 占位 / 悬停 / 聚焦 / 已填写 / 字段错误 / 只读 / 等宽 / 禁用"
      >
        <ShowcaseCell label="默认 · 空值" hint="input">
          <div className={showcaseStyles.field}>
            <input className={ui.input} aria-label="名称（空值）" />
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="占位" hint="::placeholder → text-placeholder">
          <div className={showcaseStyles.field}>
            <input className={ui.input} placeholder="给知识库取一个名字" aria-label="知识库名称" />
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="悬停" hint=":hover → border">
          <div className={showcaseStyles.field}>
            <input
              id="input-hover"
              className={ui.input}
              defaultValue="产品知识库"
              aria-label="知识库名称"
            />
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="聚焦" hint=":focus → accent 描边 + accent-soft 光环">
          <div className={showcaseStyles.field}>
            <input
              id="input-focus"
              className={ui.input}
              defaultValue="产品知识库"
              aria-label="知识库名称"
            />
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="已填写" hint="input">
          <div className={showcaseStyles.field}>
            <input
              className={ui.input}
              defaultValue="text-embedding-3-large"
              aria-label="嵌入模型"
            />
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="字段错误" hint="inputError + aria-invalid + error">
          <div className={showcaseStyles.field}>
            <input
              id="input-error"
              className={cn(ui.input, ui.inputError)}
              defaultValue="产品知识库"
              aria-label="知识库名称"
              aria-invalid="true"
            />
            <p className={ui.error} role="alert">
              名称已存在，请换一个名称
            </p>
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="只读" hint="readonly → surface-raised">
          <div className={showcaseStyles.field}>
            <input
              id="input-readonly"
              className={cn(ui.input, ui.readonly)}
              defaultValue="text-embedding-3-large"
              aria-label="嵌入模型（只读）"
              readOnly
            />
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="等宽" hint="mono → base URL">
          <div className={showcaseStyles.field}>
            <input
              className={cn(ui.input, ui.mono)}
              defaultValue="https://api.example.com/v1"
              aria-label="接口地址"
            />
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="禁用" hint="disabled">
          <div className={showcaseStyles.field}>
            <input
              id="input-disabled"
              className={ui.input}
              defaultValue="不可编辑"
              aria-label="名称（禁用）"
              disabled
            />
          </div>
        </ShowcaseCell>
      </ShowcaseBoard>,
    )
    await forcePseudoStates([
      { selector: '#input-hover', states: ['hover'] },
      { selector: '#input-focus', states: ['focus'] },
    ])
    expect(computedStyle('#input-hover').borderTopColor).toBe(
      resolveTokenColor('--as-color-border'),
    )
    expect(computedStyle('#input-focus').borderTopColor).toBe(
      resolveTokenColor('--as-color-accent'),
    )
    expect(computedStyle('#input-focus').boxShadow).toContain(
      resolveTokenColor('--as-color-accent-soft'),
    )
    expect(computedStyle('#input-error').borderTopColor).toBe(
      resolveTokenColor('--as-color-danger-text'),
    )
    expect(computedStyle('#input-readonly').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-raised'),
    )
    expect((document.querySelector('#input-disabled') as HTMLInputElement).disabled).toBe(true)
    await snap('input_states')
  })

  test('05 输入框 · 多行、选择与表单级错误', async () => {
    render(
      <ShowcaseBoard
        index={5}
        title="输入框 · 多行、选择与表单级错误"
        subtitle="多行文本 / 下拉选择 各三态，完整字段两态，以及表单顶部错误块"
      >
        <ShowcaseCell label="多行 · 默认" hint="textarea">
          <div className={showcaseStyles.field}>
            <textarea
              className={ui.textarea}
              placeholder="补充这个知识库的用途和范围"
              aria-label="描述"
            />
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="多行 · 聚焦" hint=":focus → accent 描边">
          <div className={showcaseStyles.field}>
            <textarea
              id="textarea-focus"
              className={ui.textarea}
              defaultValue="用于客服问答与研发检索"
              aria-label="描述"
            />
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="多行 · 错误" hint="inputError">
          <div className={showcaseStyles.field}>
            <textarea
              className={cn(ui.textarea, ui.inputError)}
              defaultValue="描述过长"
              aria-label="描述（错误）"
              aria-invalid="true"
            />
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="选择 · 默认" hint="select">
          <div className={showcaseStyles.field}>
            <select className={ui.select} aria-label="处理模式" defaultValue="chunk">
              <option value="chunk">分块存储</option>
              <option value="qa">问答对提取</option>
            </select>
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="选择 · 聚焦" hint=":focus → accent 描边 + 光环">
          <div className={showcaseStyles.field}>
            <select
              id="select-focus"
              className={ui.select}
              aria-label="处理模式"
              defaultValue="chunk"
            >
              <option value="chunk">分块存储</option>
              <option value="qa">问答对提取</option>
            </select>
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="选择 · 禁用" hint=":disabled">
          <div className={showcaseStyles.field}>
            <select
              id="select-disabled"
              className={ui.select}
              aria-label="处理模式（禁用）"
              disabled
            >
              <option>分块存储</option>
            </select>
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="完整字段 · 提示" hint="label + required + hint" column>
          <div className={ui.field}>
            <label className={ui.label} htmlFor="field-basic">
              知识库名称
              <span className={ui.required}>*</span>
            </label>
            <input id="field-basic" className={ui.input} placeholder="给知识库取一个名字" />
            <p className={ui.hint}>展示在知识库列表与引用来源中，最多 30 个字</p>
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="完整字段 · 错误" hint="aria-describedby 指向 error" column>
          <div className={ui.field}>
            <label className={ui.label} htmlFor="field-error">
              知识库名称
              <span className={ui.required}>*</span>
            </label>
            <input
              id="field-error"
              className={cn(ui.input, ui.inputError)}
              defaultValue="产品知识库"
              aria-invalid="true"
              aria-describedby="field-error-msg"
            />
            <p id="field-error-msg" className={ui.error} role="alert">
              名称已存在，请换一个名称
            </p>
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="表单级错误" hint="formError · role=alert">
          <p id="form-error" className={ui.formError} role="alert">
            <Icon name="alert" size={ICON_SIZE.sm} />
            保存失败：名称已被占用，请换一个名称后重试
          </p>
        </ShowcaseCell>
      </ShowcaseBoard>,
    )
    await forcePseudoStates([
      { selector: '#textarea-focus', states: ['focus'] },
      { selector: '#select-focus', states: ['focus'] },
    ])
    expect(computedStyle('#textarea-focus').borderTopColor).toBe(
      resolveTokenColor('--as-color-accent'),
    )
    expect(computedStyle('#textarea-focus').boxShadow).toContain(
      resolveTokenColor('--as-color-accent-soft'),
    )
    expect(computedStyle('#select-focus').borderTopColor).toBe(
      resolveTokenColor('--as-color-accent'),
    )
    expect((document.querySelector('#select-disabled') as HTMLSelectElement).disabled).toBe(true)
    const errorInput = document.querySelector('#field-error') as HTMLInputElement
    expect(errorInput.getAttribute('aria-invalid')).toBe('true')
    expect(
      document.getElementById(errorInput.getAttribute('aria-describedby') ?? ''),
    ).not.toBeNull()
    expect(document.querySelector('#form-error')?.getAttribute('role')).toBe('alert')
    await snap('input_families')
  })

  test('06 列表项 · 消息条目', async () => {
    render(
      <ShowcaseBoard
        index={6}
        title="列表项 · 消息条目"
        subtitle="与消息中心条目同结构：静 / 未读 / 悬停 / 未读悬停 / 目标已删除 / 处理中 / 长文本 / 聚焦 / 危险消息"
      >
        <ShowcaseCell label="已读 · 静" hint="transparent">
          <NotificationRow
            id="list-read"
            tone="info"
            title="知识库重建完成"
            body="「产品知识库」已重建索引，共 128 个分段。"
            time="12-28 09:30"
          />
        </ShowcaseCell>
        <ShowcaseCell label="未读 · 静" hint="itemUnread → accent-soft">
          <NotificationRow
            id="list-unread"
            tone="success"
            title="导出完成"
            body="用量记录已导出为 CSV，可前往下载中心查看。"
            time="12-28 09:12"
            unread
          />
        </ShowcaseCell>
        <ShowcaseCell label="已读 · 悬停" hint=":hover → surface-hover">
          <NotificationRow
            id="list-read-hover"
            tone="info"
            title="密钥已更新"
            body="供应商 DeepSeek 的 API Key 更新成功。"
            time="12-27 18:40"
          />
        </ShowcaseCell>
        <ShowcaseCell label="未读 · 悬停" hint=":hover → accent-soft 78% 混 surface-hover">
          <NotificationRow
            id="list-unread-hover"
            tone="success"
            title="定时任务已完成"
            body="「每日简报」已生成成果并归档。"
            time="12-27 17:05"
            unread
          />
        </ShowcaseCell>
        <ShowcaseCell label="目标已删除" hint="itemDeleted → text-muted">
          <NotificationRow
            id="list-deleted"
            tone="info"
            title="关联对话已删除"
            body="通知指向的对话已被清理，详情不可查看。"
            time="12-27 10:20"
            deleted
          />
        </ShowcaseCell>
        <ShowcaseCell label="处理中 · 禁用" hint=":disabled → cursor wait">
          <NotificationRow
            id="list-pending"
            tone="warning"
            title="预算已用 80%"
            body="本月模型调用预算达到提醒阈值。"
            time="12-26 22:15"
            unread
            disabled
            pending
          />
        </ShowcaseCell>
        <ShowcaseCell label="长文本" hint="overflow-wrap: anywhere">
          <NotificationRow
            id="list-long"
            tone="danger"
            title="这是一个非常长的通知标题用来验证列表项在窄容器里标题与正文自动换行不会撑破卡片宽度"
            body="解析 2026年第四季度产品规划与预算汇总表_最终修订版_v12.pdf 时失败：文件包含 2 万页扫描件，超出单文件 500 页上限，请拆分后重新上传。"
            time="12-26 14:08"
          />
        </ShowcaseCell>
        <ShowcaseCell label="键盘聚焦" hint=":focus-visible → accent outline">
          <NotificationRow
            id="list-focus"
            tone="info"
            title="新成员加入项目"
            body="成员 林晓 加入了项目「智能客服改版」。"
            time="12-25 16:30"
          />
        </ShowcaseCell>
        <ShowcaseCell label="危险消息 · 未读" hint="toneDanger + itemUnread">
          <NotificationRow
            id="list-danger"
            tone="danger"
            title="知识库解析失败"
            body="「售后问答库」的 3 个文件解析失败，请查看原因。"
            time="12-25 11:02"
            unread
          />
        </ShowcaseCell>
      </ShowcaseBoard>,
    )
    await forcePseudoStates([
      { selector: '#list-read-hover', states: ['hover'] },
      { selector: '#list-unread-hover', states: ['hover'] },
      { selector: '#list-focus', states: ['focus-visible'] },
    ])
    expect(computedStyle('#list-read').backgroundColor).toBe('rgba(0, 0, 0, 0)')
    expect(computedStyle('#list-unread').backgroundColor).toBe(
      resolveTokenColor('--as-color-accent-soft'),
    )
    expect(computedStyle('#list-read-hover').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-hover'),
    )
    expect(computedStyle('#list-unread-hover').backgroundColor).toBe(
      resolveCssColor(
        'color-mix(in srgb, var(--as-color-accent-soft) 78%, var(--as-color-surface-hover))',
      ),
    )
    expect(computedStyle('#list-focus').outlineStyle).toBe('solid')
    expect(computedStyle('#list-focus').outlineColor).toBe(resolveTokenColor('--as-color-accent'))
    expect((document.querySelector('#list-pending') as HTMLButtonElement).disabled).toBe(true)
    await snap('list_item_states')
  })

  test('07 卡片 · 知识库卡片', async () => {
    const baseKb = makeKb({ id: 'kb-1', name: '产品知识库' })
    render(
      <ShowcaseBoard
        index={7}
        title="卡片 · 知识库卡片"
        subtitle="真实 KbCard：默认 / 悬停 / 聚焦 / 选择态 / 已选 / 长描述 / 空描述 / 长名称 / 已选悬停"
      >
        <ShowcaseCell
          label="默认"
          hint="surface-card + border"
          stageClassName={showcaseStyles.cardStage}
        >
          {renderKb('card-default', baseKb)}
        </ShowcaseCell>
        <ShowcaseCell
          label="悬停"
          hint=":hover → accent-border + shadow-md"
          stageClassName={showcaseStyles.cardStage}
        >
          {renderKb('card-hover', baseKb)}
        </ShowcaseCell>
        <ShowcaseCell
          label="键盘聚焦"
          hint="kbCardHit:focus-visible → focus-ring"
          stageClassName={showcaseStyles.cardStage}
        >
          {renderKb('card-focus', baseKb)}
        </ShowcaseCell>
        <ShowcaseCell
          label="选择态 · 未选"
          hint="selecting · checkbox 未勾选"
          stageClassName={showcaseStyles.cardStage}
        >
          {renderKb('card-selecting', baseKb, true, false)}
        </ShowcaseCell>
        <ShowcaseCell
          label="选择态 · 已选"
          hint="kbCardSelected → accent-soft"
          stageClassName={showcaseStyles.cardStage}
        >
          {renderKb('card-selected', baseKb, true, true)}
        </ShowcaseCell>
        <ShowcaseCell
          label="长描述"
          hint="-webkit-line-clamp: 3"
          stageClassName={showcaseStyles.cardStage}
        >
          {renderKb(
            'card-long-desc',
            makeKb({
              id: 'kb-2',
              name: '客服问答库',
              description:
                '汇总客服团队近两年沉淀的常见问题、退换货政策、发票与保修说明。内容按产品线分组，每条问题都附有标准话术与升级路径，供一线客服在对话中直接引用；同时作为新员工培训的指定参考资料，每月由质检小组复核一次。',
            }),
          )}
        </ShowcaseCell>
        <ShowcaseCell
          label="空描述"
          hint="description 为空 → 暂无描述"
          stageClassName={showcaseStyles.cardStage}
        >
          {renderKb('card-empty-desc', makeKb({ id: 'kb-3', name: '临时资料', description: null }))}
        </ShowcaseCell>
        <ShowcaseCell label="长名称" hint="单行省略" stageClassName={showcaseStyles.cardStage}>
          {renderKb(
            'card-long-name',
            makeKb({ id: 'kb-4', name: '2026年第四季度产品规划与预算汇总资料知识库（含附件）' }),
          )}
        </ShowcaseCell>
        <ShowcaseCell
          label="已选 · 悬停"
          hint="selected + :hover → accent-border"
          stageClassName={showcaseStyles.cardStage}
        >
          {renderKb('card-selected-hover', baseKb, true, true)}
        </ShowcaseCell>
      </ShowcaseBoard>,
    )
    await forcePseudoStates([
      { selector: '#card-hover article', states: ['hover'] },
      {
        selector: '#card-focus article button[aria-label^="打开知识库"]',
        states: ['focus-visible'],
      },
      { selector: '#card-selected-hover article', states: ['hover'] },
    ])
    expect(computedStyle('#card-default article').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-card'),
    )
    expect(computedStyle('#card-default article').borderTopColor).toBe(
      resolveTokenColor('--as-color-border'),
    )
    expect(computedStyle('#card-hover article').borderTopColor).toBe(
      resolveTokenColor('--as-color-accent-border'),
    )
    expect(computedStyle('#card-hover button[aria-label^="更多操作"]').opacity).toBe('1')
    expect(
      computedStyle('#card-focus article button[aria-label^="打开知识库"]').boxShadow,
    ).toContain(resolveTokenColor('--as-focus-color'))
    expect(computedStyle('#card-selected article').backgroundColor).toBe(
      resolveTokenColor('--as-color-accent-soft'),
    )
    expect(
      document.querySelector('#card-selecting [role="checkbox"]')?.getAttribute('aria-checked'),
    ).toBe('false')
    expect(computedStyle('#card-selected-hover article').borderTopColor).toBe(
      resolveTokenColor('--as-color-accent-border'),
    )
    await snap('card_states')
  })

  test('08 弹窗外壳 · 档位与变体', async () => {
    render(
      <ShowcaseBoard
        index={8}
        title="弹窗外壳 · 档位与变体"
        subtitle="与 Modal 同结构同 class：标准（带描述）/ 小号危险确认 / 无分隔线 / 忙碌 / 大号 五态"
        layout="gridTwoAuto"
      >
        <ShowcaseCell label="标准 · md 620" hint="带描述 + 分隔线 + 页脚" compact>
          <ModalShell
            title="编辑知识库"
            description="名称与描述会立即展示给团队成员。"
            footer={
              <>
                <button type="button" className={ui.btn}>
                  取消
                </button>
                <button type="button" className={cn(ui.btn, ui.btnPrimary)}>
                  保存
                </button>
              </>
            }
          />
        </ShowcaseCell>
        <ShowcaseCell label="小号 · sm 440" hint="危险确认：危险实底按钮" compact>
          <ModalShell
            size="sm"
            title="删除知识库？"
            description="将同时删除 3 个文件与 128 个分段，此操作不可恢复。"
            footer={
              <>
                <button type="button" className={ui.btn}>
                  取消
                </button>
                <button type="button" className={cn(ui.btn, ui.btnDanger)}>
                  删除知识库
                </button>
              </>
            }
          />
        </ShowcaseCell>
        <ShowcaseCell label="无分隔线" hint="dividers=false → headerNoRule + footerNoRule" compact>
          <ModalShell
            id="modal-plain"
            title="选择嵌入模型"
            dividers={false}
            footer={
              <>
                <button type="button" className={cn(ui.btn, ui.btnSm)}>
                  取消
                </button>
                <button type="button" className={cn(ui.btn, ui.btnPrimary, ui.btnSm)}>
                  确定
                </button>
              </>
            }
          />
        </ShowcaseCell>
        <ShowcaseCell label="忙碌" hint="busy → 关闭按钮禁用，主按钮带 spinner" compact>
          <ModalShell
            id="modal-busy"
            title="正在保存…"
            busy
            footer={
              <>
                <button type="button" className={cn(ui.btn, ui.btnSm)} disabled>
                  取消
                </button>
                <button type="button" className={cn(ui.btn, ui.btnPrimary, ui.btnSm)} disabled>
                  <span className={ui.spinner} aria-hidden="true" />
                  保存中…
                </button>
              </>
            }
          />
        </ShowcaseCell>
        <ShowcaseCell label="大号 · lg 760" hint="宽档位 + 多行正文（描述见 md）" wide compact>
          <ModalShell
            id="modal-lg"
            size="lg"
            title="上传文件"
            footer={
              <>
                <button type="button" className={ui.btn}>
                  取消
                </button>
                <button type="button" className={cn(ui.btn, ui.btnPrimary)}>
                  开始上传
                </button>
              </>
            }
          >
            <textarea
              className={ui.textarea}
              placeholder="也可以直接粘贴文本内容"
              aria-label="粘贴文本"
              rows={2}
            />
          </ModalShell>
        </ShowcaseCell>
      </ShowcaseBoard>,
    )
    expect(
      (document.querySelector('#modal-busy button[aria-label="关闭弹窗"]') as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    expect(computedStyle('#modal-lg').width).toBe('760px')
    expect(computedStyle('#modal-plain header').borderBottomWidth).toBe('0px')
    expect(computedStyle('#modal-plain footer').borderTopWidth).toBe('0px')
    await snap('modal_shell_states')
  })

  test('09 表格行 · 知识库文件列表', async () => {
    const docs: Array<{ doc: DocRowSpec; stateLabel: string; stateNote: string }> = [
      {
        doc: {
          id: 'doc-idle',
          name: '产品需求文档.pdf',
          mode: '分块存储',
          chunks: '1,286',
          created: '12-28 09:12',
          updated: '12-28 09:30',
          status: 'indexed',
          enabled: true,
        },
        stateLabel: '默认',
        stateNote: 'transparent',
      },
      {
        doc: {
          id: 'row-hover',
          name: '接口联调记录.md',
          mode: '分块存储',
          chunks: '342',
          created: '12-27 16:20',
          updated: '12-27 16:45',
          status: 'indexed',
          enabled: true,
        },
        stateLabel: '悬停',
        stateNote: 'tr:hover td',
      },
      {
        doc: {
          id: 'row-selected',
          name: '客服话术手册.docx',
          mode: '问答对提取',
          chunks: '864',
          created: '12-26 11:08',
          updated: '12-26 11:40',
          status: 'indexed',
          enabled: true,
          checked: true,
        },
        stateLabel: '选中',
        stateNote: "data-selected='true'",
      },
      {
        doc: {
          id: 'row-pending',
          name: '售后政策汇总.pdf',
          mode: '分块存储',
          chunks: '-',
          created: '12-28 10:02',
          updated: '12-28 10:02',
          status: 'pending',
          enabled: true,
          reindexing: true,
        },
        stateLabel: '处理中',
        stateNote: '开关禁用 · 分块数 —',
      },
      {
        doc: {
          id: 'row-failed',
          name: '2026年第四季度产品规划与预算汇总表_最终修订版_v12.pdf',
          mode: '分块存储',
          chunks: '-',
          created: '12-25 14:30',
          updated: '12-25 14:31',
          status: 'failed',
          enabled: true,
        },
        stateLabel: '长文件名 · 解析失败',
        stateNote: '省略号 + 失败徽标',
      },
      {
        doc: {
          id: 'row-disabled',
          name: '旧版知识库迁移说明.docx',
          mode: '分块存储',
          chunks: '96',
          created: '12-20 09:00',
          updated: '12-20 09:10',
          status: 'disabled',
          enabled: false,
        },
        stateLabel: '已停用',
        stateNote: 'toggle off',
      },
      {
        doc: {
          id: 'doc-default-2',
          name: '常见问题整理.txt',
          mode: '问答对提取',
          chunks: '58',
          created: '12-18 15:44',
          updated: '12-18 15:50',
          status: 'indexed',
          enabled: true,
        },
        stateLabel: '默认 · 问答对',
        stateNote: '问答对提取模式',
      },
    ]
    render(
      <ShowcaseBoard
        index={9}
        title="表格行 · 知识库文件列表"
        subtitle="与文件列表同表同结构：默认 / 悬停 / 选中 / 处理中 / 失败 / 已停用 / 问答对模式，首列为展示态标注"
        layout="stackCenter"
      >
        <div className={showcaseStyles.tablePanel}>
          <div className={showcaseStyles.tableScroll}>
            <table className={kbStyles.docTable} aria-label="知识库文件列表">
              <thead>
                <tr>
                  <th scope="col">展示态</th>
                  <th scope="col" className={kbStyles.docCheck}>
                    <KbCheck checked={false} label="全选当前页文件" onChange={() => undefined} />
                  </th>
                  <th scope="col">名称</th>
                  <th scope="col">处理模式</th>
                  <th scope="col">分块数</th>
                  <th scope="col">创建/更新时间</th>
                  <th scope="col">状态</th>
                  <th scope="col">启用</th>
                  <th scope="col" aria-label="操作" />
                </tr>
              </thead>
              <tbody>
                {docs.map(({ doc, stateLabel, stateNote }) => (
                  <DocTableRow
                    key={doc.id}
                    doc={doc}
                    stateLabel={stateLabel}
                    stateNote={stateNote}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </ShowcaseBoard>,
    )
    await forcePseudoStates([{ selector: '#row-hover', states: ['hover'] }])
    expect(computedStyle('#row-hover td:nth-child(4)').backgroundColor).toBe(
      resolveCssColor('color-mix(in srgb, var(--as-color-surface-hover) 55%, transparent)'),
    )
    expect(computedStyle('#row-selected td:nth-child(4)').backgroundColor).toBe(
      resolveCssColor('color-mix(in srgb, var(--as-color-accent) 4%, transparent)'),
    )
    expect(
      (document.querySelector('#row-pending [role="switch"]') as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(
      (document.querySelector('#row-failed [role="switch"]') as HTMLButtonElement).disabled,
    ).toBe(true)
    const longName = document.querySelector('#row-failed button[title]') as HTMLButtonElement
    expect(longName.scrollWidth).toBeGreaterThan(longName.clientWidth)
    expect(
      document.querySelector('#row-disabled [role="switch"]')?.getAttribute('aria-checked'),
    ).toBe('false')
    await snap('table_row_states')
  })

  test('10 暗色主题 · 全部件', async () => {
    document.documentElement.dataset.theme = 'dark'
    render(
      <ShowcaseBoard
        index={10}
        title="暗色主题 · 全部件"
        subtitle="同一套令牌在 data-theme=dark 下的解析：按钮 / 图标按钮 / 输入框 / 列表项 / 卡片 / 表格行 / 弹窗外壳 / 徽标"
        theme="dark"
      >
        <ShowcaseCell label="按钮 · 变体与态" hint="accent-solid / hover / disabled" wrap>
          <button type="button" id="dk-btn-default" className={cn(ui.btn, ui.btnPrimary)}>
            保存
          </button>
          <button type="button" id="dk-btn-hover" className={cn(ui.btn, ui.btnPrimary)}>
            悬停
          </button>
          <button type="button" className={ui.btn}>
            取消
          </button>
          <button type="button" className={cn(ui.btn, ui.btnDangerLink)}>
            移除
          </button>
          <button type="button" className={cn(ui.btn, ui.btnPrimary)} disabled>
            禁用
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="图标按钮 · 四态" hint="静 / 悬停 / 选中 / 禁用" wrap>
          <button type="button" className={ui.btnIcon} aria-label="更多操作">
            <Icon name="more" size={ICON_SIZE.md} />
          </button>
          <button type="button" id="dk-ic-hover" className={ui.btnIcon} aria-label="更多操作">
            <Icon name="more" size={ICON_SIZE.md} />
          </button>
          <button
            type="button"
            id="dk-ic-pressed"
            className={ui.btnIcon}
            aria-label="固定"
            aria-pressed="true"
          >
            <Icon name="spark" size={ICON_SIZE.md} />
          </button>
          <button type="button" className={ui.btnIcon} aria-label="更多操作" disabled>
            <Icon name="more" size={ICON_SIZE.md} />
          </button>
        </ShowcaseCell>
        <ShowcaseCell label="输入框 · 三态" hint="默认 / 聚焦 / 错误" column>
          <input id="dk-input" className={ui.input} defaultValue="产品知识库" aria-label="名称" />
          <input id="dk-input-focus" className={ui.input} defaultValue="聚焦态" aria-label="名称" />
          <input
            id="dk-input-error"
            className={cn(ui.input, ui.inputError)}
            defaultValue="错误态"
            aria-label="名称"
            aria-invalid="true"
          />
        </ShowcaseCell>
        <ShowcaseCell label="输入框 · 多行与只读" hint="textarea + readonly" column>
          <textarea
            className={ui.textarea}
            defaultValue="用于客服问答与研发检索"
            aria-label="描述"
          />
          <input
            id="dk-readonly"
            className={cn(ui.input, ui.readonly)}
            defaultValue="text-embedding-3-large"
            aria-label="嵌入模型"
            readOnly
          />
        </ShowcaseCell>
        <ShowcaseCell label="列表项 · 未读 / 悬停" hint="accent-soft / surface-hover" column>
          <NotificationRow
            id="dk-list-unread"
            tone="success"
            title="导出完成"
            body="用量记录已导出为 CSV。"
            time="12-28 09:12"
            unread
          />
          <NotificationRow
            id="dk-list-hover"
            tone="info"
            title="密钥已更新"
            body="API Key 更新成功。"
            time="12-27 18:40"
          />
        </ShowcaseCell>
        <ShowcaseCell
          label="卡片 · 默认"
          hint="surface-card"
          stageClassName={showcaseStyles.cardStage}
        >
          {renderKb('dk-card', makeKb({ id: 'dk-kb', name: '产品知识库' }))}
        </ShowcaseCell>
        <ShowcaseCell label="表格行 · 默认 / 悬停" hint="tr:hover td" column>
          <div className={modelsStyles.tableWrap}>
            <table className={modelsStyles.table} aria-label="模型状态">
              <thead>
                <tr>
                  <th scope="col">模型</th>
                  <th scope="col">状态</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>deepseek-chat</td>
                  <td>
                    <span className={cn(modelsStyles.statusBadge, modelsStyles.badgeGreen)}>
                      可用
                    </span>
                  </td>
                </tr>
                <tr id="dk-row-hover">
                  <td>gpt-4o-mini</td>
                  <td>
                    <span className={cn(modelsStyles.statusBadge, modelsStyles.badgeWarn)}>
                      限流
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </ShowcaseCell>
        <ShowcaseCell label="弹窗外壳 · 暗色" hint="surface-elevated">
          <ModalShell
            id="dk-modal"
            size="sm"
            title="删除知识库？"
            footer={
              <>
                <button type="button" className={ui.btn}>
                  取消
                </button>
                <button type="button" className={cn(ui.btn, ui.btnDanger)}>
                  删除
                </button>
              </>
            }
          />
        </ShowcaseCell>
        <ShowcaseCell label="徽标 · 五种色调" hint="badge*" wrap>
          <span className={cn(ui.badge, ui.badgeGreen)}>已索引</span>
          <span className={cn(ui.badge, ui.badgeAccent)}>重建中</span>
          <span className={cn(ui.badge, ui.badgeAmber)}>处理中</span>
          <span className={cn(ui.badge, ui.badgeRed)}>解析失败</span>
          <span className={cn(ui.badge, ui.badgeGray)}>已停用</span>
        </ShowcaseCell>
      </ShowcaseBoard>,
    )
    await forcePseudoStates([
      { selector: '#dk-btn-hover', states: ['hover'] },
      { selector: '#dk-ic-hover', states: ['hover'] },
      { selector: '#dk-input-focus', states: ['focus'] },
      { selector: '#dk-list-hover', states: ['hover'] },
      { selector: '#dk-row-hover', states: ['hover'] },
    ])
    const bg = computedStyle('[data-testid="showcase-board"]').backgroundColor
    expect(bg).toBe(resolveTokenColor('--as-color-surface'))
    expect(bg).not.toBe(resolveCssColor('#ffffff'))
    expect(computedStyle('#dk-btn-default').backgroundColor).toBe(
      resolveTokenColor('--as-color-accent-solid'),
    )
    expect(computedStyle('#dk-btn-hover').backgroundColor).toBe(
      resolveTokenColor('--as-color-accent-solid-hover'),
    )
    expect(computedStyle('#dk-ic-hover').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-hover'),
    )
    expect(computedStyle('#dk-ic-pressed').color).toBe(resolveTokenColor('--as-color-accent'))
    expect(computedStyle('#dk-input-focus').borderTopColor).toBe(
      resolveTokenColor('--as-color-accent'),
    )
    expect(computedStyle('#dk-input-error').borderTopColor).toBe(
      resolveTokenColor('--as-color-danger-text'),
    )
    expect(computedStyle('#dk-readonly').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-raised'),
    )
    expect(computedStyle('#dk-list-unread').backgroundColor).toBe(
      resolveTokenColor('--as-color-accent-soft'),
    )
    expect(computedStyle('#dk-list-hover').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-hover'),
    )
    expect(computedStyle('#dk-row-hover td:last-child').backgroundColor).toBe(
      resolveCssColor('color-mix(in srgb, var(--as-color-surface-hover) 55%, transparent)'),
    )
    expect(computedStyle('#dk-modal').backgroundColor).toBe(
      resolveTokenColor('--as-color-surface-elevated'),
    )
    await snap('dark_theme_panel')
  })
})
