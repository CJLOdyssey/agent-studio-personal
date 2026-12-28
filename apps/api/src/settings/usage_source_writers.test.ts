import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { USAGE_SOURCES, type UsageSource } from './settings_validation.js'

const REPO_ROOT = process.cwd()

interface UsageSourceWriter {
  file: string
  contains: string
}

/**
 * 每个用量来源的真实写入点。`contains` 必须与 `INSERT INTO usage_events` 出现在同一文件，
 * 防止只改枚举或只留字符串常数、没有实际落库路径。
 */
export const USAGE_SOURCE_WRITERS: Record<UsageSource, UsageSourceWriter[]> = {
  chat: [
    {
      file: 'apps/api/src/chat/chat.service.ts',
      contains: "VALUES ($1, $2, $3, $4, $5, 'chat',",
    },
  ],
  agent_trial: [
    {
      file: 'apps/api/src/chat/chat.service.ts',
      contains: "VALUES ($1, $2, $3, $4, $5, 'agent_trial',",
    },
  ],
  scheduled_task: [
    {
      file: 'apps/worker/src/scheduled_tasks_executor.ts',
      contains: "VALUES ($1, $2, $3, $4, $5, 'scheduled_task',",
    },
  ],
  // 模型连接测试目前不写用量事件；保留空写入点以显式记录枚举与写入点的差集。
  model_test: [],
  kb_ingest_embedding: [
    {
      file: 'apps/api/src/kb/kb_embedding.ts',
      contains: "'kb_ingest_embedding'",
    },
    {
      file: 'apps/worker/src/kb_embedding.ts',
      contains: "'kb_ingest_embedding'",
    },
  ],
  kb_ingest_llm: [
    {
      file: 'apps/worker/src/kb_qa_extract.ts',
      contains: "VALUES ($1, $2, $3, $4, $5, 'kb_ingest_llm',",
    },
  ],
  kb_query_embedding: [
    {
      file: 'apps/api/src/kb/kb_embedding.ts',
      contains: "'kb_query_embedding'",
    },
  ],
  kb_rerank: [
    {
      file: 'apps/api/src/kb/kb_rerank.ts',
      contains: "VALUES ($1, $2, $3, $4, $5, 'kb_rerank',",
    },
  ],
  kb_query_optimize: [
    {
      file: 'apps/api/src/kb/kb_retrieval.ts',
      contains: "VALUES ($1, $2, $3, $4, $5, 'kb_query_optimize',",
    },
  ],
}

/** 枚举中尚无写入点的来源，随缺口修复同步缩短。 */
const KNOWN_UNWRITTEN_SOURCES: UsageSource[] = ['model_test']

describe('用量来源枚举与写入点', () => {
  it('写入点表与来源枚举双向一致', () => {
    expect(Object.keys(USAGE_SOURCE_WRITERS).sort()).toEqual([...USAGE_SOURCES].sort())
  })

  it('每个写入点文件存在、含 INSERT INTO usage_events 且命中对应来源', () => {
    const problems: string[] = []
    for (const source of USAGE_SOURCES) {
      for (const writer of USAGE_SOURCE_WRITERS[source]) {
        const absolute = join(REPO_ROOT, writer.file)
        if (!existsSync(absolute)) {
          problems.push(`${source} -> ${writer.file}（文件不存在）`)
          continue
        }
        const content = readFileSync(absolute, 'utf8')
        if (!content.includes('INSERT INTO usage_events')) {
          problems.push(`${source} -> ${writer.file}（无 usage_events 插入语句）`)
        }
        if (!content.includes(writer.contains)) {
          problems.push(`${source} -> ${writer.file}（未匹配 ${writer.contains}）`)
        }
      }
    }
    expect(problems).toEqual([])
  })

  it('来源枚举差集与登记一致，新增无写入点的枚举即失败', () => {
    const unwritten = USAGE_SOURCES.filter((source) => USAGE_SOURCE_WRITERS[source].length === 0)
    expect(unwritten).toEqual(KNOWN_UNWRITTEN_SOURCES)
  })
})
