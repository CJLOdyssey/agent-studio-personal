import { describe, expect, it } from 'vitest'
import { AppError } from '../errors.js'
import {
  extractProjectFileText,
  validateProjectFileUpload,
  PROJECT_FILE_MAX_BYTES,
} from '../files/files_validation.js'
import {
  decodeProjectCursor,
  encodeProjectCursor,
  iconForProjectName,
  memoryComparable,
  projectArchivedError,
  projectCreateSchema,
  projectFileAddSchema,
  projectKbSetSchema,
  projectListQuerySchema,
  projectMemoryCreateSchema,
  projectUpdateSchema,
  toneForProjectCount,
} from './projects_validation.js'

describe('project validation', () => {
  it('normalizes create input and rejects unknown fields or invalid lengths', () => {
    const parsed = projectCreateSchema.parse({
      name: '  会员积分项目  ',
      description: '  渠道活动说明  ',
      instructions: '  先给结论\n再列依据  ',
    })
    expect(parsed).toEqual({
      name: '会员积分项目',
      description: '渠道活动说明',
      instructions: '先给结论\n再列依据',
    })

    expect(
      projectCreateSchema.parse({ name: '项目', description: null, instructions: null }),
    ).toEqual({
      name: '项目',
      description: null,
      instructions: null,
    })
    expect(
      projectCreateSchema.parse({ name: '项目', description: '   ', instructions: '  ' }),
    ).toEqual({
      name: '项目',
      description: null,
      instructions: null,
    })

    expect(projectCreateSchema.safeParse({ name: '项目', icon: '图' }).success).toBe(false)
    expect(projectCreateSchema.safeParse({ name: '项目', tone: 'blue' }).success).toBe(false)
    expect(projectCreateSchema.safeParse({ name: '项目', status: 'archived' }).success).toBe(false)
    expect(projectCreateSchema.safeParse({ name: '   ' }).success).toBe(false)
    expect(projectCreateSchema.safeParse({ name: '甲'.repeat(31) }).success).toBe(false)
    expect(projectCreateSchema.safeParse({ name: '甲'.repeat(30) }).success).toBe(true)
    expect(projectCreateSchema.safeParse({ name: '项\n目' }).success).toBe(false)
    expect(
      projectCreateSchema.safeParse({ name: '项目', description: '说'.repeat(81) }).success,
    ).toBe(false)
    expect(
      projectCreateSchema.safeParse({ name: '项目', description: '说'.repeat(80) }).success,
    ).toBe(true)
    expect(
      projectCreateSchema.safeParse({ name: '项目', instructions: '指'.repeat(1001) }).success,
    ).toBe(false)
    expect(
      projectCreateSchema.safeParse({ name: '项目', instructions: '指'.repeat(1000) }).success,
    ).toBe(true)
    expect(projectCreateSchema.safeParse({ name: '项目', instructions: 'a\u0000b' }).success).toBe(
      false,
    )
  })

  it('accepts partial updates and never accepts server-managed fields', () => {
    expect(projectUpdateSchema.parse({ description: null })).toEqual({ description: null })
    expect(projectUpdateSchema.parse({})).toEqual({})
    expect(projectUpdateSchema.safeParse({ name: '新名称' }).success).toBe(true)
    expect(projectUpdateSchema.safeParse({ icon: '新' }).success).toBe(false)
    expect(projectUpdateSchema.safeParse({ tone: 'green' }).success).toBe(false)
    expect(projectUpdateSchema.safeParse({ status: 'active' }).success).toBe(false)
    expect(projectUpdateSchema.safeParse({ archived_at: null }).success).toBe(false)
  })

  it('validates project memory length, control characters and whitespace-insensitive duplicates', () => {
    expect(projectMemoryCreateSchema.parse({ content: '  核心客群为门店会员  ' }).content).toBe(
      '核心客群为门店会员',
    )
    expect(projectMemoryCreateSchema.safeParse({ content: ' ab ' }).success).toBe(false)
    expect(projectMemoryCreateSchema.safeParse({ content: '甲'.repeat(160) }).success).toBe(true)
    expect(projectMemoryCreateSchema.safeParse({ content: '甲'.repeat(161) }).success).toBe(false)
    expect(projectMemoryCreateSchema.safeParse({ content: '有效记忆\n第二行' }).success).toBe(false)
    expect(projectMemoryCreateSchema.safeParse({ content: '有效记忆', extra: 1 }).success).toBe(
      false,
    )
    expect(memoryComparable(' 会员 积分\u3000规则 ')).toBe('会员积分规则')
  })

  it('validates project file association input and knowledge base sets', () => {
    const fileId = '0190f0e0-0000-7000-8000-000000000001'
    expect(projectFileAddSchema.parse({ file_id: fileId }).file_id).toBe(fileId)
    expect(projectFileAddSchema.parse({ file_id: fileId, name: '说明.md' }).name).toBe('说明.md')
    expect(projectFileAddSchema.safeParse({ file_id: 'not-a-uuid' }).success).toBe(false)
    expect(projectFileAddSchema.safeParse({ file_id: fileId, illegal: true }).success).toBe(false)

    const ids = Array.from(
      { length: 10 },
      (_, index) => `0190f0e0-0000-7000-8000-${String(index + 1).padStart(12, '0')}`,
    )
    expect(projectKbSetSchema.parse({ kb_ids: ids }).kb_ids).toHaveLength(10)
    expect(projectKbSetSchema.parse({ kb_ids: [] }).kb_ids).toEqual([])
    expect(
      projectKbSetSchema.safeParse({ kb_ids: [...ids, ids[0]!.replace(/1$/, 'a')] }).success,
    ).toBe(false)
    expect(projectKbSetSchema.safeParse({ kb_ids: [ids[0], ids[0]] }).success).toBe(false)
    expect(projectKbSetSchema.safeParse({ kb_ids: [ids[0]], extra: true }).success).toBe(false)
  })

  it('parses list query defaults and round-trips cursors bound to the sort mode', () => {
    const defaults = projectListQuerySchema.parse({})
    expect(defaults).toEqual({ sort: 'updated_at:desc', limit: 20 })
    expect(projectListQuerySchema.parse({ limit: '5', status: 'archived', q: '积分' }).limit).toBe(
      5,
    )
    expect(projectListQuerySchema.safeParse({ sort: 'name:asc' }).success).toBe(false)
    expect(projectListQuerySchema.safeParse({ cursor: 'x', unknown: 1 }).success).toBe(false)

    const cursor = encodeProjectCursor({
      sort: 'updated_at:desc',
      ts: '2026-12-22T12:00:00.000000Z',
      id: '0190f0e0-0000-7000-8000-000000000001',
    })
    expect(decodeProjectCursor(cursor, 'updated_at:desc')).toMatchObject({
      sort: 'updated_at:desc',
      id: '0190f0e0-0000-7000-8000-000000000001',
    })
    expect(() => decodeProjectCursor(cursor, 'updated_at:asc')).toThrowError(AppError)
    try {
      decodeProjectCursor('bad-cursor', 'updated_at:desc')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).status).toBe(400)
      expect((err as AppError).code).toBe('VALIDATION_ERROR')
    }
  })

  it('derives icons, rotates tones deterministically and exposes archived conflict', () => {
    expect(iconForProjectName('会员积分项目')).toBe('会')
    expect(iconForProjectName('🚀 增长项目')).toBe('🚀')
    expect([0, 1, 2, 3, 4].map(toneForProjectCount)).toEqual([
      'blue',
      'green',
      'amber',
      'purple',
      'blue',
    ])
    const archived = projectArchivedError()
    expect(archived.status).toBe(409)
    expect(archived.code).toBe('PROJECT_ARCHIVED')
    expect(archived.details).toEqual([{ field: 'project_id', reason: 'archived' }])
  })
})

describe('project file validation and excerpt extraction', () => {
  it('accepts text/code suffixes and rejects unsupported types or oversize payloads', () => {
    expect(
      validateProjectFileUpload({
        name: '说明.md',
        mime: 'text/markdown',
        bytes: Buffer.from('ok'),
      }),
    ).toBeNull()
    expect(
      validateProjectFileUpload({
        name: 'script.ts',
        mime: 'application/octet-stream',
        bytes: Buffer.from('x'),
      }),
    ).toBeNull()
    expect(
      validateProjectFileUpload({ name: 'run.exe', mime: 'text/plain', bytes: Buffer.from('x') })
        ?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')
    expect(
      validateProjectFileUpload({ name: 'photo.png', mime: 'image/png', bytes: Buffer.from('x') })
        ?.code,
    ).toBe('UNSUPPORTED_FILE_TYPE')
    expect(
      validateProjectFileUpload({
        name: 'big.txt',
        mime: 'text/plain',
        bytes: Buffer.alloc(PROJECT_FILE_MAX_BYTES + 1, 65),
      })?.code,
    ).toBe('FILE_TOO_LARGE')
  })

  it('decodes UTF-8 with replacement characters, caps excerpts to 6000 code points and marks binary', () => {
    const decoded = extractProjectFileText(Buffer.from([0x61, 0xff, 0x62]))
    expect(decoded.readable).toBe(true)
    expect(decoded.excerpt).toBe('a\uFFFDb')

    const longText = `${'甲'.repeat(6005)}TAIL_MARKER`
    const long = extractProjectFileText(Buffer.from(longText, 'utf8'))
    expect(long.readable).toBe(true)
    expect(Array.from(long.excerpt)).toHaveLength(6000)
    expect(long.excerpt).not.toContain('TAIL_MARKER')

    const binary = extractProjectFileText(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]))
    expect(binary).toEqual({ readable: false, excerpt: '' })
  })
})
