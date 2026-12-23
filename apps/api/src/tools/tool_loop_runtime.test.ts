import { describe, expect, it } from 'vitest'
import { redactToolArgumentsForStorage, summarizeToolArguments } from './tool_loop_runtime.js'

describe('sandbox tool argument redaction', () => {
  it('hides sandbox source code from summaries and stored arguments while keeping language', () => {
    const code = 'SECRET_TOKEN = "line-one"\nprint("line-two")'
    const args = { language: 'python3.12', code }
    const summary = summarizeToolArguments(args, { maskCode: true })
    expect(summary).toContain('python3.12')
    expect(summary).toContain(`[代码已隐藏，共 ${Buffer.byteLength(code, 'utf8')} 字节]`)
    expect(summary).not.toContain('SECRET_TOKEN')
    expect(summary).not.toContain('line-one')
    const redacted = redactToolArgumentsForStorage(args, summary, { maskCode: true })
    expect(redacted).toEqual({
      language: 'python3.12',
      code: `[代码已隐藏，共 ${Buffer.byteLength(code, 'utf8')} 字节]`,
    })
    expect(JSON.stringify(redacted)).not.toContain('SECRET_TOKEN')
  })

  it('keeps non-sandbox argument summaries unchanged and still masks sensitive keys', () => {
    const args = { name: '项目', token: 'top-secret-token' }
    const summary = summarizeToolArguments(args)
    expect(summary).toContain('项目')
    expect(summary).not.toContain('top-secret-token')
    expect(summary).toContain('***')
  })

  it('falls back to a bounded summary when redacted arguments exceed the storage budget', () => {
    const notes: Record<string, string> = {}
    for (let index = 0; index < 20; index += 1) notes[`note_${index}`] = 'y'.repeat(200)
    const args = { language: 'python3.12', code: 'x'.repeat(10_000), ...notes }
    const summary = summarizeToolArguments(args, { maskCode: true })
    const redacted = redactToolArgumentsForStorage(args, summary, { maskCode: true })
    expect(redacted).toEqual({ summary: summary.slice(0, 400) })
    expect(JSON.stringify(redacted)).not.toContain('xxxx')
  })
})
