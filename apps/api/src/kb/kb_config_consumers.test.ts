import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SEARCH_CONFIG_CONSUMERS, searchConfigUpdateSchema } from './search_config.js'
import { KB_MODEL_FIELDS, KB_MODEL_FIELDS_CONSUMERS } from './kb_model_fields.js'

/** vitest 以仓库根为工作目录（与其他契约测试同口径） */
const REPO_ROOT = process.cwd()

function assertConsumerExists(label: string, ref: string): void {
  const matched = /^(apps\/.+):(\d+)$/.exec(ref)
  expect(matched, `${label} 的消费点必须写成「仓库内路径:行号」，当前为 ${ref}`).toBeTruthy()
  const [, relative, lineText] = matched as unknown as [string, string, string]
  const absolute = resolve(REPO_ROOT, relative)
  let content = ''
  try {
    content = readFileSync(absolute, 'utf8')
  } catch {
    throw new Error(`${label} 的消费点文件不存在：${relative}`)
  }
  const line = Number(lineText)
  const total = content.split('\n').length
  expect(line, `${label} 的消费点行号 ${line} 超出 ${relative} 的 ${total} 行`).toBeLessThanOrEqual(
    total,
  )
  expect(line).toBeGreaterThan(0)
}

describe('搜索配置消费表', () => {
  it('schema 键集合与 SEARCH_CONFIG_CONSUMERS 键集合完全一致', () => {
    const schemaKeys = Object.keys(searchConfigUpdateSchema.shape).sort()
    const tableKeys = Object.keys(SEARCH_CONFIG_CONSUMERS).sort()
    expect(tableKeys).toEqual(schemaKeys)
  })

  it('每个消费点都指向仓库中真实存在的位置', () => {
    for (const [key, ref] of Object.entries(SEARCH_CONFIG_CONSUMERS)) {
      assertConsumerExists(key, ref)
    }
  })
})

describe('知识库语义模型字段消费表', () => {
  it('字段常量集合与 KB_MODEL_FIELDS_CONSUMERS 键集合完全一致', () => {
    expect([...KB_MODEL_FIELDS].sort()).toEqual(Object.keys(KB_MODEL_FIELDS_CONSUMERS).sort())
  })

  it('重建痕迹字段不计入消费表', () => {
    expect(Object.keys(KB_MODEL_FIELDS_CONSUMERS)).not.toContain('reindex_from_model_id')
  })

  it('每个消费点都指向仓库中真实存在的位置', () => {
    for (const [key, ref] of Object.entries(KB_MODEL_FIELDS_CONSUMERS)) {
      assertConsumerExists(key, ref)
    }
  })
})
