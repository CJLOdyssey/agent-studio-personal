// @vitest-environment node
/**
 * 常驻说明文案不得回来。
 *
 * 判据来自外部体系而不是本产品口味：
 * - 输入区下方不放常驻规则行。豆包 / Kimi / ChatGPT / Claude 的输入容器外侧都没有这类页脚说明，
 *   限制信息只在用户真触发时出现（选错类型、超出数量、超出体积），此时报错既是提示也是原因；
 * - 一个原因只说一次。GOV.UK Design System 与 WCAG 2.2 3.3.1 都要求「禁用原因可见」，但没有要求
 *   同一句话在横幅、输入区下方、下拉空态各说一遍；重复会稀释层级，也让窄屏只能靠 `display:none` 藏掉一份；
 * - 段落式长说明（模型职责、字段清单复述）属于帮助内容，应贴在对应字段旁或收进上下文化位置，不常驻在
 *   表单/卡片的页脚。
 *
 * 这些规则此前是口头约定，本轮删掉 6 处后必须留下棘轮：任何一处原句回来即报红。
 */
import { describe, expect, it } from 'vitest'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = new URL('..', import.meta.url).pathname
const read = (relative: string) => readFileSync(join(ROOT, relative), 'utf8')
const sources = globSync('**/*.tsx', { cwd: ROOT })
  .filter((file) => !file.includes('.test.'))
  .map((file) => ({ file, text: read(file) }))

/** 已删除的常驻说明原句：原样回来即视为回归。 */
const REMOVED_STANDING_COPY: { sentence: string; where: string }[] = [
  {
    sentence: '支持文本/代码附件，单个 ≤',
    where: '输入区下方的常驻附件规则行（限制应在选中文件时由报错给出）',
  },
  {
    sentence: '向 AgentStudio 提问，或添加文本/代码附件一起分析',
    where: '对话空态副标题（与输入框占位符重复）',
  },
  {
    sentence: '模型职责：索引模型负责把分段转成向量',
    where: '创建知识库弹窗页脚的模型职责长段',
  },
  {
    sentence: '完成重复待办任务后，会自动生成下一次待办',
    where: '待办抽屉里重复规则的常驻说明（规则已在「重复」字段下）',
  },
  {
    sentence: '配置搜索方式、引用上限、结果重排与问题优化；保存后立即生效并在刷新后保持',
    where: '知识库详情页页脚复述（该句只允许出现在搜索配置弹窗的 description）',
  },
  {
    sentence: '即可访问 AgentStudio 的所有服务',
    where: '注册页套话（品牌名重复两次且无信息量）',
  },
]

describe('常驻说明文案', () => {
  it('已删除的常驻说明不得回到任何页面', () => {
    const hits: string[] = []
    for (const { file, text } of sources) {
      for (const { sentence, where } of REMOVED_STANDING_COPY) {
        if (!text.includes(sentence)) continue
        // 同一句允许作为弹窗 description 存在，但页面级不得复用
        if (sentence.startsWith('配置搜索方式') && file.includes('search_config_modal')) continue
        hits.push(`${file}: ${where}（“${sentence}…”）`)
      }
    }
    expect(hits, `常驻说明文案回归：\n${hits.join('\n')}`).toEqual([])
  })

  it('输入区卡片之外不再有静态段落', () => {
    const composer = read('features/chat/chat_composer.tsx')
    // 输入区只允许「有状态才出现」的禁用原因（span），不允许常驻 <p>
    expect(composer).not.toMatch(/<p[\s>]/)
    expect(composer).toContain('blockedReasonLinkedId')
  })

  it('阻断原因只由一处可见文本承载，并保持可编程关联', () => {
    const page = read('features/chat/chat_page.tsx')
    // 没有模型时的原因交给横幅，输入区只做 aria-describedby 关联
    expect(page).toMatch(/id="chat-models-blocker"/)
    expect(page).toMatch(/id="chat-models-blocker-thread"/)
    expect(
      page.match(/blockedReasonLinkedId=\{noModels \? 'chat-models-blocker/g) ?? [],
    ).toHaveLength(2)
    // sendBlockedReason 只剩「加载中」这种横幅不覆盖的瞬时状态
    const reasons = page.match(/sendBlockedReason=\{[^}]*\}/g) ?? []
    expect(reasons.length).toBeGreaterThan(0)
    for (const reason of reasons) {
      expect(reason).toContain('正在加载可用模型')
      expect(reason).not.toContain('还没有可用模型')
    }
  })

  it('同一句话不得在页面与弹窗各写一遍', () => {
    const page = read('features/knowledge/knowledge_detail_page.tsx')
    expect(page).not.toContain('配置搜索方式、引用上限、结果重排与问题优化')
    const modal = read('features/knowledge/search_config_modal.tsx')
    expect(modal).toContain('配置搜索方式、引用上限、结果重排与问题优化')
  })
})
