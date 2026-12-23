import { describe, expect, it } from 'vitest'
import { BoundedByteBuffer, trimIncompleteUtf8 } from './output_buffer.js'

describe('BoundedByteBuffer', () => {
  it('caps captured bytes and counts every byte', () => {
    const buffer = new BoundedByteBuffer(5)
    buffer.append('ab')
    buffer.append(Buffer.from('cd'))
    buffer.append('ef')
    expect(buffer.text()).toBe('abcde')
    expect(buffer.totalBytes).toBe(6)
    expect(buffer.truncated).toBe(true)
  })

  it('does not leave replacement characters when a multi-byte character is cut', () => {
    const text = '你好' // 6 UTC-8 bytes
    const exact = new BoundedByteBuffer(3)
    exact.append(text)
    expect(exact.text()).toBe('你')
    expect(exact.truncated).toBe(true)

    const partial = new BoundedByteBuffer(5)
    partial.append(text)
    expect(partial.text()).toBe('你')
    expect(partial.text()).not.toContain('\uFFFD')
  })

  it('breaks an exact boundary without dropping valid characters', () => {
    const buffer = new BoundedByteBuffer(6)
    buffer.append('你好')
    expect(buffer.text()).toBe('你好')
    expect(buffer.truncated).toBe(false)
  })
})

describe('trimIncompleteUtf8', () => {
  it('drops only trailing incomplete sequences', () => {
    const valid = Buffer.from('abc')
    expect(trimIncompleteUtf8(valid)).toEqual(valid)
    const cut = Buffer.concat([Buffer.from('abc'), Buffer.from('你').subarray(0, 2)])
    expect(trimIncompleteUtf8(cut).toString('utf8')).toBe('abc')
  })
})
