import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CAPABILITY_KEYS } from '@agentstudio/contracts'
import { MODEL_CAPABILITY_CONSUMERS } from './model_capability_consumers.js'
import { capabilitiesSchema } from './models_validation.js'

const REPO_ROOT = process.cwd()

function camelCase(key: string): string {
  return key.replace(/_([a-z])/g, (_match, char: string) => char.toUpperCase())
}

describe('模型能力消费表', () => {
  it('schema 键集合与契约 CAPABILITY_KEYS 双向一致', () => {
    expect(Object.keys(capabilitiesSchema.shape).sort()).toEqual([...CAPABILITY_KEYS].sort())
  })

  it('消费表覆盖全部能力键且每键至少一个消费点', () => {
    expect(Object.keys(MODEL_CAPABILITY_CONSUMERS).sort()).toEqual([...CAPABILITY_KEYS].sort())
    for (const key of CAPABILITY_KEYS) {
      expect(MODEL_CAPABILITY_CONSUMERS[key].length, key).toBeGreaterThan(0)
    }
  })

  it('每个消费点文件存在、行号未越界且该行出现对应键名', () => {
    const problems: string[] = []
    for (const key of CAPABILITY_KEYS) {
      const forms = [key, camelCase(key)]
      for (const ref of MODEL_CAPABILITY_CONSUMERS[key]) {
        const separator = ref.lastIndexOf(':')
        const relative = ref.slice(0, separator)
        const lineNo = Number(ref.slice(separator + 1))
        const absolute = join(REPO_ROOT, relative)
        if (!existsSync(absolute)) {
          problems.push(`${key} -> ${ref}（文件不存在）`)
          continue
        }
        const lines = readFileSync(absolute, 'utf8').split('\n')
        if (!Number.isInteger(lineNo) || lineNo < 1 || lineNo > lines.length) {
          problems.push(`${key} -> ${ref}（行号越界，文件 ${lines.length} 行）`)
          continue
        }
        const text = lines[lineNo - 1] ?? ''
        if (!forms.some((form) => text.includes(form))) {
          problems.push(`${key} -> ${ref}（该行未出现键名：${text.trim().slice(0, 80)}）`)
        }
      }
    }
    expect(problems).toEqual([])
  })
})
