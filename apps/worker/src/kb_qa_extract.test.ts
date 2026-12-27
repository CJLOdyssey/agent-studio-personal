import { describe, expect, it } from 'vitest'
import {
  buildQaPrompt,
  extractQaChunks,
  extractQaPairs,
  parseQaPairs,
  QA_MAX_QUESTIONS,
  readContextWindow,
  summarizeChunks,
  type ChatModelConnection,
} from './kb_qa_extract.js'

const CONNECTION: ChatModelConnection = {
  modelId: '11111111-1111-4111-8111-111111111111',
  modelName: 'file-processing-model',
  modelKey: 'chat-key',
  providerId: '22222222-2222-4222-8222-222222222222',
  providerName: 'provider',
  baseUrl: 'https://llm.example/v1',
  apiKey: 'secret',
  contextWindowTokens: null,
}

function jsonFetch(status: number, body: unknown): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch
}

function hangFetch(): typeof fetch {
  return (async (_url: string, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })) as unknown as typeof fetch
}

describe('qa pair parsing', () => {
  it('parses multi-line answers until the next question', () => {
    const pairs = parseQaPairs(
      'Q1: 如何退款？\nA1: 进入订单页\n点击退款。\nQ2: 多久到账？\nA2: 1-3 个工作日',
    )
    expect(pairs).toEqual([
      { q: '如何退款？', a: '进入订单页\n点击退款。' },
      { q: '多久到账？', a: '1-3 个工作日' },
    ])
  })

  it('ignores blocks without a question and tolerates full-width colons', () => {
    expect(parseQaPairs('Q1：客服电话？\nA1：400-000-0000')).toEqual([
      { q: '客服电话？', a: '400-000-0000' },
    ])
    expect(parseQaPairs('A1: orphan answer')).toEqual([])
    expect(parseQaPairs('')).toEqual([])
  })
})

describe('qa prompt', () => {
  it('embeds the slice and states the question cap', () => {
    const prompt = buildQaPrompt('合同条款正文')
    expect(prompt).toContain('合同条款正文')
    expect(prompt).toContain(`最多提出 ${QA_MAX_QUESTIONS} 个问题`)
    expect(prompt).toContain('Q1: 问题。')
  })
})

describe('qa extraction per slice', () => {
  it('uses provider usage when present', async () => {
    const outcome = await extractQaPairs({
      connection: CONNECTION,
      text: '正文',
      fetchImpl: jsonFetch(200, {
        choices: [{ message: { content: 'Q1: 问题一\nA1: 答案一' } }],
        usage: { prompt_tokens: 120, completion_tokens: 30 },
      }),
    })
    expect(outcome.pairs).toEqual([{ q: '问题一', a: '答案一' }])
    expect(outcome.inputTokens).toBe(120)
    expect(outcome.outputTokens).toBe(30)
    expect(outcome.usageEstimated).toBe(false)
  })

  it('maps auth failures and timeouts to their own codes', async () => {
    await expect(
      extractQaPairs({
        connection: CONNECTION,
        text: '正文',
        fetchImpl: jsonFetch(401, { error: 'unauthorized' }),
      }),
    ).rejects.toMatchObject({ code: 'QA_MODEL_AUTH_FAILED' })
    await expect(
      extractQaPairs({
        connection: CONNECTION,
        text: '正文',
        timeoutMs: 20,
        fetchImpl: hangFetch(),
      }),
    ).rejects.toMatchObject({ code: 'QA_MODEL_TIMEOUT' })
  })

  it('degrades only the slice that produced nothing', async () => {
    let call = 0
    const routing: typeof fetch = (async (_url: string, init?: RequestInit) => {
      call += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages: Array<{ content: string }>
      }
      // 第一片抽取成功，第二片返回空，第三片直接 500。
      if (call === 1) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Q1: 退款入口在哪\nA1: 订单详情页' } }],
          }),
          { status: 200 },
        )
      }
      if (call === 2) {
        return new Response(JSON.stringify({ choices: [{ message: { content: '没有问答' } }] }), {
          status: 200,
        })
      }
      expect(body.messages.length).toBe(1)
      return new Response('boom', { status: 500 })
    }) as unknown as typeof fetch

    const outcome = await extractQaChunks({
      connection: CONNECTION,
      slices: ['第一片原文', '第二片原文', '第三片原文'],
      fetchImpl: routing,
    })
    expect(outcome.chunks).toHaveLength(3)
    expect(outcome.chunks[0]?.content).toBe('退款入口在哪\n订单详情页')
    expect(outcome.chunks[0]?.metadata.qa_question).toBe('退款入口在哪')
    expect(outcome.chunks[1]?.metadata).toMatchObject({ qa_degraded: true })
    expect(outcome.chunks[2]?.content).toBe('第三片原文')
    expect(outcome.chunks[2]?.metadata).toMatchObject({
      qa_degraded: true,
      qa_degrade_reason: 'QA_MODEL_UNAVAILABLE',
    })
    expect(outcome.degraded).toBe(true)
    expect(outcome.degradeReason).toBe('QA_EMPTY_EXTRACTION')
  })

  it('keeps every slice when the model is unusable', async () => {
    const outcome = await extractQaChunks({
      connection: CONNECTION,
      slices: ['甲', '乙'],
      fetchImpl: jsonFetch(503, {}),
    })
    expect(outcome.chunks.map((chunk) => chunk.content)).toEqual(['甲', '乙'])
    expect(outcome.chunks.every((chunk) => chunk.metadata.qa_degraded === true)).toBe(true)
    expect(outcome.degradeReason).toBe('QA_MODEL_UNAVAILABLE')
  })
})

describe('knowledge-base QA slice sizing', () => {
  it('reads context_window from model capabilities so slices follow the model window', () => {
    expect(readContextWindow({ context_window: 128000 })).toBe(128000)
    expect(readContextWindow({ context_window: 4001.9 })).toBe(4001)
  })

  it('falls back to the 4000-character floor when capabilities are missing or invalid', () => {
    expect(readContextWindow(null)).toBeNull()
    expect(readContextWindow({})).toBeNull()
    expect(readContextWindow({ context_window: 'large' })).toBeNull()
    expect(readContextWindow({ context_window: 0 })).toBeNull()
    expect(readContextWindow({ context_window: -8 })).toBeNull()
    expect(readContextWindow({ context_window: Number.NaN })).toBeNull()
  })
})

describe('auto-mode chunk summaries', () => {
  it('summarizes every chunk and reports usage from the provider', async () => {
    const outcome = await summarizeChunks({
      connection: CONNECTION,
      texts: ['第一段原文', '第二段原文'],
      fetchImpl: jsonFetch(200, {
        choices: [{ message: { content: '  退款政策要点  ' } }],
        usage: { prompt_tokens: 30, completion_tokens: 5 },
      }),
    })
    expect(outcome.summaries).toEqual(['退款政策要点', '退款政策要点'])
    expect(outcome.inputTokens).toBe(60)
    expect(outcome.outputTokens).toBe(10)
    expect(outcome.usageEstimated).toBe(false)
    expect(outcome.degradeReason).toBeNull()
  })

  it('drops only the failed chunk summary and keeps the rest', async () => {
    let calls = 0
    const flaky = (async () => {
      calls += 1
      if (calls === 1) return new Response('boom', { status: 500 })
      return new Response(JSON.stringify({ choices: [{ message: { content: '第二段摘要' } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch
    const outcome = await summarizeChunks({
      connection: CONNECTION,
      texts: ['第一段原文', '第二段原文'],
      fetchImpl: flaky,
    })
    expect(outcome.summaries[0]).toBeNull()
    expect(outcome.summaries[1]).toBe('第二段摘要')
    expect(outcome.degradeReason).toBe('QA_MODEL_UNAVAILABLE')
  })

  it('treats an empty model answer as no summary instead of an empty string', async () => {
    const outcome = await summarizeChunks({
      connection: CONNECTION,
      texts: ['只有原文'],
      fetchImpl: jsonFetch(200, { choices: [{ message: { content: '   ' } }] }),
    })
    expect(outcome.summaries).toEqual([null])
  })
})
