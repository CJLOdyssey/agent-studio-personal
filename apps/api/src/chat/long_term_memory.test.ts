import { describe, expect, it } from 'vitest'
import { ChatService } from './chat.service.js'

interface FakeQueryResult {
  rows: unknown[]
}

interface FakeClient {
  query: (sql: string, params?: unknown[]) => Promise<FakeQueryResult>
}

interface ChatServiceInternals {
  withUserContext: <T>(userId: string, fn: (client: FakeClient) => Promise<T>) => Promise<T>
  loadLongTermMemoryBlock: (userId: string) => Promise<string | null>
  buildPromptMessages: (
    globalInstructions: string,
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    newUserContent: string | undefined,
    knowledge: {
      referencesBlock: string | null
      noEvidence: boolean
      projectContextBlock?: string | null
      longTermMemoryBlock?: string | null
    },
  ) => { messages: Array<{ role: string; content: string }>; historyTrimmed: number }
}

function createService(results: FakeQueryResult[]): {
  service: ChatServiceInternals
  queries: Array<{ sql: string; params?: unknown[] }>
} {
  const queries: Array<{ sql: string; params?: unknown[] }> = []
  const queue = [...results]
  const service = Object.create(ChatService.prototype) as ChatServiceInternals
  service.withUserContext = async (_userId, fn) =>
    fn({
      query: async (sql, params) => {
        queries.push({ sql, params })
        return queue.shift() ?? { rows: [] }
      },
    })
  return { service, queries }
}

describe('long-term memory injection', () => {
  it('skips reading assistant_memories when memory_enabled is off', async () => {
    const { service, queries } = createService([{ rows: [{ memory_enabled: false }] }])
    await expect(service.loadLongTermMemoryBlock('user-1')).resolves.toBeNull()
    expect(queries).toHaveLength(1)
    expect(queries[0]!.sql).toContain('memory_enabled')
    expect(queries.some((item) => item.sql.includes('assistant_memories'))).toBe(false)
  })

  it('reads the latest 20 memories when enabled and wraps them in an untrusted block', async () => {
    const { service, queries } = createService([
      { rows: [{ memory_enabled: true }] },
      {
        rows: [{ content: '回答先给一句话结论' }, { content: '对比方案时用表格' }],
      },
    ])
    const block = await service.loadLongTermMemoryBlock('user-1')
    expect(block).toBeTruthy()
    expect(block).toContain('### 长期记忆')
    expect(block).toContain('回答先给一句话结论')
    expect(block).toContain('对比方案时用表格')
    expect(block).toMatch(/<untrusted_[0-9a-f]{16}>/)
    expect(block).toMatch(/<\/untrusted_[0-9a-f]{16}>$/)

    const memoryQuery = queries[1]!
    expect(memoryQuery.sql).toContain('FROM assistant_memories')
    expect(memoryQuery.sql).toContain('ORDER BY created_at DESC')
    expect(memoryQuery.params?.[1]).toBe(20)
  })

  it('defaults to enabled when the settings row is missing and returns null without entries', async () => {
    const { service, queries } = createService([{ rows: [] }, { rows: [] }])
    await expect(service.loadLongTermMemoryBlock('user-1')).resolves.toBeNull()
    expect(queries).toHaveLength(2)
  })

  it('injects the memory block as its own system message between global instructions and project block', () => {
    const { service } = createService([])
    const { messages } = service.buildPromptMessages('全局指令', [], '你好', {
      referencesBlock: null,
      noEvidence: false,
      projectContextBlock: '项目块',
      longTermMemoryBlock: '长期记忆块',
    })
    expect(messages).toEqual([
      { role: 'system', content: '全局指令' },
      { role: 'system', content: '长期记忆块' },
      { role: 'system', content: '项目块' },
      { role: 'user', content: '你好' },
    ])
  })
})
