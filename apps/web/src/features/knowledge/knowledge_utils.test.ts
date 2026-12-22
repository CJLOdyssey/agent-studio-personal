import { describe, expect, it } from 'vitest'
import { KB_MAX_FILE_BYTES, validateKbFile } from './knowledge_utils'

describe('validateKbFile', () => {
  it('accepts supported extension with non-empty size within limit', () => {
    expect(validateKbFile({ name: 'refund-guide.MD', size: 1024 })).toBeNull()
    expect(validateKbFile({ name: '手册.pdf', size: KB_MAX_FILE_BYTES })).toBeNull()
  })

  it('rejects unsupported extension before upload', () => {
    expect(validateKbFile({ name: 'payload.exe', size: 1024 })).toContain('不支持的文件类型')
    expect(validateKbFile({ name: 'no-extension', size: 1024 })).toContain('不支持的文件类型')
  })

  it('rejects empty and oversized files', () => {
    expect(validateKbFile({ name: 'empty.txt', size: 0 })).toContain('文件内容为空')
    expect(validateKbFile({ name: 'huge.pdf', size: KB_MAX_FILE_BYTES + 1 })).toContain('上限')
  })
})
