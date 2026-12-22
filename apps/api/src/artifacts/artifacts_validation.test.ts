import { describe, expect, it } from 'vitest'
import {
  ARTIFACT_CONTENT_MAX_CHARS,
  ARTIFACT_NAME_MAX_CHARS,
  deriveArtifactSummary,
  normalizeArtifactName,
  parseArtifactListQuery,
  parseArtifactRevisionParam,
  parseArtifactVersionHeader,
} from './artifacts_validation.js'

describe('artifact validation helpers', () => {
  it('normalizes names to a single .md suffix within 60 characters', () => {
    expect(normalizeArtifactName('   ')).toBe('未命名成果.md')
    expect(normalizeArtifactName('周报')).toBe('周报.md')
    expect(normalizeArtifactName(' 周报.markdown ')).toBe('周报.md')
    expect(normalizeArtifactName('周报.MD')).toBe('周报.md')
    expect(normalizeArtifactName('周报.txt')).toBe('周报.txt.md')
    expect(normalizeArtifactName('.md')).toBe('未命名成果.md')
    const long = normalizeArtifactName('甲'.repeat(70))
    expect(Array.from(long)).toHaveLength(ARTIFACT_NAME_MAX_CHARS)
    expect(long.endsWith('.md')).toBe(true)
    expect(long).toBe(`${'甲'.repeat(57)}.md`)
  })

  it('derives a plain-text summary capped at 200 code points', () => {
    const summary = deriveArtifactSummary(
      '# 标题\n\n> 引用\n\n- **重点** [链接](https://example.test)\n\n```ts\nconst x = 1\n```',
    )
    expect(summary).toBe('标题 引用 重点 链接 const x = 1')
    expect(deriveArtifactSummary('  \n\n')).toBeNull()
    const long = deriveArtifactSummary('乙'.repeat(250))
    expect(Array.from(long ?? '')).toHaveLength(200)
    expect(long).toBe('乙'.repeat(200))
  })

  it('parses list, version and If-Match inputs with explicit failures', () => {
    expect(parseArtifactListQuery({})).toEqual({ limit: 50 })
    expect(parseArtifactListQuery({ limit: '10', q: '  周报  ' })).toEqual({
      limit: 10,
      q: '周报',
    })
    expect(() => parseArtifactListQuery({ limit: '0' })).toThrow(/分页大小/)
    expect(() => parseArtifactListQuery({ project_id: 'not-a-uuid' })).toThrow(/项目 ID/)
    expect(() => parseArtifactListQuery({ q: '甲'.repeat(201) })).toThrow(/200/)
    expect(parseArtifactVersionHeader('"12"')).toBe(12)
    expect(parseArtifactVersionHeader('W/7')).toBe(7)
    expect(() => parseArtifactVersionHeader('abc')).toThrow(/版本参数/)
    expect(parseArtifactRevisionParam('3')).toBe(3)
    expect(() => parseArtifactRevisionParam('0')).toThrow(/版本号/)
    expect(ARTIFACT_CONTENT_MAX_CHARS).toBe(200_000)
  })
})
