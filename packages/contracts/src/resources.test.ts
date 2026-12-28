import { describe, expect, it } from 'vitest'
import { analyzePromptTemplate, renderPromptTemplate } from './resources.js'

describe('analyzePromptTemplate', () => {
  it('extracts flat variables with surrounding whitespace and counts occurrences', () => {
    expect(
      analyzePromptTemplate('请围绕 {{topic}} 与 {{audience}} 输出分析，再回到 {{ topic }}。'),
    ).toEqual({
      ok: true,
      variables: [
        { name: 'topic', count: 2 },
        { name: 'audience', count: 1 },
      ],
    })
    expect(analyzePromptTemplate('普通文本，没有变量。')).toEqual({ ok: true, variables: [] })
  })

  it('rejects invalid names and malformed braces with character positions', () => {
    const cases = [
      ['文本 {{ bad-name }}', 'invalid_variable_name', 4],
      ['文本 {{}}', 'empty_variable', 4],
      ['文本 {{topic', 'unclosed_variable', 4],
      ['文本 topic }}', 'unmatched_closing_braces', 10],
      ['文本 {{outer {{inner}}', 'nested_variable', 4],
      ['文本 {{1topic}}', 'invalid_variable_name', 4],
      ['文本 {{topic + 1}}', 'invalid_variable_name', 4],
    ] as const
    for (const [content, reason, position] of cases) {
      const result = analyzePromptTemplate(content)
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.issue).toMatchObject({ reason, position })
      }
    }
  })

  it('limits each variable name to twenty occurrences', () => {
    const twenty = Array.from({ length: 20 }, () => '{{topic}}').join(' ')
    expect(analyzePromptTemplate(twenty).ok).toBe(true)
    const twentyOne = `${twenty} {{topic}}`
    const result = analyzePromptTemplate(twentyOne)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.issue).toMatchObject({
        reason: 'too_many_occurrences',
        variable: 'topic',
        position: 201,
      })
    }
  })
})

describe('renderPromptTemplate', () => {
  it('replaces provided variables and keeps unfilled placeholders literal', () => {
    expect(renderPromptTemplate('你是{{ role }}，面向 {{audience}}。', { role: '代码助手' })).toBe(
      '你是代码助手，面向 {{audience}}。',
    )
  })

  it('keeps malformed placeholders untouched', () => {
    expect(renderPromptTemplate('保留 {{bad-name}} 与 {{}} 原样', { 'bad-name': 'x' })).toBe(
      '保留 {{bad-name}} 与 {{}} 原样',
    )
  })
})
