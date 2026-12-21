import { describe, expect, it } from 'vitest'
import { createLogger } from './logger.js'

function memoryDestination() {
  const lines: string[] = []
  return {
    lines,
    stream: {
      write(msg: string) {
        lines.push(msg)
        return true
      },
    },
  }
}

describe('createLogger', () => {
  it('redacts credentials and tokens in structured logs', () => {
    const { lines, stream } = memoryDestination()
    const logger = createLogger({
      service: 'test',
      env: 'test',
      level: 'info',
      destination: stream,
    })
    logger.info(
      {
        req: { headers: { authorization: 'Bearer secret-token', cookie: 'sid=abc' } },
        apiKey: 'sk-123',
        token: 'tok-456',
        nested: { password: 'pw' },
      },
      'request completed',
    )
    const record = JSON.parse(lines.at(-1) ?? '{}') as Record<string, unknown>
    expect(JSON.stringify(record)).not.toContain('secret-token')
    expect(JSON.stringify(record)).not.toContain('sid=abc')
    expect(JSON.stringify(record)).not.toContain('sk-123')
    expect(JSON.stringify(record)).not.toContain('tok-456')
    expect(JSON.stringify(record)).not.toContain('"pw"')
    expect(JSON.stringify(record)).toContain('[REDACTED]')
  })
})
