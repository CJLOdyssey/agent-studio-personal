import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { SECURITY_HEADERS, applySecurityHeaders } from './security_headers.js'

describe('global security response headers', () => {
  it('declares the enterprise baseline header set', () => {
    expect(SECURITY_HEADERS).toMatchObject({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Resource-Policy': 'same-origin',
    })
    expect(SECURITY_HEADERS['Content-Security-Policy']).toContain("frame-ancestors 'none'")
    expect(SECURITY_HEADERS['Permissions-Policy']).toContain('geolocation=()')
  })

  it('lands on real responses, including error paths', async () => {
    const app = Fastify()
    app.addHook('onRequest', (_req, reply, done) => {
      applySecurityHeaders(reply)
      done()
    })
    app.get('/ok', async () => ({ ok: true }))
    app.get('/boom', async () => {
      throw new Error('explode')
    })

    const ok = await app.inject({ method: 'GET', url: '/ok' })
    expect(ok.statusCode).toBe(200)
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      expect(ok.headers[name.toLowerCase()]).toBe(value)
    }

    const failed = await app.inject({ method: 'GET', url: '/boom' })
    expect(failed.statusCode).toBe(500)
    expect(failed.headers['x-content-type-options']).toBe('nosniff')
    expect(failed.headers['content-security-policy']).toContain("default-src 'none'")

    await app.close()
  })

  it('never emits an overbroad CSP that would allow inline scripts on the API host', () => {
    const csp = SECURITY_HEADERS['Content-Security-Policy'] ?? ''
    expect(csp).not.toContain('unsafe-inline')
    expect(csp).not.toContain('unsafe-eval')
    expect(csp).not.toContain('frame-ancestors *')
  })
})
