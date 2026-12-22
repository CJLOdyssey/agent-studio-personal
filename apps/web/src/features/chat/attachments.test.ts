import { describe, expect, it } from 'vitest'
import { validateAttachmentFile } from './attachments'

describe('validateAttachmentFile', () => {
  it('accepts supported text/code attachments within limits', () => {
    expect(validateAttachmentFile({ name: 'notes.md', size: 1024 }, 0)).toBeNull()
    expect(validateAttachmentFile({ name: 'main.TS', size: 512 * 1024 }, 4)).toBeNull()
    expect(validateAttachmentFile({ name: 'data.json', size: 10 }, 0)).toBeNull()
  })

  it('rejects PDF and other unsupported extensions before upload', () => {
    expect(validateAttachmentFile({ name: 'report.pdf', size: 1024 }, 0)).toContain(
      '不支持的文件类型',
    )
    expect(validateAttachmentFile({ name: 'photo.png', size: 1024 }, 0)).toContain('不支持')
    expect(validateAttachmentFile({ name: 'noext', size: 10 }, 0)).toContain('不支持')
  })

  it('rejects files larger than 512 KB and empty files', () => {
    expect(validateAttachmentFile({ name: 'big.txt', size: 512 * 1024 + 1 }, 0)).toContain('512 KB')
    expect(validateAttachmentFile({ name: 'empty.txt', size: 0 }, 0)).toContain('为空')
  })

  it('rejects the sixth attachment when five are already selected', () => {
    expect(validateAttachmentFile({ name: 'sixth.txt', size: 10 }, 5)).toContain('最多添加 5 个')
    expect(validateAttachmentFile({ name: 'sixth.txt', size: 10 }, 4)).toBeNull()
  })
})
