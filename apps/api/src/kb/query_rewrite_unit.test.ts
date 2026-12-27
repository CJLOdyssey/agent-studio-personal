import type { Pool } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import type { AuditService } from '../audit/audit.service.js'
import type { OpenAICompatibleAdapter } from '../models/provider_adapter.js'
import { ProviderAdapterError } from '../models/provider_adapter.js'
import type { KbEmbeddingService } from './kb_embedding.js'
import { KbRetrievalService } from './kb_retrieval.js'
import type { KbRerankService } from './kb_rerank.js'
import {
  buildRewriteMessages,
  QueryRewriteService,
  sanitizeRewrittenQuery,
} from './query_rewrite.js'
import { DEFAULT_SEARCH_CONFIG } from './search_config.js'

const USER_ID = '33333333-3333-4333-8333-333333333333'
const CONTEXT = { requestId: 'req-rewrite-unit', ip: '203.0.113.10', userAgent: 'vitest' }
const CHAT_MODEL_ID = '55555555-5555-4555-8555-555555555555'

function rewriteService(options: {
  chatOnce: (input: { messages: unknown }) => Promise<{ content: string }>
  loadChatConnection?: () => Promise<unknown>
}) {
  const chatOnce = vi.fn(options.chatOnce)
  const service = new QueryRewriteService({
    embedding: {
      loadChatConnection:
        options.loadChatConnection ??
        (async () => ({ baseUrl: 'https://llm.example/v1', apiKey: 'k', modelKey: 'm' })),
    } as unknown as KbEmbeddingService,
    adapter: { chatOnce } as unknown as OpenAICompatibleAdapter,
    timeoutMs: 3_000,
  })
  return { service, chatOnce }
}

describe('query rewrite sanitizer', () => {
  it('strips prefixes, quotes and newlines into one line', () => {
    expect(sanitizeRewrittenQuery('改写后：“退款流程是怎样的？”\n')).toBe('退款流程是怎样的？')
    expect(sanitizeRewrittenQuery('Query: how to refund')).toBe('how to refund')
    expect(sanitizeRewrittenQuery('```\n退货 需要 多久\n```')).toBe('退货 需要 多久')
  })

  it('returns null when nothing usable remains', () => {
    expect(sanitizeRewrittenQuery('   \n  ')).toBeNull()
    expect(sanitizeRewrittenQuery('“”')).toBeNull()
  })

  it('caps the rewritten query at 512 characters', () => {
    const long = '退'.repeat(700)
    expect(Array.from(sanitizeRewrittenQuery(long) ?? '').length).toBe(512)
  })
})

describe('rewrite prompt assembly', () => {
  it('includes background and keeps at most the last six history messages', () => {
    const messages = buildRewriteMessages({
      query: '那它多久到账？',
      background: '订单售后场景',
      history: Array.from({ length: 8 }, (_, index) => ({
        role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
        content: `第${index}条`,
      })),
    })
    const user = messages[1]?.content ?? ''
    expect(user).toContain('订单售后场景')
    expect(user).toContain('当前问题：那它多久到账？')
    expect(user).toContain('第2条')
    expect(user).not.toContain('第0条')
    expect(user).not.toContain('第1条')
  })

  it('omits the background block when it is blank', () => {
    const messages = buildRewriteMessages({ query: '退款', background: '   ' })
    expect(messages[1]?.content).toContain('当前问题：退款')
    expect(messages[1]?.content).not.toContain('对话背景')
  })
})

describe('query rewrite degradation', () => {
  it('returns the rewritten query on success', async () => {
    const { service } = rewriteService({ chatOnce: async () => ({ content: '退款到账时间' }) })
    const outcome = await service.rewrite({
      userId: USER_ID,
      modelId: CHAT_MODEL_ID,
      query: '那个多久到',
      background: null,
    })
    expect(outcome).toEqual({ rewritten: true, query: '退款到账时间', modelId: CHAT_MODEL_ID })
  })

  it('falls back to the original query when the model returns empty output', async () => {
    const { service } = rewriteService({ chatOnce: async () => ({ content: '   ' }) })
    const outcome = await service.rewrite({
      userId: USER_ID,
      modelId: CHAT_MODEL_ID,
      query: '原问题',
      background: null,
    })
    expect(outcome).toEqual({ rewritten: false, query: '原问题', errorCode: 'EMPTY_REWRITE' })
  })

  it('falls back when the provider fails and keeps the adapter error code', async () => {
    const { service } = rewriteService({
      chatOnce: async () => {
        throw new ProviderAdapterError('PROVIDER_UNAVAILABLE', 'boom')
      },
    })
    const outcome = await service.rewrite({
      userId: USER_ID,
      modelId: CHAT_MODEL_ID,
      query: '原问题',
      background: null,
    })
    expect(outcome).toEqual({
      rewritten: false,
      query: '原问题',
      errorCode: 'PROVIDER_UNAVAILABLE',
    })
  })

  it('falls back when the model connection is unavailable', async () => {
    const { service } = rewriteService({
      chatOnce: async () => ({ content: 'never reached' }),
      loadChatConnection: async () => {
        throw new ProviderAdapterError('MODEL_UNAVAILABLE', 'no key')
      },
    })
    const outcome = await service.rewrite({
      userId: USER_ID,
      modelId: CHAT_MODEL_ID,
      query: '原问题',
      background: null,
    })
    expect(outcome.rewritten).toBe(false)
    expect(outcome.query).toBe('原问题')
  })
})

function chatHarness() {
  const kbRow = (id: string) => ({
    id,
    name: id,
    status: 'ready',
    embedding_model_id: 'emb-1',
    search_config: {
      ...DEFAULT_SEARCH_CONFIG,
      query_extension: true,
      query_extension_model_id: CHAT_MODEL_ID,
    },
    rerank_model_name: null,
  })
  const client = {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('FROM knowledge_bases kb')) {
        return { rows: [kbRow('kb-1'), kbRow('kb-2')], rowCount: 2 }
      }
      if (sql.includes('FROM kb_chunks')) return { rows: [], rowCount: 0 }
      return { rows: [], rowCount: 0 }
    }),
    release: vi.fn(),
  }
  const rewriteCalls = vi.fn(async (input: { query: string }) => ({
    rewritten: true,
    query: `${input.query}-改写`,
    modelId: CHAT_MODEL_ID,
  }))
  const service = new KbRetrievalService({
    pool: { connect: vi.fn(async () => client) } as unknown as Pool,
    embedding: {
      embedTexts: vi.fn(async () => ({ vectors: [], connection: {} })),
    } as unknown as KbEmbeddingService,
    rerank: {} as unknown as KbRerankService,
    audit: { log: vi.fn(async () => undefined) } as unknown as AuditService,
    rewrite: { rewrite: rewriteCalls } as unknown as QueryRewriteService,
  })
  return { service, rewriteCalls }
}

describe('chat retrieval rewrite wiring', () => {
  it('rewrites once per request even when several KBs enable query extension', async () => {
    const { service, rewriteCalls } = chatHarness()
    const result = await service.searchForChat({
      userId: USER_ID,
      kbIds: ['kb-1', 'kb-2'],
      query: '原问题',
      context: CONTEXT,
    })
    expect(rewriteCalls).toHaveBeenCalledTimes(1)
    expect(result.queryRewritten).toBe(true)
    expect(result.effectiveQuery).toBe('原问题-改写')
    expect(result.queryRewriteModelId).toBe(CHAT_MODEL_ID)
  })

  it('keeps the original query when no KB enables query extension', async () => {
    const { service, rewriteCalls } = chatHarness()
    const result = await service.searchForChat({
      userId: USER_ID,
      kbIds: [],
      query: '原问题',
      context: CONTEXT,
    })
    expect(rewriteCalls).not.toHaveBeenCalled()
    expect(result.queryRewritten).toBe(false)
    expect(result.effectiveQuery).toBeNull()
  })
})
