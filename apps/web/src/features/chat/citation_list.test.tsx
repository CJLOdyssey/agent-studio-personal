// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatApi, type Citation, type CitationDetail } from '../../api/endpoints'
import { CitationList } from './citation_list'
import { formatRunStepLabel } from './chat_format'
import { resetEndpointsMock } from '../../test/endpoints_double'
import { resetAuthDouble } from '../../test/auth_context_double'

vi.mock('../../api/endpoints', async () => {
  const { endpointsMock } = await import('../../test/endpoints_double')
  return endpointsMock
})

const getCitationDetail = vi.mocked(chatApi.getCitationDetail)

const relativeCitation: Citation = {
  index: 1,
  kb_id: 'kb-1',
  kb_name: '产品知识库',
  doc_id: 'doc-1',
  doc_name: '退款政策.md',
  chunk_id: 'chunk-1',
  seq: 2,
  score: 0.82,
  score_kind: 'relative',
  excerpt: '退款申请需要在签收后七日内提交。',
}

const rerankCitation: Citation = {
  ...relativeCitation,
  index: 2,
  chunk_id: 'chunk-2',
  seq: 5,
  score: 0.91,
  score_kind: 'rerank',
  excerpt: '退款审核优先处理并原路退回。',
}

function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  })
  return writeText
}

function detail(overrides: Partial<CitationDetail> = {}): CitationDetail {
  return {
    index: 1,
    kb_id: 'kb-1',
    kb_name: '产品知识库',
    doc_id: 'doc-1',
    doc_name: '退款政策.md',
    chunk_id: 'chunk-1',
    seq: 2,
    score: 0.82,
    excerpt: relativeCitation.excerpt,
    content: '退款政策完整原文：退款申请需要在签收后七日内提交。',
    content_source: 'current',
    ...overrides,
  }
}

beforeEach(() => {
  resetEndpointsMock()
  resetAuthDouble()
  getCitationDetail.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('CitationList', () => {
  it('renders traceable citation cards and opens full chunk detail from the detail API', async () => {
    getCitationDetail.mockResolvedValue(detail())
    const user = userEvent.setup()
    const writeText = stubClipboard()
    render(
      <CitationList
        citations={[relativeCitation, rerankCitation]}
        conversationId="conv-1"
        messageId="msg-1"
      />,
    )
    expect(screen.getByRole('region', { name: '知识库引用' })).toBeInTheDocument()
    expect(screen.getByText('知识库引用 · 2 条')).toBeInTheDocument()
    expect(screen.getByText('退款政策.md · 第 2 段')).toBeInTheDocument()
    expect(screen.getAllByText('产品知识库')).toHaveLength(2)
    expect(screen.getByText('相对得分 0.82')).toBeInTheDocument()
    expect(screen.getByText('相关度 0.91')).toBeInTheDocument()
    expect(screen.getAllByText(/退款申请需要在签收后七日内提交/).length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: '查看引用 1：退款政策.md 第 2 段' }))
    expect(await screen.findByRole('dialog', { name: '引用详情' })).toBeInTheDocument()
    expect(getCitationDetail).toHaveBeenCalledWith('conv-1', 'msg-1', 1)
    expect(
      await screen.findByText('退款政策完整原文：退款申请需要在签收后七日内提交。'),
    ).toBeInTheDocument()
    expect(screen.getByText('知识库：产品知识库')).toBeInTheDocument()
    expect(screen.getByText('分段：第 2 段')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '复制内容' }))
    expect(writeText).toHaveBeenCalledWith('退款政策完整原文：退款申请需要在签收后七日内提交。')
    expect(await screen.findByText('已复制内容')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('shows the snapshot and deletion notice when the original chunk was deleted', async () => {
    getCitationDetail.mockResolvedValue(
      detail({ content: null, content_source: 'deleted', chunk_id: null, doc_id: null }),
    )
    const user = userEvent.setup()
    const writeText = stubClipboard()
    render(
      <CitationList citations={[relativeCitation]} conversationId="conv-1" messageId="msg-1" />,
    )
    await user.click(screen.getByRole('button', { name: /查看引用 1/ }))
    expect(
      await screen.findByText('原文文档或分段已删除，展示为回答时保存的引用快照。'),
    ).toBeInTheDocument()
    expect(screen.getAllByText(relativeCitation.excerpt).length).toBeGreaterThanOrEqual(2)
    await user.click(screen.getByRole('button', { name: '复制内容' }))
    expect(writeText).toHaveBeenCalledWith(relativeCitation.excerpt)
  })

  it('warns when the chunk changed after the answer and keeps the snapshot excerpt visible', async () => {
    getCitationDetail.mockResolvedValue(
      detail({
        content: '当前分段已更新，不再包含旧片段。',
        content_source: 'modified',
      }),
    )
    const user = userEvent.setup()
    render(
      <CitationList citations={[relativeCitation]} conversationId="conv-1" messageId="msg-1" />,
    )
    await user.click(screen.getByRole('button', { name: /查看引用 1/ }))
    expect(
      await screen.findByText('分段内容在回答后已更新，当前展示最新原文；引用快照保留回答时片段。'),
    ).toBeInTheDocument()
    expect(screen.getByText('当前分段已更新，不再包含旧片段。')).toBeInTheDocument()
  })

  it('falls back to the saved snapshot when detail loading fails or is unavailable', async () => {
    getCitationDetail.mockRejectedValue(new Error('network'))
    const user = userEvent.setup()
    render(
      <CitationList citations={[relativeCitation]} conversationId="conv-1" messageId="msg-1" />,
    )
    await user.click(screen.getByRole('button', { name: /查看引用 1/ }))
    expect(
      await screen.findByText('原文详情暂不可用，展示为回答时保存的引用快照。'),
    ).toBeInTheDocument()
    cleanup()

    getCitationDetail.mockClear()
    render(
      <CitationList
        citations={[relativeCitation]}
        conversationId="conv-1"
        messageId="msg-1"
        detailEnabled={false}
      />,
    )
    await user.click(screen.getByRole('button', { name: /查看引用 1/ }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument())
    expect(getCitationDetail).not.toHaveBeenCalled()
    expect(screen.getAllByText(relativeCitation.excerpt).length).toBeGreaterThanOrEqual(2)
  })
})

describe('formatRunStepLabel', () => {
  it('formats retrieval and rerank step payloads with real counts', () => {
    expect(
      formatRunStepLabel({
        step: 'retrieve_knowledge',
        status: 'done',
        kb_names: ['产品库', '售后库'],
        hit_count: 3,
        skipped_kb_count: 1,
        failed_kb_count: 2,
      }),
    ).toBe('检索知识库 · 完成 · 产品库、售后库 · 命中 3 条 · 跳过 1 个知识库 · 失败 2 个知识库')
    expect(
      formatRunStepLabel({
        step: 'rerank',
        status: 'failed',
        model_name: 'bge-reranker',
      }),
    ).toBe('重排序结果 · 失败 · bge-reranker · 已降级为未重排结果')
    expect(formatRunStepLabel('旧版步骤')).toBe('旧版步骤')
    expect(formatRunStepLabel({})).toBeNull()
  })
})
